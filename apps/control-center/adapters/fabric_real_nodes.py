"""Default-off resident-node binding for the accepted durable Fabric adapter.

No endpoint, scope, declaration or transport can be supplied by a task request.
Observation -> canonical scope -> curated roles -> exact budget -> INFERENCE
reservation -> guarded transport are the existing authorities. No lifecycle.
The private dependency seams are for dedicated offline test processes only.
"""
from __future__ import annotations

import copy
import hashlib
import os
import re
import threading
import time

import cc_config
import coordinator
from adapters import fabric_bridge as bridge
from adapters.fabric_task import TaskStore, canonical, run_task, utc_now

ENABLE_ENV = "CC_FABRIC_REAL_NODE_TASKS"
DB_ENV = "CC_FABRIC_TASK_DB"
DECLARATIONS_ENV = "CC_FABRIC_TASK_DECLARATIONS"
DIRECT_DECLARATIONS = (cc_config.CONTROL_CENTER_DIR / "tests" / "fixtures" /
                       "fabric" / "declarations" / "x1-budget-declarations.approved.json")
LABEL = "TRUSTED_RESIDENT_BINDING_R1"


def resident_snapshot(*, force, node_ids):
    """Retain model-observation provenance from the existing health producer."""
    from adapters import auto_route, health
    # This binding permits read-only health discovery only. Never allow a
    # future configuration change to introduce an uncounted chat probe.
    definitions = {n["id"]: n for n in cc_config.node_definitions()}
    readable = []
    for nid in node_ids:
        node = definitions.get(nid) or {}
        worker = coordinator.trusted_endpoint_seam(nid)["worker"]
        if (node.get("enabled") is True and not node.get("health_chat_probe")
                and node.get("models_endpoint_semantics") == "loaded"
                and node.get("endpoint") == worker["base"]
                and node.get("configured_model") == worker["model"]
                and node.get("external_admission") in (None, "DISABLED")):
            readable.append(nid)
    if not readable:
        return []
    health_rows = health.probe_all(force=force, node_ids=readable)["nodes"]
    rows = auto_route.availability_snapshot(nodes=health_rows)
    by_id = {r["id"]: r for r in health_rows}
    for row in rows:
        observed = by_id[row["node"]]
        row["identity_evidence"] = ("loaded_endpoint" if
            observed.get("models_kind") == "loaded" and
            observed.get("models_endpoint_semantics") == "loaded" else "unverified")
        row["model_observed_at"] = observed.get("last_checked")
    return rows


def validate_request(request):
    if os.environ.get(ENABLE_ENV) != "1":
        raise ValueError("FABRIC_REAL_NODE_DISABLED")
    task_id = request.get("fabric_task_id")
    if not isinstance(task_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,96}", task_id):
        raise ValueError("FABRIC_TASK_ID_REQUIRED")
    strategy = request.get("strategy")
    if strategy not in ("DIRECT", "CANDIDATE_AND_REVIEW"):
        raise ValueError("FABRIC_STRATEGY_UNSUPPORTED")
    if strategy == "DIRECT" and request.get("node") not in bridge._CANDIDATE_NODES:
        raise ValueError("FABRIC_TRUSTED_NODE_REQUIRED")
    if strategy != "DIRECT" and request.get("node"):
        raise ValueError("FABRIC_REFINE_NODE_OVERRIDE_UNSUPPORTED")
    if request.get("capability") not in (None, "GENERAL"):
        raise ValueError("FABRIC_CAPABILITY_OVERRIDE_UNSUPPORTED")
    if any(request.get(k) for k in ("conversation_id", "requirements", "criteria", "subtasks")):
        raise ValueError("FABRIC_CONTEXT_METADATA_UNSUPPORTED")
    if request.get("output_reserve", 512) != 512:
        raise ValueError("FABRIC_OUTPUT_OVERRIDE_UNSUPPORTED")
    if set(request.get("exclusions") or []) - set(bridge._CANDIDATE_NODES):
        raise ValueError("FABRIC_EXCLUSION_UNSUPPORTED")
    if request.get("node") in (request.get("exclusions") or []):
        raise ValueError("FABRIC_SELECTED_NODE_EXCLUDED")
    context = request.get("required_context")
    if context is not None and (type(context) is not int or not 1 <= context <= 1000000):
        raise ValueError("FABRIC_CONTEXT_INVALID")
    prompt = request.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 20000:
        raise ValueError("FABRIC_PROMPT_INVALID")
    # Deliberately do not silently accept URL/scope/provider overrides.
    allowed = {"fabric_task_id", "strategy", "node", "prompt", "capability", "exclusions",
               "required_context", "deadline_s", "conversation_id", "output_reserve",
               "requirements", "subtasks", "criteria"}
    if set(request) - allowed:
        raise ValueError("FABRIC_REQUEST_FIELD_UNSUPPORTED")
    return "DIRECT" if strategy == "DIRECT" else "REFINE"


