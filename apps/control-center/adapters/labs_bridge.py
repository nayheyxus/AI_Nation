"""AI NATION Labs R0 - Control Center same-origin module bridge.

The four Labs R0 standalone modules (Nation Scout, Model Forge, RE Lab,
War Room) run on X1 bound to 127.0.0.1 only. A browser elsewhere on the LAN
cannot - and must not - reach them. This adapter lets browser-hosted Labs
pages use them through the Control Center's own origin:

    browser --same-origin--> /api/labs/r0/<module>/...   (this router)
            --fixed loopback--> http://127.0.0.1:<fixed port>/<fixed path>

Boundaries (all enforced here, all covered by tests/test_labs_bridge.py):

  * Upstream destinations are the four constants in UPSTREAMS. They are not
    read from config, environment, query, header or body; no browser input
    can name a host, port, URL or upstream path.
  * Every route is one explicit (method, Control Center path) mapped to one
    explicit (method, upstream path) in ROUTES. There is no catch-all
    forwarding, no /proxy?url=, /fetch, /exec, /request, no RPC and no shell.
    Anything else under /api/labs/r0 is answered 404 LABS_ROUTE_UNKNOWN
    without contacting any module.
  * Path identifiers, the one permitted query parameter (War Room ?branch=)
    and every request body are validated against bounded schemas
    (extra="forbid"); any other query parameter is refused.
  * Only operations each module already exposes are bridged, never widened:
      Scout   - read + create / start / cancel investigations
      Forge   - project + job operations; the module's own authority seam
                (FIXTURE vs REQUIRES_APPROVAL) decides, the bridge never grants
      RE Lab  - TIER 0 read-only static capabilities only (TIER 1/2/3 are
                refused here before the module is contacted)
      War Room- game / replay / actor-view. Actor routes call only the
                module's server-filtered actor view for WEST / EAST /
                MERIDIANA; GM/full truth (GM view, GM timeline, after-action
                with all decisions) exists only under explicit /gm/ routes.
                Actor provider specs (http-openai baseUrl) are refused, so
                only the module's scripted actors can be created.
  * Truth: upstream status codes and JSON bodies are passed through
    unchanged (X-AI-Nation-Labs-Origin: upstream). Bridge-side failures are
    explicit and distinct (X-AI-Nation-Labs-Origin: bridge):
      LABS_MODULE_ABSENT       503  nothing listening on the fixed port
      LABS_MODULE_UNREACHABLE  502  connection failed / dropped
      LABS_MODULE_TIMEOUT      504  bounded timeout elapsed
      LABS_INVALID_REQUEST     422  bad id / query / body
      LABS_ROUTE_UNKNOWN       404  not a bridged route
    There is no fixture fallback and no fake OK.
  * Transport: no proxies (HTTP(S)_PROXY ignored), redirects refused (never
    followed), bounded request and response sizes, no browser headers or
    cookies forwarded. Mutating routes require Content-Type
    application/json so a cross-site "simple" form POST cannot trigger them.
"""
from __future__ import annotations

import http.client
import json
import re
import socket
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, Callable, Literal, Mapping, Optional

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.concurrency import run_in_threadpool

PREFIX = "/api/labs/r0"

# Fixed, server-side, loopback-only. Immutable at runtime.
UPSTREAMS: Mapping[str, str] = MappingProxyType({
    "scout": "http://127.0.0.1:8321",
    "forge": "http://127.0.0.1:8810",
    "re-lab": "http://127.0.0.1:8811",
    "war-room": "http://127.0.0.1:8812",
})
MODULE_IDS: Mapping[str, str] = MappingProxyType({
    "scout": "nation-scout",
    "forge": "model-forge",
    "re-lab": "re-lab",
    "war-room": "war-room",
})

READ_TIMEOUT_S = 5.0
WRITE_TIMEOUT_S = 10.0
LONG_WRITE_TIMEOUT_S = 30.0   # Forge /start runs the fixture pipeline synchronously
STATUS_TIMEOUT_S = 2.5
MAX_REQUEST_BYTES = 64 * 1024
MAX_RESPONSE_BYTES = 4 * 1024 * 1024

ORIGIN_HEADER = "X-AI-Nation-Labs-Origin"
MODULE_HEADER = "X-AI-Nation-Labs-Module"
UPSTREAM_STATUS_HEADER = "X-AI-Nation-Labs-Upstream-Status"

ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
ACTOR_RE = re.compile(r"^[A-Za-z]{1,16}$")
PARAM_RULES: Mapping[str, re.Pattern] = MappingProxyType({"actor": ACTOR_RE})

