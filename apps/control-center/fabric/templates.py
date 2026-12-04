"""Template expansion: DIRECT, CRITIQUE, REFINE, PANEL (N=3) -> full sb.graph/v1.

Expansion is pure and parameterised by:
  * the ENFORCED selection budget and tolerance (deadline = ceil(WCET));
  * a capacity ASSUMPTION used to derive per-input byte bounds.

The assumption is recorded in graph.assumptions with
revalidate = AGAINST_SELECTED_OFFER; budget.revalidate_assumption() must pass
for the actually selected offer before dispatch (correction 1).

Invariant (tests/test_fabric_templates.py sweep): an expansion either returns
a graph that validate() accepts, or a TEMPLATE_* refusal. Never a graph that
validate() rejects.
"""
from __future__ import annotations

import copy
import math

from fabric import graph as G
from fabric.contracts import LIMITS
from fabric.prompts import SYSTEM_TEMPLATES
from fabric.validate import validate

TEMPLATES = ("DIRECT", "CRITIQUE", "REFINE", "PANEL")


class TemplateRefusal(Exception):
    def __init__(self, code: str, detail: str):
        super().__init__(code, detail)
        self.code, self.detail = code, detail


def _lim(tokens: int, out_bytes: int, wire: int) -> dict:
    return {"max_output_tokens": tokens, "max_output_bytes": out_bytes, "max_wire_bytes": wire}


def _node(nid, *, role, template, timeout, tokens, wire, inputs, gates=(), when=None,
          constraints=None, fallback=False, stream=False) -> dict:
    n = {"id": nid, "kind": "invoke", "timeout_s": timeout, "retry": 0,
         "select": {"role": role, "constraints": dict(constraints or {})},
         "prompt": {"system_template": template, "inputs": inputs},
         "limits": _lim(tokens, LIMITS["MAX_OUTPUT_BYTES"], wire),
         "gates": [dict(g) for g in gates], "fallback": [], "stream": stream}
    if when is not None:
        n["when"] = when
    if fallback:
        n["fallback"] = [{"select": {"role": role, "constraints": dict(constraints or {})}}]
    return n


def _in_envelope() -> dict:
    return {"ref": "$input", "label": "REQUEST", "trust": "TRUSTED", "max_bytes": 1, "overflow": "REFUSE"}


def _in_node(src: str, label: str, on_missing: str = "SKIP_NODE") -> dict:
    return {"ref": f"{src}.output", "label": label, "trust": "UNTRUSTED", "max_bytes": 1,
            "overflow": "REFUSE", "on_missing": on_missing}


_COMPLETED = {"kind": "completed_v1", "class": "CLASSIFY", "params": {}}


