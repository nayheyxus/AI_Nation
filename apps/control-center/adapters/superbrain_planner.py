"""SUPERBRAIN — elastic participant / placement planner.

Normative design: superbrain/ELASTIC.md (§ "Elastic Superbrain"). The proven
four-machine profile in superbrain.json / superbrain-models.json remains the
authority for LIVE switching; this module answers a different, larger
question deterministically and WITHOUT touching any hardware:

    given a model's requirements and the nodes that happen to be eligible
    right now, WHICH subset should run it, HOW should its layers split, and
    is that even feasible — with the arithmetic shown, never asserted.

Design commitments (all tested in tests/test_superbrain_planner.py):

- A model describes REQUIREMENTS and PREFERENCES, never a hard-coded fleet.
  One suitable node is a valid topology if the model fits it; N nodes are
  valid for future arbitrary N.
- Feasibility is arithmetic on typed facts: a placement is never called safe
  unless every selected node's assigned weight bytes fit its usable budget
  and the aggregate covers the model.
- More nodes is NOT automatically better. Among feasible plans the planner
  prefers the FEWEST participants (network hops cost latency), breaking ties
  by best aggregate decode — and it will drop a node that only drags the set
  down.
- Explicit exclusions / allow-lists are first-class ("without MAC", "only
  X1 + MSI"), for both testing and ordinary users.
- Refusals are evidence: the reason, the shortfall, and the facts that
  produced it. Nothing is hidden behind a boolean.
- Known-good manual splits are HINTS/calibration, never mandatory topology.

This module never opens a socket, spawns a process, or mutates the live
profile. It plans; the existing switch machinery executes.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

FLEET_PATH_ENV = "CC_SUPERBRAIN_FLEET_PATH"

# Per-node fixed overhead the planner reserves before weights (KV cache floor,
# runtime context). Deliberately conservative and explicit.
DEFAULT_NODE_OVERHEAD_BYTES = 512 * 1024 * 1024


# ---------------------------------------------------------------------------
# Fleet facts
# ---------------------------------------------------------------------------

def fleet_path() -> Path:
    override = os.environ.get(FLEET_PATH_ENV)
    if override:
        return Path(override)
    import cc_config
    return cc_config.CONTROL_CENTER_DIR / "superbrain-fleet.json"


def load_fleet() -> tuple[list[dict[str, Any]], str | None]:
    try:
        loaded = json.loads(fleet_path().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        return [], f"fleet facts unreadable: {exc}"
    nodes = [n for n in (loaded.get("nodes") or []) if isinstance(n, dict)]
    return nodes, None


def node_fact(node: dict[str, Any]) -> dict[str, Any]:
    """Normalize a raw fleet entry into the planner's typed fact, applying
    the *_default availability fields. A live prober can hand these same
    fields explicitly to override the defaults."""
    return {
        "id": node["id"],
        "policy_evidence": node.get("policy_evidence"),
        "display": node.get("display", node["id"]),
        "backend": str(node.get("backend", "")).upper(),
        "rpc_capable": bool(node.get("rpc_capable")),
        "coordinator_capable": bool(node.get("coordinator_capable")),
        "superbrain_compatible": bool(node.get("superbrain_compatible")),
        "device_memory_bytes": int(node.get("device_memory_bytes") or 0),
        "usable_weight_bytes": int(node.get("usable_weight_bytes") or 0),
        "overhead_bytes": int(node.get("overhead_bytes")
                              or DEFAULT_NODE_OVERHEAD_BYTES),
        # Memory-tier facts (2C). unified = GPU shares system RAM (X1 iGPU,
        # Mac). system_ram_bytes / cpu_offload_* describe how much weight this
        # node could hold in HOST RAM if the operator accepts the penalty.
        "unified": bool(node.get("unified")),
        "system_ram_bytes": int(node.get("system_ram_bytes") or 0),
        "cpu_offload_eligible": bool(node.get("cpu_offload_eligible")),
        "cpu_offload_usable_bytes": int(node.get("cpu_offload_usable_bytes") or 0),
        "decode_tok_s": float(node.get("decode_tok_s") or 0.0),
        "prompt_tok_s": float(node.get("prompt_tok_s") or 0.0),
        "ttft_ms": (float(node["ttft_ms"]) if node.get("ttft_ms") is not None
                    else None),
        "runtime_build": node.get("runtime_build"),
        "available": bool(node.get("available", node.get("available_default",
                                                         True))),
        "busy": bool(node.get("busy", node.get("busy_default", False))),
        "rpc_host": node.get("rpc_host"),
        "rpc_port": node.get("rpc_port"),
    }


def _effective_budget(fact: dict[str, Any]) -> int:
    """Bytes of model weight this node may actually hold."""
    return max(0, fact["usable_weight_bytes"] - fact["overhead_bytes"])


# ---------------------------------------------------------------------------
# Model requirements
# ---------------------------------------------------------------------------

def requirements_from_entry(entry: dict[str, Any]) -> dict[str, Any]:
    """Derive planner requirements from a superbrain-models.json catalog
    entry, honoring an explicit `requirements` block when present and
    deriving sensibly otherwise. Never invents a fit the bytes don't support."""
    override = entry.get("requirements") if isinstance(
        entry.get("requirements"), dict) else {}
    layer_count = int(override.get("layer_count")
                      or entry.get("layer_count") or 0)
    total_bytes = int(override.get("bytes") or entry.get("bytes") or 0)
    known_good = list(entry.get("required_minds") or [])
    hints: dict[str, str] = {}
    # the canonical known-good split is a HINT keyed by its exact node set
    if known_good and entry.get("tensor_split"):
        hints[_hint_key(known_good)] = str(entry["tensor_split"])
    for key, split in (override.get("placement_hints") or {}).items():
        hints[key] = str(split)
    req = {
        "model_id": entry.get("id"),
        "display": entry.get("display", entry.get("id")),
        "layer_count": layer_count,
        "total_weight_bytes": total_bytes,
        "context": int(override.get("context") or entry.get("context") or 0),
        "compatible_backends": [b.upper() for b in (
            override.get("compatible_backends")
            or ["VULKAN", "CUDA", "METAL"])],
        "required_features": list(override.get("required_features") or []),
        "min_participants": int(override.get("min_participants") or 1),
        "max_useful_participants": int(
            override.get("max_useful_participants") or 0) or None,
        "placement_hints": hints,
        "known_good_minds": known_good,
    }
    return req


