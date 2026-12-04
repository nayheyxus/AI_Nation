"""Authoritative R1-A contracts: limits, registries and JSON Schemas.

These Python dicts ARE the canonical schemas. `schemas/*.schema.json` are
exported copies; tests/test_fabric_schema_exports.py fails if they drift.
"""
from __future__ import annotations

# --------------------------------------------------------------------------
# Limits (R1)
# --------------------------------------------------------------------------
LIMITS = {
    "MAX_NODES": 6,
    "MAX_ATTEMPTS": 8,            # sum over nodes of 1 + retry + len(fallback)
    "MAX_WIDTH": 3,               # largest set of mutually independent nodes
    "MAX_CONSUMERS": 4,           # data consumers of one node output ($input exempt)
    "MAX_DEPTH": 4,               # nodes on the longest dependency chain
    "MAX_DEADLINE_S": 300,
    "MAX_TIMEOUT_S": 300,
    "MAX_RETRY": 1,
    "MAX_FALLBACKS": 1,
    "MAX_OUTPUT_TOKENS": 2048,
    "MAX_OUTPUT_BYTES": 65536,    # unit: retained UTF-8 bytes (content + reasoning)
    "MAX_WIRE_BYTES": 4194304,    # unit: raw response body bytes read from the socket
    "MAX_LINE_BYTES": 65536,      # unit: bytes of one pending (newline-less) SSE line
    "MAX_ERROR_BODY_BYTES": 16384,  # unit: raw bytes of an HTTP >= 400 body
    "EVENTS_PER_OUTPUT_TOKEN": 2,   # unit: SSE data events; max_events = 2*tokens + 32
    "EVENTS_SLACK": 32,
    "MIN_INPUT_BYTES": 2048,      # template expansion refuses smaller derived bounds
    "FRAMING_BYTES_PER_INPUT": 256,  # renderer contract: delimiter/label bytes per input
    "MAX_SELECTION_BUDGET_S": 60,
    "MAX_TOLERANCE_S": 10,
    "MAX_EVENTS_PER_GRAPH": 512,
}


def max_events_for(max_output_tokens: int) -> int:
    return LIMITS["EVENTS_PER_OUTPUT_TOKEN"] * max_output_tokens + LIMITS["EVENTS_SLACK"]


# --------------------------------------------------------------------------
# Registries
# --------------------------------------------------------------------------
ROLES = ("GENERAL", "CODE", "CRITIC", "SYNTHESIZER")

# class CLASSIFY labels an output and never causes a different output to be
# committed; class DISCARD can.
# `pass` lists outcomes under which the gated output survives. A DISCARD gate
# with a non-pass outcome marks that attempt's output DISCARDED permanently
# (it can never be committed, not even as a partial). A CLASSIFY gate's
# non-pass outcome only downgrades the output to partial.
GATES = {
    "completed_v1": {"class": "CLASSIFY", "outcomes": ("COMPLETE", "PARTIAL"), "pass": ("COMPLETE",)},
    "grounded_issues_v1": {"class": "DISCARD", "outcomes": ("ACTIONABLE", "NOT_ACTIONABLE", "INVALID"),
                           "pass": ("ACTIONABLE", "NOT_ACTIONABLE")},
    "verified_revision_v1": {"class": "DISCARD", "outcomes": ("PASS", "FAIL"), "pass": ("PASS",)},
}

NODE_OUTCOMES = ("COMPLETED", "FAILED", "SKIPPED", "NOT_RUN")
IDENTITY_STRENGTH = ("ANY", "EXACT_PROFILE", "COMPANION_RECEIPT")   # ascending
LATENCY_CLASSES = ("FAST", "STANDARD", "SLOW")

