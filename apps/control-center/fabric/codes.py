"""Every machine code the fabric can emit, with its category and meaning.

A test asserts that every code string used by fabric modules is registered
here, and that every VALIDATION / TEMPLATE code is produced by a fixture.
"""
from __future__ import annotations

VALIDATION = "VALIDATION"     # static graph refusal (validate.py) — no I/O
TEMPLATE = "TEMPLATE"         # template expansion refusal (templates.py)
ADMISSION = "ADMISSION"       # per-attempt offer eligibility (offers/budget/placement)
DEADLINE = "DEADLINE"         # dispatch authorization (deadline.py)
CAP = "CAP"                   # unit-specific byte/event caps (bounded.py)
STREAM = "STREAM"             # malformed provider output (bounded.py)
OCCUPANCY = "OCCUPANCY"       # SB-DIST occupancy projection (occupancy.py)
TERMINAL = "TERMINAL"         # graph terminal resolution (commit.py)

CODES: dict[str, tuple[str, str]] = {
    # ---- static validation (order of evaluation is validate.CHECK_ORDER) ----
    "GRAPH_SCHEMA_INVALID": (VALIDATION, "document does not conform to sb.graph/v1"),
    "GRAPH_DUPLICATE_ID": (VALIDATION, "two nodes share an id"),
    "GRAPH_BAD_REF": (VALIDATION, "an input/when/gate/result/placement reference names no such node or gate"),
    "GRAPH_CYCLE": (VALIDATION, "data (inputs) + control (when) dependencies contain a cycle"),
    "GRAPH_BAD_PLACEMENT": (VALIDATION, "placement relation malformed (self, duplicate member, <2 members)"),
    "GRAPH_TOO_LARGE": (VALIDATION, "more than MAX_NODES invoke nodes"),
    "GRAPH_AMPLIFICATION": (VALIDATION, "sum of planned attempts (1+retry+fallbacks) exceeds MAX_ATTEMPTS"),
    "GRAPH_WIDTH": (VALIDATION, "a set of mutually independent nodes larger than MAX_WIDTH"),
    "GRAPH_FANOUT": (VALIDATION, "a node output has more than MAX_CONSUMERS data consumers ($input exempt)"),
    "GRAPH_DEPTH": (VALIDATION, "longest dependency chain exceeds MAX_DEPTH"),
    "GRAPH_UNKNOWN_ROLE": (VALIDATION, "select.role not in the role registry"),
    "GRAPH_UNKNOWN_TEMPLATE": (VALIDATION, "system_template not in the registry"),
    "GRAPH_UNKNOWN_GATE": (VALIDATION, "gate kind not in the registry"),
    "GRAPH_GATE_CLASS": (VALIDATION, "gate declared with a class different from the registry"),
    "GRAPH_BAD_WHEN": (VALIDATION, "condition references a gate/outcome value the referenced node cannot produce"),
    "GRAPH_LIMIT": (VALIDATION, "a limit is outside R1 bounds or inconsistent (e.g. wire < output)"),
    "GRAPH_INPUT_BOUND_MISMATCH": (VALIDATION, "an input max_bytes is smaller than its producer's max_output_bytes"),
    "GRAPH_MISSING_POLICY": (VALIDATION, "input from a node that may not produce output lacks on_missing"),
    "GRAPH_FALLBACK_WIDENS": (VALIDATION, "a fallback relaxes a constraint or raises a limit"),
    "STREAM_ON_DISCARDABLE_NODE": (VALIDATION, "stream:true on a node whose output a discarding gate or a higher-preference node may supersede"),
    "GRAPH_MULTI_STREAM": (VALIDATION, "more than one streamed node"),
    "GRAPH_COMMIT_UNDEFINED": (VALIDATION, "result rules incomplete (no catch-all basis for a prefer node, bad partial_ok, ...)"),
    "GRAPH_DEADLINE_INFEASIBLE": (VALIDATION, "worst-case execution over all planned attempts exceeds deadline_s"),
    "GRAPH_ASSUMPTION_INVALID": (VALIDATION, "capacity assumption record malformed or inconsistent with node limits"),
    # ---- template expansion ----
    "TEMPLATE_UNKNOWN": (TEMPLATE, "no such template"),
    "TEMPLATE_PARAM_INVALID": (TEMPLATE, "expansion parameter missing or out of range"),
    "TEMPLATE_DEADLINE_INFEASIBLE": (TEMPLATE, "worst case at the given selection budget/tolerance exceeds 300 s"),
    "TEMPLATE_BUDGET_INFEASIBLE": (TEMPLATE, "assumed capacity leaves an input bound below MIN_INPUT_BYTES"),
    # ---- admission (per attempt, pure given evidence) ----
    "CAPABILITY_UNAVAILABLE": (ADMISSION, "no eligible offer for role + constraints"),
    "OFFER_STALE": (ADMISSION, "availability observation older than its freshness window"),
    "OFFER_NOT_PERMITTED": (ADMISSION, "policy/admission denies the offer"),
    "POLICY_EVIDENCE_MISSING": (ADMISSION, "no policy/admission evidence supplied; availability never grants permission"),
    "POLICY_EVIDENCE_MALFORMED": (ADMISSION, "policy evidence has the wrong shape, type or an unknown state"),
    "POLICY_EVIDENCE_INAPPLICABLE": (ADMISSION, "policy evidence is for another subject or is stale/unparseable"),
    "OFFER_ROLE_MISMATCH": (ADMISSION, "offer lacks the requested role"),
    "OFFER_CONSTRAINT_MISMATCH": (ADMISSION, "offer fails a declared constraint"),
    "PLACEMENT_NOT_DISTINCT": (ADMISSION, "offer footprint intersects a footprint it must be distinct from"),
    "FOOTPRINT_UNKNOWN": (ADMISSION, "offer or peer footprint unknown; distinctness cannot be proven"),
    "CONTEXT_FIT_UNPROVEN": (ADMISSION, "fit cannot be shown from applicable evidence (includes upper bound over capacity)"),
    "CONTEXT_EXCESS_PROVEN": (ADMISSION, "a proven lower bound on required tokens exceeds proven capacity"),
    "DECLARATION_SCOPE_MISMATCH": (ADMISSION, "tokenizer/overhead evidence exists but not for this serving/rendering scope"),
    "ASSUMPTION_INVALIDATED": (ADMISSION, "selected offer does not satisfy the template-expansion capacity assumption"),
    "TIMEOUT_INFEASIBLE_FOR_OFFER": (ADMISSION, "recorded performance evidence shows the timeout cannot cover max_output_tokens"),
    "OCCUPIED_BY_SB_DIST": (OCCUPANCY, "node is in the footprint of a present SB-DIST session"),
    "OCCUPIED_BY_SB_SWITCH": (OCCUPANCY, "node is in a footprint touched by a model switch"),
    "RPC_HOLD_POSITIVE": (OCCUPANCY, "RPC evidence shows the node's sidecar held by Superbrain"),
    "RPC_HOLD_UNRESOLVED": (OCCUPANCY, "RPC hold evidence missing, stale or UNKNOWN"),
    "SB_STATE_UNRESOLVED": (OCCUPANCY, "SB session snapshot missing, stale, unknown or contradictory"),
    "SWITCH_STATE_UNRESOLVED": (OCCUPANCY, "switch snapshot missing, stale or unknown"),
    "FOOTPRINT_UNRESOLVED": (OCCUPANCY, "active/planned/switch model footprint unknown; whole fleet fails closed"),
    # ---- deadline authorization ----
    "SELECTION_BUDGET_EXCEEDED": (DEADLINE, "selection finished after its enforced budget; dispatch not authorized"),
    "DEADLINE_INSUFFICIENT": (DEADLINE, "remaining graph time cannot cover timeout + tolerance"),
    "CLOCK_INVALID": (DEADLINE, "monotonic inputs out of order"),
    # ---- caps (unit specific) ----
    "CAP_EXCEEDED_WIRE": (CAP, "raw bytes read would exceed max_wire_bytes"),
    "CAP_EXCEEDED_LINE": (CAP, "pending (newline-less) SSE line bytes would exceed max_line_bytes"),
    "CAP_EXCEEDED_OUTPUT": (CAP, "retained content+reasoning bytes would exceed max_output_bytes"),
    "CAP_EXCEEDED_EVENTS": (CAP, "SSE data events would exceed max_events"),
    "CAP_EXCEEDED_ERROR_BODY": (CAP, "HTTP error body bytes would exceed max_error_body_bytes"),
    "MALFORMED_STREAM": (STREAM, "SSE line without data: prefix, invalid JSON or wrong shape"),
    "PROVIDER_STREAM_ERROR": (STREAM, "provider sent an error event"),
    "STREAM_ENDED_WITHOUT_FINISH": (STREAM, "stream ended with no finish_reason"),
    "MALFORMED_BODY": (STREAM, "non-stream body is not the expected JSON shape"),
    # ---- graph terminal ----
    "GRAPH_CANCELLED": (TERMINAL, "cancellation requested before commit; nothing committed"),
    "PROTECTED_GUARD_REFUSED": (TERMINAL, "a reservation/admission guard refused; graph halts, nothing committed"),
    "PROTECTED_GUARD_UNCERTAIN": (TERMINAL, "a guard outcome is uncertain; graph halts, nothing committed"),
    "NO_COMMITTABLE_OUTPUT": (TERMINAL, "no prefer/partial_ok output qualifies"),
}


def category(code: str) -> str:
    return CODES[code][0]


def by_category(cat: str) -> list[str]:
    return [c for c, (k, _) in CODES.items() if k == cat]
