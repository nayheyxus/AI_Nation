"""AI Nation Control Center — FastAPI backend.

Read-mostly control plane for the local AI lab. The browser talks only to
this API; it never talks to worker APIs directly. Reuses the existing
coordinator modules (worker profiles, HTTP helper, normalization, facts)
without modifying them.

No shell/exec/command endpoints exist by design. See README security notes.

Start:  python server.py          (or start-control-center.cmd)
URL:    http://127.0.0.1:8787/
"""

from __future__ import annotations

import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Union

CONTROL_CENTER_DIR = Path(__file__).resolve().parent
if str(CONTROL_CENTER_DIR) not in sys.path:
    sys.path.insert(0, str(CONTROL_CENTER_DIR))

import cc_config  # noqa: E402  (also puts repo root on sys.path)
from adapters import ask, audit, auto_wake, health, orchestration, runs  # noqa: E402
from adapters import desktop_models  # noqa: E402
from adapters import preflight, reins_ops, rpc_ops  # noqa: E402
from adapters import reins as reins_adapter  # noqa: E402
from adapters import reins_next  # noqa: E402
from adapters import superbrain as superbrain_adapter  # noqa: E402
from adapters import superbrain_models  # noqa: E402
from adapters import training_datasets, training_projects  # noqa: E402
from adapters import training_backends, training_jobs, training_nodes  # noqa: E402
from adapters import training_evals, training_registry  # noqa: E402
from adapters import training_compare  # noqa: E402
from adapters import projects_context, projects_folders, projects_store  # noqa: E402
from adapters import projects_conversations, projects_search  # noqa: E402
from adapters import projects_semantic, projects_vision  # noqa: E402

from fastapi import FastAPI, HTTPException, Request  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from pydantic import BaseModel, ConfigDict, Field, StrictBool, Discriminator, Tag  # noqa: E402
from adapters.investigate import InvestigateRequest  # noqa: E402

app = FastAPI(
    title=cc_config.APP_NAME,
    version=cc_config.APP_VERSION,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)

STATIC_DIR = CONTROL_CENTER_DIR / "static"

# Optional research workspace: reads published caches only, no execution route.
try:
    from adapters.ultrabrain import build_router as _ultrabrain_router
    app.include_router(_ultrabrain_router())
except ImportError:
    pass  # Omitting the module must not prevent the existing CC from starting.

# Local-only Replicant review. Store failures return an explicit 503 on its
# routes and do not turn imported snapshot work into browser-only decisions.
from adapters.replicant_r0 import build_router as _replicant_router
app.include_router(_replicant_router())

try:
    from adapters.doctor_api import default_router as _doctor_router
    app.include_router(_doctor_router())
except Exception:
    pass  # Optional Doctor failure must not prevent Control Center startup.

try:
    from nation_self_eng.nation_feeds import default_router as _nation_feeds_router
    app.include_router(_nation_feeds_router())
except Exception:
    pass  # Optional activity/provenance feeds must not prevent Control Center startup.

try:
    from nation_self_eng.doctor_run_api import default_router as _doctor_run_router
    app.include_router(_doctor_run_router())
except Exception:
    pass  # Optional RUN CHECKUP must not prevent Control Center startup.

# Evidence is additive and removable; it is never a lifecycle/routing dependency.
try:
    from adapters.evidence_api import default_router as _evidence_router
    app.include_router(_evidence_router())
except Exception:
    pass  # Optional evidence failure must not prevent Control Center startup.

# Studio observational bridge (Phase 2A). Read-only; Studio remains SoT.
# Soft-fail is narrow: optional Studio absence is ImportError/ModuleNotFoundError.
# Other exceptions are logged and exposed via studio_bridge so unavailability is honest.
import logging as _studio_bridge_logging

_STUDIO_BRIDGE: dict = {"mounted": False, "reason": "not_attempted"}
try:
    from adapters.studio_ops import default_router as _studio_router
    app.include_router(_studio_router())
    _STUDIO_BRIDGE = {"mounted": True, "reason": "ok"}
except (ImportError, ModuleNotFoundError) as _studio_exc:
    _STUDIO_BRIDGE = {
        "mounted": False,
        "reason": f"import_error:{type(_studio_exc).__name__}:{_studio_exc}",
    }
    _studio_bridge_logging.getLogger(__name__).warning(
        "Studio bridge not mounted (optional import): %s", _studio_exc
    )
except Exception as _studio_exc:  # noqa: BLE001 — mount must not kill CC, but must not silent-vanish
    _STUDIO_BRIDGE = {
        "mounted": False,
        "reason": f"error:{type(_studio_exc).__name__}:{_studio_exc}",
    }
    _studio_bridge_logging.getLogger(__name__).exception(
        "Studio bridge failed to mount (non-import error)"
    )

# Studio R0 product mode (IMAGE + VIDEO). Forwards bounded jobs to a GPU node's
# Studio node service; no command, path or port is ever accepted from the browser.
_STUDIO_PRODUCT: dict = {"mounted": False, "reason": "not_attempted"}
try:
    from adapters.studio_product import default_router as _studio_product_router
    app.include_router(_studio_product_router())
    _STUDIO_PRODUCT = {"mounted": True, "reason": "ok"}
except Exception as _studio_product_exc:  # noqa: BLE001 - must not kill CC, must not vanish silently
    _STUDIO_PRODUCT = {
        "mounted": False,
        "reason": f"error:{type(_studio_product_exc).__name__}:{_studio_product_exc}",
    }
    _studio_bridge_logging.getLogger(__name__).exception("Studio R0 product routes failed to mount")

# Studio R0.1 workflow. Additive. A failure here leaves the frozen R0 routes mounted.
_STUDIO_WORKFLOW: dict = {"mounted": False, "reason": "not_attempted"}
try:
    from adapters.studio_workflow import default_router as _studio_workflow_router
    app.include_router(_studio_workflow_router())
    _STUDIO_WORKFLOW = {"mounted": True, "reason": "ok"}
except Exception as _studio_workflow_exc:  # noqa: BLE001 - must not kill CC, must not vanish silently
    _STUDIO_WORKFLOW = {
        "mounted": False,
        "reason": f"error:{type(_studio_workflow_exc).__name__}:{_studio_workflow_exc}",
    }
    _studio_bridge_logging.getLogger(__name__).exception("Studio R0.1 workflow routes failed to mount")

# AI NATION Labs R0 same-origin module bridge. Fixed 127.0.0.1 upstreams only
# (Scout 8321, Forge 8810, RE Lab 8811, War Room 8812); explicit routes under
# /api/labs/r0; no URL, host, port or upstream path is accepted from the browser.
_LABS_BRIDGE: dict = {"mounted": False, "reason": "not_attempted"}
try:
    from adapters.labs_bridge import default_router as _labs_bridge_router
    app.include_router(_labs_bridge_router())
    from adapters.re_lab_case import build_router as _case_fabric_router
    app.include_router(_case_fabric_router())
    _LABS_BRIDGE = {"mounted": True, "reason": "ok"}
except Exception as _labs_bridge_exc:  # noqa: BLE001 - must not kill CC, must not vanish silently
    _LABS_BRIDGE = {
        "mounted": False,
        "reason": f"error:{type(_labs_bridge_exc).__name__}:{_labs_bridge_exc}",
    }
    _studio_bridge_logging.getLogger(__name__).exception("Labs R0 bridge routes failed to mount")


# Ghidra R1: same-origin, explicit WORK configuration; absent config is unavailable.
from adapters.re_lab_ghidra import default_router as _ghidra_router
app.include_router(_ghidra_router())

# Display metadata only; external persistent state is opened lazily on first use.
from adapters.codenames import build_router as _codenames_router
app.include_router(_codenames_router())

# X1-only fixed operator adapter. Import/mount performs no observation or dispatch.
from adapters.x1_compute import build_router as _x1_compute_router
app.include_router(_x1_compute_router())

# ---------------------------------------------------------------------------
# REINS Next
#
# Mounted additively under /api. If the reins-next work area is absent the
# router is None and this application starts exactly as it did before - the
# new work must never be load-bearing for the Control Center that already
# works.
#
# Bearer credentials stay on this side: the transport is adapters/reins.py,
# which reads the token from the environment or the configured file and puts
# it in an Authorization header. No route below returns it, and the browser
# never sees it.
# ---------------------------------------------------------------------------

_reins_next_router = reins_next.build()
if _reins_next_router is not None:
    app.include_router(_reins_next_router, prefix="/api")


@app.get("/api/reins-next")
def api_reins_next():
    """Whether REINS Next is mounted, and which reindeer it knows about."""
    return reins_next.status()


# ---------------------------------------------------------------------------
# Status / nodes
# ---------------------------------------------------------------------------

@app.get("/api/status")
def api_status():
    from adapters import nation_config  # noqa: F401  (same lazy pattern as the nation route below)
    probe = health.probe_all()
    modes = cc_config.modes()
    latest = runs.list_runs(limit=1)
    latest_run = None
    if latest:
        latest_run = {
            "id": latest[0]["id"],
            "started": latest[0].get("started"),
            "elapsed_s": latest[0].get("elapsed_s"),
            "workers_used": latest[0].get("workers_used") or [],
        }
    return {
        "app": cc_config.APP_NAME,
        "version": cc_config.APP_VERSION,
        # The existing per-installation identity (nation_config.instance_id,
        # minted once into runs/nation/instance.json). Exposed read-only so a
        # local client (Desktop shell) can pair to THIS installation instead of
        # whichever process happens to answer the loopback port. This is the
        # same value the nation status route already reports; no second id is
        # minted here.
        "instance_id": nation_config.instance_id(),
        "time": datetime.now(timezone.utc).isoformat(),
        **health.summary(probe["nodes"]),
        "checked_at": probe["checked_at"],
        "cached": probe["cached"],
        "modes_total": len(modes),
        "modes_wired": sum(1 for m in modes if m.get("wired")),
        "latest_run": latest_run,
        "auto_wake": auto_wake.public_policy(),
        "orchestration": orchestration.public_policy(),
        "studio_bridge": dict(_STUDIO_BRIDGE),
        "studio_product": dict(_STUDIO_PRODUCT),
        "studio_workflow": dict(_STUDIO_WORKFLOW),
        "labs_bridge": dict(_LABS_BRIDGE),
    }


@app.get("/api/nodes")
def api_nodes():
    probe = health.probe_all()
    return {
        "nodes": probe["nodes"],
        "checked_at": probe["checked_at"],
        "cached": probe["cached"],
        # Per-node publication: nodes whose probe is still running keep their
        # previous complete record (old last_checked) and are named here.
        "refresh_in_flight": probe.get("in_flight", []),
        "refresh_errors": probe.get("refresh_errors", {}),
        **health.summary(probe["nodes"]),
    }


@app.get("/api/nodes/{node_id}")
def api_node(node_id: str):
    if not node_id.isalnum() or len(node_id) > 32:
        raise HTTPException(status_code=400, detail="invalid node id")
    record = health.probe_one(node_id.upper())
    if record is None:
        raise HTTPException(status_code=404, detail="unknown node")
    return record


# ---------------------------------------------------------------------------
# REINS (per-node control plane; allowlisted actions only — no shell, ever)
# ---------------------------------------------------------------------------

