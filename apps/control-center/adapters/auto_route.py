"""Centralized routing and availability policy.

The classifier may select only a fixed intent. It can never provide a node,
endpoint, command, or execution mode. Node selection is deterministic from
curated model capabilities and the Control Center health/REINS snapshot.
Legacy wakeability remains observable, but task selection never consumes it.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable

import cc_config
import coordinator
from adapters import auto_wake, health


ROUTES = (
    "GENERAL", "FAST_TECHNICAL", "CODING", "RESEARCH", "CRITIQUE",
    "FULL_COUNCIL",
)

# Legacy route identifiers and former preference chains, retained for compatibility.
# Selection uses warm_selection; these node names are not capability evidence.
ROUTE_TABLE: dict[str, tuple[str, ...]] = {
    "GENERAL": ("X1",),
    "FAST_TECHNICAL": ("MSI", "X1"),
    "CODING": ("MSI", "DESKTOP", "X1"),
    "RESEARCH": ("DESKTOP", "X1"),
    "CRITIQUE": ("MAC", "X1"),
    "FULL_COUNCIL": ("FULL_COUNCIL",),
}

# QUALITY uses the same classifier and route table, but only these classes may
# select its single primary answerer. This is an allowlist, not another mapping.
QUALITY_PRIMARY_ROUTES = frozenset({
    "GENERAL", "FAST_TECHNICAL", "CODING", "RESEARCH",
})

# Any node with a REINS summary attached (reins_url configured) is gated on
# engine_state == READY. Nodes without REINS keep the inference ONLINE path.
# Do not hard-code a node-id allowlist  -  that left X1/MAC routable mid-switch.
CLASSIFIER_SYSTEM = """You classify one user request for a small local AI lab.
Return one JSON object and nothing else, with exactly these fields:
{"route":"GENERAL","reason":"brief explanation"}

Allowed route values:
- GENERAL: ordinary questions or general local-assistant work
- FAST_TECHNICAL: quick concrete technical mechanics or troubleshooting
- CODING: writing, reviewing, debugging, or explaining code
- RESEARCH: comparative investigation, broad analysis, or detailed research
- CRITIQUE: review, challenge, risk analysis, or an independent second opinion
- FULL_COUNCIL: explicitly requests multiple workers, several opinions, consensus, or a council

