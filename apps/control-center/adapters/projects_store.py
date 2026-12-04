"""AI NATION PROJECTS — projects, assets, images, chunks.

Normative design: projects/ARCHITECTURE.md. This subsystem is for
inference/research/coding workspaces and is fully separate from Training:
different root, different records, and NO import in either direction
(grep-enforced by tests). Membership in a project never implies training
inclusion, and never implies active context (that is projects_context.py).

Invariants owned here:
- imports/uploads are EXPLICIT; there is no watcher, crawler, or bulk-adopt
- snapshot bytes are copied and SHA-256 hashed at import; snapshots are
  immutable evidence — corrections are a new asset, removal is soft
- extraction support is honest: txt/md/json/jsonl/csv are supported today,
  everything else says UNSUPPORTED with a reason (never silently parsed)
- images are detected by magic bytes, dimensions parsed from real headers
  (null with a note when unparseable — never guessed)
- chunks are deterministic, stable and hashed: project → asset → chunk
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import struct
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT_ENV = "CC_PROJECTS_ROOT"

MAX_SNAPSHOT_MB = 64
CHUNK_TARGET_CHARS = 4000

# extraction support — exact and honest
TEXT_FORMATS = {
    ".txt": "text", ".md": "markdown", ".json": "json",
    ".jsonl": "jsonl", ".csv": "csv",
    # Phase 2 — logs are text with line provenance
    ".log": "log",
}
# Phase 2 — source code is deterministic text too; the map doubles as the
# language metadata for source-tree inventories
SOURCE_FORMATS = {
    ".py": "python", ".js": "javascript", ".mjs": "javascript",
    ".ts": "typescript", ".tsx": "typescript", ".jsx": "javascript",
    ".c": "c", ".h": "c-header", ".cpp": "cpp", ".hpp": "cpp-header",
    ".cc": "cpp", ".rs": "rust", ".go": "go", ".java": "java",
    ".cs": "csharp", ".rb": "ruby", ".php": "php", ".swift": "swift",
    ".kt": "kotlin", ".sh": "shell", ".ps1": "powershell", ".bat": "batch",
    ".cmd": "batch", ".sql": "sql", ".toml": "toml", ".yaml": "yaml",
    ".yml": "yaml", ".ini": "ini", ".cfg": "config", ".xml": "xml",
    ".css": "css", ".cmake": "cmake", ".mk": "make", ".gradle": "gradle",
}


def text_format_for_suffix(suffix: str) -> str | None:
    """Extraction format for a text-eligible suffix, or None."""
    suffix = suffix.lower()
    if suffix in TEXT_FORMATS:
        return TEXT_FORMATS[suffix]
    if suffix in SOURCE_FORMATS:
        return "source"
    return None


def language_for_suffix(suffix: str) -> str | None:
    """Language/type metadata for source-tree inventories."""
    suffix = suffix.lower()
    if suffix in SOURCE_FORMATS:
        return SOURCE_FORMATS[suffix]
    if suffix in TEXT_FORMATS:
        return TEXT_FORMATS[suffix]
    return None
IMAGE_MAGICS = (
    (b"\x89PNG\r\n\x1a\n", "png", "image/png"),
    (b"\xff\xd8\xff", "jpeg", "image/jpeg"),
    (b"GIF87a", "gif", "image/gif"),
    (b"GIF89a", "gif", "image/gif"),
    (b"RIFF", "webp", "image/webp"),  # + 'WEBP' at offset 8, checked below
)

_lock = threading.RLock()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def root() -> Path:
    override = os.environ.get(ROOT_ENV)
    return Path(override) if override else Path("<local-path>\\AI-Projects")


def projects_dir() -> Path:
    return root() / "projects"


def project_dir(pid: str) -> Path:
    return projects_dir() / pid


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(payload, indent=2, ensure_ascii=False),
                    encoding="utf-8")
    temp.replace(path)


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else None
    except (OSError, json.JSONDecodeError, ValueError):
        return None


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _audit(action: str, reason: str) -> None:
    try:
        from adapters import audit
        audit.record(node="X1", subsystem="PROJECTS", action=action,
                     reason=reason)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Projects
# ---------------------------------------------------------------------------

def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")
    return s or "project"


def create_project(name: str, *, description: str = "",
                   by: str = "operator") -> tuple[bool, dict[str, Any]]:
    if not name or not name.strip():
        return False, {"detail": "a project needs a name"}
    pid = "prj_" + _slug(name)
    with _lock:
        if project_dir(pid).exists():
            return False, {"detail": f"project {pid} already exists"}
        record = {"kind": "project", "schema_version": 1,
                  "id": pid, "name": name.strip(),
                  "description": description,
                  "created_at": _now(), "by": by}
        _write_json(project_dir(pid) / "project.json", record)
    _audit("create_project", pid)
    return True, record


def get_project(pid: str) -> dict[str, Any] | None:
    return _read_json(project_dir(pid) / "project.json")


def list_projects() -> list[dict[str, Any]]:
    base = projects_dir()
    if not base.exists():
        return []
    out = []
    for entry in sorted(base.iterdir()):
        record = get_project(entry.name)
        if record:
            assets = list_assets(entry.name)
            out.append({
                "id": record["id"], "name": record.get("name"),
                "created_at": record.get("created_at"),
                "counts": {
                    "assets": len(assets),
                    "images": sum(1 for a in assets
                                  if a.get("asset_kind") == "image"),
                    "folders": len(_folder_ids(entry.name)),
                },
            })
    return out


def _folder_ids(pid: str) -> list[str]:
    base = project_dir(pid) / "folders"
    return sorted(p.name for p in base.iterdir()) if base.exists() else []


# ---------------------------------------------------------------------------
# Detection — magic bytes first, extension second, honesty always
# ---------------------------------------------------------------------------

def detect_kind(name: str, data: bytes) -> dict[str, Any]:
    """-> {asset_kind, media_type, extraction:{supported, format, reason},
          image_format?}"""
    for magic, fmt, media in IMAGE_MAGICS:
        if data.startswith(magic):
            if fmt == "webp" and data[8:12] != b"WEBP":
                continue
            return {"asset_kind": "image", "media_type": media,
                    "image_format": fmt,
                    "extraction": {"supported": False, "format": None,
                                   "reason": "images are consumed by a "
                                             "vision route, not extracted "
                                             "as text"}}
    suffix = Path(name).suffix.lower()

    # Phase 2 — documents needing a real extractor (resolved in _store_asset)
    from adapters import projects_extract
    if data.startswith(projects_extract.PDF_MAGIC):
        return {"asset_kind": "document", "media_type": "application/pdf",
                "document_format": "pdf",
                "extraction": {"supported": False, "format": "pdf",
                               "reason": "pending extraction"}}
    if projects_extract.looks_like_html(name, data):
        return {"asset_kind": "document", "media_type": "text/html",
                "document_format": "html",
                "extraction": {"supported": False, "format": "html",
                               "reason": "pending extraction"}}

    text_format = text_format_for_suffix(suffix)
    if text_format:
        try:
            data.decode("utf-8")
        except UnicodeDecodeError:
            return {"asset_kind": "binary",
                    "media_type": "application/octet-stream",
                    "extraction": {"supported": False, "format": None,
                                   "reason": f"named {suffix} but the bytes "
                                             "are not valid UTF-8 text"}}
        return {"asset_kind": "text",
                "media_type": ("text/markdown" if suffix == ".md" else
                               "application/json" if suffix == ".json" else
                               "text/csv" if suffix == ".csv" else
                               "application/jsonl" if suffix == ".jsonl" else
                               "text/plain"),
                "extraction": {"supported": True,
                               "format": text_format,
                               "reason": None}}
    return {"asset_kind": "binary", "media_type": "application/octet-stream",
            "extraction": {"supported": False, "format": None,
                           "reason": f"no extractor for {suffix or 'this'} "
                                     "files yet — support is added "
                                     "explicitly, never faked"}}


def image_dimensions(data: bytes, fmt: str) -> dict[str, Any]:
    """Width/height from real headers. Unparseable -> nulls with a note."""
    try:
        if fmt == "png" and len(data) >= 24:
            width, height = struct.unpack(">II", data[16:24])
            return {"width": width, "height": height, "format": fmt}
        if fmt == "gif" and len(data) >= 10:
            width, height = struct.unpack("<HH", data[6:10])
            return {"width": width, "height": height, "format": fmt}
        if fmt == "jpeg":
            i = 2
            while i + 9 < len(data):
                if data[i] != 0xFF:
                    break
                marker = data[i + 1]
                if marker in (0xC0, 0xC1, 0xC2, 0xC3):
                    height, width = struct.unpack(">HH", data[i + 5:i + 9])
                    return {"width": width, "height": height, "format": fmt}
                i += 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
        if fmt == "webp" and len(data) >= 30 and data[12:16] == b"VP8 ":
            width, height = struct.unpack("<HH", data[26:30])
            return {"width": width & 0x3FFF, "height": height & 0x3FFF,
                    "format": fmt}
    except (struct.error, IndexError):
        pass
    return {"width": None, "height": None, "format": fmt,
            "note": "dimensions not parseable from the header — recorded as "
                    "unknown, not guessed"}


# ---------------------------------------------------------------------------
# Chunking — deterministic, stable, hashed
# ---------------------------------------------------------------------------

def chunk_text(asset_id: str, text: str) -> dict[str, Any]:
    lines = text.splitlines(keepends=True)
    chunks = []
    buffer: list[str] = []
    chars = 0
    start_line = 1
    line_no = 0
    for line in lines:
        line_no += 1
        buffer.append(line)
        chars += len(line)
        if chars >= CHUNK_TARGET_CHARS:
            body = "".join(buffer)
            chunks.append({"id": f"chk_{asset_id}_{len(chunks):04d}",
                           "index": len(chunks),
                           "start_line": start_line, "end_line": line_no,
                           "chars": len(body), "sha256": sha256_bytes(
                               body.encode("utf-8")),
                           "preview": _preview(body)})
            buffer, chars, start_line = [], 0, line_no + 1
    if buffer:
        body = "".join(buffer)
        chunks.append({"id": f"chk_{asset_id}_{len(chunks):04d}",
                       "index": len(chunks),
                       "start_line": start_line, "end_line": line_no,
                       "chars": len(body), "sha256": sha256_bytes(
                           body.encode("utf-8")),
                       "preview": _preview(body)})
    return {"asset_id": asset_id, "chunking": f"lines@{CHUNK_TARGET_CHARS}",
            "chunks": chunks}


def _preview(body: str, limit: int = 90) -> str:
    flat = " ".join(body.split())
    return flat[:limit] + ("…" if len(flat) > limit else "")


def annotate_chunk_pages(table: dict[str, Any],
                         pages: list[dict[str, Any]] | None) -> dict[str, Any]:
    """Attach page provenance to chunks of an extracted document: a chunk's
    pages are every extracted page whose line range overlaps the chunk's."""
    if not pages:
        return table
    for chunk in table.get("chunks") or []:
        covered = [p["page"] for p in pages
                   if p.get("start_line") is not None
                   and p["start_line"] <= chunk["end_line"]
                   and p["end_line"] >= chunk["start_line"]]
        if covered:
            chunk["pages"] = [covered[0], covered[-1]]
    return table


