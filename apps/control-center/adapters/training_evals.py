"""TRAINING Phase 3 — evaluation: prompts, paired outputs, blind ratings,
regressions, verdicts.

Generation goes through an INJECTED seam. In production `start_eval` is handed
the lookup that training_eval_bridge builds over a validated `eval_pairs@1`
result — real paired generation performed on the training node against the
job's exact pinned base. With nothing injected, the module-level `_generate`
applies; it returns None and the run refuses with EVAL_RUNNER_UNAVAILABLE —
honest, never simulated. The deterministic suite injects a fake.

Before any of that, the job/adapter pairing is LINEAGE-CHECKED
(training_eval_bridge.resume_preconditions): COMPLETE job in this project, an
adapter produced by that job, an agreeing pinned base repo+revision, and
adapter files that hash-match the job's artifacts. `base_model` is verified
against the job, not trusted. This is what makes a post-training eval — including
one resumed days later — impossible to point at the wrong run.

Truthfulness rules (training/ARCHITECTURE.md §7):

- ONE sampling settings object per run, used verbatim for base AND adapter —
  a comparison under different sampling is not a comparison.
- Blind A/B: each pair's side assignment is randomized per prompt and
  PERSISTED, along with the full unblinding map. The rater sees letters.
- No aggregate win-rate exists until every pair is rated or explicitly
  skipped. Partial ratings report progress, not conclusions.
- A REGRESSION is: the base PASSES a declared check and the adapter FAILS the
  same check. Base-fail + adapter-fail is recorded as both_failed — it is a
  quality fact, not an adapter regression. Evidence (both outputs, hashed,
  with per-side check results) is stored either way.
- Verdicts (ADOPTED / REJECTED / INCONCLUSIVE) are explicit, attributed
  operator acts. Nothing in this module — or anywhere — infers adoption from
  loss or win-rate.

Storage:
    <project>/evals/prompts.json               versioned prompt sets
    <project>/evals/runs/<evl_id>.json         one record per evaluation run
    <root>/regression-prompts.json             global regression prompt set
"""

from __future__ import annotations

import math

import hashlib
import json
import random
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from adapters import training_projects as tp

VERDICTS = ("ADOPTED", "REJECTED", "INCONCLUSIVE")
RATINGS = ("A", "B", "same", "skip")
CHECK_KINDS = ("contains", "regex", "json_parses")

DEFAULT_SAMPLING = {"temperature": 0.0, "max_tokens": 512}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# Generation seam — None until a real inference bridge exists
# ---------------------------------------------------------------------------

def _generate(model_ref: dict[str, Any], prompt: str,
              sampling: dict[str, Any]) -> str | None:
    """Produce one completion. `model_ref` is {"kind": "base"|"adapter",
    "job_id", "adapter_id", "base_model"}. This is the FALLBACK seam, used
    when no live generator is injected: the honest answer is None, so the run
    refuses rather than fabricating output. The live path injects
    `training_eval_bridge.paired_result_generator(...)` instead."""
    return None


def _holdout_metrics(pid: str, job_id: str,
                     dataset_version: str) -> dict[str, Any] | None:
    """Base-vs-adapter eval loss on the frozen holdout.

    Reads structured holdout from the COMPLETE job record / artifacts
    (final_metrics.json or holdout_metrics.json) rather than re-running
    CUDA evaluation here. Returns None when measurement is absent.
    """
    try:
        from adapters import training_jobs as tj
    except Exception:  # noqa: BLE001
        return None
    job = tj.job_view(job_id) if job_id else None
    if not isinstance(job, dict):
        return None
    holdout = job.get("holdout")
    if isinstance(holdout, dict) and holdout:
        return holdout
    final_metrics = job.get("final_metrics") or {}
    if isinstance(final_metrics, dict) and isinstance(final_metrics.get("holdout"), dict):
        return final_metrics["holdout"]
    # Fall back to on-disk artifacts collected at harvest
    try:
        art = tp.project_dir(pid) / "jobs" / job_id / "artifacts"
        for name in ("holdout_metrics.json", "final_metrics.json"):
            path_json = art / name
            if not path_json.is_file():
                continue
            obj = json.loads(path_json.read_text(encoding="utf-8"))
            if name == "holdout_metrics.json" and isinstance(obj, dict):
                return obj
            if isinstance(obj, dict) and isinstance(obj.get("holdout"), dict):
                return obj["holdout"]
    except (OSError, json.JSONDecodeError, TypeError, ValueError):
        return None
    return None


