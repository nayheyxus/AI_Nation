"""Optional best-effort passive capture. All disk I/O belongs to one daemon writer.

No prompts, responses, credentials, or request messages enter this module.
Queue overflow, contention and persistence failures lose evidence, not inference.
"""
from __future__ import annotations

import os
import queue
import threading
import uuid
from pathlib import Path

from adapters.evidence_contracts import identifier, utc_now
from adapters.performance_evidence import Store, make_record

_queue = queue.Queue(maxsize=64)
# O(1) token bookkeeping only ? never held across slow evidence work.
# finish() always releases under this lock so completed requests cannot leak.
_active_lock = threading.Lock()
# traffic / stats / writer ? may be contested; inference never blocks on it.
_lock = threading.Lock()
_writer = None
_active = {}  # bounded request tokens, not lifecycle leases
_traffic = {}
_stats = {"queued": 0, "dropped": 0, "write_failed": 0, "written": 0}
MAX_ACTIVE = 128
MAX_NODES = 32


def store_path():
    return Path(os.environ.get("CC_EVIDENCE_PATH") or
                Path(__file__).resolve().parents[1] / "data" / "performance-evidence-v1.json")


def _drain():
    store = Store(store_path())
    while True:
        record = _queue.get()
        try:
            store.append(record)
            with _lock:
                _stats["written"] += 1
        except Exception:
            with _lock:
                _stats["write_failed"] += 1
        finally:
            _queue.task_done()


def _bump_dropped():
    if _lock.acquire(blocking=False):
        try:
            _stats["dropped"] += 1
        finally:
            _lock.release()


def begin(worker):
    """Called only around an actual dispatched stream; never from an evidence GET."""
    node = identifier(worker["id"])
    # Non-blocking: begin failure loses evidence only.
    if not _active_lock.acquire(blocking=False):
        return None
    try:
        if len(_active) >= MAX_ACTIVE:
            _bump_dropped()
            return None
        # traffic/stats under separate lock; same acquire order as finish/snapshot.
        if not _lock.acquire(blocking=False):
            return None
        try:
            if node not in _traffic and len(_traffic) >= MAX_NODES:
                _stats["dropped"] += 1
                return None
            token = uuid.uuid4().hex
            _active[token] = node
            _traffic.setdefault(node, {"last_activity_at": None})
            return token
        finally:
            _lock.release()
    finally:
        _active_lock.release()


def chunk(token):
    if token is None:
        return
    # Confirm token still live under active lock, then best-effort traffic touch.
    with _active_lock:
        node = _active.get(token)
    if not node:
        return
    if not _lock.acquire(blocking=False):
        return
    try:
        if node in _traffic:
            _traffic[node]["last_activity_at"] = utc_now()
    finally:
        _lock.release()


def _identity_facts_for(worker):
    """Best-effort passive identity only; failures become empty facts."""
    try:
        if worker.get("id") == "SUPERBRAIN":
            from adapters import superbrain
            return superbrain.execution_identity_facts()
    except Exception:
        return {}
    return {}


def finish(token, worker, metrics, report, config, input_chars, source="ask.query_worker_stream"):
    global _writer
    if token is None:
        return
    # B1: token release is O(1) under _active_lock and NEVER skipped.
    # Slow holders of _lock (evidence/stats) cannot stall or leak tokens.
    with _active_lock:
        node = _active.pop(token, None)
    if node is None:
        return
    # Best-effort traffic stamp; contention drops the stamp, not the token release.
    if isinstance(report, dict) and report.get("ok") is True:
        if _lock.acquire(blocking=False):
            try:
                if node in _traffic:
                    _traffic[node]["last_activity_at"] = utc_now()
            finally:
                _lock.release()
    try:
        record = make_record(worker, metrics, report, config, source_id=token,
                             input_chars=input_chars, identity_facts=_identity_facts_for(worker),
                             source=source)
        if _lock.acquire(blocking=False):
            try:
                if _writer is None or not _writer.is_alive():
                    _writer = threading.Thread(target=_drain, name="passive-evidence-writer", daemon=True)
                    _writer.start()
                _stats["queued"] += 1
            finally:
                _lock.release()
        _queue.put_nowait(record)
    except Exception:
        _bump_dropped()


def finish_unary(worker, report, config, input_chars, source="ask.query_worker"):
    """Passive capture for non-stream query_worker completions."""
    try:
        token = begin(worker)
        latency = report.get("latency_ms") if isinstance(report, dict) else None
        metrics = {"unary": True, "total_latency_ms": latency}
        finish(token, worker, metrics, report if isinstance(report, dict) else {},
               config, input_chars, source=source)
    except Exception:
        _bump_dropped()


def snapshot():
    with _active_lock:
        active_values = list(_active.values())
    with _lock:
        at = utc_now()
        nodes = {node: {"last_activity_at": v["last_activity_at"], "sampled_at": at,
                        "active_requests": sum(n == node for n in active_values)}
                 for node, v in _traffic.items()}
        return {"nodes": nodes, "capture": dict(_stats), "queue_depth": _queue.qsize(),
                "coverage": "Ask stream/unary and Model Lab stream; best effort, process-local activity"}
