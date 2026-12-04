"""Durable, explicit caller boundary for one Fabric task. No default fleet/route.

The accepted executor owns selection, gates, retries and commit resolution.
This adapter owns task identity, audit retention and task-result projection.
A durable claim precedes ANY callback. Replays never execute again, including
after an unknown/crashed dispatch; an unfinished claim requires inspection.
This is at-most-once task admission, not an exactly-once remote inference claim.
"""
from __future__ import annotations

import copy
import hashlib
import json
import sqlite3
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from adapters import task_result
from fabric import offers
from fabric_runtime import execute

SCHEMA = "sb.task-artifact/v1"


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


class TaskStore:
    """Caller-selected local SQLite task ledger; never a resource authority.

    Connections are closed explicitly (including on Windows). The primary key
    arbitrates concurrent callers/processes. No claim expiration or automatic
    takeover: a crash must never cause an uncertain model request to be replayed.
    """

    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS fabric_tasks "
                       "(task_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, "
                       "request TEXT NOT NULL, artifact TEXT)")
            db.execute("CREATE TABLE IF NOT EXISTS fabric_task_audit "
                       "(seq INTEGER PRIMARY KEY, task_id TEXT NOT NULL, record TEXT NOT NULL)")

    def _connect(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.execute("PRAGMA synchronous=FULL")
        return db

    def claim(self, task_id, request):
        if not isinstance(task_id, str) or not task_id or len(task_id) > 128:
            raise ValueError("task_id must be a nonempty string of at most 128 characters")
        serialized = canonical(request)
        fingerprint = hashlib.sha256(serialized.encode()).hexdigest()
        with closing(self._connect()) as db, db:
            cursor = db.execute("INSERT OR IGNORE INTO fabric_tasks VALUES (?, ?, ?, NULL)",
                                (task_id, fingerprint, serialized))
            if cursor.rowcount == 1:
                return None
            old, artifact = db.execute("SELECT fingerprint, artifact FROM fabric_tasks WHERE task_id=?",
                                       (task_id,)).fetchone()
            if old != fingerprint:
                return {"code": "TASK_ID_CONFLICT", "artifact": None, "replayed": False}
            if artifact is None:
                return {"code": "TASK_IN_PROGRESS_OR_UNCERTAIN", "artifact": None, "replayed": True}
            return {"code": "REPLAYED", "artifact": json.loads(artifact), "replayed": True}

    def append(self, task_id, record):
        with closing(self._connect()) as db, db:
            db.execute("INSERT INTO fabric_task_audit(task_id, record) VALUES (?, ?)",
                       (task_id, canonical(record)))

    def inspect(self, task_id):
        with closing(self._connect()) as db:
            row = db.execute("SELECT request, artifact FROM fabric_tasks WHERE task_id=?", (task_id,)).fetchone()
            if row is None:
                return None
            audit = [json.loads(r[0]) for r in db.execute(
                "SELECT record FROM fabric_task_audit WHERE task_id=? ORDER BY seq", (task_id,))]
        return {"request": json.loads(row[0]), "artifact": json.loads(row[1]) if row[1] else None,
                "status": "TERMINAL" if row[1] else "IN_PROGRESS_OR_UNCERTAIN", "audit": audit}

    def finish(self, task_id, artifact):
        with closing(self._connect()) as db, db:
            db.execute("UPDATE fabric_tasks SET artifact=? WHERE task_id=? AND artifact IS NULL",
                       (canonical(artifact), task_id))


def run_task(*, store, task_id, graph, envelope, offer_source, resolve_endpoint,
             budget_evidence, guarded_transport, roles_doc, binding_id,
             execution_label, cancelled=None, refusal_exceptions=(), refresh_offers=None,
             clock=time.monotonic, wall_now=utc_now):
    """Run once with the SAME explicit dependencies as the accepted executor.

    binding_id identifies the caller's trusted endpoint/policy configuration;
    change it when that configuration changes. No URL/provider is accepted from
    model output. This function is internal and is not wired to server.py.
    The timings exclude initial ledger admission and final artifact publication.
    They include intermediate durable audit writes, probes, guards and transport.
    """
    if not binding_id or not execution_label:
        raise ValueError("explicit binding_id and execution_label required")
    request = copy.deepcopy({"schema": SCHEMA, "graph": graph, "envelope": envelope,
                             "budget_evidence": budget_evidence, "roles_doc": roles_doc,
                             "binding_id": binding_id, "execution_label": execution_label})
    previous = store.claim(task_id, request)
    if previous:
        return previous
    # Freeze caller-owned inputs for both the fingerprint and this execution.
    graph, envelope = request["graph"], request["envelope"]
    start, started_at = clock(), wall_now()
    snapshots, boundaries = [], {}

    def observe(now):
        begin = clock()
        snapshot = {"started_ms": (begin - start) * 1000, "requested_at": now}
        snapshots.append(snapshot)
        try:
            rows = copy.deepcopy(list(offer_source(now) or []))
            snapshot["offers"] = rows
            return rows
        except Exception as exc:
            snapshot["error"] = type(exc).__name__
            raise
        finally:
            snapshot["elapsed_ms"] = (clock() - begin) * 1000
            store.append(task_id, {"kind": "OBSERVATION", **snapshot})

    def refresh(stale, now):
        rows = refresh_offers(stale, now)
        store.append(task_id, {"kind": "REFRESH", "at": wall_now(), "offers": rows})
        return rows

    def transport(worker, text, **kw):
        aid = kw["attempt_id"]
        boundary = {"attempt_id": aid, "host": worker.get("id"),
                    "configured_model": worker.get("model"), "started_ms": (clock() - start) * 1000,
                    "request_sha256": hashlib.sha256(text.encode()).hexdigest()}
        boundaries[aid] = boundary
        # If persistence fails, the callback is never invoked. If the process
        # dies after this write, replay is still refused by the durable claim.
        store.append(task_id, {"kind": "TRANSPORT_ENTERED", **boundary})
        begin = clock()
        try:
            record = guarded_transport(worker, text, **kw)
            # Keep bounded observable output, not provider reasoning/system prompts.
            boundary.update({k: record.get(k) for k in (
                "content_text", "returned_model", "completion", "outcome", "dispatch_class",
                "http_status", "provider_timings")})
            return record
        except BaseException as exc:
            boundary["error"] = type(exc).__name__
            raise
        finally:
            boundary["transport_ms"] = (clock() - begin) * 1000
            store.append(task_id, {"kind": "TRANSPORT_RETURNED", **boundary})

    # Do not catch unknown executor/callback failures and call them completed.
    # inspect() retains the partial audit and the durable admission blocks replay.
    runtime = execute(graph, envelope, offer_source=observe, resolve_endpoint=resolve_endpoint,
                      budget_evidence=request["budget_evidence"], guarded_transport=transport,
                      roles_doc=request["roles_doc"], cancelled=cancelled,
                      refusal_exceptions=refusal_exceptions, clock=clock, wall_now=wall_now,
                      refresh_offers=refresh if refresh_offers else None,
                      pre_send_freshness=lambda off: None if offers.dispatch_fresh(off, now=wall_now())
                      else "OFFER_STALE")
    total_ms = (clock() - start) * 1000
    result = runtime.get("result") or {}
    stages = []
    attempts = runtime["attempts"]
    for i, attempt in enumerate(attempts):
        snapshot = snapshots[i]
        end_ms = snapshots[i + 1]["started_ms"] if i + 1 < len(snapshots) else total_ms
        boundary = boundaries.get(attempt["attempt_id"], {})
        stages.append({"stage": attempt["node"], "attempt_id": attempt["attempt_id"],
                       "outcome": attempt["outcome"], "code": attempt["code"],
                       "dispatch_class": attempt["dispatch_class"],
                       "host": attempt["selection"].get("offer_node"),
                       "observed_model": attempt["selection"].get("observed_model"),
                       "returned_model": attempt["dispatch"].get("returned_model"),
                       "output": boundary.get("content_text"), "gates": attempt["gates"],
                       "disposition": result.get("dispositions", {}).get(attempt["attempt_id"]),
                       "budget": attempt["selection"].get("budget"),
                       "rejections": attempt["selection"].get("rejections", []),
                       "elapsed_ms": end_ms - snapshot["started_ms"],
                       "observation_ms": snapshot["elapsed_ms"],
                       "transport_ms": boundary.get("transport_ms", 0.0)})
    reached = {s["stage"] for s in stages}
    for node in graph.get("nodes", []):
        if node["id"] not in reached:
            stages.append({"stage": node["id"], "outcome": "NOT_EXECUTED",
                           "reason": runtime.get("skipped", {}).get(node["id"],
                                                                     runtime.get("halt") or runtime.get("rejection")),
                           "elapsed_ms": 0.0, "transport_ms": 0.0})
    completed = [s for s in stages if s["outcome"] == "COMPLETED"]
    dispatched = [s for s in stages if s.get("dispatch_class") in ("DISPATCHED", "POTENTIALLY_DISPATCHED")]
    attempted_nodes = sorted({s["host"] for s in dispatched if s.get("host")})
    verified = [s for s in completed if s.get("returned_model")
                and s["returned_model"].casefold() == str(s["observed_model"]).casefold()]
    nodes = sorted({s["host"] for s in verified if s.get("host")})
    verified_models = sorted({s["returned_model"] for s in completed if s.get("returned_model")
                              and s["returned_model"].casefold() == str(s["observed_model"]).casefold()})
    draft = next((s for s in completed if s["stage"] == "A"), {})
    critic = next((s for s in completed if s["stage"] == "B"), {})
    independent = bool(draft.get("returned_model") and critic.get("returned_model")
                       and draft.get("host") != critic.get("host")
                       and draft["returned_model"].casefold() != critic["returned_model"].casefold()
                       and critic.get("gates", {}).get("grounded_issues_v1") in ("ACTIONABLE", "NOT_ACTIONABLE"))
    mode = ("INDEPENDENT_REVIEW" if independent else "SINGLE_NODE_RESULT" if len(attempted_nodes) == 1
            and runtime.get("answer") else "MULTI_NODE_ATTEMPT_INCOMPLETE" if len(attempted_nodes) > 1
            else "NO_RESULT")
    artifact = {"schema": SCHEMA, "task_id": task_id, "execution_label": execution_label,
                "binding_id": binding_id, "started_at": started_at, "finished_at": wall_now(),
                "question": envelope.get("text"), "graph": graph, "authority": "NONE",
                "state": result.get("state", "FAILED"), "mode": mode,
                "independent_review_completed": independent, "stages": stages,
                "participating_nodes": nodes, "attempted_nodes": attempted_nodes,
                "verified_returned_models": verified_models,
                "observations": snapshots, "transport_records": list(boundaries.values()),
                "runtime": runtime,
                "metrics": {"total_ms": total_ms, "participating_nodes": len(nodes),
                            "attempted_nodes": len(attempted_nodes),
                            "completed_transport_attempts": len(completed),
                            "successful_attempts": sum((s.get("disposition") or {}).get("disposition") != "DISCARDED"
                                                       and s.get("gates", {}).get("completed_v1") != "PARTIAL"
                                                       for s in completed),
                            "refused_attempts": sum(s.get("dispatch_class") == "UNDISPATCHED" for s in stages),
                            "failed_dispatched_attempts": sum(s["outcome"] != "COMPLETED" for s in dispatched),
                            "transport_ms": sum(s["transport_ms"] for s in stages),
                            "orchestration_ms": total_ms - sum(s["transport_ms"] for s in stages)}}
    chosen = runtime.get("answer")
    final = None
    if chosen:
        row = next(s for s in stages if s.get("attempt_id") == chosen["attempt_id"])
        final = {"text": chosen["text"], "node": row["host"], "model": row["returned_model"],
                 "configured_model": row["observed_model"],
                 "identity_evidence": "provider_reported" if row["returned_model"] else "unknown",
                 "partial": chosen["partial"]}
    degraded = artifact["state"] == "DEGRADED" or bool(chosen and graph["template"] == "REFINE" and not independent)
    warnings = list(result.get("warnings", []))
    if graph["template"] == "REFINE" and not independent:
        warnings.append("INDEPENDENT_REVIEW_NOT_COMPLETED")
    artifact["task_result"] = task_result.contract({
        "id": task_id, "state": artifact["state"], "selected_strategy": graph["template"],
        "final_answer": final if not degraded and not (final or {}).get("partial") else None,
        "fallback_answer": final if degraded and not (final or {}).get("partial") else None,
        "partial_answer": final if (final or {}).get("partial") else None,
        "stages": stages, "composition": {"mode": mode, "independent_review": independent},
        "degraded": degraded, "task_warnings": warnings,
        "error": runtime.get("rejection") or (result.get("terminal_code") if not chosen else None),
        "outcome": (result.get("commit") or {}).get("basis"),
        "total_latency_ms": total_ms,
        "stage_latencies_ms": {n["id"]: sum(s["elapsed_ms"] for s in stages if s["stage"] == n["id"])
                               for n in graph.get("nodes", [])}})
    store.finish(task_id, artifact)
    return {"code": "EXECUTED", "replayed": False, "artifact": artifact}
