"""Canonical path membership, reparse detection, and secret denylist.

String-prefix authorization is not used. Membership is resolved-path
containment plus exact file or directory-component allowlists.
"""
from __future__ import annotations

import os
import re
import stat
from pathlib import Path

FILE_ATTRIBUTE_REPARSE_POINT = 0x400
INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF

# Distribution R0 production roots. The packaged product lives under the
# machine-wide install and data roots; the pre-package development layout is
# deliberately NOT a default here. Operators who must keep a legacy layout
# can override the roots explicitly with AI_NATION_PRODUCTION_ROOTS
# (semicolon-separated absolute paths); the override is deterministic and
# never falls back to a development path.
_DEFAULT_PRODUCTION_ROOTS = (
    r"<local-path>\Program Files\AI Nation",
    r"<local-path>\ProgramData\AI Nation",
)


def _production_roots() -> tuple[str, ...]:
    configured = os.environ.get("AI_NATION_PRODUCTION_ROOTS", "")
    if configured.strip():
        return tuple(part.strip() for part in configured.split(";") if part.strip())
    return _DEFAULT_PRODUCTION_ROOTS


PRODUCTION_ROOTS = _production_roots()

SECRET_DIR_PARTS = frozenset({
    ".env", "secrets", "secret", "credentials", "credential", "keys",
    "private", "tokens", "certs", "pkcs8",
})
SECRET_FILE_EXACT = frozenset({
    "control-center/config.json",
    "control-center/mcp-config.json",
    "control-center/mcp-server-config.json",
    "control-center/mcp-config.phase5d-pre-chrome.json.bak",
})
SECRET_NAME_RE = re.compile(
    r"(^|\.)env$|credential|\.pem$|\.key$|^id_rsa|operator\.token|reins\.token|"
    r"secret\.json|credentials\.json|serviceaccount",
    re.I,
)

# Exact relative files the context composer may read.
ALLOWED_FILES = frozenset({
    "control-center/adapters/rpc_ops.py",
    "control-center/adapters/health.py",
    "control-center/adapters/doctor.py",
    "control-center/adapters/desired_generation_memory.py",
    "control-center/adapters/intelligence_admission.py",
    "control-center/adapters/molding_observation.py",
    "control-center/docs/SUPERBRAIN-6.4.md",
    "control-center/docs/REINS-RPC-EXTENSION.md",
    "control-center/docs/REINDEER-UI1.md",
    "control-center/docs/TRUSTED-OBSERVATION-TO1A.md",
    "control-center/docs/TRUSTED-OBSERVATION-TO1B.md",
    "control-center/docs/DOCTOR-V0.1.md",
    "control-center/docs/RESERVATION-AUTHORITY-RA1.md",
    "control-center/docs/DOCTOR-ENGINEER-FOUNDATION-R0.md",
    "control-center/tests/test_rpc_ops.py",
    "control-center/tests/test_nation_doctor_r0.py",
    "control-center/tests/test_nation_engineer_r0.py",
    "reservation_remote.py",
    "node_reservation.py",
})

# Directory-component allowlists (complete components, not substrings).
ALLOWED_DIRS = frozenset({
    "control-center/nation_self_eng",
    "control-center/docs",
})

GIT_CONTROL_PARTS = frozenset({".git", "hooks", "git-credentials"})


class PathRefused(ValueError):
    """Path failed membership, secret, or reparse checks."""

    def __init__(self, reason, requested=None, resolved=None):
        super().__init__(reason)
        self.reason = reason
        self.requested = requested
        self.resolved = resolved


def posix_rel(path):
    return str(path).replace("\\", "/").lstrip("/")


def is_reparse_point(path):
    path = Path(path)
    try:
        if path.is_symlink():
            return True
    except OSError:
        pass
    try:
        st = os.lstat(path)
        if stat.S_ISLNK(st.st_mode):
            return True
        if hasattr(st, "st_file_attributes") and st.st_file_attributes & FILE_ATTRIBUTE_REPARSE_POINT:
            return True
        if getattr(st, "st_reparse_tag", 0):
            return True
    except OSError:
        pass
    try:
        import ctypes
        ctypes.windll.kernel32.GetFileAttributesW.restype = ctypes.c_uint32
        attrs = ctypes.windll.kernel32.GetFileAttributesW(str(path))
        if attrs == INVALID_FILE_ATTRIBUTES:
            return False
        if attrs & FILE_ATTRIBUTE_REPARSE_POINT:
            return True
    except Exception:
        pass
    return False


def ancestors(path):
    current = Path(path)
    seen = set()
    while current not in seen:
        yield current
        seen.add(current)
        parent = current.parent
        if parent == current:
            break
        current = parent


