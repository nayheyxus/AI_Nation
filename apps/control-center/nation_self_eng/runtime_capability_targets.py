"""Authoritative NVIDIA llama.cpp binaries Doctor may attest.

Paths come from reins-config.desktop.json / reins-config.msi.json `rpc.executable`.
Engine `executable` is null on both nodes: llama-server is launched via
start-worker.cmd and is NOT a Doctor-authoritative path.

ggml-rpc-server.exe is the approved CUDA RPC image. It is NOT a list-and-exit
binary: invoking it would start a sidecar. llama-bench.exe is a typical
--list-devices tool but is not listed in REINS config, so this slice does
not guess that sibling.

CUDA0 is the llama.cpp default device; reins `rpc.device` is unset.
"""
from __future__ import annotations

# Source: reins/reins-config.desktop.json and reins-config.msi.json rpc block.
_RPC_CUDA = r"<local-path>\runtime-b10516-cuda12.4\ggml-rpc-server.exe"

NVIDIA_RPC_TARGETS = {
    "DESKTOP": {
        "node_id": "DESKTOP",
        "rpc_executable": _RPC_CUDA,
        "list_devices_binary": None,
        "expected_backend": "CUDA",
        "expected_device_ids": ("CUDA0",),
        "expected_device_source": "llama.cpp default; reins rpc.device unset",
        "engine_executable": None,
        "wiring": (
            "REINS engine executable is null (start-worker.cmd). "
            "list-and-exit binary is not configured. "
            "rpc.executable is ggml-rpc-server.exe and must not be spawned for --list-devices."
        ),
    },
    "MSI": {
        "node_id": "MSI",
        "rpc_executable": _RPC_CUDA,
        "list_devices_binary": None,
        "expected_backend": "CUDA",
        "expected_device_ids": ("CUDA0",),
        "expected_device_source": "llama.cpp default; reins rpc.device unset",
        "engine_executable": None,
        "wiring": (
            "REINS engine executable is null (start-worker.cmd). "
            "list-and-exit binary is not configured. "
            "rpc.executable is ggml-rpc-server.exe and must not be spawned for --list-devices."
        ),
    },
}


def target_for(node_id):
    if node_id is None:
        return None
    return NVIDIA_RPC_TARGETS.get(str(node_id).upper())
