"""Pure graph helpers shared by validation, commit resolution and templates.

Three separate relation kinds (correction 4):
  * DATA dependencies    — prompt.inputs[].ref "X.output"
  * CONTROL dependencies — `when` conditions (gate / node outcome / quorum)
  * PLACEMENT relations  — graph.placement[] DISTINCT_FOOTPRINT groups

Only DATA + CONTROL form the dependency DAG (cycles, width, depth, WCET).
Placement never implies ordering, so mutual peer distinctness (PANEL) cannot
create a cycle.
"""
from __future__ import annotations

from itertools import combinations
from typing import Iterable


def nodes_by_id(graph: dict) -> dict[str, dict]:
    return {n["id"]: n for n in graph.get("nodes", [])}


def ref_node(ref: str) -> str | None:
    """'X.output' -> 'X'; '$input' -> None."""
    return None if ref == "$input" else ref.split(".", 1)[0]


def gate_ref(ref: str) -> tuple[str, str]:
    node, kind = ref.split(".", 1)
    return node, kind


def condition_nodes(cond: dict | None) -> list[str]:
    if not cond:
        return []
    if "gate" in cond:
        return [gate_ref(cond["gate"])[0]]
    if "node" in cond:
        return [cond["node"]]
    return list(cond.get("of", []))


def data_deps(node: dict) -> list[str]:
    out = []
    for inp in node["prompt"]["inputs"]:
        n = ref_node(inp["ref"])
        if n is not None and n not in out:
            out.append(n)
    return out


def control_deps(node: dict) -> list[str]:
    return [n for n in condition_nodes(node.get("when")) if n]


def deps(node: dict) -> list[str]:
    out = data_deps(node)
    for n in control_deps(node):
        if n not in out:
            out.append(n)
    return out


def topo_order(graph: dict) -> list[str] | None:
    """Deterministic Kahn order (ties by declaration order); None if cyclic."""
    nodes = nodes_by_id(graph)
    order_index = {nid: i for i, nid in enumerate(nodes)}
    indeg = {nid: 0 for nid in nodes}
    children: dict[str, list[str]] = {nid: [] for nid in nodes}
    for nid, node in nodes.items():
        for d in deps(node):
            if d in nodes:
                indeg[nid] += 1
                children[d].append(nid)
    ready = sorted([n for n, k in indeg.items() if k == 0], key=order_index.get)
    out: list[str] = []
    while ready:
        cur = ready.pop(0)
        out.append(cur)
        for c in children[cur]:
            indeg[c] -= 1
            if indeg[c] == 0:
                ready.append(c)
                ready.sort(key=order_index.get)
    return out if len(out) == len(nodes) else None


def ancestors(graph: dict) -> dict[str, set[str]]:
    nodes = nodes_by_id(graph)
    order = topo_order(graph) or []
    anc: dict[str, set[str]] = {}
    for nid in order:
        s: set[str] = set()
        for d in deps(nodes[nid]):
            s.add(d)
            s |= anc.get(d, set())
        anc[nid] = s
    return anc


def max_width(graph: dict) -> int:
    """Largest antichain (mutually independent nodes). Exact brute force;
    only called after the node-count bound holds (<= 6 nodes -> <= 64 subsets)."""
    anc = ancestors(graph)
    ids = list(anc)
    best = 1 if ids else 0
    for k in range(len(ids), 1, -1):
        if k <= best:
            break
        for combo in combinations(ids, k):
            if all(a not in anc[b] and b not in anc[a] for a, b in combinations(combo, 2)):
                return k
    return best


def depth(graph: dict) -> int:
    nodes = nodes_by_id(graph)
    order = topo_order(graph) or []
    d: dict[str, int] = {}
    for nid in order:
        d[nid] = 1 + max((d[p] for p in deps(nodes[nid]) if p in d), default=0)
    return max(d.values(), default=0)


def consumers(graph: dict) -> dict[str, int]:
    counts: dict[str, int] = {}
    for node in graph.get("nodes", []):
        for n in data_deps(node):
            counts[n] = counts.get(n, 0) + 1
    return counts


def planned_attempts(node: dict) -> int:
    return 1 + int(node.get("retry", 0)) + len(node.get("fallback", []))


def attempt_timeouts(node: dict) -> list[int]:
    """Timeout of every planned attempt: primary, retries (same timeout), fallbacks."""
    out = [node["timeout_s"]] * (1 + int(node.get("retry", 0)))
    for fb in node.get("fallback", []):
        out.append(fb.get("timeout_s", node["timeout_s"]))
    return out


def wcet(graph: dict, selection_budget_s: float | None = None, tolerance_s: float | None = None
         ) -> tuple[float, list[str], dict[str, float]]:
    """Worst-case execution time over ALL planned attempts.

    attempt cost = selection_budget_s (enforced) + timeout_s + tolerance_s.
    `when`-gated nodes still count (worst case assumes they run). Parallel
    siblings contribute through the longest path, not a sum.
    Returns (wcet_s, critical_path, per_node_cost).
    """
    timing = graph["timing"]
    sb = timing["selection_budget_s"] if selection_budget_s is None else selection_budget_s
    tol = timing["tolerance_s"] if tolerance_s is None else tolerance_s
    nodes = nodes_by_id(graph)
    cost = {nid: sum(sb + t + tol for t in attempt_timeouts(n)) for nid, n in nodes.items()}
    order = topo_order(graph) or []
    best: dict[str, float] = {}
    prev: dict[str, str | None] = {}
    for nid in order:
        parents = [p for p in deps(nodes[nid]) if p in best]
        if parents:
            p = max(parents, key=lambda x: (best[x], -order.index(x)))
            best[nid], prev[nid] = best[p] + cost[nid], p
        else:
            best[nid], prev[nid] = cost[nid], None
    if not best:
        return 0.0, [], cost
    end = max(order, key=lambda x: (best[x], -order.index(x)))
    path = [end]
    while prev[path[-1]] is not None:
        path.append(prev[path[-1]])  # type: ignore[arg-type]
    return best[end], list(reversed(path)), cost


# --------------------------------------------------------------------------
# Condition evaluation (pure). State:
#   outcomes: {node: COMPLETED|FAILED|SKIPPED|NOT_RUN}
#   gates:    {"X.kind": outcome}
# --------------------------------------------------------------------------
def node_complete(node_id: str, outcomes: dict, gates: dict) -> bool:
    if outcomes.get(node_id) != "COMPLETED":
        return False
    g = gates.get(f"{node_id}.completed_v1")
    return g in (None, "COMPLETE")


def evaluate(cond: dict | None, outcomes: dict, gates: dict) -> bool:
    if cond is None:
        return True
    if "gate" in cond:
        return gates.get(cond["gate"]) in cond["in"]
    if "node" in cond:
        return outcomes.get(cond["node"]) in cond["outcome_in"]
    return sum(1 for n in cond["of"] if node_complete(n, outcomes, gates)) >= cond["min_complete"]


def iter_conditions(graph: dict) -> Iterable[tuple[str, dict]]:
    for n in graph.get("nodes", []):
        if n.get("when"):
            yield f"nodes.{n['id']}.when", n["when"]
    res = graph.get("result", {})
    for i, rule in enumerate(res.get("bases", [])):
        if rule.get("when"):
            yield f"result.bases[{i}].when", rule["when"]
    for i, ann in enumerate(res.get("annotations", [])):
        if ann.get("when"):
            yield f"result.annotations[{i}].when", ann["when"]
