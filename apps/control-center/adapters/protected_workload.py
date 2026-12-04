"""Generic PROTECTED-WORKLOAD guard (brief 1B).

A protected workload is any long-running operator-declared job that must not
be disturbed — tonight it is the DESKTOP JTAG dump under Kimi, but the model
is generic so nothing hard-codes "Kimi" into the architecture. The guard
answers one question deterministically:

    may this action proceed on this node right now, given what is protected?

It NEVER stops, signals, or frees anything (same structural rule as
training_nodes). It only refuses. It is pure given (config, observed facts,
action), so the deterministic suite drives it with injected facts — no live
process scan.

Config: protected-workloads.json (env CC_PROTECTED_WORKLOADS_PATH). Each
entry carries INDEPENDENTLY configurable restrictions:

    {"id": "...", "node": "DESKTOP",
     "match": {"process_name": "kimi", "pid": 1234,
               "evidence_file": "<local-path>\\jtag\\dump.bin"},
     "forbid_reboot": true, "forbid_logoff": true,
     "forbid_process_termination": true, "forbid_usb_reset": true,
     "forbid_driver_change": true,
     "forbid_gpu_work": false,        # GPU/AI work is NOT blocked by default
     "require_progress": true,        # health check, not a blocker
     "note": "..."}

`match` fields are ANY-of hints the node executor reports back as observed
sightings ({..., present: bool, advancing: bool}); the guard confirms
presence/progress, it does not itself scan. An action declares what it would
do (ACTION_FLAGS); each flag is refused only when the workload sets the
matching restriction. GPU work is permitted unless `forbid_gpu_work` is set —
a JTAG dump running at ~50 Hz does not reserve the machine. `require_progress`
surfaces a warning when the workload is not confirmed advancing, but never
adds a refusal beyond the configured restrictions.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any


def config_path() -> Path:
    override = os.environ.get("CC_PROTECTED_WORKLOADS_PATH")
    if override:
        return Path(override)
    import cc_config
    return cc_config.CONTROL_CENTER_DIR / "protected-workloads.json"


class ProtectedWorkloadConfigError(Exception):
    """Config file exists but cannot be trusted as policy."""

    def __init__(self, code: str, detail: str):
        self.code = code
        self.detail = detail
        super().__init__(detail)


def load_config() -> list[dict[str, Any]]:
    """Load protected workloads.

    Absent optional policy file -> empty list (no refusals from this source).
    File exists but unreadable/malformed -> ProtectedWorkloadConfigError
    (never silently treated as no policy).
    """
    path = config_path()
    if not path.exists():
        return []
    try:
        loaded = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        raise ProtectedWorkloadConfigError(
            "PROTECTED_WORKLOAD_UNREADABLE",
            f"protected-workloads config at {path} exists but is "
            f"unreadable or malformed: {type(exc).__name__}: {exc}",
        ) from exc
    if not isinstance(loaded, (dict, list)):
        raise ProtectedWorkloadConfigError(
            "PROTECTED_WORKLOAD_UNREADABLE",
            f"protected-workloads config at {path} is malformed: "
            "expected object or list",
        )
    items = loaded.get("workloads") if isinstance(loaded, dict) else loaded
    if items is None:
        return []
    if not isinstance(items, list):
        raise ProtectedWorkloadConfigError(
            "PROTECTED_WORKLOAD_UNREADABLE",
            f"protected-workloads config at {path} is malformed: "
            "workloads must be a list",
        )
    return [w for w in items if isinstance(w, dict)]


def workloads_for_node(node_id: str) -> list[dict[str, Any]]:
    return [w for w in load_config() if str(w.get("node")) == node_id]


def _observed_presence(workload: dict[str, Any],
                       observed: list[dict[str, Any]]) -> str:
    """Match a configured workload against the executor's observed list.
    Returns "PRESENT" | "ABSENT" | "UNKNOWN". A match is by any provided hint
    (id, process_name, pid, evidence_file)."""
    match = workload.get("match") or {}
    wid = workload.get("id")
    if not observed:
        return "UNKNOWN"
    for obs in observed:
        if not isinstance(obs, dict):
            continue
        if wid is not None and obs.get("id") == wid:
            return "PRESENT" if obs.get("present") else "ABSENT"
        for key in ("process_name", "pid", "evidence_file"):
            want = match.get(key)
            if want is not None and obs.get(key) == want:
                return "PRESENT" if obs.get("present") else "ABSENT"
    return "UNKNOWN"


# An action declares what it would DO; each flag maps to the workload
# restriction that forbids it. Restrictions are INDEPENDENTLY configurable per
# workload — GPU work is NOT inherently blocked; a workload blocks GPU work
# only if it sets forbid_gpu_work. `require_progress` is a health check, not a
# blanket blocker.
ACTION_TO_RESTRICTION = {
    "requires_reboot": "forbid_reboot",
    "requires_logoff": "forbid_logoff",
    "requires_process_termination": "forbid_process_termination",
    "requires_usb_reset": "forbid_usb_reset",
    "requires_driver_change": "forbid_driver_change",
    "uses_gpu": "forbid_gpu_work",
}
ACTION_FLAGS = tuple(ACTION_TO_RESTRICTION)
RESTRICTION_FLAGS = tuple(ACTION_TO_RESTRICTION.values()) + ("require_progress",)


def _observed_advancing(workload: dict[str, Any],
                        observed: list[dict[str, Any]]) -> Any:
    """From the executor's sighting: is the workload advancing? True / False /
    None (present but progress unknown, or no sighting)."""
    match = workload.get("match") or {}
    wid = workload.get("id")
    for obs in observed:
        if not isinstance(obs, dict):
            continue
        matched = (wid is not None and obs.get("id") == wid) or any(
            match.get(k) is not None and obs.get(k) == match.get(k)
            for k in ("process_name", "pid", "evidence_file"))
        if matched:
            return obs.get("advancing")
    return None


def _progress_status(presence: str, advancing: Any) -> str:
    if presence != "PRESENT":
        return "ABSENT" if presence == "ABSENT" else "UNKNOWN"
    if advancing is True:
        return "ADVANCING"
    if advancing is False:
        return "STALLED"
    return "UNKNOWN_PROGRESS"


def evaluate(node_id: str, action: dict[str, Any], *,
             observed: list[dict[str, Any]] | None = None,
             ) -> dict[str, Any]:
    """The guard. `action` declares what it would do (any of ACTION_FLAGS).
    `observed` is the node executor's reported protected-workload sightings
    (from /train/facts.protected_observed) — injected in tests.

    A restriction refuses its mapped action ONLY when the workload configures
    that restriction. GPU work is permitted unless `forbid_gpu_work` is set —
    a healthy dumping-at-50Hz JTAG job does not reserve the machine.
    `require_progress` surfaces a health warning when the workload is not
    confirmed advancing, but it never adds refusals beyond the configured
    restrictions. A restriction lifts only when the workload is confirmed
    ABSENT (positively finished); PRESENT or UNKNOWN keeps it in force.

    Returns {allowed, refusals, warnings, checked, node, action}."""
    observed = observed or []
    workloads = workloads_for_node(node_id)
    refusals: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    checked: list[dict[str, Any]] = []

    for w in workloads:
        presence = _observed_presence(w, observed)
        advancing = _observed_advancing(w, observed)
        progress = _progress_status(presence, advancing)
        checked.append({"id": w.get("id"), "presence": presence,
                        "advancing": advancing, "progress": progress,
                        "restrictions": {r: bool(w.get(r))
                                         for r in RESTRICTION_FLAGS}})

        # a configured restriction is IN FORCE unless the workload is
        # positively gone; then it lifts (nothing left to protect)
        in_force = presence != "ABSENT"
        if in_force:
            for action_flag, restriction in ACTION_TO_RESTRICTION.items():
                if action.get(action_flag) and w.get(restriction):
                    refusals.append({
                        "code": restriction.upper(), "workload": w.get("id"),
                        "detail": f"{w.get('id')} on {node_id} sets "
                                  f"{restriction}=true; the action "
                                  f"({action_flag}) is refused"})

        # progress is a health check, NOT a blocker: warn only, never refuse
        if w.get("require_progress") and progress not in ("ADVANCING",):
            warnings.append({
                "code": "PROGRESS_UNCONFIRMED", "workload": w.get("id"),
                "progress": progress,
                "detail": f"{w.get('id')} on {node_id} requires progress but "
                          f"the executor reports {progress} — verify the dump "
                          "is advancing; this is a health warning, not a block"})
    return {"allowed": not refusals, "refusals": refusals,
            "warnings": warnings, "checked": checked, "node": node_id,
            "action": {k: bool(action.get(k)) for k in ACTION_FLAGS}}


def guard_training(node_id: str, facts: dict[str, Any]) -> list[dict[str, Any]]:
    """Refusal source for training_nodes.hard_refusals: a training run USES
    THE GPU. It is refused ONLY if a protected workload sets forbid_gpu_work
    (the JTAG job does not — it dumps at ~50 Hz and does not contend). A
    require_progress warning is surfaced but does not block."""
    observed = ((facts.get("executor") or {}).get("protected_observed")
                if isinstance(facts.get("executor"), dict) else None) or []
    result = evaluate(node_id, {"uses_gpu": True}, observed=observed)
    return [{"code": r["code"], "owner": "PROTECTED WORKLOAD",
             "detail": r["detail"]} for r in result["refusals"]]
