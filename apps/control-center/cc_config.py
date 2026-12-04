"""Control-center configuration.

Single sources of truth:
- Worker endpoints/models/backends/roles: coordinator.py (WORKERS, X1_LOCAL).
  NOT duplicated here.
- GUI-only metadata (display names, machine descriptions, capabilities,
  optional/shared flags) and server settings: control-center/config.json.

Env overrides (used by tests):
- CC_RUNS_DIR    — alternate runs directory. Honored consistently by every
  run-history reader and writer (cc_config, nation_config, coordinator).
- CC_CONFIG_PATH — alternate config.json
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

CONTROL_CENTER_DIR = Path(__file__).resolve().parent
REPO_ROOT = CONTROL_CENTER_DIR.parent

# Make the existing coordinator importable without moving it.
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import coordinator  # noqa: E402  (existing module, reused as-is)
import lab_facts  # noqa: E402

APP_NAME = "AI Nation Control Center"
APP_VERSION = "0.6.0"

RUNS_DIR = Path(os.environ.get("CC_RUNS_DIR") or (REPO_ROOT / "runs"))
CONFIG_PATH = Path(os.environ.get("CC_CONFIG_PATH") or (CONTROL_CENTER_DIR / "config.json"))


def runs_root_is_in_os_temp(runs_dir: Path | None = None) -> bool:
    """True only when the resolved run root IS the OS temp dir or a child of it.

    Resolved-path containment, not a textual prefix: a sibling directory whose
    name merely begins with the temp directory name (e.g. "Temp-backup" next
    to "Temp") is NOT inside it and must not trigger the temporary-root
    warning. The warning reports effective state; it does not guess which
    configuration produced it.
    """
    root = Path(runs_dir) if runs_dir is not None else RUNS_DIR
    resolved = root.resolve()
    temp = Path(tempfile.gettempdir()).resolve()
    return resolved == temp or temp in resolved.parents

_DEFAULT_CONFIG: dict[str, Any] = {
    "server": {"host": "127.0.0.1", "port": 8787},
    "health": {"cache_ttl_s": 10, "models_probe_timeout_s": 6},
    "nodes": {},
    "modes": [],
}


def load_config() -> dict[str, Any]:
    try:
        cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return dict(_DEFAULT_CONFIG)
    out = dict(_DEFAULT_CONFIG)
    out.update(cfg if isinstance(cfg, dict) else {})
    return out


CONFIG = load_config()


def worker_profiles() -> dict[str, dict[str, Any]]:
    """Coordinator worker profiles keyed by id (includes X1)."""
    return {w["id"]: w for w in list(coordinator.WORKERS) + [coordinator.X1_LOCAL]}


def _overlay_lifecycle_node(wid: str, o: dict[str, Any]) -> dict[str, Any]:
    """Lifecycle-only row from the existing nodes overlay.

    Used for an enabled overlay node with a reins_url that is not already a
    coordinator worker. This is not a second registry and must not be added
    to coordinator.WORKERS (council routing stays on worker_profiles()).
    """
    return {
        "id": wid,
        "display_name": o.get("display_name") or wid,
        "role": o.get("role"),
        "backend": o.get("backend"),
        "endpoint": o.get("endpoint") or o.get("base"),
        "health_url": o.get("health_url") or o.get("health"),
        "health_kind": o.get("health_kind"),
        "configured_model": o.get("configured_model") or o.get("model"),
        "machine": o.get("machine"),
        "capabilities": o.get("capabilities") or [],
        "optional": bool(o.get("optional", False)),
        "shared_machine": bool(o.get("shared_machine", False)),
        "enabled": bool(o.get("enabled", True)),
        "reins_url": o.get("reins_url"),
        "reins_optional": bool(o.get("reins_optional", False)),
        "reins_absent_presentation": o.get("reins_absent_presentation"),
        "reins_absent_reason": o.get("reins_absent_reason"),
        "models_endpoint_semantics": o.get("models_endpoint_semantics"),
        "always_warnings": list(o.get("always_warnings") or []),
        "external_admission": o.get("external_admission", "DISABLED"),
        "health_chat_probe": bool(o.get("health_chat_probe")),
        "opt_in_models": list(o.get("opt_in_models") or []),
        "forbid_surprise_model_swap": bool(o.get("forbid_surprise_model_swap")),
        **({k: o[k] for k in ("physical", "environments", "environment_fresh_s")
            if k in o}),
    }


def node_definitions() -> list[dict[str, Any]]:
    """Merged node view: coordinator profile + GUI overlay. Read-only.

    Coordinator workers remain the council / routing roster (worker_profiles /
    coordinator.WORKERS). An enabled overlay node that has a reins_url and is
    not already a worker is included here as a lifecycle-managed node only.
    That uses the existing nodes overlay contract; it is not a second registry
    and must not be added to coordinator.WORKERS.
    """
    overlay = CONFIG.get("nodes") or {}
    profiles = worker_profiles()
    nodes = []
    for wid, w in profiles.items():
        o = overlay.get(wid) or {}
        nodes.append(
            {
                "id": wid,
                "display_name": o.get("display_name") or w.get("name") or wid,
                "role": w.get("role"),
                "backend": w.get("backend"),
                "endpoint": w.get("base"),
                "health_url": w.get("health"),
                "health_kind": w.get("health_kind"),
                "configured_model": w.get("model"),
                "machine": o.get("machine"),
                "capabilities": o.get("capabilities") or [],
                "optional": bool(o.get("optional", False)),
                "shared_machine": bool(o.get("shared_machine", False)),
                "enabled": bool(o.get("enabled", True)),
                "reins_url": o.get("reins_url"),
                # Phase 6.6: a node whose agent may legitimately not be
                # deployed yet. Only the Mac carries this; a Windows worker
                # without REINS is a fault, not a pre-deployment state.
                "reins_optional": bool(o.get("reins_optional", False)),
                "reins_absent_presentation": o.get("reins_absent_presentation"),
                "reins_absent_reason": o.get("reins_absent_reason"),
                "models_endpoint_semantics": o.get("models_endpoint_semantics"),
                "always_warnings": list(w.get("always_warnings") or []),
                # Mac lab-brain R0: chat probe + pin/opt-in metadata from worker profile.
                "external_admission": o.get("external_admission", "DISABLED"),
                "health_chat_probe": bool(w.get("health_chat_probe") or o.get("health_chat_probe")),
                "opt_in_models": list(w.get("opt_in_models") or o.get("opt_in_models") or []),
                "forbid_surprise_model_swap": bool(
                    w.get("forbid_surprise_model_swap") or o.get("forbid_surprise_model_swap")
                ),
                # M1 adaptive node: one physical node, several boot environments.
                # Absent for every other node; absent here = feature off.
                **({k: o[k] for k in ("physical", "environments", "environment_fresh_s")
                    if k in o}),
            }
        )
    for wid, o in overlay.items():
        if wid in profiles or not isinstance(o, dict):
            continue
        if not o.get("reins_url") or o.get("enabled") is not True:
            continue
        nodes.append(_overlay_lifecycle_node(wid, o))
    return nodes


def modes() -> list[dict[str, Any]]:
    from deep_profile import selectable, mode
    import deep_desktop_profile
    result = list(CONFIG.get("modes") or [])
    if selectable():
        result.append(mode())
    if deep_desktop_profile.selectable() and \
            not any(m.get("id") == deep_desktop_profile.MODE for m in result):
        result.append(deep_desktop_profile.mode())
    return result


def inference_endpoint_nodes(endpoint: str) -> list[str]:
    """Alternate model endpoints share their physical node's reservation."""
    from deep_profile import ENDPOINT, NODE, selectable
    endpoint = endpoint.rstrip('/')
    nodes = [row['id'] for row in node_definitions()
             if str(row.get('endpoint') or '').rstrip('/') == endpoint]
    if endpoint == ENDPOINT and selectable():
        nodes.append(NODE)
    return nodes


def verified_facts() -> dict[str, list[str]]:
    return lab_facts.VERIFIED_LAB_FACTS


def safe_config() -> dict[str, Any]:
    """Non-secret configuration for the GUI."""
    from adapters import orchestration

    policy = orchestration.public_policy()
    return {
        "app": APP_NAME,
        "version": APP_VERSION,
        "server": CONFIG.get("server", {}),
        "health": CONFIG.get("health", {}),
        "auto_wake": {"enabled": policy["auto_wake_enabled"],
                      "restore_after_job": policy["restore_after_job"],
                      "nodes": policy["nodes"]},
        "nodes": node_definitions(),
        "modes": modes(),
        "runs_dir": str(RUNS_DIR),
    }