def _valid_node(node_id: str) -> str:
    if not node_id.isalnum() or len(node_id) > 32:
        raise HTTPException(status_code=400, detail="invalid node id")
    nid = node_id.upper()
    if nid not in {n["id"] for n in cc_config.node_definitions()}:
        raise HTTPException(status_code=404, detail="unknown node")
    return nid


@app.get("/api/nodes/{node_id}/reins")
def api_reins_status(node_id: str):
    nid = _valid_node(node_id)
    result = reins_adapter.full_status(nid)
    if result is None:
        raise HTTPException(status_code=404, detail="REINS not configured for this node")
    return result


@app.get('/api/nodes/{node_id}/reins/model-selection')
def api_model_selection(node_id: str):
    status, payload = reins_adapter.model_selection(_valid_node(node_id))
    if status != 200:
        raise HTTPException(status or 502, detail=payload)
    return payload


@app.post('/api/nodes/{node_id}/reins/model-selection')
def api_model_selection_choose(node_id: str, body: dict):
    status, payload = reins_adapter.model_selection(_valid_node(node_id), body)
    if status != 200:
        raise HTTPException(status or 502, detail=payload)
    return payload


@app.post("/api/nodes/{node_id}/reins/engine/{action}")
def api_reins_engine(node_id: str, action: str):
    nid = _valid_node(node_id)
    if action not in reins_adapter.ACTIONS:
        raise HTTPException(status_code=400, detail=f"unknown action {action!r}")
    status, payload = reins_adapter.engine_action(nid, action)
    if status == 0:
        raise HTTPException(status_code=502, detail="REINS unreachable")
    if status >= 400:
        detail = payload.get("detail") if isinstance(payload, dict) else str(payload)
        raise HTTPException(status_code=status, detail=detail or "REINS error")
    return payload


class ReinsLoadRequest(BaseModel):
    model_id: str = Field(min_length=1, max_length=128)


class ReinsOpsActionRequest(BaseModel):
    """Optional body for the existing ops lifecycle route. Only `switch`
    supplies a model id; every other action rejects one."""
    model_id: str | None = Field(default=None, min_length=1, max_length=128)


@app.post("/api/nodes/{node_id}/reins/model")
def api_reins_model(node_id: str, req: ReinsLoadRequest):
    nid = _valid_node(node_id)
    status, payload = reins_adapter.load_model(nid, req.model_id)
    if status == 0:
        raise HTTPException(status_code=502, detail="REINS unreachable")
    if status >= 400:
        detail = payload.get("detail") if isinstance(payload, dict) else str(payload)
        raise HTTPException(status_code=status, detail=detail or "REINS error")
    return payload


# ---------------------------------------------------------------------------
# DESKTOP MANUAL MODEL SELECTION (Inkling R0)
#
# Inkling 2 Mini SQ-10 is an owned REINS profile: START-qualified, deliberately
# outside the NORMAL selector, started only by explicit id. These routes expose
# that accepted lifecycle manually. They forward to REINS and verify by a
# fresh read; they never signal a process themselves and never advertise a
# runtime the node has not deployed.
# ---------------------------------------------------------------------------

class DesktopModelSelectRequest(BaseModel):
    target: str = Field(min_length=1, max_length=32)


def _desktop_models_result(status: int, payload: Any):
    if status != 200:
        raise HTTPException(status_code=status or 502, detail=payload)
    return payload


@app.get("/api/nodes/{node_id}/desktop-models")
def api_desktop_models(node_id: str):
    nid = _valid_node(node_id)
    return _desktop_models_result(*desktop_models.snapshot(nid))


@app.post("/api/nodes/{node_id}/desktop-models/select")
def api_desktop_models_select(node_id: str, req: DesktopModelSelectRequest):
    nid = _valid_node(node_id)
    return _desktop_models_result(*desktop_models.select(nid, req.target))


@app.post("/api/nodes/{node_id}/desktop-models/stop")
def api_desktop_models_stop(node_id: str):
    nid = _valid_node(node_id)
    return _desktop_models_result(*desktop_models.stop(nid))


# ---------------------------------------------------------------------------
# REINS OPERATIONS (Phase 6.5)
#
# Everything below reports MACHINE, REINS, AUTHENTICATION, PRODUCTION ENGINE,
# OWNERSHIP and FRESHNESS as separate facts. Nothing here ever returns the
# bearer token, an Authorization header, or any value derived from either
# beyond a truncated one-way fingerprint.
#
# Lifecycle actions are forwarded to the existing REINS mechanisms only, are
# refused when REINS does not positively own the process, and are verified by
# re-probing rather than by trusting a 200.
# ---------------------------------------------------------------------------

@app.get("/api/reins-ops")
def api_reins_ops(force: bool = False):
    return reins_ops.status_all(force=bool(force))


@app.get("/api/reins-ops/audit")
def api_reins_ops_audit(limit: int = 50):
    return {"entries": audit.recent(limit=limit)}


@app.get("/api/reins-ops/operations")
def api_reins_ops_operations(limit: int = 20):
    return {"operations": reins_ops.list_operations(limit=limit)}


@app.get("/api/reins-ops/operations/{op_id}")
def api_reins_ops_operation(op_id: str):
    if not op_id.isalnum() or len(op_id) > 32:
        raise HTTPException(status_code=400, detail="invalid operation id")
    op = reins_ops.get_operation(op_id)
    if op is None:
        raise HTTPException(status_code=404, detail="unknown operation")
    return op


@app.get("/api/reins-ops/nodes/{node_id}")
def api_reins_ops_node(node_id: str, force: bool = False):
    nid = _valid_node(node_id)
    return reins_ops.status(nid, force=bool(force))


@app.post("/api/reins-ops/nodes/{node_id}/engine/{action}", status_code=202)
def api_reins_ops_action(node_id: str, action: str,
                         body: ReinsOpsActionRequest | None = None):
    """Start a verified lifecycle operation. Returns 202 plus an operation id;
    the resulting state is established by observation, not assumption.

    `switch` carries the requested model id in the body. There is deliberately
    no second model-switch route: one lifecycle path, one refusal ladder, one
    verification."""
    nid = _valid_node(node_id)
    if action not in reins_ops.ACTIONS:
        raise HTTPException(status_code=400, detail=f"unknown action {action!r}")
    model_id = (body.model_id if body is not None else None) or None
    accepted, payload = reins_ops.request_action(nid, action, model_id)
    if not accepted:
        raise HTTPException(status_code=409, detail=payload.get("detail") or "refused")
    return payload


# ---------------------------------------------------------------------------
# SUPERBRAIN RPC telemetry + preflight (Phase 6.5)
#
# Read-only. No sidecar is ever started, stopped or signalled from here, and
# no cache is ever cleared: a populated cache is valuable experimental state.
# ---------------------------------------------------------------------------

@app.get("/api/rpc")
def api_rpc():
    return rpc_ops.status_all()


@app.post("/api/rpc/nodes/{node_id}/{action}", status_code=200)
def api_rpc_action(node_id: str, action: str):
    """Ask a node to run an approved RPC lifecycle action ON ITSELF.

    Phase 6.6. The Control Center forwards a VERB — `start`, `stop`, `restart`
    or `restore` — and nothing else: no binary, no arguments, no path, no port.
    What those verbs mean is fixed by the target node's own configuration, and
    a node that does not advertise `rpc.lifecycle` has no endpoint to call.
    Refusals are surfaced verbatim, because only the node can see whether its
    port is free, its own, or somebody else's.
    """
    nid = _valid_node(node_id)
    if action not in rpc_ops.RPC_ACTIONS:
        raise HTTPException(status_code=400, detail=f"unknown action {action!r}")
    accepted, payload = rpc_ops.request_action(nid, action)
    audit.record(node=nid, subsystem="RPC", action=action,
                 previous_state=payload.get("previous_state"),
                 resulting_state=payload.get("state"),
                 outcome="SUCCESS" if accepted and payload.get("ok") else
                         "REFUSED" if not accepted else "FAILED",
                 reason=payload.get("detail") or payload.get("reason"),
                 verified=payload.get("ok"),
                 checks=payload.get("checks"))
    if not accepted:
        raise HTTPException(status_code=409, detail=payload.get("detail") or "refused")
    return payload


@app.get("/api/superbrain/preflight")
def api_superbrain_preflight(force: bool = True):
    """Is the nation ready to assemble? Engages nothing, loads nothing."""
    return preflight.run(force=bool(force))


@app.post("/api/health/refresh")
def api_health_refresh():
    probe = health.probe_all(force=True)
    return {"nodes": probe["nodes"], "checked_at": probe["checked_at"], **health.summary(probe["nodes"])}


# ---------------------------------------------------------------------------
# Runs
# ---------------------------------------------------------------------------

@app.get("/api/runs")
def api_runs(limit: int = 50):
    return {"runs": runs.list_runs(limit=max(1, min(limit, 200)))}


@app.get("/api/runs/{run_id}")
def api_run(run_id: str):
    try:
        detail = runs.get_run(run_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="invalid run id")
    if detail is None:
        raise HTTPException(status_code=404, detail="run not found")
    return detail


# ---------------------------------------------------------------------------
# Config / facts / modes
# ---------------------------------------------------------------------------

@app.get("/api/config")
def api_config():
    return cc_config.safe_config()


@app.get("/api/modes")
def api_modes():
    return {"modes": cc_config.modes()}


class PolicyToggle(BaseModel):
    enabled: StrictBool


@app.get("/api/orchestration")
def api_orchestration():
    return orchestration.public_policy()


@app.post("/api/orchestration/auto-wake")
def api_orchestration_auto_wake(req: PolicyToggle):
    return orchestration.set_auto_wake(req.enabled)


@app.post("/api/orchestration/restore")
def api_orchestration_restore(req: PolicyToggle):
    return orchestration.set_restore(req.enabled)


@app.post("/api/orchestration/nodes/{node_id}/auto-wake")
def api_orchestration_node(node_id: str, req: PolicyToggle):
    if not node_id.isalnum() or len(node_id) > 32:
        raise HTTPException(status_code=400, detail="invalid node id")
    try:
        return orchestration.set_node_allowed(node_id, req.enabled)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/facts")
def api_facts():
    return {
        "source": "lab_facts.VERIFIED_LAB_FACTS",
        "note": "Authoritative measurements and configuration. Not model output. Read-only.",
        "facts": cc_config.verified_facts(),
    }


# ---------------------------------------------------------------------------
# Ask the Lab / jobs
# ---------------------------------------------------------------------------

class AskRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=ask.MAX_PROMPT_CHARS)
    mode: str = Field(default="X1_ONLY", max_length=32)
    # MCP Phase 3: opt-in, X1_ONLY only, and ALSO gated by mcp-config.json
    # model_tools.enabled (default false). Never implied.
    tools: bool = False


from typing import Literal


class TaskRequest(BaseModel):
    # Explicit retained-ledger entry; absent preserves every legacy route.
    fabric_task_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,96}$")
    prompt: str = Field(min_length=1, max_length=ask.MAX_PROMPT_CHARS)
    strategy: Literal["AUTO", "REVIEW", "DIRECT", "FULL_COUNCIL", "DISTRIBUTED", "RETRIEVE_THEN_ANSWER", "CANDIDATE_AND_REVIEW", "PARALLEL_CANDIDATES", "DECOMPOSE"] = "AUTO"
    capability: Literal["GENERAL", "FAST_TECHNICAL", "CODING", "RESEARCH", "CRITIQUE"] | None = None
    node: Literal["X1", "MSI", "DESKTOP", "MAC"] | None = None
    exclusions: list[Literal["X1", "MSI", "DESKTOP", "MAC"]] = Field(default_factory=list, max_length=4)
    required_context: int | None = Field(default=None, ge=1, le=1000000)
    deadline_s: int = Field(default=180, ge=1, le=300)
    conversation_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    output_reserve: int = Field(default=512, ge=128, le=2048)
    requirements: list[str] = Field(default_factory=list, max_length=16)
    subtasks: list[str] = Field(default_factory=list, max_length=2)
    criteria: list[str] = Field(default_factory=list, max_length=8)