def chunk_bodies(pid: str, asset: dict[str, Any]) -> dict[str, str]:
    """chunk_id -> text, recomputed from the immutable snapshot (chunks are
    line ranges, so this is deterministic)."""
    text = read_asset_text(pid, asset)
    if text is None:
        return {}
    table = get_chunks(pid, asset["id"]) or {}
    lines = text.splitlines(keepends=True)
    out = {}
    for chunk in table.get("chunks") or []:
        body = "".join(lines[chunk["start_line"] - 1: chunk["end_line"]])
        out[chunk["id"]] = body
    return out


# ---------------------------------------------------------------------------
# Assets
# ---------------------------------------------------------------------------

def assets_dir(pid: str) -> Path:
    return project_dir(pid) / "assets"


def get_asset(pid: str, asset_id: str) -> dict[str, Any] | None:
    return _read_json(assets_dir(pid) / asset_id / "asset.json")


def get_chunks(pid: str, asset_id: str) -> dict[str, Any] | None:
    return _read_json(assets_dir(pid) / asset_id / "chunks.json")


def list_assets(pid: str) -> list[dict[str, Any]]:
    base = assets_dir(pid)
    if not base.exists():
        return []
    out = []
    for entry in sorted(base.iterdir()):
        record = get_asset(pid, entry.name)
        if record:
            out.append(record)
    return out