# RE Lab capabilities that are TIER 0 (read-only static) in re_lab/router.py at
# the pinned module commit. Anything else is refused before the module is
# contacted (the module dispatches to its provider before routing refusal).
RE_LAB_TIER0 = frozenset({
    "target_inventory", "function_listing", "metadata_read",
    "xref_lookup", "call_graph", "decompile_function",
    "dataflow_query", "compare_builds", "evidence_digest",
    "managed_artifact_overview", "managed_member_inventory",
    "managed_member_detail", "managed_native_boundaries",
})
WAR_ROOM_NON_GM_ACTORS = frozenset({"WEST", "EAST", "MERIDIANA"})

ABSENT, UNREACHABLE, TIMEOUT, TOO_LARGE = "ABSENT", "UNREACHABLE", "TIMEOUT", "TOO_LARGE"


# ---------------------------------------------------------------------------
# Bounded request bodies (extra fields are refused)
# ---------------------------------------------------------------------------

_SAFE_ID = r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"
_UPPER_TOKEN = r"^[A-Z][A-Z0-9_]{0,63}$"


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=False)


class ScoutInvestigationCreate(_Body):
    query_class: str = Field(min_length=1, max_length=64, pattern=_UPPER_TOKEN)
    subject: str = Field(min_length=1, max_length=256)


class ForgeProjectCreate(_Body):
    # All four are bound as SQLite parameters by the module; an omitted one is
    # a module-side 500, so the bridge requires them up front.
    name: str = Field(min_length=1, max_length=200)
    goal: str = Field(min_length=1, max_length=2000)
    modality: str = Field(min_length=1, max_length=64)
    base_model_intent: str = Field(min_length=1, max_length=256)
    metadata: Optional[dict[str, Any]] = None


class ForgeJobCreate(_Body):
    project_id: str = Field(pattern=_SAFE_ID)
    recipe_id: str = Field(pattern=_SAFE_ID)
    # Forwarded unchanged: the module's authority seam decides (only FIXTURE
    # runs; anything else becomes REQUIRES_APPROVAL). The bridge never grants.
    authority: Optional[str] = Field(default=None, max_length=64, pattern=_UPPER_TOKEN)
    params: Optional[dict[str, Any]] = None


class ForgeJobAuthority(_Body):
    authority: Optional[str] = Field(default=None, max_length=64, pattern=_UPPER_TOKEN)


class ReTargetAdmit(_Body):
    display_name: str = Field(min_length=1, max_length=200)
    # Managed static analysis rereads this local path and verifies SHA-256/size.
    path_ref: str = Field(min_length=1, max_length=512)
    sha256: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9:]+$")
    size: int = Field(ge=0, le=2**40)
    artifact_type: Optional[str] = Field(default=None, max_length=64)
    architecture: Optional[str] = Field(default=None, max_length=64)
    platform: Optional[str] = Field(default=None, max_length=64)
    fixture_key: Optional[str] = Field(default=None, max_length=128)


class ReHardwareAdmit(_Body):
    registration_id: str = Field(pattern=r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
    display_name: str = Field(min_length=1, max_length=200)
    manufacturer: str = Field(default='UNKNOWN', min_length=1, max_length=200)
    model: str = Field(default='UNKNOWN', min_length=1, max_length=200)
    board_revision: str = Field(default='UNKNOWN', min_length=1, max_length=200)


class ReInvestigationCreate(_Body):
    target_id: str = Field(pattern=_SAFE_ID)
    question: str = Field(min_length=1, max_length=2000)
    goal: Optional[str] = Field(default=None, max_length=2000)


class RePhase(_Body):
    phase: str = Field(min_length=1, max_length=32, pattern=_UPPER_TOKEN)


class ReRouteArgs(_Body):
    member: Optional[str] = Field(default=None, min_length=1, max_length=256)
    symbol: Optional[str] = Field(default=None, max_length=256)
    function: Optional[str] = Field(default=None, max_length=256)
    variable: Optional[str] = Field(default=None, max_length=256)
    base_id: Optional[str] = Field(default=None, pattern=_SAFE_ID)
    other_id: Optional[str] = Field(default=None, pattern=_SAFE_ID)


class ReRoute(_Body):
    capability: str = Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9_]{0,63}$")
    args: ReRouteArgs = Field(default_factory=ReRouteArgs)


class ReClaim(_Body):
    claim: str = Field(min_length=1, max_length=2000)
    evidence_ids: list[str] = Field(default_factory=list, max_length=200)


class ReConclusion(_Body):
    claims: list[ReClaim] = Field(max_length=50)


class ReComparison(_Body):
    base_target_id: str = Field(pattern=_SAFE_ID)
    other_target_id: str = Field(pattern=_SAFE_ID)


class ReReconstruction(_Body):
    claim: str = Field(min_length=1, max_length=2000)
    required_evidence: list[str] = Field(default_factory=list, max_length=200)