@app.post("/api/tasks", status_code=202)
def api_task(req: TaskRequest):
    if req.fabric_task_id is not None and req.strategy not in ("DIRECT", "CANDIDATE_AND_REVIEW"):
        raise HTTPException(status_code=400, detail="FABRIC_STRATEGY_UNSUPPORTED")
    if any(len(x) > 1000 for x in req.requirements + req.subtasks + req.criteria):
        raise HTTPException(status_code=400, detail="Task metadata exceeds bound")
    if req.strategy in ("FULL_COUNCIL", "DISTRIBUTED"):
        if req.conversation_id or req.requirements or req.subtasks or req.criteria:
            raise HTTPException(status_code=400, detail="Advanced legacy backend does not accept conversation/planning metadata")
        if req.node or req.exclusions or req.required_context or req.deadline_s != 180 or req.capability not in (None, "GENERAL"):
            raise HTTPException(status_code=400, detail="Advanced backend does not support task selection overrides")
        job, err = (ask.submit_superbrain(req.prompt) if req.strategy == "DISTRIBUTED"
                    else ask.submit("FULL_COUNCIL", req.prompt))
    else:
        job, err = ask.submit_task(req.model_dump())
    if err: raise HTTPException(status_code=400, detail=err)
    return {"job_id":job["id"], "state":job["state"], "mode":job["mode"], "conversation_id":job.get("conversation_id"), "turn_id":job.get("turn_id")}


@app.get("/api/conversations/{conversation_id}")
def api_conversation(conversation_id: str):
    from adapters import intelligence_context
    try: return intelligence_context.load(conversation_id)
    except (ValueError, OSError): raise HTTPException(status_code=404, detail="Conversation unavailable")


@app.post("/api/ask", status_code=202)
def api_ask(req: AskRequest):
    job, err = ask.submit(req.mode, req.prompt, tools=req.tools)
    if err:
        raise HTTPException(status_code=400, detail=err)
    assert job is not None
    return {"job_id": job["id"], "state": job["state"], "mode": job["mode"],
            "tools": bool(job.get("tools_requested"))}


@app.get("/api/mcp/model-tools")
def api_mcp_model_tools():
    """Read-only view of the model-facing tool policy: enabled?, which tools a
    model may be offered right now, the loop limits, recent traces."""
    from adapters import model_tools, action_proposals
    pol = model_tools.policy()
    return {"policy": pol, "offered_tools": model_tools.offered_tools(),
            "proposable_tools": action_proposals.proposable_tools(),
            "recent_traces": model_tools.recent_traces()}


@app.get("/api/mcp/model-tools/traces/{request_id}")
def api_mcp_model_tool_trace(request_id: str):
    from adapters import model_tools
    if not re.fullmatch(r"mloop_[0-9a-f]{12}", request_id):
        raise HTTPException(status_code=400, detail="invalid trace id")
    t = model_tools.get_trace(request_id)
    if t is None:
        raise HTTPException(status_code=404, detail="unknown trace")
    return t


# ---------------------------------------------------------------------------
# SUPERBRAIN — a machine-level operating state, deliberately NOT a ninth mode.
#
# ENGAGE starts only the isolated coordinator in <local-path> with a fixed
# argument vector. The three remote RPC sidecars are prerequisites: they are
# probed and reported, never started or stopped from here. Production
# inference, REINS, AUTO ROUTE, QUALITY and FULL COUNCIL are untouched.
# ---------------------------------------------------------------------------

@app.get("/api/superbrain")
def api_superbrain():
    state = superbrain_adapter.public_state()
    # Fixed implementation label; the legacy session remains observation only.
    state["routing_mode"] = ask.superbrain_routing()
    return state


# ---------------------------------------------------------------------------
# SUPERBRAIN model manager (Phase 6.7)
#
# The catalog in superbrain-models.json is the single source of truth for
# which historical distributed models exist. Read-only catalog, switch and
# footprint evidence remains available; distributed lifecycle routes are retired.
# ---------------------------------------------------------------------------

def _valid_model_id(model_id: str) -> str:
    ok = 0 < len(model_id) <= 64 and all(c.isalnum() or c in "-_." for c in model_id)
    if not ok:
        raise HTTPException(status_code=400, detail="invalid model id")
    return model_id


@app.get("/api/superbrain/models")
def api_superbrain_models():
    return superbrain_models.models_public()


@app.get("/api/superbrain/switch")
def api_superbrain_switch():
    return superbrain_models.switch_public()


# Elastic planner (superbrain/ELASTIC.md) — read-only. Answers "which nodes
# should run this model, how do its layers split, is it even feasible" over
# whatever nodes are eligible. Planning remains read-only; loading is retired.
@app.get("/api/superbrain/fleet")
def api_superbrain_fleet():
    from adapters import superbrain_planner
    raw, err = superbrain_planner.load_fleet()
    if err:
        raise HTTPException(status_code=500, detail=err)
    return {"nodes": [superbrain_planner.node_fact(n) for n in raw]}


@app.get("/api/superbrain/models/{model_id}/plan")
def api_superbrain_plan(model_id: str, only: str | None = None,
                        exclude: str | None = None,
                        policy: str = "MIN_NODES", allow_offload: bool = False,
                        require_all: bool = False,
                        replace_current: bool = False):
    from adapters import superbrain_elastic
    mid = _valid_model_id(model_id)
    only_list = [s for s in (only or "").split(",") if s] or None
    exclude_list = [s for s in (exclude or "").split(",") if s] or None
    # plan against the LIVE fleet (dynamic discovery). replace_current is
    # switch-planning mode: Superbrain-owned reservations are releasable.
    # require_all forces every node in `only` to participate (topology matrix).
    ok, payload = superbrain_elastic.plan_only(
        mid, only=only_list, exclude=exclude_list, policy=policy,
        allow_offload=allow_offload, require_all=require_all,
        replace_current=replace_current)
    if not ok:
        status = 404 if payload.get("code") == "UNKNOWN_MODEL" else 400
        raise HTTPException(status_code=status,
                            detail=payload.get("detail") or "plan failed")
    return payload


@app.get("/api/superbrain/plans/{plan_id}")
def api_superbrain_plan_evidence(plan_id: str):
    from adapters import superbrain_elastic
    record = superbrain_elastic.get_plan(_valid_training_id(plan_id, "plan id"))
    if record is None:
        raise HTTPException(status_code=404, detail=f"unknown plan {plan_id}")
    return record


class SuperbrainAsk(BaseModel):
    prompt: str = Field(min_length=1, max_length=ask.MAX_PROMPT_CHARS)
    # Absent keeps the Fabric consumer. The one accepted id is the REINS profile.
    model_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_.-]{1,128}$")


def _superbrain_request_kind(value):
    mode = value.get("mode") if isinstance(value, dict) else getattr(value, "mode", None)
    return "INVESTIGATE" if mode == "INVESTIGATE" else "REFINE"


SuperbrainRequest = Annotated[Union[
    Annotated[SuperbrainAsk, Tag("REFINE")],
    Annotated[InvestigateRequest, Tag("INVESTIGATE")],
], Discriminator(_superbrain_request_kind)]


@app.post("/api/superbrain/ask", status_code=202)
def api_superbrain_ask(req: SuperbrainRequest):
    if isinstance(req, InvestigateRequest):
        from adapters import investigate
        job, err = investigate.submit(req)
    else:
        if req.model_id:
            job, err = ask.submit_superbrain(req.prompt, model_id=req.model_id)
        else:
            job, err = ask.submit_superbrain(req.prompt)
    if err:
        raise HTTPException(status_code=409, detail=err)
    assert job is not None
    return {"job_id": job["id"], "state": job["state"], "mode": job["mode"]}


@app.get("/api/superbrain/reins/deepseek")
def api_superbrain_reins_deepseek():
    """Read-only registration of the REINS DeepSeek profile. Does not start it."""
    from adapters import superbrain_deepseek as deep
    try:
        return deep.discover()
    except deep.DeepSeekRefused as exc:
        raise HTTPException(status_code=409, detail=f"{exc.code}: {exc.detail}".rstrip(": "))


@app.post("/api/superbrain/reins/stop")
def api_superbrain_reins_stop():
    """Explicit owned stop of the REINS DeepSeek profile. Does not stop 27B."""
    from adapters import superbrain_deepseek as deep
    try:
        return deep.stop()
    except deep.DeepSeekRefused as exc:
        raise HTTPException(status_code=409, detail=f"{exc.code}: {exc.detail}".rstrip(": "))


@app.get("/api/jobs")
def api_jobs():
    return {"jobs": ask.list_jobs()}


@app.get("/api/jobs/{job_id}")
def api_job(job_id: str):
    if not job_id.isalnum() or len(job_id) > 32:
        raise HTTPException(status_code=400, detail="invalid job id")
    job = ask.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="unknown job")
    return job


# ---------------------------------------------------------------------------
# TRAINING (Phase 1 — projects, sources, records, datasets)
#
# No trainer, no scheduler, no job execution exists yet: these routes manage
# curation only and touch no inference hardware. Design: training/
# ARCHITECTURE.md; stores: adapters/training_projects.py + training_datasets.py.
#
# Safety posture, enforced by the adapters and repeated here for the reader:
# sources are explicit imports (copied + hashed, never live references),
# records enter as EXTRACTED and only explicit review includes them, dataset
# versions are immutable, revocation taints dependants, GET sample is
# read-only, and the human gate is the explicit inspection ACK.
# ---------------------------------------------------------------------------

def _valid_training_id(value: str, label: str) -> str:
    ok = 0 < len(value) <= 64 and all(c.isalnum() or c == "_" for c in value)
    if not ok:
        raise HTTPException(status_code=400, detail=f"invalid {label}")
    return value


def _training_project(pid: str) -> str:
    pid = _valid_training_id(pid, "project id")
    if training_projects.get_project(pid) is None:
        raise HTTPException(status_code=404, detail=f"unknown project {pid}")
    return pid


def _refused(payload: dict, status: int = 409) -> HTTPException:
    """Surface typed refusal fields as a readable detail string so the UI
    (trFeedback) can show code + detail + attempt id without inventing a
    parallel error envelope."""
    detail = payload.get("detail") or "refused"
    code = payload.get("code")
    ej = payload.get("eval_job_id")
    if code or ej:
        bits = []
        if code:
            bits.append(str(code))
        bits.append(str(detail))
        if ej:
            bits.append(f"attempt {ej}")
        detail = " — ".join(bits)
    return HTTPException(status_code=status, detail=detail)


class TrainingProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=2000)
    review_mode: str = Field(default="per_record", max_length=20)


class TrainingSourceImport(BaseModel):
    source_kind: str = Field(max_length=32)
    why_included: str = Field(min_length=1, max_length=1000)
    origin_description: str = Field(min_length=1, max_length=1000)
    path: str | None = Field(default=None, max_length=1024)
    files: list[dict] | None = None


