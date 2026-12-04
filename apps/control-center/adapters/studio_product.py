"""Studio R0 - IMAGE + VIDEO product mode (Control Center side).

The Control Center runs on X1 (no CUDA). Generation happens on a GPU node's
Studio node service (studio/studio_node), which wraps the landed Studio spine,
the Wan 2.1 runner and DesktopResourceLifecycle. This adapter:

  * discovers Studio nodes from config.json (nodes.<ID>.studio_url) - nothing
    is assumed from documents or hostnames;
  * reports each mode's state truthfully, per node (UNKNOWN when the node
    cannot be read - never READY because a file exists);
  * forwards one bounded job request to the chosen node, unchanged except for
    node selection; node refusals (GPU_BUSY, DISPLACEMENT_CONFIRMATION_REQUIRED,
    VRAM_INSUFFICIENT, ...) are passed through with their code;
  * proxies job reads and the finished media bytes.

The browser never talks to the node and never sees the bearer token. There is
no route that carries a command, a path, a port or a binary.
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
from typing import Any, Callable, Iterator, Literal, Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

import cc_config

MODES = ("image", "video")
STATUS_TIMEOUT_S = 6.0
SUBMIT_TIMEOUT_S = 30.0
READ_TIMEOUT_S = 10.0
MEDIA_TIMEOUT_S = 60.0
MAX_MEDIA_BYTES = 512 * 1024 * 1024
NODE_ID_RE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{0,31}$")
JOB_ID_RE = re.compile(r"^studio-[0-9TZ]{16}-[0-9a-f]{8}$")
# Preference among usable states when the operator did not pick a node.
USABLE_RANK = {"READY": 0, "AVAILABLE": 1}

Transport = Callable[..., tuple[int, Any, dict[str, str]]]


def _token() -> Optional[str]:
    # Same credential and source as every other X1 -> node call (adapters/reins.py).
    from adapters.reins import _token as reins_token

    return reins_token()


def _strip(value: Any) -> Any:
    # Reuse the landed Studio path redaction rather than inventing another.
    try:
        from adapters.studio_ops import _strip_paths
    except Exception:  # noqa: BLE001 - redaction must not take Studio down
        return value
    return _strip_paths(value)


def default_transport(url: str, method: str = "GET", body: Optional[dict] = None,
                      timeout: float = READ_TIMEOUT_S, raw: bool = False):
    headers = {"Accept": "application/json"}
    tok = _token()
    if tok:
        headers["Authorization"] = f"Bearer {tok}"
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        resp = urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        text = e.read().decode("utf-8", errors="replace") if e.fp else ""
        try:
            return int(e.code), json.loads(text) if text else {}, {}
        except json.JSONDecodeError:
            return int(e.code), {"detail": text[:500]}, {}
    except Exception as e:  # noqa: BLE001
        return 0, {"error": f"{type(e).__name__}: {e}"[:300]}, {}
    meta = {"content-type": resp.headers.get("Content-Type", ""),
            "content-length": resp.headers.get("Content-Length", "")}
    if raw:
        return int(resp.status), resp, meta
    with resp:
        text = resp.read().decode("utf-8", errors="replace")
    try:
        return int(resp.status), json.loads(text), meta
    except json.JSONDecodeError:
        return int(resp.status), {"detail": text[:500]}, meta


def studio_nodes(config: Optional[dict[str, Any]] = None) -> dict[str, str]:
    cfg = config if config is not None else cc_config.CONFIG
    out = {}
    for nid, overlay in (cfg.get("nodes") or {}).items():
        if not isinstance(overlay, dict) or overlay.get("enabled") is False:
            continue
        url = overlay.get("studio_url")
        if isinstance(url, str) and url.startswith("http"):
            out[str(nid)] = url.rstrip("/")
    return out


class Displacement(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirm: bool = False
    production_model_id: Optional[str] = Field(default=None, max_length=256)


class StudioJobIn(BaseModel):
    """Mirrors the node's JobRequest plus an optional node choice. Bounded."""

    model_config = ConfigDict(extra="forbid")
    node: Optional[str] = Field(default=None, max_length=32)
    mode: Literal["image", "video"]
    prompt: str = Field(min_length=1, max_length=2000)
    negative_prompt: Optional[str] = Field(default=None, max_length=1000)
    aspect: Literal["16:9", "9:16", "1:1"] = "16:9"
    duration: Optional[Literal["1.5s", "3s", "5s"]] = None
    seed: Optional[int] = Field(default=None, ge=0, le=2**31 - 1)
    displacement: Displacement = Field(default_factory=Displacement)


def _node_unknown(node_id: str, code: str, detail: str) -> dict[str, Any]:
    return {
        "node_id": node_id,
        "reachable": False,
        "code": code,
        "detail": detail,
        "modes": {m: {"mode": m, "state": "UNKNOWN", "code": code, "detail": detail} for m in MODES},
    }


