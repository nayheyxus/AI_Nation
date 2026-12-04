"""Conservative REINS-backed lifecycle leases for MSI and DESKTOP only."""

from __future__ import annotations

import threading
import time
from datetime import datetime, timezone
from typing import Any

from adapters import orchestration, reins

MANAGED_NODES = frozenset({"MSI", "DESKTOP"})
_lock = threading.RLock()
_sessions: dict[str, dict[str, Any]] = {}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def policy(policy_snapshot: dict[str, Any] | None = None) -> dict[str, Any]:
    captured = policy_snapshot or orchestration.snapshot()
    return {
        "enabled": bool(captured.get("auto_wake_enabled", False)),
        "restore_after_job": bool(captured.get("restore_after_job", True)),
        "nodes": dict(captured.get("nodes") or {}),
        "ready_timeout_s": 240.0,
        "restore_timeout_s": 120.0,
        "poll_interval_s": 1.0,
    }


def public_policy() -> dict[str, Any]:
    p = orchestration.public_policy()
    return {"enabled": p["auto_wake_enabled"],
            "restore_after_job": p["restore_after_job"], "nodes": p["nodes"]}


def _engine(status: dict[str, Any] | None) -> dict[str, Any]:
    return (status or {}).get("engine") or {}


def _safe_control(status: dict[str, Any] | None) -> tuple[bool, str]:
    if not status or not status.get("available"):
        return False, "REINS unavailable"
    system, engine = status.get("system") or {}, _engine(status)
    if system.get("backend_control") is not True or engine.get("backend_control") is not True:
        return False, "REINS backend control is unverified"
    if engine.get("unmanaged_pids"):
        return False, "ambiguous ownership: unmanaged engine PID present"
    return True, "verified managed control"


def wakeability_from_summary(node_id: str, summary: dict[str, Any] | None,
                             policy_snapshot: dict[str, Any] | None = None) -> tuple[bool, str]:
    if node_id not in MANAGED_NODES:
        return False, "node is outside the AUTO WAKE allowlist"
    p = policy(policy_snapshot)
    if not p["enabled"]:
        return False, "AUTO WAKE is OFF"
    if p["nodes"].get(node_id) is not True:
        return False, f"AUTO WAKE permission for {node_id} is BLOCKED"
    r = summary or {}
    if not r.get("available"):
        return False, "REINS unavailable"
    if r.get("engine_state") != "STOPPED":
        return False, f"engine state {r.get('engine_state') or 'UNKNOWN'} is not wakeable"
    if r.get("backend_control") is not True:
        return False, "REINS backend control is unverified"
    if r.get("unmanaged_pids"):
        return False, "ambiguous ownership: unmanaged engine PID present"
    return True, "STOPPED with verified REINS control"


def _wait(node_id: str, wanted: str, timeout_s: float,
          poll_interval_s: float) -> dict[str, Any] | None:
    deadline = time.monotonic() + timeout_s
    last = None
    while time.monotonic() < deadline:
        last = reins.full_status(node_id)
        if _engine(last).get("state") == wanted:
            return last
        time.sleep(poll_interval_s)
    return last


def _ready_verified(node_id: str, status: dict[str, Any] | None) -> tuple[bool, str]:
    safe, reason = _safe_control(status)
    if not safe:
        return False, reason
    engine = _engine(status)
    if engine.get("state") != "READY" or engine.get("engine_healthy") is not True:
        return False, "engine did not verify READY and healthy"
    if not isinstance(engine.get("pid"), int) or engine.get("pid_alive") is not True:
        return False, "managed PID was not verified alive"
    if engine.get("loaded_model") != engine.get("configured_default_model"):
        return False, "loaded model does not match the configured REINS profile"
    return True, "READY, managed PID, health, and model identity verified"