def _skeleton(name: str) -> dict:
    wire = 1048576
    if name == "DIRECT":
        nodes = [_node("A", role="GENERAL", template="DIRECT_V1", timeout=50, tokens=700, wire=wire,
                       inputs=[_in_envelope()], gates=[_COMPLETED], fallback=True, stream=True)]
        result = {"prefer": ["A"], "partial_ok": ["A"], "on_no_committable": "FAIL",
                  "bases": [{"commit": "A", "basis": "DIRECT_ANSWER", "state": "COMPLETED"}]}
        return {"nodes": nodes, "placement": [], "result": result}
    if name == "CRITIQUE":
        a = _node("A", role="GENERAL", template="DIRECT_V1", timeout=50, tokens=700, wire=wire,
                  inputs=[_in_envelope()], gates=[_COMPLETED], stream=True)
        b = _node("B", role="CRITIC", template="CRITIC_GROUNDED_V1", timeout=40, tokens=512, wire=wire,
                  inputs=[_in_envelope(), _in_node("A", "CANDIDATE")],
                  gates=[{"kind": "grounded_issues_v1", "class": "DISCARD",
                          "params": {"against": "A.output", "max_issues": 4}}],
                  when={"gate": "A.completed_v1", "in": ["COMPLETE"]}, fallback=True)
        result = {"prefer": ["A"], "partial_ok": ["A"], "on_no_committable": "FAIL",
                  "bases": [
                      {"commit": "A", "when": {"gate": "B.grounded_issues_v1", "in": ["ACTIONABLE", "NOT_ACTIONABLE"]},
                       "basis": "ANSWER_WITH_REVIEW", "state": "COMPLETED"},
                      {"commit": "A", "when": {"gate": "B.grounded_issues_v1", "in": ["INVALID"]},
                       "basis": "ANSWER_REVIEW_INVALID", "state": "DEGRADED"},
                      {"commit": "A", "basis": "ANSWER_REVIEW_UNAVAILABLE", "state": "DEGRADED"}],
                  "annotations": [{"from": "B", "when": {"gate": "B.grounded_issues_v1",
                                                         "in": ["ACTIONABLE", "NOT_ACTIONABLE"]}}]}
        return {"nodes": [a, b], "placement": [{"relation": "DISTINCT_FOOTPRINT", "nodes": ["A", "B"]}],
                "result": result}
    if name == "REFINE":
        a = _node("A", role="GENERAL", template="DRAFT_V1", timeout=50, tokens=700, wire=wire,
                  # No latency_class constraint: SOURCE has no curated latency data, so
                  # FAST would be unsatisfiable. Drafter preference comes from the
                  # curated GENERAL preference order instead (fabric-roles.json).
                  inputs=[_in_envelope()], gates=[_COMPLETED])
        b = _node("B", role="CRITIC", template="CRITIC_GROUNDED_V1", timeout=40, tokens=512, wire=wire,
                  inputs=[_in_envelope(), _in_node("A", "CANDIDATE")],
                  gates=[{"kind": "grounded_issues_v1", "class": "DISCARD",
                          "params": {"against": "A.output", "max_issues": 4}}],
                  when={"gate": "A.completed_v1", "in": ["COMPLETE"]}, fallback=True)
        c = _node("C", role="SYNTHESIZER", template="REVISE_VERIFIED_V1", timeout=60, tokens=900, wire=2 * wire,
                  inputs=[_in_envelope(), _in_node("A", "PRIMARY"), _in_node("B", "CRITIQUE")],
                  gates=[_COMPLETED, {"kind": "verified_revision_v1", "class": "DISCARD",
                                      "params": {"issues_from": "B", "preserve_requirements": True}}],
                  when={"gate": "B.grounded_issues_v1", "in": ["ACTIONABLE"]})
        result = {"prefer": ["C", "A"], "partial_ok": ["A"], "on_no_committable": "FAIL",
                  "bases": [
                      {"commit": "C", "basis": "REVISION_VERIFIED", "state": "COMPLETED"},
                      {"commit": "A", "when": {"gate": "B.grounded_issues_v1", "in": ["NOT_ACTIONABLE"]},
                       "basis": "ORIGINAL_NO_ACTIONABLE_DEFECTS", "state": "COMPLETED"},
                      {"commit": "A", "when": {"gate": "B.grounded_issues_v1", "in": ["INVALID"]},
                       "basis": "ORIGINAL_REVIEW_INVALID", "state": "DEGRADED"},
                      # U10: COMPLETED + warning kept for parity with warm_task final_policy.
                      {"commit": "A", "when": {"gate": "C.verified_revision_v1", "in": ["FAIL"]},
                       "basis": "ORIGINAL_REVISION_REJECTED", "state": "COMPLETED", "warning": "REVISION_REJECTED"},
                      {"commit": "A", "when": {"gate": "C.completed_v1", "in": ["PARTIAL"]},
                       "basis": "ORIGINAL_REVISION_UNAVAILABLE", "state": "DEGRADED"},
                      {"commit": "A", "when": {"node": "C", "outcome_in": ["FAILED"]},
                       "basis": "ORIGINAL_REVISION_UNAVAILABLE", "state": "DEGRADED"},
                      {"commit": "A", "basis": "ORIGINAL_REVIEW_UNAVAILABLE", "state": "DEGRADED"}]}
        return {"nodes": [a, b, c], "placement": [{"relation": "DISTINCT_FOOTPRINT", "nodes": ["A", "B"]}],
                "result": result}
    if name == "PANEL":
        members = [_node(p, role="GENERAL", template="PANEL_ANSWER_V1", timeout=60, tokens=700, wire=wire,
                         inputs=[_in_envelope()], gates=[_COMPLETED]) for p in ("P1", "P2", "P3")]
        s = _node("S", role="SYNTHESIZER", template="SYNTHESIZE_PANEL_V1", timeout=40, tokens=900, wire=2 * wire,
                  inputs=[_in_envelope()] + [_in_node(p, f"CANDIDATE_{i}", "OMIT_INPUT")
                                             for i, p in enumerate(("P1", "P2", "P3"), 1)],
                  gates=[_COMPLETED], when={"min_complete": 2, "of": ["P1", "P2", "P3"]},
                  fallback=True, stream=True)
        result = {"prefer": ["S", "P1", "P2", "P3"], "partial_ok": ["S"], "on_no_committable": "FAIL",
                  "bases": [{"commit": "S", "basis": "PANEL_INTEGRATED", "state": "COMPLETED"}] +
                           [{"commit": p, "basis": "PANEL_SINGLE_CANDIDATE", "state": "DEGRADED",
                             "warning": "NOT_INTEGRATED"} for p in ("P1", "P2", "P3")]}
        # Peer distinctness is a PLACEMENT relation: no ordering, no cycle.
        return {"nodes": members + [s],
                "placement": [{"relation": "DISTINCT_FOOTPRINT", "nodes": ["P1", "P2", "P3"]}],
                "result": result}
    raise TemplateRefusal("TEMPLATE_UNKNOWN", name)