def run_bound_task(*, request, store, cancelled=None, _transport=None,
                   _availability=None, _occupancy=None, _refusal_exceptions=(),
                   _execution_label=LABEL):
    """Run/replay a single retained task. Never probe before ledger admission.

    Caller deadline bounds transport and cancels the graph between stages.
    DEADLINE_EXPIRED is retained in the audit when it causes cancellation.
    An unreadable approval fails before any observation or inference.
    """
    from fabric import occupancy as OCC, offers as OFF
    from fabric_transport.reservation_adapter import guarded_reservation_attempt
    import node_reservation as nr

    request = copy.deepcopy(request)
    template = validate_request(request)
    nodes = [request["node"]] if template == "DIRECT" else list(bridge._CANDIDATE_NODES)
    nodes = [n for n in nodes if n not in (request.get("exclusions") or [])]
    deadline_s = request.get("deadline_s", 180)
    env = {"envelope_ref": "env_real_node_r1", "text": request["prompt"].strip(),
           "system_text": "", "requirements": []}
    graph = bridge.build_graph(template, envelope=env, deadline_s=deadline_s,
                               capacity_tokens=8192 if template == "REFINE" else 4096,
                               graph_id="g_real_node_r1")
    # The existing task interface returns one completed artifact, not a stream.
    for node in graph["nodes"]:
        node["stream"] = False
        if template == "DIRECT":
            node["fallback"] = []  # one explicit node, one attempt in this opt-in path
    if template == "DIRECT":
        graph = bridge._rederive_deadline(graph)
    path = os.environ.get(DECLARATIONS_ENV) or (
        str(DIRECT_DECLARATIONS) if template == "DIRECT" else bridge.DEFAULT_DECLARATIONS_PATH)
    evidence = bridge.approval_for_nodes(nodes, path)
    roles = bridge.roles_doc()
    config = {"version": LABEL, "nodes": nodes, "request": request,
              "trusted": {n: coordinator.trusted_endpoint_seam(n) for n in nodes}}
    binding_id = LABEL + "/" + hashlib.sha256(canonical(config).encode()).hexdigest()
    started = time.monotonic()
    stop_at = started + deadline_s
    deadline_recorded = False

    def is_cancelled():
        nonlocal deadline_recorded
        expired = time.monotonic() >= stop_at
        if expired and not deadline_recorded:
            store.append(request["fabric_task_id"], {"kind": "DEADLINE_EXPIRED", "at": utc_now()})
            deadline_recorded = True
        return expired or bool(cancelled and cancelled())

    def observe(_now):
        raw = (_availability or resident_snapshot)(force=True, node_ids=nodes)
        at = utc_now()
        rows, rejected = [], []
        for row in raw:
            nid, admission = row.get("node"), row.get("admission") or {}
            code = None
            if nid not in nodes:
                continue
            expected = coordinator.trusted_endpoint_seam(nid)["worker"]["model"]
            if not row.get("observed_model"):
                code = "MODEL_IDENTITY_MISSING"
            elif row.get("identity_evidence") != "loaded_endpoint":
                code = "LOADED_IDENTITY_UNPROVEN"
            elif (OFF._age(row.get("model_observed_at"), at) is None or
                  not 0 <= OFF._age(row.get("model_observed_at"), at) <= OFF.DISPATCH_FRESHNESS_S):
                code = "MODEL_OBSERVATION_STALE"
            elif str(row["observed_model"]).casefold() != expected.casefold():
                code = "MODEL_SCOPE_NOT_APPROVED"
            elif row.get("resident") is not True or row.get("process_healthy") is not True:
                code = "MODEL_NOT_RESIDENT"
            elif admission.get("busy") is not False or admission.get("reserved") is not False:
                code = "BUSY_RESERVED_OR_UNKNOWN"
            elif (admission.get("fresh") is not True or not admission.get("observed_at")
                  or admission.get("operator_stop") is True):
                code = "ADMISSION_EVIDENCE_MISSING"
            elif (OFF._age(admission["observed_at"], at) is None or
                  not 0 <= OFF._age(admission["observed_at"], at) <= OFF.DISPATCH_FRESHNESS_S):
                code = "ADMISSION_OBSERVATION_STALE"
            elif (admission.get("owner") != "REINS" or admission.get("pid_alive") is not True
                  or type(admission.get("managed_pid")) is not int or admission["managed_pid"] <= 0
                  or admission.get("backend_control") is not True or admission.get("unmanaged_pids")):
                code = "RESIDENT_OWNERSHIP_UNPROVEN"
            if code:
                rejected.append({"node": nid, "code": code})
            else:
                rows.append(row)
        at = utc_now()  # after collection; producer timestamps are never replaced
        projected = bridge.offer_rows(at, node_ids=nodes, snapshot_rows=rows)
        context = request.get("required_context") or 0
        by_node = {r["node"]: r for r in rows}
        retained = []
        for row in projected:
            source = by_node[row["node"]]
            # The literal-send gate must protect BOTH observations. Anchor to
            # their older real producer timestamp, never a new wall-clock stamp.
            stamps = [source["model_observed_at"], source["admission"]["observed_at"]]
            row["observed_at"] = max(stamps, key=lambda stamp: OFF._age(stamp, at))
            if (row.get("context", {}).get("n_ctx") or 0) >= context:
                retained.append(row)
            else:
                rejected.append({"node": row["node"], "code": "REQUIRED_CONTEXT_UNAVAILABLE"})
        sb, switch = (_occupancy or bridge._occupancy_inputs)(at)
        holds = bridge.rpc_holds_snapshot(at)
        occupancy = OCC.project(fleet_nodes=nodes, catalog=[], planned_profiles=None,
                                sb=sb, switch=switch, rpc_holds=holds, now=at)
        offers = OFF.project_offers(retained, roles_doc=roles, accepted_records=None,
                                    occupancy=occupancy, now=at)
        store.append(request["fabric_task_id"], {"kind": "TRUSTED_OBSERVATION", "at": at,
                     "rows": raw, "rejections": rejected, "rpc_holds": holds, "occupancy": occupancy})
        return offers

    def resolve(offer):
        nid = offer.get("node")
        if nid not in nodes:
            return None
        endpoint = coordinator.trusted_endpoint_seam(nid)
        if str((offer.get("realization") or {}).get("observed_model", "")).casefold() != endpoint["worker"]["model"].casefold():
            return None
        return endpoint

    def transport(worker, text, **kw):
        kw["deadline_ts"] = min(kw["deadline_ts"], stop_at)
        # Retain the accepted literal-send freshness callback through the guard.
        record = (_transport(worker, text, **kw) if _transport else
                  guarded_reservation_attempt(worker, text, ttl_s=300, **kw))
        if record.get("outcome") == "COMPLETED" and not record.get("returned_model"):
            record = {**record, "outcome": "BAD_RESPONSE", "completion": "NONE",
                      "code": "RETURNED_MODEL_MISSING", "content_text": None}
        return record

    # Only known reservation refusal is classified as definitely undispatched.
    # Unknown policy/transport errors remain GUARD_UNCERTAIN; no broad catch.
    return run_task(store=store, task_id=request["fabric_task_id"], graph=graph, envelope=env,
                    offer_source=observe, resolve_endpoint=resolve, budget_evidence=evidence,
                    guarded_transport=transport, roles_doc=roles, binding_id=binding_id,
                    execution_label=_execution_label, cancelled=is_cancelled,
                    refusal_exceptions=(nr.ReservationBlocked,) + _refusal_exceptions)


