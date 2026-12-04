"""REINS Operations — Phase 6.5.

The Control Center already knew whether REINS answered. It did not know
whether REINS answered *us*. After the bearer token was rotated, the node
cards kept showing a cached ONLINE while every fresh protected probe returned
401. This module exists to make that impossible.

Six facts are reported separately and are never collapsed into one lamp:

    MACHINE ONLINE          something on that box answered a socket
    REINS ONLINE            the agent's unauthenticated /health answered
    REINS AUTHENTICATED     a PROTECTED endpoint accepted our credential
    PRODUCTION ENGINE       the engine's own state, from /engine/status only
    OWNERSHIP               whether REINS positively manages that process
    FRESHNESS               how old the evidence is, and whether it is failing

Freshness rule, stated once and enforced everywhere below: a fresh failure
always supersedes a stale success. The cache may serve a recent success; it
may never serve a success after a newer probe has failed. When that happens
the record says so explicitly (`superseded_stale_success`) so the interface
can shout rather than quietly go green.

Credential handling: the token is read by adapters/reins.py and never leaves
it. This module can describe the credential — present, length, one-way
fingerprint — but has no way to obtain its value and never logs anything
about a request other than its status code.
"""

from __future__ import annotations

import hashlib
import copy
import socket
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any

import cc_config
from adapters import audit
from adapters import reins as reins_adapter

# ---------------------------------------------------------------------------
# Vocabulary
# ---------------------------------------------------------------------------

# Machine reachability — a separate fact from REINS.
MACHINE_ONLINE = "ONLINE"
MACHINE_OFFLINE = "OFFLINE"
MACHINE_UNKNOWN = "UNKNOWN"

# REINS link + credential, as one ordered ladder.
REINS_NOT_CONFIGURED = "NOT_CONFIGURED"
REINS_UNREACHABLE = "UNREACHABLE"
REINS_DEGRADED = "DEGRADED"
REINS_AUTH_FAILED = "AUTH_FAILED"
REINS_AUTH_DISABLED = "AUTH_DISABLED"
REINS_AUTHENTICATED = "AUTHENTICATED"

REINS_STATES = (REINS_NOT_CONFIGURED, REINS_UNREACHABLE, REINS_DEGRADED,
                REINS_AUTH_FAILED, REINS_AUTH_DISABLED, REINS_AUTHENTICATED)

# Production engine — never inferred from REINS being up.
ENGINE_STOPPED = "STOPPED"
ENGINE_STARTING = "STARTING"
ENGINE_LOADING = "LOADING"
ENGINE_READY = "READY"
ENGINE_ERROR = "ERROR"
ENGINE_UNKNOWN = "UNKNOWN"

ENGINE_STATES = (ENGINE_STOPPED, ENGINE_STARTING, ENGINE_LOADING,
                 ENGINE_READY, ENGINE_ERROR, ENGINE_UNKNOWN)
ENGINE_TRANSITIONAL = frozenset({ENGINE_STARTING, ENGINE_LOADING})

# Freshness of any single probe.
FRESH = "FRESH"
STALE = "STALE"
PROBING = "PROBING"
FAILED = "FAILED"

# Whether REINS positively manages the engine process.
OWN_CONFIRMED = "CONFIRMED"
OWN_REFUSED = "REFUSED"
OWN_UNKNOWN = "UNKNOWN"
OWN_NOTHING_RUNNING = "NOTHING_RUNNING"

ACTIONS = ("start", "stop", "restart", "restore", "switch")

# A probe younger than this is reused; older than STALE_AFTER_S it is shown as
# stale rather than presented as current truth.
CACHE_TTL_S = 6.0
STALE_AFTER_S = 30.0

# Protected endpoints are the only proof of authentication. /health is
# deliberately unauthenticated on the agent, so a 200 from it proves nothing
# about our credential.
HEALTH_TIMEOUT_S = 3.0
PROTECTED_TIMEOUT_S = 10.0

# After a lifecycle action, a node caught mid-transition gets this long to
# settle before its state is judged. Bounded on purpose: waiting forever would
# turn "not verified" into "still checking" indefinitely.
SETTLE_WINDOW_S = 45.0
SETTLE_POLL_S = 1.5

_lock = threading.RLock()
_cache: dict[str, dict[str, Any]] = {}
_evidence_last_success: dict[str, str] = {}
_operations: dict[str, dict[str, Any]] = {}
_node_busy: dict[str, str] = {}       # node id -> operation id


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Injectable I/O seams
# ---------------------------------------------------------------------------

def _tcp_open(host: str, port: int, timeout: float = 2.0) -> bool:
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True
    except Exception:
        return False


def _call(url: str, method: str = "GET", body: dict | None = None,
          timeout: float = PROTECTED_TIMEOUT_S) -> tuple[int, Any, float]:
    """Authenticated call plus measured latency. Token handling stays inside
    adapters/reins.py; nothing about the credential is visible here."""
    started = time.monotonic()
    status, payload = reins_adapter._call(url, method=method, body=body, timeout=timeout)
    return status, payload, round((time.monotonic() - started) * 1000, 1)


# ---------------------------------------------------------------------------
# Credential posture — describable, never readable
# ---------------------------------------------------------------------------

def token_posture() -> dict[str, Any]:
    """What we can say about the credential without ever exposing it.

    The fingerprint is a truncated one-way SHA-256 digest, useful only for
    answering "is the X1 using the same token I just deployed to MSI?" It
    cannot be reversed and is never accepted as input anywhere.
    """
    token = reins_adapter._token()
    if not token:
        return {"present": False, "auth_enabled": False, "bytes": None,
                "fingerprint": None,
                "note": "no REINS credential configured on the control center"}
    digest = hashlib.sha256(token.encode("utf-8")).hexdigest()[:12]
    del token
    return {
        "present": True,
        "auth_enabled": True,
        "bytes": None,
        "fingerprint": digest,
        "fingerprint_algorithm": "sha256/12",
        "note": "token value is never returned by this API",
    }


def _token_bytes() -> int | None:
    token = reins_adapter._token()
    return len(token.encode("utf-8")) if token else None


def credential_summary() -> dict[str, Any]:
    out = token_posture()
    out["bytes"] = _token_bytes()
    return out


# ---------------------------------------------------------------------------
# Node inventory
# ---------------------------------------------------------------------------

def reins_nodes() -> list[dict[str, Any]]:
    """Nodes that have a REINS agent configured, in board order."""
    order = {"X1": 0, "DESKTOP": 1, "MSI": 2, "MAC": 3}
    nodes = [n for n in cc_config.node_definitions() if n.get("reins_url")]
    return sorted(nodes, key=lambda n: order.get(n["id"], 99))


def unmanaged_nodes() -> list[dict[str, Any]]:
    """Nodes with no REINS agent configured at all — presented as
    DIRECT / OPERATOR MANAGED, never as broken."""
    return [n for n in cc_config.node_definitions() if not n.get("reins_url")]


