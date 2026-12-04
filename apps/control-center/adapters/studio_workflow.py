"""Studio R0.1 workflow proxy.

Forwards the bounded media-job API to a node's /studio/v1/r0.1/* routes.
The browser never sees the node bearer. Displacement confirmation is refused
here and is not forwarded. R0 routes in studio_product.py are not changed.

Studio G1: when studio_genlab is enabled, one more node (the GenLab execution
node, inproc://genlab) is listed beside the declared Studio nodes. GenLab
providers are pinned explicitly; the Wan2.1 auto-choice is unchanged.
"""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from adapters import studio_genlab
from adapters.studio_product import (
    JOB_ID_RE,
    NODE_ID_RE,
    READ_TIMEOUT_S,
    STATUS_TIMEOUT_S,
    SUBMIT_TIMEOUT_S,
    StudioProduct,
    _strip,
    default_transport,
    studio_nodes,
)

INVENTORY_SCHEMA = "StudioProviderInventoryV1"
APPROVED = {"image": "wan21_t2i_1_3b", "video": "wan21_t2v_1_3b"}
GENLAB = dict(studio_genlab.GENLAB_PROVIDERS)


class DisplacementAttempt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirm: bool = False
    production_model_id: Optional[str] = Field(default=None, max_length=256)


class WorkflowJobIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node: Optional[str] = Field(default=None, max_length=32)
    mode: str = Field(pattern="^(image|video)$")
    prompt: str = Field(min_length=1, max_length=2000)
    negative_prompt: Optional[str] = Field(default=None, max_length=1000)
    aspect: str = Field(default="16:9", pattern="^(16:9|9:16|1:1)$")
    duration: Optional[str] = Field(default=None, pattern="^(1\\.5s|3s|5s)$")
    seed: Optional[int] = Field(default=None, ge=0, le=2**31 - 1)
    provider_id: Optional[str] = Field(default=None, max_length=64)
    displacement: Optional[DisplacementAttempt] = None
    # Studio G1 (GenLab providers only; refused for Wan2.1 providers)
    resolution: Optional[str] = Field(default=None, pattern="^(1024x1024|1216x832|832x1216)$")
    count: Optional[int] = Field(default=None, ge=1, le=4)
    worker: Optional[str] = Field(default=None, pattern="^(auto|desktop|msi|asus)$")
    preset: Optional[str] = Field(default=None, pattern="^P[0-3]$")
    shots: Optional[list[str]] = Field(default=None, min_length=1, max_length=3)


def _held(detail: str) -> tuple[int, dict[str, Any]]:
    return 409, {"detail": {"code": "PRODUCTION_MODEL_HELD", "detail": detail}}