ATTEMPT_OUTCOMES = (
    "COMPLETED", "TIMEOUT", "CANCELLED", "INTERRUPTED", "TRANSPORT_FAILED",
    "BAD_RESPONSE", "CAP_EXCEEDED", "CAPABILITY_UNAVAILABLE", "CONTEXT_REFUSED",
    "DEADLINE_REFUSED", "GUARD_REFUSED", "GUARD_UNCERTAIN", "MODEL_CHANGED",
)
# UNUSED is never an attempt record: it is a planned slot that never started.
DISPATCH_CLASSES = ("UNDISPATCHED", "POTENTIALLY_DISPATCHED", "DISPATCHED")
DISPOSITIONS = ("COMMITTED", "UNCOMMITTED", "DISCARDED", "NONE")

_ID = "^[A-Za-z][A-Za-z0-9_]{0,15}$"
_NODE_OUTPUT_REF = "^(\\$input|[A-Za-z][A-Za-z0-9_]{0,15}\\.output)$"
_GATE_REF = "^[A-Za-z][A-Za-z0-9_]{0,15}\\.[a-z_0-9]+$"
_CODE = "^[A-Z][A-Z0-9_]*$"

# --------------------------------------------------------------------------
# sb.graph/v1
# --------------------------------------------------------------------------
GRAPH_SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "sb.graph/v1",
    "type": "object",
    "additionalProperties": False,
    "required": ["schema", "deadline_s", "timing", "input", "nodes", "placement", "result"],
    "properties": {
        "schema": {"const": "sb.graph/v1"},
        "graph_id": {"type": "string", "pattern": "^g_[a-z0-9_]{1,40}$"},
        "template": {"type": "string", "pattern": _CODE},
        "deadline_s": {"type": "integer", "minimum": 1, "maximum": LIMITS["MAX_DEADLINE_S"]},
        "timing": {
            "type": "object", "additionalProperties": False,
            "required": ["selection_budget_s", "selection_budget_basis", "tolerance_s"],
            "properties": {
                # An ENFORCED budget. Observations may inform it; they never prove it.
                "selection_budget_s": {"type": "number", "exclusiveMinimum": 0,
                                       "maximum": LIMITS["MAX_SELECTION_BUDGET_S"]},
                "selection_budget_basis": {"enum": ["DECLARED", "DERIVED_FROM_OBSERVATION"]},
                "tolerance_s": {"type": "number", "minimum": 0, "maximum": LIMITS["MAX_TOLERANCE_S"]},
            },
        },
        "input": {
            "type": "object", "additionalProperties": False,
            "required": ["envelope_ref", "input_bytes"],
            "properties": {
                "envelope_ref": {"type": "string", "minLength": 1, "maxLength": 128},
                "input_bytes": {"type": "integer", "minimum": 0},
            },
        },
        "nodes": {"type": "array", "minItems": 1, "maxItems": 16, "items": {"$ref": "#/$defs/node"}},
        # Placement relations constrain WHERE nodes run. They are not data or
        # control dependencies and never enter cycle/width/depth analysis.
        "placement": {"type": "array", "maxItems": 8, "items": {"$ref": "#/$defs/placement"}},
        "assumptions": {"type": "array", "maxItems": 8, "items": {"$ref": "#/$defs/assumption"}},
        "result": {"$ref": "#/$defs/result"},
    },
    "$defs": {
        "limits": {
            "type": "object", "additionalProperties": False,
            "required": ["max_output_tokens", "max_output_bytes", "max_wire_bytes"],
            "properties": {
                "max_output_tokens": {"type": "integer", "minimum": 1, "maximum": LIMITS["MAX_OUTPUT_TOKENS"]},
                "max_output_bytes": {"type": "integer", "minimum": 1, "maximum": LIMITS["MAX_OUTPUT_BYTES"]},
                "max_wire_bytes": {"type": "integer", "minimum": 1, "maximum": LIMITS["MAX_WIRE_BYTES"]},
            },
        },
        "select": {
            "type": "object", "additionalProperties": False, "required": ["role", "constraints"],
            "properties": {
                "role": {"type": "string", "pattern": _CODE},
                "constraints": {
                    "type": "object", "additionalProperties": False,
                    "properties": {
                        "latency_class": {"enum": list(LATENCY_CLASSES)},
                        "min_context_tokens": {"type": "integer", "minimum": 1},
                        "require_identity": {"enum": list(IDENTITY_STRENGTH)},
                    },
                },
            },
        },
        "input": {
            "type": "object", "additionalProperties": False,
            "required": ["ref", "label", "trust", "max_bytes", "overflow"],
            "properties": {
                "ref": {"type": "string", "pattern": _NODE_OUTPUT_REF},
                "label": {"type": "string", "pattern": _CODE},
                "trust": {"enum": ["TRUSTED", "UNTRUSTED"]},
                "max_bytes": {"type": "integer", "minimum": 1},
                "overflow": {"const": "REFUSE"},
                "on_missing": {"enum": ["SKIP_NODE", "OMIT_INPUT"]},
            },
        },
        "gate": {
            "type": "object", "additionalProperties": False, "required": ["kind", "class", "params"],
            "properties": {
                "kind": {"type": "string", "pattern": "^[a-z_0-9]+$"},
                "class": {"enum": ["CLASSIFY", "DISCARD"]},
                "params": {
                    "type": "object", "additionalProperties": False,
                    "properties": {
                        "against": {"type": "string", "pattern": _NODE_OUTPUT_REF},
                        "max_issues": {"type": "integer", "minimum": 1, "maximum": 4},
                        "issues_from": {"type": "string", "pattern": _ID},
                        "preserve_requirements": {"const": True},
                    },
                },
            },
        },
        "condition": {
            "oneOf": [
                {"type": "object", "additionalProperties": False, "required": ["gate", "in"],
                 "properties": {"gate": {"type": "string", "pattern": _GATE_REF},
                                "in": {"type": "array", "minItems": 1, "uniqueItems": True,
                                       "items": {"type": "string", "pattern": _CODE}}}},
                {"type": "object", "additionalProperties": False, "required": ["node", "outcome_in"],
                 "properties": {"node": {"type": "string", "pattern": _ID},
                                "outcome_in": {"type": "array", "minItems": 1, "uniqueItems": True,
                                               "items": {"enum": ["COMPLETED", "FAILED", "SKIPPED"]}}}},
                {"type": "object", "additionalProperties": False, "required": ["min_complete", "of"],
                 "properties": {"min_complete": {"type": "integer", "minimum": 1},
                                "of": {"type": "array", "minItems": 1, "uniqueItems": True,
                                       "items": {"type": "string", "pattern": _ID}}}},
            ],
        },
        "fallback": {
            "type": "object", "additionalProperties": False, "required": ["select"],
            "properties": {
                "select": {"$ref": "#/$defs/select"},
                "timeout_s": {"type": "integer", "minimum": 1, "maximum": LIMITS["MAX_TIMEOUT_S"]},
                "limits": {"$ref": "#/$defs/limits"},
            },
        },
        "node": {
            "type": "object", "additionalProperties": False,
            "required": ["id", "kind", "timeout_s", "retry", "select", "prompt", "limits",
                         "gates", "fallback", "stream"],
            "properties": {
                "id": {"type": "string", "pattern": _ID},
                "kind": {"const": "invoke"},
                "timeout_s": {"type": "integer", "minimum": 1, "maximum": LIMITS["MAX_TIMEOUT_S"]},
                "retry": {"type": "integer", "minimum": 0, "maximum": 16},
                "select": {"$ref": "#/$defs/select"},
                "prompt": {
                    "type": "object", "additionalProperties": False,
                    "required": ["system_template", "inputs"],
                    "properties": {
                        "system_template": {"type": "string", "pattern": _CODE},
                        "inputs": {"type": "array", "minItems": 1, "maxItems": 8,
                                   "items": {"$ref": "#/$defs/input"}},
                    },
                },
                "limits": {"$ref": "#/$defs/limits"},
                "gates": {"type": "array", "maxItems": 4, "items": {"$ref": "#/$defs/gate"}},
                "when": {"$ref": "#/$defs/condition"},
                "fallback": {"type": "array", "maxItems": 16, "items": {"$ref": "#/$defs/fallback"}},
                "stream": {"type": "boolean"},
            },
        },
        "placement": {
            "type": "object", "additionalProperties": False, "required": ["relation", "nodes"],
            "properties": {
                # Distinct PHYSICAL footprints (sets of machines), not distinct node labels.
                "relation": {"const": "DISTINCT_FOOTPRINT"},
                "nodes": {"type": "array", "minItems": 1, "maxItems": 6,
                          "items": {"type": "string", "pattern": _ID}},
            },
        },
        "assumption": {
            "type": "object", "additionalProperties": False,
            "required": ["node", "kind", "capacity_tokens", "capacity_basis", "overhead_tokens_upper",
                         "tokenizer_bound", "system_template_bytes", "input_bytes",
                         "framing_bytes_per_input", "output_reserve_tokens", "bounded_inputs",
                         "per_input_max_bytes", "revalidate"],
            "properties": {
                "node": {"type": "string", "pattern": _ID},
                "kind": {"const": "CAPACITY"},
                "capacity_tokens": {"type": "integer", "minimum": 1},
                "capacity_basis": {"enum": ["ASSUMED_FOR_EXPANSION"]},
                "overhead_tokens_upper": {"type": "integer", "minimum": 0},
                "tokenizer_bound": {"const": "TOKENS_LE_UTF8_BYTES"},
                "system_template_bytes": {"type": "integer", "minimum": 0},
                "input_bytes": {"type": "integer", "minimum": 0},
                "framing_bytes_per_input": {"type": "integer", "minimum": 0},
                "output_reserve_tokens": {"type": "integer", "minimum": 1},
                "bounded_inputs": {"type": "array", "maxItems": 8, "uniqueItems": True,
                                   "items": {"type": "string", "pattern": _NODE_OUTPUT_REF}},
                "per_input_max_bytes": {"type": "integer", "minimum": 0},
                "revalidate": {"const": "AGAINST_SELECTED_OFFER"},
            },
        },
        "basis_rule": {
            "type": "object", "additionalProperties": False, "required": ["commit", "basis", "state"],
            "properties": {
                "commit": {"type": "string", "pattern": _ID},
                "when": {"$ref": "#/$defs/condition"},
                "basis": {"type": "string", "pattern": _CODE},
                "state": {"enum": ["COMPLETED", "DEGRADED"]},
                "warning": {"type": "string", "pattern": _CODE},
            },
        },
        "result": {
            "type": "object", "additionalProperties": False,
            "required": ["prefer", "partial_ok", "on_no_committable", "bases"],
            "properties": {
                "prefer": {"type": "array", "minItems": 1, "maxItems": 6, "uniqueItems": True,
                           "items": {"type": "string", "pattern": _ID}},
                "partial_ok": {"type": "array", "maxItems": 6, "uniqueItems": True,
                               "items": {"type": "string", "pattern": _ID}},
                "on_no_committable": {"const": "FAIL"},
                "bases": {"type": "array", "minItems": 1, "maxItems": 16, "items": {"$ref": "#/$defs/basis_rule"}},
                "annotations": {"type": "array", "maxItems": 4, "items": {
                    "type": "object", "additionalProperties": False, "required": ["from"],
                    "properties": {"from": {"type": "string", "pattern": _ID},
                                   "when": {"$ref": "#/$defs/condition"}}}},
            },
        },
    },
}

