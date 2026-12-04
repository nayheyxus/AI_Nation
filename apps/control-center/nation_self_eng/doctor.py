"""AI NATION Doctor R0: deterministic observation-only diagnosis.

Pure function over a snapshot. HTTP 200 is not inference. A missing RPC
sidecar is not a dead worker. Trusted Observation 503 is not OFFLINE.
Doctor never starts, stops, acquires, deploys, or writes.
"""
from __future__ import annotations

from nation_self_eng.contract import (
    DECLARATION_STATES,
    DESIRED_INTENTS,
    DISTRIBUTED_STATES,
    DOCTOR_CONTRACT,
    FINDING_CODES,
    HTTP_CLASSES,
    IDENTITY_STATES,
    MIND_STATES,
    OVERALL_FROM_COUNTS,
    RPC_KINDS,
    SELF_HEALING,
    SET_BY,
    SEVERITY_RANK,
    SUPERBRAIN_DISTINCTION,
    TO_STATUSES,
)


def _obj(value, label):
    if not isinstance(value, dict):
        raise ValueError(label)
    return value


def _finding(code, severity, owner, observed_fact, inferred_diagnosis,
             missing_unverified, suggested_operator_action, why, not_this):
    if code not in FINDING_CODES:
        raise ValueError("unknown finding code")
    if severity not in SEVERITY_RANK:
        raise ValueError("unknown severity")
    return {
        "code": code,
        "severity": severity,
        "owner": owner,
        "observed_fact": observed_fact,
        "inferred_diagnosis": inferred_diagnosis,
        "missing_unverified": list(missing_unverified or []),
        "suggested_operator_action": suggested_operator_action,
        "why": why,
        "not_this": list(not_this or []),
    }


def _http_class(engine):
    health = engine.get("http_health") if isinstance(engine.get("http_health"), dict) else {}
    declared = health.get("class")
    if declared in HTTP_CLASSES:
        return declared
    status = health.get("status")
    if not isinstance(status, int):
        return None
    try:
        from adapters.health import classify
        return classify(status, health.get("payload"))
    except Exception:
        if 200 <= status < 300:
            return "ONLINE"
        if status == 0:
            return "OFFLINE"
        return "DEGRADED"


def _identity(engine):
    declared = engine.get("identity")
    if declared in IDENTITY_STATES:
        return declared
    served = engine.get("served_model")
    configured = engine.get("configured_model")
    catalog = engine.get("catalog_identity")
    kind = "catalog" if catalog else "loaded"
    ids = []
    if isinstance(served, str) and served:
        ids.append(served)
    if isinstance(catalog, str) and catalog:
        ids.append(catalog)
    try:
        from adapters.health import identity_assessment
        ident, _warnings = identity_assessment(kind, ids, configured)
        return ident
    except Exception:
        if not ids or not configured:
            return "UNKNOWN"
        if str(served or "").casefold() == str(configured).casefold():
            return "VERIFIED"
        return "MISMATCH"


def _boolish(value):
    return value if type(value) is bool else None


def _worker_layers(engine):
    process = _boolish(engine.get("process_present"))
    listener = engine.get("listener") if isinstance(engine.get("listener"), dict) else {}
    listener_present = _boolish(listener.get("present"))
    http_class = _http_class(engine)
    proof = engine.get("inference_proof") if isinstance(engine.get("inference_proof"), dict) else {}
    inference_ok = _boolish(proof.get("ok"))
    state = engine.get("state")
    return {
        "process": process,
        "listener": listener_present,
        "http_class": http_class,
        "inference_ok": inference_ok,
        "inference_warning": proof.get("warning"),
        "state": state if isinstance(state, str) else None,
        "pid": engine.get("pid"),
        "start_time": engine.get("start_time"),
        "served": engine.get("served_model"),
        "configured": engine.get("configured_model"),
        "identity": _identity(engine),
    }


def _authoritative_pid(pid):
    return isinstance(pid, int) and not isinstance(pid, bool) and pid > 0


def _worker_healthy(layers):
    """Healthy requires positive proof of every engine layer. Absence is not success."""
    return (
        layers["process"] is True
        and _authoritative_pid(layers["pid"])
        and layers["listener"] is True
        and layers["http_class"] == "ONLINE"
        and layers["inference_ok"] is True
    )


def _runtime_ready(layers):
    if layers["state"] == "READY" and layers["process"] is True and _authoritative_pid(layers["pid"]):
        return True
    return _worker_healthy(layers)


def _evidence_complete(layers):
    return _worker_healthy(layers)


def _missing(*parts):
    out = []
    for part in parts:
        if isinstance(part, list):
            out.extend(item for item in part if item)
        elif part:
            out.append(part)
    return out


