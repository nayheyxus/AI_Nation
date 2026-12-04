"""'Ask the Lab' adapter + job tracking.

Wired modes call EXISTING coordinator code:
- AUTO_ROUTE   -> bounded task hints, curated capability, healthy resident model,
                  at most one warm alternate before output
- manual specialist modes -> the same route executor with classification bypassed
- QUALITY      -> warm primary, optional independent review and finalization,
                  preserving a useful primary on degradation
- X1_ONLY      -> coordinator.query_worker_stream(X1_LOCAL, prompt)
- FULL_COUNCIL -> coordinator.run(prompt)   (writes a normal run artifact)

Job stage model:
    RECEIVED -> ROUTING -> CALLING_WORKER -> WORKER_COMPLETE
             -> CRITIQUE -> SYNTHESIZING -> STREAMING
             -> COMPLETE | FAILED | INTERRUPTED

Provider SSE chunks are accumulated into observable job state. Non-streaming
providers reuse the original completed-response path and are labeled honestly.
"""

from __future__ import annotations

import json
import threading
import time
import uuid
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Any

import cc_config
import coordinator
from adapters import auto_route, auto_wake, orchestration, superbrain, task_result, warm_task

try:  # Optional evidence must remain removable and never govern inference.
    from adapters import evidence_capture as _passive_evidence
except Exception:
    _passive_evidence = None


def _evidence_call(method, *args):
    try:
        if _passive_evidence is not None:
            return getattr(_passive_evidence, method)(*args)
    except Exception:
        pass  # Evidence loss cannot fail, reroute, or retry real work.
    return None

STAGES = (
    "RECEIVED", "ROUTING", "WAKING", "CALLING_WORKER", "WORKER_COMPLETE",
    "CRITIQUE", "SYNTHESIZING", "STREAMING", "RESTORING",
    "COMPLETE", "FAILED", "INTERRUPTED",
)
TERMINAL_STATES = frozenset({"COMPLETE", "FAILED", "INTERRUPTED"})

MAX_JOBS = 50
MAX_PROMPT_CHARS = 20_000

_jobs: "OrderedDict[str, dict[str, Any]]" = OrderedDict()
_jobs_lock = threading.Lock()
_council_lock = threading.Lock()  # one full-council run at a time


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def wired_modes() -> dict[str, str]:
    return {
        m["id"]: m.get("strategy") or ""
        for m in cc_config.modes()
        if m.get("wired")
    }


def _new_job(mode: str, prompt: str, *, preserve_existing: bool = False) -> dict[str, Any]:
    policy_snapshot = orchestration.snapshot()
    policy_snapshot["selected_node_auto_wake_allowed"] = None
    job = {
        "id": uuid.uuid4().hex[:12],
        "mode": mode,
        "requested_mode": mode,
        "prompt": prompt,
        "created": _now(),
        "state": "RECEIVED",
        "stages": [{"stage": "RECEIVED", "at": _now(), "detail": None}],
        "result": None,
        "error": None,
        "route_class": None,
        "routing_source": None,
        "preferred_node": None,
        "selected_node": None,
        "fallback_used": False,
        "route_reason": None,
        "node_availability_snapshot": None,
        "route_elapsed_ms": None,
        "route_artifact": None,
        "quality_primary_route": None,
        "preferred_primary": None,
        "selected_primary": None,
        "primary_fallback_used": False,
        "primary_route_reason": None,
        "availability_snapshot": None,
        "critique_status": None,
        "critic_node": None,
        "quality_stage_status": None,
        "quality_stages": None,
        "primary_request": None,
        "primary_raw_response": None,
        "primary_physical_identity": None,
        "critique_request": None,
        "critique_raw_response": None,
        "critic_physical_identity": None,
        "synthesis_request": None,
        "synthesis_raw_response": None,
        "synthesis_physical_identity": None,
        "stage_latencies_ms": None,
        "total_latency_ms": None,
        "stream_status": "NONE",
        "stream_text": "",
        "stream_partial_text": "",
        "stream_metrics": None,
        "stream_physical_identity": None,
        "superbrain_session": None,
        "superbrain_metrics": None,
        "orchestration_policy": policy_snapshot,
        "auto_wake_enabled": policy_snapshot["auto_wake_enabled"],
        "restore_policy": policy_snapshot["restore_after_job"],
        "node_pre_state": None,
        "wake_required": False,
        "wake_requested": False,
        "wake_status": "NONE",
        "wake_latency_ms": None,
        "started_by_ai_nation": False,
        "managed_pid_after_wake": None,
        "restore_required": False,
        "restore_requested": False,
        "restore_status": "NONE",
        "restore_latency_ms": None,
        "node_final_state": None,
        "lifecycle_warnings": [],
        "lifecycle_attempts": [],
    }
    with _jobs_lock:
        if preserve_existing and len(_jobs) >= MAX_JOBS:
            raise ValueError('ASK_JOB_CAPACITY_REACHED')
        _jobs[job["id"]] = job
        while len(_jobs) > MAX_JOBS:
            _jobs.popitem(last=False)
    return job


def _advance(job: dict[str, Any], stage: str, detail: str | None = None) -> None:
    if stage == "COMPLETE" and isinstance(job.get("result"), dict):
        result = job["result"]
        if result.get("possibly_truncated") or result.get("finish_reason") == "length":
            stage = "INTERRUPTED"
            job["stream_partial_text"] = result.get("answer") or job.get("stream_text") or ""
            job.setdefault("task_warnings", []).append("Output is truncated; not a clean completed answer.")
        elif not str(result.get("answer") or "").strip():
            stage = "FAILED"
            job["error"] = "No useful answer produced"
    job["state"] = stage
    job["stages"].append({"stage": stage, "at": _now(), "detail": detail})


