"""TRAINING Phase 1 — projects, sources, records.

Normative design: training/ARCHITECTURE.md (§1, §2.1–§2.3, §8) and the
fixtures in training/schemas/. This module owns the durable stores; it
contains NO trainer, NO scheduler and NO inference dependency — Phase 1 is
completely independent of live hardware.

Safety properties implemented here, structurally:

- **Explicit inclusion only.** `import_source` takes an explicit file path or
  explicit inline payloads. There is no directory scan, no watcher, and no
  function that enumerates AI Nation project files.
- **Import copies bytes.** A source is a snapshot: bytes are copied under the
  source's own payload directory and SHA-256 hashed at import time. Later
  changes to the original are invisible by design.
- **Provenance on every record.** Records carry a typed `origin`; a record
  whose provenance cannot be resolved is refused at dataset build
  (training_datasets.py).
- **Review is a gate.** Records enter as EXTRACTED. Only an explicit
  include (per record, or a recorded bulk act) moves them to INCLUDED, and
  only INCLUDED records can enter a dataset.
- **Revocation removes.** Revoking a source tombstones every derived record
  and taints every dataset version built from them.

Storage (directories are the database; atomic write-then-rename):

    <root>/projects/<pid>/project.json
    <root>/projects/<pid>/sources/<sid>/source.json + payload/...
    <root>/projects/<pid>/records.jsonl              append-only versions
    <root>/projects/<pid>/records-tombstones.jsonl   append-only revocations
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from adapters import audit

ROOT_ENV = "CC_TRAINING_ROOT"

RECORD_STATUSES = ("EXTRACTED", "INCLUDED", "EXCLUDED", "REVOKED")
SOURCE_KINDS = ("text", "markdown", "jsonl_examples", "csv_pairs",
                "conversation_export")

_lock = threading.RLock()


# ---------------------------------------------------------------------------
# Paths / primitives
# ---------------------------------------------------------------------------

def root() -> Path:
    override = os.environ.get(ROOT_ENV)
    return Path(override) if override else Path("<local-path>")


def projects_dir() -> Path:
    return root() / "projects"


def project_dir(pid: str) -> Path:
    return projects_dir() / pid


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    """Atomic JSON write (same-directory replace).

    Uses a unique temp name so concurrent writers cannot collide on a fixed
    `*.json.tmp` (Windows PermissionError / WinError 5). Retries replace
    briefly for transient sharing violations. Abandoned temps are removed.
    """
    import tempfile
    import time

    path.parent.mkdir(parents=True, exist_ok=True)
    payload_text = json.dumps(payload, indent=2, ensure_ascii=False)
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{path.name}.",
        suffix=".tmp",
        dir=str(path.parent),
    )
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(payload_text)
            handle.flush()
            try:
                os.fsync(handle.fileno())
            except OSError:
                pass
        last_exc: BaseException | None = None
        for attempt in range(8):
            try:
                os.replace(tmp_path, path)
                last_exc = None
                break
            except PermissionError as exc:
                last_exc = exc
                time.sleep(0.01 * (attempt + 1))
            except OSError as exc:
                winerr = getattr(exc, "winerror", None)
                if winerr == 5 or getattr(exc, "errno", None) in (13, 11):
                    last_exc = exc
                    time.sleep(0.01 * (attempt + 1))
                    continue
                raise
        if last_exc is not None:
            raise last_exc
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def _append_jsonl(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(payload, ensure_ascii=False) + "\n")


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    out = []
    for line in lines:
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue  # a torn line must not take the store down
        if isinstance(obj, dict):
            out.append(obj)
    return out


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _audit(action: str, reason: str) -> None:
    audit.record(node="X1", subsystem="TRAINING", action=action, reason=reason)


# ---------------------------------------------------------------------------
# Projects
# ---------------------------------------------------------------------------

def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")
    return s or "project"


def create_project(name: str, *, description: str = "",
                   review_mode: str = "per_record") -> tuple[bool, dict[str, Any]]:
    if not name or not name.strip():
        return False, {"detail": "a project needs a name"}
    if review_mode not in ("per_record", "per_source"):
        return False, {"detail": f"unknown review_mode {review_mode!r}"}
    pid = "trp_" + _slug(name)
    with _lock:
        if project_dir(pid).exists():
            return False, {"detail": f"project {pid} already exists"}
        record = {
            "kind": "training-project", "schema_version": 1,
            "id": pid, "name": name.strip(),
            "created_at": _now(),
            "description": description,
            "review_mode": review_mode,
            "next_record_seq": 1,
        }
        _write_json(project_dir(pid) / "project.json", record)
    _audit("create_project", pid)
    return True, record


def get_project(pid: str) -> dict[str, Any] | None:
    path = project_dir(pid) / "project.json"
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError):
        return None
    if not isinstance(record, dict):
        return None
    return record


def list_projects() -> list[dict[str, Any]]:
    out = []
    base = projects_dir()
    if not base.exists():
        return out
    for entry in sorted(base.iterdir()):
        record = get_project(entry.name)
        if record:
            records = load_records(entry.name)
            out.append({
                "id": record["id"], "name": record.get("name"),
                "created_at": record.get("created_at"),
                "review_mode": record.get("review_mode"),
                "counts": {
                    "sources": len(list_sources(entry.name)),
                    "records": len(records),
                    "included": sum(1 for r in records.values()
                                    if r.get("status") == "INCLUDED"),
                },
            })
    return out


def _bump_record_seq(pid: str, count: int = 1) -> int:
    """Reserve `count` sequential record numbers; returns the first."""
    with _lock:
        record = get_project(pid)
        if record is None:
            raise ValueError(f"unknown project {pid}")
        first = int(record.get("next_record_seq") or 1)
        record["next_record_seq"] = first + count
        _write_json(project_dir(pid) / "project.json", record)
        return first


# ---------------------------------------------------------------------------
# Sources — explicit import, snapshot semantics
# ---------------------------------------------------------------------------

def sources_dir(pid: str) -> Path:
    return project_dir(pid) / "sources"


def get_source(pid: str, sid: str) -> dict[str, Any] | None:
    try:
        obj = json.loads((sources_dir(pid) / sid / "source.json")
                         .read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else None
    except (OSError, json.JSONDecodeError, ValueError):
        return None


def list_sources(pid: str) -> list[dict[str, Any]]:
    base = sources_dir(pid)
    if not base.exists():
        return []
    out = []
    for entry in sorted(base.iterdir()):
        src = get_source(pid, entry.name)
        if src:
            out.append(src)
    return out


def import_source(pid: str, *, source_kind: str, why_included: str,
                  origin_description: str,
                  path: str | None = None,
                  files: list[dict[str, str]] | None = None,
                  by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Import ONE source, explicitly.

    Exactly one of `path` (a single local file, copied) or `files` (inline
    [{name, text}] payloads) must be given. Directories are refused: importing
    a tree is many deliberate acts, not one.
    """
    if get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    if source_kind not in SOURCE_KINDS:
        return False, {"detail": f"unknown source_kind {source_kind!r}; "
                                 f"supported: {', '.join(SOURCE_KINDS)}"}
    if not why_included or not why_included.strip():
        return False, {"detail": "why_included is required — every source "
                                 "records the reason it was included"}
    if (path is None) == (files is None):
        return False, {"detail": "provide exactly one of path or files"}

    payloads: list[tuple[str, bytes]] = []
    if path is not None:
        source_path = Path(path)
        if source_path.is_dir():
            return False, {"detail": "directories are not importable — import "
                                     "files one deliberate act at a time"}
        try:
            payloads.append((source_path.name, source_path.read_bytes()))
        except OSError as exc:
            return False, {"detail": f"cannot read {path}: {exc}"}
    else:
        for item in files or []:
            name = str(item.get("name") or "").strip()
            if not name or "/" in name or "\\" in name or name.startswith("."):
                return False, {"detail": f"invalid payload file name {name!r}"}
            payloads.append((name, str(item.get("text") or "").encode("utf-8")))
        if not payloads:
            return False, {"detail": "files payload is empty"}

    sid = "src_" + uuid.uuid4().hex[:8]
    payload_dir = sources_dir(pid) / sid / "payload"
    payload_dir.mkdir(parents=True, exist_ok=True)
    file_rows = []
    for name, data in payloads:
        target = payload_dir / name
        temp = target.with_suffix(target.suffix + ".tmp")
        temp.write_bytes(data)
        temp.replace(target)
        file_rows.append({"path": f"payload/{name}",
                          "sha256": sha256_bytes(data), "bytes": len(data)})

    record = {
        "kind": "training-source", "schema_version": 1,
        "id": sid, "project_id": pid,
        "source_kind": source_kind,
        "origin": {"description": origin_description,
                   "imported_from": path},
        "why_included": why_included.strip(),
        "files": file_rows,
        "imported_at": _now(),
        "imported_by": by,
        "status": "IMPORTED",
        "extracted_at": None,
        "revoked": False,
    }
    _write_json(sources_dir(pid) / sid / "source.json", record)
    _audit("import_source", f"{pid}/{sid} kind={source_kind}")
    return True, record


