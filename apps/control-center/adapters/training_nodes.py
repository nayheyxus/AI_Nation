"""TRAINING Phase 2 — node facts and hard conflict refusals.

The scheduler philosophy (training/ARCHITECTURE.md §4): a validating advisor.
The operator names the node in the JobSpec; this module answers whether that
node may train RIGHT NOW, with the actual reason when it may not.

THE STRUCTURAL SAFETY RULE: this module (and the whole training subsystem)
has no code path that stops, signals, restarts or disengages anything. It
READS state from the subsystems that own processes — REINS for production
engines, the Superbrain adapter for the distributed model — and refuses with
the owning subsystem named. Freeing a node is always a human act performed in
that subsystem's own panel. `tests/test_training_phase2.py` greps this
property into permanence.

Seams (monkeypatched by the deterministic suite):
  _executor_facts(url)      -> (ok, facts|detail)     HTTP GET /train/facts
  _reins_engine_state(node) -> "RUNNING"|"STOPPED"|"UNKNOWN"|"UNMANAGED"
  _superbrain_view()        -> {"state": ..., "required_minds": [...]}
"""

from __future__ import annotations

import json
import os
from typing import Any
from urllib import error as urlerror
from urllib import request as urlrequest

from adapters import training_projects as tp

EXECUTORS_ENV = "CC_TRAINING_EXECUTORS"   # JSON {"DESKTOP": "http://..."} for tests

# States in which a Superbrain participant must never be trained on.
SUPERBRAIN_BUSY = ("READY", "ASSEMBLING", "THINKING")


# ---------------------------------------------------------------------------
# Seams
# ---------------------------------------------------------------------------

def _executor_facts(url: str) -> tuple[bool, Any]:
    try:
        with urlrequest.urlopen(url.rstrip("/") + "/train/facts",
                                timeout=4) as response:
            return True, json.loads(response.read().decode("utf-8"))
    except (urlerror.URLError, OSError, ValueError, json.JSONDecodeError) as exc:
        return False, f"{type(exc).__name__}: {exc}"


def _reins_engine_state(node_id: str) -> str:
    """Read-only view of the production engine on a node, via the subsystem
    that owns it (reins_ops engine states: STOPPED/STARTING/LOADING/READY/
    ERROR/UNKNOWN). Failures degrade to UNKNOWN — which REFUSES (an unknown
    engine state is not a free GPU)."""
    try:
        from adapters import reins_ops
        status = reins_ops.status(node_id, force=False)
        state = str(((status or {}).get("engine") or {}).get("state")
                    or "UNKNOWN").upper()
        return state if state else "UNKNOWN"
    except Exception:
        return "UNKNOWN"


def _superbrain_view() -> dict[str, Any]:
    """Read-only: what Superbrain is doing and which minds its ACTIVE model
    requires. Never engages, never disengages."""
    try:
        from adapters import superbrain
        state = superbrain.public_state(probe=False)
        return {"state": state.get("state"),
                "required_minds": [m.get("id") for m in
                                   superbrain.required_minds()]}
    except Exception:
        return {"state": None, "required_minds": []}


# ---------------------------------------------------------------------------
# Executor registry
# ---------------------------------------------------------------------------

def read_training_config() -> tuple[dict[str, Any] | None, str | None]:
    """Load <root>/training.json, returning (config, error).

    BOM-tolerant: read with utf-8-sig so a file written by Windows PowerShell
    5.1 (which prepends a UTF-8 BOM) parses cleanly. A MISSING file is
    (None, None) — legitimately unconfigured. A file that EXISTS but cannot be
    read or parsed is (None, "<why>") so the configuration never silently
    disappears; callers surface that as a diagnostic refusal, not as
    'unconfigured'."""
    path = tp.root() / "training.json"
    try:
        raw = path.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        return None, None
    except OSError as exc:
        return None, f"training.json could not be read: {exc}"
    try:
        cfg = json.loads(raw)
    except (json.JSONDecodeError, ValueError) as exc:
        return None, f"training.json is not valid JSON: {exc}"
    if not isinstance(cfg, dict):
        return None, "training.json is not a JSON object"
    return cfg, None


def executor_url(node_id: str) -> str | None:
    override = os.environ.get(EXECUTORS_ENV)
    if override:
        try:
            table = json.loads(override)
            return table.get(node_id)
        except (json.JSONDecodeError, ValueError):
            return None
    cfg, _err = read_training_config()
    if cfg is None:
        return None
    return (cfg.get("executors") or {}).get(node_id)


# ---------------------------------------------------------------------------
# Facts + conflicts
# ---------------------------------------------------------------------------