def _query_streamed(
        job: dict[str, Any], worker: dict[str, Any], prompt: str,
        system: str | None = None, *, quality_final: bool = False
        ) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any], dict[str, Any]]:
    """Run a real provider stream and expose only its final-answer content."""
    job.update({
        "stream_status": "REQUESTED", "stream_text": "",
        "stream_partial_text": "", "stream_metrics": None,
        "stream_physical_identity": worker.get("id"),
    })
    request_payload = coordinator.build_stream_chat_body(worker, prompt, system)
    # F2: evaluate finish arguments before the provider call so a finally-path
    # expression failure cannot mask a provider exception.
    evidence_request_settings = {k: request_payload[k] for k in (
        "max_tokens", "temperature", "top_p", "seed") if k in request_payload}
    evidence_input_chars = len(prompt)
    evidence_token = _evidence_call("begin", worker)
    first = True

    def on_chunk(chunk: str) -> None:
        nonlocal first
        _evidence_call("chunk", evidence_token)
        if first:
            first = False
            job["stream_status"] = "STREAMING"
            if quality_final and job.get("quality_stage_status"):
                job["quality_stage_status"]["synthesis"] = "STREAMING"
            _advance(job, "STREAMING", f"{worker.get('id')} incremental output")
        job["stream_text"] += chunk

    evidence_metrics, evidence_report = {}, {}
    try:
        report, raw, metrics = coordinator.query_worker_stream(
            worker, prompt, system=system, on_chunk=on_chunk)
        evidence_metrics, evidence_report = metrics, report
    finally:
        # Pass only non-content request settings; no prompt/raw response storage.
        _evidence_call("finish", evidence_token, worker, evidence_metrics, evidence_report,
                       evidence_request_settings, evidence_input_chars)
    job["stream_metrics"] = metrics
    job["stream_physical_identity"] = report.get("worker")
    if metrics.get("stream_completed"):
        job["stream_status"] = "COMPLETE"
        # Normalization is reconstructed from the same stream events. This also
        # handles providers whose useful answer is in reasoning_content.
        job["stream_text"] = report.get("answer") or job["stream_text"]
    elif metrics.get("fallback_used") and report.get("ok"):
        job["stream_status"] = "FALLBACK_COMPLETE"
        job["stream_text"] = report.get("answer") or ""
    elif metrics.get("fallback_used"):
        job["stream_status"] = "FALLBACK_FAILED"
    else:
        job["stream_status"] = "INTERRUPTED"
        job["stream_partial_text"] = job["stream_text"] or report.get("answer") or ""
        if quality_final and job.get("quality_stage_status"):
            job["quality_stage_status"]["synthesis"] = "INTERRUPTED"
    return report, raw, metrics, request_payload


def _run_x1_only(job: dict[str, Any]) -> None:
    # X1_ONLY is a direct single-node mode: eligibility/freshness checks are scoped to the
    # authorized X1 worker only (no MSI/Mac probe, chat-probe or wait as a side effect).
    job["probe_scope"] = ["X1"]
    warm_task.run(job, route="GENERAL", override="X1")


def _local_stream(worker: dict[str, Any], prompt: str, system: str | None,
                  on_chunk) -> dict[str, Any]:
    """One streamed turn against the operator's own endpoint.

    The request body is still built by `coordinator.build_stream_chat_body`, so the
    wire shape stays the application's own. What is skipped is the fleet
    reservation and REINS admission: a single operator talking to their own model
    has no other workload to arbitrate.
    """
    import os
    import urllib.error
    import urllib.request

    body = coordinator.build_stream_chat_body(worker, prompt, system)
    body["stream"] = True
    url = str(worker["base"]).rstrip("/") + "/chat/completions"
    headers = {"Content-Type": "application/json", "Accept": "text/event-stream",
               "User-Agent": "ai-nation-public/0.1"}
    key_env = str(worker.get("apiKeyEnv") or "").strip()
    if key_env:
        key = os.environ.get(key_env, "").strip()
        if key:
            headers["Authorization"] = "Bearer " + key
    request = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"),
                                     headers=headers, method="POST")

    started = time.perf_counter()
    parts: list[str] = []
    reasoning: list[str] = []
    model = None
    finish = None
    usage: dict[str, Any] = {}
    try:
        with urllib.request.urlopen(request, timeout=float(worker.get("timeout_s") or 240)) as response:
            for raw in response:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    chunk = json.loads(data)
                except ValueError:
                    continue
                model = chunk.get("model") or model
                usage = chunk.get("usage") or usage
                for choice in chunk.get("choices") or []:
                    delta = choice.get("delta") or {}
                    piece = delta.get("content") or ""
                    if piece:
                        parts.append(piece)
                        on_chunk(piece)
                    thought = delta.get("reasoning_content") or delta.get("reasoning")
                    if thought:
                        reasoning.append(str(thought))
                    if choice.get("finish_reason"):
                        finish = choice["finish_reason"]
    except urllib.error.HTTPError as exc:
        body_text = ""
        try:
            body_text = exc.read(300).decode("utf-8", "replace").strip()
        except Exception:  # noqa: BLE001 - diagnostics only
            pass
        return {"ok": False,
                "answer": f"HTTP {exc.code} from {url}" + (f": {body_text}" if body_text else ""),
                "http_status": exc.code,
                "latency_ms": round((time.perf_counter() - started) * 1000, 1)}
    except Exception as exc:  # noqa: BLE001 - reported, never invented
        return {"ok": False, "answer": f"could not reach {url}: {exc}",
                "latency_ms": round((time.perf_counter() - started) * 1000, 1)}

    answer = "".join(parts).strip()
    reasoning_used = sum(len(part) for part in reasoning)
    return {
        "ok": bool(answer),
        "answer": answer or ("the endpoint returned no answer text "
                             f"(finish_reason={finish}, {reasoning_used} reasoning characters). "
                             "A reasoning model often spends a small budget on its own reasoning; "
                             "try a larger output limit."),
        "returned_model": model or worker.get("model"),
        "finish_reason": finish,
        "possibly_truncated": finish == "length",
        "latency_ms": round((time.perf_counter() - started) * 1000, 1),
        "usage": usage,
        "reasoning_chars": reasoning_used,
        "http_status": 200,
    }