# ---------------------------------------------------------------------------
# Records — append-only versions + tombstones
# ---------------------------------------------------------------------------

def _records_path(pid: str) -> Path:
    return project_dir(pid) / "records.jsonl"


def _tombstones_path(pid: str) -> Path:
    return project_dir(pid) / "records-tombstones.jsonl"


def load_records(pid: str) -> dict[str, dict[str, Any]]:
    """Latest version of every record, with tombstones applied (REVOKED)."""
    latest: dict[str, dict[str, Any]] = {}
    for version in _read_jsonl(_records_path(pid)):
        rid = version.get("id")
        if rid:
            latest[str(rid)] = version
    for tomb in _read_jsonl(_tombstones_path(pid)):
        rid = str(tomb.get("record_id") or "")
        if rid in latest:
            latest[rid] = {**latest[rid], "status": "REVOKED",
                           "revocation": {"at": tomb.get("at"),
                                          "reason": tomb.get("reason"),
                                          "by": tomb.get("by")}}
    return latest


def get_record(pid: str, rid: str) -> dict[str, Any] | None:
    return load_records(pid).get(rid)


def list_records(pid: str, *, source: str | None = None,
                 status: str | None = None, q: str | None = None,
                 limit: int = 100, offset: int = 0) -> dict[str, Any]:
    rows = sorted(load_records(pid).values(), key=lambda r: str(r.get("id")))
    if source:
        rows = [r for r in rows if (r.get("origin") or {}).get("source_id") == source]
    if status:
        rows = [r for r in rows if r.get("status") == status]
    if q:
        needle = q.lower()
        rows = [r for r in rows if needle in json.dumps(r.get("example") or {}).lower()]
    total = len(rows)
    return {"total": total, "records": rows[offset:offset + limit]}


