"""Synthetic Doctor R0 snapshots for deterministic tests and the R0 demo."""
from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

FIXTURE_DIR = Path(__file__).resolve().parent / "fixtures"
NOW = "2026-09-14T18:00:00Z"


def _worker_engine(**over):
    base = {
        "process_present": True,
        "pid": 4242,
        "start_time": "2026-09-14T12:00:00Z",
        "listener": {"present": True, "port": 8080, "bind": "0.0.0.0"},
        "http_health": {"status": 200, "class": "ONLINE"},
        "inference_proof": {"ok": True, "kind": "chat_completion", "warning": None},
        "served_model": "desktop-qwen",
        "configured_model": "desktop-qwen",
        "catalog_identity": None,
        "identity": "VERIFIED",
        "state": "READY",
    }
    for key, value in over.items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            base[key] = {**base[key], **value}
        else:
            base[key] = value
    return base


def _desktop_base(**over):
    node = {
        "node_id": "DESKTOP",
        "role": "independent_model_worker",
        "host": {
            "reachable": True,
            "physical_lan_address": "127.0.0.1",
            "route": "LAN 127.0.0.1/24",
            "interface": "Ethernet",
            "confidence": "observed",
        },
        "reins": {
            "reachable": True,
            "api_version": "6.5",
            "generation": 12,
            "lifecycle_capability": ["engine_status", "rpc_status"],
            "desired_intent": "RUNNING",
            "declaration_state": "DECLARED",
            "set_by": "OPERATOR",
            "self_healing": "OFF",
            "provenance": "reins_desired",
            "state": "AUTHENTICATED",
        },
        "engine": _worker_engine(),
        "reservation": {
            "ra1_reachable": True,
            "authenticated_snapshot": True,
            "state": "FREE",
            "fail_closed": False,
            "uncertainty": None,
        },
        "trusted_observation": {"status": "verified", "detail": "authenticated VERIFIED"},
        "rpc": {
            "kind": "rpc_sidecar",
            "sidecar_present": True,
            "sidecar_process": {"present": True, "pid": 9001, "image": "ggml-rpc-server.exe"},
            "sidecar_listener": {"present": True, "port": 50052},
            "superbrain_mind": "PRESENT",
            "coordinator_state": "READY",
            "distributed_model": "READY",
        },
    }
    for key, value in over.items():
        if isinstance(value, dict) and isinstance(node.get(key), dict):
            merged = dict(node[key])
            for inner_key, inner_value in value.items():
                if isinstance(inner_value, dict) and isinstance(merged.get(inner_key), dict):
                    merged[inner_key] = {**merged[inner_key], **inner_value}
                else:
                    merged[inner_key] = inner_value
            node[key] = merged
        else:
            node[key] = value
    return node


def snapshot(*nodes, observed_at=NOW):
    return {"observed_at": observed_at, "nodes": [deepcopy(n) for n in nodes]}


def test1_rpc_missing_only():
    """Worker healthy, RPC sidecar absent, Superbrain mind MISSING."""
    return snapshot(_desktop_base(rpc={
        "kind": "rpc_sidecar",
        "sidecar_present": False,
        "sidecar_process": {"present": False, "pid": None, "image": None},
        "sidecar_listener": {"present": False, "port": 50052},
        "superbrain_mind": "MISSING",
        "coordinator_state": "OFFLINE",
        "distributed_model": "OFFLINE",
    }))


def test2_desktop_manual_policy():
    """Runtime READY, durable DEFAULT/UNDECLARED/STOPPED, self-healing OFF."""
    return snapshot(_desktop_base(
        reins={
            "desired_intent": "STOPPED",
            "declaration_state": "UNDECLARED",
            "set_by": "DEFAULT",
            "self_healing": "OFF",
            "provenance": "durable_default",
        },
        rpc={
            "kind": "independent_model_worker",
            "sidecar_present": None,
            "superbrain_mind": "NOT_APPLICABLE",
            "coordinator_state": None,
            "distributed_model": "NOT_APPLICABLE",
        },
    ))


def test3_to_fail_closed():
    """Worker READY, inference healthy, authenticated TO 503."""
    return snapshot(_desktop_base(
        node_id="MSI",
        role="independent_model_worker",
        host={
            "physical_lan_address": "127.0.0.1",
            "route": "LAN 127.0.0.1/24",
            "interface": "Ethernet",
        },
        engine=_worker_engine(
            pid=5100,
            served_model="msi-qwen",
            configured_model="msi-qwen",
        ),
        trusted_observation={
            "status": "fail_closed_503",
            "detail": "authenticated HTTP 503 resident observation incomplete/unknown",
        },
        rpc={
            "kind": "independent_model_worker",
            "sidecar_present": None,
            "superbrain_mind": "NOT_APPLICABLE",
            "distributed_model": "NOT_APPLICABLE",
        },
    ))


def http_200_without_inference():
    return snapshot(_desktop_base(engine=_worker_engine(
        inference_proof={"ok": False, "kind": "chat_completion", "warning": "CHAT_PROBE_EMPTY"},
    ), rpc={"kind": "independent_model_worker", "sidecar_present": None,
            "superbrain_mind": "NOT_APPLICABLE", "distributed_model": "NOT_APPLICABLE"}))


