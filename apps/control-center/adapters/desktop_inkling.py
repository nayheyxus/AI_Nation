"""Inkling Chat R1: explicit Desktop chat reaches the engine Desktop REINS reports active.

An explicit DESKTOP chat request (strategy DIRECT, node DESKTOP) is answered by the
engine the operator selected on the Models page:

* Qwen active  -> the DESKTOP row is untouched (existing :8081 path, R0/R0.1).
* Inkling active -> the DESKTOP row is re-identified as Inkling, but only after
  Desktop REINS' authenticated forward (GET /engine/inkling/v1/models) confirms it
  is serving exactly the Inkling alias; dispatch then goes to that forward through
  coordinator.DESKTOP_INKLING.

Ownership, freshness, busy, desired-state, policy, reservation and lease evidence on
the row are NOT touched here: they stay exactly what REINS reported and are judged
by intelligence_admission as for any other row. Nothing here starts, stops or
switches a model, and AUTO never calls this (Inkling is not a fleet worker).
"""
from __future__ import annotations

from typing import Any

import coordinator

NODE = "DESKTOP"
PROFILE_ID = coordinator.DESKTOP_INKLING_PROFILE_ID
ALIAS = coordinator.DESKTOP_INKLING["model"]
RUNTIME = coordinator.DESKTOP_INKLING["runtime"]
MODELS_PATH = "/engine/inkling/v1/models"
MODELS_TIMEOUT_S = 10


def worker() -> dict[str, Any]:
    return dict(coordinator.DESKTOP_INKLING)


def _forward_detail(status: int, payload: Any) -> str:
    detail = payload.get("detail") if isinstance(payload, dict) else None
    if isinstance(detail, dict):
        return f"{detail.get('code') or 'REFUSED'}: {str(detail.get('detail') or '')[:200]}".rstrip(": ")
    if status == 0:
        return "Desktop REINS unreachable"
    return f"HTTP {status}"


def observe() -> dict[str, Any]:
    """Authenticated served-identity read through Desktop REINS (GET only)."""
    from adapters import reins
    base = reins.reins_url_for(NODE)
    if not base:
        return {"verified": False, "http_status": 0, "detail": "Desktop REINS is not configured"}
    status, payload = reins._call(base + MODELS_PATH, method="GET", timeout=MODELS_TIMEOUT_S)
    rows = payload.get("data") if isinstance(payload, dict) else None
    ids = [str(r.get("id")) for r in rows if isinstance(r, dict) and r.get("id")] if isinstance(rows, list) else None
    if status != 200 or ids != [ALIAS]:
        return {"verified": False, "http_status": status, "served": ids,
                "detail": _forward_detail(status, payload) if status != 200
                else f"SERVED_IDENTITY_MISMATCH: {ids}"}
    context = rows[0].get("max_context_length")
    return {"verified": True, "http_status": status, "served": ids,
            "context": context if type(context) is int and context > 0 else None, "detail": None}


def active(row: dict[str, Any]) -> bool:
    """Desktop REINS reports the Inkling profile as the current engine."""
    return row.get("node") == NODE and row.get("loaded_model") == PROFILE_ID


def inkling_row(row: dict[str, Any], observation: dict[str, Any]) -> dict[str, Any]:
    verified = observation.get("verified") is True
    ready = verified and row.get("reins_engine_state") == "READY"
    return {**row,
            "engine": "inkling", "runtime": RUNTIME, "exact_profile": PROFILE_ID,
            "configured_model": ALIAS,
            "observed_model": ALIAS if verified else None,
            "state": "ONLINE" if verified else "OFFLINE",
            "http_status": observation.get("http_status"),
            "served_context": observation.get("context") if verified else None,
            "resident": ready, "process_healthy": ready,
            "chat_probe_ok": None,
            "route_state": "AVAILABLE" if ready else "UNAVAILABLE",
            "wakeable": False, "available_for_auto_route": False,
            "availability_reason": ("Inkling served identity verified through Desktop REINS" if verified
                                    else "Inkling forward refused: " + str(observation.get("detail"))),
            "inkling_forward": {k: observation.get(k) for k in ("verified", "http_status", "served", "detail")}}


def resolve(snapshot: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Re-identify the DESKTOP row as Inkling when, and only when, Inkling is active."""
    out = []
    for row in snapshot:
        out.append(inkling_row(row, observe()) if active(row) else row)
    return out