class StudioWorkflow:
    def __init__(self, nodes: Optional[dict[str, str]] = None, transport=None):
        self._nodes = nodes
        self.transport = transport or studio_genlab.routing_transport(default_transport)

    def nodes(self) -> dict[str, str]:
        if self._nodes is not None:
            return dict(self._nodes)
        declared = studio_nodes()
        for node_id, url in studio_genlab.node().items():
            declared.setdefault(node_id, url)  # a declared Studio node with the same id wins
        return declared

    def _genlab_node(self) -> Optional[str]:
        for node_id, url in self.nodes().items():
            if url.startswith(studio_genlab.INPROC_URL):
                return node_id
        return None

    def _url(self, node_id: str) -> str:
        if not NODE_ID_RE.fullmatch(node_id or ""):
            raise HTTPException(status_code=400, detail={"code": "INVALID_NODE", "detail": "invalid node id"})
        url = self.nodes().get(node_id)
        if not url:
            raise HTTPException(
                status_code=404,
                detail={"code": "NODE_NOT_DECLARED", "detail": f"{node_id} declares no studio_url"},
            )
        return url

    def _offline(self, node_id: str, status: int) -> dict[str, Any]:
        code = "NODE_OFFLINE" if status == 0 else ("REINS_AUTH_REFUSED" if status in (401, 403) else "BACKEND_ERROR")
        return {"node_id": node_id, "reachable": False, "code": code, "providers": []}

    def inventory(self) -> dict[str, Any]:
        rows = []
        for node_id, url in sorted(self.nodes().items()):
            status, body, _meta = self.transport(url + "/studio/v1/r0.1/inventory", "GET", None, STATUS_TIMEOUT_S)
            if status != 200 or not isinstance(body, dict) or body.get("schema_version") != INVENTORY_SCHEMA:
                rows.append(self._offline(node_id, status))
                continue
            if body.get("node_id") != node_id:
                rows.append({
                    "node_id": node_id,
                    "reachable": False,
                    "code": "NODE_IDENTITY_MISMATCH",
                    "providers": [],
                })
                continue
            kept = dict(body)
            kept["reachable"] = True
            rows.append(_strip(kept))
        return {
            "schema_version": "StudioWorkflowInventoryV1",
            "api": "studio-workflow.r0.1",
            "declared_nodes": sorted(self.nodes()),
            "nodes": rows,
            "approved_providers": dict(APPROVED),
            "genlab_providers": dict(GENLAB),
            "displacement": "refused",
            "silent_fallback": False,
            "reports_progress_percent": False,
            "one_job_at_a_time": True,
        }

    def _choose(self, mode: str) -> tuple[Optional[str], Optional[tuple[int, dict[str, Any]]]]:
        inventory = self.inventory()
        held = False
        for node in inventory["nodes"]:
            if not node.get("reachable"):
                continue
            production = node.get("production") or {}
            if production.get("ready"):
                held = True
                continue
            for row in node.get("providers") or []:
                if row.get("provider_id") == APPROVED[mode] and row.get("production_usable"):
                    return node["node_id"], None
        if held:
            return None, _held("the production model is READY; R0.1 will not stop it")
        return None, (409, {"detail": {"code": "NO_COMPATIBLE_NODE", "detail": f"no declared node can run {mode}"}})

    def submit(self, job: WorkflowJobIn) -> tuple[int, Any]:
        if job.displacement is not None and job.displacement.confirm:
            return _held("displacement confirmation is not honored and was not forwarded")
        genlab_fields = [f for f in studio_genlab.GENLAB_FIELDS if getattr(job, f) is not None]
        if job.provider_id in studio_genlab.GENLAB_PROVIDER_IDS:
            return self._submit_genlab(job)
        if genlab_fields:
            return 422, {"detail": {"code": "INVALID_PARAMS",
                                    "detail": f"{', '.join(genlab_fields)} apply only to GenLab providers; nothing was forwarded"}}
        if job.node:
            node_id = job.node
            url = self._url(node_id)
        else:
            node_id, refusal = self._choose(job.mode)
            if refusal is not None or node_id is None:
                return refusal or (409, {"detail": {"code": "NO_COMPATIBLE_NODE", "detail": "no node"}})
            url = self._url(node_id)
        body = job.model_dump(exclude={"node", "displacement"}, exclude_none=True)
        status, payload, _meta = self.transport(url + "/studio/v1/r0.1/jobs", "POST", body, SUBMIT_TIMEOUT_S)
        if status == 0:
            return 502, {"detail": {"code": "NODE_OFFLINE", "detail": f"{node_id} Studio node did not answer"}}
        if status in (401, 403):
            return 502, {"detail": {"code": "REINS_AUTH_REFUSED", "detail": f"{node_id} rejected the Control Center credential"}}
        if isinstance(payload, dict):
            payload = dict(payload)
            payload.setdefault("node_id", node_id)
        return status, _strip(payload)

    def _submit_genlab(self, job: WorkflowJobIn) -> tuple[int, Any]:
        node_id = self._genlab_node()
        if node_id is None:
            return 409, {"detail": {"code": "NO_COMPATIBLE_NODE", "detail": "the GenLab execution node is not enabled"}}
        if job.node and job.node != node_id:
            return 422, {"detail": {"code": "PROVIDER_PIN_REFUSED", "detail": f"GenLab providers run only on {node_id}"}}
        if job.duration is not None or job.aspect != "16:9":
            return 422, {"detail": {"code": "INVALID_PARAMS",
                                    "detail": "GenLab uses resolution (image) or preset (video) instead of aspect/duration"}}
        body = job.model_dump(exclude={"node", "displacement", "aspect", "duration"}, exclude_none=True)
        status, payload, _meta = self.transport(self._url(node_id) + "/studio/v1/r0.1/jobs", "POST", body, SUBMIT_TIMEOUT_S)
        if status == 0:
            return 502, {"detail": {"code": "NODE_OFFLINE", "detail": f"{node_id} GenLab node did not answer"}}
        if isinstance(payload, dict):
            payload = dict(payload)
            payload.setdefault("node_id", node_id)
        return status, _strip(payload)

    def _read(self, node_id: str, job_id: str, suffix: str) -> tuple[int, Any]:
        url = self._url(node_id)
        if not JOB_ID_RE.fullmatch(job_id or ""):
            return 400, {"detail": {"code": "INVALID_PARAMS", "detail": "invalid job id"}}
        status, payload, _meta = self.transport(f"{url}/studio/v1/r0.1/jobs/{job_id}{suffix}", "GET", None, READ_TIMEOUT_S)
        if status == 0:
            return 502, {"detail": {"code": "NODE_OFFLINE", "detail": f"{node_id} Studio node did not answer"}}
        payload = _strip(payload)
        if isinstance(payload, dict) and status == 200 and suffix == "":
            artifact = payload.get("artifact") if isinstance(payload.get("artifact"), dict) else None
            payload["media_url"] = (
                f"/api/studio/r0.1/nodes/{node_id}/jobs/{job_id}/media" if artifact and artifact.get("sha256") else None
            )
        return status, payload

    def job(self, node_id: str, job_id: str) -> tuple[int, Any]:
        return self._read(node_id, job_id, "")

    def reuse(self, node_id: str, job_id: str) -> tuple[int, Any]:
        return self._read(node_id, job_id, "/reuse")

    def cancel(self, node_id: str, job_id: str) -> tuple[int, Any]:
        url = self._url(node_id)
        if not JOB_ID_RE.fullmatch(job_id or ""):
            return 400, {"detail": {"code": "INVALID_PARAMS", "detail": "invalid job id"}}
        status, payload, _meta = self.transport(
            f"{url}/studio/v1/r0.1/jobs/{job_id}/cancel", "POST", {}, SUBMIT_TIMEOUT_S
        )
        if status == 0:
            return 502, {"detail": {"code": "NODE_OFFLINE", "detail": f"{node_id} Studio node did not answer"}}
        return status, _strip(payload)

    def jobs(self, limit: int) -> dict[str, Any]:
        out, errors = [], []
        for node_id, url in sorted(self.nodes().items()):
            status, payload, _meta = self.transport(
                f"{url}/studio/v1/r0.1/jobs?limit={int(limit)}", "GET", None, READ_TIMEOUT_S
            )
            if status != 200 or not isinstance(payload, dict):
                errors.append({"node_id": node_id, "code": "NODE_OFFLINE" if status == 0 else "BACKEND_ERROR", "http": status})
                continue
            for job in _strip(payload.get("jobs") or []):
                if isinstance(job, dict) and isinstance(job.get("job_id"), str) and JOB_ID_RE.fullmatch(job["job_id"]):
                    artifact = job.get("artifact") if isinstance(job.get("artifact"), dict) else None
                    job["media_url"] = (
                        f"/api/studio/r0.1/nodes/{node_id}/jobs/{job['job_id']}/media"
                        if artifact and artifact.get("sha256") else None
                    )
                    out.append(job)
        out.sort(key=lambda job: str(job.get("job_id")), reverse=True)
        return {"schema_version": "StudioWorkflowHistoryV1", "jobs": out[:limit], "errors": errors}

    def media(self, node_id: str, job_id: str):
        # Reuse the R0 byte proxy bounds. The node path is the R0.1 media route.
        product = StudioProduct(nodes=self.nodes(), transport=self.transport)
        original = product.transport

        def redirected(url, method="GET", body=None, timeout=0, raw=False):
            fixed = url.replace("/studio/v1/jobs/", "/studio/v1/r0.1/jobs/")
            return original(fixed, method, body, timeout, raw)

        product.transport = redirected
        return product.media(node_id, job_id)


