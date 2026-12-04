"""AI NATION Tool Runtime - model-agnostic tool registry, scopes and invocation.

This is the internal tool RUNTIME, deliberately NOT "the MCP protocol". The
layering is:

    AI NATION Tool Runtime  (this module: registry + scopes + invocation)
      -> internal provider/tools            (implemented here, first pass)
      -> MCP protocol provider              (adapters/mcp_provider.py, Phase 2:
                                             real MCP over STDIO, tools appear
                                             here as mcp.<provider>.<tool>)
      -> future other providers

The MCP provider never bypasses this module: every mcp.* call passes the same
runtime-enabled / provider-enabled / tool-allowlisted / scope-granted /
available / bounded gates as an internal tool, and writes the same evidence
record (extended with provider + MCP server identity). Refusals happen BEFORE
a server process is launched.

Superbrain, standalone workers, and a future external API model all consume
the SAME normalized interface: `invoke(tool_id, args, requester)`. Tool
execution is authoritative on the X1 / control plane; a four-node Superbrain
never changes WHERE a tool runs. Inference topology and tool execution are
separate concerns.

First-pass guarantees (all tested):
- Default DISABLED. Nothing is callable until the operator enables the runtime
  in mcp-config.json AND grants the tool's scope AND (for filesystem tools)
  approves an explicit allowed root.
- The INTERNAL tools in this module remain read-only. No shell, no write/delete,
  no network egress, no machine-control tool is implemented here, and none is
  planned. `KNOWN_SCOPES` is a fixed read-only vocabulary.
- MCP PROVIDER tools may carry a write scope from Phase 5A onward
  (mcp.<name>.write), because a remote MCP server may legitimately mutate the
  application it bridges. That authority is entirely a matter of configuration -
  provider enabled AND remote tool allowlisted AND scope granted - and this
  module gains no knowledge of what is being mutated. See mcp_provider's
  MCP_SCOPE_RE for why the verb is coarse and the allowlist is fine.
- Explicit internal scopes: filesystem.read, filesystem.search, reins.status.read.
- Filesystem access is bounded to canonically-resolved allowed roots, refuses
  symlinks, and enforces containment - never arbitrary host traversal.
- Every invocation (success OR refusal) writes a bounded, secret-safe evidence
  record with requester identity, timestamp, status, provenance, and
  truncation state. Secrets are never persisted.

Test seams: `_load_config` and `_reins_snapshot` are module-level so the
deterministic suite governs config and fleet state without touching disk/net.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import cc_config

# ---------------------------------------------------------------------------
# Scopes - the whole first-pass vocabulary. A tool declares exactly one.
# ---------------------------------------------------------------------------
SCOPE_FS_READ = "filesystem.read"
SCOPE_FS_SEARCH = "filesystem.search"
SCOPE_REINS_STATUS = "reins.status.read"
KNOWN_SCOPES = (SCOPE_FS_READ, SCOPE_FS_SEARCH, SCOPE_REINS_STATUS)

PROVIDER_INTERNAL = "ai-nation-internal"
PROVIDER_TYPE_INTERNAL = "internal"
MCP_TOOL_PREFIX = "mcp."
REQUESTER_KINDS = ("worker", "superbrain", "api", "operator", "model")

# Model-originated calls: mutating MCP/internal scope verbs are NEVER authorized
# for kind=model, regardless of operator grants or model_tools.allowed_tools.
# Single source of truth; model_tools.scope_is_model_offerable delegates here.
MODEL_MUTATING_SCOPE_VERBS = ("write",)


def scope_is_model_authorized(scope) -> bool:
    """True iff a model may be offered / may invoke a tool with this scope."""
    if not isinstance(scope, str) or not scope:
        return False
    return scope.rsplit(".", 1)[-1] not in MODEL_MUTATING_SCOPE_VERBS


def _check_model_authority(tool_id: str, tool, cfg: dict) -> tuple:
    """Live model-authority gate for kind=model invokes. Fail closed.
    Returns (None, None) if authorized, else (code, detail)."""
    mt = cfg.get("model_tools") or {}
    if mt.get("enabled") is not True:
        return ("MODEL_TOOLS_DISABLED",
                "model tool use is disabled in mcp-config.json")
    allowed = mt.get("allowed_tools") or []
    if tool_id not in allowed:
        return ("MODEL_TOOL_NOT_ALLOWED",
                f"{tool_id!r} is not in model_tools.allowed_tools")
    scope = getattr(tool, "scope", None) if tool is not None else None
    if tool is not None and not scope_is_model_authorized(scope):
        return ("MODEL_MUTATION_FORBIDDEN",
                f"scope {scope} is not authorized for model-originated calls")
    return (None, None)


# Bounds
READ_MAX_BYTES = 64 * 1024          # a single file read
LIST_MAX_ENTRIES = 500              # directory listing cap
SEARCH_MAX_MATCHES = 100            # search hit cap
SEARCH_MAX_FILES = 2000             # files scanned per search
SEARCH_MAX_FILE_BYTES = 2 * 1024 * 1024
HASH_MAX_BYTES = 64 * 1024 * 1024   # do not hash gigantic files inline

CONFIG_PATH_ENV = "CC_MCP_CONFIG_PATH"

_SECRET_KEY_HINT = re.compile(
    r"(token|secret|password|passwd|api[_-]?key|apikey|\bkey\b|authorization|"
    r"\bauth\b|credential|cookie|bearer)", re.I)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Config (default DISABLED; probed, never asserted)
# ---------------------------------------------------------------------------

def config_path() -> Path:
    override = os.environ.get(CONFIG_PATH_ENV)
    return Path(override) if override else (cc_config.CONTROL_CENTER_DIR / "mcp-config.json")


def _blank_config() -> dict[str, Any]:
    return {"enabled": False, "allowed_roots": [], "granted_scopes": [],
            "tools": {}, "providers": {},
            "model_tools": {"enabled": False, "allowed_tools": [],
                            "proposable_tools": []}}


def _scope_known(scope: Any) -> bool:
    """Internal scopes are a fixed vocabulary; MCP scopes must match the
    grammar mcp.<name>.<verb> with verb in {read, write} - the ONLY MCP scope
    shape. An unrecognised scope is DROPPED from granted_scopes rather than
    honoured, so a typo or an invented verb fails closed."""
    from adapters import mcp_provider
    return isinstance(scope, str) and (
        scope in KNOWN_SCOPES or mcp_provider.MCP_SCOPE_RE.match(scope) is not None)


def _load_config() -> dict[str, Any]:
    """Read mcp-config.json. A missing or malformed file yields the safe
    default (disabled, nothing granted) - the runtime fails CLOSED.

    Read with utf-8-sig so a valid config carrying an ordinary UTF-8 BOM
    (e.g. written by Windows PowerShell 5.1 `Set-Content -Encoding UTF8`,
    which prefixes EF BB BF) parses identically to a BOM-less one. This is
    ONLY BOM tolerance: malformed JSON, an unreadable file, or a wrong
    top-level type still fall through to the fail-closed default below."""
    try:
        raw = json.loads(config_path().read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError, ValueError):
        return _blank_config()
    if not isinstance(raw, dict):
        return _blank_config()
    cfg = _blank_config()
    cfg["enabled"] = bool(raw.get("enabled", False))
    cfg["allowed_roots"] = [str(r) for r in (raw.get("allowed_roots") or [])
                            if isinstance(r, str)]
    cfg["granted_scopes"] = [s for s in (raw.get("granted_scopes") or [])
                             if _scope_known(s)]
    tools = raw.get("tools") or {}
    cfg["tools"] = {k: {"enabled": bool((v or {}).get("enabled", False))}
                    for k, v in tools.items() if isinstance(k, str)}
    from adapters import mcp_provider
    cfg["providers"] = mcp_provider.parse_providers(raw)
    mt = raw.get("model_tools")
    mt = mt if isinstance(mt, dict) else {}
    raw_prop = mt.get("proposable_tools") or []
    if isinstance(raw_prop, dict):
        proposable = [k for k in raw_prop.keys() if isinstance(k, str)]
    else:
        proposable = [t for t in raw_prop if isinstance(t, str)]
    cfg["model_tools"] = {
        "enabled": mt.get("enabled") is True,
        "allowed_tools": [t for t in (mt.get("allowed_tools") or [])
                          if isinstance(t, str)],
        "proposable_tools": proposable,
    }
    return cfg


def _resolved_roots(cfg: dict[str, Any]) -> list[Path]:
    """Canonically resolve each configured allowed root; drop any that do not
    exist or are not directories (honest absence, never invented)."""
    out: list[Path] = []
    for r in cfg.get("allowed_roots") or []:
        try:
            p = Path(r).resolve(strict=True)
        except OSError:
            continue
        if p.is_dir():
            out.append(p)
    return out


# ---------------------------------------------------------------------------
# Filesystem containment - canonical, symlink-refusing, contained
# ---------------------------------------------------------------------------

class _FsRefusal(Exception):
    def __init__(self, code: str, detail: str):
        super().__init__(detail)
        self.code = code
        self.detail = detail


def _resolve_within_roots(path_str: str, roots: list[Path], *,
                          want: str) -> Path:
    """Resolve `path_str` and prove it is inside one approved root, following
    no symlink at the leaf. `want` is 'dir' or 'file'. Raises _FsRefusal."""
    if not path_str or not isinstance(path_str, str):
        raise _FsRefusal("BAD_PATH", "a non-empty path string is required")
    raw = Path(path_str)
    # refuse an unresolved symlink leaf outright (never follow it)
    if raw.is_symlink():
        raise _FsRefusal("SYMLINK_REFUSED", "symlink paths are never followed")
    try:
        resolved = raw.resolve(strict=True)
    except OSError:
        raise _FsRefusal("NOT_FOUND", f"path does not exist: {path_str}")
    if not any(resolved == r or resolved.is_relative_to(r) for r in roots):
        raise _FsRefusal("OUTSIDE_ROOTS",
                         "path resolves outside every approved root - refused")
    if want == "dir" and not resolved.is_dir():
        raise _FsRefusal("NOT_A_DIR", f"not a directory: {path_str}")
    if want == "file" and not resolved.is_file():
        raise _FsRefusal("NOT_A_FILE", f"not a file: {path_str}")
    return resolved


def _sha256_file(path: Path) -> str | None:
    try:
        if path.stat().st_size > HASH_MAX_BYTES:
            return None
        digest = hashlib.sha256()
        with open(path, "rb") as handle:
            for chunk in iter(lambda: handle.read(1 << 20), b""):
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return None


# ---------------------------------------------------------------------------
# Tool providers - the internal first-pass tools
# ---------------------------------------------------------------------------

class Tool:
    """A registered tool. Subclasses implement `_run`; the runtime handles
    enablement, scope, evidence and bounds around it."""
    id: str = ""
    scope: str = ""
    summary: str = ""
    provider: str = PROVIDER_INTERNAL
    provider_type: str = PROVIDER_TYPE_INTERNAL

    def params_schema(self) -> dict[str, Any]:
        return {}

    def availability(self) -> dict[str, Any]:
        return {"available": True, "reason": None}

    def enabled_in(self, cfg: dict[str, Any]) -> bool:
        return _tool_enabled(cfg, self.id)

    def provider_meta(self) -> dict[str, Any]:
        return {"id": self.provider, "type": self.provider_type}

    def _run(self, args: dict[str, Any], roots: list[Path]) -> dict[str, Any]:
        raise NotImplementedError


class _FsList(Tool):
    id = "filesystem.list"
    scope = SCOPE_FS_READ
    summary = "List files and directories inside an approved root (read-only)."

    def params_schema(self) -> dict[str, Any]:
        return {"path": {"type": "string", "required": False,
                         "help": "a directory inside an approved root; "
                                 "omit to list the approved roots themselves"}}

    def _run(self, args, roots):
        path = args.get("path")
        if not path:
            return {"roots": [str(r) for r in roots],
                    "entries": [], "truncated": False,
                    "provenance": {"roots": [str(r) for r in roots]}}
        d = _resolve_within_roots(str(path), roots, want="dir")
        entries: list[dict[str, Any]] = []
        truncated = False
        try:
            names = sorted(os.listdir(d))
        except OSError as exc:
            raise _FsRefusal("LIST_FAILED", f"cannot list: {exc}")
        for name in names:
            if len(entries) >= LIST_MAX_ENTRIES:
                truncated = True
                break
            full = d / name
            if full.is_symlink():
                entries.append({"name": name, "kind": "symlink",
                                "note": "symlink - not followed"})
                continue
            try:
                st = full.stat()
            except OSError:
                continue
            if full.is_dir():
                entries.append({"name": name, "kind": "dir"})
            else:
                entries.append({"name": name, "kind": "file",
                                "bytes": st.st_size, "mtime": st.st_mtime,
                                "sha256": _sha256_file(full)})
        return {"path": str(d), "entries": entries, "truncated": truncated,
                "provenance": {"resolved_path": str(d)}}


class _FsRead(Tool):
    id = "filesystem.read"
    scope = SCOPE_FS_READ
    summary = "Read one text file inside an approved root (bounded, read-only)."

    def params_schema(self) -> dict[str, Any]:
        return {"path": {"type": "string", "required": True,
                         "help": "a file inside an approved root"}}

    def _run(self, args, roots):
        f = _resolve_within_roots(str(args.get("path") or ""), roots, want="file")
        try:
            raw = f.read_bytes()
        except OSError as exc:
            raise _FsRefusal("READ_FAILED", f"cannot read: {exc}")
        full_sha = hashlib.sha256(raw).hexdigest()
        truncated = len(raw) > READ_MAX_BYTES
        kept = raw[:READ_MAX_BYTES]
        text = kept.decode("utf-8", "replace")
        return {"path": str(f), "text": text,
                "output_truncated": truncated,
                "bytes_total": len(raw), "bytes_returned": len(kept),
                "provenance": {"resolved_path": str(f), "sha256": full_sha}}


class _FsSearch(Tool):
    id = "filesystem.search"
    scope = SCOPE_FS_SEARCH
    summary = "Case-insensitive substring search within approved roots (read-only)."

    def params_schema(self) -> dict[str, Any]:
        return {"query": {"type": "string", "required": True},
                "path": {"type": "string", "required": False,
                         "help": "restrict to a directory inside an approved root"}}

    def _run(self, args, roots):
        query = str(args.get("query") or "")
        if not query.strip():
            raise _FsRefusal("BAD_QUERY", "a non-empty query is required")
        needle = query.lower()
        if args.get("path"):
            scan_roots = [_resolve_within_roots(str(args["path"]), roots, want="dir")]
        else:
            scan_roots = list(roots)
        matches: list[dict[str, Any]] = []
        files_scanned = 0
        truncated = False
        for base in scan_roots:
            for dirpath, dirnames, filenames in os.walk(base, followlinks=False):
                dirnames[:] = [d for d in dirnames
                               if not (Path(dirpath) / d).is_symlink()]
                for fn in sorted(filenames):
                    if files_scanned >= SEARCH_MAX_FILES or len(matches) >= SEARCH_MAX_MATCHES:
                        truncated = True
                        break
                    full = Path(dirpath) / fn
                    if full.is_symlink():
                        continue
                    try:
                        if full.stat().st_size > SEARCH_MAX_FILE_BYTES:
                            continue
                        data = full.read_bytes()
                    except OSError:
                        continue
                    files_scanned += 1
                    text = data.decode("utf-8", "replace")
                    if needle not in text.lower():
                        continue
                    for lineno, line in enumerate(text.splitlines(), 1):
                        if needle in line.lower():
                            matches.append({
                                "path": str(full), "line": lineno,
                                "text": line.strip()[:240]})
                            if len(matches) >= SEARCH_MAX_MATCHES:
                                truncated = True
                                break
                if truncated:
                    break
            if truncated:
                break
        return {"query": query, "matches": matches,
                "files_scanned": files_scanned, "truncated": truncated,
                "provenance": {"roots": [str(r) for r in scan_roots]}}


class _ReinsStatus(Tool):
    id = "reins.status.read"
    scope = SCOPE_REINS_STATUS
    summary = "Read-only normalized fleet/REINS status snapshot (no lifecycle actions)."

    def params_schema(self) -> dict[str, Any]:
        return {}

    def _run(self, args, roots):
        snap = _reins_snapshot()
        return {"nodes": snap, "count": len(snap),
                "provenance": {"source": "cc_config.node_definitions (read-only view)"}}


def _reins_snapshot() -> list[dict[str, Any]]:
    """A bounded, read-only fleet snapshot. Static node definitions only -
    exposes identity/role/endpoint, NO lifecycle or mutation surface."""
    out = []
    try:
        for n in cc_config.node_definitions():
            out.append({
                "id": n.get("id"), "display_name": n.get("display_name"),
                "role": n.get("role"), "backend": n.get("backend"),
                "endpoint": n.get("endpoint"), "enabled": n.get("enabled"),
                "capabilities": (n.get("capabilities") or [])[:16],
            })
    except Exception:
        return []
    return out


_REGISTRY: dict[str, Tool] = {t.id: t for t in (_FsList(), _FsRead(),
                                                _FsSearch(), _ReinsStatus())}


# ---------------------------------------------------------------------------
# MCP provider tools - namespaced mcp.<provider>.<remote tool>; the Tool
# Runtime keeps the authorization boundary, the provider only speaks protocol
# ---------------------------------------------------------------------------

def mcp_tool_id(provider_id: str, remote_tool: str) -> str:
    return f"{MCP_TOOL_PREFIX}{provider_id}.{remote_tool}"


def split_mcp_tool_id(tool_id: str) -> tuple[str, str] | None:
    """'mcp.<provider>.<remote>' -> (provider, remote); None if not MCP-shaped."""
    if not isinstance(tool_id, str) or not tool_id.startswith(MCP_TOOL_PREFIX):
        return None
    rest = tool_id[len(MCP_TOOL_PREFIX):]
    if "." not in rest:
        return None
    provider_id, remote = rest.split(".", 1)
    return (provider_id, remote) if provider_id and remote else None


class _McpRefusal(_FsRefusal):
    """A refusal/error raised by the MCP path (same shape as _FsRefusal so the
    invoke loop handles both identically)."""


class _McpTool(Tool):
    provider_type = "mcp"

    def __init__(self, spec, remote_tool: str, scope: str):
        self.spec = spec
        self.remote_tool = remote_tool
        self.id = mcp_tool_id(spec.id, remote_tool)
        self.scope = scope
        self.provider = spec.id
        disc = self._discovered()
        self.summary = ((disc or {}).get("description")
                        or f"MCP tool {remote_tool} on provider {spec.id}")
        self.last_outcome: dict[str, Any] | None = None

    def _discovered(self) -> dict[str, Any] | None:
        from adapters import mcp_provider
        return mcp_provider.discovered_tool(self.spec.id, self.remote_tool)

    def params_schema(self) -> dict[str, Any]:
        disc = self._discovered()
        return (disc or {}).get("input_schema") or {}

    def enabled_in(self, cfg: dict[str, Any]) -> bool:
        # an MCP tool is "enabled" by being allowlisted on an ENABLED provider
        return self.spec.launchable and self.remote_tool in self.spec.allowed_tools

    def availability(self) -> dict[str, Any]:
        from adapters import mcp_provider
        ok, why = mcp_provider.sdk_available()
        if not ok:
            return {"available": False, "reason": why}
        if self.spec.config_error:
            return {"available": False, "reason": f"provider config error: {self.spec.config_error}"}
        if not self.spec.enabled:
            return {"available": False, "reason": f"provider {self.spec.id} is disabled"}
        disc = self._discovered()
        if disc is None:
            return {"available": False,
                    "reason": "not discovered yet - run provider discovery"}
        if not disc.get("routable", True):
            return {"available": False, "reason": "remote tool name is not routable"}
        return {"available": True, "reason": None}

    def provider_meta(self) -> dict[str, Any]:
        from adapters import mcp_provider
        rec = mcp_provider.load_discovery(self.spec.id) or {}
        return {"id": self.spec.id, "type": "mcp", "transport": self.spec.transport,
                "server_kind": self.spec.server_kind,
                "server": rec.get("server"), "remote_tool": self.remote_tool}

    def _run(self, args, roots):
        from adapters import mcp_provider
        out = mcp_provider.call(self.spec, self.remote_tool, args)
        self.last_outcome = out.as_dict()
        if not out.ok or out.call is None:
            raise _McpRefusal(out.code or "PROVIDER_ERROR",
                              out.detail or "the MCP provider returned no result")
        call = out.call
        structured = call.get("structured")
        provenance = {"provider": self.spec.id, "transport": self.spec.transport,
                      "server": out.server, "remote_tool": self.remote_tool}
        if isinstance(structured, dict) and isinstance(structured.get("provenance"), dict):
            provenance["remote"] = structured.get("provenance")
        result = dict(call)
        result["provenance"] = provenance
        return result


def _mcp_tools(cfg: dict[str, Any]) -> dict[str, Tool]:
    out: dict[str, Tool] = {}
    for spec in (cfg.get("providers") or {}).values():
        for remote, scope in spec.allowed_tools.items():
            t = _McpTool(spec, remote, scope)
            out[t.id] = t
    return out


def _registry(cfg: dict[str, Any]) -> dict[str, Tool]:
    """Internal tools first; MCP tools are namespaced so they can never
    shadow an internal id (mcp.* is reserved for the MCP provider)."""
    reg = dict(_REGISTRY)
    for tid, t in _mcp_tools(cfg).items():
        if tid not in reg:
            reg[tid] = t
    return reg


# ---------------------------------------------------------------------------
# Public surface
# ---------------------------------------------------------------------------

def _tool_enabled(cfg: dict[str, Any], tool_id: str) -> bool:
    entry = (cfg.get("tools") or {}).get(tool_id)
    # a tool is callable only if explicitly enabled in config
    return bool(entry and entry.get("enabled"))


def _tool_public(cfg: dict[str, Any], t: Tool) -> dict[str, Any]:
    av = t.availability()
    enabled = t.enabled_in(cfg)
    granted = t.scope in cfg.get("granted_scopes", [])
    row = {
        "id": t.id, "provider": t.provider, "provider_type": t.provider_type,
        "scope": t.scope, "summary": t.summary, "params_schema": t.params_schema(),
        "enabled": enabled, "scope_granted": granted,
        "available": bool(av.get("available")),
        "availability_reason": av.get("reason"),
        "callable": bool(cfg["enabled"] and enabled and granted and av.get("available")),
    }
    if isinstance(t, _McpTool):
        row["remote_tool"] = t.remote_tool
        row["discovered"] = t._discovered() is not None
    return row


def provider_state(spec) -> dict[str, Any]:
    """Secret-free view of one MCP provider: config + last discovery."""
    from adapters import mcp_provider
    cfg = _load_config()
    rec = mcp_provider.load_discovery(spec.id)
    sdk_ok, sdk_why = mcp_provider.sdk_available()
    if spec.config_error:
        state = "config-error"
    elif not sdk_ok:
        state = "sdk-unavailable"
    elif not spec.enabled:
        state = "disabled"
    elif rec is None:
        state = "not-discovered"
    elif rec.get("ok"):
        state = "discovered"
    else:
        state = "discovery-failed"
    discovered = (rec or {}).get("tools") or []
    body = spec.public()
    body.update({
        "connection_state": state,
        "runtime_enabled": cfg["enabled"],
        "sdk_available": sdk_ok, "sdk_reason": sdk_why,
        "sdk_version": mcp_provider.sdk_version(),
        "server": (rec or {}).get("server"),
        "last_discovery_at": (rec or {}).get("at"),
        "last_discovery_ok": (rec or {}).get("ok"),
        "last_discovery_code": (rec or {}).get("code"),
        "last_discovery_detail": (rec or {}).get("detail"),
        "discovered_tool_count": len(discovered),
        "discovered_tools": discovered,
        "tools": [_tool_public(cfg, t) for t in _mcp_tools(cfg).values()
                  if t.provider == spec.id],
    })
    return body


def public_state() -> dict[str, Any]:
    """Everything the UI needs, computed live. No secrets. Never launches a
    server process (discovery is an explicit operator action)."""
    from adapters import mcp_provider
    cfg = _load_config()
    roots = _resolved_roots(cfg)
    reg = _registry(cfg)
    tools = [_tool_public(cfg, t) for t in reg.values()]
    providers: list[dict[str, Any]] = [{
        "id": PROVIDER_INTERNAL, "type": PROVIDER_TYPE_INTERNAL, "kind": "internal",
        "enabled": True, "connection_state": "in-process",
        "transport": None, "server": None,
        "discovered_tool_count": len(_REGISTRY),
        "note": "AI NATION internal tool runtime (in-process, read-only)"}]
    for spec in (cfg.get("providers") or {}).values():
        ps = provider_state(spec)
        ps.pop("discovered_tools", None)
        ps.pop("tools", None)
        ps["kind"] = "mcp"
        providers.append(ps)
    sdk_ok, sdk_why = mcp_provider.sdk_available()
    return {
        "enabled": cfg["enabled"],
        "providers": providers,
        "granted_scopes": cfg.get("granted_scopes", []),
        "known_scopes": list(KNOWN_SCOPES),
        "mcp_scope_shape": "mcp.<name>.read | mcp.<name>.write",
        "allowed_roots": [str(r) for r in roots],
        "allowed_roots_configured": cfg.get("allowed_roots", []),
        "mcp_sdk": {"available": sdk_ok, "reason": sdk_why,
                    "version": mcp_provider.sdk_version(),
                    "requirement": mcp_provider.SDK_REQUIREMENT},
        "model_tools": {"enabled": bool(cfg.get("model_tools", {}).get("enabled")),
                        "allowed_tools": list(cfg.get("model_tools", {}).get("allowed_tools") or []),
                        "proposable_tools": list(cfg.get("model_tools", {}).get("proposable_tools") or [])},
        "tools": tools,
        "recent_activity": recent_activity(limit=20),
    }


def list_tools() -> list[dict[str, Any]]:
    return public_state()["tools"]


def list_providers() -> list[dict[str, Any]]:
    return public_state()["providers"]


def get_provider(provider_id: str) -> dict[str, Any] | None:
    from adapters import mcp_provider
    if provider_id == PROVIDER_INTERNAL:
        return next(p for p in list_providers() if p["id"] == PROVIDER_INTERNAL)
    spec = (_load_config().get("providers") or {}).get(provider_id)
    return provider_state(spec) if spec is not None else None


def discover_provider(provider_id: str,
                      requester: dict[str, Any] | None = None) -> dict[str, Any]:
    """Explicit operator action: launch the provider's server ONCE, perform
    initialize + tools/list + shutdown, persist the secret-free discovery
    record. Gated like everything else: runtime enabled AND provider enabled,
    otherwise refused BEFORE any process starts."""
    from adapters import mcp_provider
    cfg = _load_config()
    req = _normalize_requester(requester)
    spec = (cfg.get("providers") or {}).get(provider_id)
    if spec is None:
        return {"ok": False, "code": "UNKNOWN_PROVIDER",
                "detail": f"no MCP provider {provider_id!r}"}
    if not cfg["enabled"]:
        return {"ok": False, "code": "RUNTIME_DISABLED",
                "detail": "the tool runtime is disabled in mcp-config.json",
                "provider": provider_state(spec)}
    if spec.config_error:
        return {"ok": False, "code": "PROVIDER_CONFIG_ERROR", "detail": spec.config_error,
                "provider": provider_state(spec)}
    if not spec.enabled:
        return {"ok": False, "code": "PROVIDER_DISABLED",
                "detail": f"provider {provider_id} is not enabled in mcp-config.json",
                "provider": provider_state(spec)}
    if req["kind"] not in ("operator", "api"):
        return {"ok": False, "code": "DISCOVERY_NOT_PERMITTED",
                "detail": "only an operator/API requester may run discovery",
                "provider": provider_state(spec)}
    out = mcp_provider.discover(spec)
    rec = mcp_provider.save_discovery(spec, out)
    return {"ok": out.ok, "code": out.code, "detail": out.detail,
            "discovery": rec, "provider": provider_state(spec)}


def _sanitize_value(value: Any) -> Any:
    """Recursively sanitize a single value for public/persist views.

    Secret-bearing strings are redacted on the COMPLETE value before any
    length bound, so nested JSON secrets are not split by truncation.
    """
    if isinstance(value, dict):
        return _sanitize_args(value)
    if isinstance(value, list):
        return [_sanitize_value(v) for v in value[:64]]
    if isinstance(value, str):
        redacted = _redact_secret_text(value)
        return redacted[:512] + ("..." if len(redacted) > 512 else "")
    return value


def _sanitize_args(args: dict[str, Any]) -> dict[str, Any]:
    """Redact secret-like argument values recursively; never persist a secret.

    Values are also length-bounded so a huge arg cannot bloat evidence.
    Nested objects (e.g. payload.password) are walked the same way as top-level
    keys. Raw execution args stay separate in memory for dispatch.
    """
    out: dict[str, Any] = {}
    for k, v in (args or {}).items():
        if _SECRET_KEY_HINT.search(str(k)):
            out[k] = "***redacted***"
        else:
            out[k] = _sanitize_value(v)
    return out


_SECRET_JSON_VALUE_RE = re.compile(
    r'(?i)("(?:token|secret|password|passwd|api[_-]?key|apikey|authorization|'
    r'bearer|credential|cookie)"\s*:\s*)"(?:\\.|[^"\\])*"'
)


def _redact_secret_text(text: str | None) -> str:
    """Bounded redaction of secret-bearing error/trace text before public/persist.

    Covers password=value shapes (mcp_provider) and JSON "api_key":"..." shapes
    that appear in model reply heads. Never expands beyond the given string.
    """
    if not text:
        return ""
    try:
        from adapters import mcp_provider
        text = mcp_provider._redact(str(text))
    except Exception:
        text = str(text)
    text = _SECRET_JSON_VALUE_RE.sub(r'\1"***redacted***"', text)
    return text


def _normalize_requester(requester: dict[str, Any] | None) -> dict[str, Any]:
    r = requester or {}
    kind = str(r.get("kind") or "api")
    if kind not in REQUESTER_KINDS:
        kind = "api"
    return {"kind": kind,
            "model_id": r.get("model_id"),
            "job_id": r.get("job_id")}


def record_refusal_audit(
        tool_id: str, *, code: str, detail: str,
        args: dict[str, Any] | None = None,
        requester: dict[str, Any] | None = None,
        scope: str | None = None) -> dict[str, Any]:
    """Observational refusal / audit evidence ONLY.

    Never launches a provider, never calls a bridge, never dispatches a tool.
    Used by the model seam (and any caller) when a request is refused before
    the executable invoke path. Operator authority is irrelevant here: this
    path cannot execute regardless of runtime/provider/scope grants.
    """
    inv_id = "tinv_" + uuid.uuid4().hex[:12]
    args = args if isinstance(args, dict) else {}
    req = _normalize_requester(requester)
    provider_meta: dict[str, Any] = {"id": None, "type": None}
    resolved_scope = scope
    try:
        cfg = _load_config()
        tool = _registry(cfg).get(tool_id)
        if tool is not None:
            try:
                provider_meta = tool.provider_meta()
            except Exception:
                provider_meta = {"id": getattr(tool, "provider", None),
                                 "type": getattr(tool, "provider_type", None)}
            if resolved_scope is None:
                resolved_scope = getattr(tool, "scope", None)
    except Exception:
        pass
    record = {
        "kind": "tool-invocation", "schema_version": 2,
        "invocation_id": inv_id, "at": _now(),
        "tool_id": tool_id, "scope": resolved_scope,
        "provider": provider_meta,
        "requester": req, "args": _sanitize_args(args),
        "status": "refused", "code": code, "detail": detail,
        "latency_ms": 0, "provenance": None, "result_meta": None,
        "truncated": None, "observational": True,
    }
    _persist_evidence(record)
    out = {"ok": False, "invocation_id": inv_id, "status": "refused",
           "tool_id": tool_id, "provider": provider_meta,
           "code": code, "detail": detail, "observational": True}
    return out


def invoke(tool_id: str, args: dict[str, Any] | None = None,
           requester: dict[str, Any] | None = None) -> dict[str, Any]:
    """The single model-agnostic entry point. Returns a public result dict:
    {ok, code?, detail?, invocation_id, result?, provenance?, truncated?}.
    Writes an evidence record for BOTH success and every refusal.

    When requester.kind == "model", live model authority is re-checked here
    immediately before dispatch (model_tools enabled, allowlist, read-only
    scope). Operator/API paths are unchanged. Do not use this function to
    record a pre-dispatch model refusal - use record_refusal_audit instead.
    """
    inv_id = "tinv_" + uuid.uuid4().hex[:12]
    args = args if isinstance(args, dict) else {}
    req = _normalize_requester(requester)
    cfg = _load_config()
    started = datetime.now(timezone.utc)
    provider_meta: dict[str, Any] = {"id": None, "type": None}
    mcp_meta: dict[str, Any] | None = None

    def finish(status: str, *, code: str | None = None, detail: str | None = None,
               result: dict[str, Any] | None = None,
               provenance: dict[str, Any] | None = None,
               truncated: bool | None = None,
               scope: str | None = None) -> dict[str, Any]:
        latency_ms = int((datetime.now(timezone.utc) - started).total_seconds() * 1000)
        # Sanitize BEFORE first persistence / model-visible boundary.
        safe_detail = _redact_secret_text(detail) if detail else detail
        record = {
            "kind": "tool-invocation", "schema_version": 2,
            "invocation_id": inv_id, "at": _now(),
            "tool_id": tool_id, "scope": scope,
            "provider": provider_meta,
            "requester": req, "args": _sanitize_args(args),
            "status": status, "code": code, "detail": safe_detail,
            "latency_ms": latency_ms,
            "provenance": provenance,
            "result_meta": _result_meta(result),
            "truncated": truncated,
        }
        if mcp_meta is not None:
            record["mcp"] = mcp_meta
        _persist_evidence(record)
        out = {"ok": status == "ok", "invocation_id": inv_id, "status": status,
               "tool_id": tool_id, "provider": provider_meta}
        if code:
            out["code"] = code
        if safe_detail:
            out["detail"] = safe_detail
        if result is not None:
            out["result"] = result
        if provenance is not None:
            out["provenance"] = provenance
        if truncated is not None:
            out["truncated"] = truncated
        return out

    reg = _registry(cfg)
    tool = reg.get(tool_id)
    if tool is None:
        parts = split_mcp_tool_id(tool_id)
        if parts and parts[0] in (cfg.get("providers") or {}):
            spec = cfg["providers"][parts[0]]
            provider_meta = {"id": spec.id, "type": "mcp", "transport": spec.transport,
                             "remote_tool": parts[1]}
            return finish("refused", code="TOOL_NOT_ALLOWED",
                          detail=f"{parts[1]!r} is not allowlisted for MCP provider "
                                 f"{parts[0]!r}")
        return finish("refused", code="UNKNOWN_TOOL",
                      detail=f"no tool {tool_id!r}")
    provider_meta = tool.provider_meta()
    if not cfg["enabled"]:
        return finish("refused", code="RUNTIME_DISABLED",
                      detail="the tool runtime is disabled in mcp-config.json",
                      scope=tool.scope)
    if isinstance(tool, _McpTool):
        if tool.spec.config_error:
            return finish("refused", code="PROVIDER_CONFIG_ERROR",
                          detail=tool.spec.config_error, scope=tool.scope)
        if not tool.spec.enabled:
            return finish("refused", code="PROVIDER_DISABLED",
                          detail=f"MCP provider {tool.spec.id} is not enabled in "
                                 "mcp-config.json", scope=tool.scope)
    if not tool.enabled_in(cfg):
        return finish("refused", code="TOOL_DISABLED",
                      detail=f"{tool_id} is not enabled in mcp-config.json",
                      scope=tool.scope)
    if tool.scope not in cfg.get("granted_scopes", []):
        return finish("refused", code="SCOPE_NOT_GRANTED",
                      detail=f"scope {tool.scope} is not granted",
                      scope=tool.scope)
    av = tool.availability()
    if not av.get("available"):
        return finish("refused", code="TOOL_UNAVAILABLE",
                      detail=av.get("reason"), scope=tool.scope)
    if not _args_within_bounds(args):
        return finish("refused", code="ARGS_OUT_OF_BOUNDS",
                      detail="arguments exceed the runtime's size/shape bounds",
                      scope=tool.scope)

    roots = _resolved_roots(cfg)
    if tool.scope in (SCOPE_FS_READ, SCOPE_FS_SEARCH) and not roots:
        return finish("refused", code="NO_ALLOWED_ROOTS",
                      detail="no approved root is configured for filesystem access",
                      scope=tool.scope)
    # Model authority is re-checked at execution time (not from a stale
    # offered snapshot). Operator/API/worker/superbrain paths are unchanged.
    if req["kind"] == "model":
        m_code, m_detail = _check_model_authority(tool_id, tool, cfg)
        if m_code:
            return finish("refused", code=m_code, detail=m_detail, scope=tool.scope)
    # Authoritative action dispatch seam: re-load config and revalidate binding
    # + proposal permission immediately before provider call. Commit-to-dispatch
    # point is tool._run / mcp_provider.call below; revocation/retarget before
    # this recheck prevents execution.
    job_id = req.get("job_id") or ""
    if isinstance(job_id, str) and job_id.startswith("action:"):
        from adapters import action_proposals as _ap
        # Fresh config at the dispatch boundary (not a stale pre-invoke snapshot).
        cfg = _load_config()
        roots = _resolved_roots(cfg)
        reg = _registry(cfg)
        tool = reg.get(tool_id) or tool
        if isinstance(tool, _McpTool):
            provider_meta = tool.provider_meta()
        action_id = job_id[len("action:"):]
        r_code, r_detail = _ap.revalidate_authorized_dispatch(action_id, cfg)
        if r_code:
            return finish("refused", code=r_code, detail=r_detail,
                          scope=getattr(tool, "scope", None))
        if not cfg.get("enabled"):
            return finish("refused", code="RUNTIME_DISABLED",
                          detail="the tool runtime is disabled in mcp-config.json",
                          scope=getattr(tool, "scope", None))
    try:
        result = tool._run(args, roots)
    except _McpRefusal as exc:
        mcp_meta = _mcp_evidence(tool)
        status = "refused" if exc.code in _MCP_REFUSAL_CODES else "error"
        return finish(status, code=exc.code, detail=exc.detail, scope=tool.scope)
    except _FsRefusal as exc:
        return finish("refused", code=exc.code, detail=exc.detail, scope=tool.scope)
    except Exception as exc:  # a tool bug is data, not a crash
        if isinstance(tool, _McpTool):
            mcp_meta = _mcp_evidence(tool)
        return finish("error", code="TOOL_ERROR",
                      detail=f"{type(exc).__name__}: {exc}", scope=tool.scope)
    if isinstance(tool, _McpTool):
        mcp_meta = _mcp_evidence(tool)
    provenance = result.pop("provenance", None) if isinstance(result, dict) else None
    truncated = bool(result.get("truncated") or result.get("output_truncated")) \
        if isinstance(result, dict) else False
    if isinstance(tool, _McpTool) and isinstance(result, dict) and result.get("is_error"):
        # the remote server refused/failed the call: honest status, bounded detail
        return finish("error", code="REMOTE_TOOL_ERROR",
                      detail=(result.get("text") or "remote tool error")[:400],
                      result=result, provenance=provenance, truncated=truncated,
                      scope=tool.scope)
    return finish("ok", result=result, provenance=provenance,
                  truncated=truncated, scope=tool.scope)


# refusals the MCP provider can produce BEFORE/WITHOUT running the remote tool
_MCP_REFUSAL_CODES = frozenset({"TOOL_NOT_ALLOWED", "PROVIDER_CONFIG_ERROR",
                                "SDK_UNAVAILABLE", "REMOTE_TOOL_MISSING"})

ARGS_MAX_BYTES = 16 * 1024
ARGS_MAX_KEYS = 32


def _args_within_bounds(args: dict[str, Any]) -> bool:
    if len(args) > ARGS_MAX_KEYS:
        return False
    try:
        return len(json.dumps(args, default=str)) <= ARGS_MAX_BYTES
    except (TypeError, ValueError):
        return False


def _mcp_evidence(tool: "_McpTool") -> dict[str, Any]:
    """Bounded, secret-free MCP facts for the evidence record: server identity,
    transport, pid ownership, exit code, latency, and a redacted stderr tail
    on failure. Never the payload, never the environment."""
    o = tool.last_outcome or {}
    d = {
        "provider_id": tool.spec.id, "provider_type": "mcp",
        "transport": tool.spec.transport, "server_kind": tool.spec.server_kind,
        "server": o.get("server"), "remote_tool": tool.remote_tool,
        "pid": o.get("pid"), "exit_code": o.get("exit_code"),
        "latency_ms": o.get("latency_ms"), "code": o.get("code"),
    }
    if o.get("stderr_tail"):
        d["stderr_tail"] = str(o["stderr_tail"])[:512]
    return d


# ---------------------------------------------------------------------------
# Evidence - bounded, secret-safe, success AND refusal
# ---------------------------------------------------------------------------

def _result_meta(result: dict[str, Any] | None) -> dict[str, Any] | None:
    """Bounded metadata about a result - never the full payload, never secrets."""
    if not isinstance(result, dict):
        return None
    meta: dict[str, Any] = {}
    for k in ("path", "query", "count", "files_scanned", "bytes_total",
              "bytes_returned"):
        if k in result:
            meta[k] = result[k]
    if isinstance(result.get("entries"), list):
        meta["entries"] = len(result["entries"])
    if isinstance(result.get("matches"), list):
        meta["matches"] = len(result["matches"])
    if isinstance(result.get("nodes"), list):
        meta["nodes"] = len(result["nodes"])
    for k in ("remote_tool", "is_error", "content_blocks", "structured_dropped",
              "content_bytes_total", "content_bytes_returned"):
        if k in result:
            meta[k] = result[k]
    return meta


def evidence_dir() -> Path:
    return cc_config.RUNS_DIR / "mcp"


def _persist_evidence(record: dict[str, Any]) -> None:
    try:
        base = evidence_dir()
        base.mkdir(parents=True, exist_ok=True)
        path = base / f"{record['invocation_id']}.json"
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(record, indent=2, ensure_ascii=False,
                                  default=str), encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass  # evidence failure must never break the caller


def recent_activity(limit: int = 20) -> list[dict[str, Any]]:
    base = evidence_dir()
    if not base.exists():
        return []
    out = []
    try:
        files = sorted(base.glob("tinv_*.json"),
                       key=lambda p: p.stat().st_mtime, reverse=True)[:limit]
    except OSError:
        return []
    for p in files:
        try:
            rec = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError, ValueError):
            continue
        prov = rec.get("provider") or {}
        mcp = rec.get("mcp") or {}
        out.append({"invocation_id": rec.get("invocation_id"),
                    "at": rec.get("at"), "tool_id": rec.get("tool_id"),
                    "scope": rec.get("scope"),
                    "provider": prov.get("id"),
                    "provider_type": prov.get("type"),
                    "server": ((mcp.get("server") or prov.get("server") or {})
                               .get("name")),
                    "remote_tool": mcp.get("remote_tool") or prov.get("remote_tool"),
                    "requester": rec.get("requester"),
                    "status": rec.get("status"), "code": rec.get("code"),
                    "latency_ms": rec.get("latency_ms"),
                    "result_meta": rec.get("result_meta"),
                    "truncated": rec.get("truncated")})
    return out


def get_invocation(inv_id: str) -> dict[str, Any] | None:
    try:
        return json.loads((evidence_dir() / f"{inv_id}.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError):
        return None
