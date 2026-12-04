"""Independently established execution identity from passive facts only.

Never initializes Superbrain session state. Never hashes files, probes
networks, or treats catalog/config assertions as measured identity.
"""
from __future__ import annotations

import copy
import hashlib
import json
from typing import Any


def _canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def topology_fingerprint(placement: dict[str, Any] | None) -> str | None:
    """Derived participant/layout digest only when placement was verified.

    Configured device tokens alone are not physical accelerator identity and
    are omitted. Participant network addresses and observed layer ranges are
    layout facts already recorded on the session at READY.
    """
    if not isinstance(placement, dict) or not placement.get("verified"):
        return None
    rows = placement.get("rows")
    if not isinstance(rows, list) or not rows:
        return None
    payload = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        payload.append({
            "id": row.get("id"),
            "address": row.get("address"),
            "backend": row.get("backend"),
            "transport": row.get("transport"),
            "layer_count": row.get("layer_count"),
            "first_layer": row.get("first_layer"),
            "last_layer": row.get("last_layer"),
            "resident": row.get("resident"),
        })
    if not payload:
        return None
    return hashlib.sha256(_canonical(payload).encode()).hexdigest()


def launch_model_path(argv: list | None) -> str | None:
    """Model path actually present on the recorded launch argv, if any."""
    if not isinstance(argv, list):
        return None
    for i, part in enumerate(argv):
        if part in {"-m", "--model"} and i + 1 < len(argv):
            path = argv[i + 1]
            if isinstance(path, str) and 1 <= len(path) <= 1024:
                return path
    return None


def from_superbrain_session(session: dict[str, Any] | None) -> dict[str, Any]:
    """Map a bound Superbrain session copy to identity facts.

    runtime_sha256 was computed at launch into the session; this function never
    re-hashes. Accelerator/device physical IDs remain unknown. Catalog model
    SHA is never promoted.
    """
    out: dict[str, Any] = {}
    if not isinstance(session, dict) or not session.get("session_id"):
        return out
    runtime = session.get("runtime_sha256")
    if isinstance(runtime, str) and len(runtime) == 64 and all(
            c in "0123456789abcdef" for c in runtime):
        out["runtime_build"] = runtime
    path = launch_model_path(session.get("argv"))
    if path:
        out["model_path"] = path
    topo = topology_fingerprint(session.get("placement"))
    if topo:
        out["topology_fingerprint"] = topo
    return out


def normalize_memory_telemetry(payload: dict[str, Any] | None, *, at: str | None,
                               source: str, node_id: str | None = None,
                               incarnation: dict[str, Any] | None = None
                               ) -> dict[str, Any] | None:
    """Project authenticated /system/telemetry into the MemoryDomains seam.

    Unparseable or absent counters yield no sample (caller leaves unknown).
    CUDA/Vulkan views of one physical device collapse to one accelerator pool.
    """
    if not isinstance(payload, dict):
        return None
    telemetry = payload.get("telemetry") if "telemetry" in payload else payload
    if not isinstance(telemetry, dict) or telemetry.get("available") is False:
        return None
    system = None
    memory = telemetry.get("memory")
    if isinstance(memory, dict):
        total = memory.get("total_bytes")
        free = memory.get("free_bytes")
        if free is None and memory.get("available_bytes") is not None:
            free = memory.get("available_bytes")
        used = memory.get("used_bytes")
        if used is None and isinstance(total, int) and isinstance(free, int) and free <= total:
            used = total - free
        system = {"total_bytes": total, "free_bytes": free, "used_bytes": used}
        if memory.get("commit_limit_bytes") is not None or memory.get("commit_available_bytes") is not None:
            system["commit_limit_bytes"] = memory.get("commit_limit_bytes")
            system["commit_available_bytes"] = memory.get("commit_available_bytes")
            system["commit_used_bytes"] = memory.get("commit_used_bytes")
    accelerator = None
    device_identity = None
    accelerator_reason = None
    # Discrete VRAM if explicitly present; never invent from GPU name alone.
    accel = telemetry.get("accelerator") or telemetry.get("vram")
    if isinstance(accel, dict) and any(accel.get(k) is not None for k in (
            "total_bytes", "free_bytes", "used_bytes")):
        accelerator = {k: accel.get(k) for k in ("total_bytes", "free_bytes", "used_bytes")}
        device_identity = accel.get("device_id") or accel.get("physical_id") or accel.get("name")
    # Deduplicate CUDA/Vulkan sibling views of the same physical pool.
    views = telemetry.get("accelerator_views")
    if isinstance(views, list) and views:
        pools: dict[str, dict] = {}
        for view in views:
            if not isinstance(view, dict):
                continue
            key = str(view.get("physical_id") or view.get("device_id") or view.get("name") or "")
            if not key:
                continue
            existing = pools.get(key)
            if existing is None:
                pools[key] = {k: view.get(k) for k in ("total_bytes", "free_bytes", "used_bytes")}
                pools[key]["_id"] = key
            else:
                # Same physical device: keep first counters; do not create a second pool.
                pass
        if len(pools) == 1:
            only = next(iter(pools.values()))
            accelerator = {k: only.get(k) for k in ("total_bytes", "free_bytes", "used_bytes")}
            device_identity = only.get("_id")
        elif len(pools) > 1:
            # Fail closed: do not pick an arbitrary device among distinct pools.
            accelerator = None
            device_identity = None
            accelerator_reason = "multiple_distinct_accelerator_views"
    gpu = telemetry.get("gpu")
    # Do not invent a device id after fail-closed multi-view ambiguity.
    if (device_identity is None and accelerator_reason is None
            and isinstance(gpu, dict) and gpu.get("available")):
        device_identity = gpu.get("name")
    if system is None and accelerator is None and accelerator_reason is None:
        return None
    sample = {"at": at or payload.get("at"), "source": source, "system": system,
              "accelerator": accelerator, "device_identity": device_identity,
              "node_id": node_id or payload.get("node_id"),
              "incarnation": copy.deepcopy(incarnation) if incarnation else None}
    if accelerator_reason is not None:
        sample["accelerator_reason"] = accelerator_reason
    return sample
