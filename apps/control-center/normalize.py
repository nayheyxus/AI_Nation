"""Backend-neutral worker response normalization.

X1 synthesis must never be fed raw provider JSON. Each worker result
becomes one internal report dict.
"""

from __future__ import annotations

import re
from typing import Any

from lab_facts import FACT_CONFLICT_PATTERNS

STUB_CONTENT_CHARS = 24

WARN_TOKEN_LIMIT = "WORKER_OUTPUT_HIT_TOKEN_LIMIT"
WARN_STUB_REASONING = "CONTENT_STUB_USED_REASONING"
WARN_NO_USEFUL = "NO_USEFUL_CONTENT"
WARN_HTTP = "HTTP_ERROR"
WARN_UNAVAILABLE = "WORKER_UNAVAILABLE"
WARN_MODEL_MISMATCH = "MODEL_ID_MISMATCH"
WARN_FACT_CONFLICT = "POSSIBLE_FACT_CONFLICT"
WARN_PARSE_FALLBACK = "RESPONSE_PARSE_FALLBACK"
WARN_MID_SENTENCE = "ANSWER_ENDS_MID_SENTENCE"
WARN_DAILY_DRIVER = "WORKLOAD_DEPENDENT_AVAILABILITY"  # legacy symbol; current factual warning


