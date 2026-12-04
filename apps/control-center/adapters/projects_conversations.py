"""AI NATION PROJECTS — Phase 5: persistent conversations.

Normative design: projects/ARCHITECTURE.md §12. A conversation is a durable
sequence of typed message records under its project:

    project → conversation → message → request evidence

Invariants owned here:
- messages are persisted BEFORE inference is attempted; restart never loses
  a completed exchange, and a failed/refused/lost request never acquires an
  invented assistant response
- continuation is deterministic transcript budgeting (§12.3): pinned
  messages + a recent-turn window + the current prompt, never unlimited
  concatenation and never hidden LLM summarization; the exact included and
  excluded messages are persisted in the request evidence
- reconciliation is idempotent: an assistant message id derives from its
  operator message id, so status polling after restart cannot duplicate it
- ordinary /api/ask and projects_context.ask_with_context WITHOUT a
  conversation are byte-identical to before Phase 5
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from adapters import projects_store as ps

# Deterministic budgeting (§12.3). Bounded so context (12k) + transcript
# (6k) + prompt stay inside ask's 20k prompt cap.
MAX_TRANSCRIPT_CHARS = 6_000
RECENT_TURN_WINDOW = 8

_lock = threading.RLock()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# Storage
# ---------------------------------------------------------------------------

def conversations_dir(pid: str) -> Path:
    return ps.project_dir(pid) / "conversations"


def conversation_dir(pid: str, cid: str) -> Path:
    return conversations_dir(pid) / cid


def _messages_dir(pid: str, cid: str) -> Path:
    return conversation_dir(pid, cid) / "messages"


def get_conversation(pid: str, cid: str) -> dict[str, Any] | None:
    return ps._read_json(conversation_dir(pid, cid) / "conversation.json")


def list_conversations(pid: str, *,
                       include_archived: bool = True) -> list[dict[str, Any]]:
    base = conversations_dir(pid)
    if not base.exists():
        return []
    out = []
    for entry in sorted(base.iterdir()):
        record = get_conversation(pid, entry.name)
        if record is None:
            continue
        if record.get("archived") and not include_archived:
            continue
        messages = _message_paths(pid, entry.name)
        out.append({**record, "message_count": len(messages)})
    out.sort(key=lambda c: c.get("updated_at") or "", reverse=True)
    return out


def _message_paths(pid: str, cid: str) -> list[Path]:
    base = _messages_dir(pid, cid)
    return sorted(base.glob("msg_*.json")) if base.exists() else []


def list_messages(pid: str, cid: str) -> list[dict[str, Any]]:
    out = []
    for path in _message_paths(pid, cid):
        record = ps._read_json(path)
        if record:
            out.append(record)
    return out


def get_message(pid: str, cid: str, msg_id: str) -> dict[str, Any] | None:
    for path in _message_paths(pid, cid):
        record = ps._read_json(path)
        if record and record.get("id") == msg_id:
            return record
    return None


def _message_path(pid: str, cid: str, record: dict[str, Any]) -> Path:
    return _messages_dir(pid, cid) / f"{record['id']}.json"


def _write_message(pid: str, cid: str, record: dict[str, Any]) -> None:
    ps._write_json(_message_path(pid, cid, record), record)


def _touch(pid: str, cid: str) -> None:
    record = get_conversation(pid, cid)
    if record:
        record["updated_at"] = _now()
        ps._write_json(conversation_dir(pid, cid) / "conversation.json",
                       record)


# ---------------------------------------------------------------------------
# Conversation CRUD
# ---------------------------------------------------------------------------

def create_conversation(pid: str, *, title: str, description: str = "",
                        by: str = "operator") -> tuple[bool, dict[str, Any]]:
    if ps.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    title = (title or "").strip()
    if not title:
        return False, {"detail": "a conversation needs a title"}
    cid = "cnv_" + uuid.uuid4().hex[:8]
    record = {"kind": "project-conversation", "schema_version": 1,
              "id": cid, "project_id": pid,
              "title": title, "description": description or "",
              "created_at": _now(), "updated_at": _now(),
              "archived": None, "by": by}
    with _lock:
        ps._write_json(conversation_dir(pid, cid) / "conversation.json",
                       record)
    ps._audit("create_conversation", f"{pid}/{cid} {title!r}")
    return True, record


def update_conversation(pid: str, cid: str, *, title: str | None = None,
                        description: str | None = None,
                        archived: bool | None = None, reason: str = "",
                        by: str = "operator") -> tuple[bool, dict[str, Any]]:
    record = get_conversation(pid, cid)
    if record is None:
        return False, {"detail": f"unknown conversation {cid}"}
    if title is not None:
        clean = title.strip()
        if not clean:
            return False, {"detail": "a conversation needs a title"}
        record["title"] = clean
    if description is not None:
        record["description"] = description
    if archived is not None:
        record["archived"] = ({"at": _now(), "by": by,
                               "reason": reason or None}
                              if archived else None)
    record["updated_at"] = _now()
    ps._write_json(conversation_dir(pid, cid) / "conversation.json", record)
    return True, record


# ---------------------------------------------------------------------------
# Pinning
# ---------------------------------------------------------------------------

def set_pinned(pid: str, cid: str, msg_id: str, *, pinned: bool,
               by: str = "operator") -> tuple[bool, dict[str, Any]]:
    record = get_message(pid, cid, msg_id)
    if record is None:
        return False, {"detail": f"unknown message {msg_id}"}
    record["pinned"] = {"at": _now(), "by": by} if pinned else None
    with _lock:
        _write_message(pid, cid, record)
    return True, record


# ---------------------------------------------------------------------------
# Transcript budgeting — deterministic, evidenced (§12.3)
# ---------------------------------------------------------------------------

def _transcript_line(message: dict[str, Any]) -> str:
    role = "OPERATOR" if message["role"] == "operator" else "ASSISTANT"
    return f"[{role} · {message['id']}]\n{message['text']}"


def _eligible_history(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """History candidates: operator messages that were actually ANSWERED and
    every assistant message. Failed/refused/unresolved requests never leak
    text into later prompts as if they had happened."""
    out = []
    for message in messages:
        if message["role"] == "assistant":
            out.append(message)
        elif (message.get("request") or {}).get("state") == "ANSWERED":
            out.append(message)
    return out


def build_transcript(messages: list[dict[str, Any]], prompt: str,
                     ) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """Deterministically choose which history participates.

    Returns (plan, None) or (None, refusal). plan = {block: str|None,
    evidence: {included_messages, excluded_messages, transcript_chars,
    budget, window}}. Pins are mandatory (refusal if they cannot fit);
    the recent window is best-effort newest-first with every exclusion
    recorded — inspectable, never silent."""
    history = _eligible_history(messages)
    pinned = [m for m in history if m.get("pinned")]
    unpinned = [m for m in history if not m.get("pinned")]

    pinned_chars = sum(len(_transcript_line(m)) for m in pinned)
    if pinned_chars > MAX_TRANSCRIPT_CHARS:
        per = ", ".join(f"{m['id']}={len(_transcript_line(m))}"
                        for m in pinned)
        return None, {
            "code": "TRANSCRIPT_BUDGET_EXCEEDED",
            "detail": f"pinned messages alone are {pinned_chars} chars "
                      f"against the {MAX_TRANSCRIPT_CHARS} char transcript "
                      f"budget ({per}) — unpin something; nothing is "
                      "silently truncated"}

    included: list[dict[str, Any]] = list(pinned)
    excluded: list[dict[str, Any]] = []
    budget_left = MAX_TRANSCRIPT_CHARS - pinned_chars

    window = unpinned[-RECENT_TURN_WINDOW:]
    beyond = unpinned[:-RECENT_TURN_WINDOW] if len(unpinned) > \
        RECENT_TURN_WINDOW else []
    for message in beyond:
        excluded.append({"id": message["id"], "reason": "beyond_window"})

    chosen: list[dict[str, Any]] = []
    budget_stopped = False
    for message in reversed(window):          # newest first
        cost = len(_transcript_line(message)) + 2
        if budget_stopped or cost > budget_left:
            budget_stopped = True
            excluded.append({"id": message["id"], "reason": "budget"})
            continue
        chosen.append(message)
        budget_left -= cost
    included.extend(reversed(chosen))          # back to chronological
    included.sort(key=lambda m: m["seq"])
    excluded.sort(key=lambda e: e["id"])

    block = None
    if included:
        lines = "\n\n".join(_transcript_line(m) for m in included)
        block = ("CONVERSATION HISTORY — prior messages of this "
                 "conversation, chosen by the deterministic transcript "
                 "budget (pinned + recent window):\n\n" + lines)
    evidence = {
        "included_messages": [{
            "id": m["id"], "role": m["role"], "seq": m["seq"],
            "chars": len(_transcript_line(m)),
            "sha256": m["text_sha256"],
            "pinned": bool(m.get("pinned")),
        } for m in included],
        "excluded_messages": excluded,
        "transcript_chars": len(block) if block else 0,
        "budget": {"max_transcript_chars": MAX_TRANSCRIPT_CHARS,
                   "recent_turn_window": RECENT_TURN_WINDOW},
    }
    return {"block": block, "evidence": evidence}, None


# ---------------------------------------------------------------------------
# Sending — persist first, submit second, reconcile idempotently
# ---------------------------------------------------------------------------

def _next_seq(pid: str, cid: str) -> int:
    seqs = [0]
    for path in _message_paths(pid, cid):
        match = re.match(r"msg_(\d{6})_", path.name)
        if match:
            seqs.append(int(match.group(1)))
    return max(seqs) + 1


def _new_message(pid: str, cid: str, *, role: str, text: str,
                 by: str | None) -> dict[str, Any]:
    seq = _next_seq(pid, cid)
    return {"kind": "project-message", "schema_version": 1,
            "id": f"msg_{seq:06d}_{uuid.uuid4().hex[:6]}",
            "seq": seq, "conversation_id": cid, "project_id": pid,
            "role": role, "at": _now(), "by": by,
            "text": text, "text_sha256": _sha(text),
            "pinned": None}


def send_message(pid: str, cid: str, *, prompt: str, mode: str = "X1_ONLY",
                 by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Append the operator message (persisted no matter what happens next),
    build the deterministic transcript, and submit through the ordinary
    project ask bridge. Refusals and submit failures land ON the message as
    honest request state — never as an invented answer."""
    from adapters import projects_context

    if ps.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    conversation = get_conversation(pid, cid)
    if conversation is None:
        return False, {"detail": f"unknown conversation {cid}"}
    if conversation.get("archived"):
        return False, {"detail": f"{cid} is archived — unarchive it to "
                                 "continue"}
    prompt = (prompt or "").strip()
    if not prompt:
        return False, {"detail": "prompt is empty"}

    # settle any pending outcomes first so the transcript window sees the
    # freshest answered exchanges
    reconcile(pid, cid)

    with _lock:
        history = list_messages(pid, cid)
        message = _new_message(pid, cid, role="operator", text=prompt, by=by)

        plan, refusal = build_transcript(history, prompt)
        if refusal:
            message["request"] = {"state": "REFUSED", "mode": mode,
                                  "job_id": None, "request_id": None,
                                  "code": refusal.get("code"),
                                  "detail": refusal.get("detail"),
                                  "resolved_at": _now()}
            _write_message(pid, cid, message)
            _touch(pid, cid)
            return False, {**refusal, "message": message}

        history_evidence = {"conversation_id": cid,
                            "operator_message_id": message["id"],
                            **plan["evidence"]}
        ok, result = projects_context.ask_with_context(
            pid, prompt=prompt, mode=mode, by=by,
            history_block=plan["block"],
            history_evidence=history_evidence)
        if not ok:
            message["request"] = {"state": "REFUSED", "mode": mode,
                                  "job_id": None, "request_id": None,
                                  "code": result.get("code"),
                                  "detail": (result.get("detail")
                                             or json.dumps(result,
                                                           default=str)[:400]),
                                  "resolved_at": _now()}
            _write_message(pid, cid, message)
            _touch(pid, cid)
            return False, {**result, "message": message}

        message["request"] = {"state": "SUBMITTED", "mode": result["mode"],
                              "job_id": result["job_id"],
                              "request_id": result["request_id"],
                              "code": None, "detail": None,
                              "resolved_at": None}
        _write_message(pid, cid, message)
        _touch(pid, cid)

    # synchronous answers (vision) reconcile immediately; async jobs
    # reconcile on read/poll
    if result.get("answer") is not None:
        _resolve_answered(pid, cid, message,
                          answer=result["answer"], job={
                              "mode": result["mode"],
                              "result": {"worker": "vision-profile",
                                         "model": (result.get("vision")
                                                   or {}).get("model")},
                          })
        message = get_message(pid, cid, message["id"]) or message
    ps._audit("conversation_message",
              f"{pid}/{cid}/{message['id']} job={result.get('job_id')}")
    return True, {"message": message, "submit": result,
                  "history": plan["evidence"]}


