"""AI NATION read-only MCP SERVER (inbound) - the projection layer.

Phase 4. This is the ONE place field selection happens. The MCP server child
(`mcp_nation_server.py`) never projects a second time and never passes
anything through: two projection sites would drift, and the drifted one would
be the leak.

Every projection here is an ALLOWLIST, not a denylist. `DECLARED_FIELDS`
states the complete, closed key set of each block, and
`test_mcp_nation_server.py` asserts SET EQUALITY at every level - so a new
field appearing upstream cannot reach an external client without a test
change. Layered on top of that, a sentinel test stuffs every dangerous
upstream field with a unique marker and requires that no marker survives into
the output.

What is being kept out, and why it needs an allowlist to do it:

  superbrain.public_state()   `argv` (full launch command line incl. absolute
                              exe path, model path and --rpc host:port pairs),
                              `log_path`, `pid`, `endpoint`, `model.path`,
                              `data_plane`, `placement`, `runtime_sha256`,
                              `accepted_profile`, `last_error` (raw text), the
                              unbounded `stages`/`stage_events`/
                              `engineering_history`, and every `can_*`
                              lifecycle affordance.
  health.probe_node()         `endpoint` (LAN URL), `machine`, `http_status`,
                              `latency_ms`, `detail` (raw response text),
                              `telemetry`, `identity`, the unbounded
                              `detected_models[]`, and the nested `reins`
                              block carrying `pid`/`unmanaged_pids[]`.
  training                    everything except two already-bounded list
                              accessors. Never job_view() - it carries `spec`,
                              `node_facts_snapshot.executor_url`, raw `error`
                              text, `artifacts[].path`, and on terminal-ERROR
                              jobs a `log_tail` of up to 40 raw trainer log
                              lines. Never records/datasets/eval generations:
                              that is the training corpus, i.e. user content.

NON-MUTATION. Every accessor called here is a pure disk read, a pure
computation, or a CACHED read. Specifically:

  * `superbrain.public_state(probe=False)` - the `probe=False` is load-bearing
    and is pinned by a static test. The DEFAULT is `probe=True`, which
    TCP-probes every mind and then WRITES the session state under lock
    (adapters/superbrain.py); the in-code comment there records an earlier
    version of that reconcile rolling back a healthy assembly and orphaning
    its coordinator. `GET /api/superbrain` still calls it with the mutating
    default - recorded as technical debt, deliberately not repaired by
    Phase 4 - which is exactly why this boundary does not wrap that route.
  * `health.probe_all(force=False)` - never `force=True`. An external client
    must not be able to trigger a fleet-wide probe; it reads the Control
    Center's existing 10s cache or nothing.
  * `training_projects.list_projects()` + `training_jobs.list_jobs()` - pure
    disk reads, but list_projects() is O(all records). A short TTL cache here
    stops a polling client from re-reading the whole corpus every call; the
    response says so via `stale`.

The v1 boundary therefore performs NO network I/O of its own.
"""

from __future__ import annotations

import threading
import time
from datetime import datetime, timezone
from typing import Any

from adapters import nation_config

SCHEMA_VERSION = 1

# Superbrain session states are compared as literals so every projection below
# stays pure and fixture-testable without importing the superbrain module.
# test_mcp_nation_server.py pins these against the real module constants.
STATE_READY = "READY"

TRAINING_CACHE_TTL_S = 5.0

# The closed key sets are defined once, in the stdlib-only nation_config, so
# the emitter (here) and the child's validator cannot drift apart.
DECLARED_FIELDS = nation_config.DECLARED_FIELDS


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _iso(epoch: float | None) -> str | None:
    if epoch is None:
        return None
    try:
        return (datetime.fromtimestamp(float(epoch), timezone.utc)
                .isoformat(timespec="seconds").replace("+00:00", "Z"))
    except (TypeError, ValueError, OSError):
        return None


def _bool(value: Any) -> bool:
    return value is True


def _int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _str_or_none(value: Any) -> str | None:
    """Scalars only. Anything structured becomes None rather than being
    stringified - stringifying is how a dict full of endpoints becomes one
    long leaky string."""
    if value is None or isinstance(value, (dict, list, tuple, set)):
        return None
    return str(value)


# ---------------------------------------------------------------------------
# Pure projections. Each takes raw upstream data and returns a closed dict.
# ---------------------------------------------------------------------------