# Phase 6.6: REINS states in which a node is genuinely under management.
MANAGED_STATES = frozenset({REINS_AUTHENTICATED, REINS_AUTH_DISABLED})


def presentation_for(record: dict[str, Any], node: dict[str, Any]) -> dict[str, Any]:
    """First-class node, or a machine we simply do not manage yet?

    The Mac gains REINS by being installed on, and until that happens an
    absent agent is the *pre-deployment* state rather than an outage. So a
    node flagged `reins_optional` falls back to DIRECT · OPERATOR MANAGED —
    the truthful Phase 6.5 presentation — instead of lighting up red.

    This grace is deliberately not extended to the Windows workers. An
    unreachable MSI is a real problem and has to look like one; softening it
    would reintroduce exactly the reassuring-but-wrong shape this console
    exists to eliminate. Note also that the fallback applies only to an ABSENT
    agent: once a Mac agent answers, an authentication failure on it is a red
    failure like anywhere else.
    """
    state = record["reins"]["state"]
    if state in MANAGED_STATES:
        return {"management": "REINS", "first_class": True,
                "presentation": None, "reason": None}
    if node.get("reins_optional") and state in (REINS_NOT_CONFIGURED,
                                                REINS_UNREACHABLE):
        return {
            "management": "DIRECT",
            "first_class": False,
            "presentation": (node.get("reins_absent_presentation")
                             or "DIRECT · OPERATOR MANAGED"),
            "reason": (node.get("reins_absent_reason")
                       or "no REINS agent is deployed on this machine yet"),
            "awaiting_deployment": True,
        }
    return {"management": "REINS", "first_class": True,
            "presentation": None, "reason": None}


def _node_def(node_id: str) -> dict[str, Any] | None:
    for node in cc_config.node_definitions():
        if node["id"] == node_id:
            return node
    return None


def _host_of(url: str | None) -> tuple[str | None, int | None]:
    if not url:
        return None, None
    rest = url.split("://", 1)[-1].split("/", 1)[0]
    if ":" in rest:
        host, _sep, port = rest.rpartition(":")
        try:
            return host, int(port)
        except ValueError:
            return rest, None
    return rest, None


# ---------------------------------------------------------------------------
# Ownership
# ---------------------------------------------------------------------------

def assess_ownership(engine: dict[str, Any]) -> dict[str, Any]:
    """Does REINS positively manage the engine process?

    Being able to talk to REINS says nothing about this. What matters is a
    live managed PID. An engine that is healthy while REINS holds no managed
    PID is somebody else's process — most plausibly a hand-started launcher or,
    on the Desktop, an Unsloth Studio child. Lifecycle control over such a
    process is refused, because the only way to stop it would be an image-wide
    kill, and this system does not do that.
    """
    state = engine.get("state")
    healthy = engine.get("engine_healthy")
    pid = engine.get("pid")
    pid_alive = engine.get("pid_alive")
    unmanaged = list(engine.get("unmanaged_pids") or [])

    if state == ENGINE_UNKNOWN:
        return {"ownership": OWN_UNKNOWN, "pid": pid, "unmanaged_pids": unmanaged,
                "reason": "engine state could not be read, so ownership is unknown"}
    if not healthy and state in (ENGINE_STOPPED,):
        return {"ownership": OWN_NOTHING_RUNNING, "pid": None,
                "unmanaged_pids": unmanaged,
                "reason": "no engine is running — there is nothing to own"}
    if pid and pid_alive:
        reason = f"REINS manages pid {pid}"
        if unmanaged:
            reason += (f"; {len(unmanaged)} unrelated same-image process"
                       f"{'es' if len(unmanaged) > 1 else ''} are present and "
                       "will not be touched")
        return {"ownership": OWN_CONFIRMED, "pid": pid,
                "unmanaged_pids": unmanaged, "reason": reason}
    if healthy and not pid:
        return {"ownership": OWN_REFUSED, "pid": None, "unmanaged_pids": unmanaged,
                "reason": ("the engine is serving but REINS holds no managed PID — "
                           "it did not start this process and refuses to stop it")}
    if pid and pid_alive is False:
        return {"ownership": OWN_REFUSED, "pid": pid, "unmanaged_pids": unmanaged,
                "reason": f"the PID REINS believed it managed ({pid}) is no longer alive"}
    return {"ownership": OWN_UNKNOWN, "pid": pid, "unmanaged_pids": unmanaged,
            "reason": "insufficient evidence to establish process ownership"}


# ---------------------------------------------------------------------------
# The probe
# ---------------------------------------------------------------------------

def _blank_engine() -> dict[str, Any]:
    return {
        "state": ENGINE_UNKNOWN, "engine_healthy": None, "busy": None,
        "busy_reason": None, "pid": None, "pid_alive": None,
        "unmanaged_pids": [], "loaded_model": None, "loaded_model_display": None,
        "configured_default_model": None, "detected_model_ids": [],
        "backend": None, "backend_control": None, "last_error": None,
        "state_since": None, "endpoint": None, "port": None,
        "health_checked_at": None, "probe_error": None,
    }


def probe(node_id: str) -> dict[str, Any]:
    """One complete, FRESH evidence gathering pass for a node. Never raises.

    Wrapped so that the presentation verdict is applied to EVERY outcome —
    including the early returns for an unreachable or unauthenticated agent,
    which is precisely where the Mac's pre-deployment fallback matters.
    """
    return _finalise(_probe_raw(node_id), _node_def(node_id))


