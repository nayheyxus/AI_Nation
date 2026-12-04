"""Dispatch authorization under enforced budgets (correction 2). Pure.

Terms
  selection budget  ENFORCED: selection must complete, and dispatch must begin,
                    within `selection_budget_s` of the selection start. A late
                    selection never authorizes dispatch, even if graph time remains.
  observed timing   RECORDED only (observed_selection_s). Observations may be used
                    to choose a budget (basis DERIVED_FROM_OBSERVATION); a measured
                    maximum is never treated as a proven runtime maximum.
  tolerance         a DECLARED allowance per attempt for the executor's own
                    bookkeeping between attempts and clock granularity. It does not
                    bound OS scheduling, snapshot probing or provider behaviour;
                    those are bounded only by the runtime checks below.

Static WCET (graph.wcet) assumes budgets are enforced; this module is the
enforcement point. All times are monotonic seconds supplied by the caller.
"""
from __future__ import annotations

import math

EPS = 1e-9


def _finite(*xs) -> bool:
    return all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in xs)


def authorize_dispatch(*, graph_deadline_mono: float, selection_started_mono: float,
                       selection_completed_mono: float, now_mono: float,
                       selection_budget_s: float, timeout_s: float, tolerance_s: float) -> dict:
    base = {"authorized": False, "code": None, "observed_selection_s": None,
            "remaining_s": None, "must_end_by_mono": None}
    if not _finite(graph_deadline_mono, selection_started_mono, selection_completed_mono, now_mono,
                   selection_budget_s, timeout_s, tolerance_s) \
            or not (selection_started_mono <= selection_completed_mono <= now_mono) \
            or selection_budget_s <= 0 or timeout_s <= 0 or tolerance_s < 0:
        return {**base, "code": "CLOCK_INVALID"}
    observed = selection_completed_mono - selection_started_mono
    remaining = graph_deadline_mono - now_mono
    base.update(observed_selection_s=observed, remaining_s=remaining)
    window_end = selection_started_mono + selection_budget_s
    if selection_completed_mono > window_end + EPS or now_mono > window_end + EPS:
        return {**base, "code": "SELECTION_BUDGET_EXCEEDED"}
    if remaining + EPS < timeout_s + tolerance_s:
        return {**base, "code": "DEADLINE_INSUFFICIENT"}
    return {**base, "authorized": True, "must_end_by_mono": now_mono + timeout_s}


def budget_from_observations(samples_s: list[float], *, margin_factor: float, floor_s: float) -> dict:
    """Choose an ENFORCED selection budget from observations. The result is a
    policy choice, labelled as such: observed_max_s is not a proven maximum."""
    clean = [s for s in samples_s if _finite(s) and s >= 0]
    if not clean or not _finite(margin_factor, floor_s) or margin_factor < 1 or floor_s <= 0:
        return {"ok": False, "code": "TEMPLATE_PARAM_INVALID"}
    observed_max = max(clean)
    return {"ok": True, "selection_budget_s": max(floor_s, observed_max * margin_factor),
            "selection_budget_basis": "DERIVED_FROM_OBSERVATION", "observed_max_s": observed_max,
            "samples": len(clean), "margin_factor": margin_factor,
            "proven_runtime_maximum": False}
