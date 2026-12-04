"""SUPERBRAIN preflight — Phase 6.5.

Answers one operational question without engaging anything: *is the nation
ready to assemble the distributed model, and if not, exactly what is missing?*

Preflight never starts a process, never loads a model and never touches the
coordinator port beyond a connect attempt. It reads the state the rest of the
Control Center already gathers and composes it into a single verdict with a
remedy attached to each unmet condition.

Two rules govern the verdict:

1. A check whose evidence cannot be obtained is reported UNKNOWN, never
   assumed good and never assumed bad. UNKNOWN blocks ENGAGE for a REQUIRED
   check, because engaging on unverified prerequisites is how a 10-minute
   distributed load turns into a 10-minute failure.
2. Cache readiness is ADVISORY. A cold cache costs time, not correctness, so
   it is reported honestly and never blocks.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import cc_config
from adapters import health as health_adapter
from adapters import reins_ops
from adapters import rpc_ops
from adapters import superbrain as superbrain_adapter

OK = "OK"
FAILED = "FAILED"
UNKNOWN = "UNKNOWN"

# What an operator can do about a failing check.
REMEDY_RESTORE = "RESTORE"      # the Control Center can fix this itself
REMEDY_OPERATOR = "OPERATOR"    # a human must act on that machine
REMEDY_NONE = None

REQUIRED = "REQUIRED"
ADVISORY = "ADVISORY"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def format_bytes(value: Any) -> str | None:
    """Binary units, so a cache size is checkable against what the operator
    sees on disk."""
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    if n < 1024:
        return f"{int(n)} B"
    for unit in ("KiB", "MiB", "GiB", "TiB"):
        n /= 1024
        if n < 1024:
            return f"{n:.0f} {unit}" if n >= 100 else f"{n:.1f} {unit}"
    return f"{n:.1f} PiB"


def _size_label(file_count: Any, total_bytes: Any) -> str | None:
    size = format_bytes(total_bytes)
    if file_count is None and size is None:
        return None
    parts = []
    if file_count is not None:
        parts.append(f"{file_count} files")
    if size:
        parts.append(size)
    return " · ".join(parts)


def _cache_size_label(cache: dict[str, Any]) -> str | None:
    return _size_label(cache.get("file_count"), cache.get("total_bytes"))


def _attested_size_label(attested: dict[str, Any]) -> str:
    return _size_label(attested.get("file_count"),
                       attested.get("total_bytes")) or "size not recorded"


def _check(group: str, name: str, state: str, detail: str,
           severity: str = REQUIRED, remedy: str | None = REMEDY_NONE,
           node: str | None = None, **extra: Any) -> dict[str, Any]:
    return {"group": group, "name": name, "node": node, "state": state,
            "detail": detail, "severity": severity, "remedy": remedy, **extra}


# ---------------------------------------------------------------------------
# Check groups
# ---------------------------------------------------------------------------

def _production_checks(nodes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Production inference per node, from the existing health mechanism.

    The Mac is checked through exactly the same mechanism the Control Center
    already uses for it; no new Mac access path is invented here.
    """
    out = []
    by_id = {n["id"]: n for n in nodes}
    for node_id in ("X1", "DESKTOP", "MSI", "MAC"):
        node = by_id.get(node_id)
        if node is None:
            continue
        state = node.get("state")
        if state == "ONLINE":
            check_state, detail, remedy = OK, "production endpoint healthy", REMEDY_NONE
        elif state == "LOADING":
            check_state, detail, remedy = UNKNOWN, "production engine still loading", REMEDY_NONE
        elif state in ("OFFLINE", "UNKNOWN"):
            check_state = FAILED
            detail = ("production engine stopped or unreachable"
                      if state == "OFFLINE" else "never probed successfully")
            remedy = REMEDY_OPERATOR
        else:
            check_state, detail, remedy = FAILED, f"production endpoint {state}", REMEDY_OPERATOR
        out.append(_check("PRODUCTION", f"{node_id} production", check_state,
                          detail, REQUIRED, remedy, node=node_id,
                          endpoint=node.get("endpoint"),
                          node_state=state))
    return out