# --------------------------------------------------------------------------
# sb.budget/v1 — budgeting evidence and verdict
# --------------------------------------------------------------------------
_BOUND = {"type": ["integer", "null"], "minimum": 0}
BUDGET_SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "sb.budget/v1",
    "type": "object", "additionalProperties": False,
    "required": ["schema", "verdict", "code", "capacity", "input_tokens", "overhead_tokens",
                 "output_reserve_tokens", "required_tokens", "scope_key", "evidence_refs", "reasons"],
    "properties": {
        "schema": {"const": "sb.budget/v1"},
        # FITS_PROVEN: required upper bound <= proven capacity.
        # EXCESS_PROVEN: required lower bound > proven capacity (upper bound excess alone is NOT proof).
        # FIT_UNPROVEN: anything else. Both refusals refuse dispatch.
        "verdict": {"enum": ["FITS_PROVEN", "FIT_UNPROVEN", "EXCESS_PROVEN"]},
        "code": {"enum": [None, "CONTEXT_FIT_UNPROVEN", "CONTEXT_EXCESS_PROVEN", "DECLARATION_SCOPE_MISMATCH"]},
        "capacity": {"type": "object", "additionalProperties": False,
                     "required": ["tokens", "basis"],
                     "properties": {"tokens": _BOUND, "basis": {"enum": [
                         "SLOT_CTX_OBSERVED", "SERVED_CTX_OBSERVED_SLOTS_KNOWN", "CONFIGURED_SLOTS_KNOWN", "UNPROVEN"]}}},
        "input_tokens": {"type": "object", "additionalProperties": False, "required": ["lower", "upper", "basis"],
                         "properties": {"lower": _BOUND, "upper": _BOUND,
                                        "basis": {"enum": ["ENDPOINT_TOKENIZE", "DECLARED_BYTE_UPPER_BOUND", "UNPROVEN"]}}},
        "overhead_tokens": {"type": "object", "additionalProperties": False, "required": ["lower", "upper", "basis"],
                            "properties": {"lower": _BOUND, "upper": _BOUND,
                                           "basis": {"enum": ["MEASURED", "DECLARED", "UNPROVEN"]}}},
        "output_reserve_tokens": {"type": "integer", "minimum": 1},
        "required_tokens": {"type": "object", "additionalProperties": False, "required": ["lower", "upper"],
                            "properties": {"lower": _BOUND, "upper": _BOUND}},
        "scope_key": {"type": "string"},
        "evidence_refs": {"type": "array", "items": {"type": "string"}},
        "reasons": {"type": "array", "items": {"type": "string"}},
    },
}

