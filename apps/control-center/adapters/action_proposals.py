"""MCP Action Phase 1 - human-confirmed mutating action lifecycle.

Generic core. App-specific complexity stays at the edge (bridges/).

Contract (fail closed):
- Read-only tools still execute under existing model/operator rules when MCP is on.
- Write-capable tools MUST NOT execute merely because a model requested them.
- A model may discover/propose permitted mutating tools; that creates a proposal
  with an immutable action digest. No provider launch / bridge call happens yet.
- A human (operator/API) approves by digest; only then may the operator path
  execute the bound tool once.
- prepare/fill/type (action_class=prepare) is separate from submit/send/post
  (action_class=commit). Approving fill never authorizes submit.

States:
  PROPOSED -> AWAITING_APPROVAL -> APPROVED -> EXECUTING -> SUCCEEDED
  + REFUSED / CANCELLED / EXPIRED / FAILED

Approval binds immutably to:
  provider identity, tool identity, normalized args digest, requesting
  model/session/request id, scope/access type, creation time, expiry,
  action_class. If the action changes after approval, the approval is invalid.

Security:
- Model cannot enable MCP, broaden scopes, convert read->write, bypass
  confirmation, rewrite after approval, silently retry a refused write as a
  different tool, or expose credentials in model context / audit.
"""

from __future__ import annotations

import hashlib
import json
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import cc_config
from adapters import tool_runtime

# ---------------------------------------------------------------------------
# Vocabulary
# ---------------------------------------------------------------------------

STATE_PROPOSED = "PROPOSED"
STATE_AWAITING_APPROVAL = "AWAITING_APPROVAL"
STATE_APPROVED = "APPROVED"
STATE_EXECUTING = "EXECUTING"
STATE_SUCCEEDED = "SUCCEEDED"
STATE_REFUSED = "REFUSED"
STATE_CANCELLED = "CANCELLED"
STATE_EXPIRED = "EXPIRED"
STATE_FAILED = "FAILED"

TERMINAL = frozenset({
    STATE_SUCCEEDED, STATE_REFUSED, STATE_CANCELLED, STATE_EXPIRED, STATE_FAILED,
})

ACTION_CLASS_PREPARE = "prepare"   # fill / type / set (no external commit)
ACTION_CLASS_COMMIT = "commit"     # submit / send / post
ACTION_CLASS_MUTATE = "mutate"     # generic write (e.g. blender scale)
ACTION_CLASSES = frozenset({
    ACTION_CLASS_PREPARE, ACTION_CLASS_COMMIT, ACTION_CLASS_MUTATE,
})

# Well-known remote tool -> action_class (edge vocabulary). Unknown write tools
# default to "mutate". Commit tools are NEVER implied by a prepare approval.
KNOWN_ACTION_CLASSES: dict[str, str] = {
    "textbox.fill": ACTION_CLASS_PREPARE,
    "form.type": ACTION_CLASS_PREPARE,
    "page.fill": ACTION_CLASS_PREPARE,
    "form.submit": ACTION_CLASS_COMMIT,
    "page.submit": ACTION_CLASS_COMMIT,
    "form.send": ACTION_CLASS_COMMIT,
    "page.post": ACTION_CLASS_COMMIT,
    "object.set_scale": ACTION_CLASS_MUTATE,
}

DEFAULT_TTL_S = 600          # 10 minutes
MAX_TTL_S = 3600
SCHEMA_VERSION = 3
_lock = threading.RLock()

# In-process store (also persisted under runs/mcp/actions/). Fine for X1 single
# Control Center process; fail closed on concurrent conflict via state checks.
_STORE: dict[str, dict[str, Any]] = {}
# One successful execution per action_id (duplicate exec refused).
_EXEC_ONCE: set[str] = set()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _now_iso() -> str:
    return _now().isoformat()


def _parse_iso(s: str | None) -> datetime | None:
    if not isinstance(s, str) or not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


def action_dir() -> Path:
    return cc_config.RUNS_DIR / "mcp" / "actions"


def _canonical_args(args: dict[str, Any] | None) -> str:
    """Stable JSON for digests. Sort keys; default=str for odd types."""
    return json.dumps(args or {}, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, default=str)


def args_digest(args: dict[str, Any] | None) -> str:
    return hashlib.sha256(_canonical_args(args).encode("utf-8")).hexdigest()