def _store_asset(pid: str, *, name: str, data: bytes,
                 provenance: dict[str, Any],
                 description: str | None = None) -> tuple[bool, dict[str, Any]]:
    if get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    clean = Path(str(name)).name
    if not clean or clean.startswith("."):
        return False, {"detail": f"invalid asset name {name!r}"}
    if len(data) > MAX_SNAPSHOT_MB * 1024 * 1024:
        return False, {"detail": f"{clean} is {len(data)} bytes — snapshots "
                                 f"cap at {MAX_SNAPSHOT_MB} MB; reference "
                                 "large files through a folder workspace "
                                 "instead"}
    if not data:
        return False, {"detail": f"{clean} is empty"}

    detected = detect_kind(clean, data)
    asset_id = "ast_" + uuid.uuid4().hex[:8]
    payload_dir = assets_dir(pid) / asset_id / "payload"
    payload_dir.mkdir(parents=True, exist_ok=True)
    target = payload_dir / clean
    temp = target.with_suffix(target.suffix + ".tmp")
    temp.write_bytes(data)
    temp.replace(target)

    extraction = dict(detected["extraction"])
    document = None
    if detected["asset_kind"] == "document":
        # Phase 2 — run the real extractor NOW; the result (or the honest
        # refusal) is recorded on the asset. Original bytes stay untouched.
        from adapters import projects_extract
        if detected["document_format"] == "pdf":
            result = projects_extract.extract_pdf(data)
        else:
            result = projects_extract.extract_html(data)
        if result.get("ok"):
            extraction = {"supported": True,
                          "format": detected["document_format"],
                          "reason": None,
                          "extractor": result["extractor"],
                          "pages": (len(result["pages"])
                                    if result.get("pages") else None),
                          "title": result.get("title")}
            document = result
        else:
            extraction = {"supported": False,
                          "format": detected["document_format"],
                          "code": result.get("code"),
                          "reason": result.get("reason")}

    record = {
        "kind": "project-asset", "schema_version": 1,
        "id": asset_id, "project_id": pid,
        "name": clean,
        "asset_kind": detected["asset_kind"],
        "media_type": detected["media_type"],
        "bytes": len(data), "sha256": sha256_bytes(data),
        "provenance": {**provenance, "imported_at": _now()},
        "storage": "snapshot",
        "extraction": extraction,
        "image": (image_dimensions(data, detected["image_format"])
                  if detected["asset_kind"] == "image" else None),
        "description": description,
        "removed": None,
    }
    _write_json(assets_dir(pid) / asset_id / "asset.json", record)
    if detected["asset_kind"] == "document" and document is not None:
        base = assets_dir(pid) / asset_id
        temp = base / "extracted.txt.tmp"
        temp.write_text(document["text"], encoding="utf-8")
        temp.replace(base / "extracted.txt")
        _write_json(base / "extracted.json", {
            "asset_id": asset_id, "extractor": document["extractor"],
            "extracted_sha256": sha256_bytes(document["text"].encode("utf-8")),
            "pages": document.get("pages"), "title": document.get("title")})
        table = chunk_text(asset_id, document["text"])
        annotate_chunk_pages(table, document.get("pages"))
        _write_json(base / "chunks.json", table)
    elif extraction["supported"]:
        _write_json(assets_dir(pid) / asset_id / "chunks.json",
                    chunk_text(asset_id, data.decode("utf-8")))
    _audit("import_asset", f"{pid}/{asset_id} {clean} "
                           f"({detected['asset_kind']}, {len(data)}B)")
    return True, record