class TrainingRecordPatch(BaseModel):
    status: str | None = Field(default=None, max_length=16)
    example: dict | None = None
    note: str = Field(default="", max_length=1000)
    by: str = Field(default="operator", max_length=80)


class TrainingManualRecord(BaseModel):
    example: dict
    author: str = Field(default="operator", max_length=80)
    note: str = Field(default="", max_length=1000)


class TrainingRevoke(BaseModel):
    reason: str = Field(min_length=1, max_length=1000)
    by: str = Field(default="operator", max_length=80)


class TrainingDatasetBuild(BaseModel):
    format_profile: dict | None = None
    split: dict | None = None
    by: str = Field(default="operator", max_length=80)


class TrainingAck(BaseModel):
    by: str = Field(min_length=1, max_length=80)


@app.get("/api/training/projects")
def api_training_projects():
    return {"projects": training_projects.list_projects()}


@app.post("/api/training/projects", status_code=201)
def api_training_project_create(req: TrainingProjectCreate):
    ok, payload = training_projects.create_project(
        req.name, description=req.description, review_mode=req.review_mode)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/training/projects/{pid}")
def api_training_project(pid: str):
    pid = _training_project(pid)
    return {
        "project": training_projects.get_project(pid),
        "sources": training_projects.list_sources(pid),
        "datasets": training_datasets.list_datasets(pid),
    }


@app.post("/api/training/projects/{pid}/sources", status_code=201)
def api_training_source_import(pid: str, req: TrainingSourceImport):
    pid = _training_project(pid)
    ok, payload = training_projects.import_source(
        pid, source_kind=req.source_kind, why_included=req.why_included,
        origin_description=req.origin_description, path=req.path,
        files=req.files)
    if not ok:
        raise _refused(payload)
    return payload


class TrainingBridgeImport(BaseModel):
    project_id: str = Field(min_length=1, max_length=64)
    items: list[dict] = Field(min_length=1, max_length=200)
    why_included: str = Field(min_length=1, max_length=1000)
    by: str = Field(default="operator", max_length=80)


class TrainingSyntheticSeed(BaseModel):
    n: int = Field(default=200, ge=1, le=2000)
    seed: int = Field(default=424242)
    by: str = Field(default="operator", max_length=80)


@app.get("/api/training/presets")
def api_training_presets():
    from adapters import training_bridge
    return {"presets": training_bridge.presets()}


@app.get("/api/training/presets/{preset_id}")
def api_training_preset(preset_id: str):
    from adapters import training_bridge
    spec = training_bridge.preset_spec(preset_id)
    if spec is None:
        raise HTTPException(404, f"unknown preset {preset_id}")
    preset = next((p for p in training_bridge.presets() if p["id"] == preset_id),
                  None)
    return {"preset": preset, "spec": spec}


@app.get("/api/training/protected-workloads")
def api_training_protected():
    from adapters import protected_workload
    try:
        return {"workloads": protected_workload.load_config()}
    except protected_workload.ProtectedWorkloadConfigError as exc:
        raise _refused({"code": exc.code, "detail": exc.detail})


class PipelinePlan(BaseModel):
    steps: list[str] = Field(min_length=1, max_length=3)
    quant: str | None = Field(default=None, max_length=32)
    by: str = Field(default="operator", max_length=80)


class SweepPlan(BaseModel):
    base_spec: dict
    dataset_version: str = Field(min_length=1, max_length=64)
    axis: str = Field(min_length=1, max_length=32)
    values: list = Field(min_length=2, max_length=8)
    by: str = Field(default="operator", max_length=80)


@app.get("/api/training/projects/{pid}/adapters/{adapter_id}/pipeline")
def api_training_pipeline_get(pid: str, adapter_id: str):
    from adapters import training_pipeline
    pid = _training_project(pid)
    return {"pipeline": training_pipeline.get_pipeline(
        pid, _valid_training_id(adapter_id, "adapter id"))}


@app.post("/api/training/projects/{pid}/adapters/{adapter_id}/pipeline",
          status_code=201)