# ---------------------------------------------------------------------------
# Reconciliation — on read, idempotent, honest about restarts
# ---------------------------------------------------------------------------

def _assistant_id(operator_message: dict[str, Any]) -> str:
    # derived, not random: reconciliation can never create a duplicate
    return operator_message["id"] + "r"


def _resolve_answered(pid: str, cid: str, message: dict[str, Any], *,
                      answer: str, job: dict[str, Any]) -> None:
    with _lock:
        assistant_id = _assistant_id(message)
        if any(m.get("id") == assistant_id
               for m in list_messages(pid, cid)):
            pass                                     # already persisted
        else:
            result = job.get("result") or {}
            assistant = {"kind": "project-message", "schema_version": 1,
                         "id": assistant_id, "seq": message["seq"],
                         "conversation_id": cid, "project_id": pid,
                         "role": "assistant", "at": _now(), "by": None,
                         "text": answer, "text_sha256": _sha(answer),
                         "pinned": None,
                         "job_id": message["request"].get("job_id"),
                         "request_id": message["request"].get("request_id"),
                         "mode": job.get("mode"),
                         "worker": result.get("worker"),
                         "model": result.get("model"),
                         "returned_model": result.get("returned_model"),
                         "physical_identity":
                             result.get("physical_worker_reported")
                             or job.get("stream_physical_identity"),
                         "finish_reason": result.get("finish_reason"),
                         "latency_ms": result.get("latency_ms")}
            _write_message(pid, cid, assistant)
        message["request"]["state"] = "ANSWERED"
        message["request"]["resolved_at"] = _now()
        _write_message(pid, cid, message)
        _touch(pid, cid)


