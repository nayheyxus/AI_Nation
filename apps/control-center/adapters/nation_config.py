"""AI NATION read-only MCP SERVER (inbound) - configuration and identity.

Phase 4. This module governs what an EXTERNAL MCP client may READ from AI
NATION. It is deliberately NOT `tool_runtime`/`mcp_provider`, which govern the
opposite direction (what AI NATION may CALL OUT TO), and it deliberately reads
a DIFFERENT FILE:

    mcp-config.json         outbound  - Tool Runtime / MCP providers  (Phases 1-3)
    mcp-server-config.json  inbound   - this file                     (Phase 4)

Two files, two loaders, no shared key. One careless edit must not be able to
turn an outbound grant into an inbound disclosure, so `load_config()` here
reads none of the outbound keys and `tool_runtime._load_config()` reads none
of these. `test_mcp_nation_posture.py` feeds each loader the other's file and
requires both to fail closed.

STDLIB ONLY. This module is imported by BOTH the Control Center (for the
gating of `GET /api/nation/readonly-status`) and by the MCP server child
process, and the child must not import Control Center code - importing
`server` alone re-spawns training supervision threads (server.py calls
training_jobs.reconcile() at import). Keeping this module stdlib-only is what
lets one config loader serve both sides without coupling them.

Config is POLICY and is tracked in git. Identity is RUNTIME STATE and is not:
`instance_id` is minted once per AI NATION installation into
`runs/nation/instance.json` (the `runs/` tree is gitignored), never into the
tracked config file.
"""

from __future__ import annotations

import json
import os
import re
import uuid
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
SERVER_NAME = "ai-nation-status-mcp"
SERVER_VERSION = "0.1.0"
CAPABILITY_PROFILE = "read-only-status/1"

CONFIG_PATH_ENV = "CC_NATION_MCP_CONFIG_PATH"
RUNS_DIR_ENV = "CC_RUNS_DIR"

ADAPTERS_DIR = Path(__file__).resolve().parent
CONTROL_CENTER_DIR = ADAPTERS_DIR.parent
REPO_ROOT = CONTROL_CENTER_DIR.parent

# The four v1 tools. Zero arguments each: a tool with no arguments has no
# injection surface, needs no argument sanitisation, and its evidence record
# can never echo caller-supplied content.
TOOL_IDENTITY = "nation.identity"
TOOL_FLEET = "nation.fleet.status"
TOOL_SUPERBRAIN = "nation.superbrain.status"
TOOL_TRAINING = "nation.training.status"
V1_TOOLS = (TOOL_IDENTITY, TOOL_FLEET, TOOL_SUPERBRAIN, TOOL_TRAINING)

# The ONE upstream path this boundary may call. A literal constant, never
# templated, never influenced by a caller. See UPSTREAM_DENYLIST in
# test_mcp_nation_posture.py for the routes this must never become.
UPSTREAM_PATH = "/api/nation/readonly-status"

_LOOPBACK_RE = re.compile(r"^http://(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$")

# The closed schema contract. Exhaustive key sets, at every level.
#
# It lives HERE, in the stdlib-only module, because both sides need it and
# neither may own it: `nation_status` (Control Center) emits exactly these
# keys, and `mcp_nation_server` (child) validates that exactly these keys
# arrived before answering. One definition, so the emitter and the validator
# cannot drift - a drift is precisely the moment an undeclared field would
# slip out to an external client.
DECLARED_FIELDS: dict[str, frozenset[str]] = {
    "identity": frozenset({
        "server", "server_version", "schema_version", "capability_profile",
        "instance_id", "read_only", "nation", "control_center", "tools",
        "generated_at"}),
    "identity.nation": frozenset({"app", "version"}),
    "fleet": frozenset({
        "nodes_total", "nodes_online", "headline", "state_counts",
        "warnings_total", "nodes", "checked_at", "cache_age_s", "stale"}),
    "fleet.node": frozenset({
        "id", "display_name", "role", "state", "enabled", "optional",
        "has_model", "model_family"}),
    "superbrain": frozenset({
        "capability", "phase", "experimental", "state", "since", "session_id",
        "serving", "assembly", "minds", "model", "requests", "model_reloads",
        "elapsed_s", "assembly_ms", "error_code", "stale"}),
    "superbrain.assembly": frozenset({"present", "required", "complete", "label"}),
    "superbrain.mind": frozenset({"id", "display", "device", "backend",
                                  "required", "present"}),
    "superbrain.model": frozenset({"id", "display", "quantization", "context"}),
    "training": frozenset({"projects_total", "jobs", "active", "stale"}),
    "training.jobs": frozenset({"total", "active_total", "by_state"}),
    "training.active": frozenset({
        "job_id", "project_id", "state", "node", "created_at", "stalled",
        "executor_degraded"}),
    "readonly_status": frozenset({"schema_version", "generated_at", "nation",
                                  "fleet", "superbrain", "training"}),
}