def api_training_pipeline_plan(pid: str, adapter_id: str, req: PipelinePlan):
    from adapters import training_pipeline
    pid = _training_project(pid)
    ok, payload = training_pipeline.plan_pipeline(
        pid, _valid_training_id(adapter_id, "adapter id"),
        steps=req.steps, quant=req.quant, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/training/projects/{pid}/adapters/{adapter_id}/eval-targets")
def api_training_eval_targets(pid: str, adapter_id: str):
    from adapters import training_eval_bridge
    pid = _training_project(pid)
    try:
        return {"targets": training_eval_bridge.lab_targets(
            pid, _valid_training_id(adapter_id, "adapter id"))}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/training/projects/{pid}/sweeps", status_code=201)
def api_training_sweep(pid: str, req: SweepPlan):
    from adapters import training_experiments
    pid = _training_project(pid)
    ok, payload = training_experiments.plan_sweep(
        pid, base_spec=req.base_spec, dataset_version=req.dataset_version,
        axis=req.axis, values=req.values, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/training/projects/{pid}/teacher-candidates")
def api_training_teacher_candidates(pid: str, status: str | None = None):
    from adapters import training_experiments
    pid = _training_project(pid)
    return {"candidates": training_experiments.list_teacher_candidates(
        pid, status=status)}


@app.post("/api/training/projects/{pid}/bridge/import", status_code=201)
def api_training_bridge_import(pid: str, req: TrainingBridgeImport):
    from adapters import training_bridge
    pid = _training_project(pid)
    ok, payload = training_bridge.import_project_material(
        pid, project_id=req.project_id, items=req.items,
        why_included=req.why_included, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/training/projects/{pid}/synthetic-seed", status_code=201)
def api_training_synthetic_seed(pid: str, req: TrainingSyntheticSeed):
    from adapters import training_bridge
    pid = _training_project(pid)
    ok, payload = training_bridge.seed_synthetic_source(
        pid, n=req.n, seed=req.seed, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/training/projects/{pid}/sources/{sid}/extract")
def api_training_source_extract(pid: str, sid: str):
    pid = _training_project(pid)
    ok, payload = training_projects.extract_source(
        pid, _valid_training_id(sid, "source id"))
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/training/projects/{pid}/sources/{sid}/include_all")
def api_training_source_include_all(pid: str, sid: str, req: TrainingAck):
    pid = _training_project(pid)
    ok, payload = training_projects.include_all_from_source(
        pid, _valid_training_id(sid, "source id"), by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/training/projects/{pid}/sources/{sid}/revoke")
def api_training_source_revoke(pid: str, sid: str, req: TrainingRevoke):
    pid = _training_project(pid)
    ok, payload = training_projects.revoke_source(
        pid, _valid_training_id(sid, "source id"), reason=req.reason, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/training/projects/{pid}/records")
def api_training_records(pid: str, source: str | None = None,
                         status: str | None = None, q: str | None = None,
                         limit: int = 100, offset: int = 0):
    pid = _training_project(pid)
    return training_projects.list_records(
        pid, source=source, status=status, q=q,
        limit=max(1, min(limit, 500)), offset=max(0, offset))


@app.post("/api/training/projects/{pid}/records", status_code=201)
def api_training_record_create(pid: str, req: TrainingManualRecord):
    pid = _training_project(pid)
    ok, payload = training_projects.create_manual_record(
        pid, example=req.example, author=req.author, note=req.note)
    if not ok:
        raise _refused(payload)
    return payload


@app.patch("/api/training/projects/{pid}/records/{rid}")
def api_training_record_patch(pid: str, rid: str, req: TrainingRecordPatch):
    pid = _training_project(pid)
    ok, payload = training_projects.update_record(
        pid, _valid_training_id(rid, "record id"),
        status=req.status, example=req.example, note=req.note, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/training/projects/{pid}/datasets", status_code=201)
def api_training_dataset_build(pid: str, req: TrainingDatasetBuild):
    pid = _training_project(pid)
    ok, payload = training_datasets.build_dataset(
        pid, format_profile=req.format_profile, split=req.split, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/training/projects/{pid}/datasets/{version}")
def api_training_dataset(pid: str, version: str):
    pid = _training_project(pid)
    view = training_datasets.dataset_view(
        pid, _valid_training_id(version, "dataset version"))
    if view is None:
        raise HTTPException(status_code=404, detail=f"unknown dataset {version}")
    return {**view, "training_readiness":
            training_datasets.validate_for_training(pid, version)}


@app.get("/api/training/projects/{pid}/datasets/{version}/sample")
def api_training_dataset_sample(pid: str, version: str, n: int = 20,
                                split: str = "train"):
    """Read-only by contract: fetching samples never satisfies the human
    review gate — that is the explicit ACK below."""
    pid = _training_project(pid)
    ok, payload = training_datasets.sample(
        pid, _valid_training_id(version, "dataset version"), n=n, split=split)
    if not ok:
        raise _refused(payload, status=404)
    return payload


@app.post("/api/training/projects/{pid}/datasets/{version}/inspection/ack")
def api_training_dataset_ack(pid: str, version: str, req: TrainingAck):
    pid = _training_project(pid)
    ok, payload = training_datasets.acknowledge_inspection(
        pid, _valid_training_id(version, "dataset version"), by=req.by)
    if not ok:
        raise _refused(payload, status=404)
    return payload


# ---------------------------------------------------------------------------
# TRAINING Phase 2 — jobs (scaffolding; no live training until the
# integration gate is approved)
#
# Jobs run the explicit state machine in adapters/training_jobs.py. Hard
# conflicts (Superbrain participant, serving production engine) REFUSE and
# name the owning subsystem — no training route can stop anything. Progress
# is executor/trainer evidence only; there is no percent field anywhere.
# ---------------------------------------------------------------------------

class TrainingJobCreate(BaseModel):
    spec: dict


@app.get("/api/training/nodes")
def api_training_nodes():
    """Facts + hard refusals per configured node, and the backend catalog.
    Read-only: probing a node changes nothing on it."""
    nodes = []
    for definition in cc_config.node_definitions():
        node_id = definition["id"]
        facts = training_nodes.node_facts(node_id)
        nodes.append({**facts,
                      "refusals": training_nodes.hard_refusals(node_id, facts)})
    return {"nodes": nodes, "backends": training_backends.capabilities_all()}


@app.get("/api/training/projects/{pid}/jobs")
def api_training_jobs(pid: str):
    pid = _training_project(pid)
    return {"jobs": training_jobs.list_jobs(pid)}


@app.post("/api/training/projects/{pid}/jobs", status_code=201)
def api_training_job_create(pid: str, req: TrainingJobCreate):
    pid = _training_project(pid)
    ok, payload = training_jobs.create_draft(pid, req.spec)
    if not ok:
        raise _refused(payload)
    return payload


def _training_job(job_id: str) -> str:
    return _valid_training_id(job_id, "job id")


@app.get("/api/training/jobs/compare")
def api_training_jobs_compare(a: str, b: str):
    """T2-D: compare two explicit training job ids (effective config, holdout)."""
    ok, payload = training_compare.compare_jobs(
        _training_job(a), _training_job(b))
    if not ok:
        raise _refused(payload, status=400)
    return payload


@app.get("/api/training/jobs/{job_id}")
def api_training_job(job_id: str):
    view = training_jobs.job_view(_training_job(job_id))
    if view is None:
        raise HTTPException(status_code=404, detail=f"unknown job {job_id}")
    return view


@app.post("/api/training/jobs/{job_id}/validate")
def api_training_job_validate(job_id: str):
    ok, payload = training_jobs.validate_job(_training_job(job_id))
    if not ok:
        raise _refused(payload, status=404)
    return payload


@app.post("/api/training/jobs/{job_id}/start", status_code=202)
def api_training_job_start(job_id: str):
    ok, payload = training_jobs.start_job(_training_job(job_id))
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/training/jobs/{job_id}/cancel", status_code=202)
def api_training_job_cancel(job_id: str):
    ok, payload = training_jobs.cancel_job(_training_job(job_id))
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/training/jobs/{job_id}/progress")
def api_training_job_progress(job_id: str, after: int = 0):
    if training_jobs.job_view(_training_job(job_id)) is None:
        raise HTTPException(status_code=404, detail=f"unknown job {job_id}")
    events = training_jobs.read_progress(job_id, after=max(0, after))
    return {"after": max(0, after), "events": events,
            "cursor": max(0, after) + len(events)}


# ---------------------------------------------------------------------------
# TRAINING Phase 3 — evaluation + registry + catalog bridge (non-live)
#
# Evaluation refuses honestly (EVAL_RUNNER_UNAVAILABLE) until a real
# inference bridge is wired at the integration gate — nothing is simulated.
# Verdicts and promotion are explicit, attributed operator acts; no loss or
# win-rate adopts anything automatically, and promotion appends a
# known_good:false / selectable:false entry to the model catalog with a full
# provenance block. Tainted lineage is refused at promotion.
# ---------------------------------------------------------------------------

class TrainingPromptsSet(BaseModel):
    prompts: list[dict]
    by: str = Field(default="operator", max_length=80)


class TrainingBy(BaseModel):
    by: str = Field(default="operator", max_length=80)


class TrainingEvalStart(BaseModel):
    job_id: str = Field(min_length=1, max_length=64)
    adapter_id: str = Field(min_length=1, max_length=64)
    base_model: dict
    prompts_version: int | None = None
    sampling: dict | None = None
    by: str = Field(default="operator", max_length=80)
    # "executor" runs the real paired generation on the training node
    # (eval_pairs@1) — an explicit opt-in, because it submits a job to that
    # node. The default "none" leaves the fallback seam in place, which
    # refuses with EVAL_RUNNER_UNAVAILABLE. Nothing is simulated either way.
    runner: str = Field(default="none", max_length=16)
    node: str | None = Field(default=None, max_length=64)


class TrainingRating(BaseModel):
    prompt_id: str = Field(min_length=1, max_length=80)
    better: str = Field(min_length=1, max_length=8)
    by: str = Field(min_length=1, max_length=80)


class TrainingVerdict(BaseModel):
    value: str = Field(min_length=1, max_length=16)
    note: str = Field(default="", max_length=2000)
    by: str = Field(min_length=1, max_length=80)


class TrainingExport(BaseModel):
    path: str = Field(min_length=1, max_length=1024)
    export_kind: str = Field(default="gguf", max_length=16)
    by: str = Field(default="operator", max_length=80)


class TrainingPromote(BaseModel):
    catalog_id: str = Field(min_length=1, max_length=64)
    display: str = Field(min_length=1, max_length=120)
    quantization: str | None = Field(default=None, max_length=32)
    context: int | None = None
    by: str = Field(min_length=1, max_length=80)


@app.get("/api/training/projects/{pid}/evals/prompts")
def api_training_prompts(pid: str):
    pid = _training_project(pid)
    return training_evals.prompt_sets(pid)


@app.post("/api/training/projects/{pid}/evals/prompts", status_code=201)
def api_training_prompts_set(pid: str, req: TrainingPromptsSet):
    pid = _training_project(pid)
    ok, payload = training_evals.set_prompts(pid, req.prompts, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/training/projects/{pid}/evals/prompts/t1-fixture",
          status_code=201)
def api_training_prompts_t1_fixture(pid: str, req: TrainingBy):
    """Create-or-reuse the canonical T1 eval prompt set. Idempotent: a project
    that already holds exactly this fixture keeps its existing immutable
    version, so a resumed acceptance compares against the same questions."""
    pid = _training_project(pid)
    from adapters import training_bridge
    ok, payload = training_bridge.ensure_t1_eval_prompts(pid, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/training/projects/{pid}/evals")
def api_training_evals(pid: str):
    pid = _training_project(pid)
    return {"runs": training_evals.list_runs(pid)}


@app.post("/api/training/projects/{pid}/evals", status_code=201)
def api_training_eval_start(pid: str, req: TrainingEvalStart):
    pid = _training_project(pid)
    from adapters import training_eval_bridge

    job_id = _valid_training_id(req.job_id, "job id")
    adapter_id = _valid_training_id(req.adapter_id, "adapter id")
    if req.runner not in ("executor", "none"):
        raise HTTPException(status_code=400,
                            detail=f"unknown eval runner {req.runner!r}")

    generate = None
    runtime_evidence = None
    if req.runner == "executor":
        # Resolve the prompt set FIRST: the node runs the whole list in one
        # job, and it must be the exact list start_eval will pair up.
        sets = training_evals.prompt_sets(pid)
        version = req.prompts_version or sets["active_version"]
        prompts = [p for p, _origin in
                   training_evals.eval_prompt_list(pid, int(version))] \
            if version else []
        if not prompts:
            raise _refused({"detail": "no evaluation prompt set — define one "
                                      "before evaluating "
                                      "(POST .../evals/prompts)"})
        sampling = {**training_evals.DEFAULT_SAMPLING, **(req.sampling or {})}
        ok_live, live = training_eval_bridge.executor_paired_eval(
            pid, job_id=job_id, adapter_id=adapter_id,
            prompts=prompts, sampling=sampling, node=req.node)
        if not ok_live:
            raise _refused(live)
        generate = training_eval_bridge.paired_result_generator(live["result"])
        runtime_evidence = {k: live[k] for k in
                            ("eval_job_id", "node", "entrypoint", "artifact",
                             "identities", "outputs_differ")}
        runtime_evidence["runner"] = "eval_pairs@1"
        runtime_evidence["base_model_resolution"] = \
            (live.get("result") or {}).get("base_model_resolution")

    ok, payload = training_evals.start_eval(
        pid, job_id=job_id, adapter_id=adapter_id,
        base_model=req.base_model, prompts_version=req.prompts_version,
        sampling=req.sampling, by=req.by, generate=generate,
        runtime_evidence=runtime_evidence)
    if not ok:
        raise _refused(payload)
    return training_evals.run_view(pid, payload["id"]) or payload


@app.get("/api/training/projects/{pid}/evals/{eval_id}")
def api_training_eval(pid: str, eval_id: str):
    pid = _training_project(pid)
    view = training_evals.run_view(pid, _valid_training_id(eval_id, "eval id"))
    if view is None:
        raise HTTPException(status_code=404, detail=f"unknown eval {eval_id}")
    return view


@app.post("/api/training/projects/{pid}/evals/{eval_id}/ratings")
def api_training_eval_rate(pid: str, eval_id: str, req: TrainingRating):
    pid = _training_project(pid)
    ok, payload = training_evals.rate_pair(
        pid, _valid_training_id(eval_id, "eval id"),
        req.prompt_id, req.better, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/training/projects/{pid}/evals/{eval_id}/verdict")
def api_training_eval_verdict(pid: str, eval_id: str, req: TrainingVerdict):
    pid = _training_project(pid)
    ok, payload = training_evals.set_verdict(
        pid, _valid_training_id(eval_id, "eval id"),
        req.value, note=req.note, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/training/projects/{pid}/adapters")
def api_training_adapters(pid: str):
    pid = _training_project(pid)
    return {"adapters": training_registry.list_adapters(pid)}


@app.get("/api/training/projects/{pid}/adapters/{adapter_id}/lineage")
def api_training_lineage(pid: str, adapter_id: str):
    pid = _training_project(pid)
    graph = training_registry.lineage(
        pid, _valid_training_id(adapter_id, "adapter id"))
    if graph is None:
        raise HTTPException(status_code=404, detail=f"unknown adapter {adapter_id}")
    return graph


@app.post("/api/training/projects/{pid}/adapters/{adapter_id}/exports",
          status_code=201)
def api_training_export(pid: str, adapter_id: str, req: TrainingExport):
    pid = _training_project(pid)
    ok, payload = training_registry.record_export(
        pid, _valid_training_id(adapter_id, "adapter id"),
        path=req.path, export_kind=req.export_kind, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


class TrainingPeftExport(BaseModel):
    by: str = Field(default="operator", max_length=80)
    eval_id: str | None = Field(default=None, max_length=64)


@app.post("/api/training/projects/{pid}/adapters/{adapter_id}/exports/peft",
          status_code=201)
def api_training_peft_export(pid: str, adapter_id: str, req: TrainingPeftExport):
    """Typed PEFT adapter registration from hashed adapter files (not GGUF)."""
    pid = _training_project(pid)
    ok, payload = training_registry.register_peft_adapter_export(
        pid, _valid_training_id(adapter_id, "adapter id"),
        by=req.by,
        eval_id=(_valid_training_id(req.eval_id, "eval id")
                 if req.eval_id else None))
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/training/projects/{pid}/adapters/{adapter_id}/exports/{export_id}/promote")
def api_training_promote(pid: str, adapter_id: str, export_id: str,
                         req: TrainingPromote):
    pid = _training_project(pid)
    ok, payload = training_registry.promote_export(
        pid, _valid_training_id(adapter_id, "adapter id"),
        _valid_training_id(export_id, "export id"),
        catalog_id=req.catalog_id, display=req.display,
        quantization=req.quantization, context=req.context, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


# ---------------------------------------------------------------------------
# AI NATION PROJECTS (Phase 1) — persistent inference/research workspaces
#
# Fully separate from Training Projects (different root, no imports either
# way). Explicit uploads/imports only; snapshots hashed; folder workspaces
# scanned only on explicit request and confined to their approved root;
# context is the operator's explicit selection; project requests compose a
# bounded context in FRONT of the untouched ask.submit and record immutable
# evidence of exactly which bytes were used. Images refuse honestly:
# VISION_BACKEND_UNAVAILABLE until a worker declares the vision modality.
# ---------------------------------------------------------------------------

def _project(pid: str) -> str:
    pid = _valid_training_id(pid, "project id")
    if projects_store.get_project(pid) is None:
        raise HTTPException(status_code=404, detail=f"unknown project {pid}")
    return pid


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=2000)
    by: str = Field(default="operator", max_length=80)


class ProjectUpload(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    text: str | None = None
    content_base64: str | None = None
    description: str | None = Field(default=None, max_length=2000)
    by: str = Field(default="operator", max_length=80)


class ProjectImportPath(BaseModel):
    path: str = Field(min_length=1, max_length=1024)
    description: str | None = Field(default=None, max_length=2000)
    by: str = Field(default="operator", max_length=80)


class ProjectFolderAttach(BaseModel):
    root: str = Field(min_length=1, max_length=1024)
    label: str = Field(default="", max_length=120)
    rules: dict | None = None
    by: str = Field(default="operator", max_length=80)


class ProjectSelection(BaseModel):
    selected_assets: list[dict] = Field(default_factory=list)
    selected_folder_files: list[dict] = Field(default_factory=list)
    by: str = Field(default="operator", max_length=80)


class ProjectAsk(BaseModel):
    prompt: str = Field(min_length=1, max_length=20_000)
    mode: str = Field(default="X1_ONLY", max_length=32)
    by: str = Field(default="operator", max_length=80)


class ProjectDescribe(BaseModel):
    description: str = Field(max_length=2000)
    by: str = Field(default="operator", max_length=80)


class ProjectRemove(BaseModel):
    reason: str = Field(default="", max_length=500)
    by: str = Field(default="operator", max_length=80)


@app.get("/api/projects")
def api_projects():
    return {"projects": projects_store.list_projects()}


@app.post("/api/projects", status_code=201)
def api_project_create(req: ProjectCreate):
    ok, payload = projects_store.create_project(
        req.name, description=req.description, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/projects/{pid}")
def api_project(pid: str):
    pid = _project(pid)
    return {
        "project": projects_store.get_project(pid),
        "assets": projects_store.list_assets(pid),
        "folders": projects_folders.list_folders(pid),
        "selection": projects_context.get_selection(pid),
        "requests": projects_context.list_requests(pid, limit=10),
        "modalities": projects_context.worker_modalities(),
        "vision": projects_vision.public_state(),
    }


@app.post("/api/projects/{pid}/assets", status_code=201)
def api_project_upload(pid: str, req: ProjectUpload):
    pid = _project(pid)
    ok, payload = projects_store.upload_asset(
        pid, name=req.name, text=req.text,
        content_base64=req.content_base64,
        description=req.description, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/projects/{pid}/assets/import", status_code=201)
def api_project_import(pid: str, req: ProjectImportPath):
    pid = _project(pid)
    ok, payload = projects_store.import_asset_path(
        pid, path=req.path, description=req.description, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/projects/{pid}/assets/{asset_id}")
def api_project_asset(pid: str, asset_id: str):
    pid = _project(pid)
    asset = projects_store.get_asset(
        pid, _valid_training_id(asset_id, "asset id"))
    if asset is None:
        raise HTTPException(status_code=404, detail=f"unknown asset {asset_id}")
    return {**asset, "chunks": projects_store.get_chunks(pid, asset_id)}


@app.patch("/api/projects/{pid}/assets/{asset_id}")
def api_project_asset_describe(pid: str, asset_id: str, req: ProjectDescribe):
    pid = _project(pid)
    ok, payload = projects_store.describe_asset(
        pid, _valid_training_id(asset_id, "asset id"),
        req.description, by=req.by)
    if not ok:
        raise _refused(payload, status=404)
    return payload


@app.post("/api/projects/{pid}/assets/{asset_id}/remove")
def api_project_asset_remove(pid: str, asset_id: str, req: ProjectRemove):
    pid = _project(pid)
    ok, payload = projects_store.remove_asset(
        pid, _valid_training_id(asset_id, "asset id"),
        reason=req.reason, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


class ProjectAnalyze(BaseModel):
    adapter: str = Field(min_length=1, max_length=32)
    params: dict | None = None
    by: str = Field(default="operator", max_length=80)


@app.get("/api/projects/{pid}/analysis/adapters")
def api_project_analysis_adapters(pid: str):
    pid = _project(pid)
    from adapters import projects_analysis
    return {"adapters": projects_analysis.availability_all()}


@app.post("/api/projects/{pid}/assets/{asset_id}/analyze", status_code=201)
def api_project_analyze(pid: str, asset_id: str, req: ProjectAnalyze):
    pid = _project(pid)
    ok, payload = projects_store.analyze_asset(
        pid, _valid_training_id(asset_id, "asset id"),
        adapter_id=req.adapter, params=req.params, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/projects/{pid}/analysis")
def api_project_analysis(pid: str):
    pid = _project(pid)
    return {"runs": projects_store.list_analysis(pid)}


@app.post("/api/projects/{pid}/folders", status_code=201)
def api_project_folder_attach(pid: str, req: ProjectFolderAttach):
    pid = _project(pid)
    ok, payload = projects_folders.attach_folder(
        pid, root=req.root, label=req.label, rules=req.rules, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/projects/{pid}/folders/{folder_id}")
def api_project_folder(pid: str, folder_id: str):
    pid = _project(pid)
    folder = projects_folders.get_folder(
        pid, _valid_training_id(folder_id, "folder id"))
    if folder is None:
        raise HTTPException(status_code=404, detail=f"unknown folder {folder_id}")
    return {**folder,
            "inventory": projects_folders.get_inventory(pid, folder_id)}


@app.post("/api/projects/{pid}/folders/{folder_id}/scan")
def api_project_folder_scan(pid: str, folder_id: str):
    pid = _project(pid)
    ok, payload = projects_folders.scan_folder(
        pid, _valid_training_id(folder_id, "folder id"))
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/projects/{pid}/context")
def api_project_context(pid: str):
    pid = _project(pid)
    return projects_context.get_selection(pid)


@app.put("/api/projects/{pid}/context")
def api_project_context_set(pid: str, req: ProjectSelection):
    pid = _project(pid)
    ok, payload = projects_context.set_selection(
        pid, selected_assets=req.selected_assets,
        selected_folder_files=req.selected_folder_files, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/projects/{pid}/ask", status_code=202)
def api_project_ask(pid: str, req: ProjectAsk):
    pid = _project(pid)
    ok, payload = projects_context.ask_with_context(
        pid, prompt=req.prompt, mode=req.mode, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/projects/{pid}/requests/{request_id}")
def api_project_request(pid: str, request_id: str):
    pid = _project(pid)
    record = projects_context.get_request(
        pid, _valid_training_id(request_id, "request id"))
    if record is None:
        raise HTTPException(status_code=404,
                            detail=f"unknown request {request_id}")
    return record


# ---------------------------------------------------------------------------
# MODEL LAB (MODEL-LAB.md) — durable, evidence-first benchmarking. Separate
# from Training evaluation. Read-only surface here plus an explicit run that
# drives real workers through the coordinator; no routing is ever mutated.
# ---------------------------------------------------------------------------

class ModelLabRun(BaseModel):
    pack_id: str = Field(min_length=1, max_length=64)
    targets: list[dict] = Field(min_length=1, max_length=8)
    by: str = Field(default="operator", max_length=80)


@app.get("/api/model-lab/packs")
def api_model_lab_packs():
    from adapters import model_lab
    return {"packs": model_lab.list_packs()}


@app.post("/api/model-lab/packs/install")
def api_model_lab_install():
    from adapters import model_lab
    return {"installed": model_lab.install_default_packs()}


@app.get("/api/model-lab/runs")
def api_model_lab_runs():
    from adapters import model_lab
    return {"runs": model_lab.list_runs()}


class TournamentRun(BaseModel):
    pack_ids: list[str] = Field(min_length=1, max_length=12)
    targets: list[dict] = Field(min_length=1, max_length=8)
    by: str = Field(default="operator", max_length=80)
    repetitions: int | None = Field(default=None, ge=1, le=20)


@app.get("/api/model-lab/tournaments")
def api_model_lab_tournaments():
    from adapters import model_lab
    return {"tournaments": model_lab.list_tournaments()}


@app.get("/api/model-lab/tournaments/{tid}")
def api_model_lab_tournament(tid: str):
    from adapters import model_lab
    rec = model_lab.get_tournament(_valid_training_id(tid, "tournament id"))
    if rec is None:
        raise HTTPException(status_code=404, detail=f"unknown tournament {tid}")
    return rec


def _model_lab_worker_for(target: dict) -> dict | None:
    """Resolve ordinary Model Lab workers; retired distributed targets refuse."""
    from adapters import auto_route
    kind = str(target.get("kind") or "worker").lower()
    node = str(target.get("node") or target.get("model_id") or "")
    if kind == "superbrain" or node.upper() == "SUPERBRAIN":
        return None  # Retired distributed execution is never a lab worker.
    try:
        return auto_route.worker_profile(node)
    except Exception:
        return None


@app.post("/api/model-lab/tournament", status_code=201)
def api_model_lab_run_tournament(req: TournamentRun):
    from adapters import model_lab
    generate = model_lab.coordinator_generator(_model_lab_worker_for)
    ok, payload = model_lab.run_tournament(req.pack_ids, req.targets,
                                           generate=generate, by=req.by,
                                           repetitions=req.repetitions)
    if not ok:
        raise _refused(payload)
    return payload


# ---------------------------------------------------------------------------
# AI NATION read-only MCP SERVER (inbound) - the projection endpoint.
#
# Phase 4. The OPPOSITE boundary to the MCP section below: that one governs
# what AI NATION may call OUT to; this one governs what an external MCP client
# may READ from AI NATION. Separate config file (mcp-server-config.json),
# separate authority, no shared grant - enabling anything in mcp-config.json
# makes nothing here answerable, and the reverse.
#
# This is the ONLY route the MCP server child may call, and it is the ONLY
# place inbound field selection happens (adapters/nation_status.py). It is not
# a proxy: nothing upstream is passed through, and a missing declared field
# fails closed rather than degrading.
#
# 404 while the server is disabled, so a disabled system exposes no new route
# at all and enabling the feature stays one decision with one switch.
# ---------------------------------------------------------------------------

@app.get("/api/nation/readonly-status")
def api_nation_readonly_status():
    from adapters import nation_config, nation_status
    if not nation_config.server_enabled():
        raise HTTPException(status_code=404, detail="not found")
    return nation_status.readonly_status()


# ---------------------------------------------------------------------------
# MCP / Tools - the AI NATION tool runtime (read-only first pass). Operator/
# API-driven invocation only; no autonomous model-initiated calling yet.
# ---------------------------------------------------------------------------

class ToolInvoke(BaseModel):
    args: dict = Field(default_factory=dict)
    requester: dict | None = None


@app.get("/api/mcp")
def api_mcp_state(request: Request):
    from adapters import tool_runtime
    return {**tool_runtime.public_state(),
            "administration": {"allowed": _mcp_local_console(request),
                               "detail": _MCP_LOCAL_CONSOLE_REQUIRED}}


@app.get("/api/mcp/tools")
def api_mcp_tools():
    from adapters import tool_runtime
    return {"tools": tool_runtime.list_tools()}


@app.get("/api/mcp/activity")
def api_mcp_activity():
    from adapters import tool_runtime
    return {"recent_activity": tool_runtime.recent_activity()}


@app.get("/api/mcp/activity/{inv_id}")
def api_mcp_activity_detail(inv_id: str):
    from adapters import tool_runtime
    if not re.fullmatch(r"tinv_[0-9a-f]{12}", inv_id):
        raise HTTPException(status_code=400, detail="invalid invocation id")
    rec = tool_runtime.get_invocation(inv_id)
    if rec is None:
        raise HTTPException(status_code=404, detail=f"unknown invocation {inv_id}")
    return rec


_MCP_LOCAL_CONSOLE_REQUIRED = "MCP administration requires the local Control Center console."


def _mcp_local_console(request: Request) -> bool:
    """Trusted-local-host policy, not human identity or caller attribution.

    The supported server launcher disables proxy_headers so this is the
    connection peer. Never consult Origin, Host or forwarded/requester fields.
    Alternative ASGI launchers must also disable proxy header processing; a
    network-facing proxy to this local console is not a supported boundary.
    """
    return request.client is not None and request.client.host in ("127.0.0.1", "::1")


def _refuse_anonymous_http_mutation(code: str, detail: str) -> dict:
    """Refuse before dispatch. Only bounded administration has a local gate;
    HTTP write invocation and action mutation remain refused for all peers.
    """
    return {
        "ok": False,
        "code": code,
        "detail": detail,
        "executed": False,
    }


def _http_tool_is_read_only(tool_runtime, tool_id: str) -> bool:
    """True only for a registered tool whose scope verb is not write.

    An unresolved tool is refused. Invoke would otherwise accept api or
    operator, and a missing registry row is not proof that the call is a read.
    """
    for tool in tool_runtime.list_tools():
        if tool.get("id") == tool_id:
            return bool(tool_runtime.scope_is_model_authorized(tool.get("scope")))
    return False


@app.post("/api/mcp/tools/{tool_id}/invoke")
def api_mcp_tool_invoke(tool_id: str, req: ToolInvoke):
    from adapters import tool_runtime
    if not re.fullmatch(r"[a-z][a-z0-9._-]{0,95}", tool_id):
        raise HTTPException(status_code=400, detail="invalid tool id")
    if not _http_tool_is_read_only(tool_runtime, tool_id):
        return _refuse_anonymous_http_mutation(
            "INVOKE_NOT_PERMITTED",
            "anonymous HTTP cannot invoke a write or unclassified tool",
        )
    # Read-only tools keep the accepted operator attribution. Body kind is
    # still ignored, so a caller cannot relabel the read as model or worker.
    attr = req.requester if isinstance(req.requester, dict) else {}
    requester = {
        "kind": "operator",
        "model_id": attr.get("model_id"),
        "job_id": attr.get("job_id"),
    }
    return tool_runtime.invoke(tool_id, req.args, requester)


# MCP protocol providers (Phase 2). Read-only views stay on GET. Discovery
# and the Phase 5C policy operations are mutations restricted to the actual
# local console connection. In-process operator seams remain unchanged.
#
# Those operations are an OPERATIONS SURFACE, NOT A CONFIG EDITOR. Each names
# something that already exists in validated configuration and flips one
# documented field; none can introduce a provider, tool, scope, executable,
# argv, cwd or environment variable. See adapters/mcp_ops.py, which refuses any
# candidate document that differs anywhere the operation did not declare.
_PROVIDER_ID_RE = r"[a-z][a-z0-9-]{0,31}"
_TOOL_ID_RE = r"[a-z][a-z0-9._-]{0,95}"
_SCOPE_RE = r"[a-z][a-z0-9._-]{0,63}"


@app.get("/api/mcp/providers")
def api_mcp_providers():
    from adapters import tool_runtime
    return {"providers": tool_runtime.list_providers()}


@app.get("/api/mcp/providers/{provider_id}")
def api_mcp_provider(provider_id: str):
    from adapters import tool_runtime
    if not re.fullmatch(_PROVIDER_ID_RE, provider_id):
        raise HTTPException(status_code=400, detail="invalid provider id")
    p = tool_runtime.get_provider(provider_id)
    if p is None:
        raise HTTPException(status_code=404, detail=f"unknown provider {provider_id}")
    return p


@app.get("/api/mcp/providers/{provider_id}/tools")
def api_mcp_provider_tools(provider_id: str):
    from adapters import tool_runtime
    if not re.fullmatch(_PROVIDER_ID_RE, provider_id):
        raise HTTPException(status_code=400, detail="invalid provider id")
    p = tool_runtime.get_provider(provider_id)
    if p is None:
        raise HTTPException(status_code=404, detail=f"unknown provider {provider_id}")
    if provider_id == tool_runtime.PROVIDER_INTERNAL:
        return {"provider_id": provider_id,
                "tools": [t for t in tool_runtime.list_tools()
                          if t["provider"] == provider_id],
                "discovered_tools": []}
    return {"provider_id": provider_id, "tools": p.get("tools", []),
            "discovered_tools": p.get("discovered_tools", []),
            "connection_state": p.get("connection_state"),
            "last_discovery_at": p.get("last_discovery_at")}


@app.post("/api/mcp/providers/{provider_id}/discover")
def api_mcp_provider_discover(provider_id: str, request: Request):
    if not _mcp_local_console(request):
        return _refuse_anonymous_http_mutation("DISCOVERY_NOT_PERMITTED", _MCP_LOCAL_CONSOLE_REQUIRED)
    from adapters import tool_runtime
    if not re.fullmatch(_PROVIDER_ID_RE, provider_id):
        raise HTTPException(status_code=400, detail="invalid provider id")
    # refusals (runtime/provider disabled, config error) come back 200/ok=false
    # so the UI can show WHY; nothing is launched in those cases
    return tool_runtime.discover_provider(provider_id, {"kind": "operator"})


# --- MCP operations (Phase 5C) ---------------------------------------------
#
# Body shapes are deliberately minimal and StrictBool, so "true"/1/"yes" are a
# 422 rather than being coerced. Malformed INPUT is a 400 at the route, as in
# the orchestration routes. Non-local administration is a 200 with ok=false
# and a code, before mcp_ops.run. The panel reloads state after the POST.

# extra="forbid" throughout: a body carrying `providers`, `allowed_executables`
# or a raw config fragment is a 422, not silently ignored. Phase 4 learned that
# quietly dropping caller input is worse than refusing it - a client that
# believes it configured something, and did not, is being misled.
_MCP_OPS_BODY = ConfigDict(extra="forbid")


class McpToggle(BaseModel):
    model_config = _MCP_OPS_BODY
    enabled: StrictBool


class McpScopeGrant(BaseModel):
    model_config = _MCP_OPS_BODY
    scope: str = Field(min_length=1, max_length=64)
    granted: StrictBool


class McpModelTool(BaseModel):
    model_config = _MCP_OPS_BODY
    tool_id: str = Field(min_length=1, max_length=96)
    allowed: StrictBool


@app.get("/api/mcp/operations")
def api_mcp_operations():
    """What the operator may do right now, plus the authoritative state."""
    from adapters import mcp_ops
    return mcp_ops.operations_state()


@app.post("/api/mcp/runtime")
def api_mcp_set_runtime(req: McpToggle, request: Request):
    if not _mcp_local_console(request):
        return _refuse_anonymous_http_mutation("RUNTIME_NOT_PERMITTED", _MCP_LOCAL_CONSOLE_REQUIRED)
    from adapters import mcp_ops
    return mcp_ops.run("runtime.enable" if req.enabled else "runtime.disable",
                       requester={"kind": "operator"})


@app.post("/api/mcp/providers/{provider_id}/enabled")
def api_mcp_set_provider(provider_id: str, req: McpToggle, request: Request):
    if not _mcp_local_console(request):
        return _refuse_anonymous_http_mutation("PROVIDER_NOT_PERMITTED", _MCP_LOCAL_CONSOLE_REQUIRED)
    from adapters import mcp_ops
    if not re.fullmatch(_PROVIDER_ID_RE, provider_id):
        raise HTTPException(status_code=400, detail="invalid provider id")
    return mcp_ops.run("provider.enable" if req.enabled else "provider.disable",
                       provider_id, requester={"kind": "operator"})


@app.post("/api/mcp/providers/{provider_id}/scopes")
def api_mcp_set_scope(provider_id: str, req: McpScopeGrant, request: Request):
    """Grant or revoke ONE scope the provider already declares. Granting WRITE
    is an independent, explicit action - it is never implied by enabling a
    provider or by granting READ."""
    if not _mcp_local_console(request):
        return _refuse_anonymous_http_mutation("SCOPE_NOT_PERMITTED", _MCP_LOCAL_CONSOLE_REQUIRED)
    from adapters import mcp_ops
    if not re.fullmatch(_PROVIDER_ID_RE, provider_id):
        raise HTTPException(status_code=400, detail="invalid provider id")
    if not re.fullmatch(_SCOPE_RE, req.scope):
        raise HTTPException(status_code=400, detail="invalid scope")
    return mcp_ops.run("scope.grant" if req.granted else "scope.revoke",
                       provider_id, scope=req.scope,
                       requester={"kind": "operator"})


@app.post("/api/mcp/model-tools/enabled")
def api_mcp_set_model_tools(req: McpToggle, request: Request):
    if not _mcp_local_console(request):
        return _refuse_anonymous_http_mutation("MODEL_TOOLS_NOT_PERMITTED", _MCP_LOCAL_CONSOLE_REQUIRED)
    from adapters import mcp_ops
    return mcp_ops.run("model_tools.enable" if req.enabled
                       else "model_tools.disable", requester={"kind": "operator"})


@app.post("/api/mcp/model-tools/tools")
def api_mcp_set_model_tool(req: McpModelTool, request: Request):
    """Allow or remove ONE existing read-scoped MCP tool for model use. A
    write-scoped tool is refused here (MODEL_WRITE_FORBIDDEN) and would be
    filtered by model_tools.offered_tools() even if it were not."""
    if not _mcp_local_console(request):
        return _refuse_anonymous_http_mutation("MODEL_TOOL_NOT_PERMITTED", _MCP_LOCAL_CONSOLE_REQUIRED)
    from adapters import mcp_ops
    if not re.fullmatch(_TOOL_ID_RE, req.tool_id):
        raise HTTPException(status_code=400, detail="invalid tool id")
    return mcp_ops.run("model_tool.allow" if req.allowed else "model_tool.remove",
                       tool_id=req.tool_id, requester={"kind": "operator"})


# Additive Model Molding routes. Construction is passive: no store writes,
# probes, execution driver, operator grants, lifecycle or policy activation.
from adapters.molding_api import default_router as _molding_router
app.include_router(_molding_router())


class McpActionApprove(BaseModel):
    model_config = _MCP_OPS_BODY
    expected_digest: str


class McpActionExecute(BaseModel):
    model_config = _MCP_OPS_BODY
    expected_digest: str


@app.post("/api/mcp/model-tools/proposable")
def api_mcp_set_model_proposable(req: McpModelTool, request: Request):
    """Allow or remove ONE existing write-scoped MCP tool for model PROPOSAL.
    Never grants direct model execute. Read-scoped tools are refused here."""
    if not _mcp_local_console(request):
        return _refuse_anonymous_http_mutation("PROPOSABLE_NOT_PERMITTED", _MCP_LOCAL_CONSOLE_REQUIRED)
    from adapters import mcp_ops
    if not req.tool_id:
        raise HTTPException(400, "tool_id required")
    return mcp_ops.run(
        "model_tool.propose_allow" if req.allowed else "model_tool.propose_remove",
        tool_id=req.tool_id, requester={"kind": "operator"})


@app.get("/api/mcp/actions")
def api_mcp_actions(limit: int = 50, state: str | None = None):
    from adapters import action_proposals as ap
    states = [s.strip() for s in state.split(",")] if state else None
    return {"actions": ap.list_actions(limit=limit, states=states)}


@app.get("/api/mcp/actions/{action_id}")
def api_mcp_action_detail(action_id: str):
    from adapters import action_proposals as ap
    a = ap.get_action(action_id)
    if a is None:
        raise HTTPException(404, "unknown action")
    return {"action": ap._sanitize_public(a)}


def _refuse_anonymous_http_action(code: str) -> dict:
    """HTTP has no operator credential.

    These routes used to stamp kind=operator for every caller, and an unknown
    kind is normalized to api, which is also allowed to approve. Refuse here,
    before approval, cancellation, or provider dispatch. In-process
    action_proposals.approve, cancel, and execute_approved remain the
    operator/API seam.
    """
    return {
        "ok": False,
        "code": code,
        "detail": "anonymous HTTP cannot approve, cancel, or run actions",
        "executed": False,
    }


@app.post("/api/mcp/actions/{action_id}/approve")
def api_mcp_action_approve(action_id: str, req: McpActionApprove):
    return _refuse_anonymous_http_action("APPROVAL_NOT_PERMITTED")


@app.post("/api/mcp/actions/{action_id}/cancel")
def api_mcp_action_cancel(action_id: str):
    return _refuse_anonymous_http_action("CANCEL_NOT_PERMITTED")


@app.post("/api/mcp/actions/{action_id}/run")
def api_mcp_action_run(action_id: str, req: McpActionExecute):
    """HTTP cannot run an action. The digest body stays validated and unused."""
    return _refuse_anonymous_http_action("EXECUTE_NOT_PERMITTED")


@app.post("/api/mcp/off")
def api_mcp_off(request: Request):
    """The emergency gate: runtime and model tools both off. Providers, scopes,
    tool inventories and discovery evidence are all preserved, so this closes
    the door rather than dismantling the room."""
    if not _mcp_local_console(request):
        return _refuse_anonymous_http_mutation("MCP_OFF_NOT_PERMITTED", _MCP_LOCAL_CONSOLE_REQUIRED)
    from adapters import mcp_ops
    return mcp_ops.run("mcp.off", requester={"kind": "operator"})


class AcqDiscover(BaseModel):
    repo: str = Field(min_length=1, max_length=200)
    revision: str = Field(min_length=1, max_length=100)
    filename: str = Field(min_length=1, max_length=300)
    dest_policy: str = Field(min_length=1, max_length=32)
    purpose: str = Field(default="audition", max_length=32)
    expected_bytes: int | None = None
    expected_sha256: str | None = Field(default=None, max_length=64)
    by: str = Field(default="operator", max_length=80)


class VisionValidate(BaseModel):
    profile: dict


@app.get("/api/vision/deploy/example")
def api_vision_example():
    from adapters import vision_deploy
    return vision_deploy.example_profile()


@app.post("/api/vision/deploy/validate")
def api_vision_validate(req: VisionValidate):
    from adapters import vision_deploy
    ok, issues = vision_deploy.validate_profile(req.profile)
    result = {"valid": ok, "issues": issues}
    if ok:
        result["launcher"] = vision_deploy.launcher_contract(req.profile)
        result["health"] = vision_deploy.health_probe_contract(req.profile)
        result["lab_target"] = vision_deploy.lab_target(req.profile)
    return result


@app.get("/api/model-lab/acquisitions")
def api_model_acquisitions():
    from adapters import model_acquisition
    return {"acquisitions": model_acquisition.list_acquisitions()}


@app.post("/api/model-lab/acquisitions", status_code=201)
def api_model_acquisition_discover(req: AcqDiscover):
    from adapters import model_acquisition
    ok, payload = model_acquisition.discover(
        repo=req.repo, revision=req.revision, filename=req.filename,
        dest_policy=req.dest_policy, purpose=req.purpose,
        expected_bytes=req.expected_bytes,
        expected_sha256=req.expected_sha256, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/model-lab/runs/{run_id}")
def api_model_lab_run(run_id: str):
    from adapters import model_lab
    record = model_lab.get_run(_valid_training_id(run_id, "run id"))
    if record is None:
        raise HTTPException(status_code=404, detail=f"unknown run {run_id}")
    return record


@app.post("/api/model-lab/run", status_code=201)
def api_model_lab_do_run(req: ModelLabRun):
    from adapters import model_lab
    pack = model_lab.get_pack(req.pack_id)
    if pack is None:
        raise HTTPException(status_code=404, detail=f"unknown pack {req.pack_id}")
    # targets resolve through the shared resolver: routing roles/nodes via
    # auto_route; retired kind "superbrain" targets cannot resolve a worker
    # (see _model_lab_worker_for).
    generate = model_lab.coordinator_generator(_model_lab_worker_for)
    ok, payload = model_lab.run_pack(pack, req.targets, generate=generate,
                                     by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


# ---------------------------------------------------------------------------
# PROJECTS Phase 5 — persistent conversations + project search
# (projects/ARCHITECTURE.md §12). Plain /api/ask is untouched; conversations
# compose in front of the same untouched ask.submit with deterministic
# transcript budgeting and full request evidence.
# ---------------------------------------------------------------------------

class ConversationCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=2000)
    by: str = Field(default="operator", max_length=80)


class ConversationPatch(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    archived: bool | None = None
    reason: str = Field(default="", max_length=500)
    by: str = Field(default="operator", max_length=80)


class ConversationMessage(BaseModel):
    prompt: str = Field(min_length=1, max_length=20_000)
    mode: str = Field(default="X1_ONLY", max_length=32)
    by: str = Field(default="operator", max_length=80)


class MessagePin(BaseModel):
    pinned: bool
    by: str = Field(default="operator", max_length=80)


class SearchAttach(BaseModel):
    results: list[dict] = Field(min_length=1, max_length=50)
    by: str = Field(default="operator", max_length=80)


class SearchBuild(BaseModel):
    by: str = Field(default="operator", max_length=80)


class VectorBuild(BaseModel):
    backend: str = Field(default="fake-hash@1", max_length=64)
    by: str = Field(default="operator", max_length=80)


def _conversation(pid: str, cid: str) -> str:
    cid = _valid_training_id(cid, "conversation id")
    if projects_conversations.get_conversation(pid, cid) is None:
        raise HTTPException(status_code=404,
                            detail=f"unknown conversation {cid}")
    return cid


@app.get("/api/projects/{pid}/conversations")
def api_project_conversations(pid: str):
    pid = _project(pid)
    return {"conversations": projects_conversations.list_conversations(pid)}


@app.post("/api/projects/{pid}/conversations", status_code=201)
def api_project_conversation_create(pid: str, req: ConversationCreate):
    pid = _project(pid)
    ok, payload = projects_conversations.create_conversation(
        pid, title=req.title, description=req.description, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/projects/{pid}/conversations/{cid}")
def api_project_conversation(pid: str, cid: str):
    pid = _project(pid)
    cid = _conversation(pid, cid)
    # reading reconciles: pending outcomes settle, restarts surface honestly
    projects_conversations.reconcile(pid, cid)
    return {"conversation": projects_conversations.get_conversation(pid, cid),
            "messages": projects_conversations.list_messages(pid, cid)}


@app.patch("/api/projects/{pid}/conversations/{cid}")
def api_project_conversation_patch(pid: str, cid: str, req: ConversationPatch):
    pid = _project(pid)
    cid = _conversation(pid, cid)
    ok, payload = projects_conversations.update_conversation(
        pid, cid, title=req.title, description=req.description,
        archived=req.archived, reason=req.reason, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/projects/{pid}/conversations/{cid}/messages",
          status_code=202)
def api_project_conversation_send(pid: str, cid: str,
                                  req: ConversationMessage):
    pid = _project(pid)
    cid = _conversation(pid, cid)
    ok, payload = projects_conversations.send_message(
        pid, cid, prompt=req.prompt, mode=req.mode, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/projects/{pid}/conversations/{cid}/messages/{mid}/pin")
def api_project_message_pin(pid: str, cid: str, mid: str, req: MessagePin):
    pid = _project(pid)
    cid = _conversation(pid, cid)
    ok, payload = projects_conversations.set_pinned(
        pid, cid, _valid_training_id(mid, "message id"),
        pinned=req.pinned, by=req.by)
    if not ok:
        raise _refused(payload, status=404)
    return payload


@app.get("/api/projects/{pid}/conversations/{cid}/export")
def api_project_conversation_export(pid: str, cid: str,
                                    format: str = "json"):
    pid = _project(pid)
    cid = _conversation(pid, cid)
    ok, payload = projects_conversations.export_conversation(
        pid, cid, fmt=format)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/projects/{pid}/search/index")
def api_project_search_index(pid: str, req: SearchBuild):
    pid = _project(pid)
    ok, payload = projects_search.build_index(pid, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/projects/{pid}/search")
def api_project_search(pid: str, q: str, limit: int = 10):
    pid = _project(pid)
    ok, payload = projects_search.search(pid, q, limit=limit)
    if not ok:
        raise _refused(payload)
    return payload


@app.post("/api/projects/{pid}/search/attach")
def api_project_search_attach(pid: str, req: SearchAttach):
    pid = _project(pid)
    ok, payload = projects_search.attach_results(pid, req.results, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/projects/{pid}/search/semantic/backends")
def api_project_semantic_backends(pid: str):
    pid = _project(pid)
    return {"backends": projects_semantic.availability_all()}


@app.post("/api/projects/{pid}/search/vector-index")
def api_project_vector_index(pid: str, req: VectorBuild):
    pid = _project(pid)
    ok, payload = projects_semantic.build_vector_index(
        pid, backend_id=req.backend, by=req.by)
    if not ok:
        raise _refused(payload)
    return payload


@app.get("/api/projects/{pid}/search/semantic")
def api_project_semantic_search(pid: str, q: str, limit: int = 10,
                                backend: str = "fake-hash@1"):
    pid = _project(pid)
    ok, payload = projects_semantic.semantic_search(
        pid, q, limit=limit, backend_id=backend)
    if not ok:
        raise _refused(payload)
    return payload


# A restarted Control Center re-establishes the truth about any training job
# it was supervising: reattach to live trainers, mark the rest honestly.
# Runs once at server import; per-job outcomes land on the jobs themselves.
try:
    training_jobs.reconcile()
except Exception:
    pass  # reconciliation problems surface per-job, never block startup


# ---------------------------------------------------------------------------
# Static frontend (mounted last so /api keeps priority)
# ---------------------------------------------------------------------------

@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/", StaticFiles(directory=str(STATIC_DIR)), name="static")


def main() -> int:
    import uvicorn

    server_cfg = cc_config.CONFIG.get("server", {})
    host = server_cfg.get("host", "127.0.0.1")
    port = int(server_cfg.get("port", 8787))
    if host not in ("127.0.0.1", "localhost"):
        print(f"[control-center] WARNING: binding to {host} exposes the API beyond this machine.")
        print("[control-center] Keep Windows Firewall scoped to 127.0.0.1/24. See README security notes.")
    # Loud, never silent: report the effective run root, and warn — without
    # guessing which configuration produced it — when that resolved root is
    # inside the OS temporary directory (deliberate isolated test or leaked
    # override alike). The warning reports state; it does not repair it.
    runs_dir = cc_config.RUNS_DIR.resolve()
    if cc_config.runs_root_is_in_os_temp(runs_dir):
        print(f"[control-center] WARNING: resolved Control Center run root is inside the OS temporary directory: {runs_dir}")
        print("[control-center] This instance will NOT see or write production run history.")
    else:
        print(f"[control-center] runs_dir: {runs_dir}")
    print(f"[control-center] {cc_config.APP_NAME} v{cc_config.APP_VERSION}")
    print(f"[control-center] http://{'127.0.0.1' if host == '0.0.0.0' else host}:{port}/")
    # Request.client is an authority boundary for MCP administration. Do not
    # let FORWARDED_ALLOW_IPS or forwarded headers replace the socket peer.
    uvicorn.run(app, host=host, port=port, log_level="info", proxy_headers=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
