"""TRAINING Phase 2 — the generic backend interface and `cuda-unsloth`.

SCAFFOLDING: no live training happens through this module. It defines the
protocol from training/ARCHITECTURE.md §3.1, the typed RunPayload contract,
the resource-estimate arithmetic, and the first concrete backend's structure.
The supervised real CUDA run is a separately-approved integration gate.

Design rules enforced here:

- **Backend-specific detail stays behind the interface.** Nothing outside
  this module branches on a backend name; callers use `get(backend_id)` and
  the protocol methods. The GUI receives backend ids as display DATA only.
- **No arbitrary shell crosses any boundary.** A RunPayload names an
  ENTRYPOINT ID from a fixed allowlist (validated by pattern here, enforced
  again by the node executor against its own local allowlist) plus a pure-
  JSON config. There is no argv, no command string, no path-to-execute field.
- **Estimates are labelled estimates.** Every figure echoes the arithmetic
  terms that produced it so a refusal is always explainable (§4.3).
- **Progress is evidence.** `parse_progress` converts trainer-emitted JSONL
  into typed events; unrecognized lines yield None, never a guess, and no
  percentage exists unless the trainer announced its own total.
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any, Protocol

# ---------------------------------------------------------------------------
# Typed shapes (dicts with fixed keys — matching the repo's JSON-first style)
# ---------------------------------------------------------------------------

ENTRYPOINT_RE = re.compile(r"^[a-z0-9_]+@\d+$")

# Entrypoint ids this control plane may reference. The node executor holds
# its OWN copy mapping ids to local scripts; an id unknown to the node is
# refused there. Both sides allowlist — neither trusts the other's list.
KNOWN_ENTRYPOINTS = ("unsloth_sft@1",)

PROGRESS_EVENTS = ("total_steps", "step", "checkpoint", "message")

# Job-input staging limits. This is training-INPUT staging (small JSONL), NOT a
# general bulk file-transfer channel — the caps keep it that way. A quick-proof
# dataset is a few hundred KiB; the ceilings are deliberately modest.
MAX_STAGED_FILE_BYTES = 25 * 1024 * 1024     # 25 MiB per file
MAX_STAGED_TOTAL_BYTES = 64 * 1024 * 1024    # 64 MiB total across all staged files
MAX_STAGED_FILE_COUNT = 8


def _is_safe_rel_dest(dest: str) -> bool:
    """A staged destination must be a containment-safe RELATIVE node-job path:
    no absolute path, no drive/scheme, no traversal, no leading separator."""
    if not dest or not isinstance(dest, str):
        return False
    if dest.startswith(("/", "\\")) or ":" in dest:
        return False
    parts = dest.replace("\\", "/").split("/")
    if any(p in ("", "..", ".") for p in parts):
        return False
    return True


def make_run_payload(*, entrypoint: str, config: dict[str, Any],
                     expected_artifacts: list[str],
                     files: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """The ONLY constructor for what crosses the executor API. Refuses
    anything that is not an allowlisted entrypoint id plus pure JSON.

    `files` (optional) are byte-exact job INPUT staging entries — each
    {dest, b64, sha256, bytes}. Destinations are validated for containment,
    duplicates refused, per-file and total size capped, and sha256 required so
    the node can verify each file after writing. This is not a general file
    channel: only the caller (dataset staging) supplies these, and the caps
    keep it to training input."""
    if entrypoint not in KNOWN_ENTRYPOINTS or not ENTRYPOINT_RE.match(entrypoint):
        raise ValueError(f"entrypoint {entrypoint!r} is not allowlisted")
    encoded = json.dumps(config)  # raises on non-JSON-serializable content;
    # the round-trip below also guarantees the payload is pure data
    for path in expected_artifacts:
        if ".." in path or path.startswith(("/", "\\")) or ":" in path:
            raise ValueError(f"artifact path {path!r} must be relative to the job dir")
    payload: dict[str, Any] = {"payload_version": 1, "entrypoint": entrypoint,
                               "config": json.loads(encoded),
                               "expected_artifacts": list(expected_artifacts)}
    if files:
        staged: dict[str, dict[str, Any]] = {}
        total = 0
        if len(files) > MAX_STAGED_FILE_COUNT:
            raise ValueError(f"too many staged files ({len(files)} > "
                             f"{MAX_STAGED_FILE_COUNT})")
        for entry in files:
            dest = str(entry.get("dest") or "")
            if not _is_safe_rel_dest(dest):
                raise ValueError(f"staged dest {dest!r} is not a safe relative "
                                 "node-job path")
            if dest in staged:
                raise ValueError(f"duplicate staged destination {dest!r}")
            b64 = entry.get("b64")
            sha = entry.get("sha256")
            if not isinstance(b64, str) or not b64:
                raise ValueError(f"staged file {dest!r} missing b64 content")
            if not isinstance(sha, str) or len(sha) != 64:
                raise ValueError(f"staged file {dest!r} missing/!valid sha256")
            size = int(entry.get("bytes") or 0)
            if size <= 0:
                raise ValueError(f"staged file {dest!r} has no byte count")
            if size > MAX_STAGED_FILE_BYTES:
                raise ValueError(f"staged file {dest!r} is {size} bytes (> "
                                 f"{MAX_STAGED_FILE_BYTES} cap)")
            total += size
            if total > MAX_STAGED_TOTAL_BYTES:
                raise ValueError(f"staged files exceed total cap "
                                 f"{MAX_STAGED_TOTAL_BYTES} bytes")
            staged[dest] = {"b64": b64, "sha256": sha, "bytes": size}
        payload["files"] = staged
    return payload


def sha256_file(path: str | Path) -> str | None:
    """Hash a produced artifact. Seam-shaped: monkeypatched in tests."""
    try:
        digest = hashlib.sha256()
        with open(path, "rb") as handle:
            for chunk in iter(lambda: handle.read(1 << 20), b""):
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return None


# ---------------------------------------------------------------------------
# Protocol
# ---------------------------------------------------------------------------

class TrainingBackend(Protocol):
    id: str

    def capabilities(self) -> dict[str, Any]: ...
    def validate(self, spec: dict[str, Any]) -> list[dict[str, str]]: ...
    def estimate(self, spec: dict[str, Any],
                 node_facts: dict[str, Any]) -> dict[str, Any]: ...
    def render_run(self, spec: dict[str, Any], job_id: str,
                   files: list[dict[str, Any]] | None = None) -> dict[str, Any]: ...
    def parse_progress(self, line: str) -> dict[str, Any] | None: ...
    def artifact_globs(self) -> list[str]: ...


# ---------------------------------------------------------------------------
# Shared estimate arithmetic (§4.3) — terms echoed, labelled an estimate
# ---------------------------------------------------------------------------

BYTES_PER_PARAM = {"4bit": 0.55, "8bit": 1.05, "bf16": 2.0}


def fit_estimate(spec: dict[str, Any], node_facts: dict[str, Any], *,
                 adapter_coef: float, activation_coef: float,
                 headroom_gb: float) -> dict[str, Any]:
    base = spec.get("base_model") or {}
    method = spec.get("method") or {}
    run = spec.get("run") or {}
    params_b = float(base.get("params_b") or 0)
    quant = str(base.get("quantization") or "4bit")
    r = int(method.get("r") or 16)
    batch = int(run.get("batch_size") or 1)
    seq_len = int(run.get("seq_len") or 2048)

    weights_gb = round(params_b * BYTES_PER_PARAM.get(quant, 2.0), 2)
    # adapter weights + grads + optimizer moments, scaled by rank
    adapter_gb = round(adapter_coef * params_b * (r / 16.0) * 3.0, 2)
    # activation/graph memory grows with tokens in flight and model size
    activations_gb = round(activation_coef * (batch * seq_len / 4096.0)
                           * (params_b / 7.0), 2)
    vram_free = node_facts.get("vram_free_gb")
    total = round(weights_gb + adapter_gb + activations_gb + headroom_gb, 2)
    fits = (vram_free is not None) and total <= float(vram_free)
    return {
        "kind": "resource-estimate", "is_estimate": True,
        "weights_gb": weights_gb, "adapter_gb": adapter_gb,
        "activations_gb": activations_gb, "headroom_gb": headroom_gb,
        "total_gb": total,
        "vram_free_gb": vram_free,
        "fits": bool(fits),
        "inputs": {"params_b": params_b, "quantization": quant, "r": r,
                   "batch_size": batch, "seq_len": seq_len},
    }


# ---------------------------------------------------------------------------
# cuda-unsloth
# ---------------------------------------------------------------------------

class CudaUnslothBackend:
    """Unsloth QLoRA/LoRA on CUDA — the fleet's primary trainer (DESKTOP,
    MSI). Structure only in Phase 2: `render_run` produces the exact payload
    the node executor will run once the integration gate is approved; the
    runner script itself lives with the executor, not here."""

    id = "cuda-unsloth"

    def capabilities(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "methods": ("lora", "qlora"),
            "precisions": tuple(BYTES_PER_PARAM),
            "base_model_formats": ("hf-safetensors",),
            "adapter_format": "peft-safetensors",
            "max_practical_params_b": 14,
            "node_requirements": {"platform": "cuda", "min_cuda_sm": 80,
                                  "min_vram_gb": 8,
                                  "executor_env": "unsloth"},
        }

    def validate(self, spec: dict[str, Any]) -> list[dict[str, str]]:
        issues: list[dict[str, str]] = []
        base = spec.get("base_model") or {}
        method = spec.get("method") or {}
        run = spec.get("run") or {}

        def issue(code: str, detail: str) -> None:
            issues.append({"code": code, "detail": detail})

        params_b = base.get("params_b")
        if not isinstance(params_b, (int, float)) or params_b <= 0:
            issue("BASE_MODEL_SIZE_UNKNOWN",
                  "base_model.params_b is required ? the fit check cannot "
                  "reason about a model of unknown size")
        elif params_b > self.capabilities()["max_practical_params_b"]:
            issue("MODEL_TOO_LARGE",
                  f"{params_b}B exceeds this fleet's practical QLoRA ceiling "
                  f"(~{self.capabilities()['max_practical_params_b']}B on 12 GB)")
        if not str(base.get("repo") or base.get("path") or "").strip():
            issue("BASE_MODEL_UNSPECIFIED",
                  "base_model needs a pinned repo or local path")
        if base.get("repo") and not str(base.get("revision") or "").strip():
            issue("BASE_MODEL_UNPINNED",
                  "hub models must pin a revision ? reproducibility is not optional")
        if str(base.get("quantization") or "4bit") not in BYTES_PER_PARAM:
            issue("UNSUPPORTED_PRECISION",
                  f"quantization must be one of {sorted(BYTES_PER_PARAM)}")
        if method.get("type") not in ("lora", "qlora"):
            issue("UNSUPPORTED_METHOD", "method.type must be lora or qlora")
        r = method.get("r")
        if not isinstance(r, int) or not (1 <= r <= 256):
            issue("BAD_RANK", "method.r must be an integer in [1, 256]")

        alpha = method.get("alpha")
        if not isinstance(alpha, (int, float)) or alpha <= 0:
            issue("LORA_ALPHA_REQUIRED",
                  "method.alpha must be an explicit positive number "
                  "(no silent trainer default)")
        dropout = method.get("dropout")
        if not isinstance(dropout, (int, float)) or not (0 <= float(dropout) <= 1):
            issue("LORA_DROPOUT_REQUIRED",
                  "method.dropout must be an explicit number in [0, 1]")
        targets = method.get("target_modules")
        if (not isinstance(targets, list) or not targets or
                not all(isinstance(t, str) and t.strip() for t in targets)):
            issue("LORA_TARGETS_REQUIRED",
                  "method.target_modules must be a non-empty list of module names")

        epochs = run.get("epochs")
        max_steps = run.get("max_steps")
        if epochs is None and max_steps is None:
            issue("EPOCHS_OR_MAX_STEPS_REQUIRED",
                  "run.epochs or run.max_steps must be explicit")
        if epochs is not None and (not isinstance(epochs, int) or not (1 <= epochs <= 20)):
            issue("BAD_RUN_PARAM", "run.epochs must be an integer in [1, 20]")
        if max_steps is not None and (not isinstance(max_steps, int) or max_steps <= 0):
            issue("BAD_RUN_PARAM", "run.max_steps must be a positive integer")

        for key, low, high in (("batch_size", 1, 64),
                               ("grad_accum", 1, 128), ("seq_len", 128, 32768)):
            value = run.get(key)
            if not isinstance(value, int) or not (low <= value <= high):
                issue("BAD_RUN_PARAM", f"run.{key} must be an integer in "
                                       f"[{low}, {high}]")
        lr = run.get("lr")
        if not isinstance(lr, (int, float)) or not (1e-7 <= lr <= 1e-2):
            issue("BAD_LEARNING_RATE", "run.lr must be in [1e-7, 1e-2]")
        if not isinstance(run.get("seed"), int):
            issue("SEED_REQUIRED", "run.seed is required ? runs are reproducible")

        if not str(run.get("schedule") or "").strip():
            issue("SCHEDULE_REQUIRED",
                  "run.schedule must be explicit (e.g. cosine)")
        if run.get("warmup_ratio") is None and run.get("warmup_steps") is None:
            issue("WARMUP_REQUIRED",
                  "run.warmup_ratio or run.warmup_steps must be explicit")
        if run.get("warmup_ratio") is not None:
            wr = run.get("warmup_ratio")
            if not isinstance(wr, (int, float)) or not (0 <= float(wr) <= 1):
                issue("BAD_WARMUP", "run.warmup_ratio must be in [0, 1]")
        if run.get("warmup_steps") is not None:
            ws = run.get("warmup_steps")
            if not isinstance(ws, int) or ws < 0:
                issue("BAD_WARMUP", "run.warmup_steps must be an int >= 0")

        if not isinstance(run.get("weight_decay"), (int, float)):
            issue("WEIGHT_DECAY_REQUIRED",
                  "run.weight_decay must be explicit (no silent default)")
        if not isinstance(run.get("max_grad_norm"), (int, float)):
            issue("MAX_GRAD_NORM_REQUIRED",
                  "run.max_grad_norm must be explicit (grad clipping)")
        if not str(run.get("optim") or "").strip():
            issue("OPTIM_REQUIRED",
                  "run.optim must be explicit (e.g. paged_adamw_8bit)")

        bf16, fp16 = run.get("bf16"), run.get("fp16")
        if bf16 is None and fp16 is None:
            issue("PRECISION_REQUIRED",
                  "run.bf16 or run.fp16 must be an explicit bool")
        elif bf16 is not None and not isinstance(bf16, bool):
            issue("PRECISION_REQUIRED", "run.bf16 must be a bool")
        elif fp16 is not None and not isinstance(fp16, bool):
            issue("PRECISION_REQUIRED", "run.fp16 must be a bool")
        elif bool(bf16) and bool(fp16):
            issue("PRECISION_CONFLICT",
                  "run.bf16 and run.fp16 cannot both be true")

        if not isinstance(run.get("gradient_checkpointing"), bool):
            issue("GRAD_CHECKPOINT_REQUIRED",
                  "run.gradient_checkpointing must be an explicit bool")
        if not isinstance(run.get("packing"), bool):
            issue("PACKING_REQUIRED",
                  "run.packing must be an explicit bool")
        cse = run.get("checkpoint_every_steps")
        if not isinstance(cse, int) or cse <= 0:
            issue("CHECKPOINT_EVERY_REQUIRED",
                  "run.checkpoint_every_steps must be a positive int")
        stl = run.get("save_total_limit")
        if not isinstance(stl, int) or stl <= 0:
            issue("SAVE_TOTAL_LIMIT_REQUIRED",
                  "run.save_total_limit must be a positive int")
        if run.get("eval_steps") is not None:
            es = run.get("eval_steps")
            if not isinstance(es, int) or es <= 0:
                issue("BAD_RUN_PARAM", "run.eval_steps must be a positive int")
        return issues

    def estimate(self, spec: dict[str, Any],
                 node_facts: dict[str, Any]) -> dict[str, Any]:
        vram_total = float(node_facts.get("vram_total_gb") or 0)
        headroom = 1.5 if vram_total and vram_total <= 8.5 else 2.0
        # Unsloth's paged 8-bit optimizer keeps adapter-side memory low; the
        # coefficients are measured-at-integration placeholders, LABELLED
        # estimates, and echoed with their inputs either way.
        return fit_estimate(spec, node_facts, adapter_coef=0.035,
                            activation_coef=1.8, headroom_gb=headroom)

    def render_run(self, spec: dict[str, Any], job_id: str,
                   files: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        base = spec.get("base_model") or {}
        method = spec.get("method") or {}
        run = spec.get("run") or {}
        config = {
            "job_id": job_id,
            "base_model": {"repo": base.get("repo"), "path": base.get("path"),
                           "revision": base.get("revision"),
                           "load_in_4bit": (base.get("quantization") or "4bit") == "4bit"},
            "dataset": {"train_file": "dataset/train.jsonl",
                        "val_file": "dataset/val.jsonl",
                        "text_field": "text"},
            "lora": {"r": method.get("r"), "alpha": method.get("alpha"),
                     "dropout": method.get("dropout"),
                     "target_modules": method.get("target_modules")},
            "run": {k: run.get(k) for k in
                    ("epochs", "max_steps", "lr", "schedule", "seq_len",
                     "batch_size", "grad_accum", "seed",
                     "checkpoint_every_steps", "eval_steps",
                     "save_total_limit", "warmup_ratio", "warmup_steps",
                     "weight_decay", "max_grad_norm", "optim",
                     "bf16", "fp16", "gradient_checkpointing", "packing")},
            "output_dir": "adapter",
            # the runner script MUST emit progress as JSONL events on stdout;
            # this is the contract parse_progress consumes
            "progress_format": "jsonl-events@1",
        }
        return make_run_payload(
            entrypoint="unsloth_sft@1", config=config,
            expected_artifacts=["adapter/adapter_model.safetensors",
                                "adapter/adapter_config.json",
                                "final_metrics.json",
                                "effective_config.json",
                                "evidence.json"],
            files=files)

    def parse_progress(self, line: str) -> dict[str, Any] | None:
        line = line.strip()
        if not line.startswith("{"):
            return None
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            return None
        event = obj.get("event")
        if event not in PROGRESS_EVENTS:
            return None
        if event == "total_steps":
            total = obj.get("total")
            return ({"event": "total_steps", "total": int(total)}
                    if isinstance(total, int) and total > 0 else None)
        if event == "step":
            if not isinstance(obj.get("step"), int):
                return None
            out = {"event": "step", "step": obj["step"]}
            for key in ("loss", "lr", "tokens_per_s", "epoch"):
                if isinstance(obj.get(key), (int, float)):
                    out[key] = obj[key]
            return out
        if event == "checkpoint":
            step = obj.get("step")
            path = str(obj.get("path") or "")
            return ({"event": "checkpoint", "step": step, "path": path}
                    if isinstance(step, int) and path else None)
        return {"event": "message", "text": str(obj.get("text") or "")[:400]}

    def artifact_globs(self) -> list[str]:
        return ["adapter/adapter_model.safetensors",
                "adapter/adapter_config.json", "final_metrics.json",
                "effective_config.json", "evidence.json",
                "holdout_metrics.json"]


# ---------------------------------------------------------------------------
# Registry
# ---------------------------------------------------------------------------

_BACKENDS: dict[str, Any] = {b.id: b for b in (CudaUnslothBackend(),)}


def ids() -> list[str]:
    return sorted(_BACKENDS)


def get(backend_id: str):
    return _BACKENDS.get(str(backend_id or ""))


def capabilities_all() -> list[dict[str, Any]]:
    return [b.capabilities() for _id, b in sorted(_BACKENDS.items())]