def _runtime_capability_view(raw):
    """Additive. Absent field stays absent. Garbage becomes UNKNOWN, never a crash."""
    if raw is None:
        return None
    if not isinstance(raw, dict):
        return {
            "result": "UNKNOWN",
            "reason_code": "EVIDENCE_INVALID",
            "fail_closed": True,
            "binary_path": None,
            "expected_backend": None,
            "expected_device_ids": [],
            "discovered_backends": [],
            "discovered_device_ids": [],
            "invoked_at": None,
            "age_s": None,
        }
    result = raw.get("result")
    if result not in ("PASS", "FAIL", "UNKNOWN"):
        result = "UNKNOWN"
        reason = "EVIDENCE_INVALID"
    else:
        reason = raw.get("reason_code")
    return {
        "binary_path": raw.get("binary_path"),
        "binary_hash": raw.get("binary_hash"),
        "invoked_at": raw.get("invoked_at") or raw.get("observed_at"),
        "expected_backend": raw.get("expected_backend"),
        "expected_device_ids": list(raw.get("expected_device_ids") or []),
        "discovered_backends": list(raw.get("discovered_backends") or []),
        "discovered_device_ids": list(raw.get("discovered_device_ids") or []),
        "raw_evidence_summary": raw.get("raw_evidence_summary"),
        "result": result,
        "reason_code": reason,
        "age_s": raw.get("age_s"),
        "ok": result == "PASS",
        "fail_closed": result != "PASS",
    }


def _node_report(node):
    owner = node.get("node_id")
    if not isinstance(owner, str) or not owner.strip():
        raise ValueError("node_id")
    host = _obj(node.get("host") or {}, "host")
    reins = _obj(node.get("reins") or {}, "reins")
    engine = _obj(node.get("engine") or {}, "engine")
    reservation = _obj(node.get("reservation") or {}, "reservation")
    to = _obj(node.get("trusted_observation") or {}, "trusted_observation")
    rpc = _obj(node.get("rpc") or {}, "rpc")
    layers = _worker_layers(engine)
    to_status = to.get("status") if to.get("status") in TO_STATUSES else None
    rpc_kind = rpc.get("kind") if rpc.get("kind") in RPC_KINDS else None
    mind = rpc.get("superbrain_mind") if rpc.get("superbrain_mind") in MIND_STATES else None
    distributed = rpc.get("distributed_model") if rpc.get("distributed_model") in DISTRIBUTED_STATES else None
    sidecar = _boolish(rpc.get("sidecar_present"))
    desired = reins.get("desired_intent") if reins.get("desired_intent") in DESIRED_INTENTS else None
    declaration = reins.get("declaration_state") if reins.get("declaration_state") in DECLARATION_STATES else None
    set_by = reins.get("set_by") if reins.get("set_by") in SET_BY else None
    healing = reins.get("self_healing") if reins.get("self_healing") in SELF_HEALING else None
    host_reachable = _boolish(host.get("reachable"))
    reins_reachable = _boolish(reins.get("reachable"))

    stale = {
        "ready_but_process_gone": layers["state"] == "READY" and layers["process"] is False,
        "stale_planned_identity": bool(engine.get("stale_planned_identity")),
        "listener_without_process": layers["listener"] is True and layers["process"] is False,
        "configured_vs_served_mismatch": (
            isinstance(layers["served"], str)
            and isinstance(layers["configured"], str)
            and layers["served"].casefold() != layers["configured"].casefold()
            # The collector may have verified distinct configured/served aliases.
            # Preserve that assessment instead of reclassifying by spelling.
            and layers["identity"] != "VERIFIED"
        ),
        "desired_running_runtime_stopped": desired == "RUNNING" and layers["state"] == "STOPPED",
        "runtime_ready_policy_manual": (
            _runtime_ready(layers)
            and healing == "OFF"
            and (
                (declaration == "UNDECLARED" and set_by == "DEFAULT")
                or desired == "STOPPED"
            )
        ),
    }

    projected = {
        "node_id": owner,
        "role": node.get("role"),
        "host": {
            "reachable": host_reachable,
            "physical_lan_address": host.get("physical_lan_address"),
            "route": host.get("route"),
            "interface": host.get("interface"),
            "confidence": host.get("confidence") or "unknown",
        },
        "reins": {
            "reachable": reins_reachable,
            "api_version": reins.get("api_version"),
            "generation": reins.get("generation"),
            "lifecycle_capability": reins.get("lifecycle_capability"),
            "desired_intent": desired,
            "declaration_state": declaration,
            "set_by": set_by,
            "self_healing": healing,
            "provenance": reins.get("provenance"),
        },
        "engine": {
            "process_present": layers["process"],
            "pid": layers["pid"],
            "reported_pid": engine.get("reported_pid"),
            "pid_alive": engine.get("pid_alive"),
            "ownership": engine.get("ownership"),
            "engine_healthy": engine.get("engine_healthy"),
            "loaded_model": engine.get("loaded_model"),
            "start_time": layers["start_time"],
            "listener": engine.get("listener") if isinstance(engine.get("listener"), dict) else {},
            "http_health": engine.get("http_health") if isinstance(engine.get("http_health"), dict) else {},
            "http_class": layers["http_class"],
            "inference_proof": engine.get("inference_proof") if isinstance(engine.get("inference_proof"), dict) else {},
            "served_model": layers["served"],
            "configured_model": layers["configured"],
            **({'configured_profile_id': engine['configured_profile_id']}
               if engine.get('configured_profile_id') is not None else {}),
            "catalog_identity": engine.get("catalog_identity"),
            "identity": layers["identity"],
            "state": layers["state"],
        },
        "reservation": {
            "ra1_reachable": _boolish(reservation.get("ra1_reachable")),
            "authenticated_snapshot": _boolish(reservation.get("authenticated_snapshot")),
            "state": reservation.get("state"),
            "fail_closed": _boolish(reservation.get("fail_closed")),
            "uncertainty": reservation.get("uncertainty"),
            "action": "snapshot_only",
        },
        "trusted_observation": {
            "status": to_status or "unavailable",
            "detail": to.get("detail"),
        },
        "rpc": {
            "kind": rpc_kind,
            "sidecar_present": sidecar,
            "sidecar_process": rpc.get("sidecar_process"),
            "sidecar_listener": rpc.get("sidecar_listener"),
            "superbrain_mind": mind,
            "coordinator_state": rpc.get("coordinator_state"),
            "distributed_model": distributed,
        },
        "stale": stale,
        "worker_healthy": _worker_healthy(layers),
        "evidence_complete": _evidence_complete(layers),
    }
    cap = _runtime_capability_view(node.get("runtime_capability"))
    if cap is not None:
        projected["runtime_capability"] = cap
    return projected, layers, to_status, rpc_kind, mind, sidecar, desired, declaration, set_by, healing, host_reachable, reins_reachable, stale