def project_fleet(probe: dict[str, Any] | None,
                  limits: dict[str, Any] | None = None) -> dict[str, Any]:
    """Project health.probe_all(force=False) + health.summary().

    `model_family` is the CONFIGURED model's family label (health's own
    short_model_name output - a family, never a path); `has_model` says
    whether the backend currently reports any model at all. The pair is
    capability disclosure, approved for v1; neither is a path or an id that
    locates a file."""
    limits = limits or nation_config.DEFAULT_LIMITS
    probe = probe if isinstance(probe, dict) else {}
    rows = probe.get("nodes")
    rows = rows if isinstance(rows, list) else []
    max_nodes = _int(limits.get("max_nodes"), 32)

    nodes: list[dict[str, Any]] = []
    for row in rows[:max_nodes]:
        if not isinstance(row, dict):
            continue
        nodes.append({
            "id": _str_or_none(row.get("id")),
            "display_name": _str_or_none(row.get("display_name")),
            "role": _str_or_none(row.get("role")),
            "state": _str_or_none(row.get("state")),
            "enabled": _bool(row.get("enabled")),
            "optional": _bool(row.get("optional")),
            "has_model": _int(row.get("models_count"), 0) > 0,
            "model_family": _str_or_none(row.get("model_display")),
        })

    online = sum(1 for n in nodes if n["state"] == "ONLINE")
    counts: dict[str, int] = {}
    for n in nodes:
        key = n["state"] or "UNKNOWN"
        counts[key] = counts.get(key, 0) + 1
    warnings_total = sum(len(r.get("warnings") or [])
                         for r in rows if isinstance(r, dict))

    checked_at = probe.get("checked_at")
    age = None
    if checked_at is not None:
        try:
            age = max(0, int(time.time() - float(checked_at)))
        except (TypeError, ValueError):
            age = None
    return {
        "nodes_total": len(nodes),
        "nodes_online": online,
        "headline": f"{online} / {len(nodes)} nodes online",
        "state_counts": counts,
        "warnings_total": warnings_total,
        "nodes": nodes,
        "checked_at": _iso(checked_at),
        "cache_age_s": age,
        "stale": age is not None and age > 60,
    }


def project_superbrain(state: dict[str, Any] | None,
                       limits: dict[str, Any] | None = None) -> dict[str, Any]:
    """Project superbrain.public_state(probe=False).

    The heaviest projection in v1, because public_state() is the most exposing
    payload in the codebase. `serving` replaces the `can_*` affordances:
    advertising `can_engage`/`can_disengage` to a client that must never have
    lifecycle authority is an invitation, and `serving` carries the only part
    an external reader legitimately needs. `error_code` is a code; the raw
    `last_error` text never leaves."""
    limits = limits or nation_config.DEFAULT_LIMITS
    state = state if isinstance(state, dict) else {}
    asm = state.get("assembly")
    asm = asm if isinstance(asm, dict) else {}
    model = state.get("model")
    model = model if isinstance(model, dict) else {}
    rows = state.get("minds")
    rows = rows if isinstance(rows, list) else []
    max_minds = _int(limits.get("max_minds"), 16)

    minds: list[dict[str, Any]] = []
    for row in rows[:max_minds]:
        if not isinstance(row, dict):
            continue
        minds.append({
            "id": _str_or_none(row.get("id")),
            "display": _str_or_none(row.get("display")),
            "device": _str_or_none(row.get("device")),
            "backend": _str_or_none(row.get("backend")),
            "required": _bool(row.get("required")),
            "present": _bool(row.get("present")),
        })

    session_state = _str_or_none(state.get("state"))
    return {
        "capability": _str_or_none(state.get("capability")),
        "phase": _str_or_none(state.get("phase")),
        "experimental": _bool(state.get("experimental")),
        "state": session_state,
        "since": _str_or_none(state.get("since")),
        "session_id": _str_or_none(state.get("session_id")),
        "serving": session_state == STATE_READY,
        "assembly": {
            "present": _int(asm.get("present"), 0),
            "required": _int(asm.get("required"), 0),
            "complete": _bool(asm.get("complete")),
            "label": _str_or_none(asm.get("label")),
        },
        "minds": minds,
        "model": {
            "id": _str_or_none(model.get("id")),
            "display": _str_or_none(model.get("display")),
            "quantization": _str_or_none(model.get("quantization")),
            "context": _int(state.get("context"), 0) or None,
        },
        "requests": _int(state.get("requests"), 0),
        "model_reloads": _int(state.get("model_reloads"), 0),
        "elapsed_s": state.get("elapsed_s") if isinstance(
            state.get("elapsed_s"), (int, float)) else None,
        "assembly_ms": _int(state.get("assembly_ms"), 0) or None,
        "error_code": _str_or_none(state.get("error_code")),
        "stale": False,
    }