class ReFindingProposal(_Body):
    investigation_id: str = Field(pattern=_SAFE_ID)
    title: str = Field(min_length=1, max_length=200)
    summary: str = Field(min_length=1, max_length=4000)
    classification: str = Field(min_length=1, max_length=64)
    severity: str = Field(min_length=1, max_length=64)
    evidence_refs: list[str] = Field(min_length=1, max_length=200)
    limitation_refs: list[str] = Field(default_factory=list, max_length=200)


class WarGameCreate(_Body):
    # No "actors" field: provider specs (e.g. http-openai baseUrl) would give
    # the module an outbound network target. Scripted actors only in R0.
    scenario: Literal["project_meridiana"] = "project_meridiana"
    seed: Optional[int] = Field(default=None, ge=0, le=2**31 - 1)


class WarInject(_Body):
    text: str = Field(min_length=1, max_length=2000)
    visibility: str = Field(min_length=1, max_length=32, pattern=_UPPER_TOKEN)
    recipients: list[str] = Field(default_factory=list, max_length=8)
    branch: Optional[str] = Field(default=None, pattern=_SAFE_ID)
    player_id: Optional[str] = Field(default=None, pattern=_SAFE_ID)


class WarAdvance(_Body):
    branch: Optional[str] = Field(default=None, pattern=_SAFE_ID)
    mode: Literal["phase", "turn"] = "phase"


class WarFork(_Body):
    branch: Optional[str] = Field(default=None, pattern=_SAFE_ID)
    turn: int = Field(ge=0, le=10_000)


def _re_route_forward(m: ReRoute) -> dict[str, Any]:
    return {"capability": m.capability, "args": m.args.model_dump(exclude_none=True)}


# ---------------------------------------------------------------------------
# Route matrix
# ---------------------------------------------------------------------------

Guard = Callable[[dict[str, str], Optional[BaseModel]], Optional[tuple[int, str, str]]]


def _guard_re_lab_tier0(params: dict[str, str], body: Optional[BaseModel]):
    cap = getattr(body, "capability", None)
    if cap not in RE_LAB_TIER0:
        return 403, "LABS_CAPABILITY_NOT_TIER0", (
            f"capability {cap!r} is not a TIER 0 read-only static RE Lab capability; "
            "only TIER 0 is bridged in R0")
    args = body.args.model_dump(exclude_none=True)
    if cap.startswith("managed_"):
        expected = {"member"} if cap == "managed_member_detail" else set()
        if set(args) != expected or ("member" in expected and not args["member"].strip()):
            return 422, "LABS_INVALID_REQUEST", "managed detail requires only member; other managed operations take no arguments"
    elif "member" in args:
        return 422, "LABS_INVALID_REQUEST", "member is only accepted for managed_member_detail"
    return None


def _guard_war_room_actor(params: dict[str, str], body: Optional[BaseModel]):
    actor = params.get("actor", "").upper()
    if actor == "GM":
        return 403, "LABS_GM_TRUTH_NOT_ON_ACTOR_ROUTE", (
            "the GM view is full truth; it is not served on an actor route")
    if actor not in WAR_ROOM_NON_GM_ACTORS:
        return 422, "LABS_INVALID_REQUEST", "actor must be WEST, EAST or MERIDIANA"
    params["actor"] = actor
    return None


@dataclass(frozen=True)
class LabsRoute:
    module: str
    method: Literal["GET", "POST"]
    path: str                      # below PREFIX, e.g. /scout/investigations/{investigation_id}
    upstream: str                  # fixed upstream path template on UPSTREAMS[module]
    action: str
    body: Optional[type[_Body]] = None
    upstream_query: tuple[tuple[str, str], ...] = ()   # fixed server-side query
    branch_query: bool = False     # forwards the validated ?branch= only
    kind: Literal["json", "text"] = "json"
    timeout: float = READ_TIMEOUT_S
    guard: Optional[Guard] = None
    forward: Optional[Callable[[Any], dict[str, Any]]] = None
    gm_truth: bool = False


R = LabsRoute
W, LW = WRITE_TIMEOUT_S, LONG_WRITE_TIMEOUT_S