def _resolve_failed(pid: str, cid: str, message: dict[str, Any], *,
                    state: str, code: str | None, detail: str | None) -> None:
    with _lock:
        message["request"]["state"] = state
        message["request"]["code"] = code
        message["request"]["detail"] = detail
        message["request"]["resolved_at"] = _now()
        _write_message(pid, cid, message)
        _touch(pid, cid)


def reconcile(pid: str, cid: str) -> list[dict[str, Any]]:
    """Bring every SUBMITTED operator message to the truth: a COMPLETE job
    persists its answer exactly once; FAILED/INTERRUPTED persist as such; a
    job the tracker no longer knows (restart, eviction) becomes
    UNRESOLVED_RESTART — visible, never an invented answer."""
    from adapters import ask

    resolved = []
    for message in list_messages(pid, cid):
        request = message.get("request") or {}
        if message["role"] != "operator" or request.get("state") != "SUBMITTED":
            continue
        job = ask.get_job(request.get("job_id") or "")
        if job is None:
            _resolve_failed(pid, cid, message, state="UNRESOLVED_RESTART",
                            code="JOB_UNKNOWN",
                            detail="the in-memory job vanished before an "
                                   "outcome was observed (Control Center "
                                   "restart or job-history eviction) — no "
                                   "answer exists; ask again")
            resolved.append(message)
            continue
        state = job.get("state")
        if state == "COMPLETE":
            answer = (job.get("result") or {}).get("answer")
            if answer is None:                      # council runs answer via artifact
                answer = json.dumps(job.get("result") or {},
                                    ensure_ascii=False, default=str)
            _resolve_answered(pid, cid, message, answer=answer, job=job)
            resolved.append(message)
        elif state in ("FAILED", "INTERRUPTED"):
            _resolve_failed(pid, cid, message, state=state,
                            code=None, detail=job.get("error"))
            resolved.append(message)
        # non-terminal states stay SUBMITTED — polling continues
    return resolved


