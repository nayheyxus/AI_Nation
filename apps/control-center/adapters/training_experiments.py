"""TRAINING 1F (sweeps) + 1G (teacher-generated datasets).

1F — a BOUNDED experimental layer: create 2–8 training jobs that share one
frozen dataset version and base model but vary a small set of hyperparameters
(rank, alpha, lr, epochs, seq_len, target_modules). Not an unrestricted
hyperparameter explosion — the count is capped and every axis is validated.
Each resulting job keeps its own identity so Model Lab / Training Eval can
compare the adapters.

1G — an explicit TEACHER seam: a stronger local worker may PROPOSE candidate
training examples from selected Project material. Every proposal starts
UNREVIEWED and cannot enter a dataset without the normal review/inclusion
gate. The teacher's model/runtime identity, the generation prompt+version,
and the source asset/chunk provenance are recorded. Tests use a fake teacher;
no live inference is required.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any, Callable

from adapters import projects_store as ps
from adapters import training_projects as tp

MAX_SWEEP_JOBS = 8
SWEEP_AXES = ("r", "alpha", "lr", "epochs", "seq_len", "target_modules")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# 1F — sweeps
# ---------------------------------------------------------------------------

def _sweeps_path(pid: str):
    return tp.project_dir(pid) / "sweeps.jsonl"


def list_sweeps(pid: str) -> list[dict[str, Any]]:
    path = _sweeps_path(pid)
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return out


def get_sweep(pid: str, sweep_id: str) -> dict[str, Any] | None:
    return next((s for s in list_sweeps(pid) if s.get("id") == sweep_id), None)


def plan_sweep(pid: str, *, base_spec: dict[str, Any],
               dataset_version: str, axis: str, values: list[Any],
               by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Plan a sweep varying ONE axis across a bounded set of values, all
    sharing the frozen dataset_version + base. Returns the sweep plan with
    one distinct job-spec per value (unsubmitted — the operator starts each
    through the normal job path so every validation still applies)."""
    if tp.get_project(pid) is None:
        return False, {"detail": f"unknown training project {pid}"}
    if axis not in SWEEP_AXES:
        return False, {"detail": f"axis must be one of {SWEEP_AXES}"}
    if not isinstance(values, list) or not (2 <= len(values) <= MAX_SWEEP_JOBS):
        return False, {"detail": f"a sweep needs 2–{MAX_SWEEP_JOBS} values "
                                 f"(got {len(values) if isinstance(values, list) else '?'})"}
    if len(set(map(_hashable, values))) != len(values):
        return False, {"detail": "sweep values must be distinct"}

    sweep_id = "swp_" + uuid.uuid4().hex[:8]
    variants = []
    for i, value in enumerate(values):
        spec = json.loads(json.dumps(base_spec))          # deep copy
        spec["dataset_version"] = dataset_version
        _apply_axis(spec, axis, value)
        variants.append({
            "variant_id": f"{sweep_id}_v{i:02d}",
            "axis": axis, "value": value, "spec": spec})
    record = {
        "kind": "training-sweep", "schema_version": 1,
        "id": sweep_id, "project_id": pid,
        "dataset_version": dataset_version, "axis": axis,
        "values": values, "variants": variants,
        "created_at": _now(), "by": by, "job_ids": {}}
    with open(_sweeps_path(pid), "a", encoding="utf-8") as fh:
        fh.write(json.dumps(record, ensure_ascii=False) + "\n")
    tp._audit("plan_sweep", f"{pid}/{sweep_id} axis={axis} n={len(values)}")
    return True, record


def _hashable(v: Any):
    return json.dumps(v, sort_keys=True) if isinstance(v, (list, dict)) else v


def _apply_axis(spec: dict[str, Any], axis: str, value: Any) -> None:
    if axis in ("r", "alpha", "target_modules"):
        spec.setdefault("method", {})[axis] = value
    else:
        spec.setdefault("run", {})[axis] = value


# ---------------------------------------------------------------------------
# 1G — teacher-generated candidate examples (UNREVIEWED)
# ---------------------------------------------------------------------------

def _teacher_path(pid: str):
    return tp.project_dir(pid) / "teacher-candidates.jsonl"


def list_teacher_candidates(pid: str, *,
                            status: str | None = None) -> list[dict[str, Any]]:
    path = _teacher_path(pid)
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rec = json.loads(line)
        except json.JSONDecodeError:
            continue
        if status is None or rec.get("status") == status:
            out.append(rec)
    return out