def _require(cond: bool, detail: str) -> None:
    if not cond:
        raise TemplateRefusal("TEMPLATE_PARAM_INVALID", detail)


def expand(name: str, *, envelope_ref: str, input_bytes: int, selection_budget_s: float,
           selection_budget_basis: str, tolerance_s: float, capacity_tokens: int,
           overhead_tokens_upper: int, graph_id: str | None = None) -> dict:
    """Return {"ok": True, "graph": ...} or {"ok": False, "code", "detail"}."""
    try:
        if name not in TEMPLATES:
            raise TemplateRefusal("TEMPLATE_UNKNOWN", name)
        _require(isinstance(input_bytes, int) and not isinstance(input_bytes, bool) and input_bytes >= 1,
                 "input_bytes must be an integer >= 1")
        _require(isinstance(capacity_tokens, int) and capacity_tokens >= 1, "capacity_tokens >= 1")
        _require(isinstance(overhead_tokens_upper, int) and overhead_tokens_upper >= 0, "overhead_tokens_upper >= 0")
        _require(0 < selection_budget_s <= LIMITS["MAX_SELECTION_BUDGET_S"], "selection_budget_s out of range")
        _require(0 <= tolerance_s <= LIMITS["MAX_TOLERANCE_S"], "tolerance_s out of range")
        _require(selection_budget_basis in ("DECLARED", "DERIVED_FROM_OBSERVATION"), "selection_budget_basis")
        sk = _skeleton(name)
        g = {"schema": "sb.graph/v1", "template": name, "deadline_s": 1,
             "timing": {"selection_budget_s": selection_budget_s,
                        "selection_budget_basis": selection_budget_basis, "tolerance_s": tolerance_s},
             "input": {"envelope_ref": envelope_ref, "input_bytes": input_bytes},
             "nodes": sk["nodes"], "placement": sk["placement"], "assumptions": [],
             "result": sk["result"]}
        if graph_id is not None:
            g["graph_id"] = graph_id
        _derive_bounds(g, capacity_tokens, overhead_tokens_upper)
        total, _path, _ = G.wcet(g)
        deadline = math.ceil(total - 1e-9)
        if deadline > LIMITS["MAX_DEADLINE_S"]:
            raise TemplateRefusal("TEMPLATE_DEADLINE_INFEASIBLE",
                                  f"WCET {total:.3f}s at selection budget {selection_budget_s}s exceeds 300s")
        g["deadline_s"] = max(deadline, max(max(G.attempt_timeouts(n)) for n in g["nodes"]))
        v = validate(g)
        if not v["ok"]:  # pragma: no cover - guarded by the sweep test
            raise AssertionError(f"template {name} expanded to an invalid graph: {v}")
        return {"ok": True, "graph": g, "validation": v}
    except TemplateRefusal as r:
        return {"ok": False, "code": r.code, "detail": r.detail}


