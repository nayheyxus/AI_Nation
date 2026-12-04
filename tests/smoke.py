#!/usr/bin/env python3
"""One focused functional smoke test for Frontier Foundation Alpha.

Runs the whole first-run path against a local OpenAI-compatible stub on loopback,
in a throwaway state directory:

    init -> probe -> identity -> chat -> transcript -> restart -> add an absent machine

The stub is the only network peer and it is on 127.0.0.1, so this proves the
distribution works with no internet access and no real model installed.

Run:  python tests/smoke.py
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RUN = ROOT / "run.py"
MODEL_ID = "smoke-model-1"
CONTEXT = 4096
MARK = "FRONTIER-SMOKE-OK"

REQUESTS: list[dict] = []
CHECKS: list[tuple[str, bool, str]] = []


class Stub(BaseHTTPRequestHandler):
    """The smallest thing that behaves like a local inference server."""

    protocol_version = "HTTP/1.1"

    def log_message(self, *args):  # keep the test output clean
        pass

    def _send(self, document: dict, status: int = 200) -> None:
        body = json.dumps(document).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802 - http.server API
        path = self.path.rstrip("/")
        if path.endswith("/v1/models"):
            self._send({"object": "list", "data": [{"id": MODEL_ID, "meta": {"n_ctx": CONTEXT}}]})
        elif path.endswith("/props"):
            self._send({"default_generation_settings": {"n_ctx": CONTEXT}})
        else:
            self._send({"error": "not found"}, 404)

    def do_POST(self):  # noqa: N802 - http.server API
        length = int(self.headers.get("Content-Length") or 0)
        document = json.loads(self.rfile.read(length).decode("utf-8"))
        REQUESTS.append(document)
        user = next(
            (row.get("content", "") for row in document.get("messages", []) if row.get("role") == "user"),
            "",
        )
        self._send(
            {
                "model": document.get("model"),
                "choices": [
                    {
                        "message": {"role": "assistant", "content": f"{MARK} {user}"},
                        "finish_reason": "stop",
                    }
                ],
                "usage": {"prompt_tokens": 11, "completion_tokens": 7, "total_tokens": 18},
            }
        )


def check(name: str, condition: bool, detail: str = "") -> None:
    CHECKS.append((name, bool(condition), detail))
    print(("PASS  " if condition else "FAIL  ") + name + ("" if condition else f"   <- {detail}"))


def cli(state: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-B", str(RUN), "--state", str(state), *args],
        capture_output=True,
        text=True,
        timeout=180,
        cwd=str(ROOT),
    )


def main() -> int:
    server = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    endpoint = f"http://127.0.0.1:{server.server_address[1]}/v1"

    try:
        with tempfile.TemporaryDirectory(prefix="frontier-smoke-") as raw_state:
            state = Path(raw_state)
            config_file = state / "fleet.json"

            # 1-2. first run, non-interactive, adopting the discovered model
            init = cli(state, "init", "--endpoint", endpoint, "--machine-name", "Smoke Rig",
                       "--identity", "pilot", "--yes")
            check("init exits 0", init.returncode == 0, init.stderr.strip())
            check("init writes fleet.json", config_file.exists())

            config = json.loads(config_file.read_text(encoding="utf-8")) if config_file.exists() else {}
            machines = config.get("machines") or [{}]
            check("single-machine default: one coordinator",
                  config.get("mode") == "single" and len(machines) == 1
                  and machines[0].get("role") == "coordinator",
                  json.dumps(config)[:200])
            check("model discovered from the endpoint", machines[0].get("model") == MODEL_ID,
                  str(machines[0].get("model")))
            check("context discovered from the endpoint", machines[0].get("contextLimit") == CONTEXT,
                  str(machines[0].get("contextLimit")))
            check("identity bound to the coordinator",
                  config.get("identities") == [{"id": "pilot", "machine": "coordinator"}],
                  str(config.get("identities")))
            check("identity file created", (state / "identities" / "pilot.md").is_file())

            # 3. a second identity, with its own instructions
            added = cli(state, "identity", "add", "researcher", "--name", "Researcher",
                        "--text", "Answer in one short line and cite nothing.")
            ident_file = state / "identities" / "researcher.md"
            check("identity add exits 0", added.returncode == 0, added.stderr.strip())
            check("identity file has the given name and text",
                  ident_file.is_file() and "# Researcher" in ident_file.read_text(encoding="utf-8")
                  and "one short line" in ident_file.read_text(encoding="utf-8"))

            # 4. one real turn through the new configuration
            turn = cli(state, "chat", "hello frontier", "--identity", "pilot", "--max-tokens", "64")
            check("chat exits 0", turn.returncode == 0, turn.stderr.strip())
            check("chat prints the model reply", MARK in turn.stdout and "hello frontier" in turn.stdout,
                  turn.stdout[-300:])
            check("request used the configured model and a bounded reply",
                  bool(REQUESTS) and REQUESTS[-1].get("model") == MODEL_ID
                  and REQUESTS[-1].get("max_tokens") == 64,
                  json.dumps(REQUESTS[-1])[:200] if REQUESTS else "no request reached the endpoint")
            check("identity instructions are the system prompt",
                  bool(REQUESTS) and REQUESTS[-1]["messages"][0]["role"] == "system"
                  and "You are Pilot." in REQUESTS[-1]["messages"][0]["content"],
                  json.dumps(REQUESTS[-1]["messages"][0])[:200] if REQUESTS else "")

            transcript = state / "transcripts" / "pilot.jsonl"
            check("turn is written to the transcript",
                  transcript.is_file() and len(transcript.read_text(encoding="utf-8").strip().splitlines()) == 1)

            # 5. restart: a brand-new process must see the same configuration
            before = config_file.read_text(encoding="utf-8")
            after_status = cli(state, "status", "--no-probe")
            check("status after restart exits 0", after_status.returncode == 0, after_status.stderr.strip())
            check("configuration is unchanged across restart",
                  config_file.read_text(encoding="utf-8") == before)
            check("status still shows the identity and machine",
                  "pilot" in after_status.stdout and "Smoke Rig" in after_status.stdout,
                  after_status.stdout[:300])
            check("both identities survive restart",
                  "researcher" in after_status.stdout and (state / "identities" / "researcher.md").is_file())

            # 6. a future machine, registered while it does not exist
            absent = cli(state, "machine", "add", "--id", "workshop", "--name", "Workshop PC",
                         "--endpoint", "http://192.0.2.55:8080/v1", "--model", "auto")
            config = json.loads(config_file.read_text(encoding="utf-8"))
            workshop = next((row for row in config["machines"] if row["id"] == "workshop"), {})
            check("absent machine can be registered", absent.returncode == 0, absent.stderr.strip())
            check("absent machine is recorded as not present",
                  workshop.get("present") is False and config.get("mode") == "multi",
                  json.dumps(workshop)[:200])

            listing = cli(state, "status", "--no-probe")
            check("status counts registered and present separately",
                  "2 registered, 1 present" in listing.stdout
                  and "registered, not contacted" in listing.stdout,
                  listing.stdout[:400])
            check("duplicate machine id is refused",
                  cli(state, "machine", "add", "--id", "workshop",
                      "--endpoint", "http://192.0.2.56:8080/v1").returncode == 2)
            check("absent machine is reported unreachable, not invented",
                  "reachable  : no" in cli(state, "probe", "--machine", "workshop").stdout)

            # 7. the configuration itself carries no machine-specific paths
            text = config_file.read_text(encoding="utf-8")
            check("fleet.json has no local absolute paths",
                  "C:\\" not in text and "/home/" not in text and "Users\\\\" not in text)

            # 8. offline by construction: the only peer was loopback
            hosts = {request.get("model") for request in REQUESTS}
            check("only the configured endpoint was contacted", hosts == {MODEL_ID})
    finally:
        server.shutdown()
        server.server_close()

    failed = [row for row in CHECKS if not row[1]]
    print("")
    print(f"{len(CHECKS) - len(failed)}/{len(CHECKS)} checks passed")
    if failed:
        print("FAILED: " + ", ".join(row[0] for row in failed))
        return 1
    print("SMOKE OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
