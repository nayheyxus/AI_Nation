"""TRAINING Phase 2 — job store, state machine, executor client.

SCAFFOLDING: everything here is real code, but no live training happens —
the node executor it talks to is not deployed, and the deterministic suite
drives these paths through monkeypatched seams. The supervised real CUDA run
is a separately-approved integration gate.

State machine (training/ARCHITECTURE.md §5):

    DRAFT → VALIDATING → PREPARING → TRAINING → EVALUATING → COMPLETE
    any active state → ERROR (with the actual error)
    PREPARING|TRAINING|EVALUATING → CANCELING → CANCELED (confirmed exit only)

Truthfulness rules implemented here:
- every transition appends to `steps[]` with a timestamp; job.json is the
  restart-surviving record and progress.jsonl is append-only trainer evidence
- TRAINING is claimed only while the executor reports a live process; a live
  process with no fresh events is surfaced as STALLED, never as progress
- there is no percent anywhere; `total_steps` exists only if the trainer
  announced it in its own events
- CANCELED is claimed only after the executor confirms the process exited
- a job the executor no longer knows becomes ERROR(ORPHANED), preserving the
  last evidence
- a poll that does NOT complete is evidence ABSENT, not evidence of death: it
  is surfaced as `executor_degraded` and retried under a bounded budget
  (consecutive-failure count AND grace window). EXECUTOR_LOST is claimed only
  when both ceilings are exceeded, so a genuinely dead executor still fails
  closed while a temporarily starved one cannot kill a healthy training job
- artifacts are fetched and SHA-256 hashed before COMPLETE is claimed

Structural safety: this module can cancel ITS OWN training job through the
executor's cancel endpoint. It has no code path that touches an inference
worker, REINS engine, RPC sidecar or Superbrain — the conflict checks in
training_nodes.py refuse instead.

Seams (monkeypatched by tests): _executor_submit, _executor_status,
_executor_cancel, _fetch_artifact, _setting.

Timing knobs available through `_setting` (all bounded, all overridable by the
deterministic suite): poll_interval_s, stall_after_s, max_train_s,
executor_status_timeout_s, executor_submit_timeout_s, executor_cancel_timeout_s,
poll_failure_max_consecutive, poll_failure_grace_s, poll_failure_backoff_cap_s,
poll_gone_confirmations, reconcile_status_attempts,
reconcile_status_retry_delay_s, artifact_fetch_attempts, artifact_timeout_s,
artifact_retry_delay_s.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib import error as urlerror
from urllib import request as urlrequest

from adapters import training_backends as tb
from adapters import training_datasets as td
from adapters import training_nodes as tn
from adapters import training_projects as tp

# ---------------------------------------------------------------------------
# States
# ---------------------------------------------------------------------------

DRAFT = "DRAFT"
VALIDATING = "VALIDATING"
PREPARING = "PREPARING"
TRAINING = "TRAINING"
EVALUATING = "EVALUATING"
COMPLETE = "COMPLETE"
ERROR = "ERROR"
CANCELING = "CANCELING"
CANCELED = "CANCELED"

STATES = (DRAFT, VALIDATING, PREPARING, TRAINING, EVALUATING, COMPLETE,
          ERROR, CANCELING, CANCELED)
ACTIVE_STATES = frozenset({VALIDATING, PREPARING, TRAINING, EVALUATING, CANCELING})
TERMINAL_STATES = frozenset({COMPLETE, ERROR, CANCELED})

_lock = threading.RLock()
_active: dict[str, Any] = {"job_id": None, "cancel": False}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _setting(key: str, fallback: float) -> float:
    """Timing knobs, seam-shaped for the deterministic suite."""
    return fallback


# ---------------------------------------------------------------------------
# Executor client seams (contract: training/executor/CONTRACT.md)
# ---------------------------------------------------------------------------

def _http_json(method: str, url: str, payload: dict[str, Any] | None = None,
               timeout: float = 6.0) -> tuple[int, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    request = urlrequest.Request(url, data=data, method=method, headers={
        "Content-Type": "application/json"})
    try:
        with urlrequest.urlopen(request, timeout=timeout) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except urlerror.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read().decode("utf-8"))
        except Exception:
            return exc.code, {"detail": str(exc)}
    except (urlerror.URLError, OSError, ValueError) as exc:
        return 0, {"detail": f"{type(exc).__name__}: {exc}"}


def _executor_submit(url: str, job_id: str,
                     payload: dict[str, Any]) -> tuple[bool, Any]:
    # Submit carries the staged dataset inline (base64) — it is the largest
    # request on the wire and must not share the status poll's short budget.
    status, body = _http_json("POST", url.rstrip("/") + "/train/jobs",
                              {"job_id": job_id, "payload": payload},
                              timeout=_setting("executor_submit_timeout_s", 120.0))
    return status == 201, body


def _executor_status(url: str, job_id: str, after: int) -> tuple[bool, Any]:
    """One status poll. The timeout is BOUNDED but generous: the executor
    shares a host with the trainer, and a healthy trainer's first step
    (Triton/torch JIT compile) saturates every core for tens of seconds. A
    slow answer is not a dead executor — the supervisor's failure budget,
    not this timeout, decides EXECUTOR_LOST."""
    status, body = _http_json(
        "GET", url.rstrip("/") + f"/train/jobs/{job_id}?after={after}",
        timeout=_setting("executor_status_timeout_s", 20.0))
    if status == 200:
        return True, body
    return False, {"http_status": status, **(body if isinstance(body, dict) else {})}


def _executor_cancel(url: str, job_id: str) -> tuple[bool, Any]:
    status, body = _http_json(
        "POST", url.rstrip("/") + f"/train/jobs/{job_id}/cancel",
        timeout=_setting("executor_cancel_timeout_s", 15.0))
    return status in (200, 202), body


# Poll-failure taxonomy. The distinction that matters: did the executor ANSWER
# (authoritative — act on it) or did the request not complete (evidence absent
# — retry within a bounded budget)?
POLL_GONE = "GONE"            # 404: the executor answered "I don't know it"
POLL_REFUSED = "REFUSED"      # other 4xx: answered and rejected the request
POLL_TRANSIENT = "TRANSIENT"  # no answer / 5xx / overload: evidence absent


def _poll_failure_kind(status: dict[str, Any] | None) -> str:
    code = int((status or {}).get("http_status") or 0)
    if code == 404:
        return POLL_GONE
    if code == 0 or code >= 500 or code in (408, 425, 429):
        return POLL_TRANSIENT
    return POLL_REFUSED


def _poll_detail(status: dict[str, Any] | None) -> str:
    status = status or {}
    return str(status.get("detail")
               or status.get("http_status")
               or "no detail")


def _executor_status_resilient(url: str, job_id: str, after: int, *,
                               attempts: int, delay: float) -> tuple[bool, Any]:
    """A status read that tolerates a bounded number of TRANSIENT failures.
    An authoritative answer (404 / other 4xx) short-circuits immediately —
    fail-closed behaviour for a genuinely gone job is unchanged."""
    last: Any = {"http_status": 0, "detail": "no attempt made"}
    for attempt in range(max(1, attempts)):
        ok, status = _executor_status(url, job_id, after)
        if ok:
            return True, status
        last = status
        if _poll_failure_kind(status) != POLL_TRANSIENT:
            return False, status
        if attempt < attempts - 1:
            time.sleep(max(0.0, delay))
    return False, last


def _fetch_artifact(url: str, job_id: str, relpath: str) -> bytes | None:
    """ONE attempt at one artifact (the transport seam). Adapter weights are
    hundreds of MB, fetched from a host that is still flushing checkpoints,
    so the timeout is generous but bounded. The RETRY budget lives at the call
    site — see `_fetch_artifact_resilient` — so it applies to the seam the
    deterministic suite substitutes as well as to real HTTP."""
    try:
        with urlrequest.urlopen(
                url.rstrip("/") + f"/train/jobs/{job_id}/artifacts/{relpath}",
                timeout=_setting("artifact_timeout_s", 180.0)) as response:
            return response.read()
    except (urlerror.URLError, OSError):
        return None


def _fetch_artifact_resilient(url: str, job_id: str,
                              relpath: str) -> bytes | None:
    """A slow artifact read is not a missing artifact. Bounded retries; a
    genuinely absent artifact still returns None and still fails the job."""
    attempts = max(1, int(_setting("artifact_fetch_attempts", 3)))
    delay = _setting("artifact_retry_delay_s", 2.0)
    for attempt in range(attempts):
        data = _fetch_artifact(url, job_id, relpath)
        if data is not None:
            return data
        if attempt < attempts - 1:
            time.sleep(max(0.0, delay))
    return None


# ---------------------------------------------------------------------------
# Store
# ---------------------------------------------------------------------------

def _jobs_dir(pid: str):
    return tp.project_dir(pid) / "jobs"


def _index_path():
    return tp.root() / "jobs-index.json"


def _index() -> dict[str, str]:
    try:
        obj = json.loads(_index_path().read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else {}
    except (OSError, json.JSONDecodeError, ValueError):
        return {}


def _index_add(job_id: str, pid: str) -> None:
    table = _index()
    table[job_id] = pid
    tp._write_json(_index_path(), table)


def _job_path(job_id: str):
    pid = _index().get(job_id)
    return (None, None) if pid is None else (pid, _jobs_dir(pid) / job_id)


def _read_job(job_id: str) -> dict[str, Any] | None:
    _pid, path = _job_path(job_id)
    if path is None:
        return None
    job_path = path / "job.json"
    # One retry: Windows waiters can tear-read during atomic replace.
    for attempt in range(2):
        try:
            obj = json.loads(job_path.read_text(encoding="utf-8"))
            return obj if isinstance(obj, dict) else None
        except (OSError, json.JSONDecodeError, ValueError):
            if attempt == 0:
                time.sleep(0.01)
                continue
            return None
    return None


def _write_job(job: dict[str, Any]) -> None:
    # RLock: serialize all job.json writers even when a caller forgot the
    # outer critical section (create_draft / poll bookkeeping / harvest).
    with _lock:
        pid = job["project_id"]
        tp._write_json(_jobs_dir(pid) / job["id"] / "job.json", job)


def _append_progress(job: dict[str, Any], event: dict[str, Any]) -> None:
    path = _jobs_dir(job["project_id"]) / job["id"] / "progress.jsonl"
    tp._append_jsonl(path, {**event, "at": _now()})


def read_progress(job_id: str, after: int = 0) -> list[dict[str, Any]]:
    _pid, path = _job_path(job_id)
    if path is None:
        return []
    return tp._read_jsonl(path / "progress.jsonl")[max(0, after):]


def _transition(job_id: str, state: str, **extra: Any) -> dict[str, Any] | None:
    with _lock:
        job = _read_job(job_id)
        if job is None:
            return None
        job["state"] = state
        job["steps"].append({"state": state, "at": _now()})
        job.update(extra)
        _write_job(job)
        return job


def _fail(job_id: str, code: str, detail: str, **extra: Any) -> None:
    _transition(job_id, ERROR, error=detail, error_code=code, **extra)
    with _lock:
        if _active.get("job_id") == job_id:
            _active.update({"job_id": None, "cancel": False})


# ---------------------------------------------------------------------------
# Draft / view
# ---------------------------------------------------------------------------

def create_draft(pid: str, spec: dict[str, Any]) -> tuple[bool, dict[str, Any]]:
    if tp.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    backend = tb.get(str(spec.get("backend") or ""))
    if backend is None:
        return False, {"detail": f"unknown backend {spec.get('backend')!r}; "
                                 f"available: {', '.join(tb.ids())}"}
    if not str(spec.get("node") or "").strip():
        return False, {"detail": "spec.node is required — the operator names "
                                 "the training node explicitly"}
    if not str(spec.get("dataset_version") or "").strip():
        return False, {"detail": "spec.dataset_version is required"}
    job_id = "job_" + uuid.uuid4().hex[:8]
    job = {
        "kind": "training-job", "schema_version": 1,
        "id": job_id, "project_id": pid,
        "spec": spec,
        "state": DRAFT,
        "created_at": _now(),
        "steps": [{"state": DRAFT, "at": _now()}],
        "validation": None,
        "node_facts_snapshot": None,
        "total_steps": None,
        "last_event": None,
        "events_seen": 0,
        "stalled": False,
        "cancel_requested": False,
        "error": None, "error_code": None,
        "artifacts": [],
        "executor_cursor": 0,
        # Executor reachability, kept separate from trainer progress. A poll
        # that does not complete is recorded as DEGRADED — never as progress,
        # and never (on its own) as death.
        "executor_degraded": False,
        "poll_failures": 0,
        "last_poll_error": None,
        "last_successful_poll_at": None,
    }
    _write_job(job)
    _index_add(job_id, pid)
    return True, job


def job_view(job_id: str) -> dict[str, Any] | None:
    job = _read_job(job_id)
    if job is None:
        return None
    view = dict(job)
    view["is_active"] = job["state"] in ACTIVE_STATES
    return view


def list_jobs(pid: str) -> list[dict[str, Any]]:
    out = []
    for job_id, mapped in sorted(_index().items()):
        if mapped != pid:
            continue
        job = _read_job(job_id)
        if job:
            out.append({"id": job["id"], "state": job["state"],
                        "created_at": job.get("created_at"),
                        "node": (job.get("spec") or {}).get("node"),
                        "dataset_version": (job.get("spec") or {}).get("dataset_version"),
                        "stalled": job.get("stalled"),
                        "executor_degraded": bool(job.get("executor_degraded")),
                        "last_event": job.get("last_event"),
                        "error_code": job.get("error_code")})
    return out


# ---------------------------------------------------------------------------
# Validation — everything checkable without side effects
# ---------------------------------------------------------------------------

# Resource guards (control-plane side). Executor-side facts (VRAM) come from
# node_facts; these are the guards the control plane can enforce itself before
# a job is ever submitted. `_free_disk_gb` is a seam so the deterministic
# suite governs it without touching a real disk.
#
# The free-disk floor is a LIVE guard: default 0 (disabled) so it never fails
# a run on whatever disk the deterministic suite happens to sit on; the live
# acceptance runner sets a real floor via CC_TRAINING_MIN_FREE_DISK_GB (10).
import os as _os
DEFAULT_MIN_FREE_DISK_GB = 10.0


def _min_free_disk_gb() -> float:
    try:
        return float(_os.environ.get("CC_TRAINING_MIN_FREE_DISK_GB") or 0.0)
    except (TypeError, ValueError):
        return 0.0


def _free_disk_gb(path) -> float | None:
    """Best-effort free space (GiB) at a path; None if it cannot be read.
    Seam — monkeypatched in tests."""
    import shutil
    try:
        return round(shutil.disk_usage(str(path)).free / (1024 ** 3), 2)
    except OSError:
        return None


def _resource_guard_issues(spec: dict[str, Any]) -> list[dict[str, Any]]:
    """Two guards a runaway training job most needs and the control plane can
    check itself: enough free disk for artifacts, and an output location that
    can never overwrite the base model."""
    issues: list[dict[str, Any]] = []
    floor = _min_free_disk_gb()
    if floor > 0:
        free = _free_disk_gb(tp.root())
        if free is not None and free < floor:
            issues.append({"code": "LOW_DISK",
                           "detail": f"only {free} GiB free at the training root; "
                                     f"need >= {floor} GiB for artifacts"})
    # base-overwrite protection: a LOCAL base path must not sit inside the
    # training runs root (where adapters/checkpoints are written).
    base = (spec.get("base_model") or {})
    base_path = str(base.get("path") or "").strip()
    if base_path:
        try:
            bp = Path(base_path).resolve()
            root = Path(str(tp.root())).resolve()
            if bp == root or bp.is_relative_to(root):
                issues.append({"code": "BASE_INSIDE_OUTPUT_ROOT",
                               "detail": "base_model.path is inside the training "
                                         "output root — refused so training can "
                                         "never overwrite the base model"})
        except (OSError, ValueError):
            pass
    return issues


def validate_job(job_id: str) -> tuple[bool, dict[str, Any]]:
    job = _read_job(job_id)
    if job is None:
        return False, {"detail": f"unknown job {job_id}"}
    pid, spec = job["project_id"], job.get("spec") or {}
    backend = tb.get(str(spec.get("backend") or ""))
    issues: list[dict[str, Any]] = []

    # 1 — dataset: existence, taint, explicit inspection ACK, split health
    issues += td.validate_for_training(pid, str(spec.get("dataset_version")))
    # 1b — the frozen files that must be staged to the node exist + are readable
    issues += td.staging_preflight(pid, str(spec.get("dataset_version")))
    # 2 — backend-parameter validation
    issues += backend.validate(spec) if backend else \
        [{"code": "UNKNOWN_BACKEND", "detail": str(spec.get("backend"))}]
    # 2b — control-plane resource guards (disk + base-overwrite)
    issues += _resource_guard_issues(spec)
    # 3 — node facts, hard conflicts, fit arithmetic
    node = str(spec.get("node") or "")
    facts = tn.node_facts(node)
    issues += tn.hard_refusals(node, facts)
    estimate = None
    if backend is not None:
        estimate = backend.estimate(spec, facts)
        if facts.get("executor_reachable") and not estimate.get("fits"):
            issues.append({
                "code": "DOES_NOT_FIT",
                "detail": (f"estimated {estimate['total_gb']} GB needed "
                           f"({estimate['weights_gb']} weights + "
                           f"{estimate['adapter_gb']} adapter + "
                           f"{estimate['activations_gb']} activations + "
                           f"{estimate['headroom_gb']} headroom) vs "
                           f"{estimate['vram_free_gb']} GB free on {node}"),
                "estimate": estimate})

    result = {"at": _now(), "issues": issues, "estimate": estimate,
              "ok": not issues}
    with _lock:
        job = _read_job(job_id) or job
        job["validation"] = result
        job["node_facts_snapshot"] = {
            k: facts.get(k) for k in ("node", "executor_url",
                                      "executor_reachable", "vram_total_gb",
                                      "vram_free_gb", "reins_engine",
                                      "superbrain")}
        _write_job(job)
    return True, result


# ---------------------------------------------------------------------------
# Start / run
# ---------------------------------------------------------------------------

def start_job(job_id: str) -> tuple[bool, dict[str, Any]]:
    with _lock:
        job = _read_job(job_id)
        if job is None:
            return False, {"detail": f"unknown job {job_id}"}
        if job["state"] != DRAFT:
            return False, {"detail": f"{job_id} is {job['state']} — only a "
                                     "DRAFT job can start; resume is a new "
                                     "job with lineage"}
        if _active.get("job_id"):
            return False, {"detail": f"training job {_active['job_id']} is "
                                     "already active — one at a time; "
                                     "duplicate starts are refused",
                           "active_job": _active["job_id"]}
        _active.update({"job_id": job_id, "cancel": False})
        _transition(job_id, VALIDATING)
    threading.Thread(target=_run_job, args=(job_id,), daemon=True,
                     name=f"training-{job_id}").start()
    return True, {"state": VALIDATING, "job_id": job_id}


def cancel_job(job_id: str) -> tuple[bool, dict[str, Any]]:
    with _lock:
        job = _read_job(job_id)
        if job is None:
            return False, {"detail": f"unknown job {job_id}"}
        if job["state"] not in ACTIVE_STATES:
            return False, {"detail": f"{job_id} is {job['state']} — nothing "
                                     "to cancel"}
        if _active.get("job_id") != job_id:
            return False, {"detail": f"{job_id} has no live supervisor in "
                                     "this process — run reconciliation"}
        _active["cancel"] = True
        job = _read_job(job_id)
        job["cancel_requested"] = True
        _write_job(job)
    return True, {"canceling": True, "job_id": job_id}


def _cancel_requested(job_id: str) -> bool:
    with _lock:
        return bool(_active.get("job_id") == job_id and _active.get("cancel"))


def _run_job(job_id: str) -> None:
    try:
        job = _read_job(job_id)
        pid, spec = job["project_id"], job["spec"]
        backend = tb.get(spec["backend"])
        node = str(spec["node"])

        # VALIDATING — the full check, freshly, with results stored
        ok, result = validate_job(job_id)
        if not ok or not result["ok"]:
            _fail(job_id, "VALIDATION_FAILED",
                  "; ".join(i.get("detail") or i.get("code", "?")
                            for i in result.get("issues", [])) or "validation failed")
            return
        if _cancel_requested(job_id):
            _transition(job_id, CANCELED, finished_at=_now())
            _release(job_id)
            return

        # PREPARING — stage the immutable dataset into the payload, then hand
        # the typed payload to the executor. The dataset files travel WITH the
        # job (payload.files) so no shared drive / SMB / manual copy is needed;
        # a staging failure fails the job BEFORE anything is submitted.
        url = str(tn.node_facts(node).get("executor_url") or "")
        ok_stage, staged = td.staging_files(pid, str(spec.get("dataset_version")))
        if not ok_stage:
            _fail(job_id, staged.get("code", "DATASET_STAGING_FAILED"),
                  str(staged.get("detail") or staged))
            return
        try:
            payload = backend.render_run(spec, job_id, files=staged["files"])
        except ValueError as exc:
            _fail(job_id, "DATASET_STAGING_REJECTED", str(exc))
            return
        # dataset identity + per-file staging facts recorded on the job (the X1
        # side of the X1==node hash proof); heavy b64 is not duplicated here.
        dataset_staging = {
            "dataset_id": staged.get("dataset_id"),
            "content_sha256": staged.get("content_sha256"),
            "source_hashes": staged.get("source_hashes"),
            "files": [{"dest": f["dest"], "bytes": f["bytes"],
                       "sha256": f["sha256"]} for f in staged["files"]],
        }
        if not _transition(job_id, PREPARING, run_payload=payload,
                           dataset_staging=dataset_staging):
            return
        accepted, body = _executor_submit(url, job_id, payload)
        if not accepted:
            _fail(job_id, "EXECUTOR_REFUSED",
                  str((body or {}).get("detail") or body))
            return
        # the executor verifies each staged file's sha256 after writing and
        # echoes what it wrote — record the NODE side of the hash proof.
        if isinstance(body, dict) and body.get("staged"):
            _transition(job_id, PREPARING, executor_staged=body["staged"])

        # TRAINING → EVALUATING → COMPLETE lives in _supervise_training, the
        # same loop reattachment uses — evidence-only progress either way.
        _transition(job_id, TRAINING, started_training_at=_now())
        _supervise_training(job_id)
    except Exception as exc:  # a job failure must never crash the server
        _fail(job_id, "JOB_CRASHED", f"{type(exc).__name__}: {exc}")


def _release(job_id: str) -> None:
    with _lock:
        if _active.get("job_id") == job_id:
            _active.update({"job_id": None, "cancel": False})


# ---------------------------------------------------------------------------
# Restart reconciliation
# ---------------------------------------------------------------------------

def reconcile() -> list[dict[str, Any]]:
    """After a Control Center restart: every job persisted in an active state
    has no supervisor thread. Ask the executor what is true and either
    reattach or record ERROR(ORPHANED)/exit honestly."""
    outcomes = []
    for job_id, pid in list(_index().items()):
        job = _read_job(job_id)
        if job is None or job["state"] not in ACTIVE_STATES:
            continue
        with _lock:
            if _active.get("job_id") == job_id:
                continue  # supervised in this process; nothing to reconcile
        node = str((job.get("spec") or {}).get("node") or "")
        url = str(tn.node_facts(node).get("executor_url") or "")
        # A restart often coincides with a host still under load; one
        # unanswered probe must not condemn a live trainer to ORPHANED.
        # An authoritative 404 still short-circuits on the first answer.
        ok, status = (_executor_status_resilient(
                          url, job_id, int(job.get("executor_cursor") or 0),
                          attempts=max(1, int(_setting(
                              "reconcile_status_attempts", 3))),
                          delay=_setting("reconcile_status_retry_delay_s", 1.0))
                      if url else (False, {"http_status": 0,
                                           "detail": "no executor configured"}))
        if ok and status.get("state") == "RUNNING":
            with _lock:
                if _active.get("job_id"):
                    outcomes.append({"job": job_id, "outcome": "WAITING",
                                     "detail": "another job holds the slot"})
                    continue
                _active.update({"job_id": job_id, "cancel": False})
            threading.Thread(target=_run_job_reattached, args=(job_id,),
                             daemon=True).start()
            outcomes.append({"job": job_id, "outcome": "REATTACHED"})
        elif ok and status.get("state") == "EXITED":
            code = status.get("exit_code")
            _fail(job_id, "EXITED_WHILE_UNSUPERVISED",
                  f"trainer exited (code {code}) while the control center "
                  "was down; artifacts were not collected — resume from the "
                  "last checkpoint as a new job", **_exit_extra(status))
            outcomes.append({"job": job_id, "outcome": "EXITED_WHILE_UNSUPERVISED"})
        else:
            _fail(job_id, "ORPHANED",
                  "the executor no longer knows this job "
                  f"({(status or {}).get('detail') or 'unknown'}); "
                  "last persisted evidence retained")
            outcomes.append({"job": job_id, "outcome": "ORPHANED"})
    return outcomes


def _run_job_reattached(job_id: str) -> None:
    """Resume supervising a job whose trainer is still alive: same loop,
    entered at the TRAINING phase."""
    try:
        job = _read_job(job_id)
        if job["state"] != TRAINING:
            _transition(job_id, TRAINING, reattached_at=_now())
        else:
            with _lock:
                job["reattached_at"] = _now()
                _write_job(job)
        # delegate to the main loop body by re-running from TRAINING
        _supervise_training(job_id)
    except Exception as exc:
        _fail(job_id, "JOB_CRASHED", f"{type(exc).__name__}: {exc}")


def _mark_poll_health(job_id: str, *, degraded: bool, failures: int,
                      detail: str | None) -> None:
    """Record executor REACHABILITY on the job, separately from trainer
    progress. A degraded poll is surfaced as degraded — it never fabricates
    progress and it never, on its own, claims the trainer died."""
    with _lock:
        job = _read_job(job_id)
        if job is None:
            return
        job["executor_degraded"] = bool(degraded)
        job["poll_failures"] = int(failures)
        job["last_poll_error"] = detail
        if not degraded:
            job["last_successful_poll_at"] = _now()
        _write_job(job)


MAX_POLL_INCIDENTS = 50


def _record_poll_incident(job_id: str, failures: int, seconds: float) -> None:
    """A survived degradation: the executor went quiet and came back. Kept on
    the job so a recovered run is auditable and never looks like a clean one."""
    with _lock:
        job = _read_job(job_id)
        if job is None:
            return
        incidents = list(job.get("poll_incidents") or [])
        incidents.append({"at": _now(), "failed_polls": int(failures),
                          "unanswered_s": round(float(seconds), 1),
                          "recovered": True})
        job["poll_incidents"] = incidents[-MAX_POLL_INCIDENTS:]
        _write_job(job)


# A trainer failure should be diagnosable from /api/training/jobs/{id} without
# SSHing to the node. The executor already returns a bounded stderr tail; we
# persist a further-bounded, per-line-truncated copy into the ERROR job so the
# evidence stays small and secret-safe (no unbounded log dumping).
# (Restored at the T1 closeout: the poll-resilience rewrite dropped it.)
CC_ERROR_LOG_TAIL_LINES = 40
CC_ERROR_LOG_LINE_MAX = 500



def _parse_json_bytes(data: bytes | None) -> dict[str, Any] | None:
    if not data:
        return None
    try:
        obj = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
        return None
    return obj if isinstance(obj, dict) else None


def _enrich_job_from_artifacts(job_id: str, fetched: dict[str, bytes]) -> None:
    """Parse measurement spine JSON into job record fields (not opaque hashes)."""
    with _lock:
        job = _read_job(job_id)
        if job is None:
            return
        eff = _parse_json_bytes(fetched.get("effective_config.json"))
        if eff is not None:
            job["effective_config"] = eff
        evidence = _parse_json_bytes(fetched.get("evidence.json"))
        if evidence is not None:
            job["environment"] = evidence.get("environment") or evidence
            job["evidence"] = evidence
        final_metrics = _parse_json_bytes(fetched.get("final_metrics.json"))
        holdout = _parse_json_bytes(fetched.get("holdout_metrics.json"))
        if holdout is None and isinstance(final_metrics, dict):
            holdout = final_metrics.get("holdout")
        if isinstance(holdout, dict):
            job["holdout"] = holdout
        if isinstance(final_metrics, dict):
            job["final_metrics"] = {
                k: final_metrics.get(k)
                for k in ("ok", "summary", "holdout", "checkpoints",
                          "base_model_identity", "finished_utc", "error",
                          "error_code")
                if k in final_metrics
            }
        _write_job(job)


def _best_effort_fetch_measurement(url: str, job_id: str, pid: str) -> None:
    """On trainer failure, still try to collect evidence/effective_config.

    Single-shot fetches only. Writes artifact files under the job dir but does
    NOT rewrite job.json ? an extra write races Windows waiters (torn reads).
    """
    for relpath in ("evidence.json", "effective_config.json",
                    "final_metrics.json", "holdout_metrics.json"):
        data = _fetch_artifact(url, job_id, relpath)
        if data is None:
            continue
        target = _jobs_dir(pid) / job_id / "artifacts" / relpath
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)


def _bounded_log_tail(lines: Any) -> list[str] | None:
    """Last CC_ERROR_LOG_TAIL_LINES lines, each truncated to
    CC_ERROR_LOG_LINE_MAX chars. None if there is nothing to keep."""
    if not lines or not isinstance(lines, (list, tuple)):
        return None
    tail = [str(line)[:CC_ERROR_LOG_LINE_MAX]
            for line in list(lines)[-CC_ERROR_LOG_TAIL_LINES:]]
    return tail or None


def _exit_extra(status: dict[str, Any] | None) -> dict[str, Any]:
    """exit_code plus the bounded trainer log tail (when the executor sent one)
    for an ERROR transition."""
    status = status or {}
    extra: dict[str, Any] = {"exit_code": status.get("exit_code")}
    tail = _bounded_log_tail(status.get("log_tail"))
    if tail:
        extra["log_tail"] = tail
    return extra


def _supervise_training(job_id: str) -> None:
    """The TRAINING→…→terminal tail of _run_job, shared with reattachment."""
    job = _read_job(job_id)
    spec = job["spec"]
    backend = tb.get(spec["backend"])
    url = str(tn.node_facts(str(spec["node"])).get("executor_url") or "")
    poll = max(0.01, _setting("poll_interval_s", 2.0))
    stall_after = _setting("stall_after_s", 180.0)
    deadline = time.time() + _setting("max_train_s", 24 * 3600.0)
    # ------------------------------------------------------------------
    # Poll-failure budget.
    #
    # A poll that does not complete is EVIDENCE ABSENT, not evidence of a
    # dead executor. The executor shares a host with the trainer it launched;
    # a healthy run routinely starves it (the first training step compiles
    # Triton/LLVM kernels and pegs every core for ~30 s), so a single request
    # exceeding its bounded timeout is expected and must not be terminal.
    #
    # EXECUTOR_LOST is claimed only when BOTH ceilings are exceeded: N
    # consecutive failed polls AND a grace window with no successful answer.
    # Both are bounded, so a genuinely dead executor still fails closed —
    # within ~grace seconds — and max_train_s remains the outer bound.
    # ------------------------------------------------------------------
    max_fail = max(1, int(_setting("poll_failure_max_consecutive", 6)))
    grace = max(0.0, _setting("poll_failure_grace_s", 120.0))
    gone_confirmations = max(1, int(_setting("poll_gone_confirmations", 2)))
    backoff_cap = max(poll, _setting("poll_failure_backoff_cap_s", 15.0))
    consecutive_failures = 0
    consecutive_gone = 0
    last_ok_monotonic = time.time()
    last_event_monotonic = time.time()
    exit_code: int | None = None
    exit_status: dict[str, Any] | None = None   # the EXITED poll (log tail)
    pid = job["project_id"]

    while True:
        if time.time() > deadline:
            _executor_cancel(url, job_id)
            _fail(job_id, "TRAINING_TIMEOUT", "exceeded max_train_s")
            return
        if _cancel_requested(job_id):
            job = _read_job(job_id)
            if job["state"] != CANCELING:
                _transition(job_id, CANCELING)
            _executor_cancel(url, job_id)
        job = _read_job(job_id)
        ok, status = _executor_status(url, job_id,
                                      int(job.get("executor_cursor") or 0))
        if not ok:
            kind = _poll_failure_kind(status)
            detail = _poll_detail(status)
            consecutive_failures += 1
            unanswered_s = time.time() - last_ok_monotonic
            if kind == POLL_REFUSED:
                # The executor ANSWERED and rejected the request. Retrying
                # cannot change that answer — fail closed now.
                _fail(job_id, "EXECUTOR_STATUS_REFUSED",
                      f"executor refused the status request: {detail}")
                return
            if kind == POLL_GONE:
                consecutive_gone += 1
                if consecutive_gone >= gone_confirmations:
                    _fail(job_id, "ORPHANED",
                          "the executor no longer knows this job "
                          f"(confirmed over {consecutive_gone} polls)")
                    return
            else:
                consecutive_gone = 0
                if consecutive_failures >= max_fail and unanswered_s >= grace:
                    _fail(job_id, "EXECUTOR_LOST",
                          f"executor stopped answering for {unanswered_s:.0f}s "
                          f"across {consecutive_failures} consecutive polls: "
                          f"{detail}",
                          executor_degraded=True,
                          poll_failures=consecutive_failures)
                    return
            _mark_poll_health(job_id, degraded=True,
                              failures=consecutive_failures, detail=detail)
            # Back off so a starved executor is not hammered while it recovers,
            # capped so recovery is still noticed promptly.
            time.sleep(min(backoff_cap,
                           poll * (2 ** min(consecutive_failures - 1, 5))))
            continue
        if consecutive_failures:
            # Control-plane fact, recorded on job.json — NOT in progress.jsonl,
            # which stays strictly trainer evidence.
            _record_poll_incident(job_id, consecutive_failures,
                                  time.time() - last_ok_monotonic)
        consecutive_failures = 0
        consecutive_gone = 0
        last_ok_monotonic = time.time()
        _mark_poll_health(job_id, degraded=False, failures=0, detail=None)
        new_events = 0
        for line in status.get("progress") or []:
            event = backend.parse_progress(str(line))
            if event is None:
                continue
            _append_progress(job, event)
            new_events += 1
            with _lock:
                job = _read_job(job_id)
                if event["event"] == "total_steps":
                    job["total_steps"] = event["total"]
                job["last_event"] = event
                job["events_seen"] = int(job.get("events_seen") or 0) + 1
                job["stalled"] = False
                _write_job(job)
        with _lock:
            job = _read_job(job_id)
            job["executor_cursor"] = int(status.get("cursor")
                                         or job.get("executor_cursor") or 0)
            _write_job(job)
        if new_events:
            last_event_monotonic = time.time()
        elif status.get("state") == "RUNNING" and \
                time.time() - last_event_monotonic > stall_after:
            with _lock:
                job = _read_job(job_id)
                if not job.get("stalled"):
                    job["stalled"] = True
                    _write_job(job)
        if status.get("state") == "EXITED":
            exit_code = status.get("exit_code")
            exit_status = status
            break
        time.sleep(poll)

    job = _read_job(job_id)
    if job["state"] == CANCELING or _cancel_requested(job_id):
        _transition(job_id, CANCELED, finished_at=_now(), exit_code=exit_code)
        _release(job_id)
        return
    if exit_code != 0:
        try:
            _best_effort_fetch_measurement(url, job_id, pid)
        except Exception:
            pass
        _fail(job_id, "TRAINER_EXITED",
              f"trainer exited with code {exit_code}",
              **_exit_extra({**(exit_status or {}), "exit_code": exit_code}))
        return
    _transition(job_id, EVALUATING, exit_code=0)
    artifacts = []
    fetched_by_name: dict[str, bytes] = {}
    optional_globs = {"holdout_metrics.json"}
    for relpath in backend.artifact_globs():
        # Optional measurement files: single-shot (absence is OK).
        # Required artifacts keep resilient fetch.
        if relpath in optional_globs:
            data = _fetch_artifact(url, job_id, relpath)
            if data is None:
                continue
        else:
            data = _fetch_artifact_resilient(url, job_id, relpath)
            if data is None:
                _fail(job_id, "ARTIFACT_MISSING",
                      f"expected artifact {relpath} was not produced")
                return
        target = _jobs_dir(pid) / job_id / "artifacts" / relpath
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        fetched_by_name[Path(relpath).name] = data
        artifacts.append({"path": relpath, "bytes": len(data),
                          "sha256": hashlib.sha256(data).hexdigest()})
    job = _transition(job_id, COMPLETE, finished_at=_now(), artifacts=artifacts)
    try:
        # Registry bookkeeping: a COMPLETE job's adapter gets a lineage
        # record. Registration is not adoption and not promotion ? those
        # remain explicit human acts in the registry.
        from adapters import training_registry
        if job:
            training_registry.register_from_job(pid, job)
    except Exception:
        pass  # a registry hiccup must never un-complete a finished job
    try:
        _enrich_job_from_artifacts(job_id, fetched_by_name)
    except Exception:
        pass  # measurement parse must never un-complete a finished job
    _release(job_id)


def _reset_for_tests() -> None:
    with _lock:
        _active.update({"job_id": None, "cancel": False})