def _probe_raw(node_id: str) -> dict[str, Any]:
    node = _node_def(node_id)
    base = reins_adapter.reins_url_for(node_id)
    started = time.time()
    host, reins_port = _host_of(base)

    record: dict[str, Any] = {
        "node": node_id,
        "display_name": (node or {}).get("display_name") or node_id,
        "machine_description": (node or {}).get("machine"),
        "probed_at": _now(),
        "probed_monotonic": started,
        "machine": {"state": MACHINE_UNKNOWN, "evidence": []},
        "reins": {
            "state": REINS_NOT_CONFIGURED, "configured": bool(base),
            # M1 adaptive node: identity evidence on ONE local monotonic clock.
            "probe_started_mono": time.monotonic(), "node_id": None,
            "identity_mono": None, "identity_at": None,
            "endpoint": base, "host": host, "port": reins_port,
            "version": None, "capabilities": [], "agent_pid": None,
            "uptime_s": None, "auth_enabled": None, "latency_ms": None,
            "http_status": None, "detail": None,
        },
        "engine": _blank_engine(),
        "ownership": {"ownership": OWN_UNKNOWN, "reason": "not probed",
                      "pid": None, "unmanaged_pids": []},
        "controls": {},
        "catalog": {"models": [], "error": None, "http_status": None},
        "credential": credential_summary(),
    }

    if not base:
        record["reins"]["detail"] = "no REINS agent configured for this node"
        record["machine"]["state"] = MACHINE_UNKNOWN
        record["machine"]["evidence"].append("no REINS endpoint to probe")
        record["controls"] = _controls(record)
        return record

    # --- 1. machine: a socket that accepts is proof the box is up ----------
    if host and reins_port and _tcp_open(host, reins_port, 2.0):
        record["machine"]["state"] = MACHINE_ONLINE
        record["machine"]["evidence"].append(f"tcp {host}:{reins_port} accepted")
    else:
        record["machine"]["state"] = MACHINE_OFFLINE
        record["machine"]["evidence"].append(
            f"tcp {host}:{reins_port} refused or timed out")

    # --- 2. REINS reachable: unauthenticated liveness -----------------------
    status, payload, ms = _call(base + "/health", timeout=HEALTH_TIMEOUT_S)
    record["reins"]["latency_ms"] = ms
    record["reins"]["http_status"] = status
    reachable = status == 200 and isinstance(payload, dict) and payload.get("agent") == "reins"
    if not reachable:
        record["reins"]["state"] = REINS_UNREACHABLE
        record["reins"]["detail"] = ("no answer from the REINS agent"
                                     if status == 0 else
                                     f"unexpected reply from {base}/health (HTTP {status})")
        record["ownership"] = assess_ownership(record["engine"])
        record["controls"] = _controls(record)
        return record

    record["reins"]["version"] = payload.get("version")
    record["reins"]["capabilities"] = list(payload.get("capabilities") or [])
    # REINS answering /health proves the machine is up even if the earlier TCP
    # attempt lost a race.
    if record["machine"]["state"] != MACHINE_ONLINE:
        record["machine"]["state"] = MACHINE_ONLINE
        record["machine"]["evidence"].append("REINS /health answered")

    # --- 3. authentication: only a PROTECTED endpoint can prove this --------
    status, payload, ms = _call(base + "/system", timeout=PROTECTED_TIMEOUT_S)
    record["reins"]["latency_ms"] = ms
    record["reins"]["http_status"] = status
    if status == 401:
        record["reins"]["state"] = REINS_AUTH_FAILED
        record["reins"]["auth_enabled"] = True
        record["reins"]["detail"] = (
            "the agent is up and rejected our credential (HTTP 401) — the "
            "control center's token does not match this node's token")
        record["ownership"] = assess_ownership(record["engine"])
        record["controls"] = _controls(record)
        return record
    if status != 200 or not isinstance(payload, dict):
        record["reins"]["state"] = REINS_DEGRADED
        record["reins"]["detail"] = (
            f"the agent answered /health but /system returned HTTP {status}")
        record["ownership"] = assess_ownership(record["engine"])
        record["controls"] = _controls(record)
        return record

    # The authenticated identity observation is timestamped HERE, when /system
    # answered — later telemetry/engine reads must not make it look fresher.
    record["reins"]["identity_mono"] = time.monotonic()
    record["reins"]["identity_at"] = _now()
    record["reins"]["node_id"] = payload.get("node_id")
    auth_enabled = payload.get("auth_enabled")
    record["reins"]["auth_enabled"] = auth_enabled
    record["reins"]["agent_pid"] = payload.get("agent_pid")
    record["reins"]["uptime_s"] = payload.get("reins_uptime_s")
    if payload.get("capabilities"):
        record["reins"]["capabilities"] = list(payload["capabilities"])
    record["reins"]["rpc_configured"] = payload.get("rpc_configured")
    record["reins"]["rpc_lifecycle"] = payload.get("rpc_lifecycle")
    record["reins"]["platform"] = payload.get("platform")
    record["reins"]["capability_detail"] = payload.get("capability_detail")
    record["reins"]["engine_control_refused_reason"] = payload.get(
        "engine_control_refused_reason")
    record["reins"]["backend"] = payload.get("backend")
    engine_port = payload.get("engine_port")

    if auth_enabled is False:
        record["reins"]["state"] = REINS_AUTH_DISABLED
        record["reins"]["detail"] = (
            "this agent accepts unauthenticated control — it is running with "
            "no token configured")
    else:
        record["reins"]["state"] = REINS_AUTHENTICATED
        record["reins"]["detail"] = "a protected endpoint accepted our credential"

    # --- 3b. optional authenticated memory/telemetry (same session, no GET) -
    # Evidence GETs never call this. Failures leave memory unknown.
    record["telemetry"] = None
    try:
        # Evidence-only sample: use health-class timeout so telemetry cannot
        # consume the lifecycle protected timing budget. Failure -> memory unknown.
        t_status, t_payload, _t_ms = _call(base + "/system/telemetry",
                                           timeout=HEALTH_TIMEOUT_S)
        if t_status == 200 and isinstance(t_payload, dict):
            from adapters.execution_identity import normalize_memory_telemetry
            incarnation = {
                "agent_pid": record["reins"].get("agent_pid"),
                "uptime_s": record["reins"].get("uptime_s"),
                "reins_version": record["reins"].get("version"),
                "platform": record["reins"].get("platform"),
                "backend": record["reins"].get("backend"),
                "node_id": t_payload.get("node_id") or node_id,
            }
            record["telemetry"] = normalize_memory_telemetry(
                t_payload, at=t_payload.get("at") or record.get("probed_at"),
                source="reins_system_telemetry", node_id=node_id,
                incarnation=incarnation)
            record["reins"]["telemetry_node_id"] = t_payload.get("node_id")
        else:
            record["reins"]["telemetry_error"] = f"HTTP {t_status}"
    except Exception as exc:
        record["reins"]["telemetry_error"] = f"{type(exc).__name__}"

    # --- 4. production engine: from /engine/status, and nowhere else --------
    status, payload, _ms = _call(base + "/engine/status", timeout=PROTECTED_TIMEOUT_S)
    engine = record["engine"]
    if status == 200 and isinstance(payload, dict):
        state = str(payload.get("state") or ENGINE_UNKNOWN)
        engine.update({
            "state": state if state in ENGINE_STATES else ENGINE_UNKNOWN,
            "engine_healthy": payload.get("engine_healthy"),
            "busy": payload.get("busy"),
            "busy_reason": payload.get("busy_reason"),
            "pid": payload.get("pid"),
            "pid_alive": payload.get("pid_alive"),
            "unmanaged_pids": list(payload.get("unmanaged_pids") or []),
            "loaded_model": payload.get("loaded_model"),
            "loaded_model_display": payload.get("loaded_model_display"),
            "configured_default_model": payload.get("configured_default_model"),
            "detected_model_ids": list(payload.get("detected_model_ids") or []),
            "backend": payload.get("backend"),
            "backend_control": payload.get("backend_control"),
            "last_error": payload.get("last_error"),
            "health_checked_at": record["probed_at"],
        })
        transition = payload.get("last_transition") or {}
        if isinstance(transition, dict) and transition.get("state") == engine["state"]:
            engine["state_since"] = transition.get("at")
        if engine_port:
            engine["port"] = engine_port
            engine["endpoint"] = f"{host}:{engine_port}" if host else str(engine_port)
    elif status == 401:
        engine["state"] = ENGINE_UNKNOWN
        engine["probe_error"] = "engine status refused our credential (HTTP 401)"
    else:
        engine["state"] = ENGINE_UNKNOWN
        engine["probe_error"] = f"engine status probe failed (HTTP {status})"

    # --- 4b. model catalog: the node's own /models, unchanged ------------
    # Read-only. The catalog is what the operator selects from; switchability
    # is decided by REINS, never re-derived here or in the browser.
    record["catalog"] = _probe_catalog(base)

    record["ownership"] = assess_ownership(engine)
    record["controls"] = _controls(record)
    return record