def _new_record(pid: str, seq: int, origin: dict[str, Any],
                example: dict[str, Any]) -> dict[str, Any]:
    return {
        "kind": "training-record", "schema_version": 1,
        "id": f"rec_{seq:05d}", "project_id": pid,
        "origin": origin,
        "status": "EXTRACTED",
        "example": example,
        "edits": [],
        "review": None,
        "created_at": _now(),
    }


def create_manual_record(pid: str, *, example: dict[str, Any],
                         author: str = "operator",
                         note: str = "") -> tuple[bool, dict[str, Any]]:
    if get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    err = _validate_example(example)
    if err:
        return False, {"detail": err}
    seq = _bump_record_seq(pid)
    record = _new_record(pid, seq,
                         {"kind": "manual", "author": author, "note": note},
                         example)
    _append_jsonl(_records_path(pid), record)
    return True, record


def update_record(pid: str, rid: str, *, status: str | None = None,
                  example: dict[str, Any] | None = None,
                  note: str = "", by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Explicit review/edit. Appends a new version; never rewrites history."""
    with _lock:
        current = get_record(pid, rid)
        if current is None:
            return False, {"detail": f"unknown record {rid}"}
        if current.get("status") == "REVOKED":
            return False, {"detail": f"{rid} is revoked — its source was "
                                     "withdrawn; it cannot be edited or re-included"}
        updated = json.loads(json.dumps(current))  # deep copy
        changed = False
        if example is not None:
            err = _validate_example(example)
            if err:
                return False, {"detail": err}
            updated["example"] = example
            updated.setdefault("edits", []).append(
                {"at": _now(), "by": by, "note": note or "edited"})
            changed = True
        if status is not None:
            if status not in ("INCLUDED", "EXCLUDED"):
                return False, {"detail": f"status must be INCLUDED or EXCLUDED, "
                                         f"not {status!r}"}
            updated["status"] = status
            updated["review"] = {"at": _now(), "by": by, "mode": "per_record",
                                 "note": note or None}
            changed = True
        if not changed:
            return False, {"detail": "nothing to change"}
        _append_jsonl(_records_path(pid), updated)
        return True, updated


def include_all_from_source(pid: str, sid: str, *,
                            by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Bulk inclusion — one explicit, audited act; recorded on every record."""
    src = get_source(pid, sid)
    if src is None:
        return False, {"detail": f"unknown source {sid}"}
    if src.get("revoked"):
        return False, {"detail": f"{sid} is revoked"}
    with _lock:
        count = 0
        for record in load_records(pid).values():
            if (record.get("origin") or {}).get("source_id") != sid:
                continue
            if record.get("status") != "EXTRACTED":
                continue
            updated = json.loads(json.dumps(record))
            updated["status"] = "INCLUDED"
            updated["review"] = {"at": _now(), "by": by, "mode": "bulk_source",
                                 "note": f"included with all of {sid}"}
            _append_jsonl(_records_path(pid), updated)
            count += 1
    _audit("include_all_from_source", f"{pid}/{sid} included={count}")
    return True, {"included": count}


def _validate_example(example: Any) -> str | None:
    if not isinstance(example, dict):
        return "example must be an object"
    messages = example.get("messages")
    if isinstance(messages, list) and messages:
        for msg in messages:
            if (not isinstance(msg, dict) or msg.get("role") not in
                    ("system", "user", "assistant") or
                    not str(msg.get("content") or "").strip()):
                return "each message needs a role (system/user/assistant) and content"
        return None
    if str(example.get("instruction") or "").strip() and \
            str(example.get("output") or "").strip():
        return None
    return ("example needs either non-empty messages[] or "
            "instruction/output fields")


# ---------------------------------------------------------------------------
# Extraction — structured formats only; prose stays manual (Phase 1)
# ---------------------------------------------------------------------------

def extract_source(pid: str, sid: str) -> tuple[bool, dict[str, Any]]:
    src = get_source(pid, sid)
    if src is None:
        return False, {"detail": f"unknown source {sid}"}
    if src.get("revoked"):
        return False, {"detail": f"{sid} is revoked"}
    if src.get("extracted_at"):
        return False, {"detail": f"{sid} was already extracted at "
                                 f"{src['extracted_at']} — records exist; "
                                 "re-extraction would duplicate them"}
    kind = src.get("source_kind")
    payload_dir = sources_dir(pid) / sid / "payload"
    candidates: list[tuple[dict[str, Any], str]] = []  # (example, locator)
    notes: list[str] = []

    for row in src.get("files") or []:
        name = Path(str(row["path"])).name
        try:
            text = (payload_dir / name).read_text(encoding="utf-8")
        except OSError as exc:
            return False, {"detail": f"snapshot unreadable ({name}): {exc}"}
        if kind == "jsonl_examples":
            candidates += _extract_jsonl(text, name, notes)
        elif kind == "csv_pairs":
            candidates += _extract_csv(text, name, notes)
        elif kind == "conversation_export":
            candidates += _extract_conversation(text, name, notes)
        else:  # text / markdown
            notes.append(f"{name}: prose is not auto-extracted in Phase 1 — "
                         "add examples through the manual editor")

    if not candidates:
        if kind in ("jsonl_examples", "csv_pairs", "conversation_export"):
            # a structured source that yields nothing is a real problem
            return False, {"detail": "extraction produced no records",
                           "notes": notes}
        # prose is simply not auto-extracted (Phase 1) — nothing happened,
        # nothing is invented, and the source is NOT marked extracted
        return True, {"created": [], "count": 0, "notes": notes}

    with _lock:
        first = _bump_record_seq(pid, max(len(candidates), 1)) \
            if candidates else 0
        created = []
        for i, (example, locator) in enumerate(candidates):
            record = _new_record(
                pid, first + i,
                {"kind": "extracted", "source_id": sid,
                 "extractor": f"{kind}@1", "locator": locator},
                example)
            _append_jsonl(_records_path(pid), record)
            created.append(record["id"])
        src["extracted_at"] = _now()
        src["status"] = "EXTRACTED"
        _write_json(sources_dir(pid) / sid / "source.json", src)
    _audit("extract_source", f"{pid}/{sid} records={len(created)}")
    return True, {"created": created, "count": len(created), "notes": notes}


def _extract_jsonl(text: str, name: str, notes: list[str]):
    out = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            notes.append(f"{name}:{lineno}: not valid JSON — skipped")
            continue
        example = _coerce_example(obj)
        if example is None:
            notes.append(f"{name}:{lineno}: no recognizable example shape — skipped")
            continue
        out.append((example, f"{name} line {lineno}"))
    return out


def _extract_csv(text: str, name: str, notes: list[str]):
    out = []
    reader = csv.DictReader(io.StringIO(text))
    fields = [f.lower() for f in (reader.fieldnames or [])]
    if "instruction" not in fields or not ({"response", "output"} & set(fields)):
        notes.append(f"{name}: needs 'instruction' and 'response'/'output' columns")
        return out
    for rowno, row in enumerate(reader, start=2):
        low = {str(k).lower(): v for k, v in row.items() if k}
        instruction = str(low.get("instruction") or "").strip()
        output = str(low.get("response") or low.get("output") or "").strip()
        if not instruction or not output:
            notes.append(f"{name} row {rowno}: empty instruction/response — skipped")
            continue
        example = {"system": None, "instruction": instruction,
                   "input": str(low.get("input") or "").strip() or None,
                   "output": output}
        out.append((example, f"{name} row {rowno}"))
    return out


def _extract_conversation(text: str, name: str, notes: list[str]):
    """AI Nation conversation export: {'sessions': [{'turns': [{role, content}]}]}
    or a bare list of {'messages': [...]} objects. One record per
    (leading context, assistant reply) pair."""
    out = []
    try:
        obj = json.loads(text)
    except json.JSONDecodeError:
        notes.append(f"{name}: not valid JSON")
        return out
    if isinstance(obj, dict) and isinstance(obj.get("sessions"), list):
        conversations = [(f"session {i + 1}", s.get("turns") or [])
                         for i, s in enumerate(obj["sessions"])
                         if isinstance(s, dict)]
    elif isinstance(obj, list):
        conversations = [(f"conversation {i + 1}", c.get("messages") or [])
                         for i, c in enumerate(obj) if isinstance(c, dict)]
    else:
        notes.append(f"{name}: unrecognized export shape")
        return out
    for label, turns in conversations:
        clean = [t for t in turns
                 if isinstance(t, dict) and t.get("role") in ("user", "assistant")
                 and str(t.get("content") or "").strip()]
        for i, turn in enumerate(clean):
            if turn["role"] != "assistant" or i == 0:
                continue
            context = clean[:i]
            if context[-1]["role"] != "user":
                continue
            example = {"system": None,
                       "messages": [{"role": t["role"],
                                     "content": str(t["content"])}
                                    for t in context] +
                                   [{"role": "assistant",
                                     "content": str(turn["content"])}]}
            out.append((example, f"{name} {label} / turn {i + 1}"))
    return out


def _coerce_example(obj: Any) -> dict[str, Any] | None:
    if not isinstance(obj, dict):
        return None
    if isinstance(obj.get("messages"), list) and obj["messages"]:
        example = {"system": obj.get("system"), "messages": obj["messages"]}
        return example if _validate_example(example) is None else None
    if obj.get("instruction") and obj.get("output"):
        example = {"system": obj.get("system"),
                   "instruction": str(obj["instruction"]),
                   "input": obj.get("input"),
                   "output": str(obj["output"])}
        return example if _validate_example(example) is None else None
    return None


# ---------------------------------------------------------------------------
# Revocation — tombstone derived records, taint dependent datasets
# ---------------------------------------------------------------------------

def revoke_source(pid: str, sid: str, *, reason: str,
                  by: str = "operator") -> tuple[bool, dict[str, Any]]:
    src = get_source(pid, sid)
    if src is None:
        return False, {"detail": f"unknown source {sid}"}
    if src.get("revoked"):
        return False, {"detail": f"{sid} is already revoked"}
    if not reason or not reason.strip():
        return False, {"detail": "a revocation records its reason"}

    with _lock:
        affected = [rid for rid, record in load_records(pid).items()
                    if (record.get("origin") or {}).get("source_id") == sid]
        at = _now()
        for rid in affected:
            _append_jsonl(_tombstones_path(pid), {
                "record_id": rid, "at": at, "by": by,
                "reason": f"source {sid} revoked: {reason.strip()}"})
        src["revoked"] = True
        src["revoked_at"] = at
        src["revoked_by"] = by
        src["revoked_reason"] = reason.strip()
        _write_json(sources_dir(pid) / sid / "source.json", src)

    from adapters import training_datasets  # sibling; no cycle at import time
    tainted = training_datasets.propagate_taint(pid, set(affected), sid, reason)
    adapters_tainted: list[str] = []
    try:
        # forward through descendants: adapters trained on now-tainted
        # versions, and their exports, are flagged — never deleted
        from adapters import training_registry
        adapters_tainted = training_registry.propagate_taint(pid, tainted, sid)
    except Exception:
        pass  # descendant flagging must not undo the revocation itself
    _audit("revoke_source",
           f"{pid}/{sid} records={len(affected)} tainted_datasets={len(tainted)} "
           f"tainted_adapters={len(adapters_tainted)}")
    return True, {"revoked": sid, "records_tombstoned": affected,
                  "datasets_tainted": tainted,
                  "adapters_tainted": adapters_tainted}
