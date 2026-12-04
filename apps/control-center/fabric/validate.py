"""Deterministic, pure static validation of sb.graph/v1.

Checks run in CHECK_ORDER; the first failing check determines the refusal
code, so every invalid fixture maps to exactly one code. Validation never
looks at offers, clocks, files or the network.
"""
from __future__ import annotations

from fabric import graph as G
from fabric.contracts import GATES, GRAPH_SCHEMA, IDENTITY_STRENGTH, LIMITS, ROLES
from fabric.prompts import SYSTEM_TEMPLATES
from fabric.schema import first_error

EPS = 1e-9


class Refusal(Exception):
    def __init__(self, code: str, detail: str):
        super().__init__(code, detail)
        self.code, self.detail = code, detail


def _fail(code: str, detail: str) -> None:
    raise Refusal(code, detail)


# ---------------------------------------------------------------- checks ---
def check_schema(g: dict) -> None:
    err = first_error(g, GRAPH_SCHEMA)
    if err:
        _fail("GRAPH_SCHEMA_INVALID", err)
    for n in g["nodes"]:
        for inp in n["prompt"]["inputs"]:
            want = "TRUSTED" if inp["ref"] == "$input" else "UNTRUSTED"
            if inp["trust"] != want:
                _fail("GRAPH_SCHEMA_INVALID", f"nodes.{n['id']}: input {inp['ref']} must be {want}")
        kinds = [x["kind"] for x in n["gates"]]
        if len(kinds) != len(set(kinds)):
            _fail("GRAPH_SCHEMA_INVALID", f"nodes.{n['id']}: duplicate gate kind")
        refs = [i["ref"] for i in n["prompt"]["inputs"]]
        if len(refs) != len(set(refs)):
            _fail("GRAPH_SCHEMA_INVALID", f"nodes.{n['id']}: duplicate input ref")


def check_ids(g: dict) -> None:
    ids = [n["id"] for n in g["nodes"]]
    dup = sorted({i for i in ids if ids.count(i) > 1})
    if dup:
        _fail("GRAPH_DUPLICATE_ID", f"duplicate node ids {dup}")


def check_refs(g: dict) -> None:
    nodes = G.nodes_by_id(g)

    def need(nid: str, where: str) -> None:
        if nid not in nodes:
            _fail("GRAPH_BAD_REF", f"{where}: no node {nid!r}")

    for n in g["nodes"]:
        for inp in n["prompt"]["inputs"]:
            ref = G.ref_node(inp["ref"])
            if ref is not None:
                need(ref, f"nodes.{n['id']}.inputs")
        input_refs = {i["ref"] for i in n["prompt"]["inputs"]}
        for gate in n["gates"]:
            p = gate["params"]
            if "against" in p and p["against"] not in input_refs:
                _fail("GRAPH_BAD_REF", f"nodes.{n['id']}.gates.{gate['kind']}: against {p['against']} is not a data input")
            if "issues_from" in p and f"{p['issues_from']}.output" not in input_refs:
                _fail("GRAPH_BAD_REF", f"nodes.{n['id']}.gates.{gate['kind']}: issues_from {p['issues_from']} is not a data input")
    for where, cond in G.iter_conditions(g):
        for nid in G.condition_nodes(cond):
            need(nid, where)
    for i, rel in enumerate(g["placement"]):
        for nid in rel["nodes"]:
            need(nid, f"placement[{i}]")
    res = g["result"]
    for nid in res["prefer"] + res["partial_ok"]:
        need(nid, "result")
    for rule in res["bases"]:
        need(rule["commit"], "result.bases")
    for ann in res.get("annotations", []):
        need(ann["from"], "result.annotations")


def check_cycle(g: dict) -> None:
    for n in g["nodes"]:
        if n["id"] in G.deps(n):
            _fail("GRAPH_CYCLE", f"{n['id']} depends on itself")
    if G.topo_order(g) is None:
        _fail("GRAPH_CYCLE", "data+control dependencies are cyclic")


