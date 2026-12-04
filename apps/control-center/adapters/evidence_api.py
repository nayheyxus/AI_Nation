"""Read-only evidence routes with injected cached sources and no transport calls."""
from __future__ import annotations

import copy
import json
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query

from adapters.evidence_contracts import FIT_SCHEMA, fact, identifier, node_evidence, number, utc_now
from adapters.performance_evidence import Store

MAX_NODES = 32


def read_catalog(path):
    """Read catalog assertions only; no stat/hash of model files, no model manager."""
    try:
        with Path(path).open("rb") as f:
            data = f.read(256 * 1024 + 1)
        if len(data) > 256 * 1024:
            return []
        models = json.loads(data).get("models", [])
        if not isinstance(models, list) or len(models) > 128:
            return []
        return [m for m in models if isinstance(m, dict)]
    except (OSError, ValueError, TypeError, AttributeError, RecursionError):
        return []


class EvidenceService:
    def __init__(self, nodes, cached, traffic, store, catalog=lambda: []):
        self.nodes_source, self.cached_source = nodes, cached
        self.traffic_source, self.store, self.catalog_source = traffic, store, catalog

    def nodes(self):
        nodes = self.nodes_source()
        if not isinstance(nodes, list) or len(nodes) > MAX_NODES:
            raise HTTPException(503, "node inventory exceeds evidence bound")
        try:
            result = {identifier(n["id"]): copy.deepcopy(n) for n in nodes}
        except (KeyError, TypeError, ValueError):
            raise HTTPException(503, "invalid evidence node inventory") from None
        if len(result) != len(nodes):
            raise HTTPException(503, "duplicate evidence node identity")
        return result

    def check(self, value):
        try:
            return identifier(value)
        except ValueError:
            raise HTTPException(400, "invalid identifier") from None

    def get_nodes(self, node_id=None, limit=5):
        nodes = self.nodes()
        if node_id is not None:
            self.check(node_id)
            if node_id not in nodes:
                raise HTTPException(404, "unknown node")
            nodes = {node_id: nodes[node_id]}
        cached = self.cached_source()
        traffic = self.traffic_source()
        store = self.store.snapshot()
        now = utc_now()
        values = [node_evidence(n, cached.get(nid), traffic.get("nodes", {}).get(nid),
                  [r for r in store["records"] if r["node_id"] == nid and r["execution_scope"] == "node"], now)
                  for nid, n in nodes.items()]
        for value in values:
            value["performance"] = value["performance"][:limit]
        return {"schema_version": "NodeEvidenceCollectionV1", "as_of": now,
                "collection": "cached_only_no_network", "store_status": store["status"],
                "capture": traffic.get("capture", {}), "nodes": values}

    def history(self, node_id, model_id=None, limit=32):
        self.check(node_id)
        if node_id not in self.nodes() and node_id != "SUPERBRAIN":
            raise HTTPException(404, "unknown execution node")
        if model_id is not None:
            self.check(model_id)
        store = self.store.snapshot()
        # model_id here is catalog identity; no alias-to-hash promotion.
        model = self.model(model_id) if model_id is not None else None
        records = [r for r in store["records"] if r["node_id"] == node_id and
                   (model is None or (model.get("sha256") is not None and
                                      r["identity"]["model_sha256"] == model["sha256"]))]
        return {"schema_version": "PerformanceHistoryV1", "as_of": utc_now(),
                "store_status": store["status"], "records": copy.deepcopy(records[:limit]),
                "summary": None, "reason": "raw_records_only_no_cross_configuration_aggregation"}

    def model(self, model_id):
        self.check(model_id)
        for model in self.catalog_source():
            if model.get("id") == model_id:
                return model
        raise HTTPException(404, "unknown catalog model")

    def fit(self, node_id, model_id):
        self.check(node_id)
        if node_id not in self.nodes():
            raise HTTPException(404, "unknown node")
        model = self.model(model_id)
        def configured(value):
            return fact(value, source="superbrain-models.json", provenance="configured", support="configured")
        size = model.get("bytes")
        context = model.get("context")
        aux = model.get("aux_files")
        aux = aux[:16] if isinstance(aux, list) else None
        return {"schema_version": FIT_SCHEMA, "as_of": utc_now(), "node_id": node_id, "model_id": model_id,
                "model": {"file_bytes": configured(size if number(size, integer=True) else None),
                          "sha256": configured(model.get("sha256")), "path": configured(model.get("path")),
                          "quantization": configured(model.get("quantization")),
                          "context_tokens": configured(context if number(context, integer=True) else None),
                          "auxiliary_files": configured(copy.deepcopy(aux))},
                "memory": self.get_nodes(node_id)["nodes"][0]["memory"],
                "load_footprint_bytes": fact(support="unsupported", reason="no_validated_estimator"),
                "runtime_compatibility": fact(reason="not_proven_for_node_and_exact_model"),
                "history": self.history(node_id, model_id),
                "reason_codes": ["CATALOG_ASSERTIONS_NOT_FILE_VERIFICATION", "KV_CACHE_AND_RUNTIME_OVERHEAD_UNKNOWN",
                                 "NO_ADMISSION_OR_PLACEMENT_DECISION", "NODE_SELECTION_IS_SEPARATE_FROM_DISTRIBUTED_LAYER_PLACEMENT"]}


def build_router(service):
    router = APIRouter(prefix="/api/evidence", tags=["Read-only evidence"])

    @router.get("/nodes")
    def nodes(limit: int = Query(5, ge=1, le=32)):
        return service.get_nodes(limit=limit)

    @router.get("/nodes/{node_id}")
    def node(node_id: str):
        return service.get_nodes(node_id)

    @router.get("/performance/{node_id}")
    def performance(node_id: str, limit: int = Query(32, ge=1, le=32)):
        return service.history(node_id, limit=limit)

    @router.get("/nodes/{node_id}/models/{model_id}")
    def fit(node_id: str, model_id: str):
        return service.fit(node_id, model_id)

    return router


def default_router():
    # These seams only read process caches/configuration. No status()/probe().
    import cc_config
    from adapters import evidence_capture, reins_ops
    service = EvidenceService(cc_config.node_definitions, reins_ops.cached_evidence,
                              evidence_capture.snapshot, Store(evidence_capture.store_path()),
                              lambda: read_catalog(cc_config.CONTROL_CENTER_DIR / "superbrain-models.json"))
    return build_router(service)