class StudioProduct:
    def __init__(self, nodes: Optional[dict[str, str]] = None, transport: Optional[Transport] = None):
        self._nodes = nodes
        self.transport = transport or default_transport

    def nodes(self) -> dict[str, str]:
        return dict(self._nodes) if self._nodes is not None else studio_nodes()

    def _url(self, node_id: str) -> str:
        if not NODE_ID_RE.fullmatch(node_id or ""):
            raise HTTPException(status_code=400, detail={"code": "INVALID_NODE", "detail": "invalid node id"})
        url = self.nodes().get(node_id)
        if not url:
            raise HTTPException(status_code=404, detail={"code": "NODE_NOT_DECLARED",
                                                         "detail": f"{node_id} declares no studio_url"})
        return url

    # -- status ---------------------------------------------------------------

    def node_status(self, node_id: str, url: str) -> dict[str, Any]:
        st, body, _ = self.transport(url + "/studio/v1/status", "GET", None, STATUS_TIMEOUT_S)
        if st == 0:
            return _node_unknown(node_id, "NODE_OFFLINE", f"Studio node service did not answer: {body.get('error') if isinstance(body, dict) else body}")
        if st in (401, 403):
            return _node_unknown(node_id, "REINS_AUTH_REFUSED", "Studio node rejected the Control Center credential")
        if st != 200 or not isinstance(body, dict) or body.get("schema_version") != "StudioNodeStatusV1":
            return _node_unknown(node_id, "BACKEND_ERROR", f"unexpected Studio node answer http={st}")
        if body.get("node_id") != node_id:
            return _node_unknown(node_id, "NODE_IDENTITY_MISMATCH",
                                 f"studio_url for {node_id} answered as {body.get('node_id')!r}")
        out = dict(body)
        out["reachable"] = True
        modes = {}
        for m in MODES:
            entry = (body.get("modes") or {}).get(m)
            if not isinstance(entry, dict) or entry.get("state") not in (
                "AVAILABLE", "UNAVAILABLE", "STARTING", "READY", "GENERATING", "COMPLETE", "FAILED", "UNKNOWN"
            ):
                entry = {"mode": m, "state": "UNKNOWN", "code": "BACKEND_ERROR", "detail": "mode missing from node status"}
            modes[m] = entry
        out["modes"] = modes
        return out

    def status(self) -> dict[str, Any]:
        nodes = self.nodes()
        per_node = [self.node_status(nid, url) for nid, url in sorted(nodes.items())]
        modes: dict[str, Any] = {}
        for m in MODES:
            candidates = [n for n in per_node if n["modes"][m]["state"] in USABLE_RANK]
            candidates.sort(key=lambda n: (USABLE_RANK[n["modes"][m]["state"]], n["node_id"]))
            busy = [n for n in per_node if n["modes"][m]["state"] in ("STARTING", "GENERATING")]
            if candidates:
                chosen = candidates[0]
                state, reason = chosen["modes"][m]["state"], (
                    "only compatible node" if len(candidates) == 1 else
                    f"{chosen['modes'][m]['state']} preferred; first by node id among {len(candidates)}"
                )
            elif busy:
                chosen, state, reason = busy[0], busy[0]["modes"][m]["state"], "job in progress"
            elif not per_node:
                chosen, state, reason = None, "UNAVAILABLE", "no node declares a studio_url"
            elif all(n["modes"][m]["state"] == "UNKNOWN" for n in per_node):
                chosen, state, reason = None, "UNKNOWN", "no Studio node could be read"
            else:
                chosen, state, reason = None, "UNAVAILABLE", "no declared node can run this mode now"
            modes[m] = {
                "mode": m,
                "state": state,
                "selected_node": chosen["node_id"] if chosen else None,
                "selection_reason": reason,
                "compatible_nodes": [n["node_id"] for n in candidates],
            }
        return {
            "schema_version": "StudioProductStatusV1",
            "declared_nodes": sorted(nodes),
            "modes": modes,
            "nodes": _strip(per_node),
        }

    # -- jobs -----------------------------------------------------------------

    def submit(self, job: StudioJobIn) -> tuple[int, Any]:
        body = job.model_dump(exclude={"node"})
        if job.node:
            node_id = job.node
            url = self._url(node_id)
        else:
            sel = self.status()["modes"][job.mode]
            node_id = sel.get("selected_node")
            if not node_id or sel["state"] not in USABLE_RANK:
                return 409, {"detail": {"code": "NO_COMPATIBLE_NODE", "detail": sel["selection_reason"],
                                        "mode_state": sel["state"]}}
            url = self._url(node_id)
        st, payload, _ = self.transport(url + "/studio/v1/jobs", "POST", body, SUBMIT_TIMEOUT_S)
        if st == 0:
            return 502, {"detail": {"code": "NODE_OFFLINE", "detail": f"{node_id} Studio node did not answer"}}
        if st in (401, 403):
            return 502, {"detail": {"code": "REINS_AUTH_REFUSED", "detail": f"{node_id} rejected the Control Center credential"}}
        if isinstance(payload, dict):
            payload = dict(payload)
            payload.setdefault("node_id", node_id)
        return st, _strip(payload)

    def job(self, node_id: str, job_id: str) -> tuple[int, Any]:
        url = self._url(node_id)
        if not JOB_ID_RE.fullmatch(job_id or ""):
            return 400, {"detail": {"code": "INVALID_PARAMS", "detail": "invalid job id"}}
        st, payload, _ = self.transport(f"{url}/studio/v1/jobs/{job_id}", "GET", None, READ_TIMEOUT_S)
        if st == 0:
            return 502, {"detail": {"code": "NODE_OFFLINE", "detail": f"{node_id} Studio node did not answer"}}
        payload = _strip(payload)
        if isinstance(payload, dict) and st == 200:
            # Our own route, added after redaction (the scrubber treats URLs as paths).
            payload["media_url"] = (f"/api/studio/r0/nodes/{node_id}/jobs/{job_id}/media"
                                    if payload.get("media_available") else None)
        return st, payload

    def jobs(self, limit: int) -> dict[str, Any]:
        out, errors = [], []
        for nid, url in sorted(self.nodes().items()):
            st, payload, _ = self.transport(f"{url}/studio/v1/jobs?limit={int(limit)}", "GET", None, READ_TIMEOUT_S)
            if st != 200 or not isinstance(payload, dict):
                errors.append({"node_id": nid, "code": "NODE_OFFLINE" if st == 0 else "BACKEND_ERROR", "http": st})
                continue
            for j in _strip(payload.get("jobs") or []):
                if isinstance(j, dict) and isinstance(j.get("job_id"), str) and JOB_ID_RE.fullmatch(j["job_id"]):
                    j["media_url"] = (f"/api/studio/r0/nodes/{nid}/jobs/{j['job_id']}/media"
                                      if j.get("media_available") else None)
                    out.append(j)
        out.sort(key=lambda j: str(j.get("job_id")), reverse=True)
        return {"schema_version": "StudioProductJobsV1", "jobs": out[:limit], "errors": errors}

    def media(self, node_id: str, job_id: str):
        url = self._url(node_id)
        if not JOB_ID_RE.fullmatch(job_id or ""):
            raise HTTPException(status_code=400, detail={"code": "INVALID_PARAMS", "detail": "invalid job id"})
        st, resp, meta = self.transport(f"{url}/studio/v1/jobs/{job_id}/media", "GET", None, MEDIA_TIMEOUT_S, raw=True)
        if st != 200:
            code = "NODE_OFFLINE" if st == 0 else (resp.get("detail", {}).get("code") if isinstance(resp, dict) and isinstance(resp.get("detail"), dict) else "OUTPUT_MISSING")
            raise HTTPException(status_code=502 if st == 0 else (st if st >= 400 else 502),
                                detail={"code": code or "OUTPUT_MISSING", "detail": "media not available"})
        ctype = meta.get("content-type") or "application/octet-stream"
        if not (ctype.startswith("image/") or ctype.startswith("video/")):
            raise HTTPException(status_code=502, detail={"code": "BACKEND_ERROR", "detail": f"unexpected media type {ctype}"})
        length = meta.get("content-length")
        if length and length.isdigit() and int(length) > MAX_MEDIA_BYTES:
            raise HTTPException(status_code=502, detail={"code": "BACKEND_ERROR", "detail": "media exceeds proxy bound"})

        def _iter() -> Iterator[bytes]:
            sent = 0
            try:
                while True:
                    chunk = resp.read(1024 * 256)
                    if not chunk:
                        break
                    sent += len(chunk)
                    if sent > MAX_MEDIA_BYTES:
                        break
                    yield chunk
            finally:
                close = getattr(resp, "close", None)
                if callable(close):
                    close()

        return StreamingResponse(_iter(), media_type=ctype, headers={"Cache-Control": "no-store"})


def build_router(product: StudioProduct) -> APIRouter:
    router = APIRouter(prefix="/api/studio/r0", tags=["AI NATION Studio R0"])

    @router.get("/status")
    def status():
        return product.status()

    @router.post("/jobs")
    def submit(job: StudioJobIn):
        st, payload = product.submit(job)
        return JSONResponse(status_code=st, content=payload)

    @router.get("/jobs")
    def jobs(limit: int = Query(10, ge=1, le=50)):
        return product.jobs(limit)

    @router.get("/nodes/{node_id}/jobs/{job_id}")
    def job(node_id: str, job_id: str):
        st, payload = product.job(node_id, job_id)
        return JSONResponse(status_code=st, content=payload)

    @router.get("/nodes/{node_id}/jobs/{job_id}/media")
    def media(node_id: str, job_id: str):
        return product.media(node_id, job_id)

    return router


def default_router() -> APIRouter:
    return build_router(StudioProduct())
