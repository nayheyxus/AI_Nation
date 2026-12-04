"""AI NATION PROJECTS — folder workspaces (live references, explicit scans).

A folder workspace is a scoped, operator-approved view of a real directory:
explicit root, include/exclude rules, an inventory produced only by an
explicit scan, and hard confinement to the resolved root. It is LIVE by
definition and labelled that way everywhere; nothing about the project
mutates because files changed on disk — only an explicit rescan updates the
inventory, and even that never touches the context selection.

Confinement (tested):
- the root is resolved once at creation; every walked path must resolve
  inside it (`Path.is_relative_to` on resolved paths)
- symlinks/reparse points are never followed (`followlinks=False`) and are
  skipped per-entry as well, so a link cannot smuggle bytes from outside
- rules containing `..` are refused at creation

Defaults keep the noise out: VCS metadata, package/build/cache directories
are excluded unless a rule explicitly re-includes them, and files above the
size cap are inventoried by name/size/mtime but never hashed and never
context-eligible.
"""

from __future__ import annotations

import fnmatch
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from adapters import projects_store as ps

DEFAULT_EXCLUDE_DIRS = {".git", ".hg", ".svn", "node_modules", "__pycache__",
                        ".venv", "venv", "build", "dist", "target", ".cache",
                        ".pytest_cache", ".idea", ".vs"}
DEFAULT_EXCLUDE_FILES = ("*.tmp", "*.pyc", "*.o", "*.obj", "Thumbs.db")
DEFAULT_MAX_FILE_MB = 32
MAX_INVENTORY_FILES = 20_000


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def folders_dir(pid: str) -> Path:
    return ps.project_dir(pid) / "folders"


def get_folder(pid: str, folder_id: str) -> dict[str, Any] | None:
    return ps._read_json(folders_dir(pid) / folder_id / "folder.json")


def get_inventory(pid: str, folder_id: str) -> dict[str, Any] | None:
    return ps._read_json(folders_dir(pid) / folder_id / "inventory.json")


def list_folders(pid: str) -> list[dict[str, Any]]:
    base = folders_dir(pid)
    if not base.exists():
        return []
    out = []
    for entry in sorted(base.iterdir()):
        record = get_folder(pid, entry.name)
        if record:
            out.append(record)
    return out


def _validate_rules(rules: dict[str, Any] | None) -> tuple[dict[str, Any] | None, str | None]:
    rules = dict(rules or {})
    include = rules.get("include") or ["*"]
    exclude = rules.get("exclude") or []
    for pattern in list(include) + list(exclude):
        if not isinstance(pattern, str) or ".." in pattern:
            return None, f"rule {pattern!r} is invalid — rules never contain '..'"
    try:
        max_file_mb = float(rules.get("max_file_mb", DEFAULT_MAX_FILE_MB))
    except (TypeError, ValueError):
        return None, "max_file_mb must be a number"
    return {"include": list(include), "exclude": list(exclude),
            "max_file_mb": max_file_mb}, None


