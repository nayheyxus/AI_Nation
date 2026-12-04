"""TRAINING 1E — allowlisted post-training pipeline: merge → GGUF → quantize.

A finished LoRA adapter can be turned into a deployable model through a staged
FSM. Every stage is an ALLOWLISTED node-executor entrypoint (name@version) run
with a typed JSON config — never a shell string from the control plane, never
a caller-supplied executable path (same trust model as the trainer and
projects_tool_exec). Every produced artifact is SHA-256 hashed; the exact
tool path/version/hash/argv is recorded as evidence. A failure at one stage
preserves all previously produced valid artifacts. Nothing auto-promotes.

Stages:
    ADAPTER_READY → MERGING → MERGED → GGUF_CONVERTING → GGUF_READY
                  → QUANTIZING → EXPORTED   (and *_FAILED on error)

The heavy lifting (peft merge, llama.cpp convert_hf_to_gguf.py, llama-quantize)
runs on the node behind the injectable `_run_step` seam. Tests drive a
deterministic fake; no real conversion happens in-process.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Callable

from adapters import training_projects as tp
from adapters import training_registry as tr

# Allowlisted pipeline entrypoints. The node executor maps these to local
# scripts via its own entrypoints.json; an id it does not know is refused.
PIPELINE_ENTRYPOINTS = {
    "merge": "merge_adapter@1",
    "gguf": "convert_gguf@1",
    "quantize": "quantize_gguf@1",
}

STAGES = ("ADAPTER_READY", "MERGING", "MERGED", "GGUF_CONVERTING",
          "GGUF_READY", "QUANTIZING", "EXPORTED")
FAILED_SUFFIX = "_FAILED"

# valid step order; a plan is a prefix-consistent subset
STEP_ORDER = ("merge", "gguf", "quantize")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _pipeline_path(pid: str, adapter_id: str):
    return tp.project_dir(pid) / "adapters" / adapter_id / "pipeline.json"


def _read_json(path) -> dict[str, Any] | None:
    import json
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else None
    except (OSError, ValueError):
        return None


def get_pipeline(pid: str, adapter_id: str) -> dict[str, Any] | None:
    return _read_json(_pipeline_path(pid, adapter_id))


def _write(pid: str, adapter_id: str, record: dict[str, Any]) -> None:
    tp._write_json(_pipeline_path(pid, adapter_id), record)


# ---------------------------------------------------------------------------
# Seam — the node runner (monkeypatched in tests)
# ---------------------------------------------------------------------------

def _run_step(entrypoint: str, config: dict[str, Any]) -> dict[str, Any]:
    """LIVE: submit the allowlisted entrypoint to the node executor and wait
    for its artifacts + tool evidence. Not called in tests. Returns
    {ok, artifacts:[{path,sha256,bytes}], tool:{path,version,sha256,argv},
    error?}."""
    raise RuntimeError("pipeline node executor not wired in this environment; "
                       "run through the node executor / acceptance script")


# ---------------------------------------------------------------------------
# Planning
# ---------------------------------------------------------------------------

def plan_pipeline(pid: str, adapter_id: str, *, steps: list[str],
                  quant: str | None = None,
                  by: str = "operator") -> tuple[bool, dict[str, Any]]:
    adapter = tr.get_adapter(pid, adapter_id)
    if adapter is None:
        return False, {"detail": f"unknown adapter {adapter_id}"}
    if adapter.get("tainted_lineage"):
        return False, {"detail": "adapter has tainted lineage — rebuild before "
                                 "any post-training pipeline"}
    bad = [s for s in steps if s not in STEP_ORDER]
    if bad:
        return False, {"detail": f"unknown pipeline step(s): {bad}; "
                                 f"allowed: {STEP_ORDER}"}
    # steps must be an in-order subset, and quantize implies gguf, gguf implies merge
    ordered = [s for s in STEP_ORDER if s in steps]
    if ordered != steps:
        return False, {"detail": f"steps must be in order {STEP_ORDER}"}
    if "quantize" in steps and "gguf" not in steps:
        return False, {"detail": "quantize requires gguf conversion first"}
    if "gguf" in steps and "merge" not in steps:
        return False, {"detail": "gguf conversion requires a merged model first"}
    if "quantize" in steps and not quant:
        return False, {"detail": "quantize step needs a target quant (e.g. Q4_K_M)"}

    record = {
        "kind": "training-pipeline", "schema_version": 1,
        "id": "pipe_" + uuid.uuid4().hex[:8],
        "project_id": pid, "adapter_id": adapter_id,
        "steps": steps, "quant": quant,
        "stage": "ADAPTER_READY", "created_at": _now(), "by": by,
        "artifacts": {}, "history": [], "error": None,
    }
    _write(pid, adapter_id, record)
    tp._audit("pipeline_plan", f"{pid}/{adapter_id} steps={steps}")
    return True, record


_STEP_STAGES = {
    "merge": ("MERGING", "MERGED", "merged_model"),
    "gguf": ("GGUF_CONVERTING", "GGUF_READY", "gguf_model"),
    "quantize": ("QUANTIZING", "EXPORTED", "quantized_model"),
}


def run_next(pid: str, adapter_id: str, *,
             runner: Callable[[str, dict[str, Any]], dict[str, Any]] | None = None,
             ) -> tuple[bool, dict[str, Any]]:
    """Advance the pipeline by ONE step. Idempotent-safe: re-running after a
    failure retries the failed step; previously produced artifacts are never
    discarded. `runner` overrides the live seam (tests inject a fake)."""
    record = get_pipeline(pid, adapter_id)
    if record is None:
        return False, {"detail": "no pipeline planned for this adapter"}
    run = runner or _run_step

    done = [s for s in record["steps"] if s in record["artifacts"]]
    remaining = [s for s in record["steps"] if s not in record["artifacts"]]
    if not remaining:
        record["stage"] = "EXPORTED"
        _write(pid, adapter_id, record)
        return True, {"stage": "EXPORTED", "complete": True, "record": record}

    step = remaining[0]
    entrypoint = PIPELINE_ENTRYPOINTS[step]
    in_stage, out_stage, artifact_key = _STEP_STAGES[step]
    record["stage"] = in_stage
    record["error"] = None
    _write(pid, adapter_id, record)

    config = _step_config(record, step, done)
    try:
        result = run(entrypoint, config)
    except Exception as exc:                       # a runner crash is a failure
        result = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    if not result.get("ok"):
        record["stage"] = in_stage + FAILED_SUFFIX
        record["error"] = {"step": step, "detail": result.get("error"),
                           "tool": result.get("tool")}
        record["history"].append({"step": step, "at": _now(),
                                  "ok": False, "error": result.get("error")})
        _write(pid, adapter_id, record)
        # previous artifacts are still present in record["artifacts"]
        return False, {"stage": record["stage"], "error": record["error"],
                       "preserved_artifacts": list(record["artifacts"]),
                       "record": record}

    artifacts = result.get("artifacts") or []
    for art in artifacts:
        if not art.get("sha256"):
            record["error"] = {"step": step,
                               "detail": "runner returned an artifact without "
                                         "a hash — refusing to record"}
            record["stage"] = in_stage + FAILED_SUFFIX
            _write(pid, adapter_id, record)
            return False, {"stage": record["stage"], "error": record["error"]}
    record["artifacts"][step] = {
        "key": artifact_key, "files": artifacts, "tool": result.get("tool"),
        "at": _now()}
    record["history"].append({"step": step, "at": _now(), "ok": True,
                              "tool": result.get("tool"),
                              "artifact_count": len(artifacts)})
    still_remaining = [s for s in record["steps"] if s not in record["artifacts"]]
    record["stage"] = "EXPORTED" if not still_remaining else out_stage
    _write(pid, adapter_id, record)

    # register the final produced model as an export (real bytes + hash) when
    # the pipeline reaches its last step
    if not still_remaining:
        final = artifacts[0]
        tr.record_export(pid, adapter_id, path=final["path"],
                         sha256=final.get("sha256"),
                         bytes_len=final.get("bytes"),
                         export_kind=("gguf" if "gguf" in record["steps"]
                                      else "merged"))
    tp._audit("pipeline_step", f"{pid}/{adapter_id} {step} -> {record['stage']}")
    return True, {"stage": record["stage"],
                  "complete": not still_remaining, "record": record}


def _step_config(record: dict[str, Any], step: str,
                 done: list[str]) -> dict[str, Any]:
    """Typed, allowlisted config for a step — inputs are relative artifact
    keys of prior steps, never absolute caller paths."""
    base = {"pipeline_id": record["id"], "adapter_id": record["adapter_id"],
            "output_key": _STEP_STAGES[step][2]}
    if step == "merge":
        base["inputs"] = {"adapter_dir": "adapter", "base_model": "base"}
    elif step == "gguf":
        base["inputs"] = {"merged_dir": "merged_model"}
        base["converter"] = "convert_hf_to_gguf.py"      # trusted llama.cpp path
    elif step == "quantize":
        base["inputs"] = {"gguf_model": "gguf_model"}
        base["quant"] = record["quant"]
        base["tool"] = "llama-quantize"                  # trusted llama.cpp path
    return base
