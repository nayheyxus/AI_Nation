"""Two enumerated operator actions. Diagnosis and preview never dispatch work."""
from __future__ import annotations

from copy import deepcopy
import hashlib
import json
import secrets
import threading
import time

from nation_self_eng.doctor import diagnose

REPAIR = "REPAIR_ENGINE"
VERIFY = "VERIFY_INFERENCE"
REPAIR_CODES = {"DESIRED_RUNNING_RUNTIME_STOPPED", "ENGINE_MISSING", "WORKER_OFFLINE"}
CLASSES = {"REPAIR_AVAILABLE", "VERIFY_AVAILABLE", "MANUAL_ACTION_REQUIRED",
           "READ_ONLY_RECHECK", "NO_SAFE_REMEDIATION"}


class Refused(ValueError):
    pass


def fingerprint(evidence):
    return hashlib.sha256(json.dumps(evidence, sort_keys=True, separators=(",", ":"),
                                    allow_nan=False).encode()).hexdigest()


def repair_checks(e):
    return {
        "Fresh authenticated control authority": e.get("authority_valid") is True and e.get("reins_authenticated") is True,
        "Fresh authenticated RA-1, no reservation or uncertainty": e.get("reservation_clear") is True and e.get("ra_fresh") is True,
        "Host reachable": e.get("host_reachable") is True,
        "Desired RUNNING with known generation": e.get("desired") == "RUNNING" and type(e.get("desired_generation")) is int and e["desired_generation"] >= 0,
        "Desired model matches configured default": bool(e.get("desired_model")) and e.get("desired_model") == e.get("configured_default_model"),
        "Self-healing OFF": e.get("self_healing") == "OFF",
        "Control policy ACTIVE": e.get("control_policy") == "ACTIVE",
        "Recovery has not failed": e.get("recovery_clear") is True,
        "Backend control and trusted start allowed": e.get("backend_control") is True and e.get("start_allowed") is True,
        "No busy or protected workload": e.get("busy") is False and e.get("protected_workload_clear") is True,
        "Exactly STOPPED with no process or listener": e.get("state") == "STOPPED" and e.get("process_present") is False and e.get("listener") is False,
        "No foreign or unmanaged provider": e.get("ownership") == "NOTHING_RUNNING" and e.get("unmanaged_pids") == [],
    }


def allowed(e, action):
    if e.get("authority_valid") is not True or e.get("reservation_clear") is not True:
        return False
    if not e.get("desired_model") or e.get("busy") is not False:
        return False
    if action == REPAIR:
        return all(repair_checks(e).values())
    if action == VERIFY:
        return (e.get("state") == "READY" and e.get("process_present") is True
                and type(e.get("pid")) is int and e["pid"] > 0
                and e.get("pid_alive") is True and e.get("ownership") == "CONFIRMED"
                and e.get("loaded_model") == e.get("desired_model")
                and e.get("listener") is True and e.get("health") == "ONLINE"
                and e.get("identity") == "VERIFIED")
    return False


def classify(report, evidence=None):
    """Attach conservative actionability without changing diagnoses or severity."""
    out = deepcopy(report)
    for f in out.get("findings", []):
        e = (evidence or {}).get(f.get("owner"), {})
        code = f.get("code")
        category, action = "MANUAL_ACTION_REQUIRED", None
        if code == "DESIRED_RUNNING_RUNTIME_STOPPED" and allowed(e, REPAIR):
            category, action = "REPAIR_AVAILABLE", REPAIR
        elif code == "INFERENCE_UNVERIFIED" and allowed(e, VERIFY):
            category, action = "VERIFY_AVAILABLE", VERIFY
        elif code in {"EVIDENCE_STALE", "MEMORY_STALE", "STALE_PLANNED_IDENTITY",
                      "RA1_UNCERTAIN", "RA1_FAIL_CLOSED", "RA1_UNREACHABLE"}:
            category = "READ_ONLY_RECHECK"
        elif f.get("severity") == "INFO":
            category = "NO_SAFE_REMEDIATION"
        f["remediation"] = {"classification": category}
        if code == "DESIRED_RUNNING_RUNTIME_STOPPED" and not action:
            f["remediation"]["blocked_checks"] = [name for name, ok in repair_checks(e).items() if not ok]
            if isinstance(e.get("policy_evidence_reason"), str):
                f["remediation"]["policy_evidence_reason"] = e["policy_evidence_reason"]
        if action:
            f["remediation"].update(id=action, node=f["owner"], fingerprint=fingerprint(e))
        if code in {"INFERENCE_UNVERIFIED", "ENGINE_INFERENCE_UNPROVEN"}:
            proof = out.get("fleet", {}).get(f.get("owner"), {}).get("engine", {}).get("inference_proof", {})
            f["inference_status"] = ("UNKNOWN" if proof.get("status") == "UNKNOWN" else
                                     "NOT_TESTED" if code == "INFERENCE_UNVERIFIED" else "FAIL")
    return out


