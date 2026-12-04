"""Desktop manual model selection (AI NATION Inkling R0, Control Center WORK).

The Desktop REINS profile for Inkling 2 Mini SQ-10 is an *owned* lab profile.
REINS deliberately keeps it out of the NORMAL selector (START-qualified,
not SWITCH-qualified) and starts it only by explicit id. This module is the
Control Center's operator surface for that accepted contract. It is not an
inference controller:

    GET  /engine/status   observed engine, current model, ownership, last error
    GET  /models          the node's own catalog - deployment truth
    POST /engine/start    {"model_id": ...} - REINS preflight, owned launch,
                          resource floors and identity/context verification
    POST /engine/stop     REINS-proven, owned-only stop

Every mutation is forwarded through ``adapters.reins.engine_action`` so the
existing credential path, reservation refusal, environment gate and timeouts
still apply. This module never signals a PID, never spawns anything and never
re-derives switchability; REINS remains the authority.

Runtime families are declared here because the REINS profile carries
``backend: llama_cpp`` for launch compatibility while its runtime is Strata.
Inkling is rendered as ``STRATA_INKLING``, never as ``LLAMA_CPP_CUDA``.
"""

from __future__ import annotations

from typing import Any

from adapters import reins as reins_adapter
from adapters import reins_ops

STATUS_TIMEOUT_S = reins_adapter.STATUS_TIMEOUT_S
# A model load blocks until REINS reaches READY or ERROR (see the accepted
# operator tool, which budgets 600 s for the same call).
START_TIMEOUT_S = 600.0

STRATA_INKLING = "strata_inkling"
LLAMA_CPP = "llama_cpp"

# Manual operator targets for the Desktop machine. Identity comes from the
# accepted R0.5.1 profile; availability always comes from REINS, never from
# this table (deployed != ready).
TARGETS: tuple[dict[str, Any], ...] = (
    {
        "key": "inkling",
        "profile_id": "desktop-inkling-2-mini-sq-10",
        "display_name": "Inkling 2 Mini SQ-10",
        "model_identity": "inkling-2-mini-sq-10",
        "context": 8192,
        "runtime_kind": STRATA_INKLING,
        "backend_display": "STRATA_INKLING",
        "runtime_display": "Strata (strata-inkling engine)",
        "deploy_hint": (
            "deploy the Desktop REINS profile with "
            "reins/deploy/windows/desktop/inkling_profile_deploy.py, then re-read"
        ),
    },
    {
        "key": "qwen",
        "profile_id": "desktop-27b-iq2",
        "display_name": "Qwen3.8 27B (Desktop production)",
        "model_identity": None,
        "context": None,
        "runtime_kind": LLAMA_CPP,
        "backend_display": "LLAMA_CPP",
        "runtime_display": "llama.cpp (Desktop production)",
        "deploy_hint": "restore the Desktop production profile in its REINS config",
    },
)

TARGETS_BY_NODE: dict[str, tuple[dict[str, Any], ...]] = {"DESKTOP": TARGETS}

_RUNNING_STATES = frozenset({"READY", "STARTING", "LOADING"})


def configured(node_id: str) -> bool:
    return str(node_id).upper() in TARGETS_BY_NODE


def targets(node_id: str) -> tuple[dict[str, Any], ...]:
    return TARGETS_BY_NODE.get(str(node_id).upper(), ())


def _target(node_id: str, key: str | None) -> dict[str, Any] | None:
    return next((t for t in targets(node_id) if t["key"] == key), None)


def _failure(status: int, payload: Any, default_code: str) -> dict[str, Any]:
    """Normalise a REINS refusal into one actionable code + detail."""
    code = default_code
    detail: Any = payload
    if isinstance(payload, dict):
        detail = payload.get("detail", payload)
        code = payload.get("code") or code
        if isinstance(detail, dict):
            code = detail.get("code") or code
            detail = detail.get("detail") or detail.get("code") or detail
    if not isinstance(detail, str) or not detail.strip():
        detail = f"REINS refused the request (HTTP {status})"
    return {"code": str(code), "detail": detail[:800], "http_status": status}


def _reported_context(engine: dict[str, Any]) -> int | None:
    detail = engine.get("engine_health_detail")
    if isinstance(detail, dict):
        payload = detail.get("payload")
        if isinstance(payload, dict):
            value = payload.get("max_context")
            if type(value) is int:
                return value
    return None


