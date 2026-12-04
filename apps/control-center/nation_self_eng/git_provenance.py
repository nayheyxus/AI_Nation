"""Record Git provenance without mutating Git state."""
from __future__ import annotations

import subprocess
from pathlib import Path


def _run(root, args):
    try:
        completed = subprocess.run(
            ["git", *args], cwd=str(root), capture_output=True, text=True, timeout=15,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return None, str(exc)
    return completed.stdout.strip(), completed.stderr.strip()


def record(root=None):
    root = Path(root or Path(__file__).resolve().parents[2])
    head, err = _run(root, ["rev-parse", "HEAD"])
    origin, origin_err = _run(root, ["rev-parse", "origin/main"])
    status, _ = _run(root, ["status", "--porcelain"])
    branch, _ = _run(root, ["status", "--branch", "--short"])
    subject, _ = _run(root, ["log", "-1", "--format=%H%n%s%n%ci%n%an"])
    remote_ok = bool(origin) and not origin_err
    dirty = bool(status)
    return {
        "worktree": str(root),
        "head": head,
        "origin_main": origin,
        "origin_main_verified": remote_ok and bool(origin),
        "head_is_origin_main": bool(head) and head == origin,
        "clean": not dirty,
        "status_short": (status or "")[:2000],
        "branch": branch,
        "log_1": subject,
        "error": err if not head else None,
        "authority": (
            "remote-origin-main" if remote_ok and head == origin and not dirty
            else "local-worktree" if head else "unverified"
        ),
        "note": (
            "Remote origin/main was resolved in this worktree."
            if remote_ok else
            "GitHub/origin was not verified in this record; local provenance only."
        ),
    }