# ---------------------------------------------------------------------------
# Prompt sets — versioned, immutable per version
# ---------------------------------------------------------------------------

def _prompts_path(pid: str) -> Path:
    return tp.project_dir(pid) / "evals" / "prompts.json"


def _regression_path() -> Path:
    return tp.root() / "regression-prompts.json"


def _validate_prompts(prompts: Any) -> str | None:
    if not isinstance(prompts, list) or not prompts:
        return "a prompt set is a non-empty list"
    seen = set()
    for prompt in prompts:
        if not isinstance(prompt, dict):
            return "each prompt is an object"
        prompt_id = str(prompt.get("id") or "")
        if not prompt_id or prompt_id in seen:
            return "each prompt needs a unique id"
        seen.add(prompt_id)
        if not str(prompt.get("text") or "").strip():
            return f"prompt {prompt_id} has no text"
        for check in prompt.get("checks") or []:
            if not isinstance(check, dict) or check.get("kind") not in CHECK_KINDS:
                return (f"prompt {prompt_id}: checks must declare kind in "
                        f"{CHECK_KINDS}")
            if check["kind"] in ("contains", "regex") and \
                    not str(check.get("value") or ""):
                return f"prompt {prompt_id}: {check['kind']} check needs a value"
    return None


def _read_prompt_file(path: Path) -> dict[str, Any]:
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else {}
    except (OSError, json.JSONDecodeError, ValueError):
        return {}


def prompt_sets(pid: str) -> dict[str, Any]:
    store = _read_prompt_file(_prompts_path(pid))
    return {"active_version": store.get("active_version"),
            "versions": store.get("versions") or {}}


def get_prompt_version(pid: str, version: int) -> list[dict[str, Any]] | None:
    versions = prompt_sets(pid)["versions"]
    entry = versions.get(str(version))
    return entry.get("prompts") if isinstance(entry, dict) else None