def flatten_content(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts: list[str] = []
        for item in value:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                parts.append(str(item.get("text") or item.get("content") or ""))
        return "\n".join(p for p in parts if p)
    return str(value)


def _is_stub(text: str) -> bool:
    s = text.strip()
    if not s:
        return True
    if len(s) < STUB_CONTENT_CHARS:
        return True
    return False


def _ends_mid_sentence(text: str) -> bool:
    s = text.strip()
    if len(s) < 80:
        return False
    tail = s[-120:].rstrip()
    if re.search(r'[.!?]["\')\]]*\s*$', tail):
        return False
    if tail.endswith(":") or tail.endswith("-") or tail.endswith(","):
        return True
    last = tail.rsplit("\n", 1)[-1].strip()
    if len(last) >= 40 and not re.search(r'[.!?]["\')\]]*$', last):
        return True
    return False


def extract_fields(payload: Any) -> dict[str, Any]:
    """Pull content / reasoning / finish_reason without deciding the answer yet."""
    out = {
        "content": "",
        "reasoning": "",
        "finish_reason": None,
        "returned_model": None,
        "parse_fallback": False,
    }
    if payload is None:
        return out
    if isinstance(payload, str):
        out["content"] = payload
        out["parse_fallback"] = True
        return out
    if not isinstance(payload, dict):
        out["content"] = str(payload)
        out["parse_fallback"] = True
        return out
    out["returned_model"] = payload.get("model")
    choices = payload.get("choices") or []
    if not choices:
        err = payload.get("error")
        if err:
            out["content"] = json_error(err)
            out["parse_fallback"] = True
        elif payload.get("message") and (
            payload.get("type") or payload.get("code") is not None
        ):
            out["content"] = json_error(payload)
            out["parse_fallback"] = True
        return out
    choice = choices[0] if isinstance(choices[0], dict) else {}
    msg = choice.get("message") if isinstance(choice.get("message"), dict) else {}
    out["content"] = flatten_content(msg.get("content") or choice.get("text"))
    out["reasoning"] = flatten_content(msg.get("reasoning_content") or msg.get("reasoning"))
    out["finish_reason"] = choice.get("finish_reason")
    return out


def json_error(err: Any) -> str:
    if isinstance(err, str):
        return err
    try:
        import json

        return json.dumps(err, ensure_ascii=False)
    except Exception:
        return str(err)


def choose_answer(content: str, reasoning: str) -> tuple[str, str, list[str]]:
    """Return (answer, answer_source, extra_warnings)."""
    c = content.strip()
    r = reasoning.strip()
    warnings: list[str] = []
    if not c and not r:
        return "", "none", [WARN_NO_USEFUL]
    if r and _is_stub(c):
        warnings.append(WARN_STUB_REASONING)
        return r, "reasoning_content", warnings
    if c and r:
        if r in c:
            return c, "content", warnings
        if c in r:
            return r, "reasoning_content", warnings
        combined = c + "\n\n---\nReasoning / scratch notes:\n" + r
        return combined, "content+reasoning", warnings
    if c:
        return c, "content", warnings
    return r, "reasoning_content", warnings


def detect_fact_conflicts(answer: str) -> list[str]:
    if not answer:
        return []
    hits: list[str] = []
    for pattern, note in FACT_CONFLICT_PATTERNS:
        if re.search(pattern, answer, flags=re.IGNORECASE | re.DOTALL):
            hits.append(note)
    return hits


def empty_report(worker: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    report = {
        "worker": worker.get("id"),
        "name": worker.get("name"),
        "role": worker.get("role"),
        "model": worker.get("model"),
        "backend": worker.get("backend"),
        "available": False,
        "http_status": 0,
        "latency_ms": 0.0,
        "finish_reason": None,
        "possibly_truncated": False,
        "answer_source": "none",
        "answer": "",
        "raw_content": "",
        "raw_reasoning": "",
        "raw_content_length": 0,
        "raw_reasoning_length": 0,
        "returned_model": None,
        "warnings": [],
        "fact_conflicts": [],
        "ok": False,
    }
    report.update(overrides)
    return report


def normalize_response(
    worker: dict[str, Any],
    *,
    available: bool,
    http_status: int,
    latency_ms: float,
    payload: Any,
) -> dict[str, Any]:
    warnings: list[str] = []
    always = list(worker.get("always_warnings") or [])
    for w in always:
        if w not in warnings:
            warnings.append(w)

    if not available:
        if WARN_UNAVAILABLE not in warnings:
            warnings.append(WARN_UNAVAILABLE)
        if http_status and not (200 <= http_status < 300) and WARN_HTTP not in warnings:
            warnings.append(WARN_HTTP)
        answer = ""
        if isinstance(payload, dict) and payload.get("error"):
            answer = f"UNAVAILABLE ({payload.get('error')})"
        elif payload:
            answer = f"UNAVAILABLE ({payload})"
        else:
            answer = "UNAVAILABLE"
        return empty_report(
            worker,
            available=False,
            http_status=http_status,
            latency_ms=round(float(latency_ms), 1),
            answer=answer,
            warnings=warnings,
            ok=False,
        )

    fields = extract_fields(payload)
    content = fields["content"]
    reasoning = fields["reasoning"]
    finish = fields["finish_reason"]
    if fields["parse_fallback"]:
        warnings.append(WARN_PARSE_FALLBACK)
    if http_status and not (200 <= int(http_status) < 300):
        warnings.append(WARN_HTTP)

    expected = worker.get("model")
    returned = fields["returned_model"]
    if expected and returned and str(returned) != str(expected):
        warnings.append(WARN_MODEL_MISMATCH)

    answer, source, extra = choose_answer(content, reasoning)
    warnings.extend(extra)

    possibly_truncated = False
    if finish == "length":
        possibly_truncated = True
        warnings.append(WARN_TOKEN_LIMIT)
    if answer and _ends_mid_sentence(answer):
        possibly_truncated = True
        if WARN_MID_SENTENCE not in warnings:
            warnings.append(WARN_MID_SENTENCE)

    conflicts = detect_fact_conflicts(answer)
    if conflicts:
        warnings.append(WARN_FACT_CONFLICT)

    ok = 200 <= int(http_status or 0) < 300 and bool(answer) and source != "none"
    return {
        "worker": worker.get("id"),
        "name": worker.get("name"),
        "role": worker.get("role"),
        "model": worker.get("model"),
        "backend": worker.get("backend"),
        "available": True,
        "http_status": http_status,
        "latency_ms": round(float(latency_ms), 1),
        "finish_reason": finish,
        "possibly_truncated": possibly_truncated,
        "answer_source": source,
        "answer": answer,
        "raw_content": content,
        "raw_reasoning": reasoning,
        "raw_content_length": len(content.strip()),
        "raw_reasoning_length": len(reasoning.strip()),
        "returned_model": returned,
        "warnings": warnings,
        "fact_conflicts": conflicts,
        "ok": ok,
    }


# Leave room in X1 n_ctx=4096 for system+facts+generation. Full answers stay in run artifacts.
SYNTHESIS_ANSWER_CHAR_BUDGET = 1100


def synthesis_answer_text(report: dict[str, Any], max_chars: int = SYNTHESIS_ANSWER_CHAR_BUDGET) -> str:
    """Body sent to X1. Stored reports keep the full normalized answer."""
    content = (report.get("raw_content") or "").strip()
    answer = (report.get("answer") or "").strip()
    source = report.get("answer_source")
    notes: list[str] = []
    # Combined content+reasoning is stored in full, but CoT duplication blows the 8B context.
    if source == "content+reasoning" and not _is_stub(content):
        body = content
        notes.append("reasoning_content omitted here; full text is in run artifacts")
    else:
        body = answer
    if not body:
        return "(no useful answer)"
    if len(body) > max_chars:
        body = body[:max_chars].rstrip() + "\n...[SYNTHESIS_INPUT_CLAMPED]"
        notes.append("SYNTHESIS_INPUT_CLAMPED to fit coordinator context window")
    if notes:
        body = body + "\n\n[" + "; ".join(notes) + "]"
    return body


def format_report_for_synthesis(
    report: dict[str, Any], max_answer_chars: int = SYNTHESIS_ANSWER_CHAR_BUDGET
) -> str:
    truncated = "YES" if report.get("possibly_truncated") else "NO"
    warnings = report.get("warnings") or []
    warn_s = ", ".join(warnings) if warnings else "(none)"
    conflicts = report.get("fact_conflicts") or []
    conflict_s = "; ".join(conflicts) if conflicts else "(none)"
    answer = synthesis_answer_text(report, max_chars=max_answer_chars)
    return "\n".join(
        [
            f"WORKER: {report.get('worker')}",
            f"ROLE: {report.get('role')}",
            f"MODEL: {report.get('model')}",
            f"BACKEND: {report.get('backend')}",
            f"AVAILABLE: {report.get('available')}",
            f"HTTP_STATUS: {report.get('http_status')}",
            f"LATENCY: {report.get('latency_ms')} ms",
            f"FINISH_REASON: {report.get('finish_reason')}",
            f"TRUNCATED: {truncated}",
            f"ANSWER_SOURCE: {report.get('answer_source')}",
            f"WARNINGS: {warn_s}",
            f"FACT_CONFLICTS: {conflict_s}",
            "",
            "REPORT:",
            answer,
        ]
    )
