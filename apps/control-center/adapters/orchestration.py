"""Strict, persisted operator policy for remote worker orchestration."""

from __future__ import annotations

import copy
import json
import os
import threading
from pathlib import Path
from typing import Any

import cc_config

# Nodes are whatever this installation registered, never a laboratory roster.
ALLOWED_NODES = frozenset(cc_config.worker_profiles().keys())
DEFAULT_POLICY: dict[str, Any] = {
    "version": 1,
    "auto_wake_enabled": False,
    "restore_after_job": True,
    "nodes": {},
}
_lock = threading.RLock()


def policy_path() -> Path:
    override = os.environ.get("CC_ORCHESTRATION_POLICY_PATH")
    configured = cc_config.CONFIG.get("orchestration_policy_file")
    return Path(override or configured or
                (cc_config.CONTROL_CENTER_DIR / "orchestration-policy.json"))


def _validate(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict) or set(value) != {
            "version", "auto_wake_enabled", "restore_after_job", "nodes"}:
        return None
    if value.get("version") != 1:
        return None
    if type(value.get("auto_wake_enabled")) is not bool:
        return None
    if type(value.get("restore_after_job")) is not bool:
        return None
    nodes = value.get("nodes")
    if not isinstance(nodes, dict) or set(nodes) != ALLOWED_NODES:
        return None
    if any(type(nodes.get(node)) is not bool for node in ALLOWED_NODES):
        return None
    return copy.deepcopy(value)


def _read() -> tuple[dict[str, Any], str]:
    try:
        parsed = json.loads(policy_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return copy.deepcopy(DEFAULT_POLICY), "DEFAULT_MISSING"
    except (OSError, json.JSONDecodeError, ValueError, TypeError):
        return copy.deepcopy(DEFAULT_POLICY), "DEFAULT_CORRUPT"
    valid = _validate(parsed)
    if valid is None:
        return copy.deepcopy(DEFAULT_POLICY), "DEFAULT_INVALID"
    return valid, "PERSISTED"


_policy, _source = _read()


def get_policy() -> dict[str, Any]:
    with _lock:
        out = copy.deepcopy(_policy)
        out["source"] = _source
        return out


def snapshot() -> dict[str, Any]:
    policy = get_policy()
    policy.pop("source", None)
    return policy


def public_policy() -> dict[str, Any]:
    p = get_policy()
    return {
        "auto_wake_enabled": p["auto_wake_enabled"],
        "restore_after_job": p["restore_after_job"],
        "nodes": copy.deepcopy(p["nodes"]),
        "source": p["source"],
    }


def _persist(next_policy: dict[str, Any]) -> None:
    path = policy_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(next_policy, indent=2) + "\n", encoding="utf-8")
    temp.replace(path)


def _commit(next_policy: dict[str, Any]) -> dict[str, Any]:
    global _policy, _source
    valid = _validate(next_policy)
    if valid is None:
        raise ValueError("invalid orchestration policy")
    with _lock:
        _persist(valid)
        _policy = valid
        _source = "PERSISTED"
        return public_policy()


def _update(mutator) -> dict[str, Any]:
    """Serialize read/modify/write so concurrent operator toggles cannot clobber."""
    with _lock:
        next_policy = copy.deepcopy(_policy)
        mutator(next_policy)
        return _commit(next_policy)


def set_auto_wake(enabled: bool) -> dict[str, Any]:
    if type(enabled) is not bool:
        raise ValueError("enabled must be boolean")
    return _update(lambda value: value.__setitem__("auto_wake_enabled", enabled))


def set_restore(enabled: bool) -> dict[str, Any]:
    if type(enabled) is not bool:
        raise ValueError("enabled must be boolean")
    return _update(lambda value: value.__setitem__("restore_after_job", enabled))


def set_node_allowed(node_id: str, allowed: bool) -> dict[str, Any]:
    node = str(node_id or "").upper()
    if node not in ALLOWED_NODES:
        raise ValueError("node is not eligible for remote AUTO WAKE")
    if type(allowed) is not bool:
        raise ValueError("allowed must be boolean")
    return _update(lambda value: value["nodes"].__setitem__(node, allowed))


def _reload_for_tests() -> dict[str, Any]:
    global _policy, _source
    with _lock:
        _policy, _source = _read()
        return get_policy()