def _read(node_id: str) -> tuple[dict[str, Any] | None, dict[str, Any], dict[str, Any] | None, dict[str, Any] | None]:
    """One fresh read: (engine, catalog_by_id, catalog_error, hard_error)."""
    base = reins_adapter.reins_url_for(node_id)
    if not base:
        return None, {}, None, {
            "code": "REINS_NOT_CONFIGURED",
            "detail": f"{node_id} has no REINS endpoint configured in the Control Center",
        }
    status, payload = reins_adapter._call(base + "/engine/status", timeout=STATUS_TIMEOUT_S)
    if status != 200 or not isinstance(payload, dict):
        return None, {}, None, _failure(
            status, payload, "ENGINE_STATUS_UNAVAILABLE")
    engine = payload

    catalog: dict[str, Any] = {}
    catalog_error = None
    status, payload = reins_adapter._call(base + "/models", timeout=STATUS_TIMEOUT_S)
    if status == 200 and isinstance(payload, dict) and isinstance(payload.get("models"), list):
        catalog = {str(m["id"]): m for m in payload["models"]
                   if isinstance(m, dict) and m.get("id")}
    else:
        catalog_error = _failure(status, payload, "CATALOG_UNAVAILABLE")
    return engine, catalog, catalog_error, None


def _target_row(target: dict[str, Any], catalog: dict[str, Any],
                catalog_error: dict[str, Any] | None, engine: dict[str, Any]) -> dict[str, Any]:
    row = catalog.get(target["profile_id"])
    identity = (row or {}).get("alias") or target["model_identity"] or target["profile_id"]
    context = (row or {}).get("context")
    if context is None:
        context = target["context"]
    current_id = engine.get("current_model_id") or engine.get("loaded_model")
    served = list(engine.get("detected_model_ids") or [])
    current = bool(current_id == target["profile_id"]
                   or (identity and identity in served))

    if catalog_error is not None:
        availability, reason = "UNKNOWN", (
            f"REINS catalog unavailable ({catalog_error['code']}); deployment "
            "cannot be established")
    elif row is None:
        availability, reason = "NOT_DEPLOYED", (
            f"Desktop REINS does not list {target['profile_id']} - {target['deploy_hint']}")
    elif row.get("launch_profile") == "catalog_only":
        availability, reason = "CATALOG_ONLY", (
            row.get("reason") or "this profile is display-only on the Desktop node")
    elif row.get("enabled") is False:
        availability, reason = "DISABLED", (
            row.get("reason") or "this profile is disabled in the Desktop REINS config")
    elif row.get("installed") is False:
        availability, reason = "FILE_MISSING", (
            row.get("reason") or "the declared model weights are not present on Desktop")
    else:
        availability, reason = "SELECTABLE", None

    return {
        "key": target["key"],
        "profile_id": target["profile_id"],
        "display_name": target["display_name"],
        "model_identity": identity,
        "context": context,
        "runtime_kind": target["runtime_kind"],
        "backend_display": target["backend_display"],
        "runtime_display": target["runtime_display"],
        "deployed": row is not None,
        "installed": (row or {}).get("installed"),
        "availability": availability,
        "reason": reason,
        "current": current,
        # REINS's own declaration, kept verbatim and separate from the runtime
        # family above: the Inkling profile declares llama_cpp for launch
        # compatibility while its runtime is Strata.
        "reins_backend": (row or {}).get("backend"),
    }


def _observed(engine: dict[str, Any], catalog: dict[str, Any]) -> dict[str, Any]:
    ownership = reins_ops.assess_ownership(engine)
    pid = engine.get("pid")
    owned = ownership.get("ownership") == "CONFIRMED"
    current_id = engine.get("current_model_id") or engine.get("loaded_model")
    row = catalog.get(current_id) if isinstance(current_id, str) else None
    return {
        "state": engine.get("state"),
        "healthy": engine.get("engine_healthy"),
        "owned": owned,
        "ownership": ownership.get("ownership"),
        "ownership_reason": ownership.get("reason"),
        "pid": pid,
        "profile_id": current_id,
        "model_ids": list(engine.get("detected_model_ids") or []),
        "backend": engine.get("backend"),
        "runtime": (row or {}).get("runtime"),
        "context": _reported_context(engine),
        "last_error": engine.get("last_error"),
        "busy": engine.get("busy"),
        "busy_reason": engine.get("busy_reason"),
    }