ROUTES: tuple[LabsRoute, ...] = (
    # --- Nation Scout (fixture/offline providers are module configuration) ---
    R("scout", "GET", "/scout/health", "/health", "health"),
    R("scout", "GET", "/scout/capabilities", "/capabilities", "capabilities"),
    R("scout", "GET", "/scout/investigations", "/investigations", "investigations.list"),
    R("scout", "POST", "/scout/investigations", "/investigations", "investigations.create",
      body=ScoutInvestigationCreate, timeout=W),
    R("scout", "GET", "/scout/investigations/{investigation_id}", "/investigations/{investigation_id}",
      "investigations.read"),
    R("scout", "POST", "/scout/investigations/{investigation_id}/start",
      "/investigations/{investigation_id}/start", "investigations.start", timeout=W),
    R("scout", "POST", "/scout/investigations/{investigation_id}/cancel",
      "/investigations/{investigation_id}/cancel", "investigations.cancel", timeout=W),
    R("scout", "GET", "/scout/investigations/{investigation_id}/evidence",
      "/investigations/{investigation_id}/evidence", "evidence.read"),
    R("scout", "GET", "/scout/investigations/{investigation_id}/graph",
      "/investigations/{investigation_id}/graph", "graph.read"),
    R("scout", "GET", "/scout/investigations/{investigation_id}/summary",
      "/investigations/{investigation_id}/summary", "summary.read"),
    R("scout", "GET", "/scout/investigations/{investigation_id}/report",
      "/investigations/{investigation_id}/report", "report.read", kind="text"),

    # --- Model Forge (module authority seam decides; bridge never grants) ---
    R("forge", "GET", "/forge/health", "/health", "health"),
    R("forge", "GET", "/forge/capabilities", "/capabilities", "capabilities"),
    R("forge", "GET", "/forge/projects", "/projects", "projects.list"),
    R("forge", "POST", "/forge/projects", "/projects", "projects.create",
      body=ForgeProjectCreate, timeout=W),
    R("forge", "GET", "/forge/projects/{project_id}", "/projects/{project_id}", "projects.read"),
    R("forge", "GET", "/forge/recipes", "/recipes", "recipes.list"),
    R("forge", "GET", "/forge/recipes/{recipe_id}", "/recipes/{recipe_id}", "recipes.read"),
    R("forge", "GET", "/forge/datasets", "/datasets", "datasets.list"),
    R("forge", "GET", "/forge/datasets/{dataset_id}", "/datasets/{dataset_id}", "datasets.read"),
    R("forge", "GET", "/forge/jobs", "/jobs", "jobs.list"),
    R("forge", "POST", "/forge/jobs", "/jobs", "jobs.create", body=ForgeJobCreate, timeout=W),
    R("forge", "GET", "/forge/jobs/{job_id}", "/jobs/{job_id}", "jobs.read"),
    R("forge", "POST", "/forge/jobs/{job_id}/start", "/jobs/{job_id}/start", "jobs.start",
      body=ForgeJobAuthority, timeout=LW),
    R("forge", "POST", "/forge/jobs/{job_id}/cancel", "/jobs/{job_id}/cancel", "jobs.cancel",
      body=ForgeJobAuthority, timeout=W),
    R("forge", "GET", "/forge/jobs/{job_id}/artifacts", "/jobs/{job_id}/artifacts", "jobs.artifacts"),
    R("forge", "GET", "/forge/jobs/{job_id}/provenance", "/jobs/{job_id}/provenance", "jobs.provenance"),
    R("forge", "GET", "/forge/jobs/{job_id}/evaluation", "/jobs/{job_id}/evaluation", "jobs.evaluation"),
    R("forge", "GET", "/forge/models/{model_id}/manifest", "/models/{model_id}/manifest", "models.manifest"),
    R("forge", "GET", "/forge/approvals", "/approvals", "approvals.list"),
    # R0.1 bounded real worker: read-only pin + availability, and project-admitted
    # artifacts. No execution route is bridged; the browser can never start a real
    # worker job or name an executable/path/argv.
    R("forge", "GET", "/forge/real-worker", "/real-worker", "real_worker.read"),
    R("forge", "GET", "/forge/projects/{project_id}/artifacts", "/projects/{project_id}/artifacts",
      "projects.artifacts"),

    # --- RE Lab (TIER 0 only) ---
    R("re-lab", "GET", "/re-lab/health", "/health", "health"),
    R("re-lab", "GET", "/re-lab/capabilities", "/capabilities", "capabilities"),
    R("re-lab", "GET", "/re-lab/targets", "/targets", "targets.list"),
    R("re-lab", "POST", "/re-lab/targets/hardware", "/targets/hardware", "targets.hardware.admit", body=ReHardwareAdmit, timeout=W),
    R("re-lab", "POST", "/re-lab/targets", "/targets", "targets.admit", body=ReTargetAdmit, timeout=W),
    R("re-lab", "GET", "/re-lab/targets/{target_id}", "/targets/{target_id}", "targets.read"),
    R("re-lab", "GET", "/re-lab/investigations", "/investigations", "investigations.list"),
    R("re-lab", "POST", "/re-lab/investigations", "/investigations", "investigations.create",
      body=ReInvestigationCreate, timeout=W),
    R("re-lab", "GET", "/re-lab/investigations/{investigation_id}", "/investigations/{investigation_id}",
      "investigations.read"),
    R("re-lab", "POST", "/re-lab/investigations/{investigation_id}/phase",
      "/investigations/{investigation_id}/phase", "investigations.phase", body=RePhase, timeout=W),
    R("re-lab", "POST", "/re-lab/investigations/{investigation_id}/route",
      "/investigations/{investigation_id}/route", "investigations.route_tier0", body=ReRoute,
      timeout=LW, guard=_guard_re_lab_tier0, forward=_re_route_forward),
    R("re-lab", "GET", "/re-lab/investigations/{investigation_id}/evidence",
      "/investigations/{investigation_id}/evidence", "evidence.read"),
    R("re-lab", "GET", "/re-lab/investigations/{investigation_id}/unknowns",
      "/investigations/{investigation_id}/unknowns", "unknowns.read"),
    R("re-lab", "POST", "/re-lab/investigations/{investigation_id}/conclusion",
      "/investigations/{investigation_id}/conclusion", "investigations.conclusion",
      body=ReConclusion, timeout=W),
    R("re-lab", "POST", "/re-lab/comparisons", "/comparisons", "comparisons.create",
      body=ReComparison, timeout=W),
    R("re-lab", "GET", "/re-lab/comparisons", "/comparisons", "comparisons.list"),
    R("re-lab", "GET", "/re-lab/comparisons/{comparison_id}", "/comparisons/{comparison_id}",
      "comparisons.read"),
    # R0.2 PATCH DELTA: fixed bounded reads only. No query language, no
    # provider invocation, no Tier widening (DYNAMIC stays DISABLED_R0).
    R("re-lab", "GET", "/re-lab/comparisons/{comparison_id}/deltas",
      "/comparisons/{comparison_id}/deltas", "comparisons.deltas"),
    R("re-lab", "GET", "/re-lab/comparisons/{comparison_id}/deltas/{item_id}",
      "/comparisons/{comparison_id}/deltas/{item_id}", "comparisons.delta_item"),
    # R0.2 PATCH DELTA review correction: exact Evidence-by-ID read so PATCH
    # DELTA citations (comparison Evidence has investigation_id=None) resolve
    # to the exact cited record. Fixed path; no generic Evidence query.
    R("re-lab", "GET", "/re-lab/evidence/{evidence_id}", "/evidence/{evidence_id}",
      "evidence.read_by_id"),
    R("re-lab", "POST", "/re-lab/reconstructions", "/reconstructions", "reconstructions.create",
      body=ReReconstruction, timeout=W),
    R("re-lab", "GET", "/re-lab/reconstructions/{reconstruction_id}",
      "/reconstructions/{reconstruction_id}", "reconstructions.read"),
    # Finding Registry: fixed proposal/read routes only. No confirmation authority is bridged.
    R("re-lab", "GET", "/re-lab/findings", "/findings", "findings.list"),
    R("re-lab", "POST", "/re-lab/findings", "/findings", "findings.propose",
      body=ReFindingProposal, timeout=W),
    R("re-lab", "GET", "/re-lab/findings/confirmed", "/findings/confirmed", "findings.confirmed"),
    R("re-lab", "GET", "/re-lab/findings/pattern-seeds", "/findings/pattern-seeds", "findings.pattern_seeds"),
    R("re-lab", "GET", "/re-lab/findings/{finding_id}", "/findings/{finding_id}", "findings.read"),
    R("re-lab", "GET", "/re-lab/investigations/{investigation_id}/findings",
      "/investigations/{investigation_id}/findings", "findings.by_investigation"),
    R("re-lab", "GET", "/re-lab/targets/{target_id}/findings",
      "/targets/{target_id}/findings", "findings.by_target"),

    # --- War Room (scripted actors; actor visibility server-filtered) ---
    R("war-room", "GET", "/war-room/health", "/health", "health"),
    R("war-room", "POST", "/war-room/games", "/games", "games.create", body=WarGameCreate, timeout=W),
    R("war-room", "GET", "/war-room/games/{game_id}", "/games/{game_id}", "games.read"),
    R("war-room", "POST", "/war-room/games/{game_id}/start", "/games/{game_id}/start", "games.start",
      timeout=W),
    R("war-room", "GET", "/war-room/games/{game_id}/state", "/games/{game_id}/state", "games.public_state",
      branch_query=True),
    R("war-room", "GET", "/war-room/games/{game_id}/actors/{actor}/view",
      "/games/{game_id}/actors/{actor}/view", "actors.view", branch_query=True,
      guard=_guard_war_room_actor),
    R("war-room", "GET", "/war-room/games/{game_id}/timeline", "/games/{game_id}/timeline",
      "timeline.public", upstream_query=(("visibility", "public"),), branch_query=True),
    R("war-room", "POST", "/war-room/games/{game_id}/inject", "/games/{game_id}/inject", "games.inject",
      body=WarInject, timeout=W),
    R("war-room", "POST", "/war-room/games/{game_id}/advance", "/games/{game_id}/advance", "games.advance",
      body=WarAdvance, timeout=LW),
    R("war-room", "POST", "/war-room/games/{game_id}/fork", "/games/{game_id}/fork", "replay.fork",
      body=WarFork, timeout=W),
    R("war-room", "GET", "/war-room/games/{game_id}/gm/view", "/games/{game_id}/actors/GM/view",
      "gm.view", branch_query=True, gm_truth=True),
    R("war-room", "GET", "/war-room/games/{game_id}/gm/timeline", "/games/{game_id}/timeline",
      "gm.timeline", upstream_query=(("visibility", "gm"),), branch_query=True, gm_truth=True),
    R("war-room", "GET", "/war-room/games/{game_id}/gm/after-action", "/games/{game_id}/after-action",
      "gm.after_action", branch_query=True, gm_truth=True),
)
del R


