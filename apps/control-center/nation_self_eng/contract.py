"""Versioned contracts for Doctor R0 and Engineer R0."""
from __future__ import annotations

DOCTOR_CONTRACT = "AI_NATION_DOCTOR_R0.1"
ENGINEER_CONTRACT = "AI_NATION_ENGINEER_R0.1"
ENGINEER_MODE = "PROPOSAL_ONLY"
NO_MODEL_PROPOSAL = "NO_MODEL_PROPOSAL"

SEVERITY_RANK = {"HIGH": 0, "WARNING": 1, "INFO": 2}
OVERALL_FROM_COUNTS = (
    ("HIGH", "ATTENTION"),
    ("WARNING", "CHECK"),
    ("INFO", "LIMITED"),
)

IDENTITY_STATES = ("VERIFIED", "MISMATCH", "UNVERIFIED_BY_BACKEND", "UNKNOWN")
HTTP_CLASSES = ("ONLINE", "OFFLINE", "DEGRADED", "LOADING", "UNKNOWN")
TO_STATUSES = (
    "absent",
    "verified",
    "fail_closed_503",
    "auth_failure",
    "stale",
    "unavailable",
)
DESIRED_INTENTS = ("RUNNING", "STOPPED")
DECLARATION_STATES = ("DECLARED", "UNDECLARED")
SET_BY = ("OPERATOR", "ENROLLMENT", "POLICY", "CONFIG", "DEFAULT")
SELF_HEALING = ("ON", "OFF")
RPC_KINDS = ("independent_model_worker", "rpc_sidecar")
MIND_STATES = ("PRESENT", "MISSING", "NOT_APPLICABLE")
DISTRIBUTED_STATES = ("READY", "OFFLINE", "ERROR", "NOT_APPLICABLE")
CONFIDENCE = ("high", "medium", "low", "mixed")

# Finding codes. Differentials are load-bearing: RPC_MISSING_ONLY is not
# ENGINE_MISSING; WORKER_HEALTHY_TO_FAIL_CLOSED is not WORKER_OFFLINE.
FINDING_CODES = (
    "RPC_MISSING_ONLY",
    "ENGINE_MISSING",
    "WORKER_OFFLINE",
    "WORKER_HEALTHY_TO_FAIL_CLOSED",
    "WORKER_HEALTHY_TO_UNVERIFIED",
    "WORKER_HEALTHY_TO_AUTH_FAILURE",
    "RUNTIME_READY_POLICY_MANUAL",
    "DESIRED_RUNNING_RUNTIME_STOPPED",
    "READY_PROCESS_GONE",
    "LISTENER_WITHOUT_PROCESS",
    "STALE_PLANNED_IDENTITY",
    "CONFIGURED_SERVED_MISMATCH",
    "ENGINE_INFERENCE_UNPROVEN",
    "HOST_UNREACHABLE",
    "REINS_UNREACHABLE",
    "REINS_AUTH_FAILED",
    "RA1_UNREACHABLE",
    "RA1_FAIL_CLOSED",
    "RA1_UNCERTAIN",
    "TO_ABSENT",
    "TO_FAIL_CLOSED",
    "TO_AUTH_FAILURE",
    "TO_STALE",
    "TO_UNAVAILABLE",
    "SUPERBRAIN_MIND_MISSING",
    "EVIDENCE_INVALID",
    "WORKER_EVIDENCE_INCOMPLETE",
    "READY_WITHOUT_PROCESS_IDENTITY",
    "PROCESS_WITHOUT_LISTENER",
    "INFERENCE_UNVERIFIED",
    "ENGINE_HTTP_UNAVAILABLE",
    "RUNTIME_CAPABILITY_MISMATCH",
    "RUNTIME_CAPABILITY_UNPROVEN",
)

ORCHESTRATION_MODES = ("AUTO_ROUTE", "QUALITY", "FULL_COUNCIL")
SUPERBRAIN_DISTINCTION = (
    "Superbrain is distributed inference of one model across RPC sidecars. "
    "AUTO ROUTE / QUALITY / FULL COUNCIL are Control Center orchestration "
    "modes over independent workers. They are not Superbrain."
)

# Doctor must never perform these. Collectors and Engineer inherit the list.
FORBIDDEN_MUTATIONS = (
    "start_engine",
    "stop_engine",
    "restart_engine",
    "start_model",
    "stop_model",
    "restart_model",
    "change_desired_state",
    "write_desired",
    "acquire",
    "acquire_lease",
    "acquire_reservation",
    "rewrite_trusted_observation",
    "bind_resident",
    "modify_firewall",
    "modify_network",
    "engage_superbrain",
    "disengage_superbrain",
    "git_commit",
    "git_push",
    "git_reset",
    "deploy",
    "enable_self_healing",
    "disable_self_healing",
)

FUTURE_API = {
    "doctor_status": {
        "method": "GET",
        "path": "/api/nation/doctor/r0",
        "auth": "operator read",
        "mutates": False,
        "registered_in_r0": False,
        "returns": DOCTOR_CONTRACT,
    },
    "doctor_details": {
        "method": "GET",
        "path": "/api/nation/doctor/r0/nodes/{node_id}",
        "auth": "operator read",
        "mutates": False,
        "registered_in_r0": False,
        "returns": "fleet[node_id] + findings for that owner",
    },
    "engineer_proposal": {
        "method": "GET",
        "path": "/api/nation/engineer/r0/proposal",
        "auth": "operator read",
        "mutates": False,
        "registered_in_r0": False,
        "returns": ENGINEER_CONTRACT,
        "note": "R0 is proposal-only. No POST apply route exists.",
    },
}

KNOWN_REJECTED_APPROACHES = (
    "Restarting an independent model worker to restore a missing RPC sidecar.",
    "Treating llama.cpp HTTP 200 /health as proof of working inference.",
    "Treating authenticated Trusted Observation HTTP 503 as worker OFFLINE.",
    "Enabling self-healing to normalize a DEFAULT/UNDECLARED/STOPPED Desktop.",
    "Collapsing READY-but-process-gone into a generic OFFLINE finding.",
    "Equating Superbrain distributed inference with AUTO ROUTE/QUALITY/FULL COUNCIL.",
    "RA-1 acquire from Doctor or Engineer R0.",
    "Giving a local LLM production mutation authority.",
)