def acquire(node_id: str, job_id: str, snapshot_row: dict[str, Any],
            policy_snapshot: dict[str, Any] | None = None) -> dict[str, Any]:
    """Acquire use of a managed node. Only the first lease may issue START."""
    node_id = node_id.upper()
    p = policy(policy_snapshot)
    base = {
        "node": node_id, "auto_wake_enabled": p["enabled"],
        "restore_policy": p["restore_after_job"],
        "node_auto_wake_allowed": p["nodes"].get(node_id),
        "node_pre_state": snapshot_row.get("reins_engine_state"),
        "wake_required": snapshot_row.get("route_state") == "WAKEABLE",
        "wake_requested": False, "wake_status": "NONE", "wake_latency_ms": None,
        "started_by_ai_nation": False, "managed_pid_after_wake": None,
        "restore_required": False, "restore_requested": False,
        "restore_status": "NONE", "restore_latency_ms": None,
        "node_final_state": None, "lifecycle_warnings": [], "lease_acquired": False,
        "captured_at": _now(), "original_model": snapshot_row.get("loaded_model"),
        "reins_reachable": snapshot_row.get("reins_available"),
        "reins_control_state": snapshot_row.get("backend_control"),
    }
    if node_id not in MANAGED_NODES:
        return base

    with _lock:
        session = _sessions.get(node_id)
        if session:
            session["leases"].add(job_id)
            base.update({
                "lease_acquired": True,
                "node_pre_state": session["original_state"],
                "original_model": session.get("original_model"),
                "started_by_ai_nation": session["started_by_ai_nation"],
                "managed_pid_after_wake": session.get("managed_pid"),
                "restore_required": session["restore_required"],
            })
            event = session["ready_event"]
            leader = False
        elif base["wake_required"]:
            session = {
                "node": node_id, "leases": {job_id}, "original_state": "STOPPED",
                "original_model": snapshot_row.get("loaded_model"),
                "started_by_ai_nation": False, "managed_pid": None,
                "restore_required": p["restore_after_job"], "policy": p,
                "status": "WAKING", "ready_event": threading.Event(),
            }
            _sessions[node_id] = session
            base["lease_acquired"] = True
            event = session["ready_event"]
            leader = True
        else:
            base["wake_status"] = "NOT_REQUIRED"
            base["node_final_state"] = snapshot_row.get("reins_engine_state")
            return base

    if not leader:
        event.wait(session.get("policy", p)["ready_timeout_s"])
        with _lock:
            current = _sessions.get(node_id)
            if current and current.get("status") == "READY":
                base.update({"wake_status": "JOINED_ACTIVE_LEASE",
                             "started_by_ai_nation": True,
                             "managed_pid_after_wake": current.get("managed_pid"),
                             "node_final_state": "READY"})
            else:
                base["wake_status"] = "FAILED"
                base["lifecycle_warnings"].append("shared wake did not reach READY")
        return base

    started = time.perf_counter()
    before = reins.full_status(node_id)
    safe, reason = _safe_control(before)
    if not safe or _engine(before).get("state") != "STOPPED":
        base["wake_status"] = "FAILED"
        base["lifecycle_warnings"].append(reason if not safe else "pre-state changed before START")
    else:
        base["wake_requested"] = True
        status, payload = reins.engine_action(node_id, "start")
        if status and status < 400:
            after = _wait(node_id, "READY", p["ready_timeout_s"], p["poll_interval_s"])
            verified, verify_reason = _ready_verified(node_id, after)
            if verified:
                pid = _engine(after).get("pid")
                base.update({"wake_status": "READY", "started_by_ai_nation": True,
                             "managed_pid_after_wake": pid, "restore_required": p["restore_after_job"],
                             "node_final_state": "READY"})
                with _lock:
                    session.update({"status": "READY", "started_by_ai_nation": True,
                                    "managed_pid": pid})
            else:
                base["wake_status"] = "FAILED"
                base["lifecycle_warnings"].append(verify_reason)
        else:
            base["wake_status"] = "FAILED"
            base["lifecycle_warnings"].append(f"REINS START failed: http {status}")
    base["wake_latency_ms"] = round((time.perf_counter() - started) * 1000, 1)
    with _lock:
        session["ready_event"].set()
    return base


def release(handle: dict[str, Any], job_id: str) -> dict[str, Any]:
    """Release a lease. Only the verified final lease may restore STOPPED."""
    node_id = handle.get("node")
    if not handle.get("lease_acquired") or node_id not in MANAGED_NODES:
        handle["restore_status"] = "NOT_REQUIRED"
        return handle
    with _lock:
        session = _sessions.get(node_id)
        if not session or job_id not in session["leases"]:
            handle["restore_status"] = "UNSAFE_LEAVE_RUNNING"
            handle["lifecycle_warnings"].append("lease state missing; conservative leave-running")
            return handle
        session["leases"].discard(job_id)
        if session["leases"]:
            handle["restore_status"] = "DEFERRED_ACTIVE_LEASES"
            handle["node_final_state"] = "READY"
            return handle
        should_restore = (session["original_state"] == "STOPPED" and
                          session["started_by_ai_nation"] and
                          session["restore_required"])
        if not should_restore:
            _sessions.pop(node_id, None)
            handle["restore_status"] = "NOT_REQUIRED"
            return handle
        session["status"] = "RESTORING"

    started = time.perf_counter()
    handle["restore_requested"] = True
    before = reins.full_status(node_id)
    safe, reason = _safe_control(before)
    engine = _engine(before)
    if (not safe or engine.get("state") != "READY" or
            engine.get("pid") != session.get("managed_pid")):
        handle["restore_status"] = "UNSAFE_LEAVE_RUNNING"
        handle["lifecycle_warnings"].append(
            reason if not safe else "managed PID/state ownership changed before restore")
    else:
        status, payload = reins.engine_action(node_id, "stop")
        session_policy = session.get("policy") or policy()
        after = (_wait(node_id, "STOPPED", session_policy["restore_timeout_s"],
                       session_policy["poll_interval_s"])
                 if status and status < 400 else before)
        stopped = _engine(after)
        verified = (status and status < 400 and stopped.get("state") == "STOPPED" and
                    stopped.get("engine_healthy") is False and
                    not stopped.get("pid_alive") and not stopped.get("unmanaged_pids") and
                    (stopped.get("last_stop_verification") or {}).get("engine_down_verified") is True)
        if verified:
            handle["restore_status"] = "RESTORED_STOPPED"
            handle["node_final_state"] = "STOPPED"
        else:
            handle["restore_status"] = "FAILED_LEAVE_RUNNING"
            handle["node_final_state"] = stopped.get("state")
            handle["lifecycle_warnings"].append("REINS STOP was not fully verified")
    handle["restore_latency_ms"] = round((time.perf_counter() - started) * 1000, 1)
    with _lock:
        _sessions.pop(node_id, None)
    return handle


def _reset_for_tests() -> None:
    with _lock:
        _sessions.clear()
