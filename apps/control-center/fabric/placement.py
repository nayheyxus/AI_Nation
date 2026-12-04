"""Placement relations: physical-footprint distinctness (correction 4). Pure.

A footprint is the set of PHYSICAL machines an attempt occupies: {"MSI"} for a
node-local engine, {"X1","DESKTOP","MSI","MAC"} for an SB-DIST session. Two
footprints are distinct iff both are known and disjoint. Unknown (None/empty)
footprints can never be proven distinct, so a DISTINCT_FOOTPRINT relation
fails closed (FOOTPRINT_UNKNOWN).

Placement is not a dependency: peers are placed in a deterministic order
(declaration order of ready nodes) and each placement is checked against the
footprints ALREADY chosen for the other members. For a node with several
attempts (retry/fallback, including same-node fallback), the member's current
footprint is that of its LATEST attempt; the node never conflicts with itself.
"""
from __future__ import annotations


def normalize(footprint) -> frozenset | None:
    if not isinstance(footprint, (list, tuple, set, frozenset)) or not footprint:
        return None
    if not all(isinstance(x, str) and x for x in footprint):
        return None
    return frozenset(footprint)


def distinct(a, b) -> bool | None:
    fa, fb = normalize(a), normalize(b)
    if fa is None or fb is None:
        return None
    return fa.isdisjoint(fb)


def relations_for(graph: dict, node_id: str) -> list[list[str]]:
    return [list(r["nodes"]) for r in graph.get("placement", [])
            if r["relation"] == "DISTINCT_FOOTPRINT" and node_id in r["nodes"]]


def check(graph: dict, node_id: str, candidate_footprint, current_footprints: dict) -> dict:
    """current_footprints: {node_id: footprint of that node's latest attempt}."""
    peers = sorted({m for rel in relations_for(graph, node_id) for m in rel if m != node_id})
    if not peers:
        return {"ok": True, "code": None, "conflicts": []}
    if normalize(candidate_footprint) is None:
        return {"ok": False, "code": "FOOTPRINT_UNKNOWN", "conflicts": []}
    conflicts, unknown = [], []
    for p in peers:
        if p not in current_footprints:
            continue          # peer not placed yet; it will be checked against us
        d = distinct(candidate_footprint, current_footprints[p])
        if d is None:
            unknown.append(p)
        elif d is False:
            conflicts.append(p)
    if unknown:
        return {"ok": False, "code": "FOOTPRINT_UNKNOWN", "conflicts": unknown}
    if conflicts:
        return {"ok": False, "code": "PLACEMENT_NOT_DISTINCT", "conflicts": conflicts}
    return {"ok": True, "code": None, "conflicts": []}


def placement_order(graph: dict, ready: list[str]) -> list[str]:
    order = [n["id"] for n in graph["nodes"]]
    return sorted(ready, key=order.index)
