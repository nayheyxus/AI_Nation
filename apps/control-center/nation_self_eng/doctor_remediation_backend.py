"""Wiring to existing operator controls and probe; no new lifecycle implementation."""
from copy import deepcopy
from datetime import datetime, timezone
import time

from nation_self_eng.doctor_remediation import Refused, fingerprint


# The projector can carry operator prose for MAINTENANCE. Only its closed
# diagnostic codes may cross the Doctor evidence boundary.
_POLICY_REFUSAL_REASONS = frozenset({
    'DESIRED_DOCUMENT_MISSING', 'DESIRED_SOURCE_UNAVAILABLE', 'DESIRED_DOCUMENT_INVALID',
    'DESIRED_GENERATION_INVALID', 'DESIRED_NODE_IDENTITY_INVALID', 'DESIRED_DECLARATION_INVALID',
    'CONTROL_POLICY_MISSING', 'CONTROL_POLICY_INVALID', 'CONTROL_POLICY_UNKNOWN', 'MODE_BLOCKED',
})


def _start_receipt(document, catalog, target, mode):
    """Hash the exact desired contract except the three permitted receipt fields.

    REINS _do_start writes operating.worker_identity, then
    _retain_explicit_worker writes residency.owner.identity and generation +1.
    Any other document change (including residency ownership/state) stays bound.
    No document prose, executable path, or raw response is added to evidence.
    """
    if document.get('schema') != 3:
        return None
    stable = deepcopy(document)
    stable.pop('generation', None)
    operating = stable.get('operating')
    if not isinstance(operating, dict):
        return None
    worker = operating.pop('worker_identity', None)
    profile = operating.get('desired_profile') or {}
    if not isinstance(profile, dict):
        return None
    residency = stable.get('residency')
    owner = residency.get('owner') if isinstance(residency, dict) else None
    resident = owner.pop('identity', None) if isinstance(owner, dict) else None
    rows = [r for r in (catalog or {}).get('models', []) if isinstance(r, dict) and r.get('id') == target]
    context = rows[0].get('context') if len(rows) == 1 else None
    valid = (isinstance(worker, dict) and set(worker) == {'pid', 'birth', 'executable', 'recipe'}
        and type(worker.get('pid')) is int and worker['pid'] > 0
        and type(worker.get('birth')) is int and worker['birth'] > 0
        and isinstance(worker.get('executable'), str) and bool(worker['executable'])
        and worker.get('recipe') == profile.get('profile_revision')
        and profile.get('profile_id') == target and worker == resident
        and isinstance(owner, dict) and owner.get('profile_id') == target
        and owner.get('profile_revision') == profile.get('profile_revision')
        and owner.get('owned_start') is False and owner.get('phase') == 'READY'
        and residency.get('operator_retained') is True and residency.get('state') == 'READY')
    live = (valid and isinstance(mode, dict) and mode.get('node_id') == document.get('node_id')
        and mode.get('generation') == document.get('generation')
        and mode.get('desired_mode') == 'NORMAL' and mode.get('observed_mode') == 'NORMAL'
        and mode.get('selected_profile') == profile and mode.get('worker_running') is True
        and type(context) is int and context > 0 and mode.get('observed_context') == context
        and mode.get('actual_served_model') == [rows[0].get('alias') or target])
    return dict(stable_document=fingerprint(stable), worker=fingerprint(worker),
        worker_pid=worker.get('pid') if isinstance(worker, dict) else None,
        expected_context=context, live_identity_verified=bool(live))