def _generation_matches_start(before, after, outcome):
    if after.get('desired_generation') == before.get('desired_generation'):
        return after.get('authority_binding') == before.get('authority_binding')
    old, new = before.get('start_receipt'), after.get('start_receipt')
    operation = outcome or {}
    old_binding, new_binding = deepcopy(before.get('authority_binding') or {}), deepcopy(after.get('authority_binding') or {})
    old_binding.pop('policy', None)
    new_binding.pop('policy', None)
    return (type(before.get('desired_generation')) is int
        and type(after.get('desired_generation')) is int
        and after['desired_generation'] == before['desired_generation'] + 1
        and isinstance(old, dict) and isinstance(new, dict)
        and old['stable_document'] == new['stable_document'] and old['worker'] != new['worker']
        and new['live_identity_verified'] is True and new['worker_pid'] == after.get('pid')
        and old_binding == new_binding
        and operation.get('state') == 'COMPLETE' and operation.get('verified') is True
        and operation.get('node') == new_binding.get('node') and operation.get('action') == 'start'
        and isinstance(operation.get('id'), str) and len(operation['id']) == 12
        and operation.get('previous_state') == 'STOPPED' and operation.get('resulting_state') == 'READY'
        and type(operation.get('http_status')) is int and 200 <= operation['http_status'] < 300
        and all(isinstance(c, dict) and c.get('ok') is True for c in operation.get('checks', []))
        and any(c.get('name') == 'pinned start process identity' and c.get('ok') is True
                for c in operation.get('checks', [])))


def verify_repair(before, after, outcome=None):
    """No inferred success, including when the trusted operation returned 200."""
    receipt = after.get('start_receipt')
    original_receipt = before.get('start_receipt')
    receipt_required = isinstance(original_receipt, dict)
    return {
        "engine_ready": after.get("state") == "READY",
        "authoritative_process": (after.get("process_present") is True
                                  and type(after.get("pid")) is int and after["pid"] > 0
                                  and after.get("pid_alive") is True
                                  and after.get("ownership") == "CONFIRMED"),
        "served_identity": (after.get("identity") == "VERIFIED"
                            and after.get("loaded_model") == before.get("desired_model")
                            and after.get("served_model") in before.get("accepted_models", [])),
        "provider_health": (after.get("health") == "ONLINE" and after.get("listener") is True
                            and after.get("engine_healthy") is True),
        "context_identity": (type(after.get("context")) is int and after["context"] > 0
                             and after.get("context_model") == after.get("served_model")
                             and (not receipt_required or (isinstance(receipt, dict)
                                  and after['context'] == original_receipt.get('expected_context')
                                  and receipt.get('expected_context') == original_receipt.get('expected_context')))),
        "desired_identity_unchanged": (after.get("desired") == "RUNNING"
                                       and after.get("desired_model") == before.get("desired_model")),
        "authority_valid": after.get("authority_valid") is True,
        "generation_matches_start": _generation_matches_start(before, after, outcome),
        "worker_receipt_verified": (not receipt_required or (isinstance(receipt, dict)
            and receipt.get('live_identity_verified') is True and receipt.get('worker_pid') == after.get('pid'))),
        "control_policy_active": after.get('control_policy') == 'ACTIVE',
        "workload_clear": (after.get('busy') is False and after.get('unmanaged_pids') == []
            and after.get('workload_clear', after.get('protected_workload_clear')) is True),
        "self_healing_off": after.get("self_healing") == "OFF",
        "reservation_clear": after.get("reservation_clear") is True and after.get("ra_fresh") is True,
    }