# --------------------------------------------------------------------------
# sb.occupancy/v1 — SB-DIST occupancy projection
# --------------------------------------------------------------------------
OCCUPANCY_SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "sb.occupancy/v1",
    "type": "object", "additionalProperties": False,
    "required": ["schema", "nodes", "dist_offer", "footprint", "footprint_resolved", "inputs_status"],
    "properties": {
        "schema": {"const": "sb.occupancy/v1"},
        "nodes": {"type": "object"},
        "dist_offer": {"type": "object", "additionalProperties": False, "required": ["state", "reasons"],
                       "properties": {"state": {"enum": ["ABSENT", "AVAILABLE", "BUSY", "UNAVAILABLE", "UNKNOWN"]},
                                      "reasons": {"type": "array", "items": {"type": "string"}}}},
        "footprint": {"type": "array", "uniqueItems": True, "items": {"type": "string", "pattern": _ID}},
        "footprint_resolved": {"type": "boolean"},
        "inputs_status": {"type": "object"},
    },
}
# nodes: {NODE_ID: {"status": FREE|OCCUPIED|UNRESOLVED, "codes": [...]}} — checked by
# occupancy.node_record_error(); JSON-Schema subset has no patternProperties.
NODE_OCCUPANCY_STATUSES = ("FREE", "OCCUPIED", "UNRESOLVED")