def node_facts(node_id: str) -> dict[str, Any]:
    """Everything observed about a node's fitness to train, none of it
    assumed. Absent facts are absent, not defaulted."""
    url = executor_url(node_id)
    _cfg, cfg_err = ((None, None) if os.environ.get(EXECUTORS_ENV)
                     else read_training_config())
    facts: dict[str, Any] = {
        "node": node_id,
        "executor_url": url,
        "executor_config_error": cfg_err,
        "executor_reachable": False,
        "executor": None,
        "vram_total_gb": None,
        "vram_free_gb": None,
        "reins_engine": _reins_engine_state(node_id),
        "superbrain": _superbrain_view(),
    }
    if url:
        ok, payload = _executor_facts(url)
        if ok and isinstance(payload, dict):
            facts["executor_reachable"] = True
            facts["executor"] = payload
            gpu = payload.get("gpu") or {}
            facts["vram_total_gb"] = gpu.get("vram_total_gb")
            facts["vram_free_gb"] = gpu.get("vram_free_gb")
        else:
            facts["executor_error"] = payload
    return facts


def hard_refusals(node_id: str, facts: dict[str, Any]) -> list[dict[str, str]]:
    """Non-overridable refusals, each naming the OWNING subsystem and the
    place where a human can change the situation. Nothing here frees
    anything."""
    refusals: list[dict[str, str]] = []

    sb = facts.get("superbrain") or {}
    if sb.get("state") in SUPERBRAIN_BUSY and node_id in (sb.get("required_minds") or []):
        refusals.append({
            "code": "SUPERBRAIN_PARTICIPANT",
            "owner": "SUPERBRAIN",
            "detail": f"{node_id} is a required mind of the active Superbrain "
                      f"model and SUPERBRAIN is {sb.get('state')} — training "
                      "will not evict it. Disengage Superbrain yourself, in "
                      "its own panel, if that is what you want."})

    engine = str(facts.get("reins_engine") or "UNKNOWN")
    if engine in ("READY", "STARTING", "LOADING"):
        refusals.append({
            "code": "PRODUCTION_ENGINE_SERVING",
            "owner": "REINS OPERATIONS",
            "detail": f"the production engine on {node_id} is {engine} — "
                      "training will not stop it. Stop it in REINS "
                      "OPERATIONS first if that is what you want."})
    elif engine != "STOPPED":  # UNKNOWN, ERROR, anything unexpected
        refusals.append({
            "code": "ENGINE_STATE_UNKNOWN",
            "owner": "REINS OPERATIONS",
            "detail": f"the production engine on {node_id} reports {engine} — "
                      "that is not a verified-free GPU. Resolve it in REINS "
                      "OPERATIONS."})

    if not facts.get("executor_url"):
        cfg_err = facts.get("executor_config_error")
        if cfg_err:
            refusals.append({
                "code": "TRAINING_CONFIG_UNREADABLE",
                "owner": "TRAINING",
                "detail": f"training.json exists but could not be used for "
                          f"{node_id}: {cfg_err}. The executor configuration "
                          "did not silently disappear — fix the file (rewrite "
                          "it UTF-8 without a BOM and valid JSON, e.g. via "
                          "training\\executor\\bootstrap\\Register-Training"
                          "Executor.ps1) and retry."})
        else:
            refusals.append({
                "code": "EXECUTOR_UNCONFIGURED",
                "owner": "TRAINING",
                "detail": f"no training executor is configured for {node_id} "
                          "(training.json executors)"})
    elif not facts.get("executor_reachable"):
        refusals.append({
            "code": "EXECUTOR_UNREACHABLE",
            "owner": "TRAINING",
            "detail": f"the training executor on {node_id} did not answer: "
                      f"{facts.get('executor_error')}"})

    # Generic protected-workload guard (JTAG etc.). Adds refusals only where
    # the operator declared a protected workload on this node. Fail CLOSED:
    # a broken/unreadable configured policy or an unexpected guard crash
    # becomes a typed refusal — never a silent allow.
    try:
        from adapters import protected_workload
        refusals.extend(protected_workload.guard_training(node_id, facts))
    except Exception as exc:
        from adapters import protected_workload as _pw
        if isinstance(exc, _pw.ProtectedWorkloadConfigError):
            refusals.append({
                "code": exc.code,
                "owner": "PROTECTED WORKLOAD",
                "detail": exc.detail,
            })
        else:
            refusals.append({
                "code": "OWNERSHIP_UNKNOWN",
                "owner": "PROTECTED WORKLOAD",
                "detail": (
                    f"protected-workload guard failed closed on {node_id}: "
                    f"{type(exc).__name__}: {exc} — ownership/presence is "
                    "UNKNOWN while policy requires certainty"
                ),
            })

    return refusals
