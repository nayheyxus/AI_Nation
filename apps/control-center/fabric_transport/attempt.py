"""Single bounded HTTP attempt against an OpenAI-compatible chat endpoint.

One attempt only: no retries, fallbacks, scheduling or model lifecycle.
Bytes flow exclusively through reader.read_response() into the committed
fabric.bounded accumulators, so caps, codes and completion rules are R1-A's
own. The Addendum A §A9 seam is the `guard` mapping (caller-supplied; tests
inject fakes): before_dispatch may refuse or report uncertainty, dispatch is
marked at the dispatch boundary, and only a qualifying COMPLETE response is
reported completed. No live authority is contacted here and none is defaulted:
guarded_attempt() refuses to run without a guard.

Honesty rules implemented here:
  * cancellation before dispatch sends no request and fabricates no dispatch;
  * in-flight cancellation/timeout closes the response and reports
    POTENTIALLY_DISPATCHED uncertainty (a request that left is not proof a
    backend stopped, and its absence of response is not proof of absence);
  * partial/capped/malformed responses keep only the accumulator's
    observations; token usage is never estimated from partial bytes.
"""
from __future__ import annotations

import socket
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any, Callable

from fabric.bounded import BodyAccumulator, StreamAccumulator
from fabric.commit import stream_id
from fabric.contracts import LIMITS, max_events_for

from . import reader
from . import request as request_mod

_USER_AGENT = "x1-fabric-transport/0"
_READ_POLL_SECONDS = 2.0
_REQUIRED_GUARD_KEYS = ("before_dispatch", "mark_dispatched")
_GUARD_OPS = ("before_dispatch", "mark_dispatched", "mark_uncertain",
              "mark_completed", "mark_failed")
# R1.1c: the literal-send freshness boundary. An OPTIONAL pre_send_freshness
# callback (caller-supplied; the executor binds it to the SELECTED offer) runs
# after every potentially blocking preparation of this attempt (reservation
# acquisition, fleet-policy read, durable dispatch marking, body build,
# deadline check) and IMMEDIATELY BEFORE the HTTP worker send. It is a refusal
# seam only: a truthy return refuses (GUARD_REFUSED), a raise is uncertainty
# (GUARD_UNCERTAIN) — the transport never invents freshness policy, windows,
# observed_at values or timestamps, and no refresh happens here.
_PRE_SEND_OP = "pre_send_freshness"
_REFUSING_OPS = ("before_dispatch", _PRE_SEND_OP)

_GUARD_ERRORS = (Exception,)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None  # automatic redirects disabled: never leave the given URL


def _no_proxy_opener() -> urllib.request.OpenerDirector:
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)


def _limits(worker: dict[str, Any], overrides: dict[str, Any] | None) -> dict[str, int]:
    source: dict[str, Any] = {}
    for key in ("max_wire_bytes", "max_output_bytes", "max_line_bytes",
                "max_events", "max_error_body_bytes"):
        if worker.get(key) is not None:
            source[key] = worker[key]
    if overrides:
        for key, value in overrides.items():
            if key not in ("max_wire_bytes", "max_output_bytes", "max_line_bytes",
                           "max_events", "max_error_body_bytes"):
                raise ValueError(f"unknown transport limit: {key}")
            source[key] = value
    limits = {
        "max_wire_bytes": source.get("max_wire_bytes", LIMITS["MAX_WIRE_BYTES"]),
        "max_output_bytes": source.get("max_output_bytes", LIMITS["MAX_OUTPUT_BYTES"]),
        "max_line_bytes": source.get("max_line_bytes", LIMITS["MAX_LINE_BYTES"]),
        "max_error_body_bytes": source.get("max_error_body_bytes",
                                           LIMITS["MAX_ERROR_BODY_BYTES"]),
        "max_events": source.get("max_events",
                                 max_events_for(LIMITS["MAX_OUTPUT_TOKENS"])),
    }
    for key, value in limits.items():
        if type(value) is not int or value < 1:
            raise ValueError(f"{key} must be a positive integer")
    return limits