def set_prompts(pid: str, prompts: list[dict[str, Any]], *,
                by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """A new immutable prompt-set version. Existing versions are never edited
    — eval runs reference their version forever."""
    if tp.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    err = _validate_prompts(prompts)
    if err:
        return False, {"detail": err}
    store = _read_prompt_file(_prompts_path(pid))
    versions = store.get("versions") or {}
    version = max([int(v) for v in versions], default=0) + 1
    versions[str(version)] = {"prompts": prompts, "created_at": _now(),
                              "by": by}
    tp._write_json(_prompts_path(pid),
                   {"active_version": version, "versions": versions})
    tp._audit("set_eval_prompts", f"{pid} v{version} prompts={len(prompts)}")
    return True, {"version": version, "prompts": len(prompts)}


def regression_prompts() -> list[dict[str, Any]]:
    store = _read_prompt_file(_regression_path())
    prompts = store.get("prompts")
    return prompts if isinstance(prompts, list) else []


# ---------------------------------------------------------------------------
# Checks
# ---------------------------------------------------------------------------

def run_check(check: dict[str, Any], text: str) -> bool:
    kind = check.get("kind")
    if kind == "contains":
        return str(check.get("value")) in text
    if kind == "regex":
        import re
        try:
            return re.search(str(check.get("value")), text) is not None
        except re.error:
            return False
    if kind == "json_parses":
        try:
            json.loads(text)
            return True
        except (json.JSONDecodeError, ValueError):
            return False
    return False


def _check_side(prompt: dict[str, Any], text: str) -> dict[str, Any] | None:
    checks = prompt.get("checks") or []
    if not checks:
        return None
    results = [{"kind": c.get("kind"), "value": c.get("value"),
                "passed": run_check(c, text)} for c in checks]
    return {"passed": all(r["passed"] for r in results), "results": results}


# ---------------------------------------------------------------------------
# Eval runs
# ---------------------------------------------------------------------------

def _runs_dir(pid: str) -> Path:
    return tp.project_dir(pid) / "evals" / "runs"


def get_run(pid: str, eval_id: str) -> dict[str, Any] | None:
    try:
        obj = json.loads((_runs_dir(pid) / f"{eval_id}.json")
                         .read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else None
    except (OSError, json.JSONDecodeError, ValueError):
        return None


def _write_run(pid: str, run: dict[str, Any]) -> None:
    tp._write_json(_runs_dir(pid) / f"{run['id']}.json", run)


def list_runs(pid: str) -> list[dict[str, Any]]:
    base = _runs_dir(pid)
    if not base.exists():
        return []
    out = []
    for path in sorted(base.glob("evl_*.json")):
        run = get_run(pid, path.stem)
        if run:
            out.append({"id": run["id"], "job_id": run.get("job_id"),
                        "adapter_id": run.get("adapter_id"),
                        "created_at": run.get("created_at"),
                        "rated": run.get("rated"),
                        "regressions": len(run.get("regressions") or []),
                        "verdict": (run.get("verdict") or {}).get("value")})
    return out


def eval_prompt_list(pid: str,
                     version: int) -> list[tuple[dict[str, Any], str]]:
    """The exact ordered prompt list an evaluation runs: the project's frozen
    set followed by the global regression set. ONE definition, so the live
    runner is handed precisely what start_eval will pair up."""
    project = get_prompt_version(pid, int(version)) or []
    return ([(p, "project") for p in project]
            + [(p, "regression") for p in regression_prompts()])


def start_eval(pid: str, *, job_id: str, adapter_id: str,
               base_model: dict[str, Any],
               prompts_version: int | None = None,
               sampling: dict[str, Any] | None = None,
               by: str = "operator",
               generate: Any = None,
               runtime_evidence: dict[str, Any] | None = None,
               ) -> tuple[bool, dict[str, Any]]:
    """Run the full paired evaluation.

    `generate` is the injected generation seam — in production the lookup
    built by training_eval_bridge.paired_result_generator over a validated
    `eval_pairs@1` result from the node. When omitted, the module-level
    `_generate` applies, which is None-by-default and makes the run refuse
    with EVAL_RUNNER_UNAVAILABLE rather than fabricate anything.

    The job/adapter pairing is LINEAGE-CHECKED before anything runs: the job
    must be COMPLETE and in this project, the adapter must have been produced
    by that job, the pinned base repo+revision must agree, and the adapter's
    files must hash-match the job's artifacts. `base_model` is verified against
    the job rather than trusted, so a caller cannot evaluate one job's adapter
    while claiming another base."""
    if tp.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}

    from adapters import training_eval_bridge as teb
    ok_pre, pre = teb.resume_preconditions(pid, job_id, adapter_id)
    if not ok_pre:
        return False, pre
    want_repo, want_rev = teb._base_identity(base_model)
    if not want_repo:
        return False, {"code": "BASE_MODEL_REQUIRED",
                       "detail": "base_model is required and must name the "
                                 "repo (or path) the job trained"}
    if (want_repo, want_rev) != (pre["base_repo"], pre["base_revision"]):
        return False, {"code": "BASE_MODEL_MISMATCH",
                       "detail": f"requested base {want_repo}@{want_rev or '?'} "
                                 f"is not the base job {job_id} trained "
                                 f"({pre['base_repo']}@{pre['base_revision']})"}

    sets = prompt_sets(pid)
    version = prompts_version or sets["active_version"]
    prompts = get_prompt_version(pid, int(version)) if version else None
    if not prompts:
        return False, {"detail": "no evaluation prompt set — define one "
                                 "before evaluating (POST .../evals/prompts)"}

    # ONE sampling object for both sides, frozen into the run
    sampling = {**DEFAULT_SAMPLING, **(sampling or {})}
    generate = generate or _generate

    eval_id = "evl_" + uuid.uuid4().hex[:8]
    rng = random.Random(eval_id)  # persisted below; the seed is convenience
    base_ref = {"kind": "base", "job_id": job_id, "base_model": base_model}
    adapter_ref = {"kind": "adapter", "job_id": job_id,
                   "adapter_id": adapter_id, "base_model": base_model}

    pairs: list[dict[str, Any]] = []
    unblinding: dict[str, dict[str, str]] = {}
    regressions: list[dict[str, Any]] = []

    for prompt, origin in eval_prompt_list(pid, int(version)):
        text = str(prompt["text"])
        base_out = generate(base_ref, text, sampling)
        adapter_out = generate(adapter_ref, text, sampling)
        if base_out is None or adapter_out is None:
            return False, {
                "code": "EVAL_RUNNER_UNAVAILABLE",
                "detail": "no inference bridge is wired for evaluation yet — "
                          "nothing was generated and nothing is simulated"}
        blinded_adapter_as = rng.choice(("A", "B"))
        unblinding[prompt["id"]] = (
            {"A": "adapter", "B": "base"} if blinded_adapter_as == "A"
            else {"A": "base", "B": "adapter"})
        base_checks = _check_side(prompt, base_out)
        adapter_checks = _check_side(prompt, adapter_out)
        pair = {
            "prompt_id": prompt["id"], "origin": origin,
            "prompt_sha": _sha(text),
            "base": {"text": base_out, "sha256": _sha(base_out),
                     "checks": base_checks},
            "adapter": {"text": adapter_out, "sha256": _sha(adapter_out),
                        "checks": adapter_checks},
            "blinded": {"adapter_as": blinded_adapter_as},
            "rating": None,
        }
        pairs.append(pair)
        if base_checks and adapter_checks:
            if base_checks["passed"] and not adapter_checks["passed"]:
                regressions.append({
                    "prompt_id": prompt["id"], "origin": origin,
                    "kind": "REGRESSION",
                    "detail": "base passes the declared check; adapter fails it",
                    "base": {"sha256": pair["base"]["sha256"],
                             "checks": base_checks},
                    "adapter": {"sha256": pair["adapter"]["sha256"],
                                "checks": adapter_checks}})
            elif not base_checks["passed"] and not adapter_checks["passed"]:
                regressions.append({
                    "prompt_id": prompt["id"], "origin": origin,
                    "kind": "BOTH_FAILED",
                    "detail": "base and adapter both fail the declared check "
                              "— a quality fact, not an adapter regression",
                    "base": {"sha256": pair["base"]["sha256"],
                             "checks": base_checks},
                    "adapter": {"sha256": pair["adapter"]["sha256"],
                                "checks": adapter_checks}})

    run = {
        "kind": "training-eval", "schema_version": 1,
        "id": eval_id, "project_id": pid,
        "job_id": job_id, "adapter_id": adapter_id,
        "created_at": _now(), "created_by": by,
        "prompts_version": int(version),
        "sampling": sampling,                    # the ONE settings object
        "base_model": pre["base_model"],
        "base_repo": pre["base_repo"],
        "base_revision": pre["base_revision"],   # the exact weights compared
        "lineage": {k: pre[k] for k in
                    ("job_id", "adapter_id", "dataset_version",
                     "adapter_files", "verified")},
        "runtime": runtime_evidence,             # how the outputs were produced
        "pairs": pairs,
        "unblinding": unblinding,                # persisted map
        "regressions": [r for r in regressions if r["kind"] == "REGRESSION"],
        "check_failures": [r for r in regressions if r["kind"] == "BOTH_FAILED"],
        "holdout": _holdout_metrics(pid, job_id, "") or
                   {"available": False,
                    "reason": "holdout metrics need the trainer environment "
                              "— wired at the integration gate"},
        "rated": {"done": 0, "of": len(pairs)},
        "verdict": None,
    }
    _write_run(pid, run)
    tp._audit("start_eval", f"{pid}/{eval_id} job={job_id} pairs={len(pairs)}")
    _attach_to_adapter(pid, adapter_id, eval_id)
    return True, run


def _attach_to_adapter(pid: str, adapter_id: str, eval_id: str) -> None:
    try:
        from adapters import training_registry
        training_registry.attach_eval(pid, adapter_id, eval_id)
    except Exception:
        pass  # registry linkage must not break the eval record itself


# ---------------------------------------------------------------------------
# Ratings — blind, explicit, complete-before-conclusive
# ---------------------------------------------------------------------------

def rate_pair(pid: str, eval_id: str, prompt_id: str, better: str, *,
              by: str = "operator") -> tuple[bool, dict[str, Any]]:
    if better not in RATINGS:
        return False, {"detail": f"rating must be one of {RATINGS}"}
    if not by or not str(by).strip():
        return False, {"detail": "ratings are attributed"}
    run = get_run(pid, eval_id)
    if run is None:
        return False, {"detail": f"unknown eval run {eval_id}"}
    pair = next((p for p in run["pairs"] if p["prompt_id"] == prompt_id), None)
    if pair is None:
        return False, {"detail": f"no pair for prompt {prompt_id}"}
    pair["rating"] = {"better": better, "by": str(by).strip(), "at": _now()}
    run["rated"] = {"done": sum(1 for p in run["pairs"] if p.get("rating")),
                    "of": len(run["pairs"])}
    _write_run(pid, run)
    return True, {"prompt_id": prompt_id, "rated": run["rated"]}


def summary(run: dict[str, Any]) -> dict[str, Any]:
    """Unblinded tallies — but ONLY when every pair is rated or skipped.
    An incomplete run reports progress and refuses to total anything."""
    rated = run.get("rated") or {}
    if rated.get("done", 0) < rated.get("of", 0):
        return {"complete": False, "rated": rated,
                "note": "win counts exist only once every pair is rated or "
                        "explicitly skipped"}
    counts = {"adapter_better": 0, "base_better": 0, "same": 0, "skipped": 0}
    unblinding = run.get("unblinding") or {}
    for pair in run.get("pairs") or []:
        rating = (pair.get("rating") or {}).get("better")
        if rating == "skip":
            counts["skipped"] += 1
        elif rating == "same":
            counts["same"] += 1
        elif rating in ("A", "B"):
            side = (unblinding.get(pair["prompt_id"]) or {}).get(rating)
            if side == "adapter":
                counts["adapter_better"] += 1
            elif side == "base":
                counts["base_better"] += 1
    return {"complete": True, "rated": rated, **counts}


def run_view(pid: str, eval_id: str, *,
             blind: bool = True) -> dict[str, Any] | None:
    """The served view. Blind by default: the rater sees A/B texts without
    side identities; the unblinding map stays server-side until summary."""
    run = get_run(pid, eval_id)
    if run is None:
        return None
    view = dict(run)
    view["summary"] = summary(run)
    if blind:
        blinded_pairs = []
        for pair in run["pairs"]:
            adapter_as = pair["blinded"]["adapter_as"]
            a_text = pair["adapter"]["text"] if adapter_as == "A" else pair["base"]["text"]
            b_text = pair["base"]["text"] if adapter_as == "A" else pair["adapter"]["text"]
            blinded_pairs.append({
                "prompt_id": pair["prompt_id"], "origin": pair["origin"],
                "A": a_text, "B": b_text,
                "rating": pair.get("rating")})
        view["pairs"] = blinded_pairs
        view.pop("unblinding", None)
    return view


# ---------------------------------------------------------------------------
# Verdict — explicit, attributed, never automatic
# ---------------------------------------------------------------------------


def _is_finite_loss_number(value: Any) -> bool:
    """True only for real finite ints/floats — not bool, str, NaN, or Inf."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return math.isfinite(float(value))


def holdout_is_usable(holdout: Any) -> bool:
    """True only when persisted holdout carries finite numeric losses.

    Accepts T2 live shape (base_loss/adapter_loss) and schema example shape
    (base_eval_loss/adapter_eval_loss). Rejects available:false, explicit
    non-empty error, bools, numeric strings, NaN, and +/-Infinity.
    No quality threshold — a finite poor score is still a valid measurement.
    """
    if not isinstance(holdout, dict) or not holdout:
        return False
    if holdout.get("available") is False:
        return False
    err = holdout.get("error")
    if isinstance(err, str) and err.strip():
        return False
    base = holdout.get("base_loss", holdout.get("base_eval_loss"))
    adapter = holdout.get("adapter_loss", holdout.get("adapter_eval_loss"))
    return _is_finite_loss_number(base) and _is_finite_loss_number(adapter)



def verify_measurement_for_adoption(
    pid: str,
    *,
    eval_id: str | None = None,
    adapter_id: str | None = None,
) -> tuple[bool, dict[str, Any]]:
    """Fail-closed: ADOPTED/promote require persisted measurement for lineage.

    Checks (no invented quality thresholds):
    - eval run (when eval_id given, or any attached when promoting via adapter)
    - job id on eval matches adapter.job_id
    - COMPLETE job preferred; job must exist
    - usable holdout persisted on that job (and/or harvested artifacts)
    - dataset_version agreement when both sides carry it
    - base repo/revision agreement when both sides carry it
    - adapter has artifact file entries (resulting artifact present in registry)
    """
    from adapters import training_jobs as tj
    from adapters import training_registry as training_registry

    run: dict[str, Any] | None = None
    if eval_id:
        run = get_run(pid, eval_id)
        if run is None:
            return False, {"code": "EVAL_MISSING",
                           "detail": f"unknown eval run {eval_id}"}
        adapter_id = adapter_id or run.get("adapter_id")
        job_id = run.get("job_id")
    else:
        job_id = None

    if not adapter_id:
        return False, {"code": "ADAPTER_REQUIRED",
                       "detail": "adapter_id is required to verify measurement lineage"}

    adapter = training_registry.get_adapter(pid, adapter_id)
    if adapter is None:
        return False, {"code": "ADAPTER_MISSING",
                       "detail": f"unknown adapter {adapter_id}"}

    if run is None:
        # Promote path: require at least one attached eval that matches lineage.
        eval_runs = list(adapter.get("eval_runs") or [])
        if not eval_runs:
            return False, {"code": "EVAL_REQUIRED",
                           "detail": "promotion/ADOPTED requires an attached "
                                     "evaluation run for this adapter "
                                     "(training complete alone is not enough)"}
        matched = None
        for eid in eval_runs:
            cand = get_run(pid, eid)
            if not isinstance(cand, dict):
                continue
            if cand.get("adapter_id") != adapter_id:
                continue
            if cand.get("job_id") != adapter.get("job_id"):
                continue
            matched = cand
            break
        if matched is None:
            return False, {"code": "EVAL_LINEAGE_MISMATCH",
                           "detail": "no attached eval run matches this "
                                     "adapter and its training job"}
        run = matched
        eval_id = run.get("id")
        job_id = run.get("job_id")

    job_id = job_id or run.get("job_id") or adapter.get("job_id")
    if not job_id:
        return False, {"code": "JOB_MISSING",
                       "detail": "evaluation/adapter carries no training job id"}

    if run.get("adapter_id") != adapter_id:
        return False, {"code": "EVAL_ADAPTER_MISMATCH",
                       "detail": f"eval {eval_id} is for adapter "
                                 f"{run.get('adapter_id')}, not {adapter_id}"}
    if run.get("job_id") != job_id:
        return False, {"code": "EVAL_JOB_MISMATCH",
                       "detail": f"eval {eval_id} job {run.get('job_id')} "
                                 f"does not match expected job {job_id}"}
    if adapter.get("job_id") != job_id:
        return False, {"code": "ADAPTER_JOB_MISMATCH",
                       "detail": f"adapter {adapter_id} was produced by "
                                 f"{adapter.get('job_id')}, not eval job {job_id}"}

    job = tj.job_view(job_id) if job_id else None
    if not isinstance(job, dict):
        return False, {"code": "JOB_MISSING",
                       "detail": f"training job {job_id} is not available"}

    # Artifact presence on adapter (resulting artifact identity)
    files = adapter.get("files") or []
    if not isinstance(files, list) or not files:
        return False, {"code": "ARTIFACT_MISSING",
                       "detail": f"adapter {adapter_id} has no registered "
                                 "artifact files"}

    # Dataset lineage when present on both
    spec = job.get("spec") or {}
    job_ds = spec.get("dataset_version")
    ad_ds = adapter.get("dataset_version")
    if job_ds and ad_ds and str(job_ds) != str(ad_ds):
        return False, {"code": "DATASET_LINEAGE_MISMATCH",
                       "detail": f"adapter dataset {ad_ds} != job dataset {job_ds}"}
    run_ds = (run.get("lineage") or {}).get("dataset_version")
    if run_ds and ad_ds and str(run_ds) != str(ad_ds):
        return False, {"code": "DATASET_LINEAGE_MISMATCH",
                       "detail": f"eval lineage dataset {run_ds} != "
                                 f"adapter dataset {ad_ds}"}

    # Base model identity when present
    job_base = spec.get("base_model") if isinstance(spec.get("base_model"), dict) else {}
    job_repo = job_base.get("repo") or job_base.get("path")
    job_rev = job_base.get("revision")
    run_repo = run.get("base_repo")
    run_rev = run.get("base_revision")
    if run_repo and job_repo and str(run_repo) != str(job_repo):
        return False, {"code": "BASE_MODEL_MISMATCH",
                       "detail": f"eval base {run_repo} != job base {job_repo}"}
    if run_rev and job_rev and str(run_rev) != str(job_rev):
        return False, {"code": "BASE_REVISION_MISMATCH",
                       "detail": f"eval revision {run_rev} != job revision {job_rev}"}

    holdout = _holdout_metrics(pid, job_id, str(job_ds or ad_ds or ""))
    if not holdout_is_usable(holdout):
        # Also reject explicit unavailable stub on the eval run alone
        return False, {"code": "MEASUREMENT_MISSING",
                       "detail": "persisted holdout/measurement is absent, "
                                 "incomplete, or marked unavailable for "
                                 f"job {job_id} — ADOPTED/promotion refused "
                                 "(fail closed; no fabricated metrics)"}

    return True, {
        "ok": True,
        "eval_id": eval_id or run.get("id"),
        "job_id": job_id,
        "adapter_id": adapter_id,
        "holdout": holdout,
        "dataset_version": ad_ds or job_ds,
    }


def set_verdict(pid: str, eval_id: str, value: str, *, note: str = "",
                by: str = "") -> tuple[bool, dict[str, Any]]:
    if value not in VERDICTS:
        return False, {"detail": f"verdict must be one of {VERDICTS}"}
    if not by or not str(by).strip():
        return False, {"detail": "a verdict is an attributed operator act — "
                                 "'by' is required"}
    run = get_run(pid, eval_id)
    if run is None:
        return False, {"detail": f"unknown eval run {eval_id}"}
    # Slice A: ADOPTED requires persisted measurement for this eval's lineage.
    # Other verdicts unchanged. Never fabricate metrics or silent-downgrade.
    if value == "ADOPTED":
        ok_m, evidence = verify_measurement_for_adoption(
            pid, eval_id=eval_id, adapter_id=run.get("adapter_id"))
        if not ok_m:
            return False, evidence
    verdict = {"value": value, "by": str(by).strip(),
               "note": note, "at": _now()}
    # Write eval first, then mirror to adapter registry. Fail closed if the
    # mirror cannot be completed — do not claim ADOPTED success when the
    # adapter record was not updated.
    run["verdict"] = verdict
    _write_run(pid, run)
    tp._audit("eval_verdict", f"{pid}/{eval_id} {value} by={by}")
    adapter_id = run.get("adapter_id")
    if adapter_id:
        try:
            from adapters import training_registry
            ok_mirror = training_registry.record_verdict(
                pid, adapter_id, value)
            if ok_mirror is False:
                return False, {
                    "detail": ("verdict written to eval run but adapter "
                               f"mirror failed for {adapter_id}"),
                    "eval_verdict": verdict,
                    "mirror_ok": False,
                }
        except Exception as exc:                          # noqa: BLE001
            return False, {
                "detail": ("verdict written to eval run but adapter mirror "
                           f"failed: {type(exc).__name__}: {exc}"),
                "eval_verdict": verdict,
                "mirror_ok": False,
            }
    return True, verdict