def _document(node_id: str, engine: dict[str, Any], catalog: dict[str, Any],
              catalog_error: dict[str, Any] | None) -> dict[str, Any]:
    rows = [_target_row(t, catalog, catalog_error, engine) for t in targets(node_id)]
    return {
        "schema": 1,
        "node_id": node_id,
        "authority": "REINS_LIFECYCLE",
        "observed": _observed(engine, catalog),
        "targets": rows,
        "errors": [catalog_error] if catalog_error else [],
        "note": ("Manual selection forwards to the accepted REINS lifecycle. "
                 "Availability is REINS deployment truth; READY is only what "
                 "REINS reports for the running engine."),
    }


def snapshot(node_id: str) -> tuple[int, Any]:
    """Current model, status and the two operator targets. Read-only."""
    node_id = str(node_id).upper()
    if not configured(node_id):
        return 404, {"code": "DESKTOP_MODELS_NOT_CONFIGURED",
                     "detail": f"manual Desktop model selection is not configured for {node_id}"}
    engine, catalog, catalog_error, hard_error = _read(node_id)
    if hard_error is not None:
        return 502, hard_error
    return 200, _document(node_id, engine, catalog, catalog_error)


def _verify(engine: dict[str, Any], row: dict[str, Any]) -> list[dict[str, Any]]:
    state = engine.get("state")
    current = engine.get("current_model_id") or engine.get("loaded_model")
    served = list(engine.get("detected_model_ids") or [])
    identity = row.get("model_identity")
    context = _reported_context(engine)
    expected_context = row.get("context")

    checks = [
        {"name": "engine state", "ok": state == "READY",
         "detail": f"engine is {state}, expected READY"},
        {"name": "REINS model identity", "ok": current == row["profile_id"],
         "detail": f"REINS reports {current!r}, expected {row['profile_id']!r}"},
        {"name": "served identity",
         "ok": bool(served) and bool({identity, row["profile_id"]} & set(served)),
         "detail": (f"engine serves {served}, expected {identity!r}" if served else
                    "UNVERIFIED - the engine reported no served model ids")},
    ]
    if expected_context is None:
        checks.append({"name": "context", "ok": True,
                       "detail": "this profile declares no context requirement"})
    elif context is None:
        checks.append({"name": "context", "ok": True,
                       "detail": ("REINS did not report max_context; the profile's "
                                  "require_context gate is authoritative")})
    else:
        checks.append({"name": "context", "ok": context == expected_context,
                       "detail": f"engine context {context} is not {expected_context}"})
    return checks


def _verify_stop(engine: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        {"name": "engine stopped", "ok": engine.get("state") == "STOPPED",
         "detail": f"engine is {engine.get('state')}, expected STOPPED"},
        {"name": "engine no longer serving", "ok": engine.get("engine_healthy") is not True,
         "detail": ("the engine still answers its health endpoint"
                    if engine.get("engine_healthy") is True else
                    "the engine no longer answers its health endpoint")},
    ]


def _normalise_node(node_id: str) -> str:
    return str(node_id).upper()