def check_placement(g: dict) -> None:
    for i, rel in enumerate(g["placement"]):
        members = rel["nodes"]
        if len(members) < 2:
            _fail("GRAPH_BAD_PLACEMENT", f"placement[{i}] needs >= 2 nodes")
        if len(set(members)) != len(members):
            _fail("GRAPH_BAD_PLACEMENT", f"placement[{i}] repeats a node")


def check_size(g: dict) -> None:
    if len(g["nodes"]) > LIMITS["MAX_NODES"]:
        _fail("GRAPH_TOO_LARGE", f"{len(g['nodes'])} nodes > {LIMITS['MAX_NODES']}")


def check_limits(g: dict) -> None:
    for n in g["nodes"]:
        if n["retry"] > LIMITS["MAX_RETRY"]:
            _fail("GRAPH_LIMIT", f"{n['id']}: retry {n['retry']} > {LIMITS['MAX_RETRY']}")
        if len(n["fallback"]) > LIMITS["MAX_FALLBACKS"]:
            _fail("GRAPH_LIMIT", f"{n['id']}: {len(n['fallback'])} fallbacks > {LIMITS['MAX_FALLBACKS']}")
        for lim in [n["limits"]] + [fb["limits"] for fb in n["fallback"] if "limits" in fb]:
            if lim["max_wire_bytes"] < lim["max_output_bytes"]:
                _fail("GRAPH_LIMIT", f"{n['id']}: max_wire_bytes < max_output_bytes")
        for t in G.attempt_timeouts(n):
            if t > g["deadline_s"]:
                _fail("GRAPH_LIMIT", f"{n['id']}: an attempt timeout exceeds deadline_s")


def check_attempts(g: dict) -> None:
    total = sum(G.planned_attempts(n) for n in g["nodes"])
    if total > LIMITS["MAX_ATTEMPTS"]:
        _fail("GRAPH_AMPLIFICATION", f"{total} planned attempts > {LIMITS['MAX_ATTEMPTS']}")


def check_width(g: dict) -> None:
    w = G.max_width(g)
    if w > LIMITS["MAX_WIDTH"]:
        _fail("GRAPH_WIDTH", f"{w} mutually independent nodes > {LIMITS['MAX_WIDTH']}")


def check_fanout(g: dict) -> None:
    for nid, c in G.consumers(g).items():
        if c > LIMITS["MAX_CONSUMERS"]:
            _fail("GRAPH_FANOUT", f"{nid}.output has {c} consumers > {LIMITS['MAX_CONSUMERS']}")


def check_depth(g: dict) -> None:
    d = G.depth(g)
    if d > LIMITS["MAX_DEPTH"]:
        _fail("GRAPH_DEPTH", f"depth {d} > {LIMITS['MAX_DEPTH']}")


def check_registry(g: dict) -> None:
    for n in g["nodes"]:
        roles = [n["select"]["role"]] + [fb["select"]["role"] for fb in n["fallback"]]
        for r in roles:
            if r not in ROLES:
                _fail("GRAPH_UNKNOWN_ROLE", f"{n['id']}: role {r}")
        if n["prompt"]["system_template"] not in SYSTEM_TEMPLATES:
            _fail("GRAPH_UNKNOWN_TEMPLATE", f"{n['id']}: {n['prompt']['system_template']}")
        for gate in n["gates"]:
            reg = GATES.get(gate["kind"])
            if reg is None:
                _fail("GRAPH_UNKNOWN_GATE", f"{n['id']}: {gate['kind']}")
            if reg["class"] != gate["class"]:
                _fail("GRAPH_GATE_CLASS", f"{n['id']}: {gate['kind']} is {reg['class']}")
            p = gate["params"]
            need = {"completed_v1": set(), "grounded_issues_v1": {"against", "max_issues"},
                    "verified_revision_v1": {"issues_from", "preserve_requirements"}}[gate["kind"]]
            if set(p) != need:
                _fail("GRAPH_SCHEMA_INVALID", f"{n['id']}: {gate['kind']} params must be {sorted(need)}")