def _run_local_direct(job: dict[str, Any]) -> None:
    """Public Edition single-computer path: one bounded streamed turn against the
    coordinator's own model.

    There is no fleet to admit a request into and no REINS service to ask, so this
    path calls the operator's own endpoint directly - which is what the X1_ONLY
    strategy documents itself as doing. The laboratory admission path above is
    untouched; a fleet installation keeps using its own modes.
    """
    worker = coordinator.X1_LOCAL
    node = worker.get("id")
    job.update(selected_node=node, preferred_node=node, probe_scope=[node],
               routing_source="LOCAL_DIRECT", stream_status="REQUESTED", stream_text="",
               stream_partial_text="", stream_metrics=None, stream_physical_identity=node)
    _advance(job, "CALLING_WORKER", f"{node}: {worker.get('model')}")
    started = time.perf_counter()
    try:
        def chunk(text: str) -> None:
            if job["stream_status"] != "STREAMING":
                job["stream_status"] = "STREAMING"
                _advance(job, "STREAMING", f"{node} incremental output")
            job["stream_text"] += text

        report = _local_stream(worker, job["prompt"], None, chunk)
        job["stream_metrics"] = {"latency_ms": report.get("latency_ms"),
                                 "usage": report.get("usage")}
        job["result"] = {
            "answer": report.get("answer"),
            "worker": node,
            "model": worker.get("model"),
            "returned_model": report.get("returned_model"),
            "latency_ms": report.get("latency_ms"),
            "warnings": [],
            "possibly_truncated": report.get("possibly_truncated"),
            "finish_reason": report.get("finish_reason"),
            "stream_metrics": job["stream_metrics"],
        }
        job["stream_status"] = "COMPLETE" if report.get("ok") else "INTERRUPTED"
        if not report.get("ok"):
            raise RuntimeError(report.get("answer") or "the endpoint returned no useful content")
        _advance(job, "COMPLETE")
    except Exception as exc:  # a failed job must never crash the server
        job["error"] = f"{type(exc).__name__}: {exc}"
        job["stream_status"] = "INTERRUPTED"
        job["stream_partial_text"] = job.get("stream_text") or ""
        _advance(job, "FAILED", job["error"][:200])
    finally:
        job["route_elapsed_ms"] = round((time.perf_counter() - started) * 1000, 1)


def _run_x1_only_tools(job: dict[str, Any]) -> None:
    """MCP Phase 3: the X1_ONLY path with the bounded READ-ONLY tool loop in
    front of the SAME provider stream. The model sees the offered tools, may
    request at most model_tools.MAX_CALLS of them through the Tool Runtime
    (requester kind=model), and answers from the returned data. The full trace
    is retained on the job and persisted under runs/mcp/model-loops."""
    from adapters import model_tools
    started = time.perf_counter()
    execution: dict[str, Any] = {"worker": None}
    worker = coordinator.X1_LOCAL
    turns: list[dict[str, Any]] = []

    def ask_model(prompt: str, system: str) -> tuple[str, dict[str, Any]]:
        _advance(job, "CALLING_WORKER", f"X1 local model (tool loop turn {len(turns) + 1})")
        report, raw, metrics, request_payload = _query_streamed(job, worker, prompt, system=system)
        turns.append({"request_payload": request_payload, "raw_provider_response": raw,
                      "normalized_report": report, "stream_metrics": metrics})
        if not report.get("ok"):
            raise RuntimeError(report.get("answer") or "X1 returned no useful content")
        return (report.get("answer") or ""), report

    try:
        _advance(job, "ROUTING", "model tool loop (read-only, bounded)")
        trace = model_tools.run_loop(job["prompt"], ask_model, job_id=job["id"],
                                     model_id_hint=worker.get("model"))
        job["tool_trace"] = trace
        execution["worker"] = {"selected_node": "X1", "turns": turns,
                               "tool_trace_id": trace["request_id"]}
        last = turns[-1]["normalized_report"] if turns else {}
        _advance(job, "WORKER_COMPLETE",
                 f"X1 tool loop: {trace['calls_made']} call(s), stop={trace['stopped_reason']}")
        job["stream_text"] = trace.get("final_answer_with_sources") or ""
        job["result"] = {
            "answer": trace.get("final_answer_with_sources"),
            "answer_raw": trace.get("final_answer"),
            "worker": "X1",
            "model": last.get("model"),
            "returned_model": last.get("returned_model"),
            "latency_ms": last.get("latency_ms"),
            "warnings": last.get("warnings"),
            "possibly_truncated": last.get("possibly_truncated"),
            "finish_reason": last.get("finish_reason"),
            "stream_metrics": turns[-1]["stream_metrics"] if turns else None,
            "tool_trace_id": trace["request_id"],
            "tool_calls": [{"tool": c["tool"], "decision": c["decision"], "code": c.get("code"),
                            "invocation_id": c.get("invocation_id")} for c in trace["calls"]],
            "tool_provenance": trace.get("tool_provenance"),
            "stopped_reason": trace.get("stopped_reason"),
        }
        _advance(job, "COMPLETE")
    except Exception as e:  # a failed job must never crash the server
        job["error"] = f"{type(e).__name__}: {e}"
        _advance(job, "FAILED", job["error"][:200])
    finally:
        job["route_elapsed_ms"] = round((time.perf_counter() - started) * 1000, 1)
        _persist_auto_route(job, execution)


