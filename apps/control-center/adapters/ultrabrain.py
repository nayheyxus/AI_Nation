"""UltraBrain research projection. Configuration and published caches only.

No probe, transport, reservation, model manager or execution entry point.
The injected sources are the same contracts used by Control Center evidence.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi import APIRouter, HTTPException
from adapters.evidence_contracts import fact, node_evidence, utc_now

SCHEMA = "UltraBrainResearchV1"
NODE_IDS = ("DESKTOP", "MSI", "X1", "MAC")


def enabled():
    return os.environ.get("CC_ULTRABRAIN_ENABLED", "1") == "1"


def read_fleet(path):
    try:
        with Path(path).open('rb') as stream:
            data = stream.read(262145)
        if len(data) > 262144:
            return []
        rows = json.loads(data).get("nodes", [])
        return [r for r in rows if isinstance(r, dict) and r.get("id") in NODE_IDS][:4]
    except (OSError, ValueError, TypeError, AttributeError):
        return []


def project(nodes, cached, published, fleet, *, now=None, data_class="OBSERVED"):
    now = now or utc_now()
    health = {n.get("id"): n for n in published.get("nodes", [])}
    inventory = {n.get("id"): n for n in fleet}
    definitions = {n.get("id"): n for n in nodes}
    result = []
    for nid in NODE_IDS:
        node = definitions.get(nid, {"id": nid})
        evidence = node_evidence(node, cached.get(nid), now=now)
        record = cached.get(nid, {}).get("latest", {})
        reins = record.get("reins") or {}
        accepted = reins.get("state") in ("AUTHENTICATED", "AUTH_DISABLED")
        h = health.get(nid, {})
        # Only an existing bound served-context receipt is used. Catalog context
        # or configured model identity never becomes current capacity/residency.
        context = h.get("served_context") if h.get("state") == "ONLINE" else None
        config = inventory.get(nid, {})
        declared = {k: fact(config.get(k), source="superbrain-fleet.json", provenance="configured",
                            support="configured", now=now)
                    for k in ("device_memory_bytes", "system_ram_bytes", "runtime_build", "backend")}
        declared["machine"] = fact(node.get("machine"), source="cc_config.node_definitions",
                                   provenance="configured", support="configured", now=now)
        result.append({"id": nid, "evidence": evidence, "declared": declared,
                       "runtime_backend": fact(reins.get("backend") if accepted else None,
                           at=record.get("probed_at"), source="reins_status_cache", provenance="reported", now=now),
                       "served_context": fact(context, at=h.get("last_checked"), source="health.served_context",
                           provenance="reported", now=now)})
    return {"schema_version": SCHEMA, "app": "AI Nation Control Center", "module": "ultrabrain",
            "version": "0.1.0", "mode": "RESEARCH", "as_of": now, "data_class": data_class,
            "collection": "cached_only_no_network", "nodes": result,
            "execution": {"available": False, "prerequisites": [
                "Separately reviewed execution backend (not implemented)",
                "Qualified exact model / quantization / runtime / backend / node combination",
                "Fresh per-device memory, KV, runtime and activation-buffer evidence",
                "Measured activation transfer and correctness against a single-node reference",
                "Measured multi-request overlap for pipeline claims",
                "Separate HUMAN GO for a bounded physical experiment"]}}


def default_snapshot():
    import cc_config
    from adapters import health, reins_ops
    return project(cc_config.node_definitions(), reins_ops.cached_evidence(), health.cached_observations(),
                   read_fleet(cc_config.CONTROL_CENTER_DIR / "superbrain-fleet.json"))


def build_router(snapshot=default_snapshot):
    router = APIRouter(prefix="/api/ultrabrain", tags=["UltraBrain research"])

    @router.get("/research")
    def research():
        if not enabled():
            raise HTTPException(404, "UltraBrain disabled")
        return snapshot()

    return router
