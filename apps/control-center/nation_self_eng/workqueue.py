"""Deterministic Doctor→Engineer work queue. LLM does not assign authority."""
from __future__ import annotations

import json
from nation_self_eng.isolate import allocate

QUEUE_CONTRACT = "AI_NATION_ENGINEER_WORKQUEUE_R0"

OBSERVE = "OBSERVE"
BACKLOG = "BACKLOG"
CANDIDATE_ALLOWED = "CANDIDATE_ALLOWED"
OPERATOR_DECISION_REQUIRED = "OPERATOR_DECISION_REQUIRED"

# Findings that are Doctor/Engineer code defects (safe self-scope).
_SELF_CODES = frozenset({
    "EVIDENCE_INVALID",
})

_BACKLOG = frozenset({
    "TO_ABSENT", "TO_FAIL_CLOSED", "TO_STALE", "TO_UNAVAILABLE", "TO_AUTH_FAILURE",
    "WORKER_HEALTHY_TO_FAIL_CLOSED", "WORKER_HEALTHY_TO_UNVERIFIED",
    "WORKER_HEALTHY_TO_AUTH_FAILURE",
})

_OPERATOR = frozenset({
    "WORKER_OFFLINE", "ENGINE_MISSING", "RPC_MISSING_ONLY", "SUPERBRAIN_MIND_MISSING",
    "DESIRED_RUNNING_RUNTIME_STOPPED", "RUNTIME_READY_POLICY_MANUAL",
    "RA1_FAIL_CLOSED", "RA1_UNREACHABLE", "RA1_UNCERTAIN",
    "HOST_UNREACHABLE", "REINS_UNREACHABLE", "REINS_AUTH_FAILED",
    "READY_PROCESS_GONE",
    "ENGINE_IDENTITY_MISMATCH", "CONFIGURED_SERVED_MISMATCH",
})

_OBSERVE = frozenset({
    "WORKER_EVIDENCE_INCOMPLETE", "INFERENCE_UNVERIFIED", "ENGINE_HTTP_UNAVAILABLE",
    "ENGINE_INFERENCE_UNPROVEN", "PROCESS_WITHOUT_LISTENER", "LISTENER_WITHOUT_PROCESS",
    "STALE_PLANNED_IDENTITY", "READY_WITHOUT_PROCESS_IDENTITY",
    "RUNTIME_CAPABILITY_MISMATCH", "RUNTIME_CAPABILITY_UNPROVEN",
})


def classify(finding):
    code = finding.get("code")
    if code in _SELF_CODES:
        return CANDIDATE_ALLOWED
    if code in _BACKLOG:
        return BACKLOG
    if code in _OPERATOR:
        return OPERATOR_DECISION_REQUIRED
    if code in _OBSERVE:
        return OBSERVE
    return OBSERVE


def _scope(finding, authority):
    if authority == CANDIDATE_ALLOWED:
        return ("control-center/nation_self_eng/", "control-center/tests/test_nation_", "control-center/docs/")
    if authority == BACKLOG:
        return ("docs/backlog",)
    return ()


def tickets_from_report(report):
    tickets = []
    for i, finding in enumerate(report.get("findings") or [], start=1):
        authority = classify(finding)
        tickets.append({
            "ticket_id": "T%03d-%s-%s" % (i, finding.get("owner") or "LAB", finding.get("code")),
            "finding": finding.get("code"),
            "affected_node": finding.get("owner"),
            "evidence": finding.get("observed_fact"),
            "inferred": finding.get("inferred_diagnosis"),
            "severity": finding.get("severity"),
            "confidence": report.get("confidence"),
            "policy_constraints": finding.get("not_this") or [],
            "safe_scope": list(_scope(finding, authority)),
            "requires_operator_go": authority == OPERATOR_DECISION_REQUIRED,
            "authority_class": authority,
            "why": finding.get("why"),
            "suggested_operator_action": finding.get("suggested_operator_action"),
        })
    return {
        "queue_contract": QUEUE_CONTRACT,
        "observed_at": report.get("observed_at"),
        "severity": report.get("severity"),
        "tickets": tickets,
        "counts": {
            OBSERVE: sum(t["authority_class"] == OBSERVE for t in tickets),
            BACKLOG: sum(t["authority_class"] == BACKLOG for t in tickets),
            CANDIDATE_ALLOWED: sum(t["authority_class"] == CANDIDATE_ALLOWED for t in tickets),
            OPERATOR_DECISION_REQUIRED: sum(t["authority_class"] == OPERATOR_DECISION_REQUIRED for t in tickets),
        },
    }


def write_queue(queue, isolate=None):
    iso = isolate or allocate()
    iso.write_text("engineer-live-fleet-workqueue.json",
                   json.dumps(queue, indent=2, ensure_ascii=True, default=str) + "\n")
    return iso
