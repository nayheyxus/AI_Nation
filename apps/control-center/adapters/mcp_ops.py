"""MCP operator operations - a NARROW policy surface over mcp-config.json.

MCP Phase 5C. Phases 1-5B proved the MCP system works; operating it still meant
hand-editing JSON or running PowerShell. This module makes the routine
lifecycle available from the Control Center - and nothing else.

    enable runtime -> enable provider -> grant READ -> discover
      -> allow read tools for the model -> enable model tools
      -> ask AI NATION normally
    ...and afterwards: MCP OFF

WHAT THIS IS NOT
    It is not a configuration editor. Every operation names something that
    ALREADY EXISTS in validated configuration or discovery state and flips one
    documented field. There is no way, through any function here, to introduce
    a provider, a tool, a scope, an executable, an argv, a cwd or an
    environment variable. That is enforced structurally, not by convention:
    `_assert_only_permitted_changed()` diffs the whole document before and
    after and refuses anything the operation did not declare it would touch.

WHY THE RAW DOCUMENT, NOT THE PARSED ONE
    `tool_runtime._load_config()` NORMALISES: it returns a fixed shape and
    drops keys it does not model, `allowed_executables` among them. Round
    -tripping a config through it would silently delete the allowlist that
    stops a provider naming an arbitrary interpreter. So every mutation here
    loads the RAW json, changes one field, and validates the result with the
    production parser before it is allowed near the real file.

VALIDATION IS THE PRODUCTION PARSER
    There is exactly one validator in this system and this module does not add
    a second: the candidate document is run through
    `mcp_provider.parse_providers()` and `tool_runtime._scope_known()` - the
    same code the runtime uses on every call - and a document that would leave
    any ENABLED provider in a config_error state is refused before it is
    written.

CONCURRENCY AND ATOMICITY
    A module `_lock` serialises read-modify-write, so two operator toggles
    cannot clobber each other. The file is never edited in place: the new
    document is written to a `.tmp` sibling and `Path.replace()`d over the
    original, which is atomic on Windows and POSIX alike. A failed validation
    never reaches the write, so the original bytes survive untouched.

    The lock is in-process, matching every other adapter in this tree. An
    out-of-band editor (a person with an editor, an acceptance harness) is not
    excluded - but because `_load_config()` is uncached, such an edit is simply
    picked up on the next read rather than silently overwritten from a stale
    cache. `expected_version` gives a caller optimistic concurrency when it
    wants it.

WHAT IS DELIBERATELY STILL IMPOSSIBLE
    Model write access. `set_model_tool_allowed()` refuses a write-scoped tool
    id outright, and even if that guard were removed,
    `model_tools.offered_tools()` filters the verb structurally. Two
    independent gates, as in Phase 5A/5B - and Phase 5C adds no way to disable
    either.
"""

from __future__ import annotations

import copy
import hashlib
import json
import threading
from pathlib import Path
from typing import Any, Callable

import cc_config
from adapters import audit, mcp_provider, model_tools, tool_runtime

_lock = threading.RLock()

BACKUP_KEEP = 10                  # bounded; older policy backups are pruned
BACKUP_SUFFIX = ".bak-ops-"       # matches the repo's existing *.bak-* ignore
SUBSYSTEM = "MCP"

# Operations this module offers. Anything not on this list does not exist.
OPERATIONS = (
    "runtime.enable", "runtime.disable",
    "provider.enable", "provider.disable",
    "scope.grant", "scope.revoke",
    "model_tools.enable", "model_tools.disable",
    "model_tool.allow", "model_tool.remove",
    "model_tool.propose_allow", "model_tool.propose_remove",
    "mcp.off",
)

class OpRefusal(Exception):
    """A refused operation. Carries a stable code; the route reports it as
    200 + ok=false, matching the discovery route's convention so the UI can
    show WHY rather than getting an opaque 4xx."""

    def __init__(self, code: str, detail: str = ""):
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code
        self.detail = detail


# ---------------------------------------------------------------------------
# Raw document access
# ---------------------------------------------------------------------------

def config_path() -> Path:
    """The same file the runtime reads - including the env override, so tests
    and harnesses cannot accidentally mutate the real config."""
    return tool_runtime.config_path()