def _run_full_council(job: dict[str, Any]) -> None:
    council_started = time.perf_counter()
    try:
        if not _council_lock.acquire(blocking=False):
            job["error"] = "another full-council run is already in progress"
            _advance(job, "FAILED", job["error"])
            return
        try:
            _advance(job, "ROUTING", "availability check on all nodes")
            _advance(
                job,
                "CALLING_WORKER",
                "coordinator.run() in progress — the current coordinator does not "
                "emit per-worker progress events; see run artifact when complete",
            )
            t0 = time.perf_counter()
            from adapters import warm_selection
            rows = warm_selection.candidates(auto_route.availability_snapshot(force=True))
            if not rows:
                raise RuntimeError("No suitable healthy resident council participants")
            deadline = time.monotonic() + 180
            profiles = []
            for row in rows:
                worker = dict(auto_route.worker_profile(row["node"]))
                worker.update(request_deadline=deadline, no_stream_retry=True)
                profiles.append(worker)
            finals = warm_selection.candidates(auto_route.availability_snapshot(force=True), "synthesis")
            finalizer = dict(auto_route.worker_profile(finals[0]["node"])) if finals else None
            if finalizer: finalizer.update(request_deadline=deadline, no_stream_retry=True)
            def before_query(worker):
                eligible = warm_selection.candidates(auto_route.availability_snapshot(force=True),
                             override=worker["id"])
                if not eligible or eligible[0]["observed_model"].casefold() != worker["model"].casefold():
                    raise RuntimeError("Council participant no longer resident with expected identity")
            def preserve(report, stage):
                if not task_result.useful(report): return
                a = task_result.answer(report)
                if stage == "primary":
                    old = job.get("primary_answer")
                    if old and (not old["partial"] or a["partial"]): return
                    job["primary_answer"] = a
                elif a["partial"]:
                    job["partial_answer"] = a
                    return
                else:
                    job["final_answer"] = a
                job["result"] = dict(report)
            run_md_path = coordinator.run(job["prompt"], warm_workers=profiles,
                                         warm_finalizer=finalizer, before_query=before_query, on_report=preserve)
            elapsed = time.perf_counter() - t0
            run_id = run_md_path.parent.name
            job["result"] = {
                "run_id": run_id,
                "run_md": str(run_md_path),
                "elapsed_s": round(elapsed, 1),
            }
            doc = json.loads(run_md_path.with_name("normalized.json").read_text(encoding="utf-8"))
            synthesis = doc.get("synthesis") or {}
            useful = [r for r in doc.get("workers", []) if task_result.useful(r)]
            complete = [r for r in useful if not r.get("possibly_truncated") and r.get("finish_reason") != "length"]
            best = (complete or useful or [None])[0]
            job["primary_answer"] = task_result.answer(best)
            if task_result.useful(synthesis) and not synthesis.get("possibly_truncated") and synthesis.get("finish_reason") != "length":
                job["result"].update(synthesis)
                job["final_answer"] = task_result.answer(synthesis)
                _advance(job, "COMPLETE", "Council synthesis available inline")
            elif best:
                job["result"].update(best)
                job["fallback_answer"] = task_result.answer(best)
                job["degraded"] = True
                job["task_warnings"] = ["Council synthesis unavailable; showing a completed worker answer."]
                if task_result.useful(synthesis): job["partial_answer"] = task_result.answer(synthesis, partial=True)
                _advance(job, "COMPLETE", job["task_warnings"][0])
            else:
                job["error"] = "Council artifact written, but no useful answer was produced"
                _advance(job, "FAILED", job["error"])
        finally:
            _council_lock.release()
    except Exception as e:
        preserved = job.get("final_answer") or job.get("primary_answer")
        if preserved:
            job["degraded"] = True
            job["degradation_reason"] = f"{type(e).__name__}: {e}"
            job["task_warnings"] = ["Council could not finish its artifact; showing the preserved answer."]
            if not job.get("final_answer"): job["fallback_answer"] = preserved
            job.setdefault("result", {})["answer"] = preserved["text"]
            _advance(job, "INTERRUPTED" if preserved["partial"] else "COMPLETE", job["task_warnings"][0])
        else:
            job["error"] = f"{type(e).__name__}: {e}"
            _advance(job, "FAILED", job["error"][:200])
    finally:
        job["route_elapsed_ms"] = round((time.perf_counter() - council_started) * 1000, 1)


def _route_fields(job: dict[str, Any]) -> dict[str, Any]:
    return {key: job.get(key) for key in (
        "requested_mode", "routing_source", "route_class", "preferred_node", "selected_node",
        "fallback_used", "route_reason", "node_availability_snapshot",
        "route_elapsed_ms",
        "stream_status", "stream_text", "stream_partial_text", "stream_metrics",
        "stream_physical_identity",
        "orchestration_policy",
        "auto_wake_enabled", "restore_policy", "node_pre_state", "wake_required",
        "wake_requested", "wake_status", "wake_latency_ms", "started_by_ai_nation",
        "managed_pid_after_wake", "restore_required", "restore_requested",
        "restore_status", "restore_latency_ms", "node_final_state", "lifecycle_warnings",
    )}


def _persist_auto_route(job: dict[str, Any], execution: dict[str, Any]) -> None:
    """Local debug artifact. It lives below runs/auto-route, which the
    existing timestamp-only run history safely ignores."""
    try:
        base = auto_route.route_artifact_dir()
        base.mkdir(parents=True, exist_ok=True)
        path = base / f"{job['id']}.json"
        payload = {
            "job": {
                key: job.get(key) for key in (
                    "id", "requested_mode", "routing_source", "prompt", "created", "state",
                    "stages", "result", "error", "route_class",
                    "preferred_node", "selected_node", "fallback_used",
                    "route_reason", "node_availability_snapshot",
                    "route_elapsed_ms",
                    "stream_status", "stream_text", "stream_partial_text",
                    "stream_metrics", "stream_physical_identity",
                    "orchestration_policy",
                    "auto_wake_enabled", "restore_policy", "node_pre_state",
                    "wake_required", "wake_requested", "wake_status", "wake_latency_ms",
                    "started_by_ai_nation", "managed_pid_after_wake", "restore_required",
                    "restore_requested", "restore_status", "restore_latency_ms",
                    "node_final_state", "lifecycle_warnings", "lifecycle_attempts",
                )
            },
            "execution": execution,
            "task_result": task_result.contract(job),
        }
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(payload, indent=2, ensure_ascii=False, default=str),
                        encoding="utf-8")
        temp.replace(path)
        job["route_artifact"] = str(path)
    except Exception as exc:
        # Artifact failure is visible but must not erase a valid model answer.
        job.setdefault("artifact_warnings", []).append(
            f"AUTO_ROUTE_ARTIFACT_FAILED: {type(exc).__name__}")


def _persist_quality(job: dict[str, Any], execution: dict[str, Any]) -> None:
    """Preserve all QUALITY stages independently in one inspectable artifact."""
    try:
        base = auto_route.quality_artifact_dir()
        base.mkdir(parents=True, exist_ok=True)
        path = base / f"{job['id']}.json"
        payload = {
            "job": {
                key: job.get(key) for key in (
                    "id", "requested_mode", "routing_source", "prompt", "created",
                    "state", "stages", "result", "error", "quality_primary_route",
                    "preferred_primary", "selected_primary", "primary_fallback_used",
                    "primary_route_reason", "availability_snapshot", "critique_status",
                    "critic_node", "quality_stage_status", "quality_stages",
                    "primary_request", "primary_raw_response",
                    "primary_physical_identity", "critique_request",
                    "critique_raw_response", "critic_physical_identity",
                    "synthesis_request", "synthesis_raw_response",
                    "synthesis_physical_identity",
                    "stage_latencies_ms", "total_latency_ms",
                    "stream_status", "stream_text", "stream_partial_text",
                    "stream_metrics", "stream_physical_identity",
                    "orchestration_policy",
                    "auto_wake_enabled", "restore_policy", "node_pre_state",
                    "wake_required", "wake_requested", "wake_status", "wake_latency_ms",
                    "started_by_ai_nation", "managed_pid_after_wake", "restore_required",
                    "restore_requested", "restore_status", "restore_latency_ms",
                    "node_final_state", "lifecycle_warnings", "lifecycle_attempts",
                )
            },
            "execution": execution,
            "task_result": task_result.contract(job),
        }
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(payload, indent=2, ensure_ascii=False, default=str),
                        encoding="utf-8")
        temp.replace(path)
        job["route_artifact"] = str(path)
    except Exception as exc:
        job.setdefault("artifact_warnings", []).append(
            f"QUALITY_ARTIFACT_FAILED: {type(exc).__name__}")


