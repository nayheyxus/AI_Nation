"""Unit-specific bounded accumulation of provider responses (correction 5). Pure.

No sockets here: a (future, separately authorised) transport feeds the bytes
it has ALREADY read. Four units are bounded independently, each checked
BEFORE the corresponding bytes are retained:

  unit              limit              guarantee
  ----------------  -----------------  ---------------------------------------------
  wire bytes        max_wire_bytes     observed <= cap + 1 IF the reader honours
                                       read_hint(); otherwise the exact overshoot and
                                       the number of hint violations are reported.
                                       Bytes of the overflowing chunk are never parsed.
  pending line      max_line_bytes     the pending (newline-less) buffer never exceeds
                                       the cap; the rejected segment is not buffered.
  retained output   max_output_bytes   retained content+reasoning bytes never exceed
                                       the cap (a delta that would overflow is
                                       rejected whole, never partially appended).
  events            max_events         accepted events never exceed the cap; the
                                       first excess event is counted, not parsed.

There is no cross-unit "cap + 1" claim. Accounting distinguishes a COMPLETE
response (provider usage reported) from an OBSERVED PREFIX (only measured
bytes, no token counts, no usage).
"""
from __future__ import annotations

import hashlib
import json

from fabric.contracts import LIMITS

READ_CHUNK = 65536


class _Common:
    def __init__(self, *, max_wire_bytes: int, max_output_bytes: int, wire_code: str = "CAP_EXCEEDED_WIRE"):
        self.max_wire, self.max_output, self.wire_code = max_wire_bytes, max_output_bytes, wire_code
        self.wire_observed = 0
        self.hint_violations = 0
        self.bytes_after_abort = 0
        self.aborted = False
        self.outcome = None
        self.code = None
        self.content = bytearray()
        self.reasoning = bytearray()
        self._content_hash = hashlib.sha256()
        self._reasoning_hash = hashlib.sha256()
        self.rejected_delta_bytes = 0
        self.finish_reason = None
        self.usage = None
        self.timings = None
        self.returned_model = None
        self.complete = False

    # ---- wire -----------------------------------------------------------------
    def read_hint(self) -> int:
        """Largest read the transport should request next (0 once aborted)."""
        if self.aborted:
            return 0
        return max(0, min(READ_CHUNK, self.max_wire - self.wire_observed + 1))

    def _admit_wire(self, chunk: bytes) -> bool:
        if self.aborted:
            self.bytes_after_abort += len(chunk)
            return False
        if len(chunk) > self.read_hint():
            self.hint_violations += 1
        self.wire_observed += len(chunk)
        if self.wire_observed > self.max_wire:
            self._abort("CAP_EXCEEDED", self.wire_code)
            return False
        return True

    # ---- output ---------------------------------------------------------------
    def _retain(self, text: str, reasoning: bool) -> bool:
        data = text.encode("utf-8")
        if len(self.content) + len(self.reasoning) + len(data) > self.max_output:
            self.rejected_delta_bytes += len(data)
            self._abort("CAP_EXCEEDED", "CAP_EXCEEDED_OUTPUT")
            return False
        (self.reasoning if reasoning else self.content).extend(data)
        (self._reasoning_hash if reasoning else self._content_hash).update(data)
        return True

    def _abort(self, outcome: str, code: str | None) -> None:
        if not self.aborted:
            self.aborted, self.outcome, self.code = True, outcome, code

    def interrupt(self, outcome: str) -> None:
        """Transport-side termination: TIMEOUT | CANCELLED | INTERRUPTED | TRANSPORT_FAILED."""
        if outcome not in ("TIMEOUT", "CANCELLED", "INTERRUPTED", "TRANSPORT_FAILED"):
            raise ValueError(outcome)
        self._abort(outcome, None)

    def text(self) -> str:
        return self.content.decode("utf-8")

    def reasoning_text(self) -> str:
        return self.reasoning.decode("utf-8")

    def _accounting(self, extra: dict) -> dict:
        retained = len(self.content) + len(self.reasoning)
        if self.complete:
            completion = "COMPLETE"
        else:
            completion = "PREFIX" if retained else "NONE"
        wire_abort = self.code in ("CAP_EXCEEDED_WIRE", "CAP_EXCEEDED_ERROR_BODY")
        return {
            "completion": completion, "outcome": self.outcome or ("COMPLETED" if self.complete else "BAD_RESPONSE"),
            "code": self.code,
            "wire_bytes_observed": self.wire_observed,
            "wire": {"unit": "raw response body bytes", "cap": self.max_wire, "observed": self.wire_observed,
                     "overshoot": max(0, self.wire_observed - self.max_wire),
                     "read_hint_violations": self.hint_violations,
                     "bytes_after_abort": self.bytes_after_abort,
                     "size_lower_bound": self.wire_observed if wire_abort else None},
            "output": {"unit": "retained UTF-8 bytes (content+reasoning)", "cap": self.max_output,
                       "retained_bytes": retained, "content_bytes": len(self.content),
                       "reasoning_bytes": len(self.reasoning), "rejected_delta_bytes": self.rejected_delta_bytes,
                       "size_lower_bound": retained + self.rejected_delta_bytes
                       if self.code == "CAP_EXCEEDED_OUTPUT" else None},
            "content_sha256": self._content_hash.hexdigest(),
            "reasoning_sha256": self._reasoning_hash.hexdigest(),
            "hash_scope": "COMPLETE_OUTPUT" if self.complete else "OBSERVED_PREFIX",
            "provider_usage": self.usage if self.complete else None,
            "provider_usage_absent_reason": None if (self.complete and self.usage is not None)
            else ("NOT_SENT" if self.complete else "PREFIX"),
            "provider_timings": self.timings if self.complete else None,
            "finish_reason": self.finish_reason, "returned_model": self.returned_model,
            **extra,
        }