def _diagnose_node(node, findings, checks):
    try:
        projected, layers, to_status, rpc_kind, mind, sidecar, desired, declaration, set_by, healing, host_reachable, reins_reachable, stale = _node_report(node)
    except (KeyError, ValueError, TypeError) as exc:
        owner = node.get("node_id") if isinstance(node, dict) else "UNKNOWN"
        findings.append(_finding(
            "EVIDENCE_INVALID", "WARNING", owner or "UNKNOWN",
            f"Node snapshot could not be projected: {type(exc).__name__}",
            "This node cannot be assessed from the supplied evidence.",
            ["well-formed node snapshot"],
            "Inspect the Doctor fixture or collector output; do not infer healthy or offline.",
            "Malformed evidence is not a resolved engine state.",
            ["WORKER_OFFLINE", "ENGINE_MISSING"],
        ))
        checks.append({"owner": owner or "UNKNOWN", "state": "UNKNOWN", "detail": "invalid node evidence"})
        return None

    owner = projected["node_id"]
    healthy = projected["worker_healthy"]
    start = len(findings)

    if host_reachable is False:
        findings.append(_finding(
            "HOST_UNREACHABLE", "HIGH", owner,
            f"Host reachable=false; lan={projected['host']['physical_lan_address']}; "
            f"route={projected['host']['route']}; interface={projected['host']['interface']}",
            "The host did not answer the bounded reachability probe.",
            _missing(["route"] if not projected["host"]["route"] else [],
                     ["interface"] if not projected["host"]["interface"] else []),
            "Check physical LAN connectivity on the recorded address; this is not proof the engine process is gone.",
            "Host reachability is a machine fact, not an engine or RPC-sidecar fact.",
            ["RPC_MISSING_ONLY", "ENGINE_INFERENCE_UNPROVEN"],
        ))

    if reins_reachable is False:
        findings.append(_finding(
            "REINS_UNREACHABLE", "HIGH" if host_reachable is True else "WARNING", owner,
            f"REINS reachable=false; api_version={projected['reins']['api_version']}; "
            f"generation={projected['reins']['generation']}",
            "The REINS control plane did not answer. Engine inference may still be up.",
            ["REINS API/version/generation"] if not projected["reins"]["api_version"] else [],
            "Check REINS availability with the existing protected probe. Do not treat this as WORKER_OFFLINE.",
            "REINS unreachability is not equivalent to a dead inference worker.",
            ["WORKER_OFFLINE", "RPC_MISSING_ONLY"],
        ))
    elif projected["reins"].get("provenance") == "AUTH_FAILED" or node.get("reins", {}).get("state") == "AUTH_FAILED":
        findings.append(_finding(
            "REINS_AUTH_FAILED", "WARNING", owner,
            "REINS answered but authentication failed.",
            "Credential mismatch or protected-endpoint refusal. Engine state is unverified via REINS.",
            ["authenticated REINS engine/status"],
            "Inspect the Control Center REINS token against the node token.",
            "Auth failure is not offline.",
            ["WORKER_OFFLINE", "HOST_UNREACHABLE"],
        ))

    # RPC sidecar vs independent worker. Sidecar absence is not ENGINE_MISSING.
    sidecar_expected = rpc_kind == "rpc_sidecar" or mind in ("PRESENT", "MISSING")
    if sidecar_expected and sidecar is False and healthy:
        findings.append(_finding(
            "RPC_MISSING_ONLY", "WARNING", owner,
            f"Independent worker healthy (process pid={layers['pid']}, http={layers['http_class']}, "
            f"inference_ok=true, identity={layers['identity']}); RPC sidecar present=false; "
            f"superbrain mind={mind}; distributed_model={projected['rpc']['distributed_model']}; "
            f"coordinator={projected['rpc']['coordinator_state']}",
            "The RPC sidecar required for Superbrain distributed inference is absent. "
            "The independent model worker is not the fault.",
            _missing(["sidecar process image"] if not (projected["rpc"].get("sidecar_process") or {}).get("image") else []),
            "Restore only the ggml-rpc-server sidecar on the declared RPC port. "
            "Do not restart the independent worker, do not change desired engine state, "
            "and do not ENGAGE Superbrain from Doctor/Engineer R0.",
            "Worker process, HTTP health, and actual generation all succeeded. "
            "The missing fact is the RPC sidecar / Superbrain mind, which is a different "
            "plane from AUTO ROUTE / QUALITY / FULL COUNCIL orchestration.",
            ["WORKER_OFFLINE", "ENGINE_MISSING", "WORKER_HEALTHY_TO_FAIL_CLOSED"],
        ))
    elif sidecar_expected and sidecar is True and mind == "MISSING":
        findings.append(_finding(
            "SUPERBRAIN_MIND_MISSING", "WARNING", owner,
            f"RPC sidecar present={sidecar}; superbrain mind=MISSING; "
            f"coordinator={projected['rpc']['coordinator_state']}; "
            f"distributed_model={projected['rpc']['distributed_model']}",
            "The sidecar is up but this node is not a present Superbrain mind.",
            ["coordinator placement verification"],
            "Inspect Superbrain coordinator state. Do not restart the independent worker.",
            "Sidecar liveness is not Superbrain assembly. Orchestration modes are unrelated.",
            ["RPC_MISSING_ONLY", "ENGINE_MISSING", "WORKER_OFFLINE"],
        ))

    if layers["state"] == "READY" and not _authoritative_pid(layers["pid"]):
        findings.append(_finding(
            "READY_WITHOUT_PROCESS_IDENTITY", "HIGH", owner,
            f"engine.state=READY; process_present={layers['process']}; pid={layers['pid']}",
            "READY without an authoritative PID/process identity is not a healthy worker.",
            ["authoritative pid"] if not _authoritative_pid(layers["pid"]) else [],
            "Confirm the live process identity. Do not treat READY as proof of a running engine.",
            "A READY label without PID is incomplete evidence, not CLEAR and not inferred health.",
            ["WORKER_OFFLINE", "RPC_MISSING_ONLY"],
        ))
    if layers["process"] is True and layers["listener"] is False:
        findings.append(_finding(
            "PROCESS_WITHOUT_LISTENER", "WARNING", owner,
            f"process_present=true; pid={layers['pid']}; listener.present=false",
            "A process is present without the required listener.",
            ["listener bind/port"],
            "Identify whether the engine bound the expected port. A PID is not a listener.",
            "PID-only evidence is not worker health.",
            ["WORKER_OFFLINE", "RPC_MISSING_ONLY"],
        ))
    if layers["http_class"] in (None, "OFFLINE", "UNKNOWN") and not _worker_healthy(layers):
        if layers["process"] is True or layers["http_class"] is None:
            findings.append(_finding(
                "ENGINE_HTTP_UNAVAILABLE", "WARNING", owner,
                f"http_class={layers['http_class']}; process_present={layers['process']}",
                "HTTP health is unavailable or unproven. That is not working inference.",
                ["HTTP health class"] if layers["http_class"] is None else [],
                "Probe the engine health endpoint. Do not infer success from a missing result.",
                "HTTP unavailability is not healthy proof.",
                ["WORKER_OFFLINE"],
            ))
    if layers["inference_ok"] is False:
        findings.append(_finding(
            "ENGINE_INFERENCE_UNPROVEN", "WARNING", owner,
            f"http_class={layers['http_class']}; inference_ok=false; warning={layers['inference_warning']}",
            "Actual generation was tested and failed. HTTP health is a separate fact.",
            [],
            "Inspect the identity-bound inference probe. Do not treat HTTP 200 as working inference.",
            "Doctor separates process existence, HTTP health, model identity, and actual generation.",
            ["WORKER_OFFLINE", "RPC_MISSING_ONLY"],
        ))
    if layers["inference_ok"] is None:
        findings.append(_finding(
            "INFERENCE_UNVERIFIED", "WARNING", owner,
            "inference_proof.ok is absent; generation was not tested.",
            "Untested inference is unverified. Absence of a failure is not success.",
            ["identity-bound generation proof"],
            "Run the identity-bound inference probe. Do not infer that the model generates.",
            "Unverified is a distinct state from ENGINE_INFERENCE_UNPROVEN (tested and failed).",
            ["WORKER_OFFLINE"],
        ))
    unknown_slots = []
    if layers["process"] is None:
        unknown_slots.append("process_present")
    if layers["process"] is True and not _authoritative_pid(layers["pid"]):
        unknown_slots.append("pid")
    if layers["listener"] is None:
        unknown_slots.append("listener")
    if layers["http_class"] is None:
        unknown_slots.append("http_class")
    if layers["inference_ok"] is None:
        unknown_slots.append("inference_ok")
    if unknown_slots:
        findings.append(_finding(
            "WORKER_EVIDENCE_INCOMPLETE", "WARNING", owner,
            "Required engine evidence missing: " + ", ".join(unknown_slots),
            "Incomplete evidence cannot classify a worker as healthy or CLEAR.",
            unknown_slots,
            "Collect the missing engine-layer facts. Do not infer health from missing data.",
            "CLEAR/HIGH requires positive required evidence, not the absence of a failure rule.",
            ["WORKER_OFFLINE"],
        ))

    specific_stale = stale["ready_but_process_gone"] or stale["listener_without_process"]
    if not healthy:
        process_gone = layers["process"] is False
        listener_gone = layers["listener"] is not True
        http_dead = layers["http_class"] in ("OFFLINE", None)
        inference_dead = layers["inference_ok"] is not True
        if process_gone and not specific_stale and (desired == "RUNNING" or sidecar_expected is False):
            if host_reachable is False or (listener_gone and http_dead and inference_dead):
                findings.append(_finding(
                    "WORKER_OFFLINE", "HIGH", owner,
                    f"process_present={layers['process']}; listener={layers['listener']}; "
                    f"http_class={layers['http_class']}; inference_ok={layers['inference_ok']}; "
                    f"host_reachable={host_reachable}",
                    "The independent model worker is not serving.",
                    _missing(
                        ["process pid"] if layers["pid"] is None else [],
                        ["inference proof"] if layers["inference_ok"] is None else [],
                    ),
                    "Inspect host reachability, REINS engine/status, and the worker listener. "
                    "Do not confuse this with a missing RPC sidecar.",
                    "No process, no proven listener, and no generation proof. "
                    "This is not RPC_MISSING_ONLY.",
                    ["RPC_MISSING_ONLY", "WORKER_HEALTHY_TO_FAIL_CLOSED"],
                ))
            findings.append(_finding(
                "ENGINE_MISSING", "HIGH" if desired == "RUNNING" else "WARNING", owner,
                f"process_present=false; desired_intent={desired}; engine.state={layers['state']}",
                "The engine process is not present.",
                ["pid/start time"] if layers["pid"] is None else [],
                "This is an engine-process finding. A missing RPC sidecar is a different code.",
                "ENGINE_MISSING names the worker/engine process, not ggml-rpc-server.",
                ["RPC_MISSING_ONLY"],
            ))

    if healthy and to_status == "fail_closed_503":
        findings.append(_finding(
            "WORKER_HEALTHY_TO_FAIL_CLOSED", "WARNING", owner,
            f"Worker healthy (process, HTTP ONLINE, inference_ok=true, identity={layers['identity']}); "
            f"Trusted Observation status=fail_closed_503",
            "The worker is serving. Trusted Observation is authenticated fail-closed, not a dead worker.",
            ["fresh VERIFIED resident observation"],
            "Inspect the observation HTTPS listener and fail-closed reason. Do not restart the worker. "
            "Do not rewrite Trusted Observation evidence.",
            "Expected TO 503 means resident observation is incomplete/unknown. "
            "That is a TO plane fact. Worker health was independently proven.",
            ["WORKER_OFFLINE", "ENGINE_MISSING", "RPC_MISSING_ONLY"],
        ))
    elif healthy and to_status in ("stale", "unavailable"):
        findings.append(_finding(
            "WORKER_HEALTHY_TO_UNVERIFIED", "INFO" if to_status == "unavailable" else "WARNING", owner,
            f"Worker healthy; Trusted Observation status={to_status}",
            "Worker inference is proven; Trusted Observation evidence is not currently VERIFIED.",
            ["authenticated VERIFIED observation"],
            "Refresh or inspect TO. Do not treat the worker as OFFLINE.",
            "Unverified TO is not worker death.",
            ["WORKER_OFFLINE"],
        ))
    elif healthy and to_status == "auth_failure":
        findings.append(_finding(
            "WORKER_HEALTHY_TO_AUTH_FAILURE", "WARNING", owner,
            "Worker healthy; Trusted Observation authentication failed.",
            "The worker is serving. TO HMAC/TLS authentication failed.",
            ["valid observation credential"],
            "Inspect observation key/audience/TLS. Do not restart the worker.",
            "TO auth failure is not OFFLINE.",
            ["WORKER_OFFLINE", "WORKER_HEALTHY_TO_FAIL_CLOSED"],
        ))
    elif to_status == "absent" and not any(f["code"].startswith("WORKER_HEALTHY_TO") and f["owner"] == owner for f in findings[start:]):
        findings.append(_finding(
            "TO_ABSENT", "INFO", owner,
            "Trusted Observation endpoint is absent.",
            "No TO listener is configured or discovered for this node.",
            ["observation origin/port"],
            "Confirm whether TO is expected on this node. Absence is not worker OFFLINE.",
            "TO is optional per node until activated. Worker health is a separate domain.",
            ["WORKER_OFFLINE"],
        ))
    elif to_status == "stale" and not healthy:
        findings.append(_finding(
            "TO_STALE", "WARNING", owner,
            "Trusted Observation evidence is stale.",
            "Stale TO cannot describe current residence.",
            ["fresh observation"],
            "Collect a newer authenticated observation. Do not rewrite evidence.",
            "Stale evidence is not a current VERIFIED or fail-closed reading.",
            ["WORKER_OFFLINE"],
        ))
    elif to_status == "auth_failure" and not healthy:
        findings.append(_finding(
            "TO_AUTH_FAILURE", "WARNING", owner,
            "Trusted Observation authentication failed.",
            "TO credential was rejected.",
            ["observation HMAC/TLS"],
            "Inspect observation authentication. This is not by itself WORKER_OFFLINE.",
            "Auth failure and worker death are different planes.",
            ["WORKER_OFFLINE"],
        ))
    elif to_status == "fail_closed_503" and not healthy:
        findings.append(_finding(
            "TO_FAIL_CLOSED", "WARNING", owner,
            "Trusted Observation returned authenticated fail-closed HTTP 503.",
            "TO is fail-closed. Combine with engine facts; do not flatten to OFFLINE solely from 503.",
            ["independent engine process/HTTP/inference facts"],
            "Read engine domains. A 503 here is expected when residence is incomplete/unknown.",
            "Fail-closed 503 is a defined TO outcome, not a dead worker proof.",
            ["WORKER_OFFLINE"],
        ))

    if stale["runtime_ready_policy_manual"]:
        findings.append(_finding(
            "RUNTIME_READY_POLICY_MANUAL", "INFO", owner,
            f"Runtime ready (state={layers['state']}, process={layers['process']}, "
            f"http={layers['http_class']}, inference_ok={layers['inference_ok']}); "
            f"desired_intent={desired}; declaration_state={declaration}; set_by={set_by}; "
            f"self_healing={healing}",
            "The engine is actually serving while durable policy is manual "
            "(DEFAULT / UNDECLARED / STOPPED) and self-healing is OFF. Both facts are true.",
            [],
            "Leave self-healing OFF unless an operator explicitly declares desired RUNNING. "
            "Do not enable self-healing merely to normalize the fleet.",
            "Observed runtime and durable desired/policy are different authorities. "
            "Doctor reports the disagreement; it does not pick a winner or heal it.",
            ["WORKER_OFFLINE", "DESIRED_RUNNING_RUNTIME_STOPPED"],
        ))

    if stale["desired_running_runtime_stopped"]:
        findings.append(_finding(
            "DESIRED_RUNNING_RUNTIME_STOPPED", "WARNING", owner,
            f"desired_intent=RUNNING; engine.state=STOPPED; process_present={layers['process']}",
            "Durable policy asks RUNNING but the runtime is STOPPED.",
            [],
            "Inspect why the engine is stopped. Use PREVIEW REPAIR only when Doctor proves a bounded trusted start is available. Self-healing remains an operator decision.",
            "Desired RUNNING is not proof the process exists; STOPPED runtime is not a desired-state write.",
            ["RUNTIME_READY_POLICY_MANUAL", "RPC_MISSING_ONLY"],
        ))

    if stale["ready_but_process_gone"]:
        findings.append(_finding(
            "READY_PROCESS_GONE", "HIGH", owner,
            f"engine.state=READY; process_present=false; pid={layers['pid']}",
            "A READY label is present without a process. This is stale or contradictory runtime evidence.",
            ["current pid/start time"],
            "Do not trust READY. Confirm with a fresh process listing and engine/status. Do not flatten to generic OFFLINE without recording this contradiction.",
            "READY-without-process is a specific stale-state diagnosis, not WORKER_OFFLINE.",
            ["WORKER_OFFLINE", "RPC_MISSING_ONLY"],
        ))

    if stale["listener_without_process"]:
        findings.append(_finding(
            "LISTENER_WITHOUT_PROCESS", "WARNING", owner,
            f"listener.present=true; process_present=false; "
            f"port={(projected['engine']['listener'] or {}).get('port')}",
            "A listener is reported without the expected engine process.",
            ["listener owner pid"],
            "Identify which process owns the port. It may be a leftover or a different image.",
            "A port in use is not the expected engine process. rpc_ops already taught this lesson for sidecars.",
            ["WORKER_OFFLINE", "RPC_MISSING_ONLY"],
        ))

    if stale["configured_vs_served_mismatch"] or layers["identity"] == "MISMATCH":
        findings.append(_finding(
            "CONFIGURED_SERVED_MISMATCH", "WARNING", owner,
            f"configured_model={layers['configured']}; served_model={layers['served']}; "
            f"identity={layers['identity']}; catalog_identity={projected['engine']['catalog_identity']}",
            "Configured/catalog identity does not match the served alias/id.",
            [],
            "Compare loaded-semantics /v1/models and the identity-bound inference probe. Catalog presence is not load proof.",
            "health.identity_assessment already distinguishes VERIFIED, MISMATCH, and UNVERIFIED_BY_BACKEND.",
            ["WORKER_OFFLINE", "ENGINE_INFERENCE_UNPROVEN"],
        ))

    cap = projected.get("runtime_capability")
    if isinstance(cap, dict) and cap.get("result") == "FAIL":
        findings.append(_finding(
            "RUNTIME_CAPABILITY_MISMATCH", "WARNING", owner,
            "expected backend=%s devices=%s; discovered backends=%s devices=%s; "
            "binary=%s; invoked_at=%s; reason=%s" % (
                cap.get("expected_backend"), cap.get("expected_device_ids"),
                cap.get("discovered_backends"), cap.get("discovered_device_ids"),
                cap.get("binary_path"), cap.get("invoked_at"), cap.get("reason_code"),
            ),
            "The approved llama.cpp binary did not list the configured accelerator device. "
            "This is not proof the worker process is down and does not change READY.",
            ["fresh --list-devices from a list-and-exit binary"],
            "Inspect the approved list-and-exit binary and its --list-devices output. "
            "Do not stop the worker. Do not treat nvidia-smi or an open RPC port as CUDA proof.",
            "Runtime capability is an observation of the binary's listed devices, "
            "not engine lifecycle and not Superbrain admission.",
            ["WORKER_OFFLINE", "ENGINE_MISSING", "RPC_MISSING_ONLY"],
        ))
    elif isinstance(cap, dict) and cap.get("result") == "UNKNOWN":
        findings.append(_finding(
            "RUNTIME_CAPABILITY_UNPROVEN", "INFO", owner,
            "runtime capability result=UNKNOWN reason=%s binary=%s invoked_at=%s" % (
                cap.get("reason_code"), cap.get("binary_path"), cap.get("invoked_at"),
            ),
            "Doctor could not prove the configured device from --list-devices. Fail-closed: not PASS.",
            ["list-and-exit binary path in REINS/Doctor catalog"],
            "Configure a list-and-exit llama.cpp binary (not ggml-rpc-server) if this node should be attested. "
            "Do not start, stop, or repair from this finding.",
            "UNKNOWN is not a healthy CUDA claim and not a worker-offline claim.",
            ["WORKER_OFFLINE", "RUNTIME_CAPABILITY_MISMATCH"],
        ))

    if stale["stale_planned_identity"]:
        findings.append(_finding(
            "STALE_PLANNED_IDENTITY", "WARNING", owner,
            "Planned/configured identity is marked stale relative to what is served.",
            "The planned identity should not be treated as the current served identity.",
            ["fresh loaded-semantics identity"],
            "Refresh identity evidence. Do not route as if the planned alias is loaded.",
            "Planned identity is not served identity.",
            ["WORKER_OFFLINE"],
        ))

    ra = projected["reservation"]
    if ra["fail_closed"] is True:
        findings.append(_finding(
            "RA1_FAIL_CLOSED", "WARNING", owner,
            f"RA-1 fail_closed=true; reachable={ra['ra1_reachable']}; "
            f"authenticated_snapshot={ra['authenticated_snapshot']}; state={ra['state']}; "
            f"uncertainty={ra['uncertainty']}",
            "Reservation authority outcome is fail-closed / uncertain. Snapshot only; no acquire was attempted.",
            ["authenticated snapshot"] if ra["authenticated_snapshot"] is not True else [],
            "Retry a snapshot later. Doctor and Engineer R0 must not acquire a lease.",
            "Uncertainty is not FREE and not a held claim. Fail-closed is the RA-1 contract.",
            ["WORKER_OFFLINE"],
        ))
    elif ra["ra1_reachable"] is False:
        findings.append(_finding(
            "RA1_UNREACHABLE", "WARNING", owner,
            "RA-1 was not reachable for a snapshot.",
            "Reservation state is unknown. No acquire was attempted.",
            ["RA-1 snapshot"],
            "Check the reservation authority on nation. Snapshot only.",
            "Unreachable RA-1 is not a reservation acquire failure and not worker OFFLINE.",
            ["WORKER_OFFLINE", "RA1_FAIL_CLOSED"],
        ))
    elif ra["uncertainty"]:
        findings.append(_finding(
            "RA1_UNCERTAIN", "WARNING", owner,
            f"RA-1 snapshot state={ra['state']}; uncertainty={ra['uncertainty']}",
            "Authenticated snapshot reports uncertainty.",
            [],
            "Await recovery horizon. Do not acquire.",
            "Uncertain reservations fail closed.",
            ["WORKER_OFFLINE"],
        ))

    checks.append({
        "owner": owner,
        "state": "HEALTHY" if healthy else "OBSERVED",
        "detail": (
            f"process={layers['process']} http={layers['http_class']} "
            f"inference={layers['inference_ok']} to={to_status} rpc_sidecar={sidecar} mind={mind}"
        ),
    })
    return projected