def provider_config_fingerprint(provider_id: str | None,
                                cfg: dict[str, Any] | None = None) -> str:
    """Fingerprint of the reviewed provider destination.

    Binds executable/argv/cwd/root/transport and a hash of environment-
    selected destinations (e.g. AI_NATION_ACTION_DEMO_ROOT). Env VALUES never
    appear in approval/audit views — only a digest over sorted key/value
    pairs is bound.
    """
    if not isinstance(provider_id, str) or not provider_id:
        return ""
    cfg = cfg if cfg is not None else tool_runtime._load_config()
    providers = cfg.get("providers") or {}
    spec = providers.get(provider_id)
    if spec is None:
        return ""
    env: dict[str, str] = {}
    if hasattr(spec, "public"):
        pub = spec.public()
        raw_env = getattr(spec, "env", None) or {}
        if isinstance(raw_env, dict):
            env = {str(k): str(v) for k, v in raw_env.items()}
    elif isinstance(spec, dict):
        pub = spec
        server = pub.get("server") if isinstance(pub.get("server"), dict) else {}
        # Prefer top-level env (ProviderSpec shape) then provider body env.
        raw_env = pub.get("env") if isinstance(pub.get("env"), dict) else {}
        if not raw_env and isinstance(spec.get("env"), dict):
            raw_env = spec.get("env") or {}
        env = {str(k): str(v) for k, v in raw_env.items()
               if isinstance(k, str) and isinstance(v, str)}
        if not pub.get("executable") and server:
            pub = {
                "server_kind": server.get("kind"),
                "executable": server.get("executable"),
                "argv": server.get("argv") or [],
                "cwd": server.get("cwd"),
                "root": server.get("root"),
                "transport": pub.get("transport"),
            }
    else:
        return ""
    env_fp = ""
    if env:
        env_blob = json.dumps({k: env[k] for k in sorted(env)},
                              sort_keys=True, separators=(",", ":"),
                              ensure_ascii=False)
        env_fp = hashlib.sha256(env_blob.encode("utf-8")).hexdigest()
    payload = {
        "provider_id": provider_id,
        "server_kind": pub.get("server_kind") or pub.get("kind"),
        "executable": pub.get("executable"),
        "argv": list(pub.get("argv") or []),
        "cwd": pub.get("cwd"),
        "root": pub.get("root"),
        "transport": pub.get("transport"),
        "env_keys": sorted(env.keys()),
        "env_fingerprint": env_fp,
    }
    blob = json.dumps(payload, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, default=str)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def _live_binding_from_action(action: dict[str, Any],
                              cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Recompute the complete live approval binding for an action record."""
    return {
        "provider_id": action.get("provider_id"),
        "tool_id": action.get("tool_id"),
        "args_digest": args_digest(action.get("args")),
        "scope": action.get("scope"),
        "access_type": action.get("access_type"),
        "action_class": action.get("action_class"),
        "requester": action.get("requester"),
        "request_id": action.get("request_id"),
        "created_at": action.get("created_at"),
        "expires_at": action.get("expires_at"),
        "provider_config_fingerprint": provider_config_fingerprint(
            action.get("provider_id"), cfg),
    }


def resolve_action_class(tool_id: str, remote_tool: str | None = None,
                         explicit: str | None = None) -> str:
    if isinstance(explicit, str) and explicit in ACTION_CLASSES:
        return explicit
    remote = remote_tool
    if remote is None:
        parts = tool_runtime.split_mcp_tool_id(tool_id)
        remote = parts[1] if parts else None
    if isinstance(remote, str) and remote in KNOWN_ACTION_CLASSES:
        return KNOWN_ACTION_CLASSES[remote]
    # Heuristic: commit-ish names
    low = (remote or tool_id).lower()
    if any(tok in low for tok in ("submit", "send", "post", "publish")):
        return ACTION_CLASS_COMMIT
    if any(tok in low for tok in ("fill", "type", "prepare", "draft")):
        return ACTION_CLASS_PREPARE
    return ACTION_CLASS_MUTATE


def compute_binding_digest(binding: dict[str, Any]) -> str:
    """Immutable digest over the approval-binding fields only."""
    payload = {
        "schema_version": SCHEMA_VERSION,
        "provider_id": binding.get("provider_id"),
        "tool_id": binding.get("tool_id"),
        "args_digest": binding.get("args_digest"),
        "scope": binding.get("scope"),
        "access_type": binding.get("access_type"),
        "action_class": binding.get("action_class"),
        "requester": binding.get("requester"),
        "request_id": binding.get("request_id"),
        "created_at": binding.get("created_at"),
        "expires_at": binding.get("expires_at"),
        "provider_config_fingerprint": binding.get("provider_config_fingerprint"),
    }
    blob = json.dumps(payload, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, default=str)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def _sanitize_public(action: dict[str, Any]) -> dict[str, Any]:
    """Secret-safe view for model context and list APIs."""
    out = {k: action.get(k) for k in (
        "action_id", "schema_version", "state", "tool_id", "provider_id",
        "remote_tool", "scope", "access_type", "action_class", "args_digest",
        "provider_config_fingerprint", "binding_digest", "request_id",
        "created_at", "expires_at",
        "approved_at", "executed_at", "terminal_at", "code", "detail",
        "invocation_id", "requester", "outcome_unknown",
    )}
    # Sanitized args only (never secrets). Reason/display text redacted;
    # immutable execution binding stays on original approved action args.
    out["args"] = tool_runtime._sanitize_args(action.get("args") or {})
    if isinstance(out.get("detail"), str):
        out["detail"] = tool_runtime._redact_secret_text(out["detail"])[:400]
    if isinstance(action.get("reason"), str):
        out["reason"] = tool_runtime._redact_secret_text(action["reason"])[:240] or None
    return out


def _persist(action: dict[str, Any]) -> None:
    try:
        d = action_dir()
        d.mkdir(parents=True, exist_ok=True)
        path = d / f"{action['action_id']}.json"
        tmp = path.with_suffix(".tmp")
        slim = dict(action)
        slim["args"] = tool_runtime._sanitize_args(action.get("args") or {})
        if isinstance(slim.get("detail"), str):
            slim["detail"] = tool_runtime._redact_secret_text(slim["detail"])[:400]
        if isinstance(slim.get("reason"), str):
            slim["reason"] = tool_runtime._redact_secret_text(slim["reason"])[:240] or None
        tmp.write_text(json.dumps(slim, indent=2, ensure_ascii=False, default=str),
                       encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass


def _load_from_disk(action_id: str) -> dict[str, Any] | None:
    try:
        return json.loads((action_dir() / f"{action_id}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError, json.JSONDecodeError):
        return None


def get_action(action_id: str) -> dict[str, Any] | None:
    with _lock:
        a = _STORE.get(action_id)
        if a is None:
            a = _load_from_disk(action_id)
            if a is not None:
                _STORE[action_id] = a
        if a is None:
            return None
        _maybe_expire(a)
        return dict(a)


def list_actions(limit: int = 50, *, states: list[str] | None = None) -> list[dict[str, Any]]:
    limit = max(1, min(int(limit), 200))
    with _lock:
        # Merge disk index lightly
        try:
            for p in sorted(action_dir().glob("act_*.json"),
                            key=lambda x: x.stat().st_mtime, reverse=True)[:limit * 2]:
                aid = p.stem
                if aid not in _STORE:
                    loaded = _load_from_disk(aid)
                    if loaded:
                        _STORE[aid] = loaded
        except OSError:
            pass
        rows = list(_STORE.values())
        for a in rows:
            _maybe_expire(a)
        if states:
            want = set(states)
            rows = [a for a in rows if a.get("state") in want]
        rows.sort(key=lambda a: a.get("created_at") or "", reverse=True)
        return [_sanitize_public(a) for a in rows[:limit]]


def _maybe_expire(action: dict[str, Any]) -> None:
    if action.get("state") in TERMINAL:
        return
    # In-flight execution must never be rewritten as EXPIRED/"before execution".
    if action.get("state") == STATE_EXECUTING:
        return
    exp = _parse_iso(action.get("expires_at"))
    if exp is None:
        return
    if _now() >= exp:
        action["state"] = STATE_EXPIRED
        action["code"] = "EXPIRED"
        action["detail"] = "action expired before execution"
        action["terminal_at"] = _now_iso()
        _persist(action)


def proposable_tool_ids(cfg: dict[str, Any] | None = None) -> list[str]:
    """Write-scoped tool ids a model may PROPOSE (never auto-execute)."""
    cfg = cfg if cfg is not None else tool_runtime._load_config()
    mt = cfg.get("model_tools") or {}
    if mt.get("enabled") is not True:
        return []
    raw = mt.get("proposable_tools") or []
    if isinstance(raw, dict):
        ids = [k for k in raw.keys() if isinstance(k, str)]
    else:
        ids = [t for t in raw if isinstance(t, str)]
    out: list[str] = []
    reg = tool_runtime._registry(cfg)
    for tid in ids:
        tool = reg.get(tid)
        if tool is None:
            continue
        if tool_runtime.scope_is_model_authorized(getattr(tool, "scope", None)):
            continue  # read-scoped tools execute; they are not "proposals"
        # Must be callable-shaped for an operator later: runtime on, enabled,
        # scope granted. Availability/discovery checked at propose time too.
        pub = tool_runtime._tool_public(cfg, tool)
        if not (cfg.get("enabled") and pub.get("enabled") and pub.get("scope_granted")):
            continue
        out.append(tid)
    return out


def proposable_tools() -> list[dict[str, Any]]:
    """Public descriptions of tools a model may propose right now."""
    cfg = tool_runtime._load_config()
    mt = cfg.get("model_tools") or {}
    if mt.get("enabled") is not True:
        return []
    ids = set(proposable_tool_ids(cfg))
    if not ids:
        return []
    out = []
    for t in tool_runtime.list_tools():
        if t["id"] not in ids:
            continue
        if not t.get("callable"):
            # Still visible as proposable-when-available if enabled+scoped but
            # not yet discovered: include with callable=false so the model
            # knows the name exists; propose() will fail closed if not ready.
            pass
        remote = t.get("remote_tool")
        out.append({
            "id": t["id"],
            "summary": t.get("summary") or "",
            "params_schema": t.get("params_schema") or {},
            "provider": t.get("provider"),
            "provider_type": t.get("provider_type"),
            "scope": t.get("scope"),
            "action_class": resolve_action_class(t["id"], remote),
            "callable": bool(t.get("callable")),
            "propose_only": True,
        })
    return out


def propose(*, tool_id: str, args: dict[str, Any] | None,
            requester: dict[str, Any] | None,
            request_id: str | None = None,
            ttl_s: int | None = None,
            reason: str | None = None) -> dict[str, Any]:
    """Create a PROPOSED/AWAITING_APPROVAL action. Never executes."""
    args = args if isinstance(args, dict) else {}
    req = tool_runtime._normalize_requester(requester)
    if req["kind"] != "model":
        # Operator can also propose (manual), but model is the primary path.
        pass
    cfg = tool_runtime._load_config()
    if not cfg.get("enabled"):
        return _refuse_new(tool_id, args, req, request_id,
                           "RUNTIME_DISABLED",
                           "the tool runtime is disabled in mcp-config.json")
    mt = cfg.get("model_tools") or {}
    if req["kind"] == "model" and mt.get("enabled") is not True:
        return _refuse_new(tool_id, args, req, request_id,
                           "MODEL_TOOLS_DISABLED",
                           "model tool use is disabled in mcp-config.json")

    proposable = set(proposable_tool_ids(cfg))
    if tool_id not in proposable:
        # Fail closed: unknown / read / not listed / not granted
        reg = tool_runtime._registry(cfg)
        tool = reg.get(tool_id)
        if tool is not None and tool_runtime.scope_is_model_authorized(tool.scope):
            return _refuse_new(tool_id, args, req, request_id,
                               "READ_NOT_PROPOSAL",
                               "read-scoped tools execute directly; they are not proposals")
        return _refuse_new(tool_id, args, req, request_id,
                           "TOOL_NOT_PROPOSABLE",
                           f"{tool_id!r} is not in model_tools.proposable_tools "
                           "or is not currently grant-ready")

    reg = tool_runtime._registry(cfg)
    tool = reg[tool_id]
    if tool_runtime.scope_is_model_authorized(tool.scope):
        return _refuse_new(tool_id, args, req, request_id,
                           "READ_NOT_PROPOSAL",
                           "read-scoped tools are not proposals")

    pub = tool_runtime._tool_public(cfg, tool)
    if not pub.get("callable"):
        return _refuse_new(tool_id, args, req, request_id,
                           "TOOL_UNAVAILABLE",
                           pub.get("availability_reason") or "tool not callable")

    if not tool_runtime._args_within_bounds(args):
        return _refuse_new(tool_id, args, req, request_id,
                           "ARGS_OUT_OF_BOUNDS",
                           "arguments exceed the runtime's size/shape bounds")

    ttl = DEFAULT_TTL_S if ttl_s is None else int(ttl_s)
    ttl = max(1, min(ttl, MAX_TTL_S))
    created = _now()
    expires = created + timedelta(seconds=ttl)
    parts = tool_runtime.split_mcp_tool_id(tool_id)
    provider_id = parts[0] if parts else getattr(tool, "provider", None)
    remote = parts[1] if parts else getattr(tool, "remote_tool", None)
    action_class = resolve_action_class(tool_id, remote)
    a_digest = args_digest(args)
    action_id = "act_" + uuid.uuid4().hex[:16]
    p_fp = provider_config_fingerprint(provider_id, cfg)
    binding = {
        "provider_id": provider_id,
        "tool_id": tool_id,
        "args_digest": a_digest,
        "scope": tool.scope,
        "access_type": "write",
        "action_class": action_class,
        "requester": {
            "kind": req.get("kind"),
            "model_id": req.get("model_id"),
            "job_id": req.get("job_id"),
        },
        "request_id": request_id,
        "created_at": created.isoformat(),
        "expires_at": expires.isoformat(),
        "provider_config_fingerprint": p_fp,
    }
    digest = compute_binding_digest(binding)
    action = {
        "kind": "mcp-action",
        "schema_version": SCHEMA_VERSION,
        "action_id": action_id,
        "state": STATE_AWAITING_APPROVAL,
        "tool_id": tool_id,
        "provider_id": provider_id,
        "remote_tool": remote,
        "scope": tool.scope,
        "access_type": "write",
        "action_class": action_class,
        "args": dict(args),
        "args_digest": a_digest,
        "provider_config_fingerprint": p_fp,
        "binding_digest": digest,
        "requester": binding["requester"],
        "request_id": request_id,
        "reason": (tool_runtime._redact_secret_text(reason or "")[:240] or None),
        "created_at": binding["created_at"],
        "expires_at": binding["expires_at"],
        "approved_at": None,
        "approved_by": None,
        "executed_at": None,
        "terminal_at": None,
        "code": None,
        "detail": None,
        "invocation_id": None,
        "execution_result_meta": None,
    }
    with _lock:
        _STORE[action_id] = action
        _persist(action)
    return {"ok": True, "proposed": True, "executed": False,
            "action": _sanitize_public(action)}


def _refuse_new(tool_id, args, req, request_id, code, detail) -> dict[str, Any]:
    action_id = "act_" + uuid.uuid4().hex[:16]
    action = {
        "kind": "mcp-action", "schema_version": SCHEMA_VERSION,
        "action_id": action_id, "state": STATE_REFUSED,
        "tool_id": tool_id, "provider_id": None, "remote_tool": None,
        "scope": None, "access_type": "write", "action_class": None,
        "args": dict(args or {}), "args_digest": args_digest(args),
        "binding_digest": None,
        "requester": {"kind": req.get("kind"), "model_id": req.get("model_id"),
                      "job_id": req.get("job_id")},
        "request_id": request_id, "reason": None,
        "created_at": _now_iso(), "expires_at": None,
        "approved_at": None, "approved_by": None, "executed_at": None,
        "terminal_at": _now_iso(), "code": code, "detail": detail,
        "invocation_id": None, "execution_result_meta": None,
    }
    with _lock:
        _STORE[action_id] = action
        _persist(action)
    # Observational audit only — never invoke
    tool_runtime.record_refusal_audit(
        tool_id, code=code, detail=detail, args=args, requester=req)
    return {"ok": False, "proposed": False, "executed": False,
            "code": code, "detail": detail, "action": _sanitize_public(action)}


def approve(action_id: str, *, expected_digest: str,
            requester: dict[str, Any] | None = None) -> dict[str, Any]:
    """Operator approval. Binds to expected_digest; mismatch fails closed."""
    req = tool_runtime._normalize_requester(requester)
    if req["kind"] not in ("operator", "api"):
        return {"ok": False, "code": "APPROVAL_NOT_PERMITTED",
                "detail": "only operator/API may approve actions"}
    if not isinstance(expected_digest, str) or len(expected_digest) < 32:
        return {"ok": False, "code": "DIGEST_REQUIRED",
                "detail": "expected_digest is required and must match the binding"}
    with _lock:
        action = get_action(action_id)
        if action is None:
            return {"ok": False, "code": "UNKNOWN_ACTION",
                    "detail": f"no action {action_id!r}"}
        _maybe_expire(action)
        if action["state"] == STATE_EXPIRED:
            return {"ok": False, "code": "EXPIRED",
                    "detail": "action expired", "action": _sanitize_public(action)}
        if action["state"] in TERMINAL:
            return {"ok": False, "code": "ALREADY_TERMINAL",
                    "detail": f"action is {action['state']}",
                    "action": _sanitize_public(action)}
        if action["state"] not in (STATE_PROPOSED, STATE_AWAITING_APPROVAL):
            return {"ok": False, "code": "INVALID_STATE",
                    "detail": f"cannot approve from {action['state']}",
                    "action": _sanitize_public(action)}
        if action.get("binding_digest") != expected_digest:
            action["state"] = STATE_REFUSED
            action["code"] = "DIGEST_MISMATCH"
            action["detail"] = "approval digest does not match immutable binding"
            action["terminal_at"] = _now_iso()
            _STORE[action_id] = action
            _persist(action)
            return {"ok": False, "code": "DIGEST_MISMATCH",
                    "detail": action["detail"], "action": _sanitize_public(action)}
        # Recompute digest from live fields; if args/fingerprint were tampered, fail
        live_binding = _live_binding_from_action(action)
        live = compute_binding_digest(live_binding)
        if live != expected_digest or live != action.get("binding_digest"):
            action["state"] = STATE_REFUSED
            action["code"] = "BINDING_CHANGED"
            action["detail"] = "action binding changed after proposal; approval invalid"
            action["terminal_at"] = _now_iso()
            _STORE[action_id] = action
            _persist(action)
            return {"ok": False, "code": "BINDING_CHANGED",
                    "detail": action["detail"], "action": _sanitize_public(action)}
        action["state"] = STATE_APPROVED
        action["approved_at"] = _now_iso()
        action["approved_by"] = {"kind": req["kind"]}
        _STORE[action_id] = action
        _persist(action)
        return {"ok": True, "action": _sanitize_public(action)}


def cancel(action_id: str, *, requester: dict[str, Any] | None = None) -> dict[str, Any]:
    req = tool_runtime._normalize_requester(requester)
    if req["kind"] not in ("operator", "api"):
        return {"ok": False, "code": "CANCEL_NOT_PERMITTED",
                "detail": "only operator/API may cancel actions"}
    with _lock:
        action = get_action(action_id)
        if action is None:
            return {"ok": False, "code": "UNKNOWN_ACTION",
                    "detail": f"no action {action_id!r}"}
        if action["state"] in TERMINAL:
            return {"ok": False, "code": "ALREADY_TERMINAL",
                    "detail": f"action is {action['state']}",
                    "action": _sanitize_public(action)}
        if action["state"] == STATE_EXECUTING:
            return {"ok": False, "code": "CONCURRENT_CONFLICT",
                    "detail": "cannot cancel while executing",
                    "action": _sanitize_public(action)}
        action["state"] = STATE_CANCELLED
        action["code"] = "CANCELLED"
        action["detail"] = "cancelled by operator"
        action["terminal_at"] = _now_iso()
        _STORE[action_id] = action
        _persist(action)
        return {"ok": True, "action": _sanitize_public(action)}



def revalidate_authorized_dispatch(action_id: str,
                                   cfg: dict[str, Any] | None = None
                                   ) -> tuple[str | None, str | None]:
    """Authoritative pre-provider recheck for action-mediated invoke.

    Called at the tool_runtime.invoke dispatch seam (after any earlier
    execute_approved checks). Revocation or destination retarget before this
    point must prevent provider call. Returns (code, detail) on refuse.
    """
    cfg = cfg if cfg is not None else tool_runtime._load_config()
    with _lock:
        action = _STORE.get(action_id)
        if action is None:
            action = _load_from_disk(action_id)
            if action is not None:
                _STORE[action_id] = action
    if action is None:
        return "UNKNOWN_ACTION", f"no action {action_id!r}"
    live_binding = _live_binding_from_action(action, cfg)
    live = compute_binding_digest(live_binding)
    if live != action.get("binding_digest"):
        return ("BINDING_CHANGED",
                "action binding changed after approval; execution refused")
    origin = action.get("requester") or {}
    if origin.get("kind") == "model":
        mt = cfg.get("model_tools") or {}
        if mt.get("enabled") is not True:
            return ("MODEL_TOOLS_DISABLED",
                    "model tool use is disabled; approved proposal revoked")
        if action.get("tool_id") not in set(proposable_tool_ids(cfg)):
            return ("TOOL_NOT_PROPOSABLE",
                    "tool is no longer proposable; approved proposal revoked")
    return None, None


def execute_approved(action_id: str, *, expected_digest: str,
                     requester: dict[str, Any] | None = None) -> dict[str, Any]:
    """Execute an APPROVED action exactly once. Fail closed on any mismatch.

    Pre-dispatch refusals return executed=false. Provider uncertainty
    (OUTCOME_UNKNOWN) is preserved as structured outcome_unknown rather than a
    definite success. In-flight EXECUTING is never rewritten as EXPIRED.
    """
    req = tool_runtime._normalize_requester(requester)
    if req["kind"] not in ("operator", "api"):
        return {"ok": False, "code": "EXECUTE_NOT_PERMITTED",
                "detail": "only operator/API may execute approved actions",
                "executed": False}
    with _lock:
        action = get_action(action_id)
        if action is None:
            return {"ok": False, "code": "UNKNOWN_ACTION",
                    "detail": f"no action {action_id!r}", "executed": False}
        _maybe_expire(action)
        if action["state"] == STATE_EXPIRED:
            return {"ok": False, "code": "EXPIRED",
                    "detail": "action expired; will not execute",
                    "action": _sanitize_public(action), "executed": False}
        if action_id in _EXEC_ONCE or action["state"] in (
                STATE_SUCCEEDED, STATE_FAILED, STATE_EXECUTING):
            return {"ok": False, "code": "DUPLICATE_EXEC",
                    "detail": "action already executed or in flight",
                    "action": _sanitize_public(action), "executed": False}
        if action["state"] != STATE_APPROVED:
            return {"ok": False, "code": "NOT_APPROVED",
                    "detail": f"action is {action['state']}, not APPROVED",
                    "action": _sanitize_public(action), "executed": False}
        if action.get("binding_digest") != expected_digest:
            action["state"] = STATE_REFUSED
            action["code"] = "DIGEST_MISMATCH"
            action["detail"] = "execute digest does not match binding"
            action["terminal_at"] = _now_iso()
            _STORE[action_id] = action
            _persist(action)
            return {"ok": False, "code": "DIGEST_MISMATCH",
                    "detail": action["detail"], "action": _sanitize_public(action),
                    "executed": False}
        # Changed-args refusal (explicit code preserved for regressions).
        if args_digest(action.get("args")) != action.get("args_digest"):
            action["state"] = STATE_REFUSED
            action["code"] = "ARGS_CHANGED"
            action["detail"] = "args changed after approval; execution refused"
            action["terminal_at"] = _now_iso()
            _STORE[action_id] = action
            _persist(action)
            return {"ok": False, "code": "ARGS_CHANGED",
                    "detail": action["detail"], "action": _sanitize_public(action),
                    "executed": False}

        cfg = tool_runtime._load_config()
        # Complete live binding recheck (tool/provider/scope/class/requester/fp).
        live_binding = _live_binding_from_action(action, cfg)
        live = compute_binding_digest(live_binding)
        if live != expected_digest or live != action.get("binding_digest"):
            action["state"] = STATE_REFUSED
            action["code"] = "BINDING_CHANGED"
            action["detail"] = "action binding changed after approval; execution refused"
            action["terminal_at"] = _now_iso()
            _STORE[action_id] = action
            _persist(action)
            return {"ok": False, "code": "BINDING_CHANGED",
                    "detail": action["detail"], "action": _sanitize_public(action),
                    "executed": False}

        # R3: model-originated proposals must still be proposal-eligible now.
        origin = action.get("requester") or {}
        if origin.get("kind") == "model":
            mt = cfg.get("model_tools") or {}
            if mt.get("enabled") is not True:
                action["state"] = STATE_REFUSED
                action["code"] = "MODEL_TOOLS_DISABLED"
                action["detail"] = "model tool use is disabled; approved proposal revoked"
                action["terminal_at"] = _now_iso()
                _STORE[action_id] = action
                _persist(action)
                return {"ok": False, "code": "MODEL_TOOLS_DISABLED",
                        "detail": action["detail"],
                        "action": _sanitize_public(action), "executed": False}
            if action.get("tool_id") not in set(proposable_tool_ids(cfg)):
                action["state"] = STATE_REFUSED
                action["code"] = "TOOL_NOT_PROPOSABLE"
                action["detail"] = "tool is no longer proposable; approved proposal revoked"
                action["terminal_at"] = _now_iso()
                _STORE[action_id] = action
                _persist(action)
                return {"ok": False, "code": "TOOL_NOT_PROPOSABLE",
                        "detail": action["detail"],
                        "action": _sanitize_public(action), "executed": False}

        action["state"] = STATE_EXECUTING
        action["executed_at"] = _now_iso()
        _STORE[action_id] = action
        _persist(action)
        _EXEC_ONCE.add(action_id)
        tool_id = action["tool_id"]
        args = dict(action.get("args") or {})

    # Invoke OUTSIDE the lock (provider may block). Operator authority only.
    # Model kind would be refused by MODEL_MUTATION_FORBIDDEN — correct.
    try:
        out = tool_runtime.invoke(
            tool_id, args,
            {"kind": "operator", "job_id": f"action:{action_id}"})
    except Exception as exc:
        # Exception after invoke began does not prove non-execution.
        detail = tool_runtime._redact_secret_text(
            f"{type(exc).__name__}: {exc}")[:400]
        with _lock:
            action = _STORE.get(action_id) or action
            action["state"] = STATE_FAILED
            action["code"] = "EXECUTE_EXCEPTION"
            action["detail"] = detail
            action["outcome_unknown"] = True
            action["terminal_at"] = _now_iso()
            _STORE[action_id] = action
            _persist(action)
        return {"ok": False, "code": action["code"], "detail": action["detail"],
                "action": _sanitize_public(action), "executed": True,
                "outcome_unknown": True}

    with _lock:
        action = _STORE.get(action_id) or action
        action["invocation_id"] = out.get("invocation_id")
        action["execution_result_meta"] = tool_runtime._result_meta(out.get("result"))
        status = out.get("status")
        detail = tool_runtime._redact_secret_text(out.get("detail") or "")[:400]
        # Pre-dispatch runtime refusal: never claim executed=true.
        if status == "refused" and not out.get("ok"):
            action["state"] = STATE_REFUSED
            action["code"] = out.get("code") or "EXECUTE_REFUSED"
            action["detail"] = detail
            action["terminal_at"] = _now_iso()
            _STORE[action_id] = action
            _persist(action)
            return {
                "ok": False,
                "executed": False,
                "code": action["code"],
                "detail": action["detail"],
                "invocation": {
                    "ok": False, "invocation_id": out.get("invocation_id"),
                    "status": status, "code": out.get("code"),
                    "detail": detail,
                    "result_meta": tool_runtime._result_meta(out.get("result")),
                },
                "action": _sanitize_public(action),
            }

        outcome_unknown = False
        uncertain_codes = {"OUTCOME_UNKNOWN", "CALL_TIMEOUT", "PROVIDER_ERROR"}
        if out.get("ok"):
            action["state"] = STATE_SUCCEEDED
            action["code"] = None
            action["detail"] = None
            action.pop("outcome_unknown", None)
        else:
            # Structured uncertainty: prefer Outcome.code / invoke code fields.
            # Do not rely on searching error text for the literal OUTCOME_UNKNOWN.
            code = out.get("code")
            text_has_unknown = (
                "OUTCOME_UNKNOWN" in (out.get("detail") or "")
                or (isinstance(out.get("result"), dict)
                    and "OUTCOME_UNKNOWN" in str(
                        out.get("result").get("text") or "")))
            if code in uncertain_codes or text_has_unknown:
                outcome_unknown = True
                action["outcome_unknown"] = True
                action["state"] = STATE_FAILED
                action["code"] = (
                    code if code in uncertain_codes else "OUTCOME_UNKNOWN")
                action["detail"] = detail or (
                    f"{action['code']}: write may have completed")
            else:
                action["state"] = STATE_FAILED
                action["code"] = out.get("code") or "EXECUTE_FAILED"
                action["detail"] = detail
        action["terminal_at"] = _now_iso()
        _STORE[action_id] = action
        _persist(action)
        result = {
            "ok": bool(out.get("ok")),
            "executed": True,
            "invocation": {
                "ok": out.get("ok"), "invocation_id": out.get("invocation_id"),
                "status": status, "code": out.get("code"),
                "detail": detail,
                "result_meta": tool_runtime._result_meta(out.get("result")),
            },
            "action": _sanitize_public(action),
        }
        if outcome_unknown:
            result["outcome_unknown"] = True
            result["ok"] = False
        return result


def reset_store_for_tests() -> None:
    """Test seam only."""
    with _lock:
        _STORE.clear()
        _EXEC_ONCE.clear()
