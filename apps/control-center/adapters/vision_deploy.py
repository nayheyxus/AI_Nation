"""VISION DEPLOYMENT TOOLING (brief §4).

Everything around a real vision worker EXCEPT the hardware run: a versioned
profile schema + validator, the launcher contract, model+mmproj identity,
scratch/live port policy, a health-probe contract, shutdown ownership, and a
Model-Lab vision target builder. The actual llama.cpp server is started by
the operator scripts (Start-VisionAudition.ps1); nothing here spawns it.

The existing `adapters/projects_vision.py` consumes the profile once written;
this module VALIDATES a candidate profile before it is trusted, so a bad
model/mmproj identity is refused rather than silently mis-serving.
"""

from __future__ import annotations

from typing import Any

PROFILE_SCHEMA_VERSION = 1
REQUIRED = ("id", "base", "model", "mmproj", "node")
# scratch ports are for auditions; a live/promoted vision worker uses its own
# policy port. Keep auditions off the production 8080-8082 / REINS ranges.
SCRATCH_PORT_RANGE = (18090, 18099)
FORBIDDEN_PORTS = {8080, 8081, 8082, 8787, 8790, 8184, 50052, 50053}


def validate_profile(profile: Any) -> tuple[bool, list[dict[str, str]]]:
    """Validate a candidate vision-profile.json. Returns (ok, issues). Every
    issue names a code + detail; nothing is auto-corrected."""
    issues: list[dict[str, str]] = []

    def bad(code: str, detail: str) -> None:
        issues.append({"code": code, "detail": detail})

    if not isinstance(profile, dict):
        return False, [{"code": "NOT_AN_OBJECT",
                        "detail": "profile must be a JSON object"}]
    if profile.get("kind") != "vision-profile":
        bad("WRONG_KIND", "kind must be 'vision-profile'")
    if int(profile.get("schema_version") or 0) != PROFILE_SCHEMA_VERSION:
        bad("SCHEMA_VERSION",
            f"schema_version must be {PROFILE_SCHEMA_VERSION}")
    for field in REQUIRED:
        if not str(profile.get(field) or "").strip():
            bad("MISSING_FIELD", f"{field} is required")

    # model + mmproj identity: paths and (where known) hashes must be present
    model = profile.get("model_identity") or {}
    mmproj = profile.get("mmproj_identity") or {}
    if profile.get("model") and not model.get("path"):
        bad("MODEL_IDENTITY", "model_identity.path is required — a vision "
                              "worker's exact GGUF must be pinned")
    if profile.get("mmproj") and not mmproj.get("path"):
        bad("MMPROJ_IDENTITY", "mmproj_identity.path is required — the "
                               "projector's exact file must be pinned")

    base = str(profile.get("base") or "")
    if base and not base.startswith(("http://", "https://")):
        bad("BASE_URL", "base must be an http(s) endpoint URL")

    port = profile.get("port")
    if port is not None:
        if int(port) in FORBIDDEN_PORTS:
            bad("PORT_CONFLICT",
                f"port {port} collides with a production/REINS/Superbrain "
                "port; use a scratch port for auditions")
        scratch = profile.get("scratch", True)
        if scratch and not (SCRATCH_PORT_RANGE[0] <= int(port)
                            <= SCRATCH_PORT_RANGE[1]):
            bad("SCRATCH_PORT",
                f"a scratch audition must bind {SCRATCH_PORT_RANGE[0]}–"
                f"{SCRATCH_PORT_RANGE[1]} (got {port})")
    return (not issues), issues


def launcher_contract(profile: dict[str, Any]) -> dict[str, Any]:
    """The exact, allowlisted launch vector for a vision worker — a FIXED
    argv list (no shell string). The operator script runs this; the control
    plane only describes it. Model/mmproj come from the pinned identities."""
    model = (profile.get("model_identity") or {}).get("path")
    mmproj = (profile.get("mmproj_identity") or {}).get("path")
    port = int(profile.get("port") or SCRATCH_PORT_RANGE[0])
    argv = ["llama-server", "--model", str(model), "--mmproj", str(mmproj),
            "--host", "127.0.0.1", "--port", str(port),
            "--n-gpu-layers", str(profile.get("n_gpu_layers", 99)),
            "--ctx-size", str(profile.get("context", 8192))]
    for opt in profile.get("launch_options") or []:
        argv.append(str(opt))
    return {
        "argv": argv,
        "health_url": f"http://127.0.0.1:{port}/health",
        "chat_url": f"http://127.0.0.1:{port}/v1/chat/completions",
        "ownership": {"bind": "127.0.0.1", "port": port,
                      "scratch": bool(profile.get("scratch", True)),
                      "stop_rule": "stop ONLY the PID this launch created; "
                                   "never a process sweep"},
    }


def health_probe_contract(profile: dict[str, Any]) -> dict[str, Any]:
    port = int(profile.get("port") or SCRATCH_PORT_RANGE[0])
    return {"method": "GET", "url": f"http://127.0.0.1:{port}/health",
            "ready_when": {"http_status": 200, "body": {"status": "ok"}},
            "timeout_s": 3}


def lab_target(profile: dict[str, Any]) -> dict[str, Any]:
    """A Model-Lab target for the vision worker, so the `vision` pack can run
    against it once live. Identity is pinned to the exact model + projector."""
    return {
        "label": f"vision:{profile.get('id')}",
        "kind": "vision",
        "model_id": profile.get("model"),
        "node": profile.get("node"),
        "runtime_build": profile.get("runtime_build"),
        "mmproj": (profile.get("mmproj_identity") or {}).get("path"),
        "model_sha256": (profile.get("model_identity") or {}).get("sha256"),
        "mmproj_sha256": (profile.get("mmproj_identity") or {}).get("sha256"),
    }


def example_profile() -> dict[str, Any]:
    """A filled example (NOT written anywhere) showing the exact shape the
    operator produces after the scratch proof. Matches VISION-GATE.md §4."""
    return {
        "kind": "vision-profile", "schema_version": PROFILE_SCHEMA_VERSION,
        "enabled": False,
        "id": "VISION-DESKTOP-SCRATCH",
        "display": "Qwen2.5-VL-7B (Desktop scratch)",
        "node": "DESKTOP",
        "base": "http://127.0.0.1:18090",
        "port": 18090, "scratch": True,
        "model": "Qwen2.5-VL-7B-Instruct-Q4_K_M",
        "model_identity": {"path": "<local-path>\\qwen25-vl-7b\\model.gguf",
                           "sha256": None, "revision": None},
        "mmproj": "mmproj-Qwen2.5-VL-7B-f16",
        "mmproj_identity": {"path": "<local-path>\\qwen25-vl-7b\\mmproj.gguf",
                            "sha256": None},
        "runtime_build": "llama.cpp b10566 CUDA",
        "n_gpu_layers": 99, "context": 8192,
    }