def ready_process_gone():
    return snapshot(_desktop_base(engine=_worker_engine(
        process_present=False, pid=None,
        listener={"present": False},
        http_health={"status": 0, "class": "OFFLINE"},
        inference_proof={"ok": False, "warning": "CHAT_PROBE_FAILED"},
        state="READY",
    ), rpc={"kind": "independent_model_worker", "sidecar_present": None,
            "superbrain_mind": "NOT_APPLICABLE", "distributed_model": "NOT_APPLICABLE"}))


def listener_without_process():
    return snapshot(_desktop_base(engine=_worker_engine(
        process_present=False, pid=None,
        listener={"present": True, "port": 8080},
        http_health={"status": 200, "class": "ONLINE"},
        inference_proof={"ok": False, "warning": "CHAT_PROBE_FAILED"},
        state="UNKNOWN",
    ), rpc={"kind": "independent_model_worker", "sidecar_present": None,
            "superbrain_mind": "NOT_APPLICABLE", "distributed_model": "NOT_APPLICABLE"}))


def configured_served_mismatch():
    return snapshot(_desktop_base(engine=_worker_engine(
        served_model="other-alias",
        configured_model="desktop-qwen",
        identity="MISMATCH",
    ), rpc={"kind": "independent_model_worker", "sidecar_present": None,
            "superbrain_mind": "NOT_APPLICABLE", "distributed_model": "NOT_APPLICABLE"}))


def desired_running_runtime_stopped():
    return snapshot(_desktop_base(
        reins={"desired_intent": "RUNNING", "declaration_state": "DECLARED",
               "set_by": "OPERATOR", "self_healing": "OFF"},
        engine=_worker_engine(
            process_present=False, pid=None, state="STOPPED",
            listener={"present": False},
            http_health={"status": 0, "class": "OFFLINE"},
            inference_proof={"ok": False, "warning": "CHAT_PROBE_FAILED"},
        ),
        rpc={"kind": "independent_model_worker", "sidecar_present": None,
             "superbrain_mind": "NOT_APPLICABLE", "distributed_model": "NOT_APPLICABLE"},
    ))


def _independent(**over):
    return dict(
        rpc={"kind": "independent_model_worker", "sidecar_present": None,
             "superbrain_mind": "NOT_APPLICABLE", "distributed_model": "NOT_APPLICABLE"},
        **over,
    )


def fully_healthy_proven():
    return snapshot(_desktop_base(**_independent()))


def pid_only():
    return snapshot(_desktop_base(engine=_worker_engine(
        listener={"present": False},
        http_health={"status": 0, "class": "OFFLINE"},
        inference_proof={"ok": False, "warning": "CHAT_PROBE_FAILED"},
        state="UNKNOWN",
    ), **_independent()))


def listener_only():
    return snapshot(_desktop_base(engine=_worker_engine(
        process_present=False, pid=None, state="UNKNOWN",
        listener={"present": True, "port": 8080},
        http_health={"status": 0, "class": "OFFLINE"},
        inference_proof={"ok": False, "warning": "CHAT_PROBE_FAILED"},
    ), **_independent()))


def health_only():
    return snapshot(_desktop_base(engine=_worker_engine(
        process_present=False, pid=None, state="UNKNOWN",
        listener={"present": False},
        http_health={"status": 200, "class": "ONLINE"},
        inference_proof={"ok": None, "warning": None},
    ), **_independent()))


def all_unknown():
    return snapshot({
        "node_id": "DESKTOP",
        "host": {},
        "reins": {},
        "engine": {},
        "reservation": {},
        "trusted_observation": {},
        "rpc": {},
    })


def ready_without_pid():
    return snapshot(_desktop_base(engine=_worker_engine(pid=None), **_independent()))


def sidecar_present_mind_missing():
    return snapshot(_desktop_base(rpc={
        "kind": "rpc_sidecar",
        "sidecar_present": True,
        "sidecar_process": {"present": True, "pid": 9001, "image": "ggml-rpc-server.exe"},
        "sidecar_listener": {"present": True, "port": 50052},
        "superbrain_mind": "MISSING",
        "coordinator_state": "OFFLINE",
        "distributed_model": "OFFLINE",
    }))


NAMED = {
    "test1_rpc_missing_only": test1_rpc_missing_only,
    "test2_desktop_manual_policy": test2_desktop_manual_policy,
    "test3_to_fail_closed": test3_to_fail_closed,
    "http_200_without_inference": http_200_without_inference,
    "ready_process_gone": ready_process_gone,
    "listener_without_process": listener_without_process,
    "configured_served_mismatch": configured_served_mismatch,
    "desired_running_runtime_stopped": desired_running_runtime_stopped,
    "sidecar_present_mind_missing": sidecar_present_mind_missing,
    "fully_healthy_proven": fully_healthy_proven,
    "pid_only": pid_only,
    "listener_only": listener_only,
    "health_only": health_only,
    "all_unknown": all_unknown,
    "ready_without_pid": ready_without_pid,
}


def load(name):
    if name in NAMED:
        return NAMED[name]()
    path = FIXTURE_DIR / f"{name}.json"
    return json.loads(path.read_text(encoding="utf-8"))
