"""Phase 1A evidence-only projections. No transport, policy, or lifecycle imports."""
from __future__ import annotations

import copy
import math
import re
from datetime import datetime, timezone

NODE_SCHEMA = "NodeEvidenceV1"
FIT_SCHEMA = "NodeModelFactsV1"
PERFORMANCE_SCHEMA = "NodeModelPerformanceEvidenceV1"
STALE_SECONDS = 30
RECENT_SECONDS = 60
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\Z")


def identifier(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise ValueError("invalid identifier")
    return value


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def epoch(value):
    if not isinstance(value, str):
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt.timestamp() if dt.tzinfo else None
    except (ValueError, OverflowError, OSError):
        return None


def number(value, integer=False):
    return (type(value) in (int, float) and 0 <= value <= 2**63 - 1
            and math.isfinite(value)
            and (not integer or type(value) is int))


def fact(value=None, *, at=None, source="not_observed", provenance="unknown",
         support=None, now=None, reason=None):
    stamp = epoch(at)
    now = epoch(now) if isinstance(now, str) else now
    now = now if now is not None else epoch(utc_now())
    valid_time = stamp is not None and stamp <= now
    age = now - stamp if valid_time else None
    return {"value": copy.deepcopy(value), "observed_at": at if valid_time else None,
            "source": source, "provenance": provenance,
            "support": support or ("observed" if value is not None else "not_observed"),
            "freshness": ("unknown" if age is None else
                          "stale" if age > STALE_SECONDS else "fresh"),
            "age_s": age, "reason": reason}


def memory_evidence(node, sample=None, now=None):
    """Only explicit byte counters are measurements; descriptions classify topology only.

    Normalized collector seam: {at, source, system: {total_bytes, free_bytes,
    used_bytes}, accelerator: {...}, gpu_visible_bytes, gpu_reservable_bytes}.
    Live samples arrive only from authenticated probe-cached telemetry; evidence
    GETs never collect. Shared counters never add RAM.
    """
    text = str(node.get("machine", "")).lower()
    topology = node.get("memory_topology")
    if topology not in {"discrete", "shared", "unified", "cpu"}:
        topology = ("unified" if re.search(r"apple\s+m\d", text) else
                    "shared" if "890m" in text or "hx 370" in text else
                    "discrete" if "rtx" in text or "nvidia" in text else "unknown")
    sample = sample if isinstance(sample, dict) else {}
    at, source = sample.get("at"), sample.get("source", "memory_collector")
    def measured(value, reason=None):
        stamp = epoch(at)
        valid = number(value, integer=True) and stamp is not None and stamp <= epoch(now or utc_now())
        return fact(value if valid else None, at=at if valid else None, source=source,
                    provenance="reported" if valid else "unknown", now=now,
                    reason=reason or ("invalid_or_unavailable" if not valid else None))
    domains = []
    def domain(kind, pool, values):
        values = values if isinstance(values, dict) else {}
        counters = {k: measured(values.get(k)) for k in ("total_bytes", "free_bytes", "used_bytes")}
        total = counters["total_bytes"]["value"]
        for key in ("free_bytes", "used_bytes"):
            v = counters[key]["value"]
            if total is not None and v is not None and v > total:
                counters[key] = measured(None, "counter_exceeds_total")
        free, used = counters["free_bytes"]["value"], counters["used_bytes"]["value"]
        if total is not None and free is not None and used is not None and free + used > total:
            for key in ("free_bytes", "used_bytes"):
                counters[key] = measured(None, "inconsistent_counters")
        domains.append({"kind": kind, "physical_pool": pool, **counters})
    domain("unified_physical" if topology == "unified" else "system_ram", "host", sample.get("system"))
    if topology == "discrete":
        domain("dedicated_vram", "accelerator", sample.get("accelerator"))
    system_sample = sample.get("system") if isinstance(sample.get("system"), dict) else {}
    return {"schema_version": "MemoryDomainsV1",
            "topology": fact(topology, source="node_configuration", provenance="configured",
                             support="configured", now=now),
            "domains": domains,
            "accelerator_memory": fact("not_applicable" if topology == "cpu" else
                                       "shares_host_pool" if topology in {"shared", "unified"} else
                                       "dedicated" if topology == "discrete" else None,
                                       source="topology_projection", provenance="derived", now=now),
            "gpu_visible_bytes": measured(sample.get("gpu_visible_bytes")),
            "gpu_reservable_bytes": measured(sample.get("gpu_reservable_bytes")),
            "gpu_available": fact(now=now),
            "windows_commit": {
                "limit_bytes": measured(system_sample.get("commit_limit_bytes")),
                "available_bytes": measured(system_sample.get("commit_available_bytes")),
                "used_bytes": measured(system_sample.get("commit_used_bytes")),
                "note": "Commit headroom is not admission authority; free RAM is not headroom.",
            },
            "sample_node_id": sample.get("node_id"),
            "sample_device_identity": sample.get("device_identity"),
            "sample_incarnation": sample.get("incarnation"),
            "accounting_rule": "Count each physical_pool once; visibility/reservability is not extra capacity."}


def node_evidence(node, cached=None, traffic=None, history=(), now=None):
    now = now or utc_now()
    cached = cached or {}
    record = cached.get("latest") or {}
    at = record.get("probed_at")
    reins = record.get("reins") or {}
    engine = record.get("engine") or {}
    state = reins.get("state")
    control = ("reachable" if state in {"AUTHENTICATED", "AUTH_DISABLED", "AUTH_FAILED"}
               else "unreachable" if state == "UNREACHABLE" else None)
    failed = state in {"UNREACHABLE", "AUTH_FAILED", "DEGRADED"} or bool(engine.get("probe_error"))
    # A failed protected probe cannot furnish a current engine assertion.
    engine_value = None
    if state in {"AUTHENTICATED", "AUTH_DISABLED"} and not engine.get("probe_error"):
        engine_value = ("stopped" if engine.get("state") == "STOPPED" else
                        "reachable" if engine.get("engine_healthy") is True else
                        "unreachable" if engine.get("engine_healthy") is False else None)
    def observed(value, reason=None):
        return fact(value, at=at, source="reins_status_cache", provenance="reported" if value is not None else "unknown",
                    now=now, reason=reason)
    traffic = traffic or {}
    last_at = traffic.get("last_activity_at")
    recent = None if epoch(last_at) is None else 0 <= epoch(now) - epoch(last_at) <= RECENT_SECONDS
    successes = [r for r in history if r["outcome"] == "success"]
    success = max(successes, key=lambda r: epoch(r["timestamp"]), default=None)
    return {"schema_version": NODE_SCHEMA, "node_id": identifier(node["id"]), "as_of": now,
            "liveness": {
                "control_plane": observed(control),
                "control_probe_state": observed(state),
                "engine": observed(engine_value),
                "engine_state": observed(engine.get("state") if engine_value is not None else None),
                "probe_failed": observed(
                    failed if state not in (None, "NOT_CONFIGURED") else None,
                    "no_control_plane_configured_no_probe_attempted" if state == "NOT_CONFIGURED" else None),
                "last_successful_observation": fact(cached.get("last_success_at"), at=cached.get("last_success_at"),
                    source="reins_status_cache", provenance="reported", now=now),
                "active_requests": fact(traffic.get("active_requests"), at=traffic.get("sampled_at"),
                    source="ask_stream_hook", provenance="measured" if traffic else "unknown", now=now,
                    reason="tracked_requests_only_best_effort_lower_bound"),
                "recent_traffic": fact(recent, at=last_at, source="ask_stream_hook",
                    provenance="measured" if recent is not None else "unknown", now=now),
                "last_successful_request": fact(success["source_id"] if success else None,
                    at=success["timestamp"] if success else None, source="performance_store", provenance="measured", now=now),
                "traffic_scope": "instrumented Ask streams only; absence is not node inactivity"},
            "memory": memory_evidence(node, record.get("memory_sample"), now=now),
            "model_readiness": {"identity": observed(engine.get("loaded_model") if engine_value else None),
                                "proof": fact(None, support="unsupported", reason="alias_or_reachability_is_not_exact_model_readiness", now=now)},
            "performance": copy.deepcopy(list(history))}