def route_matrix() -> list[dict[str, Any]]:
    """Browser-safe description of the bridge (no upstream host/port/URL)."""
    return [{"module": r.module, "method": r.method, "path": PREFIX + r.path, "action": r.action,
             "gm_truth": r.gm_truth} for r in ROUTES]


# ---------------------------------------------------------------------------
# Transport (loopback, no proxy, no redirect, bounded)
# ---------------------------------------------------------------------------

@dataclass
class Upstream:
    status: int = 0
    content_type: str = ""
    data: bytes = b""
    failure: Optional[str] = None
    detail: str = ""


class _RefuseRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        return None  # never follow: urllib then raises HTTPError(3xx)


_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _RefuseRedirect())


def _read_bounded(fp) -> bytes:
    if fp is None:
        return b""
    data = fp.read(MAX_RESPONSE_BYTES + 1)
    if len(data) > MAX_RESPONSE_BYTES:
        raise OverflowError("upstream response exceeds bridge bound")
    return data


def _failure(exc: BaseException) -> Upstream:
    reason = exc.reason if isinstance(exc, urllib.error.URLError) else exc
    text = f"{type(reason).__name__}: {reason}"[:300]
    if isinstance(reason, ConnectionRefusedError):
        return Upstream(failure=ABSENT, detail=text)
    if isinstance(reason, (socket.timeout, TimeoutError)):
        return Upstream(failure=TIMEOUT, detail=text)
    if isinstance(reason, OverflowError):
        return Upstream(failure=TOO_LARGE, detail=text)
    return Upstream(failure=UNREACHABLE, detail=text)