# --------------------------------------------------------------------------
# sb.attempt/v1
# --------------------------------------------------------------------------
ATTEMPT_SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "sb.attempt/v1",
    "type": "object", "additionalProperties": False,
    "required": ["schema", "attempt_id", "node", "seq", "kind", "offer_id", "footprint",
                 "dispatch_class", "outcome", "code", "output", "gates"],
    "properties": {
        "schema": {"const": "sb.attempt/v1"},
        "attempt_id": {"type": "string", "pattern": "^att_[A-Za-z0-9_]+$"},
        "node": {"type": "string", "pattern": _ID},
        "seq": {"type": "integer", "minimum": 1},
        "kind": {"enum": ["PRIMARY", "RETRY", "FALLBACK"]},
        "offer_id": {"type": ["string", "null"]},
        "footprint": {"type": ["array", "null"], "items": {"type": "string"}},
        "dispatch_class": {"enum": list(DISPATCH_CLASSES)},
        "outcome": {"enum": list(ATTEMPT_OUTCOMES)},
        "code": {"type": ["string", "null"]},
        "output": {"type": "object", "additionalProperties": False,
                   "required": ["completion", "result_id", "streamed"],
                   "properties": {"completion": {"enum": ["COMPLETE", "PREFIX", "NONE"]},
                                  "result_id": {"type": ["string", "null"]},
                                  "streamed": {"type": "boolean"}}},
        "gates": {"type": "object"},
        "accounting": {"type": "object"},
        "selection": {"type": "object"},
        "dispatch": {"type": "object"},
    },
}