def generate_from_project(pid: str, *, project_id: str,
                          items: list[dict[str, Any]],
                          teacher: dict[str, Any],
                          generation_prompt: str,
                          generate: Callable[[dict[str, Any], str, str],
                                             list[dict[str, Any]]],
                          by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Ask a teacher worker to PROPOSE examples from named Project material.
    Every proposal is stored UNREVIEWED with full provenance. `generate(
    teacher, generation_prompt, source_text) -> [{messages|instruction/output}]`
    is injected; live it wraps a coordinator worker, in tests a fake.

    `teacher` must carry identity: {model_id, runtime_build, node, prompt_version}.
    """
    if tp.get_project(pid) is None:
        return False, {"detail": f"unknown training project {pid}"}
    if ps.get_project(project_id) is None:
        return False, {"detail": f"unknown project {project_id}"}
    if not items:
        return False, {"detail": "name exact Project assets/chunks — the "
                                 "teacher never scrapes a whole project"}
    for key in ("model_id", "runtime_build"):
        if not teacher.get(key):
            return False, {"detail": f"teacher identity requires {key}"}

    batch_id = "tch_" + uuid.uuid4().hex[:8]
    written = 0
    with open(_teacher_path(pid), "a", encoding="utf-8") as fh:
        for item in items:
            asset = ps.get_asset(project_id, str(item.get("asset_id") or ""))
            if asset is None or asset.get("removed"):
                return False, {"detail": f"asset {item.get('asset_id')} missing"}
            if not (asset.get("extraction") or {}).get("supported"):
                return False, {"detail": f"{asset['name']} is not text"}
            chunk_ids = item.get("chunk_ids")
            if chunk_ids:
                bodies = ps.chunk_bodies(project_id, asset)
                source_text = "".join(bodies.get(c, "") for c in chunk_ids)
            else:
                source_text = ps.read_asset_text(project_id, asset) or ""
            try:
                proposals = generate(teacher, generation_prompt, source_text)
            except Exception as exc:
                return False, {"detail": f"teacher generation failed: "
                                         f"{type(exc).__name__}: {exc}"}
            for ex in proposals or []:
                rec = {
                    "kind": "teacher-candidate", "schema_version": 1,
                    "id": "cand_" + uuid.uuid4().hex[:8], "batch_id": batch_id,
                    "project_id": pid, "status": "UNREVIEWED",
                    "example": ex,
                    "teacher": {"model_id": teacher.get("model_id"),
                                "runtime_build": teacher.get("runtime_build"),
                                "node": teacher.get("node"),
                                "prompt_version": teacher.get("prompt_version")},
                    "generation_prompt_sha256": _sha(generation_prompt),
                    "source": {"project_id": project_id,
                               "asset_id": asset["id"], "asset_name": asset["name"],
                               "chunk_ids": chunk_ids,
                               "source_sha256": asset["sha256"]},
                    "created_at": _now(), "by": by}
                fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
                written += 1
    tp._audit("teacher_generate", f"{pid}<-{project_id} batch={batch_id} "
                                  f"candidates={written}")
    return True, {"batch_id": batch_id, "candidates": written,
                  "status": "UNREVIEWED"}


def accept_teacher_candidate(pid: str, candidate_id: str, *,
                             example: dict[str, Any] | None = None,
                             by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Explicit review: turn ONE unreviewed candidate into a real training
    record via the normal manual-record path (optionally edited first). The
    candidate is marked ACCEPTED; nothing enters a dataset without this act."""
    cand = next((c for c in list_teacher_candidates(pid)
                 if c.get("id") == candidate_id), None)
    if cand is None:
        return False, {"detail": f"unknown candidate {candidate_id}"}
    if cand.get("status") != "UNREVIEWED":
        return False, {"detail": f"{candidate_id} is already {cand['status']}"}
    ex = example if example is not None else cand["example"]
    ok, record = tp.create_manual_record(
        pid, example=ex, author=by,
        note=f"accepted teacher candidate {candidate_id} "
             f"(teacher {cand['teacher'].get('model_id')})")
    if not ok:
        return False, record
    _mark_candidate(pid, candidate_id, "ACCEPTED", record_id=record["id"], by=by)
    return True, {"record": record, "candidate_id": candidate_id}


def reject_teacher_candidate(pid: str, candidate_id: str, *,
                             reason: str = "", by: str = "operator",
                             ) -> tuple[bool, dict[str, Any]]:
    cand = next((c for c in list_teacher_candidates(pid)
                 if c.get("id") == candidate_id), None)
    if cand is None:
        return False, {"detail": f"unknown candidate {candidate_id}"}
    _mark_candidate(pid, candidate_id, "REJECTED", reason=reason, by=by)
    return True, {"candidate_id": candidate_id, "status": "REJECTED"}


def _mark_candidate(pid: str, candidate_id: str, status: str, **extra) -> None:
    path = _teacher_path(pid)
    rows = list_teacher_candidates(pid)
    for row in rows:
        if row.get("id") == candidate_id:
            row["status"] = status
            row["review"] = {"at": _now(), **extra}
    tmp = path.with_suffix(".jsonl.tmp")
    tmp.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows)
                   + "\n", encoding="utf-8")
    tmp.replace(path)


def _sha(text: str) -> str:
    import hashlib
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