class RemediationService:
    def __init__(self, backend, clock=time.monotonic):
        self.backend, self.clock = backend, clock
        self._lock = threading.Lock()
        self._previews = {}
        self._report = None

    def checkup(self):
        if not self._lock.acquire(blocking=False):
            raise Refused("REMEDIATION_BUSY")
        try:
            snapshot, evidence = self.backend.observe()
            return self._publish(snapshot, evidence)
        finally:
            self._lock.release()

    def _publish(self, snapshot, evidence):
        report = classify(diagnose(snapshot), evidence)
        report["remediation_run_id"] = "docrem-" + secrets.token_hex(8)
        self._report = deepcopy(report)
        return report

    def latest_report(self):
        return deepcopy(self._report)

    def _fresh(self, node, action, expected):
        snapshot, evidence = self.backend.observe(node)
        e = evidence.get(node, {})
        report = diagnose(snapshot)
        required = "DESIRED_RUNNING_RUNTIME_STOPPED" if action == REPAIR else "INFERENCE_UNVERIFIED"
        if (not allowed(e, action) or fingerprint(e) != expected
                or not any(f["owner"] == node and f["code"] == required for f in report["findings"])):
            raise Refused("EVIDENCE_CHANGED_OR_ACTION_UNAVAILABLE: run a new Doctor checkup")
        return e

    def preview(self, node, action, expected):
        if action not in {REPAIR, VERIFY}:
            raise Refused("UNKNOWN_REMEDIATION")
        if not self._lock.acquire(blocking=False):
            raise Refused("REMEDIATION_BUSY")
        try:
            required = "DESIRED_RUNNING_RUNTIME_STOPPED" if action == REPAIR else "INFERENCE_UNVERIFIED"
            if not self._report or not any(f["owner"] == node and f["code"] == required
                    and f.get("remediation", {}).get("fingerprint") == expected for f in self._report["findings"]):
                raise Refused("FINDING_CHANGED: run a new Doctor checkup")
            before = self._fresh(node, action, expected)
            token = secrets.token_urlsafe(24)
            self._previews = {k: v for k, v in self._previews.items() if v["expires"] > self.clock()}
            if len(self._previews) >= 64:
                raise Refused("PREVIEW_LIMIT: run a new checkup later")
            result = dict(node=node, remediation_id=action, fingerprint=expected,
                          doctor_run_id=self._report["remediation_run_id"], finding_code=required,
                          authorization_evidence=deepcopy(before),
                          observed_state=before["state"], desired_state=before.get("desired"),
                          desired_model=before["desired_model"],
                          operation="REINS start configured production model" if action == REPAIR else "Existing identity-bound inference probe",
                          allowed_because="Authenticated control policy ACTIVE; reservation clear; current evidence matches the finding.",
                          expected_change="Stopped engine becomes READY serving the desired model" if action == REPAIR else "One generation proof becomes PASS, FAIL, or UNKNOWN",
                          verification="One start; fresh READY, confirmed live PID, served model, health and context; fresh Doctor checkup; one existing inference probe; final generation, self-healing OFF and clear RA-1 checks" if action == REPAIR else "One existing inference probe; response identity and fresh process identity must match the requested model",
                          confirmation_token=token, expires_in_seconds=120)
            self._previews[token] = dict(expires=self.clock()+120, before=before, preview=result,
                original_codes={f["code"] for f in self._report["findings"] if f["owner"] == node})
            return deepcopy(result)
        finally:
            self._lock.release()

    def confirm(self, node, action, expected, token, confirmed):
        if confirmed is not True:
            raise Refused("EXPLICIT_CONFIRMATION_REQUIRED")
        if not self._lock.acquire(blocking=False):
            raise Refused("REMEDIATION_BUSY")
        try:
            item = self._previews.pop(token, None)
            if not item or item["expires"] <= self.clock():
                raise Refused("PREVIEW_EXPIRED_OR_USED")
            p = item["preview"]
            if (node, action, expected) != (p["node"], p["remediation_id"], p["fingerprint"]):
                raise Refused("PREVIEW_MISMATCH")
            if not self._report or self._report.get("remediation_run_id") != p["doctor_run_id"]:
                raise Refused("FINDING_CHANGED: run a new Doctor checkup")
            before = self._fresh(node, action, expected)
            outcome = {"state": "FAILED"}
            try:
                if action == REPAIR:
                    outcome = self.backend.start(node, before["desired_model"],
                                                 lambda: self._fresh(node, action, expected))
                else:
                    outcome = self.backend.verify_inference(node, before)
            except Exception as exc:
                outcome = {"state": "FAILED", "error_type": type(exc).__name__}
            # Always re-observe, even when control fails. Never retry the action.
            probe_status = "NOT_TESTED" if action == REPAIR else "UNKNOWN"
            try:
                snapshot, evidence = self.backend.observe()
                after = evidence.get(node, {})
                checks = verify_repair(before, after, outcome) if action == REPAIR else {}
                status = "REPAIR DID NOT VERIFY" if action == REPAIR else "UNKNOWN"
                resolved = []
                proof_before = before
                if action == REPAIR and outcome.get('state') == 'COMPLETE' and outcome.get('verified') is True:
                    # At most two further observations, never another start or an
                    # ownership guess. Each observation repeats authenticated RA-1.
                    deadline = self.clock() + 5
                    for _ in range(2):
                        if checks['reservation_clear'] or not all(v for k, v in checks.items() if k != 'reservation_clear'):
                            break
                        if self.clock() >= deadline:
                            break
                        time.sleep(0.25)
                        snapshot, evidence = self.backend.observe()
                        after = evidence.get(node, {})
                        checks = verify_repair(before, after, outcome)
                    if not checks['reservation_clear'] and all(v for k, v in checks.items() if k != 'reservation_clear'):
                        status = 'REPAIR APPLIED / VERIFY PENDING'
                if action == REPAIR and outcome.get("state") == "COMPLETE" and outcome.get("verified") is True and all(checks.values()):
                    # Explicit repair confirmation includes this one bounded probe.
                    # The fresh Doctor pass precedes it; no generation on failed starts.
                    intermediate = diagnose(snapshot)
                    remaining = {f["code"] for f in intermediate["findings"] if f["owner"] == node}
                    checks["stopped_findings_cleared"] = not (REPAIR_CODES & remaining)
                    if checks["stopped_findings_cleared"] and allowed(after, VERIFY):
                        proof_before = deepcopy(after)
                        try:
                            outcome["inference"] = self.backend.verify_inference(node, proof_before)
                        except Exception as exc:
                            outcome["inference"] = {"state": "FAILED", "error_type": type(exc).__name__}
                        snapshot, evidence = self.backend.observe()
                        after = evidence.get(node, {})
                        checks.update(verify_repair(before, after, outcome))
                probe = outcome if action == VERIFY else outcome.get("inference", {})
                proof = probe.get("proof", {})
                same = all(proof_before.get(k) == after.get(k) for k in
                           ("pid", "desired_model", "served_model", "authority_binding",
                            "start_receipt", "context", "context_model"))
                identity_ok = proof.get("served_model") in before.get("accepted_models", [])
                # A result for process A cannot label its replacement process B.
                probe_status = ("UNKNOWN" if not same or not allowed(after, VERIFY) else
                                "PASS" if proof.get("ok") is True and identity_ok else
                                "FAIL" if proof.get("ok") is False or proof.get("ok") is True else "UNKNOWN")
                if action == REPAIR and "inference" not in outcome:
                    probe_status = "NOT_TESTED"
                if action == VERIFY or "inference" in outcome:
                    for n in snapshot["nodes"]:
                        if n["node_id"] == node:
                            bound_proof = proof if same else {"warning": "PROCESS_IDENTITY_CHANGED"}
                            n["engine"]["inference_proof"] = {**bound_proof,
                                "ok": True if probe_status == "PASS" else False if probe_status == "FAIL" else None,
                                "status": probe_status}
                if action == VERIFY:
                    status = probe_status
                else:
                    checks["inference_identity_verified"] = probe_status == "PASS" and after.get("identity") == "VERIFIED"
                    if outcome.get("state") == "COMPLETE" and outcome.get("verified") is True and all(checks.values()):
                        status = "RESOLVED"
                report = self._publish(snapshot, evidence)
                from nation_self_eng.doctor_run import get_controller
                get_controller().record_remediation_checkup(report)
                if status == "RESOLVED":
                    remaining = {f["code"] for f in report["findings"] if f["owner"] == node}
                    resolved = sorted((REPAIR_CODES & item["original_codes"]) - remaining)
            except Exception as exc:
                after, checks, report, resolved = {"error_type": type(exc).__name__}, {}, None, []
                status = "REPAIR DID NOT VERIFY" if action == REPAIR else "UNKNOWN"
            return dict(node=node, remediation_id=action, status=status, before=before,
                        inference_status=probe_status,
                        action=outcome, after=after, checks=checks, resolved_findings=resolved,
                        report=report)
        finally:
            self._lock.release()


_service = None
_service_lock = threading.Lock()


def get_service():
    global _service
    with _service_lock:
        if _service is None:
            from nation_self_eng.doctor_remediation_backend import TrustedBackend
            _service = RemediationService(TrustedBackend())
        return _service