def _probe_catalog(base: str) -> dict[str, Any]:
    """GET /models. A failure is a reportable state, never an exception and
    never an empty catalog pretending the node has no models."""
    status, payload, _ms = _call(base + "/models", timeout=PROTECTED_TIMEOUT_S)
    if status == 200 and isinstance(payload, dict):
        models = payload.get("models")
        if isinstance(models, list):
            return {"models": [m for m in models if isinstance(m, dict)],
                    "error": None, "http_status": status}
        return {"models": [], "error": "malformed catalog payload",
                "http_status": status}
    return {"models": [], "error": f"catalog probe failed (HTTP {status})",
            "http_status": status}


def _finalise(record: dict[str, Any], node: dict[str, Any] | None) -> dict[str, Any]:
    """Attach the presentation verdict and capability view to a probe."""
    record["capabilities"] = list(record["reins"].get("capabilities") or [])
    record["platform"] = record["reins"].get("platform")
    record.update(presentation_for(record, node or {}))
    return record


# ---------------------------------------------------------------------------
# What the operator is allowed to press, and why not
# ---------------------------------------------------------------------------

_NO_ENVIRONMENT = object()


def _controls(record: dict[str, Any], environment: Any = _NO_ENVIRONMENT) -> dict[str, Any]:
    """Per-action permission, then the M1 environment gate as a final NARROWING.

    The existing ladder is evaluated unchanged and every existing refusal keeps
    its own reason. For a node with configured environments, an action the
    ladder allows is additionally refused unless the newest coherent
    environment result says the dispatch environment is freshly confirmed and
    admitted. A node with environments but no result attached fails closed.
    """
    out = _controls_ladder(record)
    from adapters import node_environment
    if not node_environment.configured(record["node"]):
        return out
    view = None if environment is _NO_ENVIRONMENT else environment
    ok, why = (node_environment.admission(view) if view is not None
               else (False, "environment not resolved for this record — control refused"))
    if not ok:
        for action in ACTIONS:
            if (out.get(action) or {}).get("allowed"):
                out[action] = {"allowed": False, "reason": why}
    out["environment_gate"] = {"allowed": ok, "reason": why}
    return out


def _controls_ladder(record: dict[str, Any]) -> dict[str, Any]:
    """Per-action permission with a stated reason for every refusal. The
    interface renders these directly, so every dead button explains itself."""
    reins = record["reins"]
    engine = record["engine"]
    own = record["ownership"]["ownership"]
    busy_op = _node_busy.get(record["node"])

    def deny(reason: str) -> dict[str, Any]:
        return {"allowed": False, "reason": reason}

    def allow(reason: str) -> dict[str, Any]:
        return {"allowed": True, "reason": reason}

    out: dict[str, Any] = {"busy_operation": busy_op}

    if reins["state"] == REINS_NOT_CONFIGURED:
        blocked = deny("this node has no REINS agent — it is operator managed")
    elif reins["state"] == REINS_UNREACHABLE:
        blocked = deny("REINS is unreachable — no control path exists right now")
    elif reins["state"] == REINS_AUTH_FAILED:
        blocked = deny("REINS rejected our credential — control is refused until "
                       "authentication succeeds")
    elif reins["state"] == REINS_DEGRADED:
        blocked = deny("REINS answered its liveness probe but its protected API "
                       "did not — control is refused")
    elif engine.get("backend_control") is False:
        blocked = deny(reins.get("engine_control_refused_reason")
                       or "this node's backend is status-only; REINS reports no "
                          "engine-control capability")
    elif busy_op:
        blocked = deny("another lifecycle operation is already running on this node")
    elif engine.get("busy"):
        blocked = deny(f"REINS reports the node busy: {engine.get('busy_reason')}")
    else:
        blocked = None

    if blocked is not None:
        for action in ACTIONS:
            out[action] = dict(blocked)
        return out

    state = engine["state"]

    if state == ENGINE_UNKNOWN:
        unknown = deny("the engine's own state could not be read — refusing to act "
                       "on an unknown state")
        for action in ACTIONS:
            out[action] = dict(unknown)
        return out

    stopped = state in (ENGINE_STOPPED, ENGINE_ERROR)
    out["start"] = (allow("engine is not running — start is safe")
                    if stopped else
                    deny(f"engine is already {state}"))
    out["restore"] = (allow("start the configured production model and verify it")
                      if stopped else
                      deny(f"nothing to restore — engine is {state}"))

    if own == OWN_CONFIRMED:
        out["stop"] = allow("REINS owns this process and can stop it safely")
        out["restart"] = allow("REINS owns this process and can restart it safely")
    elif own == OWN_NOTHING_RUNNING:
        out["stop"] = deny("no engine is running")
        out["restart"] = deny("no engine is running — use START instead")
    else:
        reason = record["ownership"]["reason"]
        out["stop"] = deny(f"REINS does not own this process: {reason}")
        out["restart"] = deny(f"REINS does not own this process: {reason}")

    # SWITCH MODEL — a lifecycle action like the others, refused through the
    # same ladder. Per-model switchability is REINS's answer (catalog
    # `switchable` + `reason`); this only decides whether the node can be
    # asked at all.
    if own != OWN_CONFIRMED:
        out["switch"] = deny(
            "no engine is running — use START instead"
            if own == OWN_NOTHING_RUNNING else
            f"REINS does not own this process: {record['ownership']['reason']}")
    elif state != ENGINE_READY:
        out["switch"] = deny(f"engine is {state} — it must be READY before a "
                             "model switch")
    elif not [m for m in (record.get("catalog") or {}).get("models") or []
              if m.get("switchable")]:
        out["switch"] = deny((record.get("catalog") or {}).get("error")
                             or "no switchable model in this node's catalog")
    else:
        out["switch"] = allow("REINS owns this engine and can load a different "
                              "model from its catalog")
    return out