def default_transport(method: str, url: str, body: Optional[bytes], timeout: float) -> Upstream:
    headers = {"Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        resp = _OPENER.open(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        try:
            data = _read_bounded(e.fp)
        except (OverflowError, OSError, http.client.HTTPException) as exc:
            return _failure(exc)
        ctype = e.headers.get("Content-Type", "") if e.headers is not None else ""
        return Upstream(status=int(e.code), content_type=ctype, data=data)
    except (urllib.error.URLError, OSError, http.client.HTTPException, ValueError) as exc:
        return _failure(exc)
    try:
        with resp:
            data = _read_bounded(resp)
            return Upstream(status=int(resp.status), content_type=resp.headers.get("Content-Type", ""),
                            data=data)
    except (OverflowError, OSError, http.client.HTTPException) as exc:
        return _failure(exc)


Transport = Callable[[str, str, Optional[bytes], float], Upstream]


# ---------------------------------------------------------------------------
# Bridge
# ---------------------------------------------------------------------------

def _headers(origin: str, module: Optional[str], upstream_status: Optional[int] = None) -> dict[str, str]:
    h = {ORIGIN_HEADER: origin, "Cache-Control": "no-store"}
    if module:
        h[MODULE_HEADER] = module
    if upstream_status is not None:
        h[UPSTREAM_STATUS_HEADER] = str(upstream_status)
    return h


def bridge_error(status: int, code: str, module: Optional[str], detail: Any) -> JSONResponse:
    return JSONResponse(status_code=status, headers=_headers("bridge", module), content={
        "ok": False, "origin": "bridge", "code": code, "module": module, "detail": detail})


_FAILURE_MAP = {
    ABSENT: (503, "LABS_MODULE_ABSENT", "nothing is listening on the module's fixed loopback port"),
    UNREACHABLE: (502, "LABS_MODULE_UNREACHABLE", "the module connection failed or was dropped"),
    TIMEOUT: (504, "LABS_MODULE_TIMEOUT", "the module did not answer within the bridge timeout"),
    TOO_LARGE: (502, "LABS_UPSTREAM_TOO_LARGE", "the module response exceeds the bridge bound"),
}


class LabsBridge:
    """Bounded same-origin bridge.

    ``upstreams``/``timeout_cap``/``transport`` exist for in-process tests only
    (stub modules on ephemeral loopback ports). default_router() always uses
    the fixed UPSTREAMS constants; nothing request-derived can change them.
    """

    def __init__(self, upstreams: Optional[Mapping[str, str]] = None,
                 transport: Optional[Transport] = None, timeout_cap: Optional[float] = None):
        ups = dict(UPSTREAMS if upstreams is None else upstreams)
        if set(ups) != set(UPSTREAMS):
            raise ValueError("labs bridge upstreams must name exactly the four Labs modules")
        for name, base in ups.items():
            parsed = urllib.parse.urlsplit(base)
            if parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or parsed.path not in ("", "/") \
                    or parsed.query or parsed.fragment or parsed.username or parsed.password:
                raise ValueError(f"labs upstream for {name} must be http://127.0.0.1:<port>")
        self.upstreams: Mapping[str, str] = MappingProxyType({k: v.rstrip("/") for k, v in ups.items()})
        self.transport: Transport = transport or default_transport
        self.timeout_cap = timeout_cap

    # -- helpers ----------------------------------------------------------

    def _timeout(self, t: float) -> float:
        return min(t, self.timeout_cap) if self.timeout_cap else t

    def upstream_url(self, route: LabsRoute, params: Mapping[str, str], branch: Optional[str]) -> str:
        path = route.upstream.format(**{k: urllib.parse.quote(v, safe="") for k, v in params.items()})
        query = list(route.upstream_query)
        if branch is not None:
            query.append(("branch", branch))
        url = self.upstreams[route.module] + path
        return url + ("?" + urllib.parse.urlencode(query) if query else "")

    def _respond(self, route: LabsRoute, up: Upstream):
        module = route.module
        if up.failure:
            status, code, detail = _FAILURE_MAP[up.failure]
            return bridge_error(status, code, module, f"{detail} ({up.detail})")
        if 300 <= up.status < 400:
            return bridge_error(502, "LABS_UPSTREAM_REDIRECT_REFUSED", module,
                                f"module answered HTTP {up.status}; redirects are never followed")
        if not 200 <= up.status < 600:
            return bridge_error(502, "LABS_UPSTREAM_BAD_RESPONSE", module, f"unexpected HTTP {up.status}")
        headers = _headers("upstream", module, up.status)
        text = up.data.decode("utf-8", errors="replace")
        ctype = (up.content_type or "").lower()
        if route.kind == "text" and up.status < 300:
            if ctype.startswith("text/plain"):
                return PlainTextResponse(text, status_code=up.status, headers=headers)
            return bridge_error(502, "LABS_UPSTREAM_BAD_RESPONSE", module,
                                f"expected text/plain from module, got {ctype or 'no content type'}")
        try:
            payload = json.loads(text) if text.strip() else None
        except json.JSONDecodeError:
            payload = None
            parsed = False
        else:
            parsed = payload is not None
        if parsed:
            return JSONResponse(status_code=up.status, content=payload, headers=headers)
        if up.status >= 400:
            # Status preserved; body was not JSON, so it is carried as detail text.
            return JSONResponse(status_code=up.status, headers=headers, content={
                "ok": False, "origin": "upstream", "code": "LABS_UPSTREAM_NON_JSON_ERROR",
                "module": module, "upstream_status": up.status, "detail": text[:500]})
        return bridge_error(502, "LABS_UPSTREAM_BAD_RESPONSE", module,
                            f"module answered HTTP {up.status} without a JSON body")

    # -- request handling -------------------------------------------------

    async def handle(self, route: LabsRoute, request: Request):
        module = route.module
        params: dict[str, str] = {}
        for name, value in request.path_params.items():
            rule = PARAM_RULES.get(name, ID_RE)
            if not isinstance(value, str) or not rule.fullmatch(value):
                return bridge_error(422, "LABS_INVALID_REQUEST", module, f"invalid path parameter {name}")
            params[name] = value

        branch = None
        for key in request.query_params.keys():
            if not (route.branch_query and key == "branch"):
                return bridge_error(422, "LABS_INVALID_REQUEST", module,
                                    f"query parameter {key!r} is not accepted on this route")
        if route.branch_query and "branch" in request.query_params:
            values = request.query_params.getlist("branch")
            if len(values) != 1 or not ID_RE.fullmatch(values[0]):
                return bridge_error(422, "LABS_INVALID_REQUEST", module, "invalid branch")
            branch = values[0]

        model: Optional[BaseModel] = None
        payload: Optional[bytes] = None
        if route.method == "POST":
            ctype = request.headers.get("content-type", "").split(";")[0].strip().lower()
            if ctype != "application/json":
                return bridge_error(415, "LABS_UNSUPPORTED_MEDIA_TYPE", module,
                                    "mutating Labs routes require Content-Type: application/json")
            declared = request.headers.get("content-length")
            if declared is not None and (not declared.isdigit() or int(declared) > MAX_REQUEST_BYTES):
                return bridge_error(413, "LABS_REQUEST_TOO_LARGE", module, "request body exceeds bridge bound")
            raw = b""
            async for chunk in request.stream():
                raw += chunk
                if len(raw) > MAX_REQUEST_BYTES:
                    return bridge_error(413, "LABS_REQUEST_TOO_LARGE", module, "request body exceeds bridge bound")
            try:
                obj = json.loads(raw.decode("utf-8")) if raw.strip() else {}
            except (UnicodeDecodeError, json.JSONDecodeError):
                return bridge_error(422, "LABS_INVALID_REQUEST", module, "request body is not valid JSON")
            if not isinstance(obj, dict):
                return bridge_error(422, "LABS_INVALID_REQUEST", module, "request body must be a JSON object")
            if route.body is None:
                if obj:
                    return bridge_error(422, "LABS_INVALID_REQUEST", module, "this route takes no request body")
            else:
                try:
                    model = route.body.model_validate(obj)
                except ValidationError as exc:
                    errors = [{"loc": list(e.get("loc", ())), "msg": str(e.get("msg", ""))[:200]}
                              for e in exc.errors()[:20]]
                    return bridge_error(422, "LABS_INVALID_REQUEST", module, errors)
                forward = route.forward(model) if route.forward else model.model_dump(exclude_none=True)
                payload = json.dumps(forward).encode("utf-8")

        if route.guard is not None:
            refused = route.guard(params, model)
            if refused is not None:
                status, code, detail = refused
                return bridge_error(status, code, module, detail)

        url = self.upstream_url(route, params, branch)
        up = await run_in_threadpool(self.transport, route.method, url, payload, self._timeout(route.timeout))
        return self._respond(route, up)

    # -- status -------------------------------------------------------------

    def _probe(self, module: str) -> dict[str, Any]:
        up = self.transport("GET", self.upstreams[module] + "/health", None, self._timeout(STATUS_TIMEOUT_S))
        out: dict[str, Any] = {"module": module, "module_id": MODULE_IDS[module], "http": up.status or None}
        if up.failure:
            out.update(state=up.failure, code=_FAILURE_MAP[up.failure][1])
            return out
        try:
            body = json.loads(up.data.decode("utf-8", errors="replace"))
        except json.JSONDecodeError:
            body = None
        if not isinstance(body, dict):
            out.update(state="BAD_RESPONSE", code="LABS_UPSTREAM_BAD_RESPONSE")
        elif body.get("module") != MODULE_IDS[module]:
            out.update(state="IDENTITY_MISMATCH", code="LABS_MODULE_IDENTITY_MISMATCH",
                       detail=f"answered as {str(body.get('module'))[:64]!r}")
        elif up.status == 200:
            out.update(state="ONLINE", code=None)
        else:
            out.update(state="DEGRADED", code="LABS_MODULE_DEGRADED")
        return out

    def status(self) -> dict[str, Any]:
        names = sorted(self.upstreams)
        with ThreadPoolExecutor(max_workers=len(names)) as pool:
            modules = list(pool.map(self._probe, names))
        return {"schema_version": "LabsBridgeStatusV1", "upstreams": "fixed-server-side-loopback",
                "modules": modules, "routes": len(ROUTES)}


def build_router(bridge: LabsBridge) -> APIRouter:
    router = APIRouter(prefix=PREFIX, tags=["AI NATION Labs R0"])

    @router.get("/status")
    def labs_status():
        return JSONResponse(content=bridge.status(), headers=_headers("bridge", None))

    @router.get("/routes")
    def labs_routes():
        return JSONResponse(content={"schema_version": "LabsBridgeRoutesV1", "routes": route_matrix()},
                            headers=_headers("bridge", None))

    for i, route in enumerate(ROUTES):
        def _make(r: LabsRoute):
            async def endpoint(request: Request):
                return await bridge.handle(r, request)
            endpoint.__name__ = f"labs_r0_{r.module.replace('-', '_')}_{r.action.replace('.', '_')}_{i}"
            return endpoint
        router.add_api_route(route.path, _make(route), methods=[route.method], include_in_schema=True,
                             name=f"labs_r0:{route.module}:{route.action}")

    # Everything else under the prefix is refused here - never forwarded and
    # never left to fall through to the static file mount.
    @router.api_route("/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
                      include_in_schema=False)
    def labs_unknown(rest: str):
        return bridge_error(404, "LABS_ROUTE_UNKNOWN", None, "not a bridged Labs R0 route")

    return router


def default_router() -> APIRouter:
    return build_router(LabsBridge())
