"""TRAINING Phase 1 — immutable dataset versions.

Normative design: training/ARCHITECTURE.md §2.4–§2.9 and §8, plus the two
accepted corrections:

- `sample()` is STRICTLY read-only. Fetching rendered samples proves a
  request happened, not that a human looked.
- The review gate is `acknowledge_inspection()` — an explicit act with
  operator attribution, stored beside the frozen manifest. Future job
  validation calls `validate_for_training()` which requires that record.

Immutability: `manifest.json`, `train.jsonl` and `val.jsonl` are written once
at build and never rewritten. Post-hoc facts live in SIBLING files —
`taint.json` (written by revocation propagation) and `inspection.json`
(written by the explicit acknowledgement) — and are merged into the served
view. Nothing ever edits a frozen file.

Deterministic split (§2.6, corrected):

    normal:              bucket = sha256(salt ":" record_id)
    group_by_source:     bucket = sha256(salt ":" group_key)
        group_key = source_id                      (extracted/generated)
        group_key = "manual:" + record_id          (manual records — each its
                                                    own group; documented
                                                    deterministic fallback)
    side = val  iff  int(bucket[:8], 16) % 10000 < val_fraction * 10000
"""

from __future__ import annotations

import hashlib
import json
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from adapters import training_projects as tp

DEFAULT_FORMAT_PROFILE = {
    "template": "chatml",
    "system_policy": "omit",          # omit | keep
    "max_len_tokens": 2048,
    "truncation": "drop",             # drop | truncate
}
DEFAULT_SPLIT = {"val_fraction": 0.10, "group_by_source": True}

# Honest length accounting: Phase 1 ships no tokenizer, so lengths are an
# estimate and are LABELLED as one in the manifest.
LENGTH_ESTIMATE = "chars/4"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def datasets_dir(pid: str) -> Path:
    return tp.project_dir(pid) / "datasets"


def _dataset_dir(pid: str, version: str) -> Path:
    return datasets_dir(pid) / version


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------

def render_example(example: dict[str, Any], profile: dict[str, Any]) -> str:
    """Record -> trainer text. Structured fields stay in the record; the
    template is a build-time choice (§2.4)."""
    messages: list[tuple[str, str]] = []
    system = example.get("system")
    if system and profile.get("system_policy") == "keep":
        messages.append(("system", str(system)))
    if isinstance(example.get("messages"), list) and example["messages"]:
        for msg in example["messages"]:
            messages.append((str(msg.get("role")), str(msg.get("content"))))
    else:
        user = str(example.get("instruction") or "")
        extra = example.get("input")
        if extra:
            user += "\n\n" + str(extra)
        messages.append(("user", user))
        messages.append(("assistant", str(example.get("output") or "")))

    template = profile.get("template") or "chatml"
    if template == "chatml":
        return "".join(f"<|im_start|>{role}\n{content}<|im_end|>\n"
                       for role, content in messages)
    if template == "plain":
        return "\n\n".join(f"{role.upper()}: {content}"
                           for role, content in messages)
    raise ValueError(f"unknown template {template!r}")