def _hint_key(node_ids: list[str]) -> str:
    return "+".join(sorted(node_ids))


def _bytes_per_layer(req: dict[str, Any]) -> float:
    layers = req["layer_count"]
    if layers <= 0 or req["total_weight_bytes"] <= 0:
        return 0.0
    return req["total_weight_bytes"] / layers


def split_share_bytes(tensor_split: str, total_weight_bytes: int) -> list[int]:
    """llama.cpp `--tensor-split` is PROPORTIONS, not an absolute layer
    count. Share i is allocated `share_i / sum(shares)` of the GGUF.

    The planner therefore emits integer layer counts that SUM TO
    `layer_count`, so the same string is both a layer assignment and a
    matching proportion. A historical hint like `12,8,5` (sum 25, not 40)
    is a different proportion — Desktop gets 12/25 ≈ 48% of the weights,
    which is why a 22 GB 35B model produced a ~10.52 GB RPC0 buffer.
    """
    parts = [p.strip() for p in str(tensor_split or "").split(",") if p.strip()]
    shares = [float(p) for p in parts]
    total_shares = sum(shares)
    if total_shares <= 0 or total_weight_bytes <= 0:
        return [0] * len(shares)
    return [int(round(total_weight_bytes * s / total_shares)) for s in shares]


# ---------------------------------------------------------------------------
# Eligibility
# ---------------------------------------------------------------------------