Never output a worker name, endpoint, command, tool, or any route outside the allowlist.
Keep reason under 160 characters."""


def classifier_prompt(user_prompt: str) -> str:
    return "Classify this request:\n\n" + user_prompt


def parse_classifier_result(raw_text: str) -> dict[str, Any]:
    """Strict contract. Any parse/schema/allowlist failure becomes GENERAL."""
    fallback = {
        "route": "GENERAL",
        "reason": "Classifier output was invalid; using the safe GENERAL fallback.",
        "classifier_valid": False,
        "classifier_error": None,
        "raw_classifier_output": raw_text or "",
    }
    try:
        value = json.loads((raw_text or "").strip())
    except (json.JSONDecodeError, TypeError, ValueError) as exc:
        fallback["classifier_error"] = f"MALFORMED_JSON: {type(exc).__name__}"
        return fallback
    if not isinstance(value, dict) or set(value) != {"route", "reason"}:
        fallback["classifier_error"] = "INVALID_SCHEMA"
        return fallback
    route, reason = value.get("route"), value.get("reason")
    if not isinstance(route, str) or route not in ROUTES:
        fallback["classifier_error"] = "UNKNOWN_ROUTE"
        return fallback
    if not isinstance(reason, str) or not reason.strip():
        fallback["classifier_error"] = "INVALID_REASON"
        return fallback
    return {
        "route": route,
        "reason": reason.strip()[:300],
        "classifier_valid": True,
        "classifier_error": None,
        "raw_classifier_output": raw_text,
    }


def classify_prompt(
    user_prompt: str,
    classifier_fn: Callable[[str], str] | None = None,
) -> dict[str, Any]:
    """Classify with X1 by default; injectable callable keeps tests deterministic."""
    if classifier_fn is not None:
        return parse_classifier_result(classifier_fn(user_prompt))

    profile = dict(coordinator.X1_LOCAL)
    profile["max_tokens"] = 120
    request_payload = coordinator.build_chat_body(
        profile, classifier_prompt(user_prompt), CLASSIFIER_SYSTEM)
    try:
        report, _raw = coordinator.query_worker(
            profile, classifier_prompt(user_prompt), system=CLASSIFIER_SYSTEM)
    except Exception as exc:
        parsed = parse_classifier_result("")
        parsed["classifier_error"] = f"CLASSIFIER_CALL_FAILED: {type(exc).__name__}"
        parsed["classifier_report"] = None
        parsed["classifier_request_payload"] = request_payload
        return parsed
    if not report.get("ok"):
        parsed = parse_classifier_result(report.get("answer") or "")
        parsed["route"] = "GENERAL"
        parsed["reason"] = "X1 classifier was unavailable; using the safe GENERAL fallback."
        parsed["classifier_valid"] = False
        parsed["classifier_error"] = "CLASSIFIER_UNAVAILABLE"
    else:
        parsed = parse_classifier_result(report.get("answer") or "")
    parsed["classifier_report"] = {
        key: report.get(key) for key in (
            "worker", "model", "returned_model", "backend", "http_status",
            "latency_ms", "finish_reason", "warnings",
        )
    }
    parsed["classifier_request_payload"] = request_payload
    return parsed


def node_route_state(node: dict[str, Any],
                     policy_snapshot: dict[str, Any] | None = None) -> tuple[str, str]:
    """Return AVAILABLE, WAKEABLE, or UNAVAILABLE without changing node state."""
    node_id = str(node.get("id") or "").upper()
    # REINS non-READY is a veto only. It must not replace external-node admission.
    summary = node.get("reins") or {}
    reins_managed = node.get("reins") is not None
    if reins_managed and summary.get("engine_state") != "READY":
        wakeable, reason = auto_wake.wakeability_from_summary(
            node_id, summary, policy_snapshot)
        if wakeable:
            return "WAKEABLE", reason
        return "UNAVAILABLE", (f"REINS engine is {summary.get('engine_state') or 'UNKNOWN'}; "
                               f"{reason}; route will not auto-wake")
    from external_execution import external_node
    if external_node(node_id) is not None:
        return ('SELECTABLE', 'External evidence must pass admission') if node.get('state') == 'ONLINE' else ('UNAVAILABLE', 'External endpoint unavailable')
    if reins_managed:
        if summary.get("engine_state") == "READY" and node.get("state") == "ONLINE":
            return "AVAILABLE", "READY with verified inference health"
        wakeable, reason = auto_wake.wakeability_from_summary(
            node_id, summary, policy_snapshot)
        if wakeable:
            return "WAKEABLE", reason
        return "UNAVAILABLE", (f"REINS engine is {summary.get('engine_state') or 'UNKNOWN'}; "
                               f"{reason}; route will not auto-wake")
    if node.get("state") != "ONLINE":
        return "UNAVAILABLE", f"inference state is {node.get('state') or 'UNKNOWN'}"
    return "AVAILABLE", "available"


def node_route_availability(node: dict[str, Any]) -> tuple[bool, str]:
    state, reason = node_route_state(node)
    return state == "AVAILABLE", reason


def availability_snapshot(nodes: list[dict[str, Any]] | None = None,
                          force: bool = True,
                          policy_snapshot: dict[str, Any] | None = None,
                          node_ids: list[str] | None = None) -> list[dict[str, Any]]:
    # node_ids (EXP-01C2): scope the probing to the caller's candidate node set
    # (Fabric offer collection). Omitted -> the unchanged full-fleet snapshot.
    # A forced probe's records completed in this call. Injected rows and a
    # non-force cache did not, and must not receive a completion anchor.
    probed_now = nodes is None and bool(force)
    records = (nodes if nodes is not None
               else health.probe_all(force=force, node_ids=node_ids)["nodes"])
    snapshot = []
    for node in records:
        from external_execution import external_node
        if external_node(node.get('id')) is not None:
            # Separate constructor: none of the EXO /engine/status fields are read.
            # last_checked is carried so admission can anchor proof freshness to
            # THIS row's own observation time, not to wall-clock re-assessment
            # time (a slow unrelated node must not age out an already-valid
            # candidate during the same fleet snapshot).
            row = {k: node.get(k) for k in ('configured_model', 'state', 'http_status',
                   'chat_probe_ok', 'chat_probe_checked_at', 'chat_probe_endpoint',
                   'chat_probe_requested_model', 'chat_probe_served_model',
                   'desired_observation', 'served_context', 'opt_in_models',
                   'forbid_surprise_model_swap', 'last_checked')}
            row.update(node=node['id'], observed_model=node.get('chat_probe_served_model'),
                       resident=False, process_healthy=False, wakeable=False)
            from adapters.intelligence_admission import describe
            decision = describe(row)
            selectable = decision['state'] == 'SELECTABLE'
            row.update(route_state=decision['state'], admission=decision['evidence'],
                       available=selectable, reason=decision['reason'])
            snapshot.append(row)
            continue
        route_state, reason = node_route_state(node, policy_snapshot)
        reins = node.get("reins") or {}
        ids = node.get("detected_models") or []
        observed = ids[0] if node.get("models_kind") == "loaded" and node.get("models_endpoint_semantics") == "loaded" and len(ids) == 1 else None
        # Catalog listings alone never prove residence and must not promote
        # catalog[0]. Mac lab-brain R0: the configured/pinned model may become
        # observed only when it appears in the catalog AND chat_probe_ok is True.
        configured = node.get("configured_model")
        ids_cf = {str(i).casefold() for i in (ids or [])}
        if (
            observed is None
            and node.get("models_endpoint_semantics") == "catalog"
            and configured
            and str(configured).casefold() in ids_cf
            and node.get("chat_probe_ok") is True
        ):
            # Chat probe success is the residence proof for catalog nodes.
            # Identity stays UNVERIFIED_BY_BACKEND (catalog alone never verifies);
            # resident + identity_evidence=chat_probe_pin carry the honest label.
            observed = configured
        healthy = node.get("state") == "ONLINE" and route_state == "AVAILABLE"
        desired = reins.get("desired_engine") or {}
        snapshot.append({
            "admission": {
                "operator_stop": desired.get("stopped_by_operator") is True,
                "desired_intent": desired.get("intent"),
                # Who set the intent: an undeclared DEFAULT STOPPED ("never switched
                # on") is not the same evidence as an operator/enrollment STOP.
                "desired_set_by": desired.get("set_by"),
                "desired_declaration": desired.get("declaration_state"),
                "operating": ({k: (reins.get("operating_state") or {}).get(k)
                               for k in ("observed_mode", "transition_state", "desired_mode", "adoption_profile")}
                              if isinstance(reins.get("operating_state"), dict) else None),
                "desired_status_http": reins.get("desired_status_http"),
                "desired_engine": reins.get("desired_engine"),
                "owner": (reins.get("workload_owner") if reins.get("workload_owner") != "REINS" else None) or ("REINS" if type(reins.get("pid")) is int and reins["pid"] > 0 and reins.get("pid_alive") is True and reins.get("backend_control") is True and not reins.get("unmanaged_pids") else "UNKNOWN"),
                "managed_pid": reins.get("pid"), "pid_alive": reins.get("pid_alive"),
                "backend_control": reins.get("backend_control"),
                "unmanaged_pids": reins.get("unmanaged_pids"),
                "busy": reins.get("busy"), "reserved": reins.get("reserved"),
                "fresh": bool(node.get("last_checked") and reins.get("available") is True),
                # status_observed_at is the /engine/status stamp, before the rest
                # of this node's probe and before a slow sibling returns.
                "observed_at": reins.get("status_observed_at") or node.get("last_checked"),
                "busy_reason": reins.get("busy_reason"),
                "source": "REINS /engine/status; optional REINS Next /desired",
            },
            "exact_profile": node.get("exact_profile"),
            "molding_observation": node.get("molding_observation"),
            "configured_model": node.get("configured_model"),
            "observed_model": observed,
            "resident": bool(healthy and observed),
            "process_healthy": bool(healthy),
            "chat_probe_ok": node.get("chat_probe_ok"),
            "forbid_surprise_model_swap": bool(node.get("forbid_surprise_model_swap")),
            "opt_in_models": list(node.get("opt_in_models") or []),
            "served_context": node.get("served_context"),
            "props_observation": node.get("props_observation"),
            "node": node.get("id"),
            "state": node.get("state"),
            "http_status": node.get("http_status"),
            "reins_available": reins.get("available") if node.get("reins") else None,
            "reins_engine_state": reins.get("engine_state") if node.get("reins") else None,
            "backend_control": reins.get("backend_control") if node.get("reins") else None,
            "unmanaged_pids": reins.get("unmanaged_pids") if node.get("reins") else None,
            "loaded_model": reins.get("current_model_id") if node.get("reins") else None,
            "route_state": route_state,
            "wakeable": route_state == "WAKEABLE",
            "available_for_auto_route": route_state in {"AVAILABLE", "WAKEABLE"},
            "availability_reason": reason,
        })
        if probed_now and reins.get("status_observed_at") and node.get("last_checked"):
            snapshot[-1]["admission"]["observation_completed_at"] = node["last_checked"]
    return snapshot


def select_route(route_class: str, reason: str, snapshot: list[dict[str, Any]]) -> dict[str, Any]:
    from adapters import warm_selection
    route = route_class if route_class in ROUTE_TABLE else "GENERAL"
    rows = warm_selection.candidates(snapshot, warm_selection.ROUTE_CAPABILITY.get(route, "general"))
    selected = "FULL_COUNCIL" if route == "FULL_COUNCIL" else rows[0]["node"] if rows else None
    return {"route_class": route, "preferred_node": selected, "selected_node": selected,
            "fallback_used": False, "wake_required": False,
            "route_reason": rows[0]["reason"] if rows and route != "FULL_COUNCIL" else reason,
            "availability_snapshot": snapshot}


def worker_profile(node_id: str) -> dict[str, Any] | None:
    return cc_config.worker_profiles().get(node_id)


def route_artifact_dir() -> Path:
    return cc_config.RUNS_DIR / "auto-route"


def quality_artifact_dir() -> Path:
    return cc_config.RUNS_DIR / "quality"
