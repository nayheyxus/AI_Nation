"""SUPERBRAIN — elastic execution (brief §2). Wires the read-only planner
into the PROVEN switch state machine, without building a second engine.

    model + live-eligible nodes (+ only/exclude/policy)
        → superbrain_planner.plan
        → immutable plan evidence
        → EPHEMERAL session profile (never written to the catalog)
        → superbrain_models.request_switch  (the existing FSM)
        → assembly / evidence / READY  (and rollback on failure)

Dynamic node discovery (2B): live availability comes from real signals
(Superbrain state, REINS engine state, fleet policy facts). Unknown means
UNAVAILABLE — never assumed healthy. The static fleet file supplies the
capability/calibration facts (memory, backend, decode); live signals only
flip `available`/`busy`.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from adapters import superbrain as sb
from adapters import superbrain_models as sbm
from adapters import superbrain_planner as sp


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# 2B — dynamic node discovery
# ---------------------------------------------------------------------------

def _reins_engine_state(node_id: str) -> str:
    """Seam: REINS engine state for a node. Monkeypatched in tests.
    Unknown/error is unavailable. A serving production engine is NOT a
    Superbrain reservation (separate process/ports)."""
    try:
        from adapters import training_nodes
        return training_nodes._reins_engine_state(node_id)
    except Exception:
        return "UNKNOWN"


# Ownership tags for a busy reservation. Replacement planning may release
# ONLY Superbrain-owned reservations (the model being swapped out). Other
# owners — a serving REINS production engine, a fleet-default reservation —
# stay busy. The planner itself never globally ignores busy nodes.
BUSY_OWNER_FLEET = "fleet-default"
BUSY_OWNER_REINS = "reins-engine"
BUSY_OWNER_SUPERBRAIN = "superbrain"


def live_node_facts(*, release_superbrain: bool = False) -> list[dict[str, Any]]:
    """Merge static capability facts with live availability. A node is
    available only when we can positively say so; anything UNKNOWN is marked
    unavailable (2B: unknown ≠ healthy).

    `release_superbrain` is the model-switch / replacement-planning mode:
    reservations owned solely by the currently-loaded Superbrain session are
    treated as releasable (that session will be torn down before the new
    model assembles). Reservations owned by anyone else stay busy.
    """
    raw, err = sp.load_fleet()
    if err:
        return []
    sb_view = sb.public_state(probe=False)
    sb_state = sb_view.get("state")
    required_now = set()
    if sb_state in (sb.READY, sb.ASSEMBLING, sb.THINKING):
        # minds of the currently-loaded model — Superbrain-owned reservations
        required_now = {m.get("id") for m in (sb.minds() or [])}

    facts = []
    for node in raw:
        fact = sp.node_fact(node)
        nid = fact["id"]
        from companion_admission import fleet_evidence
        fact["policy_evidence"] = fleet_evidence(nid)
        reins = _reins_engine_state(nid)
        available = True
        busy = fact["busy"]
        busy_owner = BUSY_OWNER_FLEET if busy else None
        released = False
        # Production REINS engines coexist with Superbrain: they are a
        # different process on different ports (see superbrain.json
        # production_ports_never_touched). Serving production does NOT
        # reserve Superbrain RPC capacity. UNKNOWN/ERROR still means we
        # cannot confirm the node is free to use at all.
        if reins in ("READY", "STARTING", "LOADING"):
            pass
        elif reins not in ("STOPPED", "UNMANAGED"):
            available = False          # UNKNOWN / ERROR → cannot confirm free
        if nid in required_now:
            if release_superbrain and not busy:
                # Superbrain-owned only: releasable for a replacement plan.
                busy_owner = BUSY_OWNER_SUPERBRAIN
                released = True
            else:
                busy = True
                if busy_owner is None:
                    busy_owner = BUSY_OWNER_SUPERBRAIN
        fact["available"] = fact["available"] and available
        fact["busy"] = busy
        fact["busy_owner"] = busy_owner
        fact["reservation_released"] = released
        fact["reins_engine"] = reins
        facts.append(fact)
    return facts


# ---------------------------------------------------------------------------
# Plan evidence
# ---------------------------------------------------------------------------

def _plans_dir() -> Path:
    return sbm.active_path().parent / "superbrain-plans"


def get_plan(plan_id: str) -> dict[str, Any] | None:
    try:
        return json.loads((_plans_dir() / f"{plan_id}.json").read_text(
            encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError):
        return None


def _persist_plan(record: dict[str, Any]) -> None:
    base = _plans_dir()
    base.mkdir(parents=True, exist_ok=True)
    path = base / f"{record['id']}.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(record, indent=2, ensure_ascii=False),
                   encoding="utf-8")
    tmp.replace(path)


# ---------------------------------------------------------------------------
# 2A — planned load through the existing FSM
# ---------------------------------------------------------------------------

def _forced_counts(require_all: bool, only: list[str] | None):
    """Topology-matrix mode: when require_all is set with an explicit `only`
    set, force the planner to use ALL of those nodes (min=max=len) rather than
    minimizing to the cheapest subset."""
    if require_all and only:
        n = len(only)
        return n, n
    return None, None


def plan_only(model_id: str, *, only: list[str] | None = None,
              exclude: list[str] | None = None, policy: str = "MIN_NODES",
              allow_offload: bool = False, require_all: bool = False,
              replace_current: bool = False) -> tuple[bool, dict[str, Any]]:
    """Produce a plan against the LIVE fleet without loading anything.

    `replace_current` is switch-planning mode: Superbrain-owned reservations
    are treated as releasable because the running session will be replaced.
    Other busy owners stay excluded. Default False so a read-only occupancy
    view does not pretend the current Superbrain is free.

    `require_all` forces every node in `only` to participate (topology-matrix
    mode), instead of the planner minimizing node count.
    """
    base_entry = sbm.entry(model_id)
    if base_entry is None:
        return False, {"code": "UNKNOWN_MODEL",
                       "detail": f"no catalog entry {model_id!r}"}
    facts = live_node_facts(release_superbrain=replace_current)
    mn, mx = _forced_counts(require_all, only)
    plan = sp.plan(base_entry, facts, only=only, exclude=exclude,
                   policy=policy, allow_offload=allow_offload,
                   min_participants=mn, max_participants=mx)
    plan["replace_current"] = bool(replace_current)
    plan["require_all"] = bool(require_all)
    return True, plan


def _ephemeral_entry(base_entry: dict[str, Any],
                     plan: dict[str, Any]) -> dict[str, Any]:
    ent = dict(base_entry)
    ent["id"] = f"{base_entry['id']}__planned_{uuid.uuid4().hex[:6]}"
    ent["display"] = f"{base_entry.get('display', base_entry['id'])} (planned "
    ent["display"] += "/".join(plan["participants"]) + ")"
    ent["required_minds"] = list(plan["participants"])
    ent["tensor_split"] = plan["tensor_split"]
    ent["selectable"] = True
    ent["known_good"] = False
    ent["ephemeral"] = True
    ent["planned_from"] = {"model_id": base_entry["id"],
                           "policy": plan.get("policy"),
                           "uses_offload": plan.get("uses_offload")}
    return ent


def request_planned_switch(model_id: str, *, only: list[str] | None = None,
                           exclude: list[str] | None = None,
                           policy: str = "MIN_NODES",
                           allow_offload: bool = False,
                           require_gpu_resident: bool = True,
                           require_all: bool = False,
                           replace_current: bool = True,
                           ) -> tuple[bool, dict[str, Any]]:
    """Plan against the live fleet, persist the plan as immutable evidence,
    build an ephemeral session profile, and run it through the EXISTING
    switch machinery. Never creates a second switching engine; never writes
    the catalog.

    Defaults `replace_current=True` because a planned-load IS a replacement
    of whatever Superbrain is currently assembled: Superbrain-owned
    reservations are releasable, other owners are not.
    """
    base_entry = sbm.entry(model_id)
    if base_entry is None:
        return False, {"code": "UNKNOWN_MODEL",
                       "detail": f"no catalog entry {model_id!r}"}
    facts = live_node_facts(release_superbrain=replace_current)
    mn, mx = _forced_counts(require_all, only)
    plan = sp.plan(base_entry, facts, only=only, exclude=exclude,
                   policy=policy, allow_offload=allow_offload,
                   min_participants=mn, max_participants=mx)
    plan["replace_current"] = bool(replace_current)
    plan["require_all"] = bool(require_all)

    plan_id = "splan_" + uuid.uuid4().hex[:10]
    record = {"kind": "superbrain-plan", "schema_version": 1,
              "id": plan_id, "at": _now(), "model_id": model_id,
              "request": {"only": only, "exclude": exclude, "policy": policy,
                          "allow_offload": allow_offload,
                          "require_all": require_all,
                          "replace_current": replace_current},
              "plan": plan}

    if not plan.get("feasible"):
        record["outcome"] = "REFUSED_INFEASIBLE"
        _persist_plan(record)
        return False, {"code": plan.get("code", "NO_FEASIBLE_PLACEMENT"),
                       "detail": plan.get("detail"), "plan_id": plan_id,
                       "plan": plan}
    if require_gpu_resident and plan.get("uses_offload"):
        record["outcome"] = "REFUSED_OFFLOAD"
        _persist_plan(record)
        return False, {"code": "OFFLOAD_NOT_ALLOWED",
                       "detail": "the only feasible plan uses CPU offload; "
                                 "pass allow_offload + require_gpu_resident=false "
                                 "to accept the decode penalty",
                       "plan_id": plan_id, "plan": plan}

    ephemeral = _ephemeral_entry(base_entry, plan)
    record["ephemeral_id"] = ephemeral["id"]
    record["outcome"] = "SWITCH_REQUESTED"
    _persist_plan(record)

    sbm.register_ephemeral(ephemeral)
    ok, payload = sbm.request_switch(ephemeral["id"])
    if not ok:
        sbm.clear_ephemeral(ephemeral["id"])
        record["outcome"] = "SWITCH_REFUSED"
        record["switch_refusal"] = payload
        _persist_plan(record)
        return False, {**payload, "plan_id": plan_id, "plan": plan}
    return True, {**payload, "plan_id": plan_id,
                  "ephemeral_id": ephemeral["id"],
                  "participants": plan["participants"],
                  "tensor_split": plan["tensor_split"], "plan": plan}


# ---------------------------------------------------------------------------
# 2E — replan after a node is lost (between requests, never mid-answer)
# ---------------------------------------------------------------------------

def replan_after_loss(model_id: str, lost_node_id: str, *,
                      policy: str = "MIN_NODES",
                      allow_offload: bool = False) -> tuple[bool, dict[str, Any]]:
    """After an active request has ended/failed because a node vanished,
    propose a fresh plan over the survivors. Does NOT switch — the operator
    (or an acceptance script) decides whether to request the planned load."""
    base_entry = sbm.entry(model_id)
    if base_entry is None:
        return False, {"code": "UNKNOWN_MODEL"}
    facts = live_node_facts()
    plan = sp.replan_without(base_entry, facts, lost_node_id, policy=policy,
                             allow_offload=allow_offload)
    return True, plan