# --------------------------------------------------------------------------
# sb.result/v1
# --------------------------------------------------------------------------
RESULT_SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "sb.result/v1",
    "type": "object", "additionalProperties": False,
    "required": ["schema", "state", "terminal_code", "commit", "authority", "side_effects",
                 "content_trust", "dispositions", "supersedes", "warnings", "totals",
                 "accounting_anomalies"],
    "properties": {
        "schema": {"const": "sb.result/v1"},
        "state": {"enum": ["COMPLETED", "DEGRADED", "FAILED", "CANCELLED"]},
        "terminal_code": {"type": ["string", "null"]},
        "commit": {"type": ["object", "null"]},
        "authority": {"const": "NONE"},
        "side_effects": {"const": "NONE"},
        "content_trust": {"const": "UNTRUSTED_MODEL_OUTPUT"},
        "dispositions": {"type": "object"},
        "supersedes": {"type": "array", "items": {"type": "object"}},
        "warnings": {"type": "array", "items": {"type": "string"}},
        "annotations": {"type": "array"},
        # Records whose dispatch_class contradicts their own response evidence.
        "accounting_anomalies": {"type": "array", "items": {
            "type": "object", "additionalProperties": False,
            "required": ["attempt_id", "dispatch_class", "reason", "evidence"],
            "properties": {"attempt_id": {"type": "string"},
                           "dispatch_class": {"enum": list(DISPATCH_CLASSES)},
                           "reason": {"enum": ["UNDISPATCHED_WITH_RESPONSE_EVIDENCE",
                                               "POTENTIALLY_DISPATCHED_WITH_RESPONSE_EVIDENCE"]},
                           "evidence": {"type": "object"}}}},
        "totals": {"type": "object", "additionalProperties": False,
                   "required": ["planned_attempt_slots", "unused_attempt_slots", "undispatched",
                                "potentially_dispatched", "dispatched_complete", "dispatched_prefix",
                                "dispatched_no_output", "contradictory",
                                "wire_bytes_observed", "provider_usage_sum", "attempts_with_unknown_usage"],
                   "properties": {k: {"type": "integer", "minimum": 0} for k in (
                       "planned_attempt_slots", "unused_attempt_slots", "undispatched",
                       "potentially_dispatched", "dispatched_complete", "dispatched_prefix",
                       "dispatched_no_output", "contradictory",
                       "wire_bytes_observed", "attempts_with_unknown_usage")} | {
                       "provider_usage_sum": {"type": "object"}}},
    },
}

