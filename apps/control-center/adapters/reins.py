"""Control-center -> REINS adapter.

The browser NEVER talks to REINS directly; it goes through these endpoints
on the X1. Only allowlisted actions are forwarded. Nodes without a
configured reins_url simply report not_configured  -  v0.2 behavior unchanged.

Token: env CC_REINS_TOKEN, or the file named by config key
"reins_token_file" (top level of control-center/config.json). Never sent to
the browser, never logged.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import cc_config
from node_reservation import refuse_control

ACTIONS = {"start", "stop", "restart"}

# REINS /engine/status performs its own local probes (engine health, slots)
# which can take a few seconds on a stopped engine over Wi-Fi. 4s proved too
# tight against the live MSI and produced http_status=0 in the GUI. Status
# reads on the REINS side are local-only now, but keep generous headroom.
STATUS_TIMEOUT_S = 10
ACTION_TIMEOUT_S = 240  # model loads block until READY/ERROR


def model_selection(node_id: str, body=None):
    """Forward only the existing exact-profile selector contract to REINS."""
    base = reins_url_for(node_id)
    if not base:
        return 404, {'detail': {'code': 'REINS_NOT_CONFIGURED'}}
    if body is not None:
        from node_reservation import refuse_control
        refuse_control(node_id)
        import re
        if (not isinstance(body, dict) or set(body) != {'profile_id', 'profile_revision', 'expected_generation', 'request_id'}
                or not isinstance(body['profile_id'], str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,128}', body['profile_id'])
                or body['profile_id'] in ('.', '..')
                or not isinstance(body['profile_revision'], str) or not re.fullmatch(r'[a-f0-9]{64}', body['profile_revision'])
                or type(body['expected_generation']) is not int or body['expected_generation'] < 0
                or not isinstance(body['request_id'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', body['request_id'])):
            return 422, {'detail': {'code': 'REQUEST_INVALID'}}
        refused = environment_refusal(node_id)
        if refused is not None:
            return refused
    status, payload = _call(base + '/model-selection', method='POST' if body is not None else 'GET',
                           body=body, timeout=ACTION_TIMEOUT_S if body is not None else STATUS_TIMEOUT_S)
    if status == 200 and body is None:
        if not isinstance(payload, dict) or payload.get('schema') != 1 or payload.get('node_id') != node_id:
            return 502, {'detail': {'code': 'NODE_IDENTITY_MISMATCH'}}
    return status, payload


def environment_refusal(node_id: str) -> tuple[int, dict[str, Any]] | None:
    """Shared mutation gate for nodes with configured boot environments.

    Runs a FRESH paired environment round and refuses unless the dispatch
    environment is freshly confirmed and admitted. Every mutation of such a
    node goes to `reins_url_for(node)` regardless of the active environment;
    this gate decides only WHETHER it may go. Nodes without environments are
    unaffected (returns None).
    """
    from adapters import node_environment
    nid = str(node_id).upper()
    if not node_environment.configured(nid):
        return None
    ok, why, view = node_environment.require_dispatch_admitted(nid)
    if ok:
        return None
    return 409, {"detail": why, "code": "ENVIRONMENT_NOT_ADMITTED",
                 "environment_state": (view or {}).get("state")}


def _token() -> str | None:
    tok = os.environ.get("CC_REINS_TOKEN")
    if tok:
        return tok.strip()
    tf = (cc_config.CONFIG or {}).get("reins_token_file")
    if tf:
        try:
            return Path(tf).read_text(encoding="utf-8").strip() or None
        except OSError:
            return None
    return None


def _call(url: str, method: str = "GET", body: dict | None = None,
          timeout: float = STATUS_TIMEOUT_S) -> tuple[int, Any]:
    from adapters.re_lab_residency import _budget, remaining
    if _budget.get() is not None:
        timeout = min(timeout, remaining())
    headers = {"Accept": "application/json"}
    tok = _token()
    if tok:
        headers["Authorization"] = f"Bearer {tok}"
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                return int(resp.status), json.loads(raw)
            except json.JSONDecodeError:
                return int(resp.status), raw
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace") if e.fp else ""
        try:
            return int(e.code), json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            return int(e.code), raw
    except Exception as e:
        return 0, {"error": str(e)}


def reins_url_for(node_id: str) -> str | None:
    overlay = (cc_config.CONFIG.get("nodes") or {}).get(node_id) or {}
    url = overlay.get("reins_url")
    return str(url).rstrip("/") if url else None


def summary(node_id: str) -> dict[str, Any] | None:
    """Compact status for node-card enrichment. None => not configured.
    Never raises; REINS being down is a reportable state, not an error."""
    base = reins_url_for(node_id)
    if not base:
        return None
    status, payload = _call(base + "/health", timeout=2)
    if status != 200 or not isinstance(payload, dict) or payload.get("agent") != "reins":
        return {"configured": True, "available": False, "detail": payload if status else "unreachable"}
    out: dict[str, Any] = {
        "configured": True,
        "available": True,
        "version": payload.get("version"),
    }
    st, engine = _call(base + "/engine/status", timeout=STATUS_TIMEOUT_S)
    if st == 200 and isinstance(engine, dict):
        out.update(
            {
                "engine_state": engine.get("state"),
                "engine_healthy": engine.get("engine_healthy"),
                "loaded_model": engine.get("loaded_model"),
                "busy": engine.get("busy"),
                "busy_reason": engine.get("busy_reason"),
                "status_observed_at": datetime.now(timezone.utc).isoformat(),
                "engine_status_http": st,
                "workload_owner": engine.get("workload_owner"),
                "reserved": engine.get("reserved"),
                "last_error": engine.get("last_error"),
                "backend_control": engine.get("backend_control"),
                "pid": engine.get("pid"),
                "pid_alive": engine.get("pid_alive"),
                "unmanaged_pids": engine.get("unmanaged_pids") or [],
                "current_model_id": engine.get("current_model_id"),
                "configured_default_model": engine.get("configured_default_model"),
                "detected_model_ids": engine.get("detected_model_ids") or [],
            }
        )
        # Intent is a separate REINS Next read. Legacy rc8 returns 404.
        operating = engine.get('operating_state')
        if isinstance(operating, dict):
            out['operating_state'] = {
                'observed_mode': operating.get('observed_mode'),
                'transition_state': (operating.get('transition') or {}).get('phase'),
                'selected_profile': operating.get('selected_profile'),
                'residency_state': operating.get('residency_state'),
                # t1670u: the operator-requested mode, and the profile REINS itself is
                # serving (its own current_model_id). Admission uses both to tell a
                # residency projection over an operator RUNNING declaration from a PAUSE.
                'desired_mode': operating.get('desired_mode'),
                'adoption_profile': (operating.get('adoption_profile') or {}).get('profile_id')
                if isinstance(operating.get('adoption_profile'), dict) else None,
                'observed_at': out['status_observed_at'],
            }
        desired_http, desired = _call(base + "/desired", timeout=2)
        out["desired_status_http"] = desired_http
        services = desired.get("services") if isinstance(desired, dict) else None
        intent = services.get("engine") if isinstance(services, dict) else None
        # reason is the stored service declaration. intent_of may project STOPPED
        # over a still-RUNNING record; admission needs the reason to tell those apart.
        out["desired_engine"] = ({k: intent.get(k) for k in (
            "intent", "stopped_by_operator", "set_by", "set_at", "declaration_state", "reason")}
                                 if desired_http == 200 and isinstance(intent, dict) else None)
    elif st == 401:
        out["engine_state"] = "AUTH_REQUIRED"
    else:
        # agent alive but status probe failed  -  say so explicitly, never null
        out["engine_state"] = "STATUS_PROBE_FAILED"
        out["engine_probe_error"] = {"http_status": st, "detail": engine}
    return out


def full_status(node_id: str) -> dict[str, Any] | None:
    base = reins_url_for(node_id)
    if not base:
        return None
    result: dict[str, Any] = {"configured": True}
    st, health = _call(base + "/health", timeout=2)
    result["available"] = st == 200 and isinstance(health, dict) and health.get("agent") == "reins"
    if not result["available"]:
        result["detail"] = health if st else "unreachable"
        return result
    result["health"] = health
    for key, path in (("system", "/system"), ("engine", "/engine/status"), ("models", "/models")):
        st, payload = _call(base + path, timeout=STATUS_TIMEOUT_S)
        if st == 200:
            result[key] = payload
        else:
            # keep the shape the GUI/proof reads (`engine.state`) while being
            # explicit that this is a probe failure, not an engine state
            result[key] = {"state": "STATUS_PROBE_FAILED" if key == "engine" else None,
                           "http_status": st, "error": payload}
    return result


def engine_action(node_id: str, action: str, *, expected_start_model: str | None = None,
                  timeout: float = ACTION_TIMEOUT_S) -> tuple[int, Any]:
    refuse_control(node_id)
    if action not in ACTIONS:
        return 400, {"detail": f"unknown action {action!r}"}
    base = reins_url_for(node_id)
    if not base:
        return 404, {"detail": "REINS not configured for this node"}
    if expected_start_model is not None and action != "start":
        return 400, {"detail": "pinned model is only supported for start"}
    refused = environment_refusal(node_id)
    if refused is not None:
        return refused
    body = {"model_id": expected_start_model} if expected_start_model is not None else {}
    return _call(base + f"/engine/{action}", method="POST", body=body, timeout=timeout)


def load_model(node_id: str, model_id: str) -> tuple[int, Any]:
    refuse_control(node_id)
    # Lab-brain R0: forbid_surprise_model_swap is flag-driven (not node_id==MAC).
    # Explicit opt-in = change the coordinator pinned model first; opt_in_models
    # documents candidates but does not authorize a hot-swap by itself.
    try:
        import cc_config
        profiles = cc_config.worker_profiles()
        nid = str(node_id).upper()
        profile = profiles.get(nid) if isinstance(profiles, dict) else None
    except Exception as exc:  # fail closed  -  never erase the surprise-swap guard
        return 403, {
            "detail": (
                f"{str(node_id).upper()} refuse load_model: safety policy "
                f"resolution failed ({type(exc).__name__}); fail closed"
            )
        }
    if not isinstance(profile, dict):
        return 403, {
            "detail": (
                f"{str(node_id).upper()} refuse load_model: worker profile "
                f"missing; fail closed"
            )
        }
    if profile.get("forbid_surprise_model_swap"):
        pinned = profile.get("model")
        pinned_s = str(pinned).strip() if pinned is not None else ""
        if not pinned_s:
            return 403, {
                "detail": (
                    f"{str(node_id).upper()} refuse load_model: "
                    "forbid_surprise_model_swap requires a pinned model; fail closed"
                )
            }
        if (model_id or "").casefold() != pinned_s.casefold():
            return 403, {
                "detail": (
                    f"{str(node_id).upper()} forbids surprise model hot-swap; "
                    f"pinned={pinned!r}, requested={model_id!r}. "
                    "Explicit opt-in requires changing the coordinator model pin first."
                )
            }
    base = reins_url_for(node_id)
    if not base:
        return 404, {"detail": "REINS not configured for this node"}
    # M1 adaptive node: the environment gate runs after every existing static
    # refusal (reservation, surprise-swap policy) and before any request.
    refused = environment_refusal(node_id)
    if refused is not None:
        return refused
    # Manual Switching R0: refuse non-switchable catalog ids before forwarding
    # so a UI bug cannot stop a healthy engine for an impossible load.
    st_models, models_payload = _call(base + "/models", timeout=STATUS_TIMEOUT_S)
    if st_models == 200 and isinstance(models_payload, dict):
        entries = models_payload.get("models") or []
        if isinstance(entries, list):
            match = next(
                (m for m in entries if isinstance(m, dict) and m.get("id") == model_id),
                None,
            )
            if match is not None and match.get("switchable") is False:
                reason = match.get("reason") or "not switchable on this node"
                return 400, {
                    "detail": f"NOT_SWITCHABLE - {reason}",
                    "code": "NOT_SWITCHABLE",
                }
    return _call(base + "/models/load", method="POST",
                 body={"model_id": model_id}, timeout=ACTION_TIMEOUT_S)
