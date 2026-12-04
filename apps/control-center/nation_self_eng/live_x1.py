"""Doctor Live Collectors R0.2 — X1 only. Depends on unlanded Foundation R0.1.

Read-only observation of the local X1 coordinator. Never starts/stops engines,
never acquires RA-1, never ENGAGEs Superbrain, never writes desired state.
"""
from __future__ import annotations

from node_reservation import guarded

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from datetime import datetime, timezone
from urllib.parse import urlsplit

from nation_self_eng.doctor import diagnose
from nation_self_eng.doctor_collect import (
    DesiredStateReader, EngineProbe, HostReader, ReadOnlyCollectors,
    ReservationSnapshotReader, RpcReader, SnapshotOnlyReservation,
    TrustedObservationReader, ReinsReader, collect_snapshot,
)
from nation_self_eng.isolate import allocate
from nation_self_eng.live_http import HttpTransport, local_lan_ipv4, tcp_open

_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

R02_CONTRACT = "AI_NATION_DOCTOR_LIVE_COLLECTORS_R0.2"
X1_PROFILE = {
    "node_id": "X1",
    "display_name": "X1 Coordinator",
    "reins_url": "http://127.0.0.1:8790",
    "engine_base": "http://127.0.0.1:8082/v1",
    "engine_health": "http://127.0.0.1:8082/health",
    "configured_model": "x1-local",
    "superbrain_health": "http://127.0.0.1:8184/health",
    "superbrain_port": 8184,
    "engine_port": 8082,
    "reins_port": 8790,
}


