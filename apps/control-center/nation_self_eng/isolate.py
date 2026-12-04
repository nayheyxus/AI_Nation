"""Trusted Engineer isolate allocator. Callers cannot choose the write root."""
from __future__ import annotations

import os
import secrets
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path

from nation_self_eng.paths import (
    PathRefused,
    beneath,
    is_git_control,
    is_production_root,
    is_reparse_point,
    reparse_in_chain,
    require_relative,
    resolve_no_escape,
)

DEFAULT_PARENT_NAME = Path("AI-Nation") / "engineer-isolates-r01"
_lock = threading.Lock()
_trusted_parent_override = None


class IsolationViolation(PermissionError):
    """Write would escape the trusted isolate or target a forbidden root."""


def default_trusted_parent():
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("TMP") or tempfile.gettempdir()
    return Path(base) / DEFAULT_PARENT_NAME


def trusted_parent():
    with _lock:
        override = _trusted_parent_override
    parent = Path(override) if override is not None else default_trusted_parent()
    if parent.exists() and is_reparse_point(parent):
        raise IsolationViolation("trusted parent contains a reparse point")
    try:
        parent.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise IsolationViolation(f"cannot create trusted parent: {exc}") from exc
    resolved = parent.resolve()
    if is_production_root(resolved):
        raise IsolationViolation("trusted parent resolves to a production root")
    if is_reparse_point(resolved):
        raise IsolationViolation("resolved trusted parent is a reparse point")
    return resolved


@contextmanager
def temporary_trusted_parent(path):
    """Test helper: point the allocator at a temp directory. Not a caller isolate root."""
    global _trusted_parent_override
    path = Path(path)
    path.mkdir(parents=True, exist_ok=True)
    with _lock:
        previous = _trusted_parent_override
        _trusted_parent_override = path
    try:
        yield Path(path)
    finally:
        with _lock:
            _trusted_parent_override = previous


def allocate():
    """Create a fresh child directory under the trusted parent. No caller path."""
    parent = trusted_parent()
    child = parent / ("r01-" + secrets.token_hex(8))
    if child.exists():
        raise IsolationViolation("isolate child already exists")
    child.mkdir(mode=0o700)
    if is_reparse_point(child):
        try:
            child.rmdir()
        except OSError:
            pass
        raise IsolationViolation("isolate child is a reparse point")
    resolved = child.resolve()
    if not beneath(resolved, parent):
        # Best-effort cleanup of the unused directory only if it is still empty
        # and still our child name under parent.
        try:
            child.rmdir()
        except OSError:
            pass
        raise IsolationViolation("isolate child resolved outside trusted parent")
    if is_production_root(resolved):
        try:
            child.rmdir()
        except OSError:
            pass
        raise IsolationViolation("isolate resolved to a production root")
    return Isolate(resolved, parent)


class Isolate:
    def __init__(self, root, parent):
        self.root = Path(root)
        self.parent = Path(parent)
        self._root_resolved = Path(root).resolve()

    def _destination(self, relative):
        try:
            rel = require_relative(str(relative))
        except PathRefused as exc:
            raise IsolationViolation(exc.reason) from exc
        if is_git_control(rel):
            raise IsolationViolation("git_control_path")
        dest = self.root.joinpath(*rel.parts)
        if is_reparse_point(dest) or reparse_in_chain(dest, stop=self._root_resolved):
            raise IsolationViolation("reparse_in_destination")
        try:
            resolved = dest.resolve()
        except OSError as exc:
            raise IsolationViolation("unresolvable_destination") from exc
        if not beneath(resolved, self._root_resolved):
            raise IsolationViolation("destination_outside_isolate")
        if is_production_root(resolved):
            raise IsolationViolation("production_root")
        return dest, resolved

    def write_text(self, relative, text, encoding="utf-8", newline=None):
        dest, resolved = self._destination(relative)
        # Containment already proven. Create parents only after checks.
        parent = dest.parent
        if parent != self.root and not parent.exists():
            # Parent components must also stay inside the isolate.
            self._destination(str(Path(relative).parent).replace("\\", "/"))
            parent.mkdir(parents=True, exist_ok=True)
            if is_reparse_point(parent) or not beneath(parent.resolve(), self._root_resolved):
                raise IsolationViolation("parent_escaped_after_mkdir")
        dest.write_text(text, encoding=encoding, newline=newline)
        if not beneath(dest.resolve(), self._root_resolved):
            raise IsolationViolation("write_escaped")
        return resolved


def refuse_caller_isolate(isolate_root):
    if isolate_root is None:
        return None
    raise IsolationViolation(
        "caller may not provide isolate_root; Engineer allocates a trusted child internally"
    )