def check_when(g: dict) -> None:
    nodes = G.nodes_by_id(g)
    for where, cond in G.iter_conditions(g):
        if "gate" in cond:
            nid, kind = G.gate_ref(cond["gate"])
            if kind not in {x["kind"] for x in nodes[nid]["gates"]}:
                _fail("GRAPH_BAD_WHEN", f"{where}: {nid} has no gate {kind}")
            bad = set(cond["in"]) - set(GATES[kind]["outcomes"])
            if bad:
                _fail("GRAPH_BAD_WHEN", f"{where}: {sorted(bad)} not outcomes of {kind}")
        if "min_complete" in cond and cond["min_complete"] > len(cond["of"]):
            _fail("GRAPH_BAD_WHEN", f"{where}: min_complete exceeds members")


def check_input_bounds(g: dict) -> None:
    nodes = G.nodes_by_id(g)
    for n in g["nodes"]:
        for inp in n["prompt"]["inputs"]:
            src = G.ref_node(inp["ref"])
            if src is None:
                if inp["max_bytes"] < g["input"]["input_bytes"]:
                    _fail("GRAPH_INPUT_BOUND_MISMATCH", f"{n['id']}: $input max_bytes < input_bytes")
                continue
            p = nodes[src]
            prod = max([p["limits"]["max_output_bytes"]] +
                       [fb["limits"]["max_output_bytes"] for fb in p["fallback"] if "limits" in fb])
            if inp["max_bytes"] < prod:
                _fail("GRAPH_INPUT_BOUND_MISMATCH",
                      f"{n['id']}: input {inp['ref']} max_bytes {inp['max_bytes']} < producer max_output_bytes {prod}")


def check_missing_policy(g: dict) -> None:
    for n in g["nodes"]:
        for inp in n["prompt"]["inputs"]:
            if inp["ref"] != "$input" and "on_missing" not in inp:
                _fail("GRAPH_MISSING_POLICY", f"{n['id']}: input {inp['ref']} lacks on_missing")


def _stricter_or_equal(key: str, primary, fallback) -> bool:
    if key == "min_context_tokens":
        return fallback >= primary
    if key == "require_identity":
        return IDENTITY_STRENGTH.index(fallback) >= IDENTITY_STRENGTH.index(primary)
    return fallback == primary


def check_fallback(g: dict) -> None:
    for n in g["nodes"]:
        for fb in n["fallback"]:
            if fb["select"]["role"] != n["select"]["role"]:
                _fail("GRAPH_FALLBACK_WIDENS", f"{n['id']}: fallback changes role")
            pc, fc = n["select"]["constraints"], fb["select"]["constraints"]
            for key, val in pc.items():
                if key not in fc or not _stricter_or_equal(key, val, fc[key]):
                    _fail("GRAPH_FALLBACK_WIDENS", f"{n['id']}: fallback relaxes {key}")
            for key, val in fb.get("limits", {}).items():
                if val > n["limits"][key]:
                    _fail("GRAPH_FALLBACK_WIDENS", f"{n['id']}: fallback raises {key}")


def check_stream(g: dict) -> None:
    streamed = [n for n in g["nodes"] if n["stream"]]
    if len(streamed) > 1:
        _fail("GRAPH_MULTI_STREAM", f"{[n['id'] for n in streamed]} all stream")
    for n in streamed:
        if g["result"]["prefer"][0] != n["id"]:
            _fail("STREAM_ON_DISCARDABLE_NODE", f"{n['id']}: a higher-preference node may supersede it")
        if any(x["class"] == "DISCARD" for x in n["gates"]):
            _fail("STREAM_ON_DISCARDABLE_NODE", f"{n['id']}: carries a discarding gate")


def check_commit(g: dict) -> None:
    res = g["result"]
    if not set(res["partial_ok"]) <= set(res["prefer"]):
        _fail("GRAPH_COMMIT_UNDEFINED", "partial_ok must be a subset of prefer")
    for rule in res["bases"]:
        if rule["commit"] not in res["prefer"]:
            _fail("GRAPH_COMMIT_UNDEFINED", f"basis rule for {rule['commit']} which is not in prefer")
    for nid in res["prefer"]:
        if not any(r["commit"] == nid and "when" not in r for r in res["bases"]):
            _fail("GRAPH_COMMIT_UNDEFINED", f"no catch-all basis rule for prefer node {nid}")