def build_router(workflow: StudioWorkflow) -> APIRouter:
    router = APIRouter(prefix="/api/studio/r0.1", tags=["AI NATION Studio R0.1"])

    @router.get("/inventory")
    def inventory():
        return workflow.inventory()

    @router.post("/jobs")
    def submit(job: WorkflowJobIn):
        status, payload = workflow.submit(job)
        return JSONResponse(status_code=status, content=payload)

    @router.get("/jobs")
    def jobs(limit: int = Query(10, ge=1, le=50)):
        return workflow.jobs(limit)

    @router.get("/nodes/{node_id}/jobs/{job_id}")
    def job(node_id: str, job_id: str):
        status, payload = workflow.job(node_id, job_id)
        return JSONResponse(status_code=status, content=payload)

    @router.post("/nodes/{node_id}/jobs/{job_id}/cancel")
    def cancel(node_id: str, job_id: str):
        status, payload = workflow.cancel(node_id, job_id)
        return JSONResponse(status_code=status, content=payload)

    @router.get("/nodes/{node_id}/jobs/{job_id}/reuse")
    def reuse(node_id: str, job_id: str):
        status, payload = workflow.reuse(node_id, job_id)
        return JSONResponse(status_code=status, content=payload)

    @router.get("/nodes/{node_id}/jobs/{job_id}/media")
    def media(node_id: str, job_id: str):
        return workflow.media(node_id, job_id)

    return router


def default_router() -> APIRouter:
    return build_router(StudioWorkflow())