# ---------------------------------------------------------------------------
# Cache with the fresh-failure-wins rule
# ---------------------------------------------------------------------------

def _rank(record: dict[str, Any]) -> int:
    return REINS_STATES.index(record["reins"]["state"])


def _decorate(record: dict[str, Any], *, cached: bool) -> dict[str, Any]:
    age = max(0.0, time.time() - float(record.get("probed_monotonic") or time.time()))
    out = dict(record)
    out.pop("probed_monotonic", None)
    out["age_s"] = round(age, 1)
    out["cached"] = cached
    ok = record["reins"]["state"] in (REINS_AUTHENTICATED, REINS_AUTH_DISABLED)
    if not ok:
        out["freshness"] = FAILED
    elif age > STALE_AFTER_S:
        out["freshness"] = STALE
    else:
        out["freshness"] = FRESH
    from adapters import node_environment
    if node_environment.configured(record["node"]):
        env = node_environment.current(record["node"])
        out["environment"] = env
        out["controls"] = _controls(record, env)
    else:
        out["controls"] = _controls(record)
    return out


def status(node_id: str, force: bool = False) -> dict[str, Any]:
    """Node status, honouring the rule that a fresh failure beats a stale
    success. A cached success is only reused inside the short TTL, and a probe
    that fails always replaces whatever the cache held.

    Probes overlap in practice — the page polls on a timer, the operator
    presses RE-PROBE, preflight forces a refresh — and they do not finish in
    the order they started: a probe that ends in a 10s timeout began long
    before the fast 401 that overtook it. So the cache is written by
    START TIME, never by arrival order. Without that, a slow SUCCESS landing
    after a fast FAILURE would reinstate the very stale green this module
    exists to abolish.
    """
    with _lock:
        cached = _cache.get(node_id)
    if cached and not force:
        age = time.time() - float(cached["probed_monotonic"])
        if age < CACHE_TTL_S:
            return _decorate(cached, cached=True)

    fresh = probe(node_id)
    with _lock:
        previous = _cache.get(node_id)
        # Only a probe that STARTED later may replace what the cache holds.
        superseded_by_newer = (
            previous is not None
            and float(previous["probed_monotonic"]) > float(fresh["probed_monotonic"])
        )
        if not superseded_by_newer:
            _cache[node_id] = fresh
            if (fresh.get("reins", {}).get("state") in {REINS_AUTHENTICATED, REINS_AUTH_DISABLED}
                    and not fresh.get("engine", {}).get("probe_error")):
                _evidence_last_success[node_id] = fresh.get("probed_at")

    if superseded_by_newer:
        # This result is genuinely out of date the moment it arrives; return
        # the newer reading rather than our own stale one.
        out = _decorate(previous, cached=True)
        out["overtaken"] = {
            "note": ("a probe that started later has already reported — that "
                     "newer reading is what is shown"),
        }
        return out

    out = _decorate(fresh, cached=False)

    # The incident this phase exists to prevent: the previous view said we were
    # authenticated, this one does not. Say so loudly instead of averaging.
    if previous is not None and _rank(previous) > _rank(fresh):
        out["superseded_stale_success"] = {
            "previous_state": previous["reins"]["state"],
            "previous_at": previous["probed_at"],
            "note": ("a fresh probe is worse than the last one — the newer, "
                     "failing result is what is shown"),
        }
    return out


def status_after_round(node_id: str) -> dict[str, Any]:
    """The dispatch record held in the cache right after an environment round
    (the round's own probe, or a probe that started later), decorated with the
    newest environment result. No TTL re-probe: a slow round must not be paired
    with a probe taken outside it."""
    with _lock:
        cached = _cache.get(node_id)
    if cached is None:
        return status(node_id, force=True)
    return _decorate(cached, cached=True)


def cached_evidence() -> dict[str, Any]:
    """Phase 1A/1B cache snapshot only: no probe, decoration, policy, or I/O.

    Dual-boot nodes also carry the newest published environment result (no I/O;
    node_environment.current) so Doctor can tell a confirmed other-OS boot from
    a lost control plane."""
    with _lock:
        out = {nid: {"latest": copy.deepcopy({
                    "probed_at": record.get("probed_at"),
                    "reins": {"state": record.get("reins", {}).get("state"),
                              "agent_pid": record.get("reins", {}).get("agent_pid"),
                              "uptime_s": record.get("reins", {}).get("uptime_s"),
                              "version": record.get("reins", {}).get("version"),
                              "platform": record.get("reins", {}).get("platform"),
                              "backend": record.get("reins", {}).get("backend"),
                              "telemetry_node_id": record.get("reins", {}).get("telemetry_node_id"),
                              "telemetry_error": record.get("reins", {}).get("telemetry_error")},
                    "engine": {key: record.get("engine", {}).get(key) for key in
                               ("state", "engine_healthy", "probe_error", "loaded_model")},
                    "memory_sample": record.get("telemetry")}),
                      "last_success_at": _evidence_last_success.get(nid)}
               for nid, record in _cache.items()}
    from adapters import node_environment
    for nid, entry in out.items():
        if node_environment.configured(nid):
            entry["environment"] = _environment_evidence(node_environment.current(nid))
    return out


def _environment_evidence(view: dict[str, Any] | None) -> dict[str, Any] | None:
    """Compact, copy-only environment facts for Doctor (no endpoint facts/telemetry)."""
    if not isinstance(view, dict):
        return None
    return {"state": view.get("state"), "current": view.get("current"), "label": view.get("label"),
            "reason": view.get("reason"), "identity_age_s": view.get("identity_age_s"),
            "fresh_s": view.get("fresh_s"),
            "environments": {name: {"label": e.get("label"), "platform": e.get("platform"),
                                    "dispatch": e.get("dispatch")}
                             for name, e in (view.get("environments") or {}).items()
                             if isinstance(e, dict)}}