def _snapshot_available(snapshot: list[dict[str, Any]], node_id: str) -> bool:
    return any(row.get("node") == node_id and row.get("available_for_auto_route")
               for row in snapshot)


_LIFECYCLE_FIELDS = (
    "auto_wake_enabled", "restore_policy", "node_pre_state", "wake_required",
    "wake_requested", "wake_status", "wake_latency_ms", "started_by_ai_nation",
    "managed_pid_after_wake", "restore_required", "restore_requested",
    "restore_status", "restore_latency_ms", "node_final_state", "lifecycle_warnings",
)


def _sync_lifecycle(job: dict[str, Any], handle: dict[str, Any]) -> None:
    for key in _LIFECYCLE_FIELDS:
        if key in handle:
            job[key] = handle[key]


def _prepare_route(job: dict[str, Any], route_class: str, reason: str,
                   snapshot: list[dict[str, Any]]) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """Select centrally, wake if required, and safely retry the same fallback chain."""
    while True:
        decision = auto_route.select_route(route_class, reason, snapshot)
        selected = decision.get("selected_node")
        if selected not in auto_wake.MANAGED_NODES:
            return decision, None
        row = next((item for item in snapshot if item.get("node") == selected), {})
        job["orchestration_policy"]["selected_node_auto_wake_allowed"] = (
            job["orchestration_policy"].get("nodes", {}).get(selected)
            if selected in auto_wake.MANAGED_NODES else None)
        job["route_class"] = decision.get("route_class")
        job["selected_node"] = selected
        job["wake_required"] = bool(decision.get("wake_required"))
        if job.get("requested_mode") == "QUALITY":
            job["quality_primary_route"] = decision.get("route_class")
            job["selected_primary"] = selected
        if decision.get("wake_required"):
            _advance(job, "WAKING", f"REINS starting {selected}; waiting for verified READY")
        handle = auto_wake.acquire(
            selected, job["id"], row, job["orchestration_policy"])
        _sync_lifecycle(job, handle)
        job["lifecycle_attempts"].append(dict(handle))
        if handle.get("wake_status") != "FAILED":
            if decision.get("wake_required"):
                _advance(job, "ROUTING", f"{selected} verified READY")
            return decision, handle
        auto_wake.release(handle, job["id"])
        handle["_released"] = True
        _sync_lifecycle(job, handle)
        job["lifecycle_attempts"].append(dict(handle))
        row["available_for_auto_route"] = False
        row["route_state"] = "UNAVAILABLE"
        row["availability_reason"] = "AUTO WAKE failed; trying existing fallback"


def _release_lifecycle(job: dict[str, Any], handle: dict[str, Any] | None) -> None:
    if not handle or handle.get("_released"):
        return
    if handle.get("restore_required"):
        _advance(job, "RESTORING", f"releasing {handle.get('node')} lifecycle lease")
    auto_wake.release(handle, job["id"])
    handle["_released"] = True
    _sync_lifecycle(job, handle)
    job["lifecycle_attempts"].append(dict(handle))


def _quality_primary_classification(classification: dict[str, Any]) -> dict[str, Any]:
    """QUALITY reuses the existing classifier but permits only single-answer routes."""
    route = classification.get("route")
    if route in auto_route.QUALITY_PRIMARY_ROUTES:
        return classification
    adjusted = dict(classification)
    adjusted["quality_rejected_route"] = route
    adjusted["route"] = "GENERAL"
    adjusted["reason"] = (
        f"{route or 'Unknown'} is not a valid QUALITY primary route; "
        "using GENERAL/X1."
    )
    adjusted["classifier_valid"] = False
    adjusted["classifier_error"] = "INVALID_QUALITY_PRIMARY_ROUTE"
    return adjusted


QUALITY_CRITIC_SYSTEM = """You are the independent critic in a staged answer pipeline.
Review the candidate answer for incorrect reasoning, unsupported assumptions,
important omissions, contradictions, and clearer or safer alternatives.
Return concise actionable criticism. Do not rewrite the entire final answer."""

QUALITY_SYNTHESIS_SYSTEM = """You finalize a staged answer for the original user.
Retain useful content from the primary answer. Address criticism that genuinely
improves the answer and discard criticism that does not. Do not blindly obey the
critic. Answer the original request directly, without mentioning internal worker
mechanics unless they are relevant."""


def _quality_critique_prompt(original: str, primary_answer: str) -> str:
    return ("ORIGINAL USER REQUEST\n" + original +
            "\n\nCANDIDATE PRIMARY ANSWER\n" + primary_answer)


def _quality_synthesis_prompt(original: str, primary_answer: str,
                              critique: str | None) -> str:
    text = ("ORIGINAL USER REQUEST\n" + original +
            "\n\nPRIMARY ANSWER\n" + primary_answer)
    if critique:
        text += "\n\nINDEPENDENT CRITIQUE\n" + critique
    return text + "\n\nProduce the final user-facing answer now."


def _run_quality(job: dict[str, Any]) -> None:
    warm_task.run(job, review=True)


def _run_routed(job: dict[str, Any], manual_route: str | None = None) -> None:
    if manual_route == "FULL_COUNCIL":
        _run_full_council(job)
    else:
        warm_task.run(job, route=manual_route)


def _persist_superbrain(job: dict[str, Any], execution: dict[str, Any]) -> None:
    payload = {
        "kind": "superbrain-request",
        "job": {
            key: job.get(key) for key in (
                "id", "requested_mode", "prompt", "created", "state", "stages",
                "result", "error", "stream_status", "stream_text",
                "stream_partial_text", "stream_metrics", "stream_physical_identity",
                "superbrain_session", "superbrain_metrics", "route_elapsed_ms", "fabric",
            )
        },
        "execution": execution,
            "task_result": task_result.contract(job),
    }
    path = superbrain.persist_request(payload)
    if path:
        job["route_artifact"] = path
    else:
        job.setdefault("artifact_warnings", []).append("SUPERBRAIN_ARTIFACT_FAILED")