class StreamAccumulator(_Common):
    """OpenAI-compatible SSE (chat.completion.chunk) accumulation."""

    def __init__(self, *, max_wire_bytes: int, max_output_bytes: int, max_events: int,
                 max_line_bytes: int = LIMITS["MAX_LINE_BYTES"]):
        super().__init__(max_wire_bytes=max_wire_bytes, max_output_bytes=max_output_bytes)
        self.max_events, self.max_line = max_events, max_line_bytes
        self.pending = bytearray()
        self.pending_at_abort = None
        self.rejected_segment_bytes = 0
        self.events_accepted = 0
        self.events_seen = 0
        self.done = False

    def feed(self, chunk: bytes) -> None:
        if not self._admit_wire(chunk) or self.done:
            return
        parts = chunk.split(b"\n")
        for i, seg in enumerate(parts):
            if self.aborted or self.done:
                return
            last = i == len(parts) - 1
            if len(self.pending) + len(seg) > self.max_line:
                self.pending_at_abort = len(self.pending)
                self.rejected_segment_bytes = len(seg)
                self._abort("CAP_EXCEEDED", "CAP_EXCEEDED_LINE")
                return
            if last:
                self.pending.extend(seg)        # no newline yet: stays pending (bounded)
            else:
                line = bytes(self.pending) + seg
                self.pending.clear()
                self._line(line)

    def _line(self, raw: bytes) -> None:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line or line.startswith(":"):
            return
        if not line.startswith("data:"):
            self._abort("BAD_RESPONSE", "MALFORMED_STREAM")
            return
        payload = line[5:].strip()
        if payload == "[DONE]":
            self.done = True
            return
        self.events_seen += 1
        if self.events_accepted >= self.max_events:
            self._abort("CAP_EXCEEDED", "CAP_EXCEEDED_EVENTS")
            return
        self.events_accepted += 1
        try:
            event = json.loads(payload)
        except ValueError:
            self._abort("BAD_RESPONSE", "MALFORMED_STREAM")
            return
        if not isinstance(event, dict):
            self._abort("BAD_RESPONSE", "MALFORMED_STREAM")
            return
        if event.get("error"):
            self._abort("BAD_RESPONSE", "PROVIDER_STREAM_ERROR")
            return
        self.returned_model = event.get("model") or self.returned_model
        self.usage = event.get("usage") or self.usage
        self.timings = event.get("timings") or self.timings
        choices = event.get("choices") or []
        if not isinstance(choices, list) or not choices:
            return
        choice = choices[0] if isinstance(choices[0], dict) else {}
        self.finish_reason = choice.get("finish_reason") or self.finish_reason
        delta = choice.get("delta") or {}
        if not isinstance(delta, dict):
            self._abort("BAD_RESPONSE", "MALFORMED_STREAM")
            return
        reasoning = delta.get("reasoning_content") or delta.get("reasoning") or ""
        content = delta.get("content") or ""
        if not isinstance(reasoning, str) or not isinstance(content, str):
            self._abort("BAD_RESPONSE", "MALFORMED_STREAM")
            return
        if reasoning and not self._retain(reasoning, True):
            return
        if content:
            self._retain(content, False)

    def eof(self) -> dict:
        if not self.aborted and not self.done and self.pending:
            line, self.pending = bytes(self.pending), bytearray()
            self._line(line)
        if not self.aborted:
            if self.finish_reason is None:
                self._abort("BAD_RESPONSE", "STREAM_ENDED_WITHOUT_FINISH")
            else:
                self.complete = True
                self.outcome = "COMPLETED"
        return self.result()

    def result(self) -> dict:
        return self._accounting({
            "line": {"unit": "pending SSE line bytes", "cap": self.max_line,
                     "pending_bytes": len(self.pending),
                     "pending_bytes_at_abort": self.pending_at_abort,
                     "rejected_segment_bytes": self.rejected_segment_bytes},
            "events": {"unit": "SSE data events", "cap": self.max_events,
                       "accepted": self.events_accepted, "seen": self.events_seen},
        })


class BodyAccumulator(_Common):
    """Non-streaming JSON body (or an HTTP error body with its own cap/code)."""

    def __init__(self, *, max_wire_bytes: int, max_output_bytes: int, error_body: bool = False):
        super().__init__(max_wire_bytes=max_wire_bytes, max_output_bytes=max_output_bytes,
                         wire_code="CAP_EXCEEDED_ERROR_BODY" if error_body else "CAP_EXCEEDED_WIRE")
        self.error_body = error_body
        self.body = bytearray()

    def feed(self, chunk: bytes) -> None:
        if self._admit_wire(chunk):
            self.body.extend(chunk)          # bounded by the wire cap

    def eof(self) -> dict:
        if not self.aborted and not self.error_body:
            try:
                doc = json.loads(bytes(self.body).decode("utf-8"))
                choice = (doc.get("choices") or [])[0]
                message = choice.get("message") or {}
                content = message.get("content") or ""
                reasoning = message.get("reasoning_content") or ""
                if not isinstance(content, str) or not isinstance(reasoning, str):
                    raise TypeError
            except (ValueError, TypeError, AttributeError, IndexError, UnicodeDecodeError):
                self._abort("BAD_RESPONSE", "MALFORMED_BODY")
            else:
                self.returned_model, self.usage, self.timings = doc.get("model"), doc.get("usage"), doc.get("timings")
                self.finish_reason = choice.get("finish_reason")
                if (not reasoning or self._retain(reasoning, True)) and (not content or self._retain(content, False)):
                    self.complete, self.outcome = True, "COMPLETED"
        elif not self.aborted:
            self._abort("BAD_RESPONSE", None)   # an error body is never an answer
        return self._accounting({})