def status_all(force: bool = False) -> dict[str, Any]:
    """Every REINS node, probed CONCURRENTLY.

    Serially, one unresponsive node's timeouts (2s tcp + 3s health + 10s
    /system + 10s /engine/status) would be paid again for every other node,
    making a single call tens of seconds long — slow enough that callers time
    out and slow enough to widen the window in which probes overlap. Each node
    is independent, so they are probed at the same time, exactly as
    health.probe_all already does.
    """
    definitions = reins_nodes()
    if not definitions:
        nodes = []
    else:
        from adapters import node_environment

        def one(n: dict[str, Any]) -> dict[str, Any]:
            # A node with configured environments is refreshed as ONE paired
            # round (dispatch endpoint + observation endpoints); the record is
            # then the round's dispatch probe, decorated with the newest result.
            if node_environment.configured(n["id"]):
                node_environment.refresh(n["id"], force=force)
                return status_after_round(n["id"])
            return status(n["id"], force=force)

        with ThreadPoolExecutor(max_workers=len(definitions)) as pool:
            nodes = list(pool.map(one, definitions))
    fallback = [n for n in nodes if not n.get("first_class")]
    nodes = [n for n in nodes if n.get("first_class")]
    direct = [{
        "node": n["node"],
        "display_name": n.get("display_name") or n["node"],
        "machine_description": n.get("machine_description"),
        "management": "DIRECT",
        "presentation": n.get("presentation") or "DIRECT · OPERATOR MANAGED",
        "reason": n.get("reason") or "",
        "awaiting_deployment": bool(n.get("awaiting_deployment")),
        "endpoint": (n.get("reins") or {}).get("endpoint"),
        **({"environment": n["environment"]} if "environment" in n else {}),
    } for n in fallback] + [{
        "node": n["id"],
        "display_name": n.get("display_name") or n["id"],
        "machine_description": n.get("machine"),
        "management": "DIRECT",
        "presentation": "DIRECT · OPERATOR MANAGED",
        "reason": ("no REINS agent runs on this machine — it is reachable for "
                   "inference and managed by the operator directly"),
        "endpoint": n.get("endpoint"),
    } for n in unmanaged_nodes()]
    authenticated = sum(1 for n in nodes if n["reins"]["state"] == REINS_AUTHENTICATED)
    return {
        "nodes": nodes,
        "direct_nodes": direct,
        "authenticated": authenticated,
        "reins_total": len(nodes),
        "headline": f"{authenticated} / {len(nodes)} REINS authenticated",
        "credential": credential_summary(),
        "checked_at": _now(),
    }


def invalidate(node_id: str | None = None) -> None:
    with _lock:
        if node_id is None:
            _cache.clear()
        else:
            _cache.pop(node_id, None)


# ---------------------------------------------------------------------------
# Lifecycle operations
# ---------------------------------------------------------------------------

OP_REFUSED = "REFUSED"
OP_RUNNING = "RUNNING"
OP_VERIFYING = "VERIFYING"
OP_COMPLETE = "COMPLETE"
OP_FAILED = "FAILED"


def _op(op_id: str) -> dict[str, Any] | None:
    with _lock:
        op = _operations.get(op_id)
        return dict(op) if op else None


def get_operation(op_id: str) -> dict[str, Any] | None:
    return _op(op_id)


def list_operations(limit: int = 20) -> list[dict[str, Any]]:
    with _lock:
        ops = sorted(_operations.values(), key=lambda o: o["started_at"], reverse=True)
        return [dict(o) for o in ops[:max(1, min(int(limit), 100))]]


def _set_op(op_id: str, **fields: Any) -> None:
    with _lock:
        op = _operations.get(op_id)
        if op is not None:
            op.update(fields)


def _expected_identity(engine: dict[str, Any]) -> str | None:
    return engine.get("configured_default_model")


def _catalog_alias(record: dict[str, Any], model_id: str) -> str | None:
    for m in (record.get("catalog") or {}).get("models") or []:
        if m.get("id") == model_id:
            return m.get("alias") or None
    return None


def _verify(node_id: str, action: str, before: dict[str, Any],
            model_id: str | None = None, expected_start_model: str | None = None) -> dict[str, Any]:
    """Verify the outcome by looking, never by assuming the action worked.

    A start that returns 200 proves the request was accepted. Only a fresh
    probe proves the engine came up, and only the reported model identity
    proves the RIGHT engine came up.

    REINS blocks until the engine settles, so one probe is normally enough.
    A node caught mid-transition is given a bounded window to finish rather
    than being judged on a state it was still leaving — waiting for a state to
    settle is observation; assuming it settled would not be.
    """
    after = status(node_id, force=True)
    deadline = time.time() + SETTLE_WINDOW_S
    while (after["engine"]["state"] in ENGINE_TRANSITIONAL
           and time.time() < deadline):
        time.sleep(SETTLE_POLL_S)
        after = status(node_id, force=True)
    engine = after["engine"]
    checks: list[dict[str, Any]] = []
    if expected_start_model is not None:
        checks.append({"name": "pinned start process identity",
                       "ok": (type(engine.get("pid")) is int and engine["pid"] > 0
                              and engine.get("pid_alive") is True
                              and engine.get("configured_default_model") == expected_start_model
                              and engine.get("loaded_model") == expected_start_model),
                       "detail": "Doctor start requires a live managed PID and unchanged default/loaded model"})

    if action in ("start", "restart", "restore", "switch"):
        want = ENGINE_READY
        checks.append({
            "name": "engine state",
            "ok": engine["state"] == want,
            "detail": f"engine is {engine['state']}, expected {want}",
        })
        checks.append({
            "name": "engine health",
            "ok": engine.get("engine_healthy") is True,
            "detail": ("the engine answered its own health endpoint"
                       if engine.get("engine_healthy") else
                       "the engine did not answer its own health endpoint"),
        })
        expected = (model_id if action == "switch"
                    else _expected_identity(before["engine"])
                    or _expected_identity(engine))
        observed = engine.get("loaded_model")
        if expected:
            checks.append({
                "name": "model identity",
                "ok": observed == expected,
                "detail": (f"REINS reports {observed!r}, expected {expected!r}"),
            })
        # SERVED identity — the engine's own /v1/models, not REINS's lifecycle
        # claim. An empty list is UNVERIFIED, never agreement. This check is
        # added for SWITCH only: tightening what START/RESTART/RESTORE must
        # prove is a separate decision, not a side effect of this slice.
        if action == "switch" and expected:
            detected = list(engine.get("detected_model_ids") or [])
            alias = _catalog_alias(after, expected)
            wanted = {expected} | ({alias} if alias else set())
            checks.append({
                "name": "served identity",
                "ok": bool(detected) and bool(wanted & set(detected)),
                "detail": (f"engine serves {detected}, expected one of "
                           f"{sorted(wanted)}" if detected else
                           "UNVERIFIED - the engine reported no served model "
                           "ids, so identity could not be confirmed"),
            })
        if engine.get("endpoint"):
            checks.append({
                "name": "endpoint",
                "ok": engine.get("engine_healthy") is True,
                "detail": f"production endpoint {engine['endpoint']}",
            })
        checks.append({
            "name": "REINS ownership",
            "ok": after["ownership"]["ownership"] == OWN_CONFIRMED,
            "detail": after["ownership"]["reason"],
        })
    elif action == "stop":
        checks.append({
            "name": "engine state",
            "ok": engine["state"] == ENGINE_STOPPED,
            "detail": f"engine is {engine['state']}, expected {ENGINE_STOPPED}",
        })
        checks.append({
            "name": "engine no longer serving",
            "ok": engine.get("engine_healthy") is not True,
            "detail": ("the engine no longer answers its health endpoint"
                       if engine.get("engine_healthy") is not True else
                       "the engine is STILL answering its health endpoint"),
        })
        leftovers = engine.get("unmanaged_pids") or []
        checks.append({
            "name": "no unmanaged leftovers",
            "ok": not leftovers,
            "detail": (f"{len(leftovers)} same-image process(es) remain and were "
                       "deliberately not killed" if leftovers else
                       "no leftover same-image processes"),
        })

    verified = all(c["ok"] for c in checks) if checks else False
    return {"after": after, "checks": checks, "verified": verified}