def upload_asset(pid: str, *, name: str, text: str | None = None,
                 content_base64: str | None = None,
                 description: str | None = None,
                 by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Explicit upload: inline text or base64 bytes. One file, one act."""
    if (text is None) == (content_base64 is None):
        return False, {"detail": "provide exactly one of text or content_base64"}
    if text is not None:
        data = text.encode("utf-8")
    else:
        import base64
        try:
            data = base64.b64decode(str(content_base64), validate=True)
        except Exception:
            return False, {"detail": "content_base64 is not valid base64"}
    return _store_asset(pid, name=name, data=data,
                        provenance={"origin": "uploaded", "original_path": None,
                                    "folder_id": None, "by": by},
                        description=description)


def import_asset_path(pid: str, *, path: str, description: str | None = None,
                      by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Explicit import of ONE named local file. Directories are refused —
    scoped folder access is a folder workspace, not an import."""
    source = Path(path)
    if source.is_dir():
        return False, {"detail": "directories are not importable as assets — "
                                 "attach a folder workspace with explicit "
                                 "rules instead"}
    try:
        data = source.read_bytes()
    except OSError as exc:
        return False, {"detail": f"cannot read {path}: {exc}"}
    return _store_asset(pid, name=source.name, data=data,
                        provenance={"origin": "imported_path",
                                    "original_path": str(source),
                                    "folder_id": None, "by": by},
                        description=description)


def read_asset_bytes(pid: str, asset: dict[str, Any]) -> bytes | None:
    try:
        return (assets_dir(pid) / asset["id"] / "payload" /
                asset["name"]).read_bytes()
    except OSError:
        return None


def read_asset_text(pid: str, asset: dict[str, Any]) -> str | None:
    if not (asset.get("extraction") or {}).get("supported"):
        return None
    if asset.get("asset_kind") == "document":
        # documents read their extracted sidecar — the original bytes are
        # evidence, the extracted text is the context material
        try:
            return (assets_dir(pid) / asset["id"] / "extracted.txt") \
                .read_text(encoding="utf-8")
        except OSError:
            return None
    data = read_asset_bytes(pid, asset)
    return data.decode("utf-8", errors="replace") if data is not None else None


def get_extracted(pid: str, asset_id: str) -> dict[str, Any] | None:
    return _read_json(assets_dir(pid) / asset_id / "extracted.json")


def describe_asset(pid: str, asset_id: str, description: str,
                   *, by: str = "operator") -> tuple[bool, dict[str, Any]]:
    record = get_asset(pid, asset_id)
    if record is None:
        return False, {"detail": f"unknown asset {asset_id}"}
    record["description"] = description
    _write_json(assets_dir(pid) / asset_id / "asset.json", record)
    return True, record


# ---------------------------------------------------------------------------
# Analysis runs (Phase 3) — binary asset -> allowlisted adapter -> derived
# text asset. Binary bytes never enter a prompt; the reviewed report does,
# only through explicit selection. See projects/ARCHITECTURE.md §11.
# ---------------------------------------------------------------------------

def analysis_dir(pid: str):
    return project_dir(pid) / "analysis"


def get_analysis(pid: str, ana_id: str) -> dict[str, Any] | None:
    return _read_json(analysis_dir(pid) / f"{ana_id}.json")


def list_analysis(pid: str) -> list[dict[str, Any]]:
    base = analysis_dir(pid)
    if not base.exists():
        return []
    out = []
    for path in sorted(base.glob("ana_*.json")):
        record = _read_json(path)
        if record:
            out.append(record)
    return out


def analyze_asset(pid: str, asset_id: str, *, adapter_id: str,
                  params: dict[str, Any] | None = None,
                  by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Run one allowlisted analysis adapter over a source asset's snapshot
    bytes, producing an immutable run record and a derived TEXT asset whose
    provenance chains back to the source hash."""
    from adapters import projects_analysis

    if get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    source = get_asset(pid, asset_id)
    if source is None:
        return False, {"detail": f"unknown asset {asset_id}"}
    if source.get("removed"):
        return False, {"detail": f"{asset_id} is removed"}
    adapter = projects_analysis.get(adapter_id)
    if adapter is None:
        return False, {"code": "UNKNOWN_ADAPTER",
                       "detail": f"no analysis adapter {adapter_id!r}; "
                                 f"available: {', '.join(projects_analysis.ids())}"}
    availability = adapter.availability()
    if not availability.get("available"):
        return False, {"code": "ADAPTER_UNAVAILABLE",
                       "detail": availability.get("reason")
                       or f"{adapter_id} is unavailable"}
    clean_params, err = projects_analysis.coerce_params(
        adapter.params_schema(), params or {})
    if err:
        return False, {"code": "BAD_PARAMS", "detail": err}

    data = read_asset_bytes(pid, source)
    if data is None:
        return False, {"detail": "source snapshot could not be read"}
    if sha256_bytes(data) != source["sha256"]:
        return False, {"code": "SOURCE_HASH_MISMATCH",
                       "detail": f"{source['name']}: snapshot bytes no longer "
                                 "match the recorded hash — refusing to "
                                 "analyze unverified bytes"}

    result = adapter.run(data, clean_params)
    # External-tool adapters can fail (unavailable / timeout / nonzero exit).
    # A failure produces NO derived asset — but its tool evidence (argv,
    # version, exit code, stderr) is surfaced verbatim so nothing is hidden.
    if result.get("failed"):
        return False, {"code": result.get("code") or "ANALYSIS_FAILED",
                       "detail": result.get("detail") or "analysis failed",
                       "tool": result.get("tool"),
                       "stderr": result.get("stderr")}
    report = str(result["report_text"])
    ana_id = "ana_" + uuid.uuid4().hex[:8]
    derived_name = f"{Path(source['name']).stem}.{adapter_id.replace('@', '-')}.txt"

    ok, derived = _store_asset(
        pid, name=derived_name, data=report.encode("utf-8"),
        provenance={"origin": "analysis", "analysis_id": ana_id,
                    "adapter": adapter_id, "params": clean_params,
                    "tool": result.get("tool"),   # tool identity/version/argv
                    "source_asset_id": asset_id,
                    "source_sha256": source["sha256"], "by": by},
        description=f"derived · {adapter_id} of {source['name']} — "
                    f"{result.get('summary_line', '')}")
    if not ok:
        return False, derived

    record = {
        "kind": "project-analysis", "schema_version": 1,
        "id": ana_id, "project_id": pid,
        "source": {"asset_id": asset_id, "sha256": source["sha256"],
                   "bytes": source["bytes"], "name": source["name"]},
        "adapter": adapter_id, "params": clean_params,
        "at": _now(), "by": by,
        "summary_line": result.get("summary_line"),
        "facts": result.get("facts") or {},
        "output_sha256": sha256_bytes(report.encode("utf-8")),
        "output_chars": len(report),
        "truncated": bool(result.get("truncated")),
        "derived_asset_id": derived["id"],
        # external-tool evidence: exact argv, resolved exe, version, exit code
        # (None for the pure-Python adapters)
        "tool": result.get("tool"),
    }
    _write_json(analysis_dir(pid) / f"{ana_id}.json", record)
    _audit("analyze_asset", f"{pid}/{asset_id} {adapter_id} -> {derived['id']} "
                            f"(truncated={record['truncated']})")
    return True, {"analysis": record, "derived_asset": derived}


def remove_asset(pid: str, asset_id: str, *, reason: str = "",
                 by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Soft removal: the record survives so historical request evidence
    stays resolvable; the asset leaves the context selection immediately."""
    record = get_asset(pid, asset_id)
    if record is None:
        return False, {"detail": f"unknown asset {asset_id}"}
    if record.get("removed"):
        return False, {"detail": f"{asset_id} is already removed"}
    record["removed"] = {"at": _now(), "by": by, "reason": reason or None}
    _write_json(assets_dir(pid) / asset_id / "asset.json", record)
    try:
        from adapters import projects_context
        projects_context.deselect_asset(pid, asset_id)
    except Exception:
        pass
    _audit("remove_asset", f"{pid}/{asset_id}")
    return True, record