def check_assumptions(g: dict) -> None:
    nodes = G.nodes_by_id(g)
    seen = set()
    for a in g.get("assumptions", []):
        nid = a["node"]
        if nid not in nodes:
            _fail("GRAPH_BAD_REF", f"assumption for unknown node {nid}")
        if nid in seen:
            _fail("GRAPH_ASSUMPTION_INVALID", f"two assumptions for {nid}")
        seen.add(nid)
        n = nodes[nid]
        tmpl = SYSTEM_TEMPLATES[n["prompt"]["system_template"]]
        if a["system_template_bytes"] != tmpl["bytes"]:
            _fail("GRAPH_ASSUMPTION_INVALID", f"{nid}: system_template_bytes != registry")
        if a["input_bytes"] != g["input"]["input_bytes"]:
            _fail("GRAPH_ASSUMPTION_INVALID", f"{nid}: input_bytes != graph input_bytes")
        if a["framing_bytes_per_input"] < LIMITS["FRAMING_BYTES_PER_INPUT"]:
            _fail("GRAPH_ASSUMPTION_INVALID", f"{nid}: framing below renderer contract")
        reserves = [n["limits"]["max_output_tokens"]] + [fb["limits"]["max_output_tokens"]
                                                         for fb in n["fallback"] if "limits" in fb]
        if a["output_reserve_tokens"] != n["limits"]["max_output_tokens"] or max(reserves) > a["output_reserve_tokens"]:
            _fail("GRAPH_ASSUMPTION_INVALID", f"{nid}: output_reserve_tokens != max_output_tokens")
        by_ref = {i["ref"]: i for i in n["prompt"]["inputs"]}
        for ref in a["bounded_inputs"]:
            if ref == "$input" or ref not in by_ref:
                _fail("GRAPH_ASSUMPTION_INVALID", f"{nid}: bounded input {ref} is not a node-output input")
            if by_ref[ref]["max_bytes"] != a["per_input_max_bytes"]:
                _fail("GRAPH_ASSUMPTION_INVALID", f"{nid}: {ref} max_bytes != per_input_max_bytes")
        upper = (a["system_template_bytes"] + a["input_bytes"]
                 + a["framing_bytes_per_input"] * len(n["prompt"]["inputs"])
                 + a["per_input_max_bytes"] * len(a["bounded_inputs"])
                 + a["overhead_tokens_upper"] + a["output_reserve_tokens"])
        if upper > a["capacity_tokens"]:
            _fail("GRAPH_ASSUMPTION_INVALID", f"{nid}: assumed upper bound {upper} > assumed capacity {a['capacity_tokens']}")


def check_deadline(g: dict) -> None:
    total, path, _ = G.wcet(g)
    if total > g["deadline_s"] + EPS:
        _fail("GRAPH_DEADLINE_INFEASIBLE", f"WCET {total:.3f}s over path {path} > deadline {g['deadline_s']}s")


CHECK_ORDER = (
    ("schema", check_schema),
    ("ids", check_ids),
    ("refs", check_refs),
    ("cycle", check_cycle),
    ("placement", check_placement),
    ("size", check_size),
    ("limits", check_limits),
    ("attempts", check_attempts),
    ("width", check_width),
    ("fanout", check_fanout),
    ("depth", check_depth),
    ("registry", check_registry),
    ("when", check_when),
    ("input_bounds", check_input_bounds),
    ("missing_policy", check_missing_policy),
    ("fallback", check_fallback),
    ("stream", check_stream),
    ("commit", check_commit),
    ("assumptions", check_assumptions),
    ("deadline", check_deadline),
)


def validate(g) -> dict:
    """Return {"ok", "code", "check", "detail", "wcet_s", "critical_path", "planned_attempts"}."""
    for name, fn in CHECK_ORDER:
        try:
            fn(g)
        except Refusal as r:
            return {"ok": False, "code": r.code, "check": name, "detail": r.detail,
                    "wcet_s": None, "critical_path": None, "planned_attempts": None}
    total, path, _ = G.wcet(g)
    return {"ok": True, "code": None, "check": None, "detail": "",
            "wcet_s": total, "critical_path": path,
            "planned_attempts": sum(G.planned_attempts(n) for n in g["nodes"])}