# Which upstream block each tool answers from. `nation.identity` is composed
# locally by the child (constants + instance id + its own reachability
# report), taking only `nation` from upstream - which is why it still answers
# when the Control Center is down.
TOOL_BLOCK = {
    TOOL_FLEET: "fleet",
    TOOL_SUPERBRAIN: "superbrain",
    TOOL_TRAINING: "training",
}

DEFAULT_LIMITS = {
    "max_nodes": 32,
    "max_active_jobs": 10,
    "max_minds": 16,
    "max_response_bytes": 65536,
    "min_call_interval_ms": 250,
}


def config_path() -> Path:
    override = os.environ.get(CONFIG_PATH_ENV)
    return Path(override) if override else (CONTROL_CENTER_DIR / "mcp-server-config.json")


def runs_dir() -> Path:
    return Path(os.environ.get(RUNS_DIR_ENV) or (REPO_ROOT / "runs"))


def evidence_dir() -> Path:
    """Inbound evidence sink.

    A SUBDIRECTORY of the outbound sink (`runs/mcp/`), and records use the
    `scall_` prefix rather than `tinv_`. Two separations, because an operator
    reading `runs/mcp/` must be able to tell at a glance which direction a
    record describes - and because tool_runtime.recent_activity() globs
    `tinv_*.json` non-recursively, so inbound records cannot leak into the
    Control Center's outbound MCP activity view even if this path changed."""
    return runs_dir() / "mcp" / "server"


def _blank_config() -> dict[str, Any]:
    """The fail-closed default: disabled, every tool off, no HTTP."""
    return {
        "enabled": False,
        "transport": "stdio",
        "tools": {t: {"enabled": False} for t in V1_TOOLS},
        "control_center": {"base_url": "http://127.0.0.1:8787",
                           "path": UPSTREAM_PATH, "timeout_s": 5.0},
        "limits": dict(DEFAULT_LIMITS),
        "http": {"enabled": False, "bind": "127.0.0.1",
                 "port": None, "token_file": None},
        "config_error": None,
    }


def load_config() -> dict[str, Any]:
    """Read mcp-server-config.json. A missing or malformed file yields the safe
    default (disabled, every tool off) - this boundary fails CLOSED.

    Read with utf-8-sig so a config carrying an ordinary UTF-8 BOM (e.g.
    written by Windows PowerShell 5.1 `Set-Content -Encoding UTF8`) parses
    identically to a BOM-less one. That is ONLY BOM tolerance: malformed JSON,
    an unreadable file, or a wrong top-level type still fall through to the
    fail-closed default.

    Unknown keys are ignored rather than merged, which is what keeps the
    outbound vocabulary from leaking in here: handing this loader
    mcp-config.json produces a disabled config with a CONFIG_ERROR, not a
    partially-enabled one."""
    cfg = _blank_config()
    try:
        raw = json.loads(config_path().read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError, ValueError):
        cfg["config_error"] = "CONFIG_UNREADABLE"
        return cfg
    if not isinstance(raw, dict):
        cfg["config_error"] = "CONFIG_NOT_AN_OBJECT"
        return cfg
    if raw.get("schema_version") != SCHEMA_VERSION:
        # Also the guard that rejects mcp-config.json (schema_version 2).
        cfg["config_error"] = "CONFIG_SCHEMA_MISMATCH"
        return cfg

    cfg["enabled"] = raw.get("enabled") is True
    transport = raw.get("transport")
    cfg["transport"] = transport if transport in ("stdio",) else "stdio"

    tools = raw.get("tools")
    tools = tools if isinstance(tools, dict) else {}
    # Only the four known tools exist. An unknown key in the file cannot
    # create a tool; a known tool absent from the file stays disabled.
    cfg["tools"] = {
        t: {"enabled": bool((tools.get(t) or {}).get("enabled", False))}
        for t in V1_TOOLS
    }

    cc = raw.get("control_center")
    cc = cc if isinstance(cc, dict) else {}
    base_url = str(cc.get("base_url") or "").rstrip("/")
    if not _LOOPBACK_RE.match(base_url):
        # Loopback is enforced at load and is NOT trusted from the file. The
        # Control Center itself only warns when bound off-loopback
        # (server.py); this boundary refuses.
        cfg["config_error"] = "CONFIG_BASE_URL_NOT_LOOPBACK"
        cfg["enabled"] = False
        return cfg
    cfg["control_center"]["base_url"] = base_url
    if str(cc.get("path") or UPSTREAM_PATH) != UPSTREAM_PATH:
        cfg["config_error"] = "CONFIG_UPSTREAM_PATH_NOT_ALLOWED"
        cfg["enabled"] = False
        return cfg
    try:
        timeout = float(cc.get("timeout_s", 5.0))
    except (TypeError, ValueError):
        timeout = 5.0
    cfg["control_center"]["timeout_s"] = max(0.5, min(timeout, 30.0))

    limits = raw.get("limits")
    limits = limits if isinstance(limits, dict) else {}
    for key, default in DEFAULT_LIMITS.items():
        try:
            cfg["limits"][key] = max(0, int(limits.get(key, default)))
        except (TypeError, ValueError):
            cfg["limits"][key] = default

    http = raw.get("http")
    http = http if isinstance(http, dict) else {}
    # v1 is STDIO only. `http.enabled` is parsed so the shape is stable for
    # v3, but nothing reads it as permission - see server_enabled().
    cfg["http"] = {"enabled": http.get("enabled") is True,
                   "bind": str(http.get("bind") or "127.0.0.1"),
                   "port": http.get("port"),
                   "token_file": http.get("token_file")}
    return cfg