# ---------------------------------------------------------------------------
# Superbrain has one production implementation: the accepted Fabric REFINE.
# CC_SUPERBRAIN_ROUTING is obsolete and ignored, including old rollback values.
# Git history is the rollback mechanism; no runtime legacy alternative exists.
ROUTING_NEW_FABRIC = "NEW_FABRIC"
_FABRIC_CALLER = "superbrain-consumer"
_FABRIC_TEMPLATE = "REFINE"
_FABRIC_DEADLINE_S = 180
_FABRIC_CANDIDATE_NODES = ("MSI", "X1")       # the proven R1-C live topology hosts
_FABRIC_CAPACITY_TOKENS = 8192                # the committed proven REFINE expansion


def superbrain_routing() -> str:
    """Report the sole production implementation; no environment selector."""
    return ROUTING_NEW_FABRIC


def _fabric_run_summary(run: dict[str, Any]) -> dict[str, Any]:
    """Additive fabric evidence for the job and its artifact: committed answer
    facts, topology/attempt accounting, and the seam's own labels. Read-only
    projection — no redesign of the executor's run record."""
    block = run.get("fabric") or {}
    result = run.get("result") or {}
    commit = result.get("commit") or {}
    attempts = [{
        "node": a.get("node"), "attempt_id": a.get("attempt_id"),
        "outcome": a.get("outcome"), "dispatch_class": a.get("dispatch_class"),
        "offer_node": (a.get("selection") or {}).get("offer_node"),
        "observed_model": (a.get("selection") or {}).get("observed_model"),
        "footprint": a.get("footprint"),
    } for a in (run.get("attempts") or [])]
    return {
        "schema": block.get("schema"), "version": block.get("version"),
        "template": block.get("template"), "caller": block.get("caller"),
        "accepted": run.get("accepted"), "rejection": run.get("rejection"),
        "state": result.get("state"), "terminal_code": result.get("terminal_code"),
        "commit": ({k: commit.get(k) for k in ("node", "attempt_id", "basis", "partial")}
                   if commit else None),
        "warnings": list(result.get("warnings") or []),
        "skipped": run.get("skipped") or {},
        "topology": attempts,
        "authority": block.get("authority"),
        "lifecycle_actions": block.get("lifecycle_actions"),
        "budget_artifact_id": block.get("budget_artifact_id"),
        "offers_seen": block.get("offers_seen"),
        "labels": run.get("labels") or {},
    }


def _apply_fabric_run(job: dict[str, Any], run: dict[str, Any]) -> None:
    """Map one fabric run onto the existing SUPERBRAIN caller result shape.

    The legacy result keys are preserved (answer/worker/model/warnings/
    possibly_truncated/finish_reason); the fabric block is additive. A fabric
    refusal, failure or cancellation is reported TRUTHFULLY — the legacy path
    is never invoked merely to hide a Fabric refusal (GO 7). A partial
    committed answer keeps the caller's truncation semantics (INTERRUPTED with
    retained text), exactly like a truncated legacy stream."""
    result_block = run.get("result") or {}
    answer = run.get("answer") or {}
    commit = result_block.get("commit") or {}
    committed = next((a for a in (run.get("attempts") or [])
                      if commit and a.get("attempt_id") == commit.get("attempt_id")), None)
    selection = (committed or {}).get("selection") or {}
    state = result_block.get("state")
    warnings = list(result_block.get("warnings") or [])
    text = str(answer.get("text") or "")
    partial = bool(answer.get("partial"))
    job["fabric"] = _fabric_run_summary(run)
    if run.get("accepted") is False or state in ("FAILED", "CANCELLED") or not text:
        code = result_block.get("terminal_code") or run.get("rejection") or "NO_COMMITTED_ANSWER"
        job["error"] = f"FABRIC_{state or 'FAILED'}/{code}"
        job["result"] = {"answer": text or None, "worker": "SUPERBRAIN",
                         "warnings": warnings, "fabric": job["fabric"]}
        if text:
            job["stream_text"] = text
            job["stream_partial_text"] = text
        _advance(job, "INTERRUPTED" if state == "CANCELLED" else "FAILED",
                 ("FABRIC_DECLARED_FALLBACK — truthful fabric refusal/degradation; "
                  "no automatic legacy rescue") + f" ({job['error']})")
        return
    model = selection.get("observed_model")
    job["superbrain_session"] = None     # no distributed-coordinator session in fabric mode
    job["superbrain_metrics"] = None
    job["stream_status"] = "COMPLETE"
    job["stream_text"] = text
    job["result"] = {
        "answer": text,
        "worker": "SUPERBRAIN",
        "physical_worker_reported": selection.get("offer_node"),
        "model": model,
        "returned_model": model,
        "latency_ms": None,   # the seam reports no provider latency; route_elapsed_ms is the wall clock
        "warnings": warnings,
        "possibly_truncated": partial,
        "finish_reason": "length" if partial else "stop",
        "fabric": job["fabric"],
    }
    if warnings:
        job["task_warnings"] = list(warnings)
    if partial:
        job["stream_status"] = "INTERRUPTED"
        job["stream_partial_text"] = text
        _advance(job, "INTERRUPTED", "FABRIC_DECLARED_FALLBACK — fabric committed only a partial answer")
        return
    if state == "DEGRADED":
        _advance(job, "COMPLETE", "fabric completed with degradation warnings")
    else:
        _advance(job, "COMPLETE")


def _run_superbrain_fabric(job: dict[str, Any]) -> None:
    """R1-G: the normal Superbrain request executed through the committed R1
    fabric seam. The caller's completed envelope (the prompt; SUPERBRAIN keeps
    no conversation context of its own) is passed unchanged into Fabric —
    memory, retrieval and history selection stay in the Control Center. No
    coordinator is engaged, loaded, switched or restarted here: only currently
    resident eligible offers are used, and every refusal/degradation is
    reported truthfully. Approved budget declarations are loaded by the seam's
    own fail-closed loader; PROPOSED records are never promoted."""
    from adapters import fabric_bridge
    started = time.perf_counter()
    execution: dict[str, Any] = {"worker": None, "fabric": None}
    job["selected_node"] = "SUPERBRAIN"
    _advance(job, "CALLING_WORKER",
             "NEW_FABRIC routing — R1 REFINE graph over resident offers "
             "(MSI draft -> X1 critic -> MSI revision)")
    try:
        envelope = {"envelope_ref": f"env_sb_{job['id']}", "text": job["prompt"],
                    "system_text": "", "requirements": []}
        budget = fabric_bridge.approval_for_nodes(_FABRIC_CANDIDATE_NODES)
        run = fabric_bridge.run_fabric(
            template=_FABRIC_TEMPLATE, envelope=envelope, caller=_FABRIC_CALLER,
            deadline_s=_FABRIC_DEADLINE_S, budget_evidence=budget,
            candidate_nodes=list(_FABRIC_CANDIDATE_NODES),
            capacity_tokens=_FABRIC_CAPACITY_TOKENS)
        execution["worker"] = {"selected_node": "SUPERBRAIN",
                               "fabric_run": _fabric_run_summary(run)}
        _apply_fabric_run(job, run)
    except fabric_bridge.FabricRefused as exc:
        job["error"] = f"FABRIC_REFUSED/{exc.code}: {exc.detail}"
        job["result"] = {"worker": "SUPERBRAIN", "fabric": job.get("fabric")}
        _advance(job, "FAILED", "FABRIC_DECLARED_FALLBACK — pre-dispatch refusal "
                                "at the seam; no automatic legacy rescue")
    except Exception as exc:
        job["error"] = f"{type(exc).__name__}: {exc}"
        _advance(job, "FAILED", job["error"][:200])
    finally:
        job["route_elapsed_ms"] = round((time.perf_counter() - started) * 1000, 1)
        _persist_superbrain(job, execution)