def _reins_checks(reins_state: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for row in reins_state["nodes"]:
        node_id = row["node"]
        state = row["reins"]["state"]
        if state == reins_ops.REINS_AUTHENTICATED:
            out.append(_check("REINS", f"{node_id} REINS", OK,
                              "authenticated against a protected endpoint",
                              REQUIRED, REMEDY_NONE, node=node_id,
                              freshness=row["freshness"]))
        elif state == reins_ops.REINS_AUTH_DISABLED:
            out.append(_check("REINS", f"{node_id} REINS", OK,
                              "reachable, but this agent runs with auth disabled",
                              REQUIRED, REMEDY_OPERATOR, node=node_id,
                              freshness=row["freshness"]))
        else:
            out.append(_check("REINS", f"{node_id} REINS", FAILED,
                              row["reins"].get("detail") or state,
                              REQUIRED, REMEDY_OPERATOR, node=node_id,
                              freshness=row["freshness"], reins_state=state))
    return out


def _rpc_checks(rpc_state: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for row in rpc_state["sidecars"]:
        node_id = row["node"]
        severity = REQUIRED if row["required"] else ADVISORY
        if row["reachability"] == rpc_ops.REACHABLE:
            out.append(_check("RPC", f"{node_id} RPC", OK,
                              f"{row['endpoint']} reachable — reachability only, "
                              "not proof of the right process",
                              severity, REMEDY_NONE, node=node_id,
                              endpoint=row["endpoint"]))
        else:
            # An unreachable sidecar still blocks — but if we know a routine
            # reason it may be gone, name it, so the operator can tell the
            # expected post-DISENGAGE exit from an actual fault.
            absence = row.get("expected_absence")
            detail = f"{row['endpoint']} not reachable"
            if absence:
                detail += (f" — a known absence {absence.get('condition')}: "
                           f"{absence.get('remedy')}")
            out.append(_check("RPC", f"{node_id} RPC", FAILED, detail,
                              severity, REMEDY_OPERATOR, node=node_id,
                              endpoint=row["endpoint"],
                              expected_absence=absence))

        # Ownership is reported separately and never folded into reachability.
        #
        # Severity follows the evidence, not the hope. We do not block on the
        # ABSENCE of ownership evidence — most of the lab cannot supply it, and
        # blocking on silence would make preflight useless. We do block on
        # EVIDENCE OF THE WRONG PROCESS: a REFUSED ownership on a required mind
        # is the Mac failure exactly, and assembling onto it would waste a full
        # distributed load.
        if row["ownership"] == rpc_ops.CONFIRMED:
            out.append(_check("RPC", f"{node_id} RPC ownership", OK,
                              row["ownership_reason"], ADVISORY, REMEDY_NONE,
                              node=node_id))
        elif row["ownership"] == rpc_ops.REFUSED:
            out.append(_check("RPC", f"{node_id} RPC ownership", FAILED,
                              row["ownership_reason"],
                              REQUIRED if row["required"] else ADVISORY,
                              REMEDY_OPERATOR, node=node_id))
        else:
            out.append(_check("RPC", f"{node_id} RPC ownership", UNKNOWN,
                              row["ownership_reason"] or "no ownership evidence",
                              ADVISORY, REMEDY_OPERATOR, node=node_id))

        cache = row["cache"]
        size = _cache_size_label(cache)
        attested = row.get("attestation")
        if cache["state"] == rpc_ops.CACHE_ENABLED:
            if cache["contents"] == rpc_ops.CACHE_POPULATED:
                # Show the measurement, not just the word WARM: "2.9 GiB across
                # 12 files" is checkable; "WARM" is a feeling.
                out.append(_check("CACHE", f"{node_id} RPC cache", OK,
                                  f"cache enabled and warm — {size}"
                                  if size else "cache enabled and warm",
                                  ADVISORY, REMEDY_NONE, node=node_id,
                                  cache_path=cache.get("path"),
                                  total_bytes=cache.get("total_bytes"),
                                  file_count=cache.get("file_count"),
                                  last_modified=cache.get("last_modified")))
            else:
                out.append(_check("CACHE", f"{node_id} RPC cache", UNKNOWN,
                                  "cache enabled but cold — the first assembly "
                                  "will populate it", ADVISORY, REMEDY_NONE,
                                  node=node_id, cache_path=cache.get("path")))
        elif cache["state"] == rpc_ops.CACHE_DISABLED:
            detail = cache["reason"]
            if size:
                detail += f" (the directory holds {size})"
            out.append(_check("CACHE", f"{node_id} RPC cache", FAILED,
                              detail, ADVISORY, REMEDY_OPERATOR, node=node_id,
                              total_bytes=cache.get("total_bytes"),
                              file_count=cache.get("file_count")))
        else:
            detail = cache["reason"]
            if attested and attested.get("cache_populated"):
                # Say what was proven, and say plainly that it is not now.
                detail += (f" — last PROVEN working on "
                           f"{attested.get('verified_at')} "
                           f"({_attested_size_label(attested)}); that is a "
                           f"recorded measurement, not the current state")
            out.append(_check("CACHE", f"{node_id} RPC cache", UNKNOWN,
                              detail, ADVISORY, REMEDY_OPERATOR, node=node_id,
                              attestation=attested))
    return out


def _coordinator_check(rpc_state: dict[str, Any]) -> list[dict[str, Any]]:
    # `conflict` is decided once, in rpc_ops, so this check and the RPC strip
    # can never disagree about the same port.
    coord = rpc_state["coordinator"]
    if coord["state"] == rpc_ops.COORDINATOR_AVAILABLE:
        return [_check("COORDINATOR", "coordinator port", OK,
                       f"{coord['endpoint']} is free for the coordinator",
                       REQUIRED, REMEDY_NONE)]
    if not coord.get("conflict"):
        return [_check("COORDINATOR", "coordinator port", OK,
                       f"{coord['endpoint']} is held by the engaged SUPERBRAIN "
                       f"coordinator ({coord['superbrain_state']})",
                       REQUIRED, REMEDY_NONE)]
    return [_check("COORDINATOR", "coordinator port", FAILED,
                   coord.get("conflict_reason") or
                   f"{coord['endpoint']} is occupied", REQUIRED, REMEDY_OPERATOR)]


def _profile_checks() -> list[dict[str, Any]]:
    profile = superbrain_adapter.profile()
    out = []
    phase = profile.get("phase")
    model = (profile.get("model") or {}).get("id")
    if profile and model:
        out.append(_check("PROFILE", "canonical profile", OK,
                          f"Phase {phase} profile present, model {model}",
                          REQUIRED, REMEDY_NONE))
    else:
        out.append(_check("PROFILE", "canonical profile", FAILED,
                          "the canonical SUPERBRAIN profile could not be read",
                          REQUIRED, REMEDY_OPERATOR))

    required = superbrain_adapter.required_minds()
    rows = superbrain_adapter.probe_minds()
    present = [r for r in rows if r.get("required") and r.get("present")]
    absent = [str(r["id"]) for r in rows if r.get("required") and not r.get("present")]
    if required and not absent:
        out.append(_check("PROFILE", "required minds", OK,
                          f"all {len(required)} required minds present",
                          REQUIRED, REMEDY_NONE))
    else:
        out.append(_check("PROFILE", "required minds", FAILED,
                          f"absent: {', '.join(absent) or 'unknown'} "
                          f"({len(present)} / {len(required)} present)",
                          REQUIRED, REMEDY_OPERATOR))
    return out


# ---------------------------------------------------------------------------
# Verdict
# ---------------------------------------------------------------------------

def _restore_offers(checks: list[dict[str, Any]],
                    reins_state: dict[str, Any]) -> list[dict[str, Any]]:
    """Turn "MSI production is stopped" into an actionable, subsystem-specific
    RESTORE — but only where REINS actually has the authority to do it. There
    is no FIX EVERYTHING button; each offer names one node and one subsystem."""
    by_node = {row["node"]: row for row in reins_state["nodes"]}
    offers = []
    for check in checks:
        if check["group"] != "PRODUCTION" or check["state"] == OK:
            continue
        node_id = check.get("node")
        row = by_node.get(node_id)
        if row is None:
            continue
        permission = (row.get("controls") or {}).get("restore") or {}
        if permission.get("allowed"):
            offers.append({
                "node": node_id, "subsystem": "PRODUCTION_ENGINE",
                "action": "restore", "available": True,
                "label": f"RESTORE {node_id} PRODUCTION",
                "reason": "REINS is authenticated on this node and can start "
                          "the configured production model",
            })
            check["remedy"] = REMEDY_RESTORE
        else:
            offers.append({
                "node": node_id, "subsystem": "PRODUCTION_ENGINE",
                "action": "restore", "available": False,
                "label": f"RESTORE {node_id} PRODUCTION",
                "reason": permission.get("reason") or
                          "REINS cannot restore this node",
            })
    return offers


def run(force: bool = True) -> dict[str, Any]:
    """Compose the full preflight. Read-only; engages nothing."""
    probe = health_adapter.probe_all(force=force)
    reins_state = reins_ops.status_all(force=force)
    rpc_state = rpc_ops.status_all()

    checks: list[dict[str, Any]] = []
    checks += _production_checks(probe["nodes"])
    checks += _reins_checks(reins_state)
    checks += _rpc_checks(rpc_state)
    checks += _coordinator_check(rpc_state)
    checks += _profile_checks()

    offers = _restore_offers(checks, reins_state)

    required = [c for c in checks if c["severity"] == REQUIRED]
    blocking = [c for c in required if c["state"] != OK]
    advisory_issues = [c for c in checks
                       if c["severity"] == ADVISORY and c["state"] != OK]

    ready = not blocking
    superbrain_state = superbrain_adapter.public_state(probe=False).get("state")

    if ready:
        headline = "ALL MINDS READY"
        subhead = "ENGAGE AVAILABLE"
    else:
        headline = "INCOMPLETE"
        subhead = f"{len(blocking)} blocking condition" + ("s" if len(blocking) != 1 else "")

    return {
        "ready": ready,
        "headline": headline,
        "subhead": subhead,
        "engage_available": ready,
        "blocking": blocking,
        "advisory": advisory_issues,
        "checks": checks,
        "restore_offers": offers,
        "counts": {
            "total": len(checks),
            "ok": sum(1 for c in checks if c["state"] == OK),
            "failed": sum(1 for c in checks if c["state"] == FAILED),
            "unknown": sum(1 for c in checks if c["state"] == UNKNOWN),
            "blocking": len(blocking),
        },
        "superbrain_state": superbrain_state,
        "modes_wired": sum(1 for m in cc_config.modes() if m.get("wired")),
        "modes_total": len(cc_config.modes()),
        "note": ("preflight engages nothing and loads no model; a check whose "
                 "evidence cannot be obtained is reported UNKNOWN rather than "
                 "assumed"),
        "checked_at": _now(),
    }