# CC STOP-DESIRED 2026-11-25 (operator-approved CORE change): a Control Center
# STOP must survive the REINS Next reconciler. rc8's /engine/stop alone leaves
# desired engine = RUNNING, and the reconciler (start-only) brings the engine
# straight back. REINS's own contract (reins-next/api.py) is: persist desired
# STOPPED first, then the explicit rc8 stop. So:
#   stop          -> POST /desired/engine/stop; only if REINS confirms STOPPED
#                    does the rc8 /engine/stop follow (fail closed).
#   start/restore -> rc8 /engine/start as before; once verified READY,
#                    POST /desired/engine/start so the STOPPED intent is cleared
#                    (operator route only; pinned internal starts are unchanged).
#   restart/switch-> unchanged.
# Same bearer credential and transport as every other REINS call
# (reins_adapter._call). No new credential, nothing logged.
DESIRED_SERVICE = "engine"
_DESIRED_WANT = {"stop": "STOPPED", "start": "RUNNING"}


def _desired_intent(node_id: str, verb: str) -> tuple[bool, int, str, dict[str, Any]]:
    """Record the REINS Next desired intent for the production engine.

    Returns (ok, http_status, detail, record). ok only when REINS answered 200
    AND the committed snapshot it returned shows the wanted intent.
    """
    want = _DESIRED_WANT[verb]
    call = f"POST /desired/{DESIRED_SERVICE}/{verb}"
    reins_adapter.refuse_control(node_id)
    base = reins_adapter.reins_url_for(node_id)
    if not base:
        return False, 404, "REINS not configured for this node", {"call": call, "http_status": 404}
    refused = reins_adapter.environment_refusal(node_id)
    if refused is not None:
        st, body = refused
        return False, st, str((body or {}).get("detail") or "environment not admitted"), {"call": call, "http_status": st}
    st, payload = reins_adapter._call(base + f"/desired/{DESIRED_SERVICE}/{verb}", method="POST",
                                      body={}, timeout=reins_adapter.STATUS_TIMEOUT_S)
    services = payload.get("services") if isinstance(payload, dict) else None
    entry = services.get(DESIRED_SERVICE) if isinstance(services, dict) else None
    intent = entry.get("intent") if isinstance(entry, dict) else None
    record = {"call": call, "http_status": st, "intent": intent,
              "generation": payload.get("generation") if isinstance(payload, dict) else None}
    if st == 200 and intent == want:
        return True, st, f"REINS desired {DESIRED_SERVICE} = {want} (generation {record['generation']})", record
    if st == 0:
        detail = "REINS did not answer the desired-state request"
    elif st >= 400:
        detail = ((payload.get("detail") if isinstance(payload, dict) else None)
                  or f"REINS refused the desired-state request (HTTP {st})")
    else:
        detail = f"REINS answered HTTP {st} but desired {DESIRED_SERVICE} is {intent!r}, not {want}"
    return False, st, str(detail), record


def _desired_note(desired_check: dict[str, Any] | None) -> str:
    if desired_check is None:
        return ""
    return (" (desired engine is already STOPPED, so the reconciler will not restart it; "
            "Start clears that intent)")


def _run_operation(op_id: str, node_id: str, action: str, before: dict[str, Any],
                   model_id: str | None = None, expected_start_model: str | None = None) -> None:
    try:
        _set_op(op_id, state=OP_RUNNING)
        desired_check = None
        if action == "stop":
            ok, _d_status, d_detail, d_record = _desired_intent(node_id, "stop")
            _set_op(op_id, desired=d_record)
            if not ok:
                _finish(op_id, node_id, action, before, OP_FAILED,
                        "desired STOPPED was not recorded, so the engine was not "
                        f"stopped: {d_detail}", None)
                return
            desired_check = {"name": "desired intent recorded", "ok": True, "detail": d_detail}
        if action == "switch":
            http_status, payload = reins_adapter.load_model(node_id, str(model_id))
        else:
            call = "start" if action == "restore" else action
            if expected_start_model is not None:
                http_status, payload = reins_adapter.engine_action(node_id, call, expected_start_model=expected_start_model)
            else:
                http_status, payload = reins_adapter.engine_action(node_id, call)
        _set_op(op_id, http_status=http_status)

        if http_status == 0:
            _finish(op_id, node_id, action, before, OP_FAILED,
                    "REINS did not answer the lifecycle request" + _desired_note(desired_check), None)
            return
        if http_status >= 400:
            detail = payload.get("detail") if isinstance(payload, dict) else str(payload)
            _finish(op_id, node_id, action, before, OP_FAILED,
                    (detail or f"REINS refused the request (HTTP {http_status})") + _desired_note(desired_check), None)
            return

        _set_op(op_id, state=OP_VERIFYING)
        result = (_verify(node_id, action, before, model_id, expected_start_model)
                  if expected_start_model is not None else _verify(node_id, action, before, model_id))
        if desired_check is not None:
            result["checks"].insert(0, desired_check)
        # Only the operator route clears STOPPED. A pinned internal start
        # (Doctor TrustedBackend, expected_start_model) keeps its existing contract.
        if action in ("start", "restore") and expected_start_model is None and result["verified"]:
            try:
                ok, _d_status, d_detail, d_record = _desired_intent(node_id, "start")
            except Exception as exc:  # the engine is up; say exactly what did not happen
                ok, d_detail, d_record = False, f"{type(exc).__name__}: {exc}", {"call": "POST /desired/engine/start"}
            _set_op(op_id, desired=d_record)
            result["checks"].append({
                "name": "desired intent recorded", "ok": ok,
                "detail": d_detail if ok else
                ("engine is READY but desired RUNNING was not recorded "
                 f"(STOPPED intent may remain): {d_detail}")})
            result["verified"] = ok
        after_state = result["after"]["engine"]["state"]
        if result["verified"]:
            _finish(op_id, node_id, action, before, OP_COMPLETE, None, result)
        else:
            failed = [c for c in result["checks"] if not c["ok"]]
            reason = failed[0]["detail"] if failed else "verification failed"
            _finish(op_id, node_id, action, before, OP_FAILED,
                    f"action accepted but not verified — {reason}", result,
                    resulting_state=after_state)
    except Exception as exc:  # an operation must never take the server down
        _finish(op_id, node_id, action, before, OP_FAILED,
                f"{type(exc).__name__}: {exc}", None)