def select(node_id: str, target_key: str | None) -> tuple[int, Any]:
    """Switch the Desktop engine to one operator target through REINS.

    Stop (when a different owned model is running) -> start by explicit id ->
    fresh read and identity verification. Every refusal is REINS's own; a
    start is never sent over a stop that was not verified.
    """
    node_id = _normalise_node(node_id)
    target = _target(node_id, target_key)
    if target is None:
        return 422, {"code": "TARGET_INVALID",
                     "detail": ("target must be one of "
                                + ", ".join(t["key"] for t in targets(node_id)))
                     if configured(node_id) else
                     f"manual Desktop model selection is not configured for {node_id}"}
    engine, catalog, catalog_error, hard_error = _read(node_id)
    if hard_error is not None:
        return 502, hard_error
    row = _target_row(target, catalog, catalog_error, engine)
    if row["availability"] != "SELECTABLE":
        return 409, {"code": row["availability"], "detail": row["reason"],
                     "target": target["key"]}
    if engine.get("busy"):
        return 409, {"code": "ENGINE_BUSY",
                     "detail": f"REINS reports the node busy: {engine.get('busy_reason')}"}

    current_id = engine.get("current_model_id") or engine.get("loaded_model")
    running = (engine.get("state") in _RUNNING_STATES
               or engine.get("engine_healthy") is True)
    if running and current_id == target["profile_id"]:
        checks = _verify(engine, row)
        body = {"schema": 1, "node_id": node_id, "target": target["key"],
                "note": "ALREADY_ACTIVE", "checks": checks,
                "verified": all(c["ok"] for c in checks),
                "snapshot": _document(node_id, engine, catalog, catalog_error)}
        return (200, body) if body["verified"] else (502, dict(body, code="SWITCH_NOT_VERIFIED"))

    if running:
        status, payload = reins_adapter.engine_action(node_id, "stop")
        if status != 200:
            return status or 502, _failure(status, payload, "STOP_REFUSED")
        verification = payload.get("verification") if isinstance(payload, dict) else None
        if not isinstance(verification, dict) or verification.get("engine_down_verified") is not True:
            return 502, {"code": "STOP_NOT_VERIFIED",
                         "detail": ("REINS did not prove the running model stopped; "
                                    "no start was sent"),
                         "verification": verification}
        engine, catalog, catalog_error, hard_error = _read(node_id)
        if hard_error is not None:
            return 502, hard_error
        if engine.get("engine_healthy") is True or engine.get("state") in _RUNNING_STATES:
            return 502, {"code": "STOP_NOT_VERIFIED",
                         "detail": ("the previous engine is still serving after REINS "
                                    "reported a verified stop; no start was sent")}

    status, payload = reins_adapter.engine_action(
        node_id, "start", expected_start_model=target["profile_id"],
        timeout=START_TIMEOUT_S)
    if status != 200:
        return status or 502, _failure(status, payload, "START_REFUSED")

    engine, catalog, catalog_error, hard_error = _read(node_id)
    if hard_error is not None:
        return 502, hard_error
    row = _target_row(target, catalog, catalog_error, engine)
    checks = _verify(engine, row)
    body = {
        "schema": 1,
        "node_id": node_id,
        "target": target["key"],
        "checks": checks,
        "verified": all(c["ok"] for c in checks),
        "reins": payload if isinstance(payload, dict) else None,
        "snapshot": _document(node_id, engine, catalog, catalog_error),
    }
    if not body["verified"]:
        failed = next((c for c in checks if not c["ok"]), None)
        return 502, dict(body, code="SWITCH_NOT_VERIFIED",
                         detail=(failed or {}).get("detail") or "identity not verified")
    return 200, body


def stop(node_id: str) -> tuple[int, Any]:
    """Stop the Desktop engine through REINS and verify the shutdown."""
    node_id = _normalise_node(node_id)
    if not configured(node_id):
        return 404, {"code": "DESKTOP_MODELS_NOT_CONFIGURED",
                     "detail": f"manual Desktop model selection is not configured for {node_id}"}
    engine, catalog, catalog_error, hard_error = _read(node_id)
    if hard_error is not None:
        return 502, hard_error
    if engine.get("state") not in _RUNNING_STATES and engine.get("engine_healthy") is not True:
        return 200, {"schema": 1, "node_id": node_id, "note": "NOTHING_RUNNING",
                     "checks": _verify_stop(engine), "verified": True,
                     "snapshot": _document(node_id, engine, catalog, catalog_error)}

    status, payload = reins_adapter.engine_action(node_id, "stop")
    if status != 200:
        return status or 502, _failure(status, payload, "STOP_REFUSED")
    verification = payload.get("verification") if isinstance(payload, dict) else None
    if not isinstance(verification, dict) or verification.get("engine_down_verified") is not True:
        return 502, {"code": "STOP_NOT_VERIFIED",
                     "detail": "REINS did not prove the engine stopped",
                     "verification": verification}

    engine, catalog, catalog_error, hard_error = _read(node_id)
    if hard_error is not None:
        return 502, hard_error
    checks = _verify_stop(engine)
    body = {"schema": 1, "node_id": node_id, "checks": checks,
            "verified": all(c["ok"] for c in checks),
            "snapshot": _document(node_id, engine, catalog, catalog_error)}
    if not body["verified"]:
        return 502, dict(body, code="STOP_NOT_VERIFIED",
                         detail=(next((c for c in checks if not c["ok"]), {}) or {}).get("detail"))
    return 200, body