def reparse_in_chain(path, *, stop=None):
    stop_resolved = Path(stop).resolve() if stop is not None else None
    for item in ancestors(path):
        if stop_resolved is not None:
            try:
                item.resolve().relative_to(stop_resolved)
            except ValueError:
                break
        if item.exists() and is_reparse_point(item):
            return True
    return False


def resolve_no_escape(path):
    path = Path(path)
    if reparse_in_chain(path):
        raise PathRefused("reparse_point", requested=str(path))
    return path.resolve()


def is_production_root(path):
    try:
        resolved = Path(path).resolve()
    except OSError:
        resolved = Path(path)
    text = str(resolved)
    lowered = text.casefold()
    for root in PRODUCTION_ROOTS:
        candidate = str(Path(root)).casefold()
        if lowered == candidate or lowered.startswith(candidate + os.sep.casefold()) or lowered.startswith(candidate + "\\") or lowered.startswith(candidate + "/"):
            return True
        try:
            if resolved.as_posix().casefold().startswith(Path(root).as_posix().casefold()):
                return True
        except Exception:
            pass
    return False


def require_relative(value):
    if not isinstance(value, str) or not value.strip() or value.strip() in {".", "./", ".\\"}:
        raise PathRefused("not_relative", requested=value)
    raw = value.strip()
    if raw.startswith("/") or raw.startswith("\\"):
        raise PathRefused("rooted_or_unc", requested=value)
    if re.match(r"^[a-zA-Z]:", raw):
        raise PathRefused("absolute", requested=value)
    if raw.startswith("\\\\") or raw.startswith("//") or "://" in raw:
        raise PathRefused("unc_or_url", requested=value)
    if re.match(r"^(\\\\\?\\|\\\\\.\\|//\./)", raw):
        raise PathRefused("device", requested=value)
    if os.path.isabs(raw) or Path(raw).is_absolute():
        raise PathRefused("absolute", requested=value)
    parts = Path(raw.replace("\\", "/")).parts
    if not parts or ".." in parts or parts[0] in {"/", "\\"}:
        raise PathRefused("traversal", requested=value)
    if any(p in {".", ""} for p in parts):
        parts = tuple(p for p in parts if p not in {".", ""})
    if not parts:
        raise PathRefused("not_relative", requested=value)
    return Path(*parts)


def is_git_control(rel: Path):
    parts = {p.casefold() for p in rel.parts}
    if ".git" in parts:
        return True
    posix = posix_rel(rel).casefold()
    return posix.startswith(".git/") or "/.git/" in posix or posix.endswith("/hooks") or "/hooks/" in posix


def secret_reason(rel: Path):
    posix = posix_rel(rel)
    if posix in SECRET_FILE_EXACT:
        return "secret_config"
    name = rel.name
    if name.startswith(".env") or name.endswith(".env"):
        return "env_file"
    if SECRET_NAME_RE.search(name or ""):
        return "secret_name"
    for part in rel.parts:
        if part.casefold() in SECRET_DIR_PARTS:
            return "secret_directory"
    return None


def allowlisted_relative(rel: Path):
    posix = posix_rel(rel)
    if posix in ALLOWED_FILES:
        return True
    for directory in ALLOWED_DIRS:
        prefix = directory.rstrip("/")
        if posix == prefix or posix.startswith(prefix + "/"):
            # component match: next char after prefix must be '/' or end
            return True
    return False


def beneath(child, parent):
    try:
        Path(child).resolve().relative_to(Path(parent).resolve())
        return True
    except (ValueError, OSError):
        return False


def admit_source_path(requested, source_root):
    """Return (relative_posix, resolved_path) or raise PathRefused.

    Log fields: requested, resolved, reason. Never reads file contents.
    """
    rel = require_relative(requested)
    posix = posix_rel(rel)
    secret = secret_reason(rel)
    if secret:
        raise PathRefused(secret, requested=requested)
    if is_git_control(rel):
        raise PathRefused("git_control", requested=requested)
    if not allowlisted_relative(rel):
        raise PathRefused("not_allowlisted", requested=requested)
    root = resolve_no_escape(source_root)
    candidate = root.joinpath(*rel.parts)
    if is_reparse_point(candidate) or reparse_in_chain(candidate, stop=root):
        raise PathRefused("reparse_escape", requested=requested, resolved=str(candidate))
    try:
        resolved = candidate.resolve()
    except OSError as exc:
        raise PathRefused("unresolvable", requested=requested) from exc
    if not beneath(resolved, root):
        raise PathRefused("outside_source_root", requested=requested, resolved=str(resolved))
    if is_production_root(resolved):
        raise PathRefused("production_root", requested=requested, resolved=str(resolved))
    return posix, resolved
