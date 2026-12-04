"""Run-history adapter. Read-only; never mutates artifacts.

Supports both artifact formats:
- Directory runs: runs/<YYYYMMDD-HHMMSS>/{run.md, normalized.json, raw-*.json}
- Legacy runs:    runs/<YYYYMMDD-HHMMSS>.md
- QUALITY runs:   runs/quality/<12-hex-job-id>.json
- Routed runs:    runs/auto-route/<12-hex-job-id>.json
- SUPERBRAIN:     runs/superbrain/<12-hex-job-id>.json  (session records live
                  one level further down, in runs/superbrain/sessions/, and are
                  deliberately outside the request listing)

Run IDs are strictly validated (timestamp pattern) so a request can never
escape the runs directory. Unrelated files in runs/ (e.g. mac-probe-*.json)
are ignored.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
import re
from pathlib import Path
from typing import Any

import cc_config

RUN_ID_RE = re.compile(r"^\d{8}-\d{6}$")
QUALITY_RUN_ID_RE = re.compile(r"^quality-([0-9a-f]{12})$")
ROUTE_RUN_ID_RE = re.compile(r"^route-([0-9a-f]{12})$")
SUPERBRAIN_RUN_ID_RE = re.compile(r"^superbrain-([0-9a-f]{12})$")
MAX_DETAIL_CHARS = 2_000_000  # bounded, but large enough for preserved SSE event logs


def runs_dir() -> Path:
    return cc_config.RUNS_DIR


def valid_run_id(run_id: str) -> bool:
    return bool(RUN_ID_RE.match(run_id or "") or QUALITY_RUN_ID_RE.match(run_id or "")
                or ROUTE_RUN_ID_RE.match(run_id or "")
                or SUPERBRAIN_RUN_ID_RE.match(run_id or ""))


def _safe_child(base: Path, name: str) -> Path | None:
    """Resolve base/name and refuse anything outside base."""
    candidate = (base / name).resolve()
    base_r = base.resolve()
    if candidate == base_r or base_r not in candidate.parents:
        return None
    return candidate


def _read_json(path: Path) -> tuple[Any, str | None]:
    try:
        if path.stat().st_size > MAX_DETAIL_CHARS:
            return None, "ARTIFACT_TOO_LARGE"
        return json.loads(path.read_text(encoding="utf-8")), None
    except (OSError, json.JSONDecodeError, ValueError) as e:
        return None, f"ARTIFACT_PARSE_ERROR: {type(e).__name__}"


def _read_text(path: Path) -> tuple[str | None, str | None]:
    try:
        if path.stat().st_size > MAX_DETAIL_CHARS:
            return None, "ARTIFACT_TOO_LARGE"
        return path.read_text(encoding="utf-8", errors="replace"), None
    except OSError as e:
        return None, f"ARTIFACT_READ_ERROR: {type(e).__name__}"


# ---------------------------------------------------------------------------
# Legacy single-file markdown parsing
# ---------------------------------------------------------------------------

def _parse_legacy_md(text: str) -> dict[str, Any]:
    out: dict[str, Any] = {"started": None, "elapsed_s": None, "live_workers": [], "prompt": None}
    header = text[:4000]
    m = re.search(r"^- started: (.+)$", header, re.M)
    if m:
        out["started"] = m.group(1).strip()
    m = re.search(r"^- total_elapsed_s: ([\d.]+)$", header, re.M)
    if m:
        out["elapsed_s"] = float(m.group(1))
    m = re.search(r"^- live_workers: (.+)$", header, re.M)
    if m:
        val = m.group(1).strip()
        out["live_workers"] = [] if val.startswith("(") else [w.strip() for w in val.split(",")]
    m = re.search(r"## Prompt\n\n(.*?)\n\n## ", text, re.S)
    if m:
        out["prompt"] = m.group(1).strip()
    return out


# ---------------------------------------------------------------------------
# Listing
# ---------------------------------------------------------------------------

def _dir_summary(run_dir: Path) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "id": run_dir.name,
        "kind": "dir",
        "started": None,
        "elapsed_s": None,
        "prompt_preview": None,
        "workers_used": [],
        "warnings_count": 0,
        "fact_conflicts": 0,
        "truncated_workers": [],
        "parse_warnings": [],
    }
    doc, err = _read_json(run_dir / "normalized.json")
    if err or not isinstance(doc, dict):
        entry["parse_warnings"].append(err or "ARTIFACT_PARSE_ERROR")
        return entry
    entry["started"] = doc.get("started")
    entry["elapsed_s"] = doc.get("elapsed_s")
    prompt = (doc.get("prompt") or "").strip()
    entry["prompt_preview"] = prompt[:220] + ("…" if len(prompt) > 220 else "")
    reports = doc.get("workers") or []
    synth = doc.get("synthesis") or {}
    entry["workers_used"] = [r.get("worker") for r in reports if isinstance(r, dict)]
    warn = 0
    conflicts = 0
    truncated = []
    for r in reports + [synth]:
        if not isinstance(r, dict):
            continue
        warn += len(r.get("warnings") or [])
        conflicts += len(r.get("fact_conflicts") or [])
        if r.get("possibly_truncated"):
            truncated.append(r.get("worker") or "X1")
    entry["warnings_count"] = warn
    entry["fact_conflicts"] = conflicts
    entry["truncated_workers"] = truncated
    entry["availability"] = [
        {"id": a.get("id"), "availability": a.get("availability"), "latency_ms": a.get("latency_ms")}
        for a in doc.get("availability") or []
        if isinstance(a, dict)
    ]
    return entry


def _legacy_summary(md_path: Path) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "id": md_path.stem,
        "kind": "legacy",
        "started": None,
        "elapsed_s": None,
        "prompt_preview": None,
        "workers_used": [],
        "warnings_count": 0,
        "fact_conflicts": 0,
        "truncated_workers": [],
        "parse_warnings": [],
    }
    text, err = _read_text(md_path)
    if err or text is None:
        entry["parse_warnings"].append(err or "ARTIFACT_READ_ERROR")
        return entry
    parsed = _parse_legacy_md(text)
    entry["started"] = parsed["started"]
    entry["elapsed_s"] = parsed["elapsed_s"]
    entry["workers_used"] = parsed["live_workers"]
    if parsed["prompt"]:
        entry["prompt_preview"] = parsed["prompt"][:220] + ("…" if len(parsed["prompt"]) > 220 else "")
    return entry


def _quality_summary(path: Path) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "id": "quality-" + path.stem,
        "kind": "quality",
        "started": None,
        "elapsed_s": None,
        "prompt_preview": None,
        "workers_used": [],
        "warnings_count": 0,
        "fact_conflicts": 0,
        "truncated_workers": [],
        "parse_warnings": [],
    }
    doc, err = _read_json(path)
    if err or not isinstance(doc, dict):
        entry["parse_warnings"].append(err or "ARTIFACT_PARSE_ERROR")
        return entry
    job = doc.get("job") or {}
    entry["started"] = job.get("created")
    total_ms = job.get("total_latency_ms")
    entry["elapsed_s"] = round(float(total_ms) / 1000, 1) if total_ms is not None else None
    prompt = str(job.get("prompt") or "").strip()
    entry["prompt_preview"] = prompt[:220] + ("…" if len(prompt) > 220 else "")
    workers = [job.get("selected_primary")]
    if job.get("critique_status") == "COMPLETE":
        workers.append("MAC")
    workers.append("X1")
    entry["workers_used"] = [w for w in workers if w]
    entry["ttft_ms"] = (job.get("stream_metrics") or {}).get("ttft_ms")
    return entry


def _route_summary(path: Path) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "id": "route-" + path.stem, "kind": "route", "started": None,
        "elapsed_s": None, "prompt_preview": None, "workers_used": [],
        "warnings_count": 0, "fact_conflicts": 0, "truncated_workers": [],
        "parse_warnings": [], "ttft_ms": None,
    }
    doc, err = _read_json(path)
    if err or not isinstance(doc, dict):
        entry["parse_warnings"].append(err or "ARTIFACT_PARSE_ERROR")
        return entry
    job = doc.get("job") or {}
    entry["started"] = job.get("created")
    total_ms = job.get("route_elapsed_ms")
    entry["elapsed_s"] = round(float(total_ms) / 1000, 1) if total_ms is not None else None
    prompt = str(job.get("prompt") or "").strip()
    entry["prompt_preview"] = prompt[:220] + ("…" if len(prompt) > 220 else "")
    entry["workers_used"] = [job.get("selected_node")] if job.get("selected_node") else []
    entry["ttft_ms"] = (job.get("stream_metrics") or {}).get("ttft_ms")
    return entry


def _superbrain_summary(path: Path) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "id": "superbrain-" + path.stem, "kind": "superbrain", "started": None,
        "elapsed_s": None, "prompt_preview": None, "workers_used": [],
        "warnings_count": 0, "fact_conflicts": 0, "truncated_workers": [],
        "parse_warnings": [], "ttft_ms": None,
    }
    doc, err = _read_json(path)
    if err or not isinstance(doc, dict):
        entry["parse_warnings"].append(err or "ARTIFACT_PARSE_ERROR")
        return entry
    job = doc.get("job") or {}
    metrics = job.get("superbrain_metrics") or {}
    entry["started"] = job.get("created")
    total_ms = job.get("route_elapsed_ms")
    entry["elapsed_s"] = round(float(total_ms) / 1000, 1) if total_ms is not None else None
    prompt = str(job.get("prompt") or "").strip()
    entry["prompt_preview"] = prompt[:220] + ("…" if len(prompt) > 220 else "")
    entry["workers_used"] = [
        str(row.get("id")) for row in (metrics.get("per_device_allocation") or [])
        if isinstance(row, dict) and row.get("id")
    ]
    entry["ttft_ms"] = (job.get("stream_metrics") or {}).get("ttft_ms")
    entry["decode_tps"] = metrics.get("decode_tokens_per_second")
    entry["session_id"] = metrics.get("session_id")
    return entry


def _chronological_key(entry: dict[str, Any]) -> tuple[float, str]:
    """Compare actual artifact times across ID namespaces before limiting.

    Timestamp-named council artifacts retain their encoded time as fallback.
    Missing/invalid times sort last; do not invent a date from random job IDs.
    """
    started = entry.get("started")
    try:
        dt = datetime.fromisoformat(str(started).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp(), entry["id"]
    except (ValueError, TypeError, OverflowError):
        pass
    try:
        dt = datetime.strptime(entry["id"], "%Y%m%d-%H%M%S").replace(tzinfo=timezone.utc)
        return dt.timestamp(), entry["id"]
    except (ValueError, TypeError, OverflowError):
        return float("-inf"), entry["id"]


def list_runs(limit: int = 50) -> list[dict[str, Any]]:
    base = runs_dir()
    if not base.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    for child in base.iterdir():
        try:
            if child.is_dir() and valid_run_id(child.name):
                entries.append(_dir_summary(child))
            elif child.is_file() and child.suffix == ".md" and valid_run_id(child.stem):
                entries.append(_legacy_summary(child))
        except OSError:
            continue
    quality_dir = _safe_child(base, "quality")
    if quality_dir and quality_dir.is_dir():
        for path in quality_dir.glob("*.json"):
            if re.fullmatch(r"[0-9a-f]{12}", path.stem):
                entries.append(_quality_summary(path))
    route_dir = _safe_child(base, "auto-route")
    if route_dir and route_dir.is_dir():
        for path in route_dir.glob("*.json"):
            if re.fullmatch(r"[0-9a-f]{12}", path.stem):
                entries.append(_route_summary(path))
    superbrain_dir = _safe_child(base, "superbrain")
    if superbrain_dir and superbrain_dir.is_dir():
        for path in superbrain_dir.glob("*.json"):
            if re.fullmatch(r"[0-9a-f]{12}", path.stem):
                entries.append(_superbrain_summary(path))
    entries.sort(key=_chronological_key, reverse=True)
    return entries[:limit]


# ---------------------------------------------------------------------------
# Detail
# ---------------------------------------------------------------------------

def get_run(run_id: str) -> dict[str, Any] | None:
    """Full detail for one run, or None if it does not exist.

    Raises ValueError for an invalid (potentially malicious) id.
    """
    if not valid_run_id(run_id):
        raise ValueError("invalid run id")
    base = runs_dir()

    quality_match = QUALITY_RUN_ID_RE.match(run_id)
    if quality_match:
        quality_dir = _safe_child(base, "quality")
        path = (_safe_child(quality_dir, quality_match.group(1) + ".json")
                if quality_dir else None)
        if not path or not path.is_file():
            return None
        doc, err = _read_json(path)
        detail: dict[str, Any] = {
            "id": run_id, "kind": "quality", "parse_warnings": [],
        }
        if err or not isinstance(doc, dict):
            detail["parse_warnings"].append(err or "ARTIFACT_PARSE_ERROR")
            return detail
        job = doc.get("job") or {}
        detail.update({
            "started": job.get("created"),
            "elapsed_s": (round(float(job["total_latency_ms"]) / 1000, 1)
                          if job.get("total_latency_ms") is not None else None),
            "prompt": job.get("prompt"),
            "route": job.get("quality_primary_route"),
            "selected_primary": job.get("selected_primary"),
            "primary_fallback_used": job.get("primary_fallback_used"),
            "critique_status": job.get("critique_status"),
            "stage_latencies_ms": job.get("stage_latencies_ms"),
            "stream_metrics": job.get("stream_metrics"),
            "result": job.get("result"),
            "stages": doc.get("execution") or {},
            "lifecycle": {
                key: job.get(key) for key in (
                    "auto_wake_enabled", "restore_policy", "node_pre_state",
                    "wake_required", "wake_requested", "wake_status", "wake_latency_ms",
                    "started_by_ai_nation", "managed_pid_after_wake", "restore_required",
                    "restore_requested", "restore_status", "restore_latency_ms",
                    "node_final_state", "lifecycle_warnings",
                )
            },
        })
        return detail

    route_match = ROUTE_RUN_ID_RE.match(run_id)
    if route_match:
        route_dir = _safe_child(base, "auto-route")
        path = (_safe_child(route_dir, route_match.group(1) + ".json")
                if route_dir else None)
        if not path or not path.is_file():
            return None
        doc, err = _read_json(path)
        detail: dict[str, Any] = {"id": run_id, "kind": "route", "parse_warnings": []}
        if err or not isinstance(doc, dict):
            detail["parse_warnings"].append(err or "ARTIFACT_PARSE_ERROR")
            return detail
        job = doc.get("job") or {}
        total_ms = job.get("route_elapsed_ms")
        detail.update({
            "started": job.get("created"),
            "elapsed_s": round(float(total_ms) / 1000, 1) if total_ms is not None else None,
            "prompt": job.get("prompt"),
            "requested_mode": job.get("requested_mode"),
            "route_class": job.get("route_class"),
            "selected_node": job.get("selected_node"),
            "fallback_used": job.get("fallback_used"),
            "stream_metrics": job.get("stream_metrics"),
            "partial_output": job.get("stream_partial_text") if job.get("state") == "INTERRUPTED" else None,
            "result": job.get("result"),
            "execution": (doc.get("execution") or {}).get("worker") or {},
        })
        return detail

    superbrain_match = SUPERBRAIN_RUN_ID_RE.match(run_id)
    if superbrain_match:
        superbrain_dir = _safe_child(base, "superbrain")
        path = (_safe_child(superbrain_dir, superbrain_match.group(1) + ".json")
                if superbrain_dir else None)
        if not path or not path.is_file():
            return None
        doc, err = _read_json(path)
        detail: dict[str, Any] = {"id": run_id, "kind": "superbrain", "parse_warnings": []}
        if err or not isinstance(doc, dict):
            detail["parse_warnings"].append(err or "ARTIFACT_PARSE_ERROR")
            return detail
        job = doc.get("job") or {}
        total_ms = job.get("route_elapsed_ms")
        detail.update({
            "started": job.get("created"),
            "elapsed_s": round(float(total_ms) / 1000, 1) if total_ms is not None else None,
            "prompt": job.get("prompt"),
            "stream_metrics": job.get("stream_metrics"),
            "superbrain_metrics": job.get("superbrain_metrics"),
            "superbrain_session": job.get("superbrain_session"),
            "partial_output": (job.get("stream_partial_text")
                               if job.get("state") == "INTERRUPTED" else None),
            "result": job.get("result"),
            "execution": (doc.get("execution") or {}).get("worker") or {},
        })
        return detail

    run_dir = _safe_child(base, run_id)
    if run_dir and run_dir.is_dir():
        detail: dict[str, Any] = {"id": run_id, "kind": "dir", "parse_warnings": []}
        doc, err = _read_json(run_dir / "normalized.json")
        if err:
            detail["parse_warnings"].append(err)
        if isinstance(doc, dict):
            synth = doc.get("synthesis") or {}
            detail.update(
                {
                    "started": doc.get("started"),
                    "elapsed_s": doc.get("elapsed_s"),
                    "parallel_first_pass_ms": doc.get("parallel_first_pass_ms"),
                    "prompt": doc.get("prompt"),
                    "availability": doc.get("availability"),
                    "workers": [
                        {
                            k: r.get(k)
                            for k in (
                                "worker", "role", "model", "returned_model", "backend",
                                "available", "ok", "http_status", "latency_ms",
                                "finish_reason", "possibly_truncated", "answer_source",
                                "warnings", "fact_conflicts", "answer",
                            )
                        }
                        for r in doc.get("workers") or []
                        if isinstance(r, dict)
                    ],
                    "synthesis": {
                        k: synth.get(k)
                        for k in (
                            "worker", "model", "backend", "available", "ok",
                            "http_status", "latency_ms", "finish_reason",
                            "possibly_truncated", "warnings", "fact_conflicts", "answer",
                        )
                    },
                }
            )
        md_path = run_dir / "run.md"
        if md_path.is_file():
            text, merr = _read_text(md_path)
            if merr:
                detail["parse_warnings"].append(merr)
            else:
                detail["run_md"] = text
        return detail

    md = _safe_child(base, run_id + ".md")
    if md and md.is_file():
        text, err = _read_text(md)
        detail = {"id": run_id, "kind": "legacy", "parse_warnings": []}
        if err or text is None:
            detail["parse_warnings"].append(err or "ARTIFACT_READ_ERROR")
            return detail
        parsed = _parse_legacy_md(text)
        detail.update(parsed)
        detail["run_md"] = text
        return detail

    return None