def _finish(op_id: str, node_id: str, action: str, before: dict[str, Any],
            state: str, reason: str | None, result: dict[str, Any] | None,
            resulting_state: str | None = None) -> None:
    """Close out an operation. The busy flag is released in a `finally`: if
    anything here failed and left it set, that node would refuse every
    subsequent lifecycle action until the server was restarted — an outage
    caused by the bookkeeping rather than by the machine."""
    try:
        after = (result or {}).get("after")
        checks = (result or {}).get("checks") or []
        resulting = resulting_state or (after or {}).get("engine", {}).get("state")
        if resulting is None:
            try:
                resulting = status(node_id, force=True)["engine"]["state"]
            except Exception:
                resulting = ENGINE_UNKNOWN
        _set_op(op_id, state=state, reason=reason, finished_at=_now(),
                resulting_state=resulting, checks=checks,
                verified=bool((result or {}).get("verified")))
        try:
            audit.record(
                node=node_id, subsystem="PRODUCTION_ENGINE", action=action,
                previous_state=before["engine"]["state"],
                resulting_state=resulting,
                outcome="SUCCESS" if state == OP_COMPLETE else "FAILED",
                reason=reason, operation_id=op_id,
                verified=bool((result or {}).get("verified")), checks=checks,
            )
        except Exception:
            # Failing to WRITE DOWN what happened must never change what
            # happened, nor leave the operation record half-closed.
            pass
    finally:
        with _lock:
            if _node_busy.get(node_id) == op_id:
                _node_busy.pop(node_id, None)


def request_action(node_id: str, action: str,
                   model_id: str | None = None, *, expected_start_model: str | None = None,
                   preflight=None) -> tuple[bool, dict[str, Any]]:
    """Start a lifecycle operation. Returns (accepted, payload).

    Refusals are recorded in the audit trail too: "the operator asked and the
    system said no, for this reason" is exactly the kind of event worth keeping.
    """
    if action not in ACTIONS:
        return False, {"detail": f"unknown action {action!r}"}
    if action == "switch" and not model_id:
        return False, {"detail": "switch requires model_id", "state": OP_REFUSED,
                       "node": node_id, "action": action}
    if action != "switch" and model_id:
        return False, {"detail": f"{action} does not take a model_id",
                       "state": OP_REFUSED, "node": node_id, "action": action}

    from adapters import node_environment
    if node_environment.configured(node_id):
        # Same contract as the dashboard, but never a cached round: one fresh
        # paired round (dispatch + observation endpoints), then the dispatch
        # record that round produced, decorated with the newest result.
        node_environment.run_round(node_id)
        before = status_after_round(node_id)
    else:
        before = status(node_id, force=True)
    permission = before["controls"].get(action) or {"allowed": False,
                                                    "reason": "action unavailable"}
    if not permission.get("allowed"):
        audit.record(node=node_id, subsystem="PRODUCTION_ENGINE", action=action,
                     previous_state=before["engine"]["state"],
                     resulting_state=before["engine"]["state"],
                     outcome="REFUSED", reason=permission.get("reason"))
        return False, {"detail": permission.get("reason"), "state": OP_REFUSED,
                       "node": node_id, "action": action}

    if action == "switch":
        entry = next((m for m in (before.get("catalog") or {}).get("models") or []
                      if m.get("id") == model_id), None)
        refusal = None
        if entry is None:
            refusal = (f"{model_id!r} is not in this node's catalog")
        elif not entry.get("switchable"):
            refusal = ("NOT_SWITCHABLE - " +
                       str(entry.get("reason") or "not switchable on this node"))
        if refusal is not None:
            # Refused before any operation exists, so a doomed switch can never
            # stop a healthy engine.
            audit.record(node=node_id, subsystem="PRODUCTION_ENGINE",
                         action=action,
                         previous_state=before["engine"]["state"],
                         resulting_state=before["engine"]["state"],
                         outcome="REFUSED", reason=refusal)
            return False, {"detail": refusal, "state": OP_REFUSED,
                           "node": node_id, "action": action,
                           "model_id": model_id}

    # Internal bounded callers may pin the existing start target and revalidate
    # their evidence immediately before admission. Browser routes cannot set these.
    if expected_start_model is not None:
        if action != "start" or before["engine"].get("configured_default_model") != expected_start_model:
            return False, {"detail": "start target changed", "state": OP_REFUSED}
    if preflight is not None:
        preflight()

    op_id = uuid.uuid4().hex[:12]
    with _lock:
        collision = node_id in _node_busy
    if collision:
        detail = "another lifecycle operation is already running on this node"
        audit.record(node=node_id, subsystem="PRODUCTION_ENGINE", action=action,
                     previous_state=before["engine"]["state"],
                     resulting_state=before["engine"]["state"],
                     outcome="REFUSED", reason=detail)
        return False, {"detail": detail, "state": OP_REFUSED}
    with _lock:
        if node_id in _node_busy:
            return False, {"detail": "another lifecycle operation is already "
                                     "running on this node",
                           "state": OP_REFUSED}
        _node_busy[node_id] = op_id
        _operations[op_id] = {
            "id": op_id, "node": node_id, "action": action,
            "model_id": model_id,
            "state": OP_RUNNING, "started_at": _now(), "finished_at": None,
            "previous_state": before["engine"]["state"],
            "resulting_state": None, "checks": [], "verified": None,
            "reason": None, "http_status": None,
            # Attribution is fixed at admission: the operation always runs
            # against the dispatch endpoint it was admitted for.
            "destination": reins_adapter.reins_url_for(node_id),
            "environment": ((before.get("environment") or {}).get("current")
                            if node_environment.configured(node_id) else None),
            "environment_label": ((before.get("environment") or {}).get("label")
                                  if node_environment.configured(node_id) else None),
        }
        # Bound the in-memory operation log, but only ever evict FINISHED
        # operations: dropping a running one would 404 the poller, which reads
        # that as "done" and clears the busy flag while the work continues.
        if len(_operations) > 100:
            finished = [o for o in _operations.values()
                        if o["state"] in (OP_COMPLETE, OP_FAILED)]
            for stale in sorted(finished, key=lambda o: o["started_at"])[:20]:
                _operations.pop(stale["id"], None)

    threading.Thread(target=_run_operation,
                     args=(op_id, node_id, action, before, model_id, expected_start_model),
                     daemon=True, name=f"reins-op-{op_id}").start()
    return True, {"operation_id": op_id, "state": OP_RUNNING, "node": node_id,
                  "action": action, "model_id": model_id,
                  "previous_state": before["engine"]["state"]}


def _reset_for_tests() -> None:
    with _lock:
        _cache.clear()
        _evidence_last_success.clear()
        _operations.clear()
        _node_busy.clear()