def _run_superbrain_reins(job: dict[str, Any]) -> None:
    """One explicit DeepSeek request. Fabric and the RPC coordinator stay unused."""
    from adapters import superbrain_deepseek as deep
    started = time.perf_counter()
    execution: dict[str, Any] = {"worker": None, "route": "reins"}
    job["selected_node"] = "DESKTOP"
    job["routing_source"] = "EXPLICIT_REINS_DEEPSEEK"
    _advance(job, "CALLING_WORKER",
             "explicit REINS DeepSeek; Desktop REINS forwards chat to the local engine")
    try:
        result = deep.complete(job["prompt"])
        execution["worker"] = {
            "selected_node": "DESKTOP",
            "model": deep.PROFILE_ID,
            "endpoint": result.get("endpoint"),
            "started": result.get("started"),
        }
        job["result"] = {
            "answer": result["answer"],
            "worker": "SUPERBRAIN",
            "model": deep.PROFILE_ID,
            "returned_model": result.get("served_model"),
            "endpoint": result.get("endpoint"),
            "finish_reason": result.get("finish_reason") or "stop",
            "timings": result.get("timings"),
            "warnings": [],
            "possibly_truncated": False,
        }
        job["stream_status"] = "COMPLETE"
        job["stream_text"] = result["answer"]
        _advance(job, "COMPLETE")
    except deep.DeepSeekRefused as exc:
        job["error"] = f"{exc.code}: {exc.detail}".rstrip(": ")
        _advance(job, "FAILED", job["error"][:200])
    except Exception as exc:
        job["error"] = f"{type(exc).__name__}: {exc}"
        _advance(job, "FAILED", job["error"][:200])
    finally:
        job["route_elapsed_ms"] = round((time.perf_counter() - started) * 1000, 1)
        _persist_superbrain(job, execution)


def submit_superbrain(prompt: str, model_id: str | None = None
                      ) -> tuple[dict[str, Any] | None, str | None]:
    """Submit to Fabric, or to REINS when the DeepSeek profile is named.

    An omitted model keeps the Fabric consumer. Naming the DeepSeek profile
    does not engage the RPC coordinator and does not stop another model.
    """
    from adapters import superbrain_deepseek as deep
    prompt = (prompt or "").strip()
    if not prompt:
        return None, "prompt is empty"
    if len(prompt) > MAX_PROMPT_CHARS:
        return None, f"prompt exceeds {MAX_PROMPT_CHARS} characters"
    if model_id:
        if model_id != deep.PROFILE_ID:
            return None, "explicit Superbrain model is not the REINS DeepSeek profile"
        job = _new_job("SUPERBRAIN", prompt)
        threading.Thread(target=_run_superbrain_reins, args=(job,), daemon=True,
                         name=f"superbrain-reins-{job['id']}").start()
        return job, None
    job = _new_job("SUPERBRAIN", prompt)
    threading.Thread(target=_run_superbrain_fabric, args=(job,), daemon=True,
                     name=f"superbrain-job-{job['id']}").start()
    return job, None


def _run_auto_route(job: dict[str, Any]) -> None:
    _run_routed(job)


def _run_manual_route(job: dict[str, Any]) -> None:
    _run_routed(job, manual_route=job["requested_mode"])


def _run_deep_local(job: dict[str, Any]) -> None:
    from adapters import deep_local
    job.update(selected_node='X1', preferred_node='X1', probe_scope=['X1'],
               routing_source='EXPLICIT_DEEP_PROFILE', stream_physical_identity='X1')
    _advance(job, 'CALLING_WORKER', 'Deep: reserving X1, checking admission and starting')
    try:
        def chunk(text):
            if job['stream_status'] != 'STREAMING':
                job['stream_status'] = 'STREAMING'
                _advance(job, 'STREAMING', 'Deep (X1)')
            job['stream_text'] += text
        result = deep_local.complete(job['prompt'], chunk, job['id'])
        job['result'] = result
        job['stream_metrics'] = result.get('metrics')
        job['stream_status'] = 'COMPLETE' if result.get('ok') else 'INTERRUPTED'
        if not result.get('ok'):
            raise RuntimeError(result['error'])
        note = 'Deep backend stopped; X1 reservation released'
        if result.get('truncated'):
            note = f"Deep reply reached its {result['limits']['output_tokens']}-token limit; " + note
        _advance(job, 'COMPLETE', note)
    except Exception as exc:
        job['error'] = f'{type(exc).__name__}: {exc}'
        job['stream_status'] = 'INTERRUPTED'
        job['stream_partial_text'] = job['stream_text']
        _advance(job, 'FAILED', job['error'][:200])


_RUNNERS = {
    "deep_local": _run_deep_local,
    "auto_route": _run_auto_route,
    "manual_route": _run_manual_route,
    "x1_only": _run_x1_only,
    "local_direct": _run_local_direct,
    "coordinator_run": _run_full_council,
    "quality_pipeline": _run_quality,
}