# --------------------------------------------------------------------------
# sb.capability/v1 — offer projection
# --------------------------------------------------------------------------
CAPABILITY_SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "sb.capability/v1",
    "type": "object", "additionalProperties": False,
    "required": ["schema", "offer_id", "node", "footprint", "realization", "static", "roles",
                 "availability", "policy"],
    "properties": {
        "schema": {"const": "sb.capability/v1"},
        "offer_id": {"type": "string", "pattern": "^off_[0-9a-f]{16}$"},
        "node": {"type": "string"},
        "footprint": {"type": ["array", "null"], "items": {"type": "string"}},
        "realization": {"type": "object", "additionalProperties": False,
                        "required": ["observed_model", "configured_model", "identity_evidence", "exact_profile",
                                     "companion_ref", "status"],
                        "properties": {
                            "observed_model": {"type": ["string", "null"]},
                            "configured_model": {"type": ["string", "null"]},
                            "identity_evidence": {"enum": ["loaded_endpoint", "chat_probe_pin", "exact_profile",
                                                           "companion_receipt", "sb_session", "none"]},
                            "exact_profile": {"type": ["object", "null"]},
                            "companion_ref": {"type": ["object", "null"]},
                            "status": {"enum": ["RESOLVED", "UNRESOLVED"]}}},
        "static": {"type": "object"},
        "roles": {"type": "array", "items": {"type": "object", "additionalProperties": False,
                                             "required": ["role", "basis"],
                                             "properties": {"role": {"enum": list(ROLES)},
                                                            "basis": {"enum": ["CURATED", "ACCEPTED"]},
                                                            "evidence_id": {"type": "string"}}}},
        "availability": {"type": "object", "additionalProperties": False,
                         "required": ["state", "observed_at", "fresh", "reasons"],
                         "properties": {"state": {"enum": ["AVAILABLE", "BUSY", "UNAVAILABLE", "UNKNOWN"]},
                                        "observed_at": {"type": ["string", "null"]},
                                        "fresh": {"type": "boolean"},
                                        "reasons": {"type": "array", "items": {"type": "string"}}}},
        "policy": {"description": "Projected from caller-supplied admission evidence. permitted=true is an "
                                  "eligibility input only and never replaces executor admission/reservation guards.",
                   "type": "object", "additionalProperties": False, "required": ["permitted", "reasons"],
                   "properties": {"permitted": {"type": "boolean"},
                                  "reasons": {"type": "array", "items": {"type": "string"}}}},
    },
}

# --------------------------------------------------------------------------
# sb.events/v1
# --------------------------------------------------------------------------
EVENT_TYPES = ("GRAPH_ACCEPTED", "GRAPH_REJECTED", "NODE_SELECTED", "NODE_STARTED", "NODE_STREAM",
               "NODE_COMPLETED", "NODE_GATED", "NODE_FAILED", "NODE_SKIPPED", "FALLBACK_USED",
               "GRAPH_COMMITTED", "GRAPH_COMPLETED", "GRAPH_DEGRADED", "GRAPH_FAILED",
               "GRAPH_CANCELLED", "EVENTS_TRUNCATED")
EVENT_SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "sb.events/v1",
    "type": "object", "additionalProperties": False,
    "required": ["schema", "seq", "type"],
    "properties": {
        "schema": {"const": "sb.events/v1"},
        "seq": {"type": "integer", "minimum": 1},
        "type": {"enum": list(EVENT_TYPES)},
        "node": {"type": "string"},
        "attempt_id": {"type": "string"},
        # NODE_STREAM: identified by attempt, always provisional.
        "stream_id": {"type": "string"},
        "provisional": {"const": True},
        "chunk_bytes": {"type": "integer", "minimum": 0},
        "detail": {"type": "object"},
    },
}

SCHEMAS = {
    "sb.graph/v1": GRAPH_SCHEMA,
    "sb.budget/v1": BUDGET_SCHEMA,
    "sb.occupancy/v1": OCCUPANCY_SCHEMA,
    "sb.attempt/v1": ATTEMPT_SCHEMA,
    "sb.result/v1": RESULT_SCHEMA,
    "sb.capability/v1": CAPABILITY_SCHEMA,
    "sb.events/v1": EVENT_SCHEMA,
}