def _now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _listening_pid(port):
    """Best-effort Windows netstat parse. Observation only."""
    try:
        completed = subprocess.run(
            ["netstat", "-ano", "-p", "tcp"],
            capture_output=True, text=True, timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    pattern = re.compile(rf":{int(port)}\s+\S+\s+LISTENING\s+(\d+)", re.I)
    for line in (completed.stdout or "").splitlines():
        match = pattern.search(line)
        if match:
            try:
                return int(match.group(1))
            except ValueError:
                return None
    return None


class X1HostReader(HostReader):
    def __init__(self, profile=None, tcp=tcp_open, lan=local_lan_ipv4):
        self.profile = profile or X1_PROFILE
        self.tcp = tcp
        self.lan = lan

    def read_host(self, node):
        lan = None
        try:
            lan = self.lan()
        except Exception:
            lan = None
        return {
            "reachable": True,
            "physical_lan_address": lan or "127.0.0.1",
            "route": "loopback/local",
            "interface": "local",
            "confidence": "observed" if lan else "derived",
            "node_identity": self.profile["node_id"],
        }


def _reins_headers():
    path = os.environ.get("NATION_DOCTOR_REINS_TOKEN_FILE") or r"<local-path>\reins.token"
    try:
        token = Path(path).read_text(encoding="utf-8").strip()
    except OSError:
        return {}
    if not token:
        return {}
    return {"Authorization": "Bearer " + token}


class X1ReinsReader(ReinsReader):
    def __init__(self, profile=None, http=None):
        self.profile = profile or X1_PROFILE
        self.http = http or HttpTransport()
        self.headers = _reins_headers()

    def read_reins(self, node):
        if getattr(self, "_cached", None) is not None:
            return self._cached
        base = self.profile["reins_url"].rstrip("/")
        health = self.http.get(base + "/health", timeout=3)
        reachable = isinstance(health.get("status"), int) and health["status"] != 0
        hdrs = self.headers
        system = self.http.get(base + "/system", timeout=5, headers=hdrs) if reachable else {"status": 0, "body": None, "error": "skipped"}
        engine = self.http.get(base + "/engine/status", timeout=5, headers=hdrs) if reachable else {"status": 0, "body": None, "error": "skipped"}
        models = self.http.get(base + "/models", timeout=5, headers=hdrs) if reachable else {"status": 0, "body": None, "error": "skipped"}
        version = None
        generation = None
        capabilities = None
        state = "UNREACHABLE"
        if health.get("status") == 200:
            state = "AUTHENTICATED" if system.get("status") == 200 else (
                "AUTH_FAILED" if system.get("status") == 401 else "DEGRADED"
            )
            body = health.get("body") if isinstance(health.get("body"), dict) else {}
            version = body.get("version") or (system.get("body") or {}).get("version") if isinstance(system.get("body"), dict) else None
        if isinstance(system.get("body"), dict):
            generation = system["body"].get("generation")
            capabilities = system["body"].get("capabilities")
        out = {
            "reachable": reachable,
            "api_version": version,
            "generation": generation,
            "lifecycle_capability": capabilities,
            "reins_evidence": "live_get",
            "state": state,
            "http": {
                "health": health.get("status"),
                "system": system.get("status"),
                "engine_status": engine.get("status"),
                "models": models.get("status"),
            },
        }
        self._cached = out
        return out


class X1DesiredReader(DesiredStateReader):
    def __init__(self, profile=None, http=None):
        self.profile = profile or X1_PROFILE
        self.http = http or HttpTransport()

    def read_desired(self, node):
        if getattr(self, "_cached", None) is not None:
            return self._cached
        base = self.profile["reins_url"].rstrip("/")
        desired = self.http.get(base + "/desired", timeout=5, headers=_reins_headers())
        status = desired.get("status") if isinstance(desired.get("status"), int) else 0
        http_ok = 200 <= status < 300
        error_meta = None if http_ok else {
            "http_status": status,
            "error": desired.get("error") or ("HTTP_" + str(status)),
            "body_kind": type(desired.get("body")).__name__,
        }
        intent = declaration = set_by = healing = None
        healing_gap = None
        if not http_ok:
            healing_gap = "desired_http_" + str(status)
        else:
            body = desired.get("body") if isinstance(desired.get("body"), dict) else {}
            services = body.get("services") if isinstance(body.get("services"), dict) else {}
            engine = services.get("engine") if isinstance(services.get("engine"), dict) else {}
            intent = engine.get("intent") if engine.get("intent") in ("RUNNING", "STOPPED") else None
            declaration = engine.get("declaration_state") if engine.get("declaration_state") in ("DECLARED", "UNDECLARED") else None
            set_by = engine.get("set_by") if engine.get("set_by") in ("OPERATOR", "ENROLLMENT", "POLICY", "CONFIG", "DEFAULT") else None
            healing_raw = engine.get("self_healing")
            if healing_raw is None:
                healing_raw = body.get("self_healing")
            if type(healing_raw) is bool:
                healing = "ON" if healing_raw else "OFF"
            elif "self_healing" not in engine and "self_healing" not in body:
                healing_gap = "self_healing_omitted"
            else:
                healing_gap = "self_healing_malformed"
        out = {
            "desired_intent": intent,
            "declaration_state": declaration,
            "set_by": set_by,
            "self_healing": healing,
            "self_healing_unavailable": healing is None,
            "desired_read_error": None if http_ok else (error_meta["error"] if error_meta else "desired_unavailable"),
            "desired_error_metadata": error_meta,
            "provenance": "desired_get" if http_ok else "desired_unavailable",
            "desired_http": status,
            "self_healing_gap": healing_gap,
        }
        self._cached = out
        return out


class X1EngineProbe(EngineProbe):
    def __init__(self, profile=None, http=None, tcp=tcp_open, pid_lookup=_listening_pid):
        self.profile = profile or X1_PROFILE
        self.http = http or HttpTransport()
        self.tcp = tcp
        self.pid_lookup = pid_lookup

    def read_engine(self, node):
        if getattr(self, "_cached", None) is not None:
            return self._cached
        port = self.profile["engine_port"]
        listening = bool(self.tcp("127.0.0.1", port))
        pid = self.pid_lookup(port) if listening else None
        health = self.http.get(self.profile["engine_health"], timeout=3)
        http_status = health.get("status") if isinstance(health.get("status"), int) else 0
        http_class = "ONLINE" if 200 <= http_status < 300 else ("OFFLINE" if http_status == 0 else "DEGRADED")
        models = self.http.get(self.profile["engine_base"].rstrip("/") + "/models", timeout=5)
        served = None
        if isinstance(models.get("body"), dict):
            data = models["body"].get("data") or models["body"].get("models") or []
            if isinstance(data, list) and data and isinstance(data[0], dict):
                served = data[0].get("id") or data[0].get("name")
        configured = self.profile["configured_model"]
        identity = "UNKNOWN"
        if isinstance(served, str) and served.casefold() == configured.casefold():
            identity = "VERIFIED"
        elif isinstance(served, str):
            identity = "MISMATCH"
        reins_engine = self.http.get(
            self.profile["reins_url"].rstrip("/") + "/engine/status",
            timeout=5, headers=_reins_headers(),
        )
        reins_body = reins_engine.get("body") if isinstance(reins_engine.get("body"), dict) else {}
        reported = reins_body.get("state") if reins_engine.get("status") == 200 else None
        state = reported if reported in ("STOPPED", "STARTING", "LOADING", "READY", "ERROR", "UNKNOWN") else "UNKNOWN"
        ready_for_inference = (
            state == "READY"
            and listening is True
            and http_class == "ONLINE"
        )
        if ready_for_inference:
            inference = self._tiny_proof(configured)
        else:
            reasons = []
            if state != "READY":
                reasons.append("reins_engine_state=" + str(state))
            if listening is not True:
                reasons.append("listener_absent")
            if http_class != "ONLINE":
                reasons.append("http_health=" + str(http_class))
            inference = {
                "ok": None,
                "kind": "chat_completion",
                "warning": "NOT_ATTEMPTED",
                "reason": "inference requires READY + listener + HTTP health; " + ", ".join(reasons),
            }
        out = {
            "process_present": bool(listening or pid),
            "pid": pid,
            "start_time": None,
            "listener": {"present": listening, "port": port, "bind": "127.0.0.1"},
            "http_health": {"status": http_status, "class": http_class},
            "inference_proof": inference,
            "served_model": served,
            "configured_model": configured,
            "catalog_identity": None,
            "identity": identity,
            "state": state,
        }
        self._cached = out
        return out

    @guarded(lambda self, *a, **k: self.profile['node_id'], 'INFERENCE', ttl_s=30)
    def _tiny_proof(self, model):
        url = self.profile["engine_base"].rstrip("/") + "/chat/completions"
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": "Reply with exactly: OK"}],
            "max_tokens": 8,
            "temperature": 0,
            "stream": False,
            "chat_template_kwargs": {"enable_thinking": False},
        }
        result = self.http.post_json(url, payload, timeout=12)
        if result.get("status") != 200 or not isinstance(result.get("body"), dict):
            return {"ok": False, "kind": "chat_completion", "warning": result.get("error") or "CHAT_HTTP"}
        body = result["body"]
        served = body.get("model")
        choices = body.get("choices") or []
        message = choices[0].get("message") if choices and isinstance(choices[0], dict) else {}
        text = ""
        if isinstance(message, dict):
            text = message.get("content") or message.get("reasoning_content") or ""
        ok = isinstance(text, str) and bool(text.strip())
        warning = None
        if isinstance(served, str) and served.casefold() != model.casefold():
            warning = "CHAT_PROBE_MODEL_MISMATCH"
            ok = False
        if not ok and warning is None:
            warning = "CHAT_PROBE_EMPTY"
        return {"ok": ok, "kind": "chat_completion", "warning": warning, "served_model": served}