def submit(request):
    """Opt-in branch of ask.submit_task; ordinary strategies never enter here."""
    from adapters import ask
    try:
        template = validate_request(request)
        store = TaskStore(os.environ.get(DB_ENV) or
                          cc_config.CONTROL_CENTER_DIR / "data" / "fabric-tasks.sqlite3")
    except (ValueError, OSError) as exc:
        return None, str(exc)
    job = ask._new_job("SUPERBRAIN", request["prompt"])
    job.update(selected_strategy=template, fabric_task_id=request["fabric_task_id"],
               routing_source=LABEL)

    def run():
        job["state"] = "ROUTING"
        try:
            response = run_bound_task(request=request, store=store,
                                      cancelled=lambda: bool(job.get("cancel_requested")))
            job["fabric_task_response"] = response
            artifact = response.get("artifact")
            if artifact:
                # Preserve the exact durable task-result contract on job reads.
                job["fabric_task_result"] = artifact["task_result"]
                job["state"] = ("COMPLETE" if artifact["runtime"].get("answer") else
                                "INTERRUPTED" if artifact["state"] == "CANCELLED" else "FAILED")
                job["error"] = artifact["task_result"].get("failure")
            else:
                job.update(state="FAILED", error=response["code"])
        except Exception as exc:
            # Keep unfinished claims for inspection, never retry an uncertain job.
            job.update(state="FAILED", error=f"{type(exc).__name__}: {exc}")
    threading.Thread(target=run, daemon=True, name=f"fabric-task-{job['id']}").start()
    return job, None