def _record(outcome: str, *, dispatch_class: str, http_status: int = 0,
            content_type: str | None = None, result: dict | None = None,
            acc: Any = None, streamed_used: bool = False, attempt_id: str | None = None,
            error: str | None = None, guard_ops: list | None = None,
            guard_errors: list | None = None, callback_errors: list | None = None) -> dict:
    record: dict[str, Any] = {
        "streamed": streamed_used,
        "http_status": http_status,
        "content_type": content_type,
        "outcome": outcome,
        "code": result.get("code") if result else None,
        "completion": result.get("completion", "NONE") if result else "NONE",
        "finish_reason": result.get("finish_reason") if result else None,
        "content_text": None,
        "reasoning_text": None,
        "hash_scope": result.get("hash_scope") if result else None,
        "content_sha256": result.get("content_sha256") if result else None,
        "reasoning_sha256": result.get("reasoning_sha256") if result else None,
        "provider_usage": result.get("provider_usage") if result else None,
        "provider_timings": result.get("provider_timings") if result else None,
        "returned_model": result.get("returned_model") if result else None,
        "stream_result_id": stream_id(attempt_id) if (streamed_used and attempt_id
                                                      and outcome == "COMPLETED") else None,
        "dispatch_class": dispatch_class,
        "guard_ops": guard_ops or [],
        "guard_errors": guard_errors or [],
        "callback_errors": callback_errors or [],
        "error": error,
        "transport": {"one_attempt": True,
                      "wire_bytes_observed": result.get("wire_bytes_observed", 0) if result else 0,
                      "read_hint_violations": (result.get("wire", {}).get("read_hint_violations")
                                               if result else 0),
                      "bytes_after_abort": (result.get("wire", {}).get("bytes_after_abort")
                                            if result else 0)},
        "accounting": result,
    }
    if acc is not None and not getattr(acc, "error_body", False):
        try:
            record["content_text"] = acc.text()
            record["reasoning_text"] = acc.reasoning_text()
        except UnicodeDecodeError:
            pass
    return record


def _pre_record(outcome: str, *, reason: str, guard_ops: list,
                guard_errors: list) -> dict:
    record = _record(outcome, dispatch_class="UNDISPATCHED", error=None,
                     guard_ops=guard_ops, guard_errors=guard_errors)
    record["accounting"] = None
    record["error"] = reason
    return record


def _run_guard(ops: list, errors: list, op: str, fn: Callable | None) -> str | None:
    """Run one guard op; returns refusal reason for before_dispatch, else None."""
    if fn is None:
        if op in _REQUIRED_GUARD_KEYS:
            errors.append({"op": op, "status": "error", "detail": "required guard missing"})
        else:
            errors.append({"op": op, "status": "absent", "detail": "optional guard op absent"})
        return None
    try:
        outcome = fn()
    except _GUARD_ERRORS as exc:
        ops.append({"op": op, "status": "uncertain", "detail": f"{type(exc).__name__}: {exc}"})
        errors.append({"op": op, "status": "uncertain", "detail": str(exc)})
        return "GUARD_UNCERTAIN" if op in _REFUSING_OPS else None
    if op in _REFUSING_OPS and outcome not in (None, "", "ALLOW"):
        ops.append({"op": op, "status": "refused", "detail": str(outcome)})
        return str(outcome)
    ops.append({"op": op, "status": "ok", "detail": outcome if outcome else None})
    return None


