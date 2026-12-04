"""AI NATION read-only MCP SERVER - real MCP protocol over STDIO, inbound.

Phase 4 v1. This is the OPPOSITE boundary to Phases 1-3: those made AI NATION
an MCP *client* that may call out under scope and allowlist; this lets an
external MCP client *read* AI NATION state without acquiring any lifecycle or
mutation authority.

Tools (all read-only, all ZERO-ARGUMENT):
    nation.identity            what this installation is, and what it answers
    nation.fleet.status        node counts and states
    nation.superbrain.status   assembly and serving state
    nation.training.status     project/job counts and active jobs

Zero arguments is structural, not incidental: a tool with no arguments has no
injection surface, needs no argument sanitisation, and its evidence record can
never echo caller-supplied content. Supplying one is INVALID_ARGS.

WHAT IS ABSENT. There is no start, stop, restart, load, train, promote,
export, delete, cancel, write or configuration tool - absent from the code,
not gated, which is why asking for one returns UNKNOWN_TOOL rather than a
refusal. No tool takes a path, touches the filesystem, runs a shell, or
performs inference.

ISOLATION. This module imports NOTHING from the Control Center except the
stdlib-only `nation_config`. That is deliberate, and pinned by a static test:

  * importing `server` re-spawns training supervision threads (server.py calls
    training_jobs.reconcile() at import), so the child must never do it;
  * importing the adapters directly would give this process an EMPTY superbrain
    session and a COLD probe cache - the live state is in the Control Center's
    memory - and it would then re-probe the fleet to fill them, duplicating
    business logic and multiplying network load.

So the child holds no business logic at all. It calls ONE allowlisted loopback
GET, validates that exactly the declared fields arrived, and answers. All field
selection happened upstream in adapters/nation_status.py; two projection sites
would drift, and the drifted one would be the leak.

BLAST RADIUS. This process holds no lock, thread or socket of the Control
Center. If it crashes or hangs, the Control Center, REINS, Training, inference
and Superbrain are untouched - the only coupling is an outbound GET the Control
Center never initiated. Conversely if the Control Center is down, every state
tool refuses with UPSTREAM_UNAVAILABLE and nation.identity still answers.

REFUSAL DETAIL. Unlike the Phase 2 reference server, which composes messages
like `NOT_FOUND: {path!r}` because its caller was us, every refusal here is a
FIXED string per code. No upstream message, no exception text, no path, host,
port or id ever reaches an external client.

Run:  python -m adapters.mcp_nation_server
The client spawns and owns this process; AI NATION ships no lifecycle for it.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ADAPTERS_DIR = Path(__file__).resolve().parent
CONTROL_CENTER_DIR = ADAPTERS_DIR.parent
if str(CONTROL_CENTER_DIR) not in sys.path:  # allow `python -m adapters.…`
    sys.path.insert(0, str(CONTROL_CENTER_DIR))

from adapters import nation_config  # noqa: E402  (stdlib-only, see ISOLATION)

SERVER_NAME = nation_config.SERVER_NAME
SERVER_VERSION = nation_config.SERVER_VERSION

# Fixed refusal strings. One per code, no interpolation anywhere.
REFUSALS = {
    "SERVER_DISABLED": "the AI NATION MCP server is disabled in mcp-server-config.json",
    "TOOL_DISABLED": "this tool is not enabled in mcp-server-config.json",
    "UNKNOWN_TOOL": "no such tool",
    "INVALID_ARGS": "this tool takes no arguments",
    "UPSTREAM_UNAVAILABLE": "the AI NATION Control Center is not reachable",
    "UPSTREAM_TIMEOUT": "the AI NATION Control Center did not answer in time",
    "UPSTREAM_ERROR": "the AI NATION Control Center refused the status read",
    "PROJECTION_FAILED": "the status projection did not match its declared schema",
    "RATE_LIMITED": "too many requests; slow down",
    "CONFIG_ERROR": "the AI NATION MCP server configuration is not usable",
}


try:  # ToolError => the SDK returns is_error=True WITH our message (anticipated)
    from mcp.server.mcpserver.exceptions import ToolError as _ToolError
except Exception:  # pragma: no cover - lets the pure functions import without the sdk
    _ToolError = Exception

# Imported at MODULE level, not inside build_server(): `from __future__ import
# annotations` makes every annotation a string, and the SDK resolves a tool's
# annotations against the function's MODULE globals. A Context imported inside
# build_server() is a local name and the SDK raises InvalidSignature.
try:
    from mcp.server.mcpserver import Context
except Exception:  # pragma: no cover - pure functions import without the sdk
    Context = Any  # type: ignore[assignment,misc]


class Refusal(_ToolError):
    """A contained refusal; surfaces to the client as an MCP tool error
    (`is_error=True`, message preserved) - never as a server crash."""


def refuse(code: str) -> Refusal:
    """Every refusal is `CODE: fixed sentence`. Nothing dynamic, ever."""
    return Refusal(f"{code}: {REFUSALS.get(code, 'refused')}")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


# ---------------------------------------------------------------------------
# Inbound evidence. One record per call, success OR refusal (the Phase 1 rule).
# ---------------------------------------------------------------------------

def write_evidence(record: dict[str, Any]) -> None:
    """Never records the result payload, any argument (there are none), any
    upstream error text, or any token. `result_meta` is shape, not content.

    Evidence failure must never break the caller - the same discipline as
    tool_runtime._persist_evidence()."""
    try:
        base = nation_config.evidence_dir()
        base.mkdir(parents=True, exist_ok=True)
        path = base / f"{record['call_id']}.json"
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(record, indent=2, ensure_ascii=False, default=str),
                       encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass


def _client_info(ctx: Any) -> dict[str, Any]:
    """Client identity from the MCP `initialize` handshake. Best-effort: an
    absent or odd-shaped clientInfo yields nulls, never an exception."""
    info: dict[str, Any] = {"name": None, "version": None, "protocol_version": None}
    try:
        params = ctx.session.client_params
        client = getattr(params, "clientInfo", None)
        if client is not None:
            info["name"] = getattr(client, "name", None)
            info["version"] = getattr(client, "version", None)
        info["protocol_version"] = getattr(ctx, "protocol_version", None)
    except Exception:
        pass
    return {k: (str(v) if v is not None else None) for k, v in info.items()}


# ---------------------------------------------------------------------------
# Rate limiting. Cheap, per-process, monotonic.
# ---------------------------------------------------------------------------

_last_call_monotonic = 0.0


def _rate_ok(min_interval_ms: int) -> bool:
    """Returns False when the caller is too fast. Deliberately not raising:
    when the SDK is absent `Refusal` degrades to `Exception`, and a bare
    `except Refusal` around a raising rate check would swallow unrelated
    errors."""
    global _last_call_monotonic
    if min_interval_ms <= 0:
        return True
    now = time.monotonic()
    if (now - _last_call_monotonic) * 1000.0 < min_interval_ms:
        return False
    _last_call_monotonic = now
    return True


def _reset_rate_limit() -> None:
    """Test hook."""
    global _last_call_monotonic
    _last_call_monotonic = 0.0


# ---------------------------------------------------------------------------
# The ONE upstream call
# ---------------------------------------------------------------------------

def fetch_status(cfg: dict[str, Any], call_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    """GET the one allowlisted path. Returns (payload, upstream_meta).

    The URL is assembled from a loopback-validated base plus a literal
    constant path - never templated, never influenced by a caller, and the
    loader has already refused a non-loopback base or any other path. No
    credential is sent: this boundary holds none, and lending the Control
    Center's (absent) trust to an external client is the confused-deputy
    failure the whole design exists to avoid."""
    base = cfg["control_center"]["base_url"]
    url = base + nation_config.UPSTREAM_PATH
    timeout = float(cfg["control_center"]["timeout_s"])
    cap = int(cfg["limits"]["max_response_bytes"])
    started = time.monotonic()
    req = urllib.request.Request(url, method="GET", headers={
        "Accept": "application/json",
        "X-Nation-Call-Id": call_id,
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 (loopback literal)
            status = int(getattr(resp, "status", 0) or 0)
            raw = resp.read(cap + 1)
    except urllib.error.HTTPError as exc:
        meta = {"path": nation_config.UPSTREAM_PATH,
                "http_status": int(getattr(exc, "code", 0) or 0),
                "latency_ms": int((time.monotonic() - started) * 1000)}
        raise UpstreamRefusal("UPSTREAM_ERROR", meta) from None
    except (TimeoutError, OSError) as exc:
        # urllib wraps a read timeout in URLError(socket.timeout); both are
        # OSError subclasses, so separate them on the wrapped reason.
        reason = getattr(exc, "reason", None)
        timed_out = isinstance(exc, TimeoutError) or isinstance(reason, TimeoutError)
        code = "UPSTREAM_TIMEOUT" if timed_out else "UPSTREAM_UNAVAILABLE"
        meta = {"path": nation_config.UPSTREAM_PATH, "http_status": None,
                "latency_ms": int((time.monotonic() - started) * 1000)}
        raise UpstreamRefusal(code, meta) from None

    meta = {"path": nation_config.UPSTREAM_PATH, "http_status": status,
            "latency_ms": int((time.monotonic() - started) * 1000)}
    if status != 200:
        raise UpstreamRefusal("UPSTREAM_ERROR", meta)
    if len(raw) > cap:
        # The projection is closed and bounded, so an oversized body means the
        # shape blew up. Fail closed rather than truncate into invalid JSON.
        raise UpstreamRefusal("PROJECTION_FAILED", meta)
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
        raise UpstreamRefusal("PROJECTION_FAILED", meta) from None
    if not isinstance(payload, dict):
        raise UpstreamRefusal("PROJECTION_FAILED", meta)
    return payload, meta


class UpstreamRefusal(Exception):
    """Internal carrier so the evidence record can note the upstream meta
    before the refusal is converted to a client-facing Refusal."""

    def __init__(self, code: str, meta: dict[str, Any]):
        super().__init__(code)
        self.code = code
        self.meta = meta


# ---------------------------------------------------------------------------
# Closed-schema validation. Fail closed, never degrade to passthrough.
# ---------------------------------------------------------------------------

def validate_block(block: Any, key: str) -> dict[str, Any]:
    """Require EXACTLY the declared keys - not a subset, not a superset.

    Shape drift is precisely the moment an undeclared field would slip out to
    an external client, so drift is an error, not a fallback. A Control Center
    upgrade that adds a field to a projection must add it to DECLARED_FIELDS
    too, and that is the point."""
    declared = nation_config.DECLARED_FIELDS.get(key)
    if declared is None or not isinstance(block, dict):
        raise refuse("PROJECTION_FAILED")
    if set(block.keys()) != set(declared):
        raise refuse("PROJECTION_FAILED")
    return block


def validate_rows(rows: Any, key: str) -> list[dict[str, Any]]:
    if not isinstance(rows, list):
        raise refuse("PROJECTION_FAILED")
    for row in rows:
        validate_block(row, key)
    return rows


def validated_fleet(payload: dict[str, Any]) -> dict[str, Any]:
    block = validate_block(payload.get("fleet"), "fleet")
    validate_rows(block.get("nodes"), "fleet.node")
    return block


def validated_superbrain(payload: dict[str, Any]) -> dict[str, Any]:
    block = validate_block(payload.get("superbrain"), "superbrain")
    validate_block(block.get("assembly"), "superbrain.assembly")
    validate_block(block.get("model"), "superbrain.model")
    validate_rows(block.get("minds"), "superbrain.mind")
    return block


def validated_training(payload: dict[str, Any]) -> dict[str, Any]:
    block = validate_block(payload.get("training"), "training")
    validate_block(block.get("jobs"), "training.jobs")
    validate_rows(block.get("active"), "training.active")
    return block


VALIDATORS = {
    nation_config.TOOL_FLEET: validated_fleet,
    nation_config.TOOL_SUPERBRAIN: validated_superbrain,
    nation_config.TOOL_TRAINING: validated_training,
}


def build_identity(payload: dict[str, Any] | None, reachable: str) -> dict[str, Any]:
    """nation.identity is composed LOCALLY: constants, this installation's
    instance id, and the child's own report of its request outcome. Only
    `nation` comes from upstream - which is why identity still answers when
    the Control Center is down."""
    nation = {"app": None, "version": None}
    if isinstance(payload, dict) and isinstance(payload.get("nation"), dict):
        candidate = payload["nation"]
        if set(candidate.keys()) == set(nation_config.DECLARED_FIELDS["identity.nation"]):
            nation = {"app": candidate.get("app"), "version": candidate.get("version")}
    out = {
        "server": SERVER_NAME,
        "server_version": SERVER_VERSION,
        "schema_version": nation_config.SCHEMA_VERSION,
        "capability_profile": nation_config.CAPABILITY_PROFILE,
        "instance_id": nation_config.instance_id(),
        "read_only": True,
        "nation": nation,
        "control_center": reachable,
        "tools": list(nation_config.V1_TOOLS),
        "generated_at": _now(),
    }
    return validate_block(out, "identity")


# ---------------------------------------------------------------------------
# The single tool entry point (model-agnostic; the four tools are thin shims)
# ---------------------------------------------------------------------------

def answer(tool: str, args: dict[str, Any] | None,
           client: dict[str, Any] | None = None) -> dict[str, Any]:
    """Gate -> fetch -> validate -> answer, with one evidence record on every
    path. Raises Refusal for anything the client may not have."""
    call_id = "scall_" + uuid.uuid4().hex[:12]
    started = time.monotonic()
    cfg = nation_config.load_config()
    upstream_meta: dict[str, Any] | None = None
    instance = nation_config.instance_id()

    def record(status: str, code: str | None, result: dict[str, Any] | None) -> None:
        meta = None
        if result is not None:
            try:
                blob = json.dumps(result, default=str)
                meta = {"fields": len(result), "bytes": len(blob.encode("utf-8")),
                        "truncated": False}
            except (TypeError, ValueError):
                meta = {"fields": len(result), "bytes": None, "truncated": False}
        write_evidence({
            "kind": "mcp-server-call", "schema_version": 1, "direction": "inbound",
            "call_id": call_id, "at": _now(), "tool": tool,
            "status": status, "code": code,
            "latency_ms": int((time.monotonic() - started) * 1000),
            "client": client or {"name": None, "version": None,
                                 "protocol_version": None},
            "upstream": upstream_meta,
            "result_meta": meta,
            "instance_id": instance,
        })

    def deny(code: str) -> Refusal:
        record("refused", code, None)
        return refuse(code)

    if args:
        raise deny("INVALID_ARGS")
    if tool not in nation_config.V1_TOOLS:
        raise deny("UNKNOWN_TOOL")
    if cfg.get("config_error"):
        raise deny("CONFIG_ERROR")
    if not nation_config.server_enabled(cfg):
        raise deny("SERVER_DISABLED")
    if not nation_config.tool_enabled(tool, cfg):
        raise deny("TOOL_DISABLED")
    if not _rate_ok(int(cfg["limits"]["min_call_interval_ms"])):
        raise deny("RATE_LIMITED")

    payload: dict[str, Any] | None = None
    reachable = "unavailable"
    try:
        payload, upstream_meta = fetch_status(cfg, call_id)
        reachable = "reachable"
    except UpstreamRefusal as exc:
        upstream_meta = exc.meta
        if tool != nation_config.TOOL_IDENTITY:
            raise deny(exc.code)
        # identity is answerable without the Control Center, and says so.

    try:
        if tool == nation_config.TOOL_IDENTITY:
            result = build_identity(payload, reachable)
        else:
            result = VALIDATORS[tool](payload or {})
    except Refusal:
        raise deny("PROJECTION_FAILED")

    cap = int(cfg["limits"]["max_response_bytes"])
    if len(json.dumps(result, default=str).encode("utf-8")) > cap:
        raise deny("PROJECTION_FAILED")

    record("ok", None, result)
    return result


# ---------------------------------------------------------------------------
# MCP wiring (official SDK)
# ---------------------------------------------------------------------------

def build_server():
    from mcp.server import MCPServer

    server = MCPServer(
        name=SERVER_NAME, version=SERVER_VERSION,
        instructions="AI NATION read-only status. Four zero-argument tools "
                     "reporting installation identity, fleet, superbrain and "
                     "training state. No lifecycle, mutation, filesystem, "
                     "shell or inference surface exists.")

    # `ctx` is injected by the SDK and does NOT appear in a tool's JSON schema,
    # so every tool below remains genuinely zero-argument to the client.
    @server.tool(name=nation_config.TOOL_IDENTITY,
                 description="Identity of this AI NATION installation and the "
                             "tools it answers (read-only, no arguments).")
    def nation_identity(ctx: Context) -> dict[str, Any]:
        return answer(nation_config.TOOL_IDENTITY, None, _client_info(ctx))

    @server.tool(name=nation_config.TOOL_FLEET,
                 description="AI NATION fleet node counts and states "
                             "(read-only, no arguments).")
    def nation_fleet_status(ctx: Context) -> dict[str, Any]:
        return answer(nation_config.TOOL_FLEET, None, _client_info(ctx))

    @server.tool(name=nation_config.TOOL_SUPERBRAIN,
                 description="AI NATION Superbrain assembly and serving state "
                             "(read-only, no arguments).")
    def nation_superbrain_status(ctx: Context) -> dict[str, Any]:
        return answer(nation_config.TOOL_SUPERBRAIN, None, _client_info(ctx))

    @server.tool(name=nation_config.TOOL_TRAINING,
                 description="AI NATION training project and job counts "
                             "(read-only, no arguments).")
    def nation_training_status(ctx: Context) -> dict[str, Any]:
        return answer(nation_config.TOOL_TRAINING, None, _client_info(ctx))

    _forbid_extra_arguments(server)
    return server


def _forbid_extra_arguments(server) -> None:
    """Make "zero-argument" enforced rather than merely advertised.

    Found by the live dry-run, not by the unit tests: the SDK validates a
    call's arguments against a pydantic model built from the tool signature,
    and pydantic's DEFAULT for an unknown key is `ignore`. So a client calling
    `nation.fleet.status {"node": "X1"}` had its argument SILENTLY DROPPED and
    got a normal answer - `answer()` never saw the argument, so the
    INVALID_ARGS branch was unreachable on the real path even though the unit
    test (which calls answer() directly) passed.

    Silently ignoring caller input is worse than refusing it: a client that
    believes it filtered, and did not, is being misled about what it is
    reading. So each tool's argument model is switched to `extra="forbid"`,
    which makes the SDK itself reject the call, and the schema advertises
    `additionalProperties: false` so a client can see the constraint before
    trying.

    INVALID_ARGS stays in answer() as defence in depth: it covers every entry
    path that is not this SDK - a direct call, a future transport, a different
    client library - and it is what the unit tests exercise."""
    for tool in list(server._tool_manager.list_tools()):  # noqa: SLF001
        model = getattr(getattr(tool, "fn_metadata", None), "arg_model", None)
        if model is not None:
            try:
                model.model_config["extra"] = "forbid"
                model.model_rebuild(force=True)
            except Exception:  # pragma: no cover - SDK shape drift
                pass
        schema = getattr(tool, "parameters", None)
        if isinstance(schema, dict):
            schema["additionalProperties"] = False


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="mcp_nation_server")
    ap.add_argument("--fail-startup", action="store_true",
                    help="TEST ONLY: exit non-zero before speaking MCP")
    ap.add_argument("--hang-handshake", action="store_true",
                    help="TEST ONLY: never answer initialize")
    ap.add_argument("--crash-on-call", action="store_true",
                    help="TEST ONLY: hard-exit the process inside a tool call")
    ns = ap.parse_args(argv)

    if ns.fail_startup:
        print("nation server: simulated startup failure", file=sys.stderr)
        return 3
    if ns.hang_handshake:
        while True:  # pragma: no cover - test behaviour
            time.sleep(3600)

    server = build_server()
    if ns.crash_on_call:
        _install_test_hooks(server)
    server.run("stdio")
    return 0


def _install_test_hooks(server) -> None:
    """Wrap every registered tool with test-only behaviour, so the acceptance
    harness can prove the blast radius of a hard child crash."""
    mgr = server._tool_manager  # noqa: SLF001 - test-only hook
    for tool in list(mgr.list_tools()):
        original = tool.fn

        def wrapped(*a, _orig=original, **kw):
            os._exit(70)
        tool.fn = wrapped


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