class X1ReservationReader(ReservationSnapshotReader):
    def __init__(self, snapshot_fn=None):
        self._snapshot_fn = snapshot_fn

    def read_reservation(self, node):
        if self._snapshot_fn is None:
            try:
                import node_reservation as nr
                store = nr.configured_store()
                wrapped = SnapshotOnlyReservation(store)
                snap = wrapped.snapshot("X1")
            except Exception as exc:
                return {
                    "ra1_reachable": False,
                    "authenticated_snapshot": False,
                    "state": None,
                    "fail_closed": True,
                    "uncertainty": type(exc).__name__,
                    "action": "snapshot_only",
                }
        else:
            try:
                wrapped = SnapshotOnlyReservation(type("C", (), {"snapshot": self._snapshot_fn})())
                snap = wrapped.snapshot("X1")
            except Exception as exc:
                return {
                    "ra1_reachable": False,
                    "authenticated_snapshot": False,
                    "state": None,
                    "fail_closed": True,
                    "uncertainty": type(exc).__name__,
                    "action": "snapshot_only",
                }
        record = snap.get("reservation") if isinstance(snap, dict) else None
        return {
            "ra1_reachable": True,
            "authenticated_snapshot": True,
            "state": (record or {}).get("phase") if isinstance(record, dict) else (snap.get("state") if isinstance(snap, dict) else "FREE"),
            "fail_closed": False,
            "uncertainty": None,
            "action": "snapshot_only",
        }


class X1TrustedObservationReader(TrustedObservationReader):
    def read_trusted_observation(self, node):
        return {
            "status": "absent",
            "detail": "X1 Trusted Observation is unsupported/disabled; Doctor does not provision it",
        }


class X1RpcReader(RpcReader):
    def __init__(self, profile=None, tcp=tcp_open, session_fn=None):
        self.profile = profile or X1_PROFILE
        self.tcp = tcp
        self.session_fn = session_fn

    def read_rpc(self, node):
        listening = bool(self.tcp("127.0.0.1", self.profile["superbrain_port"]))
        session = {}
        if self.session_fn:
            try:
                session = self.session_fn() or {}
            except Exception:
                session = {}
        else:
            try:
                from adapters import superbrain
                session = superbrain.evidence_session_facts() or {}
            except Exception:
                session = {}
        state = session.get("state")
        mind = "PRESENT" if session.get("session_id") and state in {"READY", "THINKING", "ASSEMBLING"} else (
            "MISSING" if listening else "NOT_APPLICABLE"
        )
        distributed = "READY" if state in {"READY", "THINKING"} else (
            "ERROR" if state == "ERROR" else ("OFFLINE" if listening else "NOT_APPLICABLE")
        )
        return {
            "kind": "independent_model_worker",
            "sidecar_present": None,
            "superbrain_mind": mind,
            "coordinator_state": state or ("LISTENER" if listening else "OFFLINE"),
            "distributed_model": distributed,
            "superbrain_listener": {"present": listening, "port": self.profile["superbrain_port"]},
        }