def attach_folder(pid: str, *, root: str, label: str = "",
                  rules: dict[str, Any] | None = None,
                  by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Attach ONE explicit root. No scan happens here — attaching approves
    the scope; reading its contents is the explicit scan."""
    if ps.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    clean_rules, err = _validate_rules(rules)
    if err:
        return False, {"detail": err}
    try:
        resolved = Path(root).resolve(strict=True)
    except OSError:
        return False, {"detail": f"root does not exist: {root}"}
    if not resolved.is_dir():
        return False, {"detail": f"root is not a directory: {root}"}
    folder_id = "fld_" + uuid.uuid4().hex[:8]
    record = {
        "kind": "project-folder", "schema_version": 1,
        "id": folder_id, "project_id": pid,
        "root": str(resolved),
        "label": label or resolved.name,
        "rules": clean_rules,
        "status": "LIVE",
        "added_at": _now(), "by": by,
        "last_scan": None,
    }
    ps._write_json(folders_dir(pid) / folder_id / "folder.json", record)
    ps._audit("attach_folder", f"{pid}/{folder_id} {resolved}")
    return True, record


def _rule_match(relpath: str, patterns: list[str]) -> bool:
    unix = relpath.replace(os.sep, "/")
    name = unix.rsplit("/", 1)[-1]
    for pattern in patterns:
        if fnmatch.fnmatch(unix, pattern) or fnmatch.fnmatch(name, pattern):
            return True
    return False


def scan_folder(pid: str, folder_id: str) -> tuple[bool, dict[str, Any]]:
    """The EXPLICIT re-scan. Writes a fresh inventory and a diff summary.
    Touches nothing else — selections, assets and evidence are unmoved."""
    record = get_folder(pid, folder_id)
    if record is None:
        return False, {"detail": f"unknown folder {folder_id}"}
    root = Path(record["root"])
    try:
        resolved_root = root.resolve(strict=True)
    except OSError:
        return False, {"detail": f"root no longer exists: {root}"}
    rules = record.get("rules") or {}
    include = rules.get("include") or ["*"]  # fnmatch: "*" spans slashes
    exclude = list(rules.get("exclude") or [])
    max_bytes = int(float(rules.get("max_file_mb", DEFAULT_MAX_FILE_MB))
                    * 1024 * 1024)

    previous = get_inventory(pid, folder_id) or {}
    previous_files = {f["relpath"]: f for f in previous.get("files") or []}

    files: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []
    for dirpath, dirnames, filenames in os.walk(resolved_root,
                                                followlinks=False):
        # prune excluded/VCS/build directories in place, and never descend
        # into a symlinked directory
        kept = []
        for dirname in dirnames:
            full = Path(dirpath) / dirname
            rel = str(full.relative_to(resolved_root))
            if dirname in DEFAULT_EXCLUDE_DIRS or _rule_match(rel, exclude):
                continue  # VCS/build/cache noise and rule-excluded dirs
            if full.is_symlink():
                skipped.append({"relpath": rel,
                                "reason": "symlink/reparse — never followed"})
                continue
            kept.append(dirname)
        dirnames[:] = kept

        for filename in filenames:
            full = Path(dirpath) / filename
            rel = str(full.relative_to(resolved_root))
            if len(files) >= MAX_INVENTORY_FILES:
                skipped.append({"relpath": rel,
                                "reason": f"inventory cap "
                                          f"({MAX_INVENTORY_FILES}) reached"})
                continue
            if full.is_symlink():
                skipped.append({"relpath": rel,
                                "reason": "symlink/reparse — never followed"})
                continue
            try:
                resolved = full.resolve(strict=True)
            except OSError:
                skipped.append({"relpath": rel, "reason": "unresolvable"})
                continue
            if not resolved.is_relative_to(resolved_root):
                skipped.append({"relpath": rel,
                                "reason": "resolves outside the approved "
                                          "root — refused"})
                continue
            if _rule_match(rel, list(DEFAULT_EXCLUDE_FILES) + exclude):
                continue
            if not _rule_match(rel, include):
                continue
            try:
                stat = resolved.stat()
            except OSError:
                skipped.append({"relpath": rel, "reason": "stat failed"})
                continue
            suffix = Path(rel).suffix.lower()
            row: dict[str, Any] = {"relpath": rel, "bytes": stat.st_size,
                                   "mtime": stat.st_mtime,
                                   "language": ps.language_for_suffix(suffix)}
            if stat.st_size <= max_bytes:
                digest = None
                try:
                    digest = ps.sha256_bytes(resolved.read_bytes())
                except OSError:
                    pass
                row["sha256"] = digest
                eligible = digest is not None and \
                    ps.text_format_for_suffix(suffix) is not None
                row["context_eligible"] = eligible
                if not eligible and digest is not None:
                    row["note"] = (f"{suffix or 'this'} is not a supported "
                                   "deterministic text format")
            else:
                row["sha256"] = None
                row["context_eligible"] = False
                row["note"] = (f"{stat.st_size} bytes exceeds the "
                               f"{rules.get('max_file_mb', DEFAULT_MAX_FILE_MB)}"
                               " MB cap — inventoried, never hashed, never "
                               "context-eligible")
            files.append(row)

    current = {f["relpath"]: f for f in files}
    changed = sorted(rel for rel in set(current) & set(previous_files)
                     if (current[rel].get("sha256"),
                         current[rel]["bytes"]) !=
                        (previous_files[rel].get("sha256"),
                         previous_files[rel]["bytes"]))
    diff = {
        "added": sorted(set(current) - set(previous_files)),
        "removed": sorted(set(previous_files) - set(current)),
        "changed": changed,
        "unchanged": len(set(current) & set(previous_files)) - len(changed),
        "first_scan": not previous_files,
    }
    inventory = {"kind": "folder-inventory", "folder_id": folder_id,
                 "scanned_at": _now(), "files": files, "skipped": skipped,
                 "diff": diff}
    ps._write_json(folders_dir(pid) / folder_id / "inventory.json", inventory)
    record["last_scan"] = {"at": inventory["scanned_at"],
                           "files": len(files),
                           "hashed": sum(1 for f in files if f.get("sha256")),
                           "skipped": len(skipped)}
    ps._write_json(folders_dir(pid) / folder_id / "folder.json", record)
    ps._audit("scan_folder", f"{pid}/{folder_id} files={len(files)} "
                             f"skipped={len(skipped)}")
    return True, inventory


def read_folder_file(pid: str, folder_id: str,
                     relpath: str) -> tuple[bytes | None, str | None]:
    """Read ONE inventoried file, re-confined at read time. Returns
    (bytes, error). Only files present in the last explicit inventory are
    readable — a path never scanned is a path never approved."""
    record = get_folder(pid, folder_id)
    if record is None:
        return None, f"unknown folder {folder_id}"
    inventory = get_inventory(pid, folder_id)
    if inventory is None:
        return None, "folder has never been scanned — scanning is explicit"
    row = next((f for f in inventory.get("files") or []
                if f["relpath"] == relpath), None)
    if row is None:
        return None, (f"{relpath} is not in the folder inventory — excluded "
                      "files stay excluded, and new files appear only after "
                      "an explicit rescan")
    if not row.get("context_eligible"):
        return None, (f"{relpath} is not context-eligible: "
                      f"{row.get('note') or 'unsupported format'}")
    root = Path(record["root"]).resolve()
    candidate = (root / relpath)
    if candidate.is_symlink():
        return None, f"{relpath} is a symlink — never followed"
    try:
        resolved = candidate.resolve(strict=True)
    except OSError as exc:
        return None, f"{relpath} unreadable: {exc}"
    if not resolved.is_relative_to(root):
        return None, f"{relpath} resolves outside the approved root — refused"
    try:
        return resolved.read_bytes(), None
    except OSError as exc:
        return None, f"{relpath} unreadable: {exc}"