class TrustedBackend:
    def observe(self, node=None):
        import cc_config
        import companion_admission as admission
        import companion_control_policy as policy
        from node_reservation import configured_store
        from adapters import reins_ops, reins
        from adapters.health import _props_url
        from nation_self_eng.live_fleet import FLEET_PROFILES, observe_fleet, configured_identity
        from nation_self_eng.live_http import HttpTransport

        profiles = [deepcopy(p) for p in FLEET_PROFILES if node is None or p["node_id"] == node]
        if not profiles:
            raise Refused("UNKNOWN_NODE")
        definitions = {n["id"]: n for n in cc_config.node_definitions()}
        records = {}
        for p in profiles:
            nid = p["node_id"]
            record = reins_ops.status(nid, force=True)
            engine = record.get("engine", {})
            target = engine.get("configured_default_model")
            _, expected = configured_identity({'configured_default_model': target}, record.get('catalog'))
            accepted = [expected] if expected else []
            auth, evidence_reason = admission.fleet_evidence_result(nid, allow_operating_schema=True)
            document = auth.get("document") if isinstance(auth.get("document"), dict) else {}
            projection = policy.project_desired_document(auth.get("document"), expected_node_id=nid,
                required_service_ids=("rpc", "engine"), load_error=auth.get("load_error"))
            if evidence_reason is None and not policy.admission_allowed(projection):
                reason = projection.get("reason")
                evidence_reason = (reason if reason in _POLICY_REFUSAL_REASONS else
                    'CONTROL_POLICY_MAINTENANCE' if projection.get('effective_policy') == 'MAINTENANCE'
                    else 'UNCLASSIFIED_ERROR')
            try:
                reservation = configured_store().snapshot(nid)
            except Exception:
                reservation = {}
            definition = definitions.get(nid, {})
            binding_valid = (str(definition.get("reins_url", "")).rstrip("/") == p["reins_url"]
                             and str(definition.get("endpoint", "")).rstrip("/") == p["engine_base"])
            authority = (binding_valid and record.get("reins", {}).get("state") == "AUTHENTICATED"
                         and policy.admission_allowed(projection)
                         and bool(reservation.get("authority_id"))
                         and auth.get("reservation_authority_id") == reservation.get("authority_id"))
            recovery_http, recovery_body = reins._call(p["reins_url"] + "/recovery")
            recovery_body = recovery_body if recovery_http == 200 and isinstance(recovery_body, dict) else {}
            recovery_services = recovery_body.get("services") or {}
            recovery = {"node_state": recovery_body.get("node_state"), "services": recovery_services}
            recovery_clear = (isinstance(recovery_services, dict)
                              and isinstance(recovery_services.get("engine"), dict)
                              and recovery_services["engine"].get("failed") is False
                              and recovery_body.get("node_state") not in {"RECOVERY_FAILED", "RECOVERY FAILED"}
                              and not any(isinstance(v, dict) and v.get("failed") is True for v in recovery_services.values()))
            records[nid] = (record, document, dict(
                desired=(document.get("services", {}).get("engine", {}) or {}).get("intent"),
                desired_model=target if expected else None, accepted_models=accepted,
                configured_default_model=target, desired_generation=document.get("generation"),
                self_healing="OFF" if document.get("self_healing") is False else "ON" if document.get("self_healing") is True else "UNKNOWN",
                control_policy=projection.get("effective_policy"), policy_evidence_reason=evidence_reason,
                recovery=recovery, recovery_clear=recovery_clear,
                backend_control=engine.get("backend_control"),
                reins_authenticated=record.get("reins", {}).get("state") == "AUTHENTICATED",
                authority_valid=bool(authority), authority_binding=dict(node=nid,
                    reins_url=p["reins_url"], endpoint=p["engine_base"],
                    reservation_authority=reservation.get("authority_id"), policy=fingerprint(document)),
                reservation_clear=bool(reservation) and reservation.get("reservation") is None,
                busy=engine.get("busy"), start_allowed=record.get("controls", {}).get("start", {}).get("allowed") is True,
                unmanaged_pids=engine.get("unmanaged_pids"), ownership=record.get("ownership", {}).get("ownership"),
                loaded_model=engine.get("loaded_model")))
        snapshot = observe_fleet(profiles=profiles, allow_inference=False)
        evidence = {}
        for n in snapshot["nodes"]:
            record, document, e = records[n["node_id"]]
            re = record.get("engine", {})
            engine = n["engine"]
            # Two fresh observations must agree; contradictory reads never authorize.
            if re.get("state") != engine.get("state") or n["reins"].get("desired_intent") != e["desired"]:
                e["authority_valid"] = False
            if n["reins"].get("self_healing") != e["self_healing"]:
                e["authority_valid"] = False
            if any(re.get(k) != engine.get(ek) for k, ek in
                   (("pid", "reported_pid"), ("pid_alive", "pid_alive"),
                    ("loaded_model", "loaded_model"), ("backend_control", "backend_control"),
                    ("busy", "busy"), ("unmanaged_pids", "unmanaged_pids"))):
                e["authority_valid"] = False
            ra = n.get("reservation")
            ra = ra if isinstance(ra, dict) else {}
            # A legitimate RA-1 fail-closed projection carries snapshot_at=None.
            # Only a string can be a timestamp; anything else is simply not fresh.
            snapshot_at = ra.get("snapshot_at")
            if not isinstance(snapshot_at, str):
                ra_fresh = False
            else:
                try:
                    age = (datetime.now(timezone.utc) - datetime.fromisoformat(snapshot_at.replace("Z", "+00:00"))).total_seconds()
                    ra_fresh = 0 <= age <= 60
                except (ValueError, TypeError):
                    ra_fresh = False
            e["ra1"] = {k: ra.get(k) for k in ("ra1_reachable", "authenticated_snapshot", "authority_id", "state", "reservation", "fail_closed", "uncertainty")}
            e["ra_fresh"] = ra_fresh
            e["reservation_clear"] = (e["reservation_clear"] and ra_fresh
                and ra.get("authenticated_snapshot") is True and ra.get("ra1_reachable") is True
                and ra.get("fail_closed") is False and not ra.get("uncertainty")
                and ra.get("reservation") is None and ra.get("state") in (None, "FREE")
                and ra.get("authority_id") == e["authority_binding"]["reservation_authority"])
            props = {}
            mode = None
            if engine.get("state") == "READY":
                response = HttpTransport().get(_props_url(e["authority_binding"]["endpoint"]), timeout=5)
                if response.get("status") == 200 and isinstance(response.get("body"), dict):
                    props = response["body"]
                if document.get('schema') == 3:
                    mode_status, mode_body = reins._call(e['authority_binding']['reins_url'] + '/operating-state')
                    mode = mode_body if mode_status == 200 else None
            e['start_receipt'] = _start_receipt(document, record.get('catalog'), e['desired_model'], mode)
            e['workload_clear'] = (engine.get('busy') is False and engine.get('reserved') is not True
                                   and not engine.get('workload_owner') and engine.get('unmanaged_pids') == [])
            e.update(state=engine.get("state"), process_present=engine.get("process_present"),
                     pid_alive=engine.get("pid_alive"), ownership=engine.get("ownership"),
                     engine_healthy=engine.get("engine_healthy"), loaded_model=engine.get("loaded_model"),
                     host_reachable=n.get("host", {}).get("reachable"),
                     protected_workload_clear=(e["reservation_clear"] and engine.get("busy") is False
                                               and engine.get("reserved") is not True and not engine.get("workload_owner")),
                     pid=engine.get("pid"), listener=engine.get("listener", {}).get("present"),
                     health=engine.get("http_health", {}).get("class"), identity=engine.get("identity"),
                     served_model=engine.get("served_model"),
                     context=(props.get("default_generation_settings") or {}).get("n_ctx"),
                     context_model=props.get("model_alias"))
            evidence[n["node_id"]] = e
        return snapshot, evidence

    def start(self, node, model, preflight):
        from adapters import reins_ops
        accepted, result = reins_ops.request_action(node, "start", expected_start_model=model,
                                                     preflight=preflight)
        if not accepted:
            return {"state": "REFUSED", "detail": result.get("detail")}
        deadline = time.monotonic() + 300
        while time.monotonic() < deadline:
            operation = reins_ops.get_operation(result["operation_id"])
            if operation and operation["state"] in {"COMPLETE", "FAILED", "REFUSED"}:
                return deepcopy(operation)
            time.sleep(0.25)  # observe the single operation; never redispatch
        return {"state": "UNKNOWN", "operation_id": result["operation_id"], "detail": "operation observation timed out; no retry"}

    def verify_inference(self, node, before):
        from nation_self_eng.live_fleet import FLEET_PROFILES, FleetEngineProbe
        profile = deepcopy(next(p for p in FLEET_PROFILES if p["node_id"] == node))
        proof = FleetEngineProbe(profile)._tiny_proof(before["served_model"],
            expected_policy=before['authority_binding']['policy'])
        return {"state": "COMPLETE", "proof": proof}