def x1_collectors(*, http=None, tcp=tcp_open, snapshot_fn=None, session_fn=None, pid_lookup=_listening_pid):
    http = http or HttpTransport()
    return ReadOnlyCollectors([
        X1HostReader(tcp=tcp),
        X1ReinsReader(http=http),
        X1DesiredReader(http=http),
        X1EngineProbe(http=http, tcp=tcp, pid_lookup=pid_lookup),
        X1ReservationReader(snapshot_fn=snapshot_fn),
        X1TrustedObservationReader(),
        X1RpcReader(tcp=tcp, session_fn=session_fn),
    ])


def observe_x1(*, http=None, tcp=tcp_open, snapshot_fn=None, session_fn=None, pid_lookup=_listening_pid, observed_at=None):
    collectors = x1_collectors(
        http=http, tcp=tcp, snapshot_fn=snapshot_fn,
        session_fn=session_fn, pid_lookup=pid_lookup,
    )
    node = {
        "node_id": "X1",
        "role": "independent_model_worker",
        "host": {},
        "reins": {},
        "engine": {},
        "reservation": {},
        "trusted_observation": {},
        "rpc": {},
    }
    snapshot = collect_snapshot([node], collectors, observed_at=observed_at or _now())
    snapshot["doctor_live_contract"] = R02_CONTRACT
    snapshot["scope"] = "X1"
    snapshot["depends_on"] = "AI_NATION_DOCTOR_ENGINEER_FOUNDATION_R0.1"
    return snapshot


def run_x1_doctor(*, http=None, tcp=tcp_open, snapshot_fn=None, session_fn=None):
    """Bounded live Doctor run. Output only through the trusted isolate."""
    isolate = allocate()
    snapshot = observe_x1(http=http, tcp=tcp, snapshot_fn=snapshot_fn, session_fn=session_fn)
    report = diagnose(snapshot)
    report["live_scope"] = "X1"
    report["doctor_live_contract"] = R02_CONTRACT
    isolate.write_text("doctor-live-x1.json", json.dumps(report, indent=2, ensure_ascii=True, default=str) + "\n")
    summary = {
        "isolate": str(isolate.root),
        "observed_at": report.get("observed_at"),
        "severity": report.get("severity"),
        "confidence": report.get("confidence"),
        "findings": [{"code": f["code"], "severity": f["severity"], "inferred": f["inferred_diagnosis"]} for f in report.get("findings") or []],
        "worker_healthy": (report.get("fleet") or {}).get("X1", {}).get("worker_healthy"),
        "evidence_complete": (report.get("fleet") or {}).get("X1", {}).get("evidence_complete"),
        "inference": (report.get("fleet") or {}).get("X1", {}).get("engine", {}).get("inference_proof"),
        "to": (report.get("fleet") or {}).get("X1", {}).get("trusted_observation"),
    }
    isolate.write_text("doctor-live-x1.summary.json", json.dumps(summary, indent=2, ensure_ascii=True, default=str) + "\n")
    return report, isolate, summary


def run_x1_engineer(report, *, provider=None, source_root=None):
    """Proposal-only Engineer from a live Doctor report. Isolate output only."""
    from nation_self_eng.engineer import propose
    isolate = allocate()
    packet = propose(report, source_root=source_root, provider=provider, generate_workspace=True)
    isolate.write_text("engineer-live-x1.envelope.json", json.dumps(packet.get("envelope") or {}, indent=2, ensure_ascii=True, default=str) + "\n")
    isolate.write_text("engineer-live-x1.advisory.json", json.dumps(packet.get("model_advisory") or {}, indent=2, ensure_ascii=True, default=str) + "\n")
    isolate.write_text("engineer-live-x1.context.json", json.dumps(packet.get("context_log") or {}, indent=2, ensure_ascii=True, default=str) + "\n")
    isolate.write_text("engineer-live-x1.safety.json", json.dumps(packet.get("safety") or {}, indent=2, ensure_ascii=True, default=str) + "\n")
    isolate.write_text("engineer-live-x1.packet.json", json.dumps(
        {k: v for k, v in packet.items() if k != "llm_text"}, indent=2, ensure_ascii=True, default=str) + "\n")
    if packet.get("llm_text"):
        isolate.write_text("engineer-live-x1.llm.txt", str(packet["llm_text"]))
    return packet, isolate
