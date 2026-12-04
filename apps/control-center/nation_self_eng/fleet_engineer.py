"""Per-ticket local Engineer calls with lightweight metrics. Proposal-only."""
from __future__ import annotations

import json
import time
from pathlib import Path

from nation_self_eng.engineer import propose
from nation_self_eng.isolate import allocate
from nation_self_eng.provider import LocalOpenAIProvider
from nation_self_eng.workqueue import CANDIDATE_ALLOWED, tickets_from_report, write_queue


def _ticket_report(full_report, ticket):
    owner = ticket.get("affected_node")
    fleet = {owner: (full_report.get("fleet") or {}).get(owner)} if owner else {}
    findings = [f for f in full_report.get("findings") or [] if f.get("code") == ticket.get("finding") and f.get("owner") == owner]
    return {
        **{k: full_report.get(k) for k in ("doctor_contract", "observed_at", "read_only", "mutation_authority", "severity", "confidence")},
        "fleet": {k: v for k, v in fleet.items() if v is not None},
        "findings": findings,
        "recommended_next_checks": full_report.get("recommended_next_checks") or [],
        "distinctions": full_report.get("distinctions") or {},
    }


def run_ticket_engineer(report, ticket, *, source_root, provider=None):
    started = time.monotonic()
    subset = _ticket_report(report, ticket)
    packet = propose(subset, source_root=source_root, provider=provider, generate_workspace=True)
    elapsed = time.monotonic() - started
    log = packet.get("context_log") or {}
    advisory = packet.get("model_advisory") or {}
    metrics = {
        "ticket_id": ticket.get("ticket_id"),
        "finding": ticket.get("finding"),
        "authority_class": ticket.get("authority_class"),
        "model": (packet.get("provider") or {}).get("model"),
        "provider": (packet.get("provider") or {}).get("kind"),
        "context_tokens_est": log.get("tokens_used_est"),
        "token_budget": log.get("token_budget"),
        "files_supplied": [r.get("path") for r in log.get("files_supplied") or []],
        "files_included": [r.get("path") for r in log.get("files_supplied") or [] if r.get("reason") == "included"],
        "total_response_s": round(elapsed, 3),
        "output_length": len(packet.get("llm_text") or ""),
        "safety_admitted": (packet.get("safety") or {}).get("admitted"),
        "advisory_status": advisory.get("status"),
        "advisory_refused": advisory.get("refused"),
        "envelope_primary": (packet.get("envelope") or {}).get("diagnosis", {}).get("primary") if isinstance((packet.get("envelope") or {}).get("diagnosis"), dict) else None,
        "provider_error": (packet.get("provider") or {}).get("error"),
        "useful": advisory.get("status") == "ADVISORY" and not advisory.get("refused"),
        "malformed": advisory.get("status") in ("NO_MODEL_PROPOSAL",) and not packet.get("llm_text"),
        "prohibited": advisory.get("status") == "REFUSED",
    }
    return packet, metrics


def run_fleet_engineer(report, *, source_root, provider=None, max_tickets=8):
    isolate = allocate()
    queue = tickets_from_report(report)
    write_queue(queue, isolate)
    provider = provider or LocalOpenAIProvider(timeout_s=60)
    results = []
    for ticket in queue["tickets"][:max_tickets]:
        packet, metrics = run_ticket_engineer(report, ticket, source_root=source_root, provider=provider)
        isolate.write_text("ticket-%s.envelope.json" % ticket["ticket_id"],
                           json.dumps(packet.get("envelope"), indent=2, ensure_ascii=True, default=str) + "\n")
        isolate.write_text("ticket-%s.advisory.json" % ticket["ticket_id"],
                           json.dumps(packet.get("model_advisory"), indent=2, ensure_ascii=True, default=str) + "\n")
        isolate.write_text("ticket-%s.metrics.json" % ticket["ticket_id"],
                           json.dumps(metrics, indent=2, ensure_ascii=True, default=str) + "\n")
        results.append({"ticket": ticket, "metrics": metrics,
                        "envelope": packet.get("envelope"),
                        "advisory": packet.get("model_advisory"),
                        "safety": packet.get("safety")})
    isolate.write_text("engineer-live-fleet-results.json",
                       json.dumps({"queue": queue, "results": [
                           {"ticket_id": r["ticket"]["ticket_id"], "metrics": r["metrics"],
                            "advisory_status": (r["advisory"] or {}).get("status"),
                            "repair": (r["envelope"] or {}).get("proposed_repair")}
                           for r in results
                       ]}, indent=2, ensure_ascii=True, default=str) + "\n")
    return queue, results, isolate
