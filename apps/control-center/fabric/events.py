"""Bounded, versioned graph event log (sb.events/v1). Pure data structure.

Events are telemetry, never authority. Streams are identified by attempt
(stream_id = "str_" + attempt_id) and every NODE_STREAM event is provisional.
At most LIMITS["MAX_EVENTS_PER_GRAPH"] events are kept: once only three slots
remain, non-terminal events are dropped and counted; a single EVENTS_TRUNCATED
marker and terminal GRAPH_* events are always recorded.
"""
from __future__ import annotations

from fabric.commit import stream_id
from fabric.contracts import EVENT_TYPES, LIMITS

TERMINAL = ("GRAPH_COMMITTED", "GRAPH_COMPLETED", "GRAPH_DEGRADED", "GRAPH_FAILED", "GRAPH_CANCELLED",
            "GRAPH_REJECTED")


class EventLog:
    def __init__(self, capacity: int = LIMITS["MAX_EVENTS_PER_GRAPH"]):
        if capacity < 4:
            raise ValueError("capacity")
        self.capacity = capacity
        self.events: list[dict] = []
        self.dropped = 0
        self._seq = 0
        self._marker: dict | None = None

    def _append(self, ev: dict) -> dict:
        self._seq += 1
        ev = {"schema": "sb.events/v1", "seq": self._seq, **ev}
        self.events.append(ev)
        return ev

    def emit(self, type_: str, **fields) -> dict | None:
        if type_ not in EVENT_TYPES or type_ == "EVENTS_TRUNCATED":
            raise ValueError(type_)
        if type_ == "NODE_STREAM":
            if "attempt_id" not in fields:
                raise ValueError("NODE_STREAM requires attempt_id")
            fields = {**fields, "stream_id": stream_id(fields["attempt_id"]), "provisional": True}
        if type_ not in TERMINAL and len(self.events) >= self.capacity - 3:
            self.dropped += 1
            if self._marker is None:
                self._marker = self._append({"type": "EVENTS_TRUNCATED", "detail": {"dropped": 0}})
            self._marker["detail"]["dropped"] = self.dropped
            return None
        if type_ in TERMINAL and len(self.events) >= self.capacity:
            raise OverflowError("terminal event beyond capacity")
        return self._append({"type": type_, **fields})
