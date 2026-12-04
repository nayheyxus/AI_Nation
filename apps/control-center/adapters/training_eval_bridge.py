"""TRAINING 1D — adapter inference/evaluation bridge.

Turns a finished adapter into runnable evaluation targets while keeping
`base` and `base+adapter` as SEPARATE runtime identities everywhere. Three
consumers:

- Model Lab: `lab_targets(pid, adapter_id)` returns two `model_lab` targets
  with distinct identities (base vs base+adapter, same sampling) so a pack
  runs identical prompts against both and the raw dimensions are comparable.
- Training Eval, live: `executor_paired_eval(...)` runs the real paired
  generation on the training node and `paired_result_generator(...)` turns the
  result into the `_generate` seam training_evals expects.
- Training Eval, worker-backed (future): `eval_generator(infer)` +
  `coordinator_infer(...)` route per-prompt generation to two OpenAI-compatible
  llama.cpp workers.

Which backend actually runs T1
------------------------------
T1 proves that the adapter CHANGES the exact pinned base under identical
inference conditions. That needs no GGUF and no llama.cpp: the adapter is PEFT
safetensors, the base is an HF repo pinned to a commit, and both already exist
in the training node's unsloth venv. So the production path is the ALLOWLISTED
node entrypoint `eval_pairs@1`, driven by `executor_paired_eval` below.

The llama.cpp worker path (`coordinator_infer`) is retained for the export /
deployment story, where a merged or LoRA GGUF genuinely is the artifact under
test. It is NOT what T1 runs, and nothing in this repo currently produces a
llama.cpp-compatible GGUF LoRA — `run_gguf_pipeline.py` converts a MERGED
model only. Reaching that path therefore requires the export pipeline first;
it is not a shortcut.

The bridge NEVER merges identities: a base number and an adapter number never
share a target label, and `resume_preconditions` refuses to pair a job and an
adapter that are not provably the same lineage.
"""

from __future__ import annotations

import hashlib
import json
import time
import uuid
from typing import Any, Callable

from adapters import training_registry as tr


def _adapter_or_raise(pid: str, adapter_id: str) -> dict[str, Any]:
    adapter = tr.get_adapter(pid, adapter_id)
    if adapter is None:
        raise ValueError(f"unknown adapter {adapter_id}")
    return adapter


def identities(pid: str, adapter_id: str) -> dict[str, dict[str, Any]]:
    """The two distinct runtime identities for this adapter."""
    adapter = _adapter_or_raise(pid, adapter_id)
    base = adapter.get("base_model") or {}
    base_ref = base.get("repo") or base.get("path") or "base"
    return {
        "base": {
            "label": f"base:{base_ref}",
            "kind": "base",
            "model_id": base_ref,
            "base_model_id": base_ref,
            "adapter_id": None,
        },
        "adapter": {
            "label": f"base+adapter:{adapter_id}",
            "kind": "adapter",
            "model_id": base_ref,
            "base_model_id": base_ref,
            "adapter_id": adapter_id,
            "adapter_sha256": next((f.get("sha256") for f in
                                    adapter.get("files") or []), None),
            "dataset_version": adapter.get("dataset_version"),
            "job_id": adapter.get("job_id"),
        },
    }


