"""System-template registry. Callers cannot send raw system prompts in R1.

Each template is composed ONLY of legacy text extracted mechanically into
legacy_prompts.py. The caller-side envelope system text
(intelligence_context.SYSTEM) is deliberately NOT included: it belongs to the
caller's rendering and is therefore part of the budget rendering scope.
"""
from __future__ import annotations

import hashlib

from fabric import legacy_prompts as L


def _entry(text: str, provenance: str) -> dict:
    data = text.encode("utf-8")
    return {"text": text, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(),
            "provenance": provenance}


SYSTEM_TEMPLATES: dict[str, dict] = {
    "DIRECT_V1": _entry(L.LEGACY_PRIMARY_SYSTEM, "warm_task.run primary stage"),
    "DRAFT_V1": _entry(L.LEGACY_PRIMARY_SYSTEM, "warm_task.run primary stage (QUALITY primary)"),
    "CRITIC_GROUNDED_V1": _entry(L.LEGACY_QUALITY_CRITIC_SYSTEM + L.LEGACY_I2_CRITIQUE_SUFFIX,
                                 "ask.QUALITY_CRITIC_SYSTEM + intelligence.prepare critique suffix"),
    "REVISE_VERIFIED_V1": _entry(L.LEGACY_QUALITY_SYNTHESIS_SYSTEM + L.LEGACY_I2_SYNTHESIS_SUFFIX,
                                 "ask.QUALITY_SYNTHESIS_SYSTEM + intelligence.prepare synthesis suffix"),
    "PANEL_ANSWER_V1": _entry(L.LEGACY_PRIMARY_SYSTEM, "warm_task.run primary stage (compose candidates)"),
    "SYNTHESIZE_PANEL_V1": _entry(L.LEGACY_COUNCIL_SYNTHESIS_SYSTEM, "coordinator.X1_LOCAL system (FULL_COUNCIL)"),
}