def submit(mode: str, prompt: str, *, tools: bool = False
           ) -> tuple[dict[str, Any] | None, str | None]:
    """Returns (job, error). `tools=True` (MCP Phase 3) is honoured ONLY for
    the X1_ONLY strategy AND only when mcp-config.json enables model tools;
    otherwise the request is refused with an explicit error - never silently
    downgraded, never silently upgraded."""
    prompt = (prompt or "").strip()
    if not prompt:
        return None, "prompt is empty"
    if len(prompt) > MAX_PROMPT_CHARS:
        return None, f"prompt exceeds {MAX_PROMPT_CHARS} characters"
    known = {m["id"] for m in cc_config.modes()}
    if mode not in known:
        return None, f"unknown mode {mode!r}"
    strategy = wired_modes().get(mode)
    if strategy == "desktop_direct":
        # Inkling Chat R1: explicit Desktop chat runs through /api/tasks (DIRECT, node DESKTOP).
        return None, "mode DESKTOP_DIRECT is served by /api/tasks with strategy DIRECT and node DESKTOP"
    runner = _RUNNERS.get(strategy or "")
    if runner is None:
        return None, f"mode {mode} is NOT YET WIRED"
    if tools:
        from adapters import model_tools
        if strategy != "x1_only":
            return None, "model tools are only available on the X1_ONLY path"
        pol = model_tools.policy()
        if not pol["enabled"]:
            return None, "model tools are disabled (mcp-config.json model_tools.enabled=false)"
        if not model_tools.offered_tools():
            return None, ("model tools are enabled but no tool is currently offered "
                          "(model_tools.allowed_tools must name callable tools)")
        runner = _run_x1_only_tools
    job = _new_job(mode, prompt)
    job["tools_requested"] = bool(tools)
    job["tool_trace"] = None
    threading.Thread(target=runner, args=(job,), daemon=True, name=f"job-{job['id']}").start()
    return job, None


def launch_ghidra(job, runner):
    """Trusted Ghidra adapter only: same Ask job ownership, no general tools upgrade."""
    if job.get('mode') != 'GHIDRA_NATIVE_EXPERIMENTAL' or _jobs.get(job['id']) is not job:
        raise ValueError('Native Ghidra job must belong to Ask')
    threading.Thread(target=runner, args=(job,), daemon=True, name=f"job-{job['id']}").start()


def submit_task(request: dict[str, Any]) -> tuple[dict[str, Any] | None, str | None]:
    if request.get("fabric_task_id") is not None:
        from adapters import fabric_real_nodes
        return fabric_real_nodes.submit(request)
    prompt = str(request.get("prompt") or "").strip()
    if not prompt or len(prompt) > MAX_PROMPT_CHARS: return None, "Invalid prompt length"
    strategy = request.get("strategy", "AUTO")
    if strategy not in ("AUTO", "REVIEW", "DIRECT", "RETRIEVE_THEN_ANSWER", "CANDIDATE_AND_REVIEW", "PARALLEL_CANDIDATES", "DECOMPOSE"): return None, "Unknown strategy"
    if strategy == "DIRECT" and not request.get("node"): return None, "DIRECT requires an explicit node"
    if request.get("node") in request.get("exclusions", []): return None, "Selected node is excluded"
    from adapters import intelligence, intelligence_context
    try:
        cid = request.get("conversation_id") or intelligence_context.create()
        tid = intelligence_context.begin(cid, prompt, request.get("requirements", []))
    except (ValueError, OSError) as exc:
        return None, str(exc)
    job = _new_job("QUALITY" if strategy in ("REVIEW", "CANDIDATE_AND_REVIEW") else "AUTO_ROUTE", prompt)
    job.update(conversation_id=cid, turn_id=tid)
    job.update(node_override=request.get("node"), exclusions=request.get("exclusions", []),
               required_context=request.get("required_context"), selected_strategy=strategy,
               deadline_monotonic=time.monotonic()+request.get("deadline_s", 180))
    normalized = {**request, "strategy": strategy}
    if strategy == "DIRECT" and not request.get("capability"): normalized["capability"] = "GENERAL"
    threading.Thread(target=intelligence.run, args=(job, normalized),
                     daemon=True, name=f"task-{job['id']}").start()
    return job, None


def get_job(job_id: str) -> dict[str, Any] | None:
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is not None:
            job = dict(job)
            job["task_result"] = job.get("fabric_task_result") or task_result.contract(job)
        return job


def list_jobs(limit: int = 20) -> list[dict[str, Any]]:
    with _jobs_lock:
        jobs = list(_jobs.values())[-limit:]
    # Newest first, without prompts truncated for the list view
    out = []
    for j in reversed(jobs):
        out.append(
            {
                "task_result": j.get("fabric_task_result") or task_result.contract(j),
                "id": j["id"],
                "mode": j["mode"],
                "tools_requested": j.get("tools_requested", False),
                "tool_calls": ((j.get("result") or {}).get("tool_calls")
                               if isinstance(j.get("result"), dict) else None),
                "requested_mode": j.get("requested_mode"),
                "routing_source": j.get("routing_source"),
                "created": j["created"],
                "state": j["state"],
                "prompt_preview": j["prompt"][:120],
                "error": j["error"],
                "route_class": j.get("route_class"),
                "preferred_node": j.get("preferred_node"),
                "selected_node": j.get("selected_node"),
                "fallback_used": j.get("fallback_used"),
                "route_reason": j.get("route_reason"),
                "node_availability_snapshot": j.get("node_availability_snapshot"),
                "route_elapsed_ms": j.get("route_elapsed_ms"),
                "quality_primary_route": j.get("quality_primary_route"),
                "preferred_primary": j.get("preferred_primary"),
                "selected_primary": j.get("selected_primary"),
                "primary_fallback_used": j.get("primary_fallback_used"),
                "critique_status": j.get("critique_status"),
                "quality_stage_status": j.get("quality_stage_status"),
                "stage_latencies_ms": j.get("stage_latencies_ms"),
                "total_latency_ms": j.get("total_latency_ms"),
                "stream_status": j.get("stream_status"),
                "stream_text": j.get("stream_text"),
                "stream_partial_text": j.get("stream_partial_text"),
                "stream_metrics": j.get("stream_metrics"),
                "stream_physical_identity": j.get("stream_physical_identity"),
                "superbrain_metrics": j.get("superbrain_metrics"),
                "orchestration_policy": j.get("orchestration_policy"),
                "auto_wake_enabled": j.get("auto_wake_enabled"),
                "wake_required": j.get("wake_required"),
                "wake_status": j.get("wake_status"),
                "restore_status": j.get("restore_status"),
                "node_pre_state": j.get("node_pre_state"),
                "node_final_state": j.get("node_final_state"),
            }
        )
    return out