def eligible_nodes(facts: list[dict[str, Any]], req: dict[str, Any], *,
                   only: list[str] | None = None,
                   exclude: list[str] | None = None,
                   ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Split facts into (eligible, rejected-with-reason) for this model and
    the operator's explicit allow/deny lists."""
    only_set = {n.upper() for n in only} if only else None
    exclude_set = {n.upper() for n in (exclude or [])}
    compatible = set(req["compatible_backends"])
    eligible, rejected = [], []
    for fact in facts:
        import companion_control_policy as CCP
        evidence = fact.get('policy_evidence') or {}
        projection = CCP.project_desired_document(evidence.get('document'),
            expected_node_id=fact.get('id'), required_service_ids=('rpc', 'engine'),
            load_error=evidence.get('load_error'))
        if not CCP.admission_allowed(projection):
            rejected.append({'id': fact.get('id'), 'reason': CCP.deny_admission_reason(projection)})
            continue
        reason = None
        if only_set is not None and fact["id"].upper() not in only_set:
            reason = "excluded by explicit allow-list"
        elif fact["id"].upper() in exclude_set:
            reason = "excluded by operator"
        elif not fact["superbrain_compatible"]:
            reason = "not Superbrain-compatible"
        elif not fact["available"]:
            reason = "unavailable"
        elif fact["busy"]:
            owner = fact.get("busy_owner")
            reason = (f"busy / reserved ({owner})" if owner
                      else "busy / reserved")
        elif fact["backend"] not in compatible:
            reason = (f"backend {fact['backend']} not in model's compatible "
                      f"set {sorted(compatible)}")
        elif _effective_budget(fact) <= 0:
            reason = "no usable weight budget after overhead"
        if reason is None:
            eligible.append(fact)
        else:
            row = {"id": fact["id"], "reason": reason,
                   "backend": fact["backend"],
                   "usable_weight_bytes": fact["usable_weight_bytes"]}
            if fact.get("busy_owner") and fact["busy"]:
                row["busy_owner"] = fact["busy_owner"]
            rejected.append(row)
    return eligible, rejected


# ---------------------------------------------------------------------------
# Layer assignment — proportional to budget, integer, every node ≥ 1 layer
# ---------------------------------------------------------------------------

def _planning_budget(fact: dict[str, Any], allow_offload: bool) -> int:
    """Bytes of weight a node may hold for PLACEMENT. GPU budget always;
    plus host-RAM offload budget only when offload is allowed and the node
    is offload-eligible (2C)."""
    budget = _effective_budget(fact)
    if allow_offload and fact.get("cpu_offload_eligible"):
        budget += fact.get("cpu_offload_usable_bytes", 0)
    return budget


def assign_layers(nodes: list[dict[str, Any]], req: dict[str, Any], *,
                  allow_offload: bool = False) -> dict[str, Any] | None:
    """Distribute layer_count across `nodes` proportional to each node's
    planning budget, as INTEGER layers summing exactly to layer_count, with
    every node holding at least one layer and no node exceeding its budget.
    Returns a placement dict, or None if it cannot fit."""
    layers = req["layer_count"]
    per_layer = _bytes_per_layer(req)
    if layers <= 0 or per_layer <= 0 or not nodes:
        return None
    if len(nodes) > layers:
        return None                       # cannot give every node ≥1 layer

    budgets = [_planning_budget(n, allow_offload) for n in nodes]
    caps = [min(layers, int(b // per_layer)) for b in budgets]
    if sum(caps) < layers or any(c < 1 for c in caps):
        return None                       # aggregate cannot hold the model

    total_budget = sum(budgets)
    # ideal proportional share, then integer allocation honoring caps
    alloc = [1] * len(nodes)              # floor of one layer each
    remaining = layers - len(nodes)
    if remaining < 0:
        return None
    # largest-remainder apportionment on the leftover layers, capped
    ideals = [(budgets[i] / total_budget) * layers - 1 for i in range(len(nodes))]
    order = sorted(range(len(nodes)),
                   key=lambda i: (-ideals[i], nodes[i]["id"]))
    while remaining > 0:
        progressed = False
        for i in order:
            if remaining == 0:
                break
            if alloc[i] < caps[i]:
                alloc[i] += 1
                remaining -= 1
                progressed = True
        if not progressed:
            return None                   # caps block full assignment
    assigned_bytes = [round(a * per_layer) for a in alloc]
    return {
        "nodes": [n["id"] for n in nodes],
        "layers": {n["id"]: alloc[i] for i, n in enumerate(nodes)},
        "assigned_bytes": {n["id"]: assigned_bytes[i]
                           for i, n in enumerate(nodes)},
        "budget_bytes": {n["id"]: budgets[i] for i, n in enumerate(nodes)},
        "headroom_bytes": {n["id"]: budgets[i] - assigned_bytes[i]
                           for i, n in enumerate(nodes)},
    }


# ---------------------------------------------------------------------------
# Split ordering — RPC minds first (in a stable order), local device last
# ---------------------------------------------------------------------------

def _order_for_split(nodes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The coordinator expects tensor_split as RPC devices in order then the
    single local device last. The coordinator-capable node is the local one;
    if several are coordinator-capable the deterministic pick is the first by
    id. Everything else is an RPC participant, ordered by id for stability."""
    coord = [n for n in nodes if n["coordinator_capable"]]
    local = min(coord, key=lambda n: n["id"]) if coord else \
        min(nodes, key=lambda n: n["id"])
    rpc = sorted((n for n in nodes if n["id"] != local["id"]),
                 key=lambda n: n["id"])
    return rpc + [local]


def tensor_split_for(nodes: list[dict[str, Any]],
                     placement: dict[str, Any]) -> tuple[str, list[str]]:
    """Render the layer allocation as the coordinator's tensor_split string,
    in RPC-then-local order. Returns (split, ordered_node_ids).

    Shares are integer layer counts that sum to layer_count. llama.cpp
    interprets `--tensor-split` as proportions, so summing to layer_count
    makes share i both "this many layers" and "this fraction of the GGUF".
    """
    ordered = _order_for_split(nodes)
    shares = [placement["layers"][n["id"]] for n in ordered]
    return ",".join(str(s) for s in shares), [n["id"] for n in ordered]


# ---------------------------------------------------------------------------
# Candidate subset generation and selection
# ---------------------------------------------------------------------------

def _subsets(nodes: list[dict[str, Any]], lo: int, hi: int):
    from itertools import combinations
    for size in range(lo, hi + 1):
        for combo in combinations(nodes, size):
            yield list(combo)


# Performance-aware selection policies (2D). Feasibility stays deterministic
# and memory-only; policy only re-orders already-feasible candidates using
# measured evidence. No opaque "AI chooses".
POLICIES = ("MIN_NODES", "FASTEST_OBSERVED", "LOWEST_TTFT", "MAX_HEADROOM",
            "KNOWN_GOOD_FIRST")


def _tie(nodes: list[dict[str, Any]]) -> str:
    return "+".join(sorted(n["id"] for n in nodes))


def _plan_score(nodes: list[dict[str, Any]], placement: dict[str, Any], *,
                policy: str = "MIN_NODES",
                known_good_key: str | None = None) -> tuple:
    """Lower is better. Every policy keeps the same deterministic tie-breakers
    after its primary key, so a ranking is reproducible and inspectable."""
    count = len(nodes)
    agg_decode = round(sum(n["decode_tok_s"] for n in nodes), 3)
    min_headroom = min(placement["headroom_bytes"].values())
    ttfts = [n["ttft_ms"] for n in nodes if n.get("ttft_ms") is not None]
    max_ttft = max(ttfts) if ttfts else float("inf")
    tie = _tie(nodes)
    if policy == "FASTEST_OBSERVED":
        return (-agg_decode, count, -min_headroom, tie)
    if policy == "LOWEST_TTFT":
        return (max_ttft, count, -agg_decode, tie)
    if policy == "MAX_HEADROOM":
        return (-min_headroom, count, -agg_decode, tie)
    if policy == "KNOWN_GOOD_FIRST":
        is_known = 0 if (known_good_key and tie == known_good_key) else 1
        return (is_known, count, -agg_decode, -min_headroom, tie)
    # MIN_NODES (default): fewest participants, then fastest, then headroom
    return (count, -agg_decode, -min_headroom, tie)


def _node_tier(fact: dict[str, Any], assigned_bytes: int) -> dict[str, Any]:
    """Classify HOW a node holds its share (2C): GPU-RESIDENT (fits device),
    UNIFIED (iGPU/Mac shared memory, still device-mapped), or CPU-OFFLOAD
    (spilled to host RAM, with a performance penalty). Never treats host RAM
    as equivalent to VRAM — the penalty is explicit."""
    gpu_budget = _effective_budget(fact)
    if assigned_bytes <= gpu_budget:
        tier = "UNIFIED" if fact.get("unified") else "GPU-RESIDENT"
        return {"tier": tier, "offload_bytes": 0, "penalty": None}
    offload = assigned_bytes - gpu_budget
    return {"tier": "CPU-OFFLOAD", "offload_bytes": offload,
            "penalty": "host-RAM offload: decode throughput drops sharply "
                       "(bandwidth-bound); use only when no GPU-resident plan "
                       "fits and low decode is acceptable"}


def plan(model_entry: dict[str, Any], facts: list[dict[str, Any]], *,
         only: list[str] | None = None,
         exclude: list[str] | None = None,
         policy: str = "MIN_NODES",
         allow_offload: bool = False,
         min_participants: int | None = None,
         max_participants: int | None = None) -> dict[str, Any]:
    """The planner entry point. Returns a plan record: feasible plan with
    split + rationale, or a refusal with the shortfall and the facts.

    `model_entry` is a superbrain-models.json entry (or an equivalent dict
    with a `requirements` block). `facts` are normalized node facts
    (node_fact()); pass live-overridden availability there for real planning.
    `policy` re-orders feasible candidates by measured evidence (2D).
    `allow_offload` lets a node hold part of its share in host RAM (2C) —
    reported as CPU-OFFLOAD with an explicit penalty, never as if it were VRAM.
    """
    if policy not in POLICIES:
        return {"feasible": False, "code": "UNKNOWN_POLICY",
                "detail": f"policy must be one of {POLICIES}"}
    req = requirements_from_entry(model_entry)
    # Explicit participant-count overrides (topology-matrix mode): force the
    # planner to use a specific number of nodes rather than minimizing. Used
    # so "only=[X1,MSI,DESKTOP]" can mean "use all three" instead of the
    # cheapest subset (which, for a model that fits X1 alone, is X1-only).
    if min_participants is not None:
        req["min_participants"] = max(1, int(min_participants))
    if max_participants is not None:
        req["max_useful_participants"] = int(max_participants)
        if req["min_participants"] > req["max_useful_participants"]:
            req["min_participants"] = req["max_useful_participants"]
    result: dict[str, Any] = {
        "model_id": req["model_id"], "display": req["display"],
        "requirements": req,
        "requested": {"only": only, "exclude": exclude},
    }
    if req["layer_count"] <= 0 or req["total_weight_bytes"] <= 0:
        result.update({"feasible": False, "code": "INCOMPLETE_REQUIREMENTS",
                       "detail": "model entry lacks layer_count and/or bytes; "
                                 "the planner refuses to guess a fit"})
        return result

    eligible, rejected = eligible_nodes(facts, req, only=only, exclude=exclude)
    result["eligible"] = [n["id"] for n in eligible]
    result["rejected"] = rejected

    if len(eligible) < req["min_participants"]:
        result.update({
            "feasible": False, "code": "TOO_FEW_PARTICIPANTS",
            "detail": f"{len(eligible)} eligible node(s) but the model needs "
                      f"at least {req['min_participants']}",
        })
        return result

    gpu_budget = sum(_effective_budget(n) for n in eligible)
    agg_budget = sum(_planning_budget(n, allow_offload) for n in eligible)
    fits_gpu_only = gpu_budget >= req["total_weight_bytes"]
    if agg_budget < req["total_weight_bytes"]:
        result.update({
            "feasible": False, "code": "INSUFFICIENT_AGGREGATE_MEMORY",
            "detail": f"eligible nodes offer {agg_budget} usable bytes"
                      f"{' (incl. offload)' if allow_offload else ''} but the "
                      f"model weighs {req['total_weight_bytes']} — short by "
                      f"{req['total_weight_bytes'] - agg_budget} bytes",
            "aggregate_usable_bytes": agg_budget,
            "aggregate_gpu_bytes": gpu_budget,
            "fits": False, "fits_with_offload": False,
        })
        return result

    hi = req["max_useful_participants"] or len(eligible)
    hi = min(hi, len(eligible))
    lo = max(1, req["min_participants"])

    candidates = []
    for subset in _subsets(eligible, lo, hi):
        placement = assign_layers(subset, req, allow_offload=allow_offload)
        if placement is None:
            continue
        split, ordered = tensor_split_for(subset, placement)
        candidates.append({"nodes": subset, "placement": placement,
                           "tensor_split": split, "order": ordered})
    if not candidates:
        result.update({
            "feasible": False, "code": "NO_FEASIBLE_PLACEMENT",
            "detail": "aggregate memory is sufficient but no subset within the "
                      "participant bounds fits the model layer-by-layer "
                      "(per-node budgets too small individually)",
            "fits": False, "fits_with_offload": bool(allow_offload),
        })
        return result

    known_good_key = None
    for key in req["placement_hints"]:
        known_good_key = key  # hints are keyed by node-set; used by policy
    candidates.sort(key=lambda c: _plan_score(
        c["nodes"], c["placement"], policy=policy,
        known_good_key=known_good_key))
    best = candidates[0]
    ordered_facts = _order_for_split(best["nodes"])
    hint = req["placement_hints"].get(_hint_key([n["id"] for n in best["nodes"]]))

    per_node = []
    any_offload = False
    for n in ordered_facts:
        assigned = best["placement"]["assigned_bytes"][n["id"]]
        tier = _node_tier(n, assigned)
        if tier["tier"] == "CPU-OFFLOAD":
            any_offload = True
        per_node.append({
            "id": n["id"], "backend": n["backend"],
            "role": "coordinator" if n["id"] == ordered_facts[-1]["id"]
                    else "rpc",
            "layers": best["placement"]["layers"][n["id"]],
            "assigned_bytes": assigned,
            "gpu_budget_bytes": _effective_budget(n),
            "budget_bytes": best["placement"]["budget_bytes"][n["id"]],
            "headroom_bytes": best["placement"]["headroom_bytes"][n["id"]],
            "decode_tok_s": n["decode_tok_s"],
            "memory_tier": tier["tier"],
            "offload_bytes": tier["offload_bytes"],
            "penalty": tier["penalty"],
        })

    result.update({
        "feasible": True,
        "policy": policy,
        "participants": [n["id"] for n in ordered_facts],
        "coordinator": ordered_facts[-1]["id"],
        "tensor_split": best["tensor_split"],
        "layers": best["placement"]["layers"],
        "per_node": per_node,
        "aggregate_decode_tok_s": round(
            sum(n["decode_tok_s"] for n in best["nodes"]), 3),
        # feasibility vs performance are SEPARATE facts (2C)
        "fits": bool(fits_gpu_only) and not any_offload,
        "fits_with_offload": bool(any_offload),
        "practically_recommended": bool(fits_gpu_only) and not any_offload,
        "uses_offload": any_offload,
        "matches_known_good": (best["tensor_split"] == hint) if hint else None,
        "known_good_hint": hint,
        "rationale": _rationale(best, req, len(candidates)),
        "alternatives": [{
            "participants": [n["id"] for n in _order_for_split(c["nodes"])],
            "tensor_split": c["tensor_split"],
            "aggregate_decode_tok_s": round(
                sum(n["decode_tok_s"] for n in c["nodes"]), 3),
        } for c in candidates[1:5]],
    })
    return result


def _rationale(best: dict[str, Any], req: dict[str, Any],
               n_candidates: int) -> str:
    ids = [n["id"] for n in best["nodes"]]
    return (f"chose {len(ids)} of the feasible subsets ({n_candidates} fit) — "
            f"fewest participants that hold the model, tie-broken by "
            f"aggregate decode; split {best['tensor_split']} places "
            f"{req['layer_count']} layers proportional to each node's usable "
            f"budget with every node holding at least one layer.")


# ---------------------------------------------------------------------------
# Replan after a node is lost (never mid-answer — see ELASTIC.md)
# ---------------------------------------------------------------------------

def replan_without(model_entry: dict[str, Any], facts: list[dict[str, Any]],
                   lost_node_id: str, *, only: list[str] | None = None,
                   exclude: list[str] | None = None,
                   policy: str = "MIN_NODES",
                   allow_offload: bool = False) -> dict[str, Any]:
    """After an active request has ENDED (or failed) because a node vanished,
    produce a fresh plan over the remaining nodes. This never moves tensors
    during a live answer — it is a between-requests reassembly proposal."""
    survivors = [n for n in facts if n["id"] != lost_node_id]
    merged_exclude = list({*(exclude or []), lost_node_id})
    out = plan(model_entry, survivors, only=only, exclude=merged_exclude,
               policy=policy, allow_offload=allow_offload)
    out["replan_after_loss"] = lost_node_id
    return out


# ---------------------------------------------------------------------------
# Convenience: plan a catalog model against the live-defaulted fleet
# ---------------------------------------------------------------------------

def plan_model(model_id: str, *, only: list[str] | None = None,
               exclude: list[str] | None = None,
               availability: dict[str, dict[str, Any]] | None = None,
               ) -> tuple[bool, dict[str, Any]]:
    """Load the catalog entry + fleet facts and plan. `availability` may
    override per-node {available, busy} for a live plan without editing the
    fleet file."""
    from adapters import superbrain_models
    entry = superbrain_models.entry(model_id)
    if entry is None:
        return False, {"code": "UNKNOWN_MODEL",
                       "detail": f"no catalog entry {model_id!r}"}
    raw, err = load_fleet()
    if err:
        return False, {"code": "FLEET_UNREADABLE", "detail": err}
    facts = []
    for node in raw:
        fact = node_fact(node)
        from companion_admission import fleet_evidence
        fact["policy_evidence"] = fleet_evidence(fact["id"])
        if availability and fact["id"] in availability:
            fact.update({k: v for k, v in availability[fact["id"]].items()
                         if k in ("available", "busy")})
        facts.append(fact)
    return True, plan(entry, facts, only=only, exclude=exclude)