def _normalized(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip().lower()


def _estimated_tokens(text: str) -> int:
    return (len(text) + 3) // 4


# ---------------------------------------------------------------------------
# Split
# ---------------------------------------------------------------------------

def split_side(record: dict[str, Any], *, salt: str, val_fraction: float,
               group_by_source: bool) -> str:
    origin = record.get("origin") or {}
    if group_by_source:
        if origin.get("kind") in ("extracted", "generated") and origin.get("source_id"):
            group_key = str(origin["source_id"])
        else:
            group_key = "manual:" + str(record.get("id"))
    else:
        group_key = str(record.get("id"))
    digest = hashlib.sha256(f"{salt}:{group_key}".encode("utf-8")).hexdigest()
    bucket = int(digest[:8], 16) % 10000
    return "val" if bucket < int(round(val_fraction * 10000)) else "train"


# ---------------------------------------------------------------------------
# Provenance enforcement (§8.2)
# ---------------------------------------------------------------------------

def provenance_issue(record: dict[str, Any],
                     sources: dict[str, dict[str, Any]]) -> str | None:
    origin = record.get("origin") or {}
    kind = origin.get("kind")
    if kind == "manual":
        if not str(origin.get("author") or "").strip():
            return "manual record without an author"
        return None
    if kind in ("extracted", "generated"):
        sid = origin.get("source_id")
        if not sid:
            return f"{kind} record without a source_id"
        src = sources.get(str(sid))
        if src is None:
            return f"references unknown source {sid}"
        if src.get("revoked"):
            return f"source {sid} is revoked"
        if not (src.get("files") or [{}])[0].get("sha256"):
            return f"source {sid} has no content hash"
        return None
    return f"unknown origin kind {kind!r}"


# ---------------------------------------------------------------------------
# Build — a frozen, immutable dataset version
# ---------------------------------------------------------------------------

def build_dataset(pid: str, *, format_profile: dict[str, Any] | None = None,
                  split: dict[str, Any] | None = None,
                  by: str = "operator") -> tuple[bool, dict[str, Any]]:
    if tp.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    profile = {**DEFAULT_FORMAT_PROFILE, **(format_profile or {})}
    split_cfg = {**DEFAULT_SPLIT, **(split or {})}
    split_cfg.setdefault("salt", pid)
    try:
        val_fraction = float(split_cfg["val_fraction"])
    except (TypeError, ValueError):
        return False, {"detail": "val_fraction must be a number"}
    if not (0.0 < val_fraction < 1.0):
        return False, {"detail": "val_fraction must be between 0 and 1"}

    records = tp.load_records(pid)
    sources = {s["id"]: s for s in tp.list_sources(pid)}

    # 1 — only INCLUDED records. EXTRACTED is not reviewed; EXCLUDED and
    # REVOKED are out by definition. The gate is structural, not advisory.
    included = sorted((r for r in records.values()
                       if r.get("status") == "INCLUDED"),
                      key=lambda r: str(r.get("id")))
    if not included:
        return False, {"detail": "no INCLUDED records — review is a gate, "
                                 "and nothing has passed it"}

    # 2 — every record must carry resolvable provenance, or the build refuses.
    offenders = []
    for record in included:
        issue = provenance_issue(record, sources)
        if issue:
            offenders.append({"record_id": record.get("id"), "issue": issue})
    if offenders:
        return False, {"detail": "provenance check failed — nothing was built",
                       "code": "PROVENANCE", "offenders": offenders}

    # 3 — render, length-police, exact-dedupe (normalized text, first kept).
    rendered: list[tuple[dict[str, Any], str]] = []
    too_long: list[dict[str, Any]] = []
    max_tokens = int(profile.get("max_len_tokens") or 0)
    for record in included:
        text = render_example(record.get("example") or {}, profile)
        if max_tokens and _estimated_tokens(text) > max_tokens:
            if profile.get("truncation") == "truncate":
                text = text[: max_tokens * 4]
            else:
                too_long.append({"record_id": record["id"],
                                 "estimated_tokens": _estimated_tokens(text)})
                continue
        rendered.append((record, text))

    seen: dict[str, str] = {}
    kept: list[tuple[dict[str, Any], str]] = []
    exact_dropped: list[dict[str, Any]] = []
    for record, text in rendered:
        key = hashlib.sha256(_normalized(text).encode("utf-8")).hexdigest()
        if key in seen:
            exact_dropped.append({"id": record["id"], "duplicate_of": seen[key]})
            continue
        seen[key] = record["id"]
        kept.append((record, text))
    if not kept:
        return False, {"detail": "every record was dropped by length/dedupe — "
                                 "nothing left to build"}

    # 4 — deterministic split.
    sides: dict[str, list[tuple[dict[str, Any], str]]] = {"train": [], "val": []}
    for record, text in kept:
        side = split_side(record, salt=str(split_cfg["salt"]),
                          val_fraction=val_fraction,
                          group_by_source=bool(split_cfg["group_by_source"]))
        sides[side].append((record, text))

    # 5 — freeze. The directory must not exist; nothing here is ever rewritten.
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    for _attempt in range(20):
        version = f"ds_{stamp}_{uuid.uuid4().hex[:4]}"
        target = _dataset_dir(pid, version)
        if not target.exists():
            break
    else:
        return False, {"detail": "could not allocate a fresh dataset version"}
    target.mkdir(parents=True)

    for side in ("train", "val"):
        with open(target / f"{side}.jsonl", "w", encoding="utf-8") as handle:
            for _record, text in sides[side]:
                handle.write(json.dumps({"text": text}, ensure_ascii=False) + "\n")

    # Content hashes of the frozen files, computed once over the exact BYTES on
    # disk. These become part of the immutable manifest and are the identity a
    # remote node stages against (byte-exact, newline-exact).
    file_hashes: dict[str, dict[str, Any]] = {}
    for name in ("train.jsonl", "val.jsonl"):
        raw = (target / name).read_bytes()
        file_hashes[name] = {"sha256": hashlib.sha256(raw).hexdigest(),
                             "bytes": len(raw)}
    content_sha256 = hashlib.sha256(
        json.dumps({n: file_hashes[n]["sha256"] for n in sorted(file_hashes)},
                   sort_keys=True).encode("utf-8")).hexdigest()

    manifest = {
        "kind": "training-dataset", "schema_version": 1,
        "id": version, "project_id": pid,
        "built_at": _now(), "built_by": by,
        "format_profile": profile,
        "split": {"val_fraction": val_fraction,
                  "salt": str(split_cfg["salt"]),
                  "group_by_source": bool(split_cfg["group_by_source"])},
        "records": {"train": [r["id"] for r, _t in sides["train"]],
                    "val": [r["id"] for r, _t in sides["val"]]},
        "dedupe": {"exact_dropped": exact_dropped, "near_flagged": []},
        "dropped_too_long": too_long,
        "length_estimate": LENGTH_ESTIMATE,
        "source_hashes": {sid: (src.get("files") or [{}])[0].get("sha256")
                          for sid, src in sources.items()
                          if any((r.get("origin") or {}).get("source_id") == sid
                                 for r, _t in kept)},
        "counts": {"train": len(sides["train"]), "val": len(sides["val"])},
        "file_hashes": file_hashes,
        "content_sha256": content_sha256,
        "tainted": False,
    }
    tp._write_json(target / "manifest.json", manifest)
    tp._audit("build_dataset",
              f"{pid}/{version} train={manifest['counts']['train']} "
              f"val={manifest['counts']['val']}")
    return True, dataset_view(pid, version) or manifest


# ---------------------------------------------------------------------------
# Served views — frozen manifest merged with sibling post-hoc facts
# ---------------------------------------------------------------------------

def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else None
    except (OSError, json.JSONDecodeError, ValueError):
        return None


def manifest(pid: str, version: str) -> dict[str, Any] | None:
    return _read_json(_dataset_dir(pid, version) / "manifest.json")


# ---------------------------------------------------------------------------
# Job-input staging — the exact immutable files a remote node needs, gathered
# byte-exact from the frozen export. This is INPUT staging for one job, not a
# general file transfer: only train.jsonl / val.jsonl, only from this dataset.
# ---------------------------------------------------------------------------

STAGED_FILES = ("train.jsonl", "val.jsonl")


def staging_preflight(pid: str, version: str) -> list[dict[str, str]]:
    """Cheap pre-submit gate: the frozen dataset exists and its files are
    present + readable. Returns validation issues (empty == ok)."""
    issues: list[dict[str, str]] = []
    frozen = manifest(pid, version)
    if frozen is None:
        return [{"code": "DATASET_UNKNOWN",
                 "detail": f"dataset {version} does not exist for project {pid}"}]
    ddir = _dataset_dir(pid, version)
    for name in STAGED_FILES:
        if not (ddir / name).is_file():
            issues.append({"code": "DATASET_SOURCE_MISSING",
                           "detail": f"frozen dataset file {name} is missing "
                                     f"for {version} — cannot stage to the node"})
    return issues


def staging_files(pid: str, version: str) -> tuple[bool, dict[str, Any]]:
    """Gather the frozen train/val files as byte-exact staging entries for the
    executor payload.files mechanism. Reads only; never regenerates or mutates
    the dataset. Verifies each file's bytes against the immutable manifest
    hash (tamper guard) when the manifest records one.

    Returns (True, {dataset_id, content_sha256, source_hashes, files:[
        {name, dest, bytes, sha256, b64}]}). dest is always
    'dataset/<name>' — a fixed relative node-job path, never operator input.
    """
    import base64  # local: staging is the only place bytes are encoded

    frozen = manifest(pid, version)
    if frozen is None:
        return False, {"code": "DATASET_UNKNOWN",
                       "detail": f"dataset {version} does not exist"}
    ddir = _dataset_dir(pid, version)
    recorded = frozen.get("file_hashes") or {}
    files: list[dict[str, Any]] = []
    for name in STAGED_FILES:
        path = ddir / name
        if not path.is_file():
            return False, {"code": "DATASET_SOURCE_MISSING",
                           "detail": f"frozen dataset file {name} is missing"}
        raw = path.read_bytes()
        sha = hashlib.sha256(raw).hexdigest()
        want = (recorded.get(name) or {}).get("sha256")
        if want and want != sha:
            return False, {"code": "DATASET_SOURCE_HASH_MISMATCH",
                           "detail": f"{name} on disk ({sha[:12]}...) does not "
                                     f"match the frozen manifest hash "
                                     f"({str(want)[:12]}...) — refusing to stage "
                                     "a tampered dataset"}
        files.append({"name": name, "dest": f"dataset/{name}",
                      "bytes": len(raw), "sha256": sha,
                      "b64": base64.b64encode(raw).decode("ascii")})
    return True, {
        "dataset_id": frozen.get("id") or version,
        "content_sha256": frozen.get("content_sha256"),
        "source_hashes": frozen.get("source_hashes") or {},
        "files": files,
    }


def dataset_view(pid: str, version: str) -> dict[str, Any] | None:
    frozen = manifest(pid, version)
    if frozen is None:
        return None
    taint = _read_json(_dataset_dir(pid, version) / "taint.json")
    inspection = _read_json(_dataset_dir(pid, version) / "inspection.json")
    view = dict(frozen)
    view["tainted"] = bool(frozen.get("tainted")) or bool(taint and taint.get("tainted"))
    view["taint"] = taint
    view["inspection"] = inspection
    return view


def list_datasets(pid: str) -> list[dict[str, Any]]:
    base = datasets_dir(pid)
    if not base.exists():
        return []
    out = []
    for entry in sorted(base.iterdir()):
        view = dataset_view(pid, entry.name)
        if view:
            out.append({"id": view["id"], "built_at": view.get("built_at"),
                        "counts": view.get("counts"),
                        "tainted": view.get("tainted"),
                        "inspection": view.get("inspection")})
    return out


# ---------------------------------------------------------------------------
# Sample — STRICTLY read-only (accepted Correction 1)
# ---------------------------------------------------------------------------

def sample(pid: str, version: str, *, n: int = 20,
           split: str = "train") -> tuple[bool, dict[str, Any]]:
    """Rendered samples with provenance. This function performs NO writes:
    it does not stamp, count, or acknowledge anything."""
    if split not in ("train", "val"):
        return False, {"detail": "split must be train or val"}
    frozen = manifest(pid, version)
    if frozen is None:
        return False, {"detail": f"unknown dataset {version}"}
    ids = (frozen.get("records") or {}).get(split) or []
    try:
        lines = (_dataset_dir(pid, version) / f"{split}.jsonl") \
            .read_text(encoding="utf-8").splitlines()
    except OSError as exc:
        return False, {"detail": f"frozen export unreadable: {exc}"}
    records = tp.load_records(pid)
    rows = []
    for rid, line in list(zip(ids, lines))[: max(1, min(int(n), 100))]:
        record = records.get(rid) or {}
        origin = record.get("origin") or {}
        try:
            text = json.loads(line).get("text")
        except json.JSONDecodeError:
            text = None
        rows.append({"record_id": rid, "text": text,
                     "origin": {"kind": origin.get("kind"),
                                "source_id": origin.get("source_id"),
                                "author": origin.get("author"),
                                "locator": origin.get("locator")},
                     "status_now": record.get("status")})
    return True, {"dataset": version, "split": split,
                  "of": len(ids), "samples": rows}


# ---------------------------------------------------------------------------
# Inspection acknowledgement — the explicit human gate (Correction 1)
# ---------------------------------------------------------------------------

def acknowledge_inspection(pid: str, version: str, *,
                           by: str = "operator") -> tuple[bool, dict[str, Any]]:
    if manifest(pid, version) is None:
        return False, {"detail": f"unknown dataset {version}"}
    if not by or not str(by).strip():
        return False, {"detail": "acknowledgement requires attribution"}
    record = {"acknowledged_at": _now(), "by": str(by).strip()}
    tp._write_json(_dataset_dir(pid, version) / "inspection.json", record)
    tp._audit("ack_inspection", f"{pid}/{version} by={record['by']}")
    return True, {"dataset": version, "inspection": record}


# ---------------------------------------------------------------------------
# Taint propagation (called by training_projects.revoke_source)
# ---------------------------------------------------------------------------

def propagate_taint(pid: str, record_ids: set[str], source_id: str,
                    reason: str) -> list[str]:
    tainted = []
    base = datasets_dir(pid)
    if not base.exists():
        return tainted
    for entry in sorted(base.iterdir()):
        frozen = manifest(pid, entry.name)
        if frozen is None:
            continue
        listed = set((frozen.get("records") or {}).get("train") or []) | \
                 set((frozen.get("records") or {}).get("val") or [])
        touches = bool(listed & record_ids) or \
            source_id in (frozen.get("source_hashes") or {})
        if touches:
            tp._write_json(entry / "taint.json", {
                "tainted": True, "at": _now(),
                "source_id": source_id, "reason": reason,
                "records_affected": sorted(listed & record_ids)})
            tainted.append(entry.name)
    return tainted


# ---------------------------------------------------------------------------
# The gate future job validation calls (Phase 2 consumes this)
# ---------------------------------------------------------------------------

def _group_key(record: dict[str, Any]) -> str:
    """The same group-key rule split_side uses, exposed for readiness checks."""
    origin = record.get("origin") or {}
    if origin.get("kind") in ("extracted", "generated") and origin.get("source_id"):
        return str(origin["source_id"])
    return "manual:" + str(record.get("id"))


SPLIT_REMEDY = ("add another independent source, choose a different split "
                "policy explicitly, or rebuild a new dataset version — "
                "records are never silently moved between splits")


def validate_for_training(pid: str, version: str) -> list[dict[str, str]]:
    """Issues that make a dataset unusable for a training job. Empty list ==
    usable. Job validation (Phase 2) MUST call this; the acknowledgement
    requirement lives here so it cannot be forgotten there.

    A deterministic grouped split can LEGITIMATELY produce an empty side when
    too few independent groups exist — the hashing is correct, the dataset is
    simply not training-ready. That is surfaced here with the actual reason
    and remedy; it is never repaired by quietly moving records."""
    view = dataset_view(pid, version)
    if view is None:
        return [{"code": "DATASET_NOT_FOUND",
                 "detail": f"no dataset {version} in {pid}"}]
    issues = []
    if view.get("tainted"):
        taint = view.get("taint") or {}
        issues.append({"code": "TAINTED",
                       "detail": f"dataset references revoked source "
                                 f"{taint.get('source_id')} — rebuild first"})
    inspection = view.get("inspection")
    if not (inspection and inspection.get("acknowledged_at")):
        issues.append({"code": "NOT_ACKNOWLEDGED",
                       "detail": "no explicit inspection acknowledgement — "
                                 "fetching samples is not the gate; "
                                 "POST .../inspection/ack is"})

    grouped = bool((view.get("split") or {}).get("group_by_source"))
    listed = (view.get("records") or {})
    train_ids = listed.get("train") or []
    val_ids = listed.get("val") or []
    cause = (" (group_by_source is on, so every record from one source lands "
             "on the same side)" if grouped else "")
    if not train_ids:
        issues.append({"code": "EMPTY_TRAIN_SPLIT",
                       "detail": f"the deterministic split left the training "
                                 f"side empty{cause}",
                       "remedy": SPLIT_REMEDY})
    if not val_ids:
        issues.append({"code": "EMPTY_VAL_SPLIT",
                       "detail": f"the deterministic split left the "
                                 f"validation side empty{cause} — without a "
                                 "holdout, evaluation cannot be honest",
                       "remedy": SPLIT_REMEDY})

    if grouped:
        records = tp.load_records(pid)
        groups = {_group_key(records[rid]) for rid in
                  list(train_ids) + list(val_ids) if rid in records}
        if len(groups) < 2:
            issues.append({
                "code": "INSUFFICIENT_GROUPS",
                "detail": f"only {len(groups)} independent group(s) — a "
                          "leakage-safe grouped split needs at least two, or "
                          "one side is guaranteed empty",
                "remedy": SPLIT_REMEDY})
    return issues