def _derive_bounds(g: dict, capacity: int, overhead: int) -> None:
    """Per-node capacity arithmetic under TOKENS_LE_UTF8_BYTES (an ASSUMPTION).

    For every node: system + input + framing*n_inputs + k*per_input + overhead + reserve <= capacity.
    Producers' max_output_bytes are lowered to the smallest per_input bound of any
    consumer so that consumer input bounds are never below producer output bounds.
    """
    nodes = G.nodes_by_id(g)
    framing = LIMITS["FRAMING_BYTES_PER_INPUT"]
    per_input: dict[str, int] = {}
    for nid, n in nodes.items():
        sys_b = SYSTEM_TEMPLATES[n["prompt"]["system_template"]]["bytes"]
        inputs = n["prompt"]["inputs"]
        k = sum(1 for i in inputs if i["ref"] != "$input")
        reserve = n["limits"]["max_output_tokens"]
        free = capacity - overhead - reserve - sys_b - g["input"]["input_bytes"] - framing * len(inputs)
        if free < 0:
            raise TemplateRefusal("TEMPLATE_BUDGET_INFEASIBLE",
                                  f"{nid}: assumed capacity {capacity} cannot hold request + reserve")
        if k:
            bound = min(free // k, LIMITS["MAX_OUTPUT_BYTES"])
            if bound < LIMITS["MIN_INPUT_BYTES"]:
                raise TemplateRefusal("TEMPLATE_BUDGET_INFEASIBLE",
                                      f"{nid}: derived per-input bound {bound} < {LIMITS['MIN_INPUT_BYTES']}")
            per_input[nid] = bound
    # producer output bound = min over consumers' per-input bounds
    for nid, n in nodes.items():
        consumers = [c for c, cn in nodes.items() if nid in G.data_deps(cn)]
        if consumers:
            out = min(per_input[c] for c in consumers)
            if out < n["limits"]["max_output_tokens"]:
                raise TemplateRefusal("TEMPLATE_BUDGET_INFEASIBLE",
                                      f"{nid}: output byte bound {out} < max_output_tokens (>=1 byte/token)")
            n["limits"]["max_output_bytes"] = out
    for nid, n in nodes.items():
        for fb in n["fallback"]:
            fb.pop("limits", None)
        bounded = []
        for inp in n["prompt"]["inputs"]:
            if inp["ref"] == "$input":
                inp["max_bytes"] = g["input"]["input_bytes"]
            else:
                inp["max_bytes"] = per_input[nid]
                bounded.append(inp["ref"])
        g["assumptions"].append({
            "node": nid, "kind": "CAPACITY", "capacity_tokens": capacity,
            "capacity_basis": "ASSUMED_FOR_EXPANSION", "overhead_tokens_upper": overhead,
            "tokenizer_bound": "TOKENS_LE_UTF8_BYTES",
            "system_template_bytes": SYSTEM_TEMPLATES[n["prompt"]["system_template"]]["bytes"],
            "input_bytes": g["input"]["input_bytes"], "framing_bytes_per_input": framing,
            "output_reserve_tokens": n["limits"]["max_output_tokens"],
            "bounded_inputs": bounded, "per_input_max_bytes": per_input.get(nid, 0),
            "revalidate": "AGAINST_SELECTED_OFFER"})


def fixture_params(name: str) -> dict:
    """Frozen parameters used for the shipped fully-expanded fixtures."""
    return {"envelope_ref": f"env_fixture_{name.lower()}", "input_bytes": 4096,
            "selection_budget_s": 10.0, "selection_budget_basis": "DECLARED", "tolerance_s": 1.0,
            "capacity_tokens": 32768, "overhead_tokens_upper": 256,
            "graph_id": f"g_fixture_{name.lower()}"}


def expand_fixture(name: str) -> dict:
    return copy.deepcopy(expand(name, **fixture_params(name)))