def attempt(worker: dict[str, Any], user_text: str, *, stream: bool,
            deadline_ts: float, attempt_id: str | None = None,
            cancelled: Callable[[], bool] | None = None, system: str | None = None,
            guard: dict[str, Callable] | None = None, limits: dict[str, int] | None = None,
            on_chunk: Callable[[str], None] | None = None,
            pre_send_freshness: Callable[[], Any] | None = None) -> dict:
    """Run exactly one bounded HTTP attempt and return honest accounting.

    deadline_ts is an absolute monotonic timestamp bounding connection, headers
    and body together. cancelled() is checked before dispatch and between
    reads. guard (optional) is the §A9 seam: {"before_dispatch",
    "mark_dispatched", "mark_uncertain", "mark_completed", "mark_failed"};
    before_dispatch returns a refusal reason or None/raises for uncertainty.

    pre_send_freshness (R1.1c, optional) is the caller's literal-send freshness
    decision: it runs AFTER all potentially blocking preparation above (the
    reservation authority and fleet-policy read happen outside this function,
    before it is even called) and IMMEDIATELY BEFORE the HTTP send — the last
    refusal seam before bytes leave. Truthy return -> GUARD_REFUSED (nothing
    sent, the reservation cleanup runs normally through the caller's guard/
    ExitStack); raise -> GUARD_UNCERTAIN (nothing sent, fail closed). This
    function owns NO freshness policy: the callback is the single semantic
    authority's boundary presence, and no refresh is attempted here.
    """
    guard_ops: list[dict] = []
    guard_errors: list[dict] = []
    callback_errors: list[str] = []
    caps = _limits(worker, limits)
    emitted = 0

    if guard is not None:
        for key in _REQUIRED_GUARD_KEYS:
            if key not in guard:
                raise ValueError(f"guard is missing required op: {key}")

    if cancelled is not None and cancelled():
        _run_guard(guard_ops, guard_errors, "before_dispatch",
                   guard.get("before_dispatch") if guard else None)
        return _pre_record("CANCELLED", reason="request not sent: cancelled before dispatch",
                           guard_ops=guard_ops, guard_errors=guard_errors)

    if guard is not None:
        refusal = _run_guard(guard_ops, guard_errors, "before_dispatch",
                             guard.get("before_dispatch"))
        if refusal == "GUARD_UNCERTAIN":
            return _pre_record("GUARD_UNCERTAIN",
                               reason="request not sent: guard outcome uncertain",
                               guard_ops=guard_ops, guard_errors=guard_errors)
        if refusal is not None:
            return _pre_record("GUARD_REFUSED", reason=f"request not sent: {refusal}",
                               guard_ops=guard_ops, guard_errors=guard_errors)

    try:
        body_obj = request_mod.build_request_body(worker, user_text,
                                                  stream=stream, system=system)
    except Exception as exc:
        return _pre_record("TRANSPORT_FAILED",
                           reason=f"request construction failed: {type(exc).__name__}: {exc}",
                           guard_ops=guard_ops, guard_errors=guard_errors)
    data = request_mod.encode_body(body_obj)

    remaining = deadline_ts - time.monotonic()
    if remaining <= 0:
        return _pre_record("DEADLINE_REFUSED",
                           reason="request not sent: deadline already expired",
                           guard_ops=guard_ops, guard_errors=guard_errors)

    if guard is not None:
        _run_guard(guard_ops, guard_errors, "mark_dispatched", guard.get("mark_dispatched"))
        if any(e["op"] == "mark_dispatched"
               and e["status"] in ("error", "uncertain") for e in guard_errors):
            # Dispatch authorization is uncertain: do not send. No fabricated dispatch.
            return _pre_record("GUARD_UNCERTAIN",
                               reason="request not sent: dispatch marking uncertain",
                               guard_ops=guard_ops, guard_errors=guard_errors)

    # R1.1c literal-send freshness boundary: the LAST refusal seam before the
    # HTTP send, after every potentially blocking operation of this attempt.
    # Nothing blocking runs between this check and the request below.
    if pre_send_freshness is not None:
        ps_refusal = _run_guard(guard_ops, guard_errors, _PRE_SEND_OP, pre_send_freshness)
        if ps_refusal is not None:
            outcome = "GUARD_UNCERTAIN" if ps_refusal == "GUARD_UNCERTAIN" else "GUARD_REFUSED"
            return _pre_record(outcome,
                               reason=f"request not sent: {ps_refusal}",
                               guard_ops=guard_ops, guard_errors=guard_errors)

    req = urllib.request.Request(
        worker["base"].rstrip("/") + "/chat/completions", data=data,
        headers={"Accept": "text/event-stream" if stream else "application/json",
                 "Content-Type": "application/json", "User-Agent": _USER_AGENT},
        method="POST")

    def on_cancel() -> None:
        if guard is not None:
            _run_guard(guard_ops, guard_errors, "mark_uncertain", guard.get("mark_uncertain"))
            _run_guard(guard_ops, guard_errors, "mark_failed", guard.get("mark_failed"))

    def on_timeout() -> None:
        on_cancel()

    def cancelled_now() -> bool:
        return bool(cancelled()) if cancelled is not None else False

    try:
        opener = _no_proxy_opener()
        with opener.open(req, timeout=remaining) as response:
            status = int(getattr(response, "status", 200) or 200)
            ctype = str(response.headers.get("Content-Type", "")).lower()
            err_body = status >= 400
            if err_body:
                acc: Any = BodyAccumulator(max_wire_bytes=caps["max_error_body_bytes"],
                                           max_output_bytes=caps["max_output_bytes"],
                                           error_body=True)
            elif stream and "text/event-stream" in ctype:
                acc = StreamAccumulator(max_wire_bytes=caps["max_wire_bytes"],
                                        max_output_bytes=caps["max_output_bytes"],
                                        max_events=caps["max_events"],
                                        max_line_bytes=caps["max_line_bytes"])
            else:
                acc = BodyAccumulator(max_wire_bytes=caps["max_wire_bytes"],
                                      max_output_bytes=caps["max_output_bytes"])

            reader.narrow_socket_timeout(response, reader.READ_POLL_SECONDS)

            def after_chunk() -> None:
                nonlocal emitted
                if on_chunk is None or acc.aborted or not isinstance(acc, StreamAccumulator):
                    return
                text = acc.text()
                if len(text) > emitted:
                    try:
                        on_chunk(text[emitted:])
                    except Exception as exc:
                        callback_errors.append(f"{type(exc).__name__}: {exc}")
                    emitted = len(text)

            original_feed = acc.feed

            def feed_then_note(chunk: bytes) -> None:
                original_feed(chunk)
                after_chunk()

            acc.feed = feed_then_note  # type: ignore[method-assign]
            result = reader.read_response(
                response, acc, cancelled=cancelled_now,
                on_timeout=on_timeout, on_cancel=on_cancel,
                deadline_exceeded=lambda: (time.monotonic() >= deadline_ts),
                poll_seconds=_READ_POLL_SECONDS, deadline_ts=deadline_ts)

        outcome = result["outcome"]
        if guard is not None:
            if outcome == "COMPLETED":
                _run_guard(guard_ops, guard_errors, "mark_completed",
                           guard.get("mark_completed"))
            else:
                _run_guard(guard_ops, guard_errors, "mark_uncertain",
                           guard.get("mark_uncertain"))
                _run_guard(guard_ops, guard_errors, "mark_failed", guard.get("mark_failed"))
        return _record(outcome, dispatch_class="DISPATCHED", http_status=status,
                       content_type=ctype, result=result, acc=acc,
                       streamed_used=bool(stream and "text/event-stream" in ctype
                                          and not err_body),
                       attempt_id=attempt_id, guard_ops=guard_ops,
                       guard_errors=guard_errors, callback_errors=callback_errors)
    except urllib.error.HTTPError as exc:
        err_acc: Any = BodyAccumulator(max_wire_bytes=caps["max_error_body_bytes"],
                                       max_output_bytes=caps["max_output_bytes"],
                                       error_body=True)
        reader.narrow_socket_timeout(exc, reader.READ_POLL_SECONDS)
        try:
            # The error body is inside the same total deadline: poll mode plus
            # the absolute deadline bound each read by min(poll, remaining),
            # so a stalled error body cannot outlive the deadline either.
            result = reader.read_response(exc, err_acc, cancelled=cancelled_now,
                                          on_timeout=on_timeout, on_cancel=on_cancel,
                                          deadline_exceeded=lambda: (time.monotonic() >= deadline_ts),
                                          poll_seconds=_READ_POLL_SECONDS,
                                          deadline_ts=deadline_ts)
        finally:
            reader.close_quietly(exc)
        ctype = str(getattr(exc, "headers", {}).get("Content-Type", "")).lower() \
            if getattr(exc, "headers", None) else None
        if guard is not None:
            _run_guard(guard_ops, guard_errors, "mark_uncertain", guard.get("mark_uncertain"))
            _run_guard(guard_ops, guard_errors, "mark_failed", guard.get("mark_failed"))
        return _record("BAD_RESPONSE", dispatch_class="DISPATCHED",
                       http_status=int(exc.code or 0), content_type=ctype,
                       result=result, acc=err_acc, attempt_id=attempt_id,
                       error=f"HTTP {exc.code}: {exc.reason}", guard_ops=guard_ops,
                       guard_errors=guard_errors, callback_errors=callback_errors)
    except socket.timeout:
        error = "timeout: response not fully received before deadline"
        if guard is not None:
            _run_guard(guard_ops, guard_errors, "mark_uncertain", guard.get("mark_uncertain"))
            _run_guard(guard_ops, guard_errors, "mark_failed", guard.get("mark_failed"))
        return _record("TIMEOUT", dispatch_class="POTENTIALLY_DISPATCHED",
                       error=error, guard_ops=guard_ops, guard_errors=guard_errors)
    except (urllib.error.URLError, OSError) as exc:
        error = f"{type(exc).__name__}: {exc}"
        outcome = "CANCELLED" if cancelled_now() else "TRANSPORT_FAILED"
        if guard is not None:
            _run_guard(guard_ops, guard_errors, "mark_uncertain", guard.get("mark_uncertain"))
            _run_guard(guard_ops, guard_errors, "mark_failed", guard.get("mark_failed"))
        return _record(outcome, dispatch_class="POTENTIALLY_DISPATCHED",
                       error=error, guard_ops=guard_ops, guard_errors=guard_errors)


def guarded_attempt(worker: dict[str, Any], user_text: str, *, guard: dict[str, Callable],
                    **kwargs) -> dict:
    """The §A9 composition: identical attempt, guard required, never defaulted."""
    if not guard:
        raise ValueError("guarded_attempt requires an explicit guard; there is no "
                         "permissive default")
    return attempt(worker, user_text, guard=guard, **kwargs)


def request_started_at() -> str:
    """Wall-clock ISO-8601 label for the caller's own records (UTC)."""
    return datetime.now(timezone.utc).isoformat()
