"""R1-D: the ONE in-process seam from Control Center code to the Superbrain Fabric.

Scope of this slice (SUPERBRAIN-R1-D CONTROL-CENTER IN-PROCESS FABRIC):

  * run_fabric() executes ONE Fabric graph (DIRECT or REFINE templates) with
    the committed executor (fabric_runtime.executor.execute) — in-process.
    No HTTP route is added; nothing here is reachable from server.py.
  * R1-G consumer cutover: the Superbrain consumer (adapters/ask.py
    _run_superbrain_fabric, the sole production implementation) calls
    run_fabric() for the normal SUPERBRAIN ask — REFINE over the proven
    MSI -> X1 -> MSI topology, approved declarations, zero lifecycle.
    QUALITY / FULL_COUNCIL / AUTO_ROUTE and the existing DIRECT/task paths
    still never call this module; the remaining callers are focused tests,
    the offline replay helper and direct internal invocation only.
  * Authority (permanent): coordinator.serving_scope_for /
    trusted_endpoint_seam are the ONLY producers of endpoint identity +
    serving scope. A caller can never pass a URL or a scope; approved
    declarations must MATCH the canonical scope or the budget refuses
    (DECLARATION_SCOPE_MISMATCH) pre-dispatch.
  * Offers are projected from the Control Center's EXISTING evidence sources
    (auto_route availability snapshot -> fabric.offers.project_offers) and
    the reservation authority's CURRENT state feeds the RPC-hold input.
    UNKNOWN evidence stays UNKNOWN (fail closed) — nothing is woken, loaded,
    switched or restarted to make an offer eligible.
  * Context is a COMPLETED caller envelope: memory, retrieval, context
    selection and history remain in the Control Center. Fabric renders and
    budgets; it never selects context.
  * Model lifecycle is NEVER invoked here: superbrain public_state and the
    switch state are observed read-only; the per-attempt guard is the
    committed node_reservation INFERENCE claim (via
    fabric_transport.reservation_adapter), which owns its own fleet-admission
    policy gate and stays production fail-closed.

This adapter adds no fleet discovery, no second reservation system, no
service abstraction and no plugin layer. It is a seam, not a redesign.
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import cc_config

# --------------------------------------------------------------------------- #
# Constants
# --------------------------------------------------------------------------- #

SUPPORTED_TEMPLATES = ("DIRECT", "REFINE")           # frozen legacy template contract
CAPABILITY_TEMPLATES = ("INVESTIGATE",)              # additive evidence orchestration
DEFAULT_CALLERS = "fabric-test,fabric-offline-replay,superbrain-consumer"  # R1-G: + the Superbrain consumer
CALLER_ENV = "CC_FABRIC_CALLER_ALLOWLIST"
DEFAULT_DECLARATIONS_PATH = str(cc_config.CONTROL_CENTER_DIR / "fabric" / "data" /
                                "r11-refine-msi-b11160-x1-8b-b11160.approved.json")
APPROVED = "APPROVED"
DECLARATION_KINDS = ("TOKENIZER_BOUND", "OVERHEAD")
# Both approved artifact generations committed by the proven DIRECT (r1ad)
# and REFINE (r1c) work. Status — artifact AND every record — is the gate;
# the schema id only identifies the record layout.
DECLARATION_SCHEMAS = ("sb.budget-declarations/r1c-approved", "sb.budget-declarations/r1ad-candidate")

FABRIC_BLOCK_SCHEMA = "sb.fabric-integration/v1"
FABRIC_BLOCK_VERSION = "r1d"


class FabricRefused(Exception):
    """Pre-execution refusal at this seam (evidence/shape/declaration).

    Mirrors the committed seam vocabulary: nothing dispatched, nothing
    lifecycle-touched. Refusals carry an explicit code, never a guess.
    """

    def __init__(self, code: str, detail: str):
        super().__init__(f"{code}: {detail}")
        self.code, self.detail = code, detail


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


# --------------------------------------------------------------------------- #
# Approved budget declarations (operator-approved records only)
# --------------------------------------------------------------------------- #

_DECLARATION_KEYS = ("kind", "bound", "basis", "lower", "upper", "max_utf8_bytes_per_token", "scope")


def _strip_evidence(record: dict) -> dict:
    """The executor consumes declaration KIND fields (+ 'id' for evidence refs).

    Evidence prose, endpoints and notes stay out of the fabric path: identity
    authority is the trusted profile, never declaration content.
    """
    out = {k: record[k] for k in _DECLARATION_KEYS if k in record}
    if "id" in record:
        out["id"] = record["id"]
    return out


def load_budget_declarations(path: str | Path) -> dict:
    """Load an operator-approved budget-declaration artifact. Fail closed.

    Refusals (missing / unreadable / malformed / not approved): explicit
    DECLARATIONS_* codes. PROPOSED (or any other status) is NEVER promoted
    implicitly — both the artifact and every record must carry APPROVED.
    """
    try:
        raw = Path(path).read_text(encoding="utf-8")
        doc = json.loads(raw)
    except FileNotFoundError as exc:
        raise FabricRefused("DECLARATIONS_UNREADABLE", f"missing: {path}") from exc
    except (OSError, ValueError) as exc:
        raise FabricRefused("DECLARATIONS_UNREADABLE", f"{type(exc).__name__}: {exc}") from exc
    if not isinstance(doc, dict) or doc.get("schema") not in DECLARATION_SCHEMAS:
        raise FabricRefused("DECLARATIONS_MALFORMED", f"schema must be one of {DECLARATION_SCHEMAS}")
    if doc.get("status") != APPROVED:
        raise FabricRefused("DECLARATIONS_NOT_APPROVED",
                            f"artifact status {doc.get('status')!r} is not APPROVED")
    records = doc.get("declarations")
    if not isinstance(records, list):
        raise FabricRefused("DECLARATIONS_MALFORMED", "declarations must be a list")
    out = []
    for rec in records:
        if not isinstance(rec, dict):
            raise FabricRefused("DECLARATIONS_MALFORMED", "declaration record must be an object")
        if rec.get("status") != APPROVED:
            raise FabricRefused("DECLARATIONS_NOT_APPROVED",
                                f"record {rec.get('id')!r} status {rec.get('status')!r} is not APPROVED")
        if rec.get("kind") not in DECLARATION_KINDS:
            raise FabricRefused("DECLARATIONS_MALFORMED", f"record {rec.get('id')!r} has unknown kind")
        if not isinstance(rec.get("scope"), dict):
            raise FabricRefused("DECLARATIONS_MALFORMED", f"record {rec.get('id')!r} has no scope object")
        out.append(_strip_evidence(rec))
    if not out:
        raise FabricRefused("DECLARATIONS_EMPTY", "no approved declaration records")
    return {"source": str(path), "artifact_id": doc.get("id"), "records": out}


_NODE_TEMPLATES = ("DIRECT_V1", "DRAFT_V1", "CRITIC_GROUNDED_V1", "REVISE_VERIFIED_V1")


def approval_for_nodes(node_ids, path=None, observed_models=None) -> dict:
    """EXPLICIT budget approval for exactly these nodes' canonical scopes.

    Filters an approved artifact down to the 9-key scopes the canonical
    producer derives for node_ids x system templates. The result must be
    PASSED EXPLICITLY to run_fabric's budget_evidence argument — an approval
    is never applied implicitly by the seam.

    observed_models (EXP-01): optional {node: observed served alias}; a node's
    canonical scope is then the trusted realization for THAT alias
    (coordinator.serving_scope_for), so records of another realization never
    match. Omitted -> unchanged baseline behaviour.
    """
    import coordinator
    from fabric_runtime import rendering_scope
    doc = load_budget_declarations(path or DEFAULT_DECLARATIONS_PATH)
    observed_models = observed_models or {}
    canonical = {json.dumps(rendering_scope(coordinator.serving_scope_for(nid, observed_models.get(nid)),
                                            t, ""),
                            sort_keys=True, separators=(",", ":"))
                 for nid in node_ids for t in _NODE_TEMPLATES}
    records = [r for r in doc["records"]
               if json.dumps(r.get("scope") or {}, sort_keys=True, separators=(",", ":")) in canonical]
    return {"declarations": records, "exact_input_tokens": None,
            "source": doc["source"], "artifact_id": doc["artifact_id"]}


# --------------------------------------------------------------------------- #
# Real offer inputs — EXISTING Control Center evidence only
# --------------------------------------------------------------------------- #

_CANDIDATE_NODES = ("X1", "MSI")


def offer_rows(now: str, node_ids: list[str] | None = None, *, snapshot_rows=None) -> list[dict]:
    """Capability rows for canonicalized nodes from EXISTING CC sources.

    One row per node from the CURRENT auto_route availability snapshot (no
    second discovery mechanism). Only nodes whose observed model is pinned
    AND whose serving scope is canonicalized (X1, MSI in this slice) are
    projected; everything else is simply absent. Availability/admission and
    context capacity come from the same snapshot; UNKNOWN stays UNKNOWN.

    node_ids (EXP-01C2 candidate-scoped probing): when given, the snapshot
    probes ONLY these nodes — the candidate set of the graph being offered
    for — so a slow NON-candidate node can never gate offer freshness (the
    demonstrated 12 s DESKTOP stall). A missing or failed candidate yields
    no row and therefore no offer: the graph still fails closed exactly as
    before. Omitted -> the unchanged full-fleet snapshot.

    R1-J: served-context capacity is projected from the row's trusted
    runtime observation when the snapshot itself carries none — the
    molding/observation path's authenticated reading of the serving engine
    (exact_profile.context; the endpoint's observed slot n_ctx, basis
    SLOT_CTX_OBSERVED). It is used only when the row's observed identity is
    PINNED to the exact profile's own node+model — a capacity is never
    attributed to an endpoint whose served identity that same observation
    did not prove. No value is ever invented: without applicable observed
    capacity the row stays n_ctx=None / n_ctx_basis=None and the budget
    refuses (fail closed).
    """
    from adapters import auto_route
    import coordinator

    def observed_slot_context(row: dict) -> dict:
        """Trusted served-context evidence for THIS row, or the honest nulls.

        Precedence: the snapshot's own served_context (its slot n_ctx as
        observed by the snapshot's producer, R1-C), then the row's trusted
        exact-profile runtime observation (molding/observation path: an
        authenticated read of the serving engine). The exact profile applies
        only when the row's observed identity is the exact profile's own
        model on the exact profile's own node; a context=None observation
        proves nothing.
        """
        served = row.get("served_context")
        if isinstance(served, int) and not isinstance(served, bool) and served > 0:
            return {"n_ctx": served, "n_ctx_basis": "SLOT_CTX_OBSERVED"}
        exact = row.get("exact_profile")
        from fabric import offers as _offers_mod
        if (isinstance(exact, dict) and _offers_mod._exact_complete(exact)
                and row.get("identity_evidence") == "loaded_endpoint"
                and isinstance(exact.get("node"), str)
                and str(exact["node"]).upper() == str(row.get("node") or "").upper()
                and isinstance(exact.get("context"), int)
                and not isinstance(exact.get("context"), bool)
                and exact["context"] > 0
                and str(row.get("observed_model") or "").casefold()
                == str(exact.get("model_id") or "").casefold()):
            return {"n_ctx": int(exact["context"]), "n_ctx_basis": "SLOT_CTX_OBSERVED"}
        return {"n_ctx": None, "n_ctx_basis": None}

    # Internal callers may validate a snapshot before projecting it. The
    # existing caller path and observation semantics remain unchanged.
    rows = []
    source = (auto_route.availability_snapshot(force=True, node_ids=node_ids)
              if snapshot_rows is None else snapshot_rows)
    for row in source:
        node = str(row.get("node") or "").upper()
        if node not in _CANDIDATE_NODES:
            continue
        observed, configured = row.get("observed_model"), row.get("configured_model")
        if not observed:
            continue                                   # identity not pinned: no offer
        if str(observed).casefold() == str(configured or "").casefold():
            try:
                seam = coordinator.trusted_endpoint_seam(node)
            except KeyError:
                continue                               # not canonicalized: no offer
        else:
            # EXP-01 only: a non-configured served alias is offered solely as
            # an explicitly admitted experimental realization (flag-gated in
            # coordinator); its trusted model is that realization's own alias.
            try:
                seam = coordinator.trusted_endpoint_seam(node, observed_model=observed)
            except KeyError:
                continue                               # identity not pinned: no offer
            configured = seam["worker"]["model"]
        state = row.get("route_state")
        rows.append({
            "node": node,
            "endpoint_ref": seam["worker"]["base"],    # from the trusted profile
            "observed_model": observed,
            "configured_model": configured,
            "identity_evidence": "loaded_endpoint" if row.get("resident") else "chat_probe_pin",
            "backend": seam["serving_scope"]["backend"],
            "admission_state": "AVAILABLE" if state == "AVAILABLE" else (state or "UNAVAILABLE"),
            "observed_at": (row.get("admission") or {}).get("observed_at") or now,
            "in_flight": 1 if state == "BUSY" else 0,
            # physical context capacity: only what the observation proves
            "context": observed_slot_context(row),
        })
    return rows


def _occupancy_inputs(now: str) -> tuple[dict, dict]:
    """READ-ONLY occupancy evidence from the existing Superbrain session and
    switch state. Never wakes, loads, switches or restarts anything.

    R1-J freshness rule: the SB snapshot's observed_at is THE TIME THE
    OBSERVATION WAS MADE (this fresh read of public_state), never the legacy
    session's state-transition `since` — that timestamp can be hours old
    while the HTTP observation is seconds old, which fail-closed the whole
    fleet as STALE/UNRESOLVED (R1-I). The state-transition time is preserved
    verbatim as `state_since` metadata and no longer drives freshness. The
    same rule applies to the switch snapshot (it was always observed now).
    """
    try:
        from adapters import superbrain as sb_mod
        sb_state = sb_mod.public_state(probe=False)
        sb = {"state": sb_state.get("state"),
              "owned_coordinator": sb_mod.has_owned_coordinator(),
              "active_model_id": sb_state.get("model", {}).get("id"),
              "observed_at": now,
              "state_since": sb_state.get("since"),
              "health_lease_fresh": bool(sb_state.get("resident"))}
    except Exception as exc:                            # observation failed: fail closed
        sb = {"state": "UNKNOWN", "owned_coordinator": None, "active_model_id": None,
              "observed_at": None, "state_since": None, "health_lease_fresh": False,
              "error": f"{type(exc).__name__}: {exc}"}
    try:
        from adapters import superbrain_models as sbm
        switch = {"state": sbm.switch_public().get("state"), "observed_at": now}
    except Exception as exc:
        switch = {"state": None, "observed_at": None, "error": f"{type(exc).__name__}: {exc}"}
    return sb, switch


def rpc_holds_snapshot(now: str | None = None) -> dict:
    """{node: {"hold": HELD|NOT_HELD|UNKNOWN, ...}} from the CURRENT
    reservation authority only; an unavailable authority is UNKNOWN."""
    now = now or _utc_now()
    holds: dict[str, dict] = {}
    try:
        import node_reservation as nr
    except Exception as exc:
        return {n: {"hold": "UNKNOWN", "observed_at": now, "error": f"{type(exc).__name__}: {exc}"}
                for n in _CANDIDATE_NODES}
    for node in _CANDIDATE_NODES:
        try:
            snap = nr.configured_store().snapshot(nr.node_id(node))
            holds[node] = ({"hold": "HELD", "observed_at": now} if snap.get("reservation")
                           else {"hold": "NOT_HELD", "observed_at": now})
        except Exception as exc:                        # authority unavailable: fail closed
            holds[node] = {"hold": "UNKNOWN", "observed_at": now,
                           "error": f"{type(exc).__name__}: {exc}"}
    return holds


def roles_doc() -> dict:
    return json.loads((cc_config.CONTROL_CENTER_DIR / "fabric" / "data" / "fabric-roles.json")
                      .read_text(encoding="utf-8"))


# --------------------------------------------------------------------------- #
# The seam
# --------------------------------------------------------------------------- #

def _caller_allowed(caller: str) -> tuple[bool, str]:
    """In-process caller disclosure. The allowlist is operator-set via
    CC_FABRIC_CALLER_ALLOWLIST (comma-separated); unset it defaults to the
    callers introduced so far (focused tests, the offline replay and, since
    R1-G, the Superbrain consumer). Disclosure guard,
    not a security boundary."""
    allow = [c.strip() for c in os.environ.get(CALLER_ENV, DEFAULT_CALLERS).split(",")
             if c.strip()]
    return (caller in allow, "caller not in " + CALLER_ENV)


def narrowed_live_limits(graph: dict) -> dict:
    """Apply the live-proven narrowed REFINE limits (the exact values the R1-C
    live proof ran with) and keep the expansion assumptions in sync. Returns
    the graph for chaining. REFINE-only shape; other templates pass through.

    The template's DEFAULT reserves (700/512/900) are narrower than the live
    proof's (192/128/256); the live proof additionally removed B's fallback
    (single declared attempt per node) and bounded A/C output bytes to 880.

    R1-E2 calibration (2026-09-30): the pilot demonstrated A truncated at the
    192-token cap (P013-P015, 802-832 bytes), B truncated at the 128-token cap
    -> grounded_issues INVALID (P016/P017, finish_reason length), and C
    exceeding the 880-byte retained-output bound with finish_reason stop
    (P018, CAP_EXCEEDED_OUTPUT). The operating point is raised only enough to
    resolve those demonstrated failures; context-fit is re-proven below the
    X1 4096 assumption (see R1-E2 calibration evidence).

    R1-E3 freeze (2026-09-30): A = 623 = ceil(519 x 1.2), the smallest integer
    reserve covering the retained 519-token natural draft with >=20% headroom
    (exact-contract arithmetic; no convenience rounding). A's retained output
    is governed by its 2304-byte ceiling, not by the token reserve. Per-input
    bound follows the A byte ceiling (2304), keeping B@X1 worst case proven:
    256 + (91 + 2304 + 2*256 framing) + 256 = 3419 <= 4096.

    R1-E4 re-freeze (2026-10-07, live failure RCA): the R1-E3 A ceiling
    (2304 bytes) aborted real MSI qwen3.5-9b drafts after successful dispatch
    (CAP_EXCEEDED -> NO_COMMITTABLE_OUTPUT, two live failures). The exact
    historical draft byte count was not persisted (the run summary keeps only
    the outcome), so the correction is the largest raise the complete REFINE
    budget provably fits. A's token reserve is raised to 1024 (the model
    finishes naturally under it) and A's retained-output ceiling to 2452
    bytes, with the per-input bound following in lockstep (2452). 2452 is the
    exact maximum under the B@X1 contract at the suite's longest REFINE
    envelope (143 bytes): B assumption upper = 477 sys + 143 input + 2*256
    framing + 2452 per-input + 256 overhead + 256 reserve = 4096 <= 4096.
    At the demonstrated live 120-byte envelope the upper is 4073, and the
    real renderer framing (235 bytes) leaves the real required upper at 3796.
    C@MSI worst case: 256 + (120 + 2452 + 2048 + 3*256) + 256 = 5900 <= 8192.
    A@MSI: 256 + (120 + 256) + 1024 = 1656 <= 8192. The 2452-byte ceiling is
    finite: a larger retained draft is still refused (CAP_EXCEEDED_OUTPUT)
    and a larger producer output is refused by the consumer renderer
    (INPUT_OVER_MAX_BYTES). Envelope consequence, fail-closed: the graph
    validator now admits envelopes up to 143 bytes (the frozen B@X1 validator
    contract maximum); longer envelopes are refused at graph build because
    B@X1 capacity is the binding constraint.
    B/C reserves and ceilings are unchanged; B's fallback remains removed
    (single declared critic attempt).
    """
    from fabric import graph as G
    if graph.get("template") != "REFINE":
        return graph
    nodes = G.nodes_by_id(graph)
    # R1-E4 frozen operating point (evidence: live Superbrain runs
    # feb6e01f / 609ae480 / 219f87cc 2026-10-07; derivation above).
    reserves = {"A": 1024, "B": 256, "C": 256}
    output_bytes = {"A": 2452, "B": 2048, "C": 2560}
    per_input_bytes = 2452
    # Per-node capacity assumption: A/C run on MSI (observed slot n_ctx 8192);
    # B runs on X1 (observed slot n_ctx 4096). Revalidation is always
    # AGAINST_SELECTED_OFFER with the real observed slot capacity.
    capacity_assumption = {"A": 4096, "B": 4096, "C": 8192}
    nodes["B"]["fallback"] = []                    # the live proof declared one critic attempt
    for nid, tok in reserves.items():
        n = nodes[nid]
        n["limits"]["max_output_tokens"] = tok
        n["limits"]["max_output_bytes"] = output_bytes[nid]
        if nid == "C":
            n["limits"]["max_wire_bytes"] = 1048576  # the live narrowed wire bound
        # live per-input bound: every node-input bound follows the A byte ceiling
        for inp in n["prompt"]["inputs"]:
            if inp["ref"] != "$input":
                inp["max_bytes"] = per_input_bytes
        for a in graph["assumptions"]:
            if a["node"] == nid:
                a["output_reserve_tokens"] = tok
                a["per_input_max_bytes"] = per_input_bytes
                a["capacity_tokens"] = capacity_assumption[nid]
    return graph


# SUPERBRAIN EXP-01 (HUMAN GO 2026-10-04): the 27B critic's measured worst case is
# 66.761 s (472-token prefill 12.077 s + 256 x 0.213609 s decode); +12.077 s second
# worst-case prefill + 5.468 s (10% decode variance) = 84.306 s -> 90 s. Applies ONLY to
# node B and ONLY when the X1 offer is the admitted EXP-01 27B realization.
EXP01_B_TIMEOUT_S = 90


def apply_experiment_limits(graph: dict, offers: list[dict]) -> tuple[dict, dict | None]:
    """EXP-01 only: B timeout 90 s when the X1 offer is the admitted 27B realization.

    Returns (graph, None) unchanged unless CC_FABRIC_EXPERIMENT=EXP-01 AND a
    REFINE graph AND an X1 offer observes the EXP-01 27B alias. The deadline
    is re-derived exactly as fabric.templates.expand derives it and must stay
    within MAX_DEADLINE_S; A/C and the 8B baseline B (40 s) are never touched.
    """
    import copy
    import math
    import coordinator
    from fabric import graph as G
    from fabric import templates as T
    from fabric.contracts import LIMITS
    if graph.get("template") != "REFINE" or \
            coordinator.experiment_active() != coordinator.EXPERIMENT_EXP01:
        return graph, None
    if not any(o.get("node") == "X1" and
               str((o.get("realization") or {}).get("observed_model") or "").casefold()
               == coordinator.X1_EXP01_27B_ALIAS for o in offers or []):
        return graph, None
    g = copy.deepcopy(graph)
    G.nodes_by_id(g)["B"]["timeout_s"] = EXP01_B_TIMEOUT_S
    total, _path, _ = G.wcet(g)
    deadline = math.ceil(total - 1e-9)
    if deadline > LIMITS["MAX_DEADLINE_S"]:
        raise FabricRefused("EXPERIMENT_DEADLINE_INFEASIBLE",
                            f"EXP-01 WCET {total:.3f}s exceeds {LIMITS['MAX_DEADLINE_S']}s")
    g["deadline_s"] = max(deadline, max(max(G.attempt_timeouts(n)) for n in g["nodes"]))
    v = T.validate(g)
    if not v.get("ok"):
        raise FabricRefused("EXPERIMENT_GRAPH_INVALID", f"{v}")
    return g, {"experiment": coordinator.EXPERIMENT_EXP01, "b_timeout_s": EXP01_B_TIMEOUT_S,
               "deadline_s": g["deadline_s"], "realization": coordinator.X1_EXP01_27B_ALIAS}


def _rederive_deadline(graph: dict) -> dict:
    """R1.1-C: re-derive the graph deadline with the EXACT templates.expand
    rule after narrowing, then validate the graph.

    templates.expand derives deadline_s = max(ceil(WCET), max attempt
    timeout) from the pre-narrowing graph. narrowed_live_limits lowers
    per-node reserves/timeout AFTER that derivation, so the frozen
    deadline stayed above the narrowed WCET (observed 234 with WCET 232).
    This recomputes the same rule — never above the pre-narrowing value and
    never above MAX_DEADLINE_S — and validates; the derived value is what
    the executor enforces and what the seam reports (narrowed REFINE:
    pre-narrowing 234 -> narrowed 183; the EXP-01 variant derives 233).
    """
    import copy
    import math
    from fabric import graph as G
    from fabric import templates as T
    from fabric.contracts import LIMITS
    g = copy.deepcopy(graph)
    total, _path, _ = G.wcet(g)
    deadline = max(math.ceil(total - 1e-9), max(max(G.attempt_timeouts(n)) for n in g["nodes"]))
    if deadline > min(g.get("deadline_s"), LIMITS["MAX_DEADLINE_S"]):
        raise FabricRefused("DEADLINE_REDERIVATION_INFEASIBLE",
                            f"re-derived deadline {deadline}s exceeds the frozen {g.get('deadline_s')}s")
    g["deadline_s"] = deadline
    v = T.validate(g)
    if not v.get("ok"):
        raise FabricRefused("DEADLINE_REDERIVED_GRAPH_INVALID", f"{v}")
    return g


def build_graph(template: str, *, envelope: dict, deadline_s: int, capacity_tokens: int = 4096,
                overhead_tokens_upper: int = 256, graph_id: str | None = None) -> dict:
    """Expand + validate a committed template. Unsupported templates and
    infeasible expansions are FabricRefused, never crashes.

    deadline_s is declared here (the executor derives its own WCET deadline
    from the graph; the caller's budget bounds the whole call).
    """
    from fabric import templates as T
    if template not in SUPPORTED_TEMPLATES + CAPABILITY_TEMPLATES:
        raise FabricRefused("TEMPLATE_UNSUPPORTED",
                            f"{template!r} is not supported by this slice (DIRECT/REFINE/INVESTIGATE; PANEL out of scope)")
    if not isinstance(deadline_s, int) or isinstance(deadline_s, bool) or not 1 <= deadline_s <= 300:
        raise FabricRefused("DEADLINE_INVALID", "deadline_s must be an integer in [1, 300]")
    text = envelope.get("text") if isinstance(envelope, dict) else None
    if not isinstance(text, str) or not text:
        raise FabricRefused("ENVELOPE_INVALID", "envelope.text must be a non-empty string")
    if template == "INVESTIGATE":
        from fabric.investigate import build
        try:
            return build(envelope)
        except T.TemplateRefusal as exc:
            raise FabricRefused(exc.code, exc.detail) from exc
    exp = T.expand(template, envelope_ref=str(envelope.get("envelope_ref") or "env_fabric_bridge"),
                   input_bytes=len(text.encode("utf-8")), selection_budget_s=10.0,
                   selection_budget_basis="DECLARED", tolerance_s=1.0,
                   capacity_tokens=capacity_tokens, overhead_tokens_upper=overhead_tokens_upper,
                   graph_id=graph_id or f"g_fabric_{template.lower()}")
    if not exp.get("ok"):
        raise FabricRefused("TEMPLATE_REFUSED", f"{exp.get('code')}: {exp.get('detail')}")
    return _rederive_deadline(narrowed_live_limits(exp["graph"]))


def run_fabric(*, template: str, envelope: dict, caller: str, deadline_s: int,
               cancel_token: Callable[[], bool] | None = None,
               budget_evidence: dict | None = None,
               candidate_nodes: list[str] | None = None,
               transport: Callable[..., dict] | None = None,
               refusal_exceptions: tuple = (),
               offer_rows_override: list[dict] | None = None,
               capacity_tokens: int = 4096,
               now: str | None = None) -> dict:
    """Execute ONE Fabric graph in-process. Returns the committed executor run
    plus an additive `fabric` block; task_result.contract is unchanged.

    budget_evidence must be built by load_budget_declarations() /
    approval_for_nodes() and passed explicitly; the seam never reads a
    default path and never promotes an approval implicitly.

    transport: the committed guarded transport by default
    (fabric_transport.reservation_adapter.guarded_reservation_attempt over
    node_reservation INFERENCE claims). Focused tests and offline_replay
    inject fakes at this single seam.

    Any list of offers is a FRESH SNAPSHOT per attempt in the executor; here
    the snapshot is projected once from the CC sources at call time, exactly
    like the existing warm paths re-reading one availability snapshot.
    """
    ok, reason = _caller_allowed(caller)
    if not ok:
        raise FabricRefused("CALLER_NOT_ALLOWED", reason)
    graph = build_graph(template, envelope=envelope, deadline_s=deadline_s,
                        capacity_tokens=capacity_tokens)             # R1.1-C truthful deadline

    import coordinator
    from fabric import occupancy as OCC
    from fabric import offers as OFF
    from fabric_runtime import execute

    # Explicit full offer-source override (offline replay): the ONLY place
    # fleet evidence is ever replaced in this slice.
    offer_source_override = offer_rows_override and (lambda _snapshot_at: offer_rows_override)

    caller_now = now
    now = now or _utc_now()          # fallback stamp for rows that carry no observation time
    nodes = [str(n).upper() for n in (candidate_nodes or _CANDIDATE_NODES)]
    if offer_source_override is not None:
        offers = list(offer_rows_override)
        occ = None
    else:
        # R1-K time-ordering rule: COLLECT the fleet observations FIRST (each
        # row carries the observed_at its producer stamped), THEN capture the
        # explicit evaluation time. The previous order captured `now` BEFORE
        # availability_snapshot(force=True) refreshed REINS, so freshly
        # collected rows carried observed_at > evaluation now and every offer
        # failed closed as OFFER_STALE. Evaluation now happens at or after
        # collection; a producer timestamp later than the evaluation time
        # still fails closed (offers._age < 0 -> OFFER_STALE) — no widening,
        # no acceptance of future timestamps. A caller-supplied now remains
        # the evaluation clock (tests / offline replay pin it explicitly).
        rows = offer_rows(now, node_ids=nodes)   # probe only this graph's candidates
        eval_now = caller_now or _utc_now()      # at or after collection
        sb, switch = _occupancy_inputs(eval_now)
        occ = OCC.project(fleet_nodes=nodes, catalog=[], planned_profiles=None, sb=sb,
                          switch=switch, rpc_holds=rpc_holds_snapshot(eval_now), now=eval_now)
        roles = roles_doc()
        offers = OFF.project_offers(rows, roles_doc=roles, accepted_records=None,
                                    occupancy=occ, now=eval_now)
    roles = roles_doc()
    evidence = dict(budget_evidence or {})
    evidence.setdefault("declarations", [])
    evidence.setdefault("exact_input_tokens", None)

    graph, experiment_limits = apply_experiment_limits(graph, offers)

    def restrict_offers(rows):
        if template == "INVESTIGATE":
            from fabric.investigate import scoped_offers
            return scoped_offers(rows)
        return rows

    offers = restrict_offers(offers)
    if template == "INVESTIGATE" and offer_source_override is not None:
        offer_source_override = lambda _snapshot_at: offers

    def resolve_endpoint(offer: dict) -> dict | None:
        node = offer.get("node")
        if node not in nodes:
            return None
        try:
            seam = coordinator.trusted_endpoint_seam(
                node, observed_model=(offer.get("realization") or {}).get("observed_model"))
        except KeyError:
            return None
        return {"worker": dict(seam["worker"]), "serving_scope": dict(seam["serving_scope"])}

    def default_transport(worker: dict, user_text: str, **kw) -> dict:
        # The committed §A9 adapter: node_reservation INFERENCE claim
        # (acquisition + fleet-admission policy gate + guard mapping).
        from fabric_transport.reservation_adapter import guarded_reservation_attempt
        return guarded_reservation_attempt(worker, user_text, ttl_s=300, **kw)

    def scoped_refresh(stale_offers: list, snapshot_at: str) -> list:
        """R1.1-A: re-collect + re-project ONLY the candidates that went stale
        at dispatch time, through the committed C2 scoped probe path. Never a
        whole-fleet refresh, never fabricated timestamps; a failed/absent
        candidate yields no row (and then no offer) so the stage refuses."""
        from fabric import occupancy as _OCC
        from fabric import offers as _OFF
        stale_nodes = sorted({str(o.get("node") or "").upper() for o in stale_offers
                              if o.get("node") in nodes})
        if not stale_nodes:
            return []
        # R1-K time-ordering rule, made exact by R1.1c: the first NOW only
        # bounds the collection window (collection_started_at); the rows keep
        # the observed_at their producer stamped. The projection/evaluation NOW
        # is captured AFTER collection completes, so evidence genuinely
        # observed during collection is never misjudged as future-dated against
        # a timestamp captured before collection. A row stamped after the
        # post-collection NOW still fails closed (offers._age < 0).
        rnow = _utc_now()                    # collection_started_at
        rrows = offer_rows(rnow, node_ids=stale_nodes)
        if not rrows:
            return []
        pnow = _utc_now()                    # post-collection projection NOW
        rsb, rswitch = _occupancy_inputs(pnow)
        rocc = _OCC.project(fleet_nodes=stale_nodes, catalog=[], planned_profiles=None,
                            sb=rsb, switch=rswitch, rpc_holds=rpc_holds_snapshot(pnow),
                            now=pnow)
        return restrict_offers(_OFF.project_offers(rrows, roles_doc=roles, accepted_records=None,
                                   occupancy=rocc, now=pnow))

    run_kw: dict = {"refresh_offers": None if offer_source_override is not None else scoped_refresh}
    # A caller-pinned clock (tests / offline replay) pins the executor's wall
    # clock too, so the dispatch-time freshness re-check evaluates against the
    # same explicit evaluation time the caller declared. Unpinned runs share
    # this module's _utc_now (resolved at call time) with the dispatch-time
    # re-check, so all wall-clock observations come from one clock.
    wall_fn = (lambda: caller_now) if caller_now else _utc_now
    run_kw["wall_now"] = wall_fn

    # R1.1c LITERAL-SEND FRESHNESS: the AUTHORITATIVE decision runs INSIDE the
    # guarded transport, after ALL potentially blocking reservation/policy/
    # transport preparation and IMMEDIATELY BEFORE the HTTP worker send (the
    # committed fabric_transport.attempt pre_send_freshness seam). One policy
    # owner only: offers.dispatch_fresh over the executor's SELECTED offer
    # with a NEW now — the transport invents no window, no timestamps and no
    # eligibility, and no refresh exists at this boundary (stale -> refuse
    # only). The executor's own dispatch-boundary check stays as the cheap
    # fail-early check; this callback is the final guarantee.
    def pre_send_freshness(offer: dict):
        return None if OFF.dispatch_fresh(offer, now=wall_fn()) else "OFFER_STALE"

    run_kw["pre_send_freshness"] = pre_send_freshness
    run = execute(graph, envelope,
                  offer_source=offer_source_override or (lambda _snapshot_at: offers),
                  resolve_endpoint=resolve_endpoint,
                  budget_evidence=evidence,
                  guarded_transport=transport or default_transport,
                  roles_doc=roles,
                  cancelled=cancel_token,
                  refusal_exceptions=refusal_exceptions,
                  **run_kw)
    run["fabric"] = {
        "schema": FABRIC_BLOCK_SCHEMA, "version": FABRIC_BLOCK_VERSION,
        "template": template, "caller": caller, "deadline_s": deadline_s,
        "graph_deadline_s": graph["deadline_s"],
        "caller_deadline_s": deadline_s,
        "budget_evidence_source": evidence.get("source"),
        "budget_artifact_id": evidence.get("artifact_id"),
        "occupancy_dist_offer": (occ or {}).get("dist_offer") if isinstance(occ, dict) else None,
        "offers_seen": len(offers), "candidate_nodes": nodes,
        "authority": "NONE", "lifecycle_actions": 0,
    }
    if experiment_limits:
        run["fabric"]["experiment"] = dict(experiment_limits)
    return run


# --------------------------------------------------------------------------- #
# Offline replay helper (internal; tests + explicit invocation only)
# --------------------------------------------------------------------------- #

class OfflineRefused(Exception):
    """A declared pre-dispatch refusal used as the final provider boundary."""


def offline_replay(*, template: str, envelope: dict, caller: str, deadline_s: int,
                   budget_evidence: dict, candidate_nodes: list[str],
                   model_by_node: dict, transport: Callable[..., dict] | None = None,
                   capacities: dict | None = None, capacity_tokens: int = 4096,
                   cancel_token: Callable[[], bool] | None = None,
                   now: str | None = None) -> dict:
    """run_fabric with fleet evidence replaced by CANONICAL scope + synthetic
    rows and the final provider boundary replaced by a fake. Everything else —
    the seam itself, the executor, the scope authority, the approved
    declarations — is the real thing.

    model_by_node must name each node's CONFIGURED model (the identity the
    trusted profile already serves); capacities carry only observed n_ctx
    evidence. No lifecycle, no live POST: the boundary raises OfflineRefused
    before any socket I/O (executor records GUARD_REFUSED, UNDISPATCHED).
    """
    import coordinator
    from fabric import occupancy as OCC
    from fabric import offers as OFF

    ok, reason = _caller_allowed(caller)
    if not ok:
        raise FabricRefused("CALLER_NOT_ALLOWED", reason)
    now = now or _utc_now()
    nodes = [str(n).upper() for n in candidate_nodes]
    rows = []
    for node in nodes:
        model = model_by_node[node]
        try:   # canonical authority; EXP-01 aliases resolve only under their flag
            seam = coordinator.trusted_endpoint_seam(node, observed_model=model)
        except KeyError as exc:
            raise FabricRefused("OFFER_IDENTITY_MISMATCH",
                                f"{node}: no trusted realization serves replay model {model!r}") from exc
        configured = seam["worker"]["model"]
        if str(configured).casefold() != str(model).casefold():
            raise FabricRefused("OFFER_IDENTITY_MISMATCH",
                                f"{node}: configured model {configured!r} != replay model {model!r}")
        rows.append({"node": node, "endpoint_ref": f"offline://{node}",
                     "observed_model": model, "configured_model": configured,
                     "identity_evidence": "loaded_endpoint",
                     "backend": seam["serving_scope"]["backend"],
                     "admission_state": "AVAILABLE", "observed_at": now, "in_flight": 0,
                     "context": (capacities or {}).get(node)
                     or {"n_ctx": None, "n_ctx_basis": None}})
    occ = OCC.project(fleet_nodes=nodes, catalog=[], planned_profiles=None,
                      sb={"state": "OFFLINE", "owned_coordinator": False, "active_model_id": None,
                          "observed_at": now, "health_lease_fresh": False},
                      switch={"state": "IDLE", "observed_at": now},
                      rpc_holds={n: {"hold": "NOT_APPLICABLE", "observed_at": now} for n in nodes},
                      now=now)
    replay_offers = OFF.project_offers(rows, roles_doc=roles_doc(), accepted_records=None,
                                       occupancy=occ, now=now)

    def resolve_endpoint(offer: dict) -> dict | None:
        node = offer.get("node")
        if node not in nodes:
            return None
        seam = coordinator.trusted_endpoint_seam(
            node, observed_model=(offer.get("realization") or {}).get("observed_model"))
        return {"worker": dict(seam["worker"]), "serving_scope": dict(seam["serving_scope"])}

    def boundary(worker: dict, user_text: str, **kw) -> dict:
        if transport is not None:
            return transport(worker, user_text, **kw)
        raise OfflineRefused(f"offline boundary: would POST {worker.get('base')}")

    # Offer-source override: the replay's canonical-scope snapshot replaces
    # run_fabric's default live-evidence source (the single injected seam).
    run = run_fabric(template=template, envelope=envelope, caller=caller,
                     deadline_s=deadline_s, cancel_token=cancel_token,
                     budget_evidence=budget_evidence, candidate_nodes=nodes,
                     transport=boundary, refusal_exceptions=(OfflineRefused,),
                     offer_rows_override=replay_offers, capacity_tokens=capacity_tokens,
                     now=now)
    run["fabric"]["mode"] = "OFFLINE_REPLAY"
    run["fabric"]["offer_scope_authority"] = "coordinator.trusted_endpoint_seam"
    return run
