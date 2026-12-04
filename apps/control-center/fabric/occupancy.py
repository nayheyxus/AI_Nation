"""SB-DIST dispatch availability vs resource occupancy (correction 6). Pure and total.

project(...) is defined for EVERY input combination, including missing, stale,
unknown and contradictory snapshots. Rules:

  * Each fleet node ends FREE, OCCUPIED or UNRESOLVED; UNRESOLVED is treated
    as ineligible by the offer projection (fail closed).
  * Positive holds (OCCUPIED) and unresolved holds override idle labels: an
    OFFLINE session never makes a node FREE if RPC evidence says HELD or is
    missing / stale / UNKNOWN.
  * An unknown footprint (active, planned or switching model whose minds are
    not resolvable) fails closed across the whole fleet whenever the session
    or switch state implies occupation or is itself unresolved.
  * Planned/ephemeral profiles outside the static catalog resolve only via the
    explicit `planned_profiles` input; they are never guessed from ids.

The caller supplies plain snapshots. This module never calls
superbrain.public_state() — even probe=False can write ERROR (see the U13
finding in the R1-A report).
"""
from __future__ import annotations

from datetime import datetime

SB_STATES = ("OFFLINE", "INCOMPLETE", "ASSEMBLING", "READY", "THINKING", "ERROR", "DISASSEMBLING", "UNKNOWN")
SWITCH_ACTIVE = ("VALIDATING", "STOPPING", "LOADING", "ASSEMBLING", "ROLLING_BACK")
SWITCH_TERMINAL = ("IDLE", "READY", "ERROR")
RPC_VALUES = ("HELD", "NOT_HELD", "UNKNOWN", "NOT_APPLICABLE")
DEFAULT_MAX_AGE_S = {"sb": 10.0, "switch": 10.0, "rpc": 30.0}


def _age(observed_at, now) -> float | None:
    try:
        return (datetime.fromisoformat(str(now)) - datetime.fromisoformat(str(observed_at))).total_seconds()
    except (TypeError, ValueError):
        return None


def _fresh(snapshot, now, max_age) -> bool:
    if not isinstance(snapshot, dict):
        return False
    age = _age(snapshot.get("observed_at"), now)
    return age is not None and 0 <= age <= max_age


def _minds(model_id, catalog, planned) -> list[str] | None:
    if not isinstance(model_id, str) or not model_id:
        return None
    for entry in catalog if isinstance(catalog, list) else []:
        if isinstance(entry, dict) and entry.get("id") == model_id:
            m = entry.get("required_minds")
            return list(m) if isinstance(m, list) and m and all(isinstance(x, str) for x in m) else None
    p = (planned or {}).get(model_id) if isinstance(planned, dict) else None
    if isinstance(p, dict):
        m = p.get("minds")
        return list(m) if isinstance(m, list) and m and all(isinstance(x, str) for x in m) else None
    return None


def _sb_status(sb, now, max_age) -> tuple[str, list[str]]:
    """OK | MISSING | STALE | UNKNOWN_STATE | CONTRADICTORY, with detail."""
    if not isinstance(sb, dict):
        return "MISSING", ["sb snapshot missing"]
    if not _fresh(sb, now, max_age):
        return "STALE", ["sb snapshot stale or unparseable observed_at"]
    state = sb.get("state")
    if state not in SB_STATES or state == "UNKNOWN":
        return "UNKNOWN_STATE", [f"sb state {state!r}"]
    job, alive, owned = sb.get("active_job"), sb.get("process_alive"), sb.get("owned_coordinator")
    bad = []
    if state in ("READY", "THINKING") and alive is False:
        bad.append(f"{state} but process not alive")
    if state in ("READY", "THINKING", "ASSEMBLING", "DISASSEMBLING") and owned is False:
        bad.append(f"{state} but no owned coordinator")
    if state == "THINKING" and not job:
        bad.append("THINKING without active_job")
    if state in ("READY", "OFFLINE", "INCOMPLETE") and job:
        bad.append(f"{state} with active_job")
    if state in ("OFFLINE", "INCOMPLETE", "ERROR") and alive is True and owned is False:
        bad.append("process alive but ownership denied")
    return ("CONTRADICTORY", bad) if bad else ("OK", [])


