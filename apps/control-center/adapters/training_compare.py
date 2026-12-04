"""T2-D — smallest explicit job-vs-job comparison helper.

Compares two COMPLETE (or measurable) training jobs by id: effective config
diff, holdout metrics, runtime/step, GPU/env facts, deterministic check/eval
results when present, and verdict. No sweeps, no experiment DB.
"""

from __future__ import annotations

from typing import Any


def _job_slice(job: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(job, dict):
        return None
    holdout = job.get("holdout")
    if not isinstance(holdout, dict):
        fm = job.get("final_metrics") or {}
        if isinstance(fm, dict) and isinstance(fm.get("holdout"), dict):
            holdout = fm["holdout"]
    env = job.get("environment")
    if not isinstance(env, dict):
        evidence = job.get("evidence") or {}
        if isinstance(evidence, dict):
            env = evidence.get("environment") or evidence
    eff = job.get("effective_config")
    summary = (job.get("final_metrics") or {}).get("summary") \
        if isinstance(job.get("final_metrics"), dict) else None
    if not isinstance(summary, dict):
        summary = {}
    return {
        "id": job.get("id"),
        "state": job.get("state"),
        "project_id": job.get("project_id"),
        "effective_config": eff if isinstance(eff, dict) else None,
        "holdout": holdout if isinstance(holdout, dict) else None,
        "environment": env if isinstance(env, dict) else None,
        "runtime_s": summary.get("train_runtime_s"),
        "global_step": summary.get("global_step"),
        "total_training_steps": summary.get("total_training_steps"),
        "resolved_warmup_steps": summary.get("resolved_warmup_steps"),
        "spec": job.get("spec"),
        "verdict": job.get("verdict"),
    }


def _flatten(obj: Any, prefix: str = "") -> dict[str, Any]:
    out: dict[str, Any] = {}
    if not isinstance(obj, dict):
        if prefix:
            out[prefix] = obj
        return out
    for key, value in obj.items():
        path = f"{prefix}.{key}" if prefix else str(key)
        if isinstance(value, dict):
            out.update(_flatten(value, path))
        else:
            out[path] = value
    return out


def _config_diff(a: dict[str, Any] | None,
                 b: dict[str, Any] | None) -> dict[str, Any]:
    fa, fb = _flatten(a or {}), _flatten(b or {})
    keys = sorted(set(fa) | set(fb))
    changed = []
    only_a = []
    only_b = []
    for key in keys:
        in_a, in_b = key in fa, key in fb
        if in_a and in_b:
            if fa[key] != fb[key]:
                changed.append({"path": key, "a": fa[key], "b": fb[key]})
        elif in_a:
            only_a.append({"path": key, "a": fa[key]})
        else:
            only_b.append({"path": key, "b": fb[key]})
    return {"changed": changed, "only_a": only_a, "only_b": only_b}


def _base_identity(job: dict[str, Any] | None) -> dict[str, Any] | None:
    """Meaningful base identity: repo + exact revision/pin (fail closed)."""
    if not isinstance(job, dict):
        return None
    candidates: list[dict[str, Any]] = []
    eff = job.get("effective_config")
    if isinstance(eff, dict) and isinstance(eff.get("base_model"), dict):
        candidates.append(eff["base_model"])
    spec = job.get("spec") if isinstance(job.get("spec"), dict) else {}
    if isinstance(spec.get("base_model"), dict):
        candidates.append(spec["base_model"])
    evidence = job.get("evidence") if isinstance(job.get("evidence"), dict) else {}
    if isinstance(evidence.get("base_model"), dict):
        candidates.append(evidence["base_model"])
    res = evidence.get("base_model_resolution")
    if isinstance(res, dict):
        candidates.append({
            "repo": res.get("resolved_repo") or res.get("requested_repo"),
            "revision": res.get("resolved_commit") or res.get("requested_revision"),
        })
    for cand in candidates:
        repo = str(cand.get("repo") or cand.get("path") or "").strip()
        rev = str(cand.get("revision") or "").strip()
        if repo and rev:
            return {"repo": repo, "revision": rev}
    return None


def _dataset_version(job: dict[str, Any] | None) -> str | None:
    if not isinstance(job, dict):
        return None
    spec = job.get("spec") if isinstance(job.get("spec"), dict) else {}
    ver = spec.get("dataset_version")
    return str(ver) if ver else None


def _val_sha256(job: dict[str, Any] | None) -> str | None:
    if not isinstance(job, dict):
        return None
    holdout = job.get("holdout")
    if not isinstance(holdout, dict):
        fm = job.get("final_metrics") if isinstance(job.get("final_metrics"), dict) else {}
        holdout = fm.get("holdout") if isinstance(fm.get("holdout"), dict) else None
    if isinstance(holdout, dict) and holdout.get("val_sha256"):
        return str(holdout["val_sha256"])
    evidence = job.get("evidence") if isinstance(job.get("evidence"), dict) else {}
    ds = evidence.get("dataset") if isinstance(evidence.get("dataset"), dict) else {}
    if ds.get("val_sha256"):
        return str(ds["val_sha256"])
    return None


def _experiment_controls(job_a: dict[str, Any],
                         job_b: dict[str, Any]) -> dict[str, Any]:
    """Apples-to-apples gates for comparing two training jobs."""
    base_a, base_b = _base_identity(job_a), _base_identity(job_b)
    ds_a, ds_b = _dataset_version(job_a), _dataset_version(job_b)
    val_a, val_b = _val_sha256(job_a), _val_sha256(job_b)
    base_same = (
        isinstance(base_a, dict) and isinstance(base_b, dict)
        and base_a.get("repo") == base_b.get("repo")
        and base_a.get("revision") == base_b.get("revision")
        and bool(base_a.get("repo")) and bool(base_a.get("revision"))
    )
    dataset_same = bool(ds_a) and bool(ds_b) and ds_a == ds_b
    val_same = bool(val_a) and bool(val_b) and val_a == val_b
    comparable = bool(base_same and dataset_same and val_same)
    return {
        "base_model_same": base_same,
        "dataset_version_same": dataset_same,
        "val_sha256_same": val_same,
        "comparable": comparable,
        "a": {"base_model": base_a, "dataset_version": ds_a, "val_sha256": val_a},
        "b": {"base_model": base_b, "dataset_version": ds_b, "val_sha256": val_b},
    }


def _holdout_delta(a: dict[str, Any] | None,
                   b: dict[str, Any] | None,
                   *,
                   comparable: bool) -> dict[str, Any] | None:
    if not isinstance(a, dict) or not isinstance(b, dict):
        return None
    out: dict[str, Any] = {
        "a": {k: a.get(k) for k in
              ("base_loss", "adapter_loss", "delta", "val_sha256",
               "global_step", "method", "eval_runtime_s")},
        "b": {k: b.get(k) for k in
              ("base_loss", "adapter_loss", "delta", "val_sha256",
               "global_step", "method", "eval_runtime_s")},
    }
    # Cross-dataset / mismatched-control deltas are never a controlled result.
    if not comparable:
        return out
    aa, ba = a.get("adapter_loss"), b.get("adapter_loss")
    if isinstance(aa, (int, float)) and isinstance(ba, (int, float)):
        out["adapter_loss_change"] = float(ba) - float(aa)
    da, db = a.get("delta"), b.get("delta")
    if isinstance(da, (int, float)) and isinstance(db, (int, float)):
        out["holdout_delta_change"] = float(db) - float(da)
    return out


def _env_facts(env: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(env, dict):
        return None
    gpu = env.get("gpu") if isinstance(env.get("gpu"), dict) else {}
    return {
        "gpu_name": gpu.get("name"),
        "nvidia_driver": env.get("nvidia_driver"),
        "cuda_runtime": env.get("cuda_runtime"),
        "torch": env.get("torch"),
        "entrypoint_sha256": env.get("entrypoint_sha256"),
        "orchestrator_git_commit": env.get("orchestrator_git_commit"),
        "platform": env.get("platform"),
    }


def compare_jobs(job_id_a: str, job_id_b: str) -> tuple[bool, dict[str, Any]]:
    """Compare two jobs by explicit ids. Fail closed if either is unknown."""
    from adapters import training_jobs as tj
    from adapters import training_registry as tr

    if not job_id_a or not job_id_b:
        return False, {"detail": "both a and b job ids are required"}
    if job_id_a == job_id_b:
        return False, {"detail": "compare requires two distinct job ids"}

    job_a = tj.job_view(job_id_a)
    job_b = tj.job_view(job_id_b)
    if job_a is None:
        return False, {"detail": f"unknown job {job_id_a}"}
    if job_b is None:
        return False, {"detail": f"unknown job {job_id_b}"}

    sa, sb = _job_slice(job_a), _job_slice(job_b)

    # Attach adapter verdict when the job produced a registered adapter
    def _verdict_for(job: dict[str, Any]) -> Any:
        pid = job.get("project_id")
        if not pid:
            return None
        try:
            for adapter in tr.list_adapters(str(pid)):
                if adapter.get("job_id") == job.get("id"):
                    return adapter.get("verdict")
        except Exception:  # noqa: BLE001
            return None
        return None

    verdict_a = _verdict_for(job_a)
    verdict_b = _verdict_for(job_b)

    controls = _experiment_controls(job_a, job_b)
    comparable = bool(controls.get("comparable"))

    return True, {
        "a": {**sa, "verdict": verdict_a},
        "b": {**sb, "verdict": verdict_b},
        "controls": controls,
        "effective_config_diff": _config_diff(
            sa.get("effective_config"), sb.get("effective_config")),
        "holdout_comparison": _holdout_delta(
            sa.get("holdout"), sb.get("holdout"), comparable=comparable),
        "runtime": {
            "a_s": sa.get("runtime_s"), "b_s": sb.get("runtime_s"),
            "a_global_step": sa.get("global_step"),
            "b_global_step": sb.get("global_step"),
            "a_total_training_steps": sa.get("total_training_steps"),
            "b_total_training_steps": sb.get("total_training_steps"),
            "a_resolved_warmup_steps": sa.get("resolved_warmup_steps"),
            "b_resolved_warmup_steps": sb.get("resolved_warmup_steps"),
        },
        "environment": {
            "a": _env_facts(sa.get("environment")),
            "b": _env_facts(sb.get("environment")),
        },
        "verdicts": {"a": verdict_a, "b": verdict_b},
    }