def _read_raw() -> tuple[dict[str, Any], bytes]:
    """The RAW document and its exact bytes. utf-8-sig to match the reader,
    which tolerates a BOM written by PowerShell 5.1."""
    path = config_path()
    try:
        data = path.read_bytes()
    except OSError as exc:
        raise OpRefusal("CONFIG_UNREADABLE", f"cannot read the MCP config: {exc}")
    try:
        raw = json.loads(data.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        raise OpRefusal("CONFIG_MALFORMED",
                        f"the MCP config on disk is not valid JSON: {exc}")
    if not isinstance(raw, dict):
        raise OpRefusal("CONFIG_MALFORMED", "the MCP config is not an object")
    return raw, data


def config_version() -> str:
    """A cheap content fingerprint, for optimistic concurrency. Not a secret
    and not derived from one - it is a hash of a file the operator owns."""
    try:
        return hashlib.sha256(config_path().read_bytes()).hexdigest()[:16]
    except OSError:
        return ""


# ---------------------------------------------------------------------------
# Structural guard: only the declared paths may differ
# ---------------------------------------------------------------------------

def _diff_paths(before: Any, after: Any, prefix: tuple = ()) -> list[tuple]:
    """Every path at which two documents differ, deepest-meaningful-first."""
    if isinstance(before, dict) and isinstance(after, dict):
        out: list[tuple] = []
        for key in sorted(set(before) | set(after)):
            if key not in before or key not in after:
                out.append(prefix + (key,))
                continue
            out += _diff_paths(before[key], after[key], prefix + (key,))
        return out
    return [] if before == after else [prefix]


def _assert_only_permitted_changed(before: dict[str, Any], after: dict[str, Any],
                                   permitted: set[tuple]) -> list[tuple]:
    """The structural heart of this module.

    An operation declares the paths it intends to touch; anything else that
    moved is a bug or an attack, and the candidate is refused before it can be
    written. This is why no function here needs to individually promise it
    will not invent a provider or rewrite an executable."""
    changed = _diff_paths(before, after)
    unexpected = [p for p in changed if p not in permitted]
    if unexpected:
        raise OpRefusal(
            "UNPERMITTED_CHANGE",
            "the operation would change " +
            ", ".join(".".join(str(s) for s in p) for p in unexpected[:5]))
    return changed


# ---------------------------------------------------------------------------
# Validation - the PRODUCTION parser, never a second implementation
# ---------------------------------------------------------------------------

def _validate_candidate(candidate: dict[str, Any]) -> None:
    """Run the candidate through the same code the runtime uses. A document
    that would leave an ENABLED provider broken is refused here rather than
    discovered at invocation time."""
    if not isinstance(candidate.get("providers"), dict):
        raise OpRefusal("CONFIG_INVALID", "providers must be an object")
    specs = mcp_provider.parse_providers(candidate)
    for pid, spec in specs.items():
        # Compare the OPERATOR'S INTENT (the raw `enabled` flag) against the
        # parser's verdict, not the parsed spec's `enabled` - parse_providers()
        # forces enabled=False on a config error, so `spec.enabled and
        # spec.config_error` can never be true and would silently pass a
        # request to enable a broken provider.
        wants_enabled = bool((candidate["providers"].get(pid) or {}).get("enabled"))
        if wants_enabled and spec.config_error:
            raise OpRefusal("PROVIDER_CONFIG_ERROR",
                            f"provider {pid} cannot be enabled: "
                            f"{spec.config_error}")
    for scope in (candidate.get("granted_scopes") or []):
        if not tool_runtime._scope_known(scope):          # noqa: SLF001
            raise OpRefusal("UNKNOWN_SCOPE",
                            f"scope {scope!r} is outside the runtime grammar")
    mt = candidate.get("model_tools")
    if not isinstance(mt, dict) or not isinstance(mt.get("allowed_tools"), list):
        raise OpRefusal("CONFIG_INVALID", "model_tools.allowed_tools must be a list")
    prop = mt.get("proposable_tools", [])
    if prop is None:
        prop = []
    if not isinstance(prop, (list, dict)):
        raise OpRefusal("CONFIG_INVALID",
                        "model_tools.proposable_tools must be a list or object")
    if not isinstance(candidate.get("enabled"), bool):
        raise OpRefusal("CONFIG_INVALID", "enabled must be boolean")


# ---------------------------------------------------------------------------
# Persistence - atomic, bounded backup, original bytes safe on failure
# ---------------------------------------------------------------------------

def _prune_backups(path: Path) -> None:
    try:
        backups = sorted(path.parent.glob(path.name + BACKUP_SUFFIX + "*"))
        for old in backups[:-BACKUP_KEEP]:
            old.unlink(missing_ok=True)
    except OSError:
        pass          # a pruning failure must not fail the operation


def _persist(candidate: dict[str, Any], original: bytes, stamp: str) -> None:
    """Write the candidate atomically, keeping a bounded previous version.

    Order matters: the backup is written BEFORE the replace, so a crash
    between the two leaves both the original file and a copy of it. The
    temporary file carries the config's own suffix plus `.tmp` (never
    with_suffix('.tmp'), which would replace the extension and could collide
    between two files sharing a stem)."""
    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    backup = path.parent / (path.name + BACKUP_SUFFIX + stamp)
    try:
        backup.write_bytes(original)
    except OSError as exc:
        raise OpRefusal("BACKUP_FAILED", f"could not write a rollback copy: {exc}")
    temp = path.with_suffix(path.suffix + ".tmp")
    try:
        temp.write_text(json.dumps(candidate, indent=2, ensure_ascii=False) + "\n",
                        encoding="utf-8")
        temp.replace(path)                       # atomic on Windows and POSIX
    except OSError as exc:
        temp.unlink(missing_ok=True)
        raise OpRefusal("WRITE_FAILED",
                        f"could not replace the MCP config: {exc}; the original "
                        f"is untouched and a copy is at {backup.name}")
    _prune_backups(path)


# ---------------------------------------------------------------------------
# The one mutation seam
# ---------------------------------------------------------------------------

def _now_stamp() -> str:
    """UTC second plus a short random tail.

    The seconds alone are not enough: several operations in one lifecycle land
    inside the same second, and a colliding name would silently overwrite the
    rollback copy of the change before it - which is exactly the copy you want
    when two toggles in a row went wrong."""
    import uuid
    from datetime import datetime, timezone
    return (datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            + "-" + uuid.uuid4().hex[:6])


def _apply(operation: str, target: str | None, permitted: set[tuple],
           mutate: Callable[[dict[str, Any]], tuple[Any, Any]],
           requester: dict[str, Any] | None = None,
           expected_version: str | None = None) -> dict[str, Any]:
    """Read -> mutate one thing -> guard -> validate -> atomically write.

    Returns the operation record INCLUDING the authoritative fresh runtime
    state, so a caller never has to guess whether its POST took effect."""
    if operation not in OPERATIONS:
        raise OpRefusal("UNKNOWN_OPERATION", f"no operation {operation!r}")
    kind = str((requester or {}).get("kind") or "operator")
    with _lock:
        raw, original = _read_raw()
        if expected_version and expected_version != config_version():
            raise OpRefusal("VERSION_CONFLICT",
                            "the MCP config changed since it was read; "
                            "reload and retry")
        candidate = copy.deepcopy(raw)
        previous, resulting = mutate(candidate)
        changed = _assert_only_permitted_changed(raw, candidate, permitted)
        if not changed:
            record = {"ok": True, "operation": operation, "target": target,
                      "previous": previous, "resulting": resulting,
                      "changed": False, "detail": "already in the requested state"}
            _audit(operation, target, previous, resulting, "SUCCESS",
                   "no change", kind)
            record["state"] = tool_runtime.public_state()
            record["version"] = config_version()
            return record
        _validate_candidate(candidate)
        _persist(candidate, original, _now_stamp())
    _audit(operation, target, previous, resulting, "SUCCESS", None, kind)
    return {"ok": True, "operation": operation, "target": target,
            "previous": previous, "resulting": resulting, "changed": True,
            "state": tool_runtime.public_state(), "version": config_version()}


def _audit(operation: str, target: str | None, previous: Any, resulting: Any,
           outcome: str, reason: str | None, requester_kind: str) -> None:
    """Reuse the Control Center's existing audit trail. No second subsystem.

    `audit.record()` builds from a closed field allowlist, so nothing this
    module passes can widen what is written - and nothing here passes an
    executable, an argv, an env or a config payload in any case."""
    audit.record(subsystem=SUBSYSTEM, node="X1", action=operation, target=target,
                 previous_state=previous, resulting_state=resulting,
                 outcome=outcome, reason=reason, actor=requester_kind)


def _refuse(operation: str, target: str | None, exc: OpRefusal,
            requester: dict[str, Any] | None = None) -> dict[str, Any]:
    """A refusal is recorded exactly like a success - the Phase 1 rule."""
    kind = str((requester or {}).get("kind") or "operator")
    _audit(operation, target, None, None, "REFUSED", exc.code, kind)
    return {"ok": False, "operation": operation, "target": target,
            "code": exc.code, "detail": exc.detail,
            "state": tool_runtime.public_state(), "version": config_version()}


def run(operation: str, target: str | None = None, *,
        enabled: bool | None = None, scope: str | None = None,
        tool_id: str | None = None,
        requester: dict[str, Any] | None = None,
        expected_version: str | None = None) -> dict[str, Any]:
    """The single entry point. Never raises for a policy refusal - it returns
    ok=false with a code, so the UI can explain rather than guess.

    Caller-supplied requester.kind is authorization, not merely an audit label:
    model-origin callers are refused at this core entry point for every
    operator configuration mutation (including proposal membership changes).
    """
    kind = str((requester or {}).get("kind") or "operator")
    if kind == "model":
        return _refuse(operation, target or tool_id,
                       OpRefusal("OPERATOR_REQUIRED",
                                 "model callers cannot mutate MCP operator "
                                 "configuration"),
                       requester)
    try:
        return _dispatch(operation, target, enabled=enabled, scope=scope,
                         tool_id=tool_id, requester=requester,
                         expected_version=expected_version)
    except OpRefusal as exc:
        return _refuse(operation, target, exc, requester)


def _dispatch(operation: str, target: str | None, *, enabled: bool | None,
              scope: str | None, tool_id: str | None,
              requester: dict[str, Any] | None,
              expected_version: str | None) -> dict[str, Any]:
    common = {"requester": requester, "expected_version": expected_version}

    if operation in ("runtime.enable", "runtime.disable"):
        want = operation.endswith(".enable")
        def mutate(cfg):
            before = bool(cfg.get("enabled"))
            cfg["enabled"] = want
            return before, want
        return _apply(operation, None, {("enabled",)}, mutate, **common)

    if operation in ("provider.enable", "provider.disable"):
        want = operation.endswith(".enable")
        pid = _require_existing_provider(target)
        def mutate(cfg):
            before = bool(cfg["providers"][pid].get("enabled"))
            cfg["providers"][pid]["enabled"] = want
            return before, want
        return _apply(operation, pid, {("providers", pid, "enabled")}, mutate,
                      **common)

    if operation in ("scope.grant", "scope.revoke"):
        pid = _require_existing_provider(target)
        wanted = _require_known_provider_scope(pid, scope)
        grant = operation == "scope.grant"
        def mutate(cfg):
            current = [s for s in (cfg.get("granted_scopes") or [])
                       if isinstance(s, str)]
            before = sorted(current)
            if grant and wanted not in current:
                current.append(wanted)
            elif not grant:
                current = [s for s in current if s != wanted]
            cfg["granted_scopes"] = sorted(set(current))
            return before, sorted(set(current))
        return _apply(operation, f"{pid}:{wanted}", {("granted_scopes",)},
                      mutate, **common)

    if operation in ("model_tools.enable", "model_tools.disable"):
        want = operation.endswith(".enable")
        def mutate(cfg):
            mt = cfg.setdefault("model_tools", {})
            before = bool(mt.get("enabled"))
            mt["enabled"] = want
            return before, want
        return _apply(operation, None, {("model_tools", "enabled")}, mutate,
                      **common)

    if operation in ("model_tool.allow", "model_tool.remove"):
        wanted_id = _require_model_eligible_tool(tool_id,
                                                allow=operation.endswith(".allow"))
        add = operation == "model_tool.allow"
        def mutate(cfg):
            mt = cfg.setdefault("model_tools", {})
            current = [t for t in (mt.get("allowed_tools") or [])
                       if isinstance(t, str)]
            before = sorted(current)
            if add and wanted_id not in current:
                current.append(wanted_id)
            elif not add:
                current = [t for t in current if t != wanted_id]
            mt["allowed_tools"] = sorted(set(current))
            return before, sorted(set(current))
        return _apply(operation, wanted_id, {("model_tools", "allowed_tools")},
                      mutate, **common)

    if operation in ("model_tool.propose_allow", "model_tool.propose_remove"):
        wanted_id = _require_proposable_tool(
            tool_id, allow=operation.endswith(".propose_allow"))
        add = operation == "model_tool.propose_allow"
        def mutate(cfg):
            mt = cfg.setdefault("model_tools", {})
            current = [t for t in (mt.get("proposable_tools") or [])
                       if isinstance(t, str)]
            before = sorted(current)
            if add and wanted_id not in current:
                current.append(wanted_id)
            elif not add:
                current = [t for t in current if t != wanted_id]
            mt["proposable_tools"] = sorted(set(current))
            return before, sorted(set(current))
        return _apply(operation, wanted_id,
                      {("model_tools", "proposable_tools")}, mutate, **common)

    if operation == "mcp.off":
        # The emergency gate. Disables FUTURE use; destroys nothing - providers,
        # scopes, tool inventories and discovery evidence all survive, so
        # turning it back on is three clicks rather than a reconfiguration.
        def mutate(cfg):
            mt = cfg.setdefault("model_tools", {})
            before = {"enabled": bool(cfg.get("enabled")),
                      "model_tools_enabled": bool(mt.get("enabled"))}
            cfg["enabled"] = False
            mt["enabled"] = False
            return before, {"enabled": False, "model_tools_enabled": False}
        return _apply("mcp.off", None,
                      {("enabled",), ("model_tools", "enabled")}, mutate, **common)

    raise OpRefusal("UNKNOWN_OPERATION", f"no operation {operation!r}")


# ---------------------------------------------------------------------------
# Existence checks - every target must already be in validated state
# ---------------------------------------------------------------------------

def _require_existing_provider(provider_id: str | None) -> str:
    if not isinstance(provider_id, str) or not provider_id:
        raise OpRefusal("INVALID_TARGET", "a provider id is required")
    if not mcp_provider.PROVIDER_ID_RE.match(provider_id):
        raise OpRefusal("INVALID_TARGET", "provider id is not well formed")
    raw, _ = _read_raw()
    providers = raw.get("providers")
    if not isinstance(providers, dict) or provider_id not in providers:
        raise OpRefusal("UNKNOWN_PROVIDER",
                        f"no provider {provider_id!r} in the MCP config; this "
                        f"surface cannot create one")
    return provider_id


def _require_known_provider_scope(provider_id: str, scope: str | None) -> str:
    """A scope may be granted only if a tool of THIS provider already declares
    it. Scopes are therefore discovered from configuration, never invented by
    a caller."""
    if not isinstance(scope, str) or not scope:
        raise OpRefusal("INVALID_TARGET", "a scope is required")
    known = provider_scopes(provider_id)
    if scope not in known:
        raise OpRefusal("UNKNOWN_SCOPE",
                        f"provider {provider_id!r} declares no tool with scope "
                        f"{scope!r}; known: {', '.join(known) or 'none'}")
    if not tool_runtime._scope_known(scope):                  # noqa: SLF001
        raise OpRefusal("UNKNOWN_SCOPE", "scope is outside the runtime grammar")
    return scope


def provider_scopes(provider_id: str) -> list[str]:
    """Scopes this provider's allowlisted tools declare, from config."""
    raw, _ = _read_raw()
    entry = (raw.get("providers") or {}).get(provider_id) or {}
    tools = entry.get("allowed_tools")
    if not isinstance(tools, dict):
        return []
    out = {v.get("scope") for v in tools.values()
           if isinstance(v, dict) and isinstance(v.get("scope"), str)}
    return sorted(s for s in out if s)


def _require_model_eligible_tool(tool_id: str | None, *, allow: bool) -> str:
    """A tool id may be given to a model only if it exists AND its scope is not
    a mutating one.

    Removal is deliberately laxer than addition: an id already in the list must
    always be removable, even if it should never have been there. Making the
    safe direction unconditional is the point."""
    if not isinstance(tool_id, str) or not tool_id:
        raise OpRefusal("INVALID_TARGET", "a tool id is required")
    parts = tool_runtime.split_mcp_tool_id(tool_id)
    if parts is None:
        raise OpRefusal("INVALID_TARGET",
                        "only MCP tool ids (mcp.<provider>.<tool>) may be given "
                        "to a model through this surface")
    provider_id, remote = parts
    raw, _ = _read_raw()
    entry = (raw.get("providers") or {}).get(provider_id)
    if not isinstance(entry, dict):
        raise OpRefusal("UNKNOWN_PROVIDER", f"no provider {provider_id!r}")
    allowed = entry.get("allowed_tools")
    if not isinstance(allowed, dict) or remote not in allowed:
        raise OpRefusal("UNKNOWN_TOOL",
                        f"provider {provider_id!r} does not allowlist "
                        f"{remote!r}; this surface cannot create a tool")
    if not allow:
        return tool_id
    scope = (allowed.get(remote) or {}).get("scope")
    if not model_tools.scope_is_model_offerable(scope):
        raise OpRefusal(
            "MODEL_WRITE_FORBIDDEN",
            f"{tool_id} carries {scope}; a write-scoped tool is never offered "
            f"to a model and cannot be enabled for one here")
    return tool_id



def _require_proposable_tool(tool_id: str | None, *, allow: bool) -> str:
    """A tool may be listed as proposable only if it exists AND is write-scoped.

    Read-scoped tools execute directly and must not enter proposable_tools.
    Removal is laxer than addition (safe direction unconditional).
    """
    if not isinstance(tool_id, str) or not tool_id:
        raise OpRefusal("INVALID_TARGET", "a tool id is required")
    parts = tool_runtime.split_mcp_tool_id(tool_id)
    if parts is None:
        raise OpRefusal("INVALID_TARGET",
                        "only MCP tool ids (mcp.<provider>.<tool>) may be "
                        "marked proposable through this surface")
    provider_id, remote = parts
    raw, _ = _read_raw()
    entry = (raw.get("providers") or {}).get(provider_id)
    if not isinstance(entry, dict):
        raise OpRefusal("UNKNOWN_PROVIDER", f"no provider {provider_id!r}")
    allowed = entry.get("allowed_tools")
    if not isinstance(allowed, dict) or remote not in allowed:
        raise OpRefusal("UNKNOWN_TOOL",
                        f"provider {provider_id!r} does not allowlist "
                        f"{remote!r}; this surface cannot create a tool")
    if not allow:
        return tool_id
    scope = (allowed.get(remote) or {}).get("scope")
    if model_tools.scope_is_model_offerable(scope):
        raise OpRefusal(
            "READ_NOT_PROPOSABLE",
            f"{tool_id} carries {scope}; read-scoped tools execute directly "
            f"and cannot be marked proposable")
    if not isinstance(scope, str) or not scope.endswith(".write"):
        raise OpRefusal(
            "NOT_WRITE_SCOPED",
            f"{tool_id} must carry a write scope to be proposable")
    return tool_id



# ---------------------------------------------------------------------------
# Read-only view for the UI
# ---------------------------------------------------------------------------

def operations_state() -> dict[str, Any]:
    """What the operator may do right now, alongside the authoritative state.

    Purely derived: this adds no state of its own, and every `can_*` is a
    statement about configuration the runtime already owns."""
    state = tool_runtime.public_state()
    try:
        raw, _ = _read_raw()
        readable = True
        config_error = None
    except OpRefusal as exc:
        raw, readable, config_error = {}, False, exc.code
    granted = set(state.get("granted_scopes") or [])
    model_allowed = set((state.get("model_tools") or {}).get("allowed_tools") or [])
    model_proposable = set((state.get("model_tools") or {}).get("proposable_tools") or [])
    providers = []
    for row in state.get("providers", []):
        pid = row.get("id")
        if row.get("type") != "mcp":
            continue
        scopes = provider_scopes(pid) if readable else []
        providers.append({
            "id": pid,
            "enabled": bool(row.get("enabled")),
            "connection_state": row.get("connection_state"),
            "scopes": [{"scope": s,
                        "granted": s in granted,
                        "verb": str(s).rsplit(".", 1)[-1],
                        "model_offerable": model_tools.scope_is_model_offerable(s)}
                       for s in scopes],
        })
    tools = []
    for t in state.get("tools", []):
        if t.get("provider_type") != "mcp":
            continue
        scope = t.get("scope")
        offerable = model_tools.scope_is_model_offerable(scope)
        tools.append({
            "id": t.get("id"), "provider": t.get("provider"),
            "remote_tool": t.get("remote_tool"), "scope": scope,
            "model_offerable": offerable,
            "model_allowed": t.get("id") in model_allowed,
            "model_proposable": t.get("id") in model_proposable,
            # read: available; write: propose-only; else blocked
            "model_control": ("available" if offerable
                              else "propose-only"),
        })
    return {
        "config_readable": readable, "config_error": config_error,
        "version": config_version(),
        "runtime_enabled": bool(state.get("enabled")),
        "model_tools_enabled": bool((state.get("model_tools") or {}).get("enabled")),
        "model_proposable_tools": sorted(model_proposable),
        "operations": list(OPERATIONS),
        "providers": providers,
        "tools": tools,
    }