def lab_targets(pid: str, adapter_id: str, *,
                sampling: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Two Model-Lab targets (base, base+adapter) with identical sampling and
    DISTINCT identities. Feed straight to model_lab.run_pack."""
    sampling = sampling or {"temperature": 0.0, "seed": 424242}
    ids = identities(pid, adapter_id)
    for v in ids.values():
        v["sampling"] = dict(sampling)
    return [ids["base"], ids["adapter"]]


# ---------------------------------------------------------------------------
# Lineage preconditions — the gate on "which job/adapter may be evaluated"
# ---------------------------------------------------------------------------

def _base_identity(base_model: Any) -> tuple[str, str]:
    base = base_model if isinstance(base_model, dict) else {}
    return (str(base.get("repo") or base.get("path") or "").strip(),
            str(base.get("revision") or "").strip())


def resume_preconditions(pid: str, job_id: str,
                         adapter_id: str) -> tuple[bool, dict[str, Any]]:
    """Everything that must be TRUE before a completed job may be carried
    forward to the eval stage. Fail-closed and explicit: no "latest job", no
    inferred adapter, no cross-project pairing.

    Checks, in order:
      1. the job exists, belongs to THIS project, and is COMPLETE
      2. the adapter exists, belongs to THIS project, and names THIS job
      3. the job pins a base repo AND an immutable revision
      4. the adapter's recorded base identity is the SAME repo+revision
      5. every file the adapter registered has a matching job artifact with an
         identical SHA-256 (lineage is hash-verified, not assumed)
    """
    from adapters import training_jobs as tj
    from adapters import training_projects as tp

    if tp.get_project(pid) is None:
        return False, {"code": "UNKNOWN_PROJECT",
                       "detail": f"unknown project {pid}"}
    job = tj.job_view(job_id)
    if job is None:
        return False, {"code": "UNKNOWN_JOB", "detail": f"unknown job {job_id}"}
    if job.get("project_id") != pid:
        return False, {"code": "JOB_WRONG_PROJECT",
                       "detail": f"job {job_id} belongs to project "
                                 f"{job.get('project_id')}, not {pid}"}
    if job.get("state") != "COMPLETE":
        return False, {"code": "JOB_NOT_COMPLETE",
                       "detail": f"job {job_id} is {job.get('state')} — only a "
                                 "COMPLETE job can be carried to the eval stage"}

    adapter = tr.get_adapter(pid, adapter_id)
    if adapter is None:
        return False, {"code": "UNKNOWN_ADAPTER",
                       "detail": f"unknown adapter {adapter_id} in {pid}"}
    if adapter.get("project_id") not in (None, pid):
        return False, {"code": "ADAPTER_WRONG_PROJECT",
                       "detail": f"adapter {adapter_id} belongs to project "
                                 f"{adapter.get('project_id')}, not {pid}"}
    if adapter.get("job_id") != job_id:
        return False, {"code": "ADAPTER_JOB_MISMATCH",
                       "detail": f"adapter {adapter_id} was produced by job "
                                 f"{adapter.get('job_id')}, not {job_id} — "
                                 "refusing to evaluate an unrelated adapter"}

    spec_base = (job.get("spec") or {}).get("base_model")
    job_repo, job_rev = _base_identity(spec_base)
    if not job_repo:
        return False, {"code": "BASE_MODEL_MISSING",
                       "detail": f"job {job_id} records no base model"}
    if not job_rev:
        return False, {"code": "BASE_REVISION_MISSING",
                       "detail": f"job {job_id} pins no immutable base revision "
                                 "— the eval cannot prove which weights it ran"}
    adp_repo, adp_rev = _base_identity(adapter.get("base_model"))
    if (adp_repo, adp_rev) != (job_repo, job_rev):
        return False, {"code": "BASE_MODEL_MISMATCH",
                       "detail": f"adapter records base {adp_repo}@{adp_rev} but "
                                 f"job records {job_repo}@{job_rev}"}

    job_hashes = {str(a.get("path")): str(a.get("sha256"))
                  for a in job.get("artifacts") or []}
    adapter_files = adapter.get("files") or []
    if not adapter_files:
        return False, {"code": "ADAPTER_NO_FILES",
                       "detail": f"adapter {adapter_id} registered no files"}
    mismatches = []
    for entry in adapter_files:
        path, want = str(entry.get("path")), str(entry.get("sha256"))
        got = job_hashes.get(path)
        if got is None:
            mismatches.append(f"{path}: registered on the adapter but not a "
                              "hashed artifact of the job")
        elif got != want:
            mismatches.append(f"{path}: adapter {want[:12]}... != job "
                              f"{got[:12]}...")
    if mismatches:
        return False, {"code": "ARTIFACT_LINEAGE_MISMATCH",
                       "detail": "; ".join(mismatches)}

    return True, {
        "project_id": pid, "job_id": job_id, "adapter_id": adapter_id,
        "state": job.get("state"),
        "base_model": spec_base,
        "base_repo": job_repo, "base_revision": job_rev,
        "node": str((job.get("spec") or {}).get("node") or ""),
        "dataset_version": adapter.get("dataset_version"),
        "adapter_files": [{"path": str(e.get("path")),
                           "sha256": str(e.get("sha256")),
                           "bytes": e.get("bytes")} for e in adapter_files],
        "verified": True,
    }


# ---------------------------------------------------------------------------
# LIVE paired evaluation on the training node (the T1 path)
# ---------------------------------------------------------------------------

EVAL_ENTRYPOINT = "eval_pairs@1"
EVAL_ARTIFACT = "eval_pairs.json"


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _executor_url(node: str) -> str:
    from adapters import training_nodes as tn
    return str(tn.node_facts(node).get("executor_url") or "")


# The registry records EVERY hashed artifact of the job on the adapter —
# including job-level evidence such as `final_metrics.json`. The node-side
# adapter-directory verifier (run_eval_pairs.py) hashes only what is INSIDE
# the adapter directory, so it must be handed only `adapter/...` entries.
# Passing `final_metrics.json` made the verifier fail closed on the live T1
# run (2026-09-03) — correct refusal, wrong input. Lineage checking of the
# full artifact set still happens in resume_preconditions above.
ADAPTER_DIR_PREFIX = "adapter/"


def adapter_dir_expected_hashes(files: list[dict[str, Any]]) -> dict[str, str]:
    """{path: sha256} for registered files that live under the adapter
    directory. Paths are normalized to forward slashes; anything outside
    `adapter/` (job evidence like final_metrics.json) is excluded."""
    out: dict[str, str] = {}
    for f in files or []:
        path = str(f.get("path") or "").replace("\\", "/")
        if path.startswith(ADAPTER_DIR_PREFIX):
            out[path] = str(f.get("sha256"))
    return out


def executor_paired_eval(pid: str, *, job_id: str, adapter_id: str,
                         prompts: list[dict[str, Any]],
                         sampling: dict[str, Any],
                         node: str | None = None,
                         run: dict[str, Any] | None = None,
                         ) -> tuple[bool, dict[str, Any]]:
    """Run the real base-vs-adapter generation on the training node.

    Submits ONE allowlisted `eval_pairs@1` job that performs both passes and
    returns hashed outputs, then fetches and validates the evidence artifact.
    Nothing is generated in this process and nothing is simulated: if the node
    cannot run it, this refuses.

    The node reads the adapter from the TRAINING job's own directory, named by
    `source_job_id` — the control plane sends an id, never a path.
    """
    from adapters import training_jobs as tj

    ok, pre = resume_preconditions(pid, job_id, adapter_id)
    if not ok:
        return False, pre
    node = node or pre["node"]
    if not node:
        return False, {"code": "NO_NODE",
                       "detail": f"job {job_id} records no training node"}
    url = _executor_url(node)
    if not url:
        return False, {"code": "NO_EXECUTOR",
                       "detail": f"no training executor configured for {node}"}

    eval_job_id = "evj_" + uuid.uuid4().hex[:8]

    # Fresh conflict gate: reuse training_nodes.hard_refusals BEFORE any GPU
    # submit. Do not stop/restart/evict inference — refuse only.
    from adapters import training_nodes as tn
    facts = tn.node_facts(node)
    refusals = tn.hard_refusals(node, facts)
    if refusals:
        first = refusals[0]
        return False, {
            "code": str(first.get("code") or "NODE_REFUSED"),
            "detail": str(first.get("detail") or "node hard refusal"),
            "refusals": refusals,
            "eval_job_id": eval_job_id,
            "node": node,
        }

    config = {
        "job_id": eval_job_id,
        "source_job_id": job_id,           # the executor resolves this to a path
        "adapter_id": adapter_id,
        "base_model": pre["base_model"],
        "expected_adapter_sha256": adapter_dir_expected_hashes(
            pre["adapter_files"]),
        "prompts": [{"id": str(p["id"]), "text": str(p["text"])}
                    for p in prompts],
        "sampling": dict(sampling),
        "run": {"seq_len": int(((run or {}).get("seq_len")) or 2048)},
        "progress_format": "jsonl-events@1",
    }
    payload = {"entrypoint": EVAL_ENTRYPOINT, "config": config}

    accepted, body = tj._executor_submit(url, eval_job_id, payload)
    if not accepted:
        return False, {"code": "EVAL_EXECUTOR_REFUSED",
                       "detail": str((body or {}).get("detail") or body),
                       "eval_job_id": eval_job_id}

    ok_poll, poll = _poll_eval_job(url, eval_job_id)
    if not ok_poll:
        return False, {**poll, "eval_job_id": eval_job_id}

    raw = tj._fetch_artifact_resilient(url, eval_job_id, EVAL_ARTIFACT)
    if raw is None:
        return False, {"code": "EVAL_ARTIFACT_MISSING",
                       "detail": f"the node produced no {EVAL_ARTIFACT}",
                       "eval_job_id": eval_job_id}
    artifact_sha = hashlib.sha256(raw).hexdigest()
    try:
        result = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        return False, {"code": "EVAL_ARTIFACT_UNREADABLE",
                       "detail": f"{type(exc).__name__}: {exc}",
                       "eval_job_id": eval_job_id}

    ok_result, checked = validate_paired_result(result, prompts, adapter_id,
                                                pre["base_revision"])
    if not ok_result:
        return False, {**checked, "eval_job_id": eval_job_id}

    return True, {
        "eval_job_id": eval_job_id,
        "node": node,
        "entrypoint": EVAL_ENTRYPOINT,
        "artifact": {"path": EVAL_ARTIFACT, "sha256": artifact_sha,
                     "bytes": len(raw)},
        "exit_code": poll.get("exit_code"),
        "preconditions": pre,
        "result": result,
        "identities": result.get("identities"),
        "outputs_differ": result.get("outputs_differ"),
        "submit_evidence": body if isinstance(body, dict) else None,
    }


def _poll_eval_job(url: str, eval_job_id: str) -> tuple[bool, dict[str, Any]]:
    """Wait for the eval job to exit. Reuses the training supervisor's hardened
    status client, so a temporarily starved executor does not fail the eval."""
    from adapters import training_jobs as tj

    poll = max(0.01, tj._setting("eval_poll_interval_s", 2.0))
    deadline = time.time() + tj._setting("eval_max_seconds", 3600.0)
    attempts = max(1, int(tj._setting("eval_status_attempts", 5)))
    delay = tj._setting("eval_status_retry_delay_s", 2.0)
    last: dict[str, Any] = {}
    while time.time() < deadline:
        ok, status = tj._executor_status_resilient(url, eval_job_id, 0,
                                                   attempts=attempts,
                                                   delay=delay)
        if not ok:
            return False, {"code": "EVAL_EXECUTOR_LOST",
                           "detail": f"the node stopped answering for the eval "
                                     f"job: {tj._poll_detail(status)}"}
        last = status
        if status.get("state") == "EXITED":
            code = status.get("exit_code")
            if code != 0:
                tail = (status.get("log_tail") or [])[-8:]
                return False, {"code": "EVAL_RUNNER_FAILED",
                               "detail": f"eval_pairs exited {code}",
                               "exit_code": code, "log_tail": tail}
            return True, {"exit_code": 0, "progress": status.get("progress")}
        time.sleep(poll)
    return False, {"code": "EVAL_TIMEOUT",
                   "detail": "the eval job did not finish in time",
                   "last_state": last.get("state")}


def validate_paired_result(result: Any, prompts: list[dict[str, Any]],
                           adapter_id: str,
                           base_revision: str) -> tuple[bool, dict[str, Any]]:
    """The node's evidence must be a complete, controlled, identity-separated
    comparison — or it is not usable evidence. Every failure here is a refusal,
    never a repair."""
    if not isinstance(result, dict) or not result.get("ok"):
        detail = (result or {}).get("error") if isinstance(result, dict) \
            else "not an object"
        return False, {"code": "EVAL_RUNNER_REFUSED",
                       "detail": f"the node refused the eval: {detail}"}

    ids = result.get("identities") or {}
    base_id, adapter_id_block = ids.get("base") or {}, ids.get("adapter") or {}
    if base_id.get("adapter_active") is not False:
        return False, {"code": "EVAL_IDENTITY_IMPURE",
                       "detail": "the base side does not assert an inactive "
                                 "adapter — it is not a baseline"}
    if adapter_id_block.get("adapter_active") is not True:
        return False, {"code": "EVAL_IDENTITY_IMPURE",
                       "detail": "the adapter side does not assert an active "
                                 "adapter"}
    if adapter_id_block.get("adapter_id") != adapter_id:
        return False, {"code": "EVAL_IDENTITY_MISMATCH",
                       "detail": f"the adapter side ran "
                                 f"{adapter_id_block.get('adapter_id')}, not "
                                 f"{adapter_id}"}
    if base_id.get("label") == adapter_id_block.get("label"):
        return False, {"code": "EVAL_IDENTITY_MERGED",
                       "detail": "both sides carry the same identity label"}
    resolution = result.get("base_model_resolution") or {}
    ran_revision = str(resolution.get("resolved_commit") or "")
    if base_revision and ran_revision != base_revision:
        return False, {"code": "EVAL_BASE_REVISION_MISMATCH",
                       "detail": f"the eval ran base revision {ran_revision or '?'} "
                                 f"but the job pinned {base_revision}"}

    pairs = {str(p.get("prompt_id")): p for p in result.get("pairs") or []}
    missing = [str(p["id"]) for p in prompts if str(p["id"]) not in pairs]
    if missing:
        return False, {"code": "EVAL_INCOMPLETE",
                       "detail": f"no output pair for prompts {missing}"}
    for prompt in prompts:
        pair = pairs[str(prompt["id"])]
        base_side = pair.get("base") or {}
        adapter_side = pair.get("adapter") or {}
        for side, block in (("base", base_side), ("adapter", adapter_side)):
            if block.get("text") is None:
                return False, {"code": "EVAL_INCOMPLETE",
                               "detail": f"prompt {prompt['id']}: no {side} output"}
            if _sha(str(block["text"])) != str(block.get("sha256")):
                return False, {"code": "EVAL_OUTPUT_HASH_MISMATCH",
                               "detail": f"prompt {prompt['id']} {side} output "
                                         "does not match its recorded hash"}
        if base_side.get("rendered_sha256") != adapter_side.get("rendered_sha256"):
            return False, {"code": "EVAL_PROMPT_DIVERGED",
                           "detail": f"prompt {prompt['id']} was rendered "
                                     "differently for the two sides"}
        if _sha(str(prompt["text"])) != str(pair.get("prompt_sha256")):
            return False, {"code": "EVAL_PROMPT_MISMATCH",
                           "detail": f"prompt {prompt['id']} text does not match "
                                     "the prompt the node was given"}
    return True, {"pairs": len(pairs)}


def paired_result_generator(result: dict[str, Any],
                            ) -> Callable[..., str | None]:
    """Turn a validated `eval_pairs@1` result into the `training_evals._generate`
    seam: a lookup, not a generator. The text was produced on the node under
    controlled conditions; nothing is produced here. An unknown prompt or side
    returns None, so training_evals refuses rather than inventing output."""
    table: dict[tuple[str, str], str] = {}
    for pair in result.get("pairs") or []:
        prompt_sha = str(pair.get("prompt_sha256") or "")
        for side in ("base", "adapter"):
            block = pair.get(side) or {}
            if block.get("text") is not None:
                table[(side, prompt_sha)] = str(block["text"])

    def _generate(model_ref: dict[str, Any], prompt: str,
                  sampling: dict[str, Any] | None = None) -> str | None:
        kind = str((model_ref or {}).get("kind") or "")
        if kind not in ("base", "adapter"):
            return None
        return table.get((kind, _sha(prompt)))
    return _generate


# ---------------------------------------------------------------------------
# Worker-backed generation (export / deployment story — not the T1 path)
# ---------------------------------------------------------------------------

def eval_generator(infer: Callable[[dict[str, Any], str, dict[str, Any]], str],
                   *, sampling: dict[str, Any] | None = None,
                   ) -> Callable[[dict[str, Any], str, dict[str, Any]], str | None]:
    """Build the `training_evals._generate` seam from a live inference
    callable. `model_ref` there is {kind, base_model, adapter_id, ...}; this
    routes it to `infer(target, prompt, sampling)` preserving which identity
    is being asked. Returns None only if inference itself fails — never
    fabricates."""
    sampling = sampling or {"temperature": 0.0, "seed": 424242}

    def _generate(model_ref: dict[str, Any], prompt: str,
                  sampling_over: dict[str, Any] | None = None) -> str | None:
        target = {
            "kind": model_ref.get("kind"),
            "model_id": (model_ref.get("base_model") or {}).get("repo")
            if isinstance(model_ref.get("base_model"), dict)
            else model_ref.get("base_model"),
            "adapter_id": model_ref.get("adapter_id"),
        }
        try:
            return infer(target, prompt, sampling_over or sampling)
        except Exception:
            return None
    return _generate


def coordinator_infer(base_worker: dict[str, Any],
                      adapter_worker: dict[str, Any]):
    """LIVE infer() that routes base-kind prompts to a base llama.cpp worker
    and adapter-kind prompts to a merged/`--lora` worker. Both are ordinary
    OpenAI-compatible workers an operator script stands up on dedicated
    non-production ports; identities stay separate because they are two
    different endpoints.

    This is the EXPORT-stage path: it presumes GGUF artifacts that the
    training pipeline must produce first. T1 does not use it — see
    `executor_paired_eval`. Refuses if the two workers are the same endpoint,
    because that would silently collapse the two identities into one."""
    import coordinator

    from copy import deepcopy
    from external_execution import prohibit_training_external
    base_worker, adapter_worker = deepcopy(base_worker), deepcopy(adapter_worker)
    prohibit_training_external(base_worker)
    prohibit_training_external(adapter_worker)
    base_url = str((base_worker or {}).get("base") or "").rstrip("/")
    adapter_url = str((adapter_worker or {}).get("base") or "").rstrip("/")
    if not base_url or not adapter_url:
        raise ValueError("both a base and an adapter worker endpoint are required")
    if base_url == adapter_url:
        raise ValueError(
            f"base and adapter workers share the endpoint {base_url} — that is "
            "one identity, not two; refusing")

    def infer(target: dict[str, Any], prompt: str,
              sampling: dict[str, Any]) -> str:
        worker = adapter_worker if target.get("kind") == "adapter" \
            else base_worker
        prohibit_training_external(worker)
        report, _raw = coordinator.query_worker(worker, prompt)
        if not report.get("ok"):
            raise RuntimeError(report.get("answer") or "worker failed")
        return report.get("answer") or ""
    return infer