def project_training(projects: list[dict[str, Any]] | None,
                     jobs: list[dict[str, Any]] | None,
                     limits: dict[str, Any] | None = None,
                     stale: bool = False) -> dict[str, Any]:
    """Project training_projects.list_projects() + training_jobs.list_jobs().

    v1 discloses COUNTS ONLY for projects. Project names are operator-chosen
    and can describe confidential work, so they do not leave the machine in
    v1; when nation.training.projects.list arrives, name disclosure is an
    explicit opt-in configuration decision, not a default.

    `active[]` carries a node id (already public in nation.fleet.status) and
    no executor URL, no spec, no dataset version, no last_event text and no
    error text."""
    limits = limits or nation_config.DEFAULT_LIMITS
    projects = projects if isinstance(projects, list) else []
    jobs = jobs if isinstance(jobs, list) else []
    max_active = _int(limits.get("max_active_jobs"), 10)

    by_state: dict[str, int] = {}
    for job in jobs:
        if not isinstance(job, dict):
            continue
        key = _str_or_none(job.get("state")) or "UNKNOWN"
        by_state[key] = by_state.get(key, 0) + 1

    active: list[dict[str, Any]] = []
    for job in jobs:
        if not isinstance(job, dict) or not job.get("_active"):
            continue
        if len(active) >= max_active:
            break
        active.append({
            "job_id": _str_or_none(job.get("id")),
            "project_id": _str_or_none(job.get("_project_id")),
            "state": _str_or_none(job.get("state")),
            "node": _str_or_none(job.get("node")),
            "created_at": _str_or_none(job.get("created_at")),
            "stalled": _bool(job.get("stalled")),
            "executor_degraded": _bool(job.get("executor_degraded")),
        })

    active_total = sum(1 for j in jobs if isinstance(j, dict) and j.get("_active"))
    return {
        "projects_total": len(projects),
        "jobs": {"total": len(jobs), "active_total": active_total,
                 "by_state": by_state},
        "active": active,
        "stale": bool(stale),
    }


def project_nation(app: Any, version: Any) -> dict[str, Any]:
    return {"app": _str_or_none(app), "version": _str_or_none(version)}


def build_identity(nation: dict[str, Any] | None,
                   control_center: str) -> dict[str, Any]:
    """Compose nation.identity.

    Everything except `nation` is local knowledge (constants plus the
    installation's instance id), and `control_center` is the CHILD's report of
    its own request outcome - never upstream content. That is the single field
    the child contributes, and it is why nation.identity still answers when
    the Control Center is down.

    Deliberately absent, though all four are present in the Phase 2 reference
    server's tool_identity(): `pid`, `python`, `platform`, `root`. That
    server's client was us; this server's client is not."""
    return {
        "server": nation_config.SERVER_NAME,
        "server_version": nation_config.SERVER_VERSION,
        "schema_version": SCHEMA_VERSION,
        "capability_profile": nation_config.CAPABILITY_PROFILE,
        "instance_id": nation_config.instance_id(),
        "read_only": True,
        "nation": nation if isinstance(nation, dict) else {"app": None,
                                                           "version": None},
        "control_center": control_center,
        "tools": list(nation_config.V1_TOOLS),
        "generated_at": _now(),
    }


# ---------------------------------------------------------------------------
# Composer - the body of GET /api/nation/readonly-status
# ---------------------------------------------------------------------------

_training_lock = threading.Lock()
_training_cache: dict[str, Any] = {"at": 0.0, "value": None}


def _training_block(limits: dict[str, Any]) -> dict[str, Any]:
    """list_projects() is O(all records); cache it briefly so a polling client
    cannot turn a status read into a repeated full-corpus scan."""
    now = time.time()
    with _training_lock:
        cached = _training_cache["value"]
        age = now - float(_training_cache["at"])
        if cached is not None and age < TRAINING_CACHE_TTL_S:
            return dict(cached, stale=False)

    from adapters import training_jobs, training_projects
    projects = training_projects.list_projects()
    jobs: list[dict[str, Any]] = []
    for project in projects:
        pid = project.get("id")
        if not isinstance(pid, str):
            continue
        for job in training_jobs.list_jobs(pid):
            row = dict(job)
            row["_project_id"] = pid
            row["_active"] = job.get("state") in training_jobs.ACTIVE_STATES
            jobs.append(row)

    value = project_training(projects, jobs, limits)
    with _training_lock:
        _training_cache["at"] = now
        _training_cache["value"] = value
    return value


def reset_caches() -> None:
    """Test hook. Never called by the serving path."""
    with _training_lock:
        _training_cache["at"] = 0.0
        _training_cache["value"] = None


def readonly_status() -> dict[str, Any]:
    """The whole projected payload. The MCP child slices this per tool and
    adds nothing but its own `control_center` reachability field."""
    import cc_config
    from adapters import health, superbrain

    cfg = nation_config.load_config()
    limits = cfg["limits"]

    # force=False: an external client must never be able to trigger a
    # fleet-wide probe.
    probe = health.probe_all(force=False)
    # probe=False: the default (True) mutates session state. Load-bearing.
    sb = superbrain.public_state(probe=False)

    return {
        "schema_version": SCHEMA_VERSION,
        "generated_at": _now(),
        "nation": project_nation(cc_config.APP_NAME, cc_config.APP_VERSION),
        "fleet": project_fleet(probe, limits),
        "superbrain": project_superbrain(sb, limits),
        "training": _training_block(limits),
    }