def diagnose(snapshot, *, now=None):
    """Pure bounded report. Failed sections stay visibly inconclusive."""
    findings, checks, fleet = [], [], {}
    snapshot = snapshot if isinstance(snapshot, dict) else {}
    observed_at = now or snapshot.get("observed_at")
    if not isinstance(observed_at, str) or not observed_at:
        findings.append(_finding(
            "EVIDENCE_INVALID", "WARNING", "LAB",
            "observed_at missing",
            "Doctor R0 requires an observation timestamp.",
            ["observed_at"],
            "Supply an aware UTC timestamp. Do not infer current health.",
            "A report without a time is not a current diagnosis.",
            [],
        ))
        observed_at = "unknown"

    try:
        nodes = snapshot.get("nodes")
        if not isinstance(nodes, list) or not 1 <= len(nodes) <= 32:
            raise ValueError("inventory")
        ids = [n.get("node_id") for n in nodes]
        if any(not isinstance(i, str) or not i for i in ids) or len(set(ids)) != len(ids):
            raise ValueError("duplicate or missing node_id")
    except (TypeError, ValueError):
        nodes = []
        findings.append(_finding(
            "EVIDENCE_INVALID", "WARNING", "LAB",
            "Node inventory missing, empty, too large, or duplicated.",
            "Fleet assessment cannot proceed from this inventory.",
            ["nodes[1..32] with unique node_id"],
            "Inspect the snapshot source.",
            "No inventory means no node health claim.",
            ["WORKER_OFFLINE"],
        ))

    for node in nodes:
        projected = _diagnose_node(node if isinstance(node, dict) else {}, findings, checks)
        if projected:
            fleet[projected["node_id"]] = projected

    findings.sort(key=lambda f: (SEVERITY_RANK[f["severity"]], f["owner"], f["code"]))
    counts = {s: sum(f["severity"] == s for f in findings) for s in SEVERITY_RANK}
    overall = "CLEAR"
    for key, label in OVERALL_FROM_COUNTS:
        if counts[key]:
            overall = label
            break

    complete = bool(fleet) and all(node.get("evidence_complete") for node in fleet.values())
    incomplete_codes = {
        "WORKER_EVIDENCE_INCOMPLETE", "READY_WITHOUT_PROCESS_IDENTITY",
        "INFERENCE_UNVERIFIED", "PROCESS_WITHOUT_LISTENER", "ENGINE_HTTP_UNAVAILABLE",
        "EVIDENCE_INVALID",
    }
    if overall == "CLEAR" and not complete:
        overall = "UNKNOWN"
    if any(f["code"] in incomplete_codes for f in findings) and overall == "CLEAR":
        overall = "CHECK"

    if not complete:
        confidence = "low" if (not fleet or all(not n.get("evidence_complete") for n in fleet.values())) else "medium"
    elif any(f["missing_unverified"] for f in findings):
        confidence = "medium"
    else:
        confidence = "high"
    if overall in {"UNKNOWN"} or not complete:
        if confidence == "high":
            confidence = "medium" if fleet else "low"

    next_checks = []
    for finding in findings:
        action = finding["suggested_operator_action"]
        if action and action not in next_checks:
            next_checks.append(action)

    return {
        "doctor_contract": DOCTOR_CONTRACT,
        "observed_at": observed_at,
        "read_only": True,
        "mutation_authority": False,
        "fleet": fleet,
        "findings": findings,
        "severity": overall,
        "counts": counts,
        "confidence": confidence,
        "recommended_next_checks": next_checks,
        "checks": checks,
        "distinctions": {
            "superbrain_vs_orchestration": SUPERBRAIN_DISTINCTION,
            "http_health_vs_inference": (
                "HTTP 200 /health is not working inference. Doctor requires an "
                "identity-bound generation proof before calling a worker healthy."
            ),
            "process_vs_listener_vs_http_vs_identity_vs_generation": (
                "process exists, listener, HTTP health, served identity, and actual "
                "generation are five facts. They are never collapsed into OFFLINE."
            ),
        },
        "basis": (
            "Fixture or injected read-only collectors. Doctor R0 does not start/stop "
            "models, change desired state, acquire RA-1, rewrite TO, bind residents, "
            "change firewall/network, engage Superbrain, or mutate Git."
        ),
    }


def finding_codes(report):
    return [f["code"] for f in report.get("findings") or []]