def server_enabled(cfg: dict[str, Any] | None = None) -> bool:
    cfg = cfg if cfg is not None else load_config()
    return bool(cfg.get("enabled")) and not cfg.get("config_error")


def tool_enabled(tool: str, cfg: dict[str, Any] | None = None) -> bool:
    cfg = cfg if cfg is not None else load_config()
    return bool((cfg.get("tools") or {}).get(tool, {}).get("enabled"))


# ---------------------------------------------------------------------------
# Instance identity - RUNTIME STATE, never the tracked config file
# ---------------------------------------------------------------------------

_INSTANCE_RE = re.compile(r"^nat_[0-9a-f]{12}$")
_instance_memo: dict[str, str] = {}


def instance_state_path() -> Path:
    return runs_dir() / "nation" / "instance.json"


def reset_instance_memo() -> None:
    """Test hook - the memo is keyed by state path, so tests that repoint
    CC_RUNS_DIR clear it rather than fight it."""
    _instance_memo.clear()


def instance_id() -> str:
    """A stable, opaque id for this AI NATION INSTALLATION.

    Stable across reboots and across Control Center restarts; minted once into
    `runs/nation/instance.json`, which is gitignored. Config is policy and is
    tracked; identity is runtime state and is not - so this is never written
    back into mcp-server-config.json.

    Opaque by construction: 6 random bytes from uuid4. Never a hostname, never
    a MAC, never anything derived from the network - an external client
    learning this id must learn nothing about the machine.

    Mint is race-safe: two processes (the Control Center and the MCP child)
    may reach this concurrently on a cold install, so the write uses exclusive
    create and a loser re-reads the winner's value."""
    path = instance_state_path()
    key = str(path)
    memo = _instance_memo.get(key)
    if memo:
        return memo
    existing = _read_instance(path)
    if existing:
        _instance_memo[key] = existing
        return existing
    minted = "nat_" + uuid.uuid4().hex[:12]
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "x", encoding="utf-8") as fh:
            json.dump({"kind": "nation-instance", "schema_version": 1,
                       "instance_id": minted}, fh, indent=2)
    except FileExistsError:
        minted = _read_instance(path) or minted
    except OSError:
        # Unwritable runs/ must not break identity; the id is then per-process
        # for this run only, and honestly so - it is simply not memoised as
        # installation-stable when it could not be persisted.
        return minted
    _instance_memo[key] = minted
    return minted


def _read_instance(path: Path) -> str | None:
    try:
        raw = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError, ValueError):
        return None
    value = raw.get("instance_id") if isinstance(raw, dict) else None
    return value if isinstance(value, str) and _INSTANCE_RE.match(value) else None
