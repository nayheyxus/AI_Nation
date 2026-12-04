"""Operator action audit — Phase 6.5.

Deliberately small: append-only JSONL under the existing runs directory, one
file per UTC day. No database, no schema migration, no new dependency. The
existing run-artifact mechanism already owns rich per-job records; this only
records the handful of lifecycle actions an operator takes on a node.

One rule above all others: a bearer token, an Authorization header or any
value derived from either must never reach this file. Records are built from
an explicit allow-list of fields, so a future caller cannot accidentally widen
what is written by passing extra keys.
"""

from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import cc_config

_lock = threading.Lock()

# Exactly what a record may contain. Anything else passed in is dropped.
FIELDS = (
    "at",            # ISO-8601 UTC
    "node",          # X1 | DESKTOP | MSI | MAC
    "subsystem",     # PRODUCTION_ENGINE | RPC | SUPERBRAIN | MCP
    "action",        # start | stop | restart | restore | preflight
                     # MCP (Phase 5C): runtime.enable | provider.disable
                     #                 scope.grant | model_tool.allow | mcp.off | ...
    "target",        # what the action names: provider id, provider:scope, tool id
    "actor",         # requester kind - operator | api
    "previous_state",
    "resulting_state",
    "outcome",       # SUCCESS | FAILED | REFUSED
    "reason",
    "operation_id",
    "verified",
    "checks",        # [{name, ok, detail}]
)

# `target` and `actor` were added deliberately for MCP Phase 5C policy
# operations, which name a provider/scope/tool that no existing field could
# carry without loss. Widening this tuple is the mechanism working as intended:
# the allowlist exists so that callers CANNOT widen it by passing extra keys,
# and so that every field written is a decision made in this file.

OUTCOMES = ("SUCCESS", "FAILED", "REFUSED")


def audit_dir() -> Path:
    return cc_config.RUNS_DIR / "reins-ops"


def _path(when: datetime) -> Path:
    return audit_dir() / f"audit-{when.strftime('%Y%m%d')}.jsonl"


def _clean_checks(checks: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for c in (checks or []):
        if isinstance(c, dict):
            out.append({
                "name": str(c.get("name") or "")[:64],
                "ok": bool(c.get("ok")),
                "detail": str(c.get("detail") or "")[:300],
            })
    return out[:20]


def record(**kwargs: Any) -> dict[str, Any]:
    """Append one audit record. Never raises: an audit failure must not break
    the operation it is describing."""
    now = datetime.now(timezone.utc)
    entry: dict[str, Any] = {"at": now.isoformat()}
    for key in FIELDS:
        if key == "at" or key not in kwargs:
            continue
        value = kwargs[key]
        if key == "checks":
            entry[key] = _clean_checks(value)
        elif key == "verified":
            entry[key] = None if value is None else bool(value)
        else:
            entry[key] = None if value is None else str(value)[:400]
    try:
        with _lock:
            path = _path(now)
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except OSError:
        pass
    return entry


def recent(limit: int = 50) -> list[dict[str, Any]]:
    """Newest-first. Reads at most the last few daily files."""
    limit = max(1, min(int(limit), 500))
    out: list[dict[str, Any]] = []
    try:
        files = sorted(audit_dir().glob("audit-*.jsonl"), reverse=True)
    except OSError:
        return out
    for path in files[:7]:
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except OSError:
            continue
        for line in reversed(lines):
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                continue
            if len(out) >= limit:
                return out
    return out