def project(*, fleet_nodes: list[str], catalog: list[dict] | None, planned_profiles: dict | None,
            sb: dict | None, switch: dict | None, rpc_holds: dict | None, now: str,
            max_age_s: dict | None = None) -> dict:
    ages = {**DEFAULT_MAX_AGE_S, **(max_age_s or {})}
    fleet = [n for n in dict.fromkeys(fleet_nodes if isinstance(fleet_nodes, list) else []) if isinstance(n, str)]
    marks: dict[str, set[str]] = {n: set() for n in fleet}

    def mark(nodes, code):
        for n in nodes:
            if n in marks:
                marks[n].add(code)

    # ---- inputs -----------------------------------------------------------
    sb_status, sb_detail = _sb_status(sb, now, ages["sb"])
    if not isinstance(switch, dict):
        sw_status, sw_state = "MISSING", None
    elif not _fresh(switch, now, ages["switch"]):
        sw_status, sw_state = "STALE", switch.get("state")
    elif switch.get("state") not in SWITCH_ACTIVE + SWITCH_TERMINAL:
        sw_status, sw_state = "UNKNOWN_STATE", switch.get("state")
    else:
        sw_status, sw_state = "OK", switch["state"]

    state = sb.get("state") if sb_status == "OK" else None
    owned = sb.get("owned_coordinator") if sb_status == "OK" else None

    # ---- footprint -----------------------------------------------------------
    footprint: set[str] = set()
    resolved = True
    active_minds = _minds(sb.get("active_model_id"), catalog, planned_profiles) if isinstance(sb, dict) else None
    if active_minds is None:
        resolved = False
    else:
        footprint |= set(active_minds)
    if sw_status == "OK" and sw_state in SWITCH_ACTIVE:
        for key in ("source_model_id", "target_model_id"):
            m = _minds(switch.get(key), catalog, planned_profiles)
            if m is None:
                resolved = False
            else:
                footprint |= set(m)
    if not footprint <= set(fleet):
        resolved = False
    if sb_status != "OK" or sw_status != "OK":
        resolved = False   # a stale/unknown snapshot cannot certify which model is active

    sb_occupying = state in ("ASSEMBLING", "READY", "THINKING", "DISASSEMBLING") or \
        (state in ("OFFLINE", "INCOMPLETE", "ERROR") and owned is not False)
    sw_occupying = sw_status == "OK" and sw_state in SWITCH_ACTIVE
    needs_footprint = sb_status != "OK" or sw_status != "OK" or sb_occupying or sw_occupying
    target = footprint if resolved else set(fleet)

    # ---- session / switch contributions ------------------------------------
    if needs_footprint and not resolved:
        mark(fleet, "FOOTPRINT_UNRESOLVED")
    if sb_status != "OK":
        mark(target, "SB_STATE_UNRESOLVED")
    elif sb_occupying:
        mark(target, "SB_STATE_UNRESOLVED" if owned is None and state in ("OFFLINE", "INCOMPLETE", "ERROR")
             else "OCCUPIED_BY_SB_DIST")
    if sw_status != "OK":
        mark(fleet, "SWITCH_STATE_UNRESOLVED")
    elif sw_occupying:
        mark(target, "OCCUPIED_BY_SB_SWITCH")

    # ---- RPC holds: positive or unresolved holds override idle labels --------
    holds = rpc_holds if isinstance(rpc_holds, dict) else {}
    rpc_status = {}
    for n in fleet:
        h = holds.get(n)
        if not isinstance(h, dict) or h.get("hold") not in RPC_VALUES:
            rpc_status[n] = "MISSING"
            mark([n], "RPC_HOLD_UNRESOLVED")
        elif h["hold"] != "NOT_APPLICABLE" and not _fresh(h, now, ages["rpc"]):
            rpc_status[n] = "STALE"
            mark([n], "RPC_HOLD_UNRESOLVED")
        elif h["hold"] == "HELD":
            rpc_status[n] = "HELD"
            mark([n], "RPC_HOLD_POSITIVE")
        elif h["hold"] == "UNKNOWN":
            rpc_status[n] = "UNKNOWN"
            mark([n], "RPC_HOLD_UNRESOLVED")
        else:
            rpc_status[n] = h["hold"]

    positive = {"OCCUPIED_BY_SB_DIST", "OCCUPIED_BY_SB_SWITCH", "RPC_HOLD_POSITIVE"}
    nodes = {}
    for n in fleet:
        codes = sorted(marks[n])
        status = "OCCUPIED" if positive & marks[n] else ("UNRESOLVED" if codes else "FREE")
        nodes[n] = {"status": status, "codes": codes}

    # ---- SB-DIST offer --------------------------------------------------------
    reasons: list[str] = []
    if sb_status != "OK":
        dist = "UNKNOWN"; reasons += sb_detail
    elif state in ("OFFLINE", "INCOMPLETE", "ERROR"):
        dist = "ABSENT"
    elif state in ("ASSEMBLING", "DISASSEMBLING"):
        dist = "UNAVAILABLE"; reasons.append(state)
    elif not resolved or sw_status != "OK" or sw_occupying:
        dist = "UNKNOWN" if not resolved or sw_status != "OK" else "UNAVAILABLE"
        reasons.append("footprint unresolved" if not resolved else f"switch {sw_state}")
    elif state == "THINKING":
        dist = "BUSY"
    elif sb.get("health_lease_fresh") is True:
        dist = "AVAILABLE"
    else:
        dist = "UNKNOWN"; reasons.append("health lease not fresh")
    return {"schema": "sb.occupancy/v1", "nodes": nodes,
            "dist_offer": {"state": dist, "reasons": reasons},
            "footprint": sorted(footprint), "footprint_resolved": resolved,
            "inputs_status": {"sb": sb_status, "sb_detail": sb_detail, "switch": sw_status,
                              "rpc": rpc_status}}


def node_record_error(record) -> str | None:
    if not isinstance(record, dict) or set(record) != {"status", "codes"}:
        return "node record must be {status, codes}"
    if record["status"] not in ("FREE", "OCCUPIED", "UNRESOLVED"):
        return "bad status"
    if (record["status"] == "FREE") != (not record["codes"]):
        return "FREE iff no codes"
    return None