# ---------------------------------------------------------------------------
# Export — deterministic, evidence-referencing, payload-free (§12.7)
# ---------------------------------------------------------------------------

def export_conversation(pid: str, cid: str, *, fmt: str = "json",
                        ) -> tuple[bool, dict[str, Any]]:
    conversation = get_conversation(pid, cid)
    if conversation is None:
        return False, {"detail": f"unknown conversation {cid}"}
    messages = list_messages(pid, cid)
    if fmt == "json":
        payload = {"kind": "project-conversation-export",
                   "schema_version": 1,
                   "conversation": conversation,
                   "messages": messages}
        text = json.dumps(payload, indent=2, ensure_ascii=False,
                          sort_keys=True)
        return True, {"format": "json", "media_type": "application/json",
                      "filename": f"{cid}.json", "content": text}
    if fmt == "markdown":
        lines = [f"# {conversation['title']}",
                 f"",
                 f"- conversation: `{cid}` · project: `{pid}`",
                 f"- created: {conversation['created_at']}",
                 f"- messages: {len(messages)}",
                 f""]
        for message in messages:
            if message["role"] == "operator":
                request = message.get("request") or {}
                lines.append(f"## OPERATOR — {message['id']}")
                lines.append(f"")
                lines.append(message["text"])
                lines.append(f"")
                lines.append(f"> request: state={request.get('state')} · "
                             f"mode={request.get('mode')} · "
                             f"job=`{request.get('job_id')}` · "
                             f"evidence=`{request.get('request_id')}` · "
                             f"sha256=`{message['text_sha256'][:16]}…`")
                if request.get("detail"):
                    lines.append(f"> detail: {request['detail']}")
            else:
                lines.append(f"## AI RESPONSE — {message['id']}")
                lines.append(f"")
                lines.append(message["text"])
                lines.append(f"")
                lines.append(f"> worker={message.get('worker')} · "
                             f"model={message.get('model')} · "
                             f"physical={message.get('physical_identity')} · "
                             f"job=`{message.get('job_id')}` · "
                             f"evidence=`{message.get('request_id')}` · "
                             f"sha256=`{message['text_sha256'][:16]}…`")
            lines.append("")
        return True, {"format": "markdown", "media_type": "text/markdown",
                      "filename": f"{cid}.md",
                      "content": "\n".join(lines)}
    return False, {"detail": f"unknown export format {fmt!r} — "
                             "json or markdown"}
