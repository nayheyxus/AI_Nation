"""In-process graph executor for DIRECT, CRITIQUE and REFINE (R1-B).

execute() sequences the committed pure fabric functions around an injected,
guarded, single-attempt transport:

  validate -> envelope check -> for each node in dependency order:
      when-gate / input availability -> declared attempts
      (PRIMARY, RETRY*, FALLBACK*) each with:
        fresh offer snapshot -> offers.eligible (incl. placement) -> offers.rank
        -> trusted endpoint resolution -> rendered request
        -> budget.evaluate on the ACTUAL rendered request + selected offer
        -> budget.revalidate_assumption (template capacity assumption)
        -> deadline.authorize_dispatch (selection budget + remaining time)
        -> guarded transport (one bounded HTTP attempt)
        -> fabric.gates on usable output
  -> commit.resolve (guard/cancel precedence, non-resurrection, accounting)

Stop rules (declared attempts only; constraints are never widened):
  GUARD_REFUSED / GUARD_UNCERTAIN  halt the whole graph, no further attempt
  CANCELLED / cancellation         halt; nothing committed
  DEADLINE_REFUSED                 halt; remaining time only decreases
  any other failed attempt         next declared attempt of the node, if any

Every attempt that began selection yields a schema-valid sb.attempt/v1 record,
including attempts that never dispatched; spend (wire bytes, provider usage)
of failed and discarded attempts is kept in the records and totals.
"""
from __future__ import annotations

import hashlib
import time
from datetime import datetime, timezone
from typing import Any, Callable

from fabric import budget as B
from fabric import commit as C
from fabric import deadline as D
from fabric import gates as GT
from fabric import graph as G
from fabric import offers as O
from fabric.contracts import ATTEMPT_OUTCOMES, ATTEMPT_SCHEMA, CAPABILITY_SCHEMA, EVENT_SCHEMA, GATES, \
    RESULT_SCHEMA, max_events_for
from fabric.events import EventLog
from fabric.prompts import SYSTEM_TEMPLATES
from fabric.schema import first_error
from fabric.validate import validate

from .render import RenderRefused, render, rendered_input_bytes

RUN_SCHEMA = "sb.runtime-run/r1b"           # executor envelope around the committed schemas
SERVING_SCOPE_KEYS = ("realization_key", "backend", "runtime_version", "chat_template_digest",
                      "fold_system_into_user", "template_kwargs")
SUPPORTED_TEMPLATES = ("DIRECT", "CRITIQUE", "REFINE", "INVESTIGATE")
PROTECTED = ("GUARD_REFUSED", "GUARD_UNCERTAIN")
CONTEXT_CODES = ("CONTEXT_EXCESS_PROVEN", "DECLARATION_SCOPE_MISMATCH", "CONTEXT_FIT_UNPROVEN",
                 "ASSUMPTION_INVALIDATED")


# ---------------------------------------------------------------- helpers ---
def envelope_system_digest(system_text: str) -> str:
    return "sha256:" + hashlib.sha256((system_text or "").encode("utf-8")).hexdigest()


def template_sha256(template_id: str) -> str:
    return "sha256:" + SYSTEM_TEMPLATES[template_id]["sha256"]


def rendering_scope(serving_scope: dict, template_id: str, envelope_system: str) -> dict:
    """The exact sb.budget scope of one rendered request on one serving configuration."""
    scope = {k: serving_scope.get(k) for k in SERVING_SCOPE_KEYS}
    scope.update(system_template_id=template_id, system_template_sha256=template_sha256(template_id),
                 envelope_system_digest=envelope_system_digest(envelope_system))
    return scope


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _never() -> bool:
    return False


def _unsupported_reason(graph: dict) -> str | None:
    if graph.get("template") not in SUPPORTED_TEMPLATES:
        return f"template {graph.get('template')!r} is not executed by this slice (DIRECT/CRITIQUE/REFINE only)"
    for where, cond in G.iter_conditions(graph):
        if "min_complete" in cond:
            return f"{where}: quorum conditions (PANEL) are not executed by this slice"
    if G.max_width(graph) > 1:
        return "graph has independent parallel nodes; this slice executes chains only"
    return None


def _envelope_error(graph: dict, env: Any) -> str | None:
    if not isinstance(env, dict):
        return "envelope must be an object"
    if env.get("envelope_ref") != graph["input"]["envelope_ref"]:
        return "envelope_ref does not match graph.input.envelope_ref"
    if not isinstance(env.get("text"), str) or not env["text"]:
        return "envelope.text must be a non-empty string"
    if len(env["text"].encode("utf-8")) > graph["input"]["input_bytes"]:
        return "envelope.text exceeds graph.input.input_bytes (refused, never truncated)"
    if not isinstance(env.get("system_text", ""), str):
        return "envelope.system_text must be a string"
    reqs = env.get("requirements", [])
    if not isinstance(reqs, list) or not all(isinstance(r, str) and r for r in reqs):
        return "envelope.requirements must be a list of non-empty strings"
    return None


class _Run:
    def __init__(self, graph, envelope, *, offer_source, resolve_endpoint, budget_evidence,
                 guarded_transport, roles_doc, clock, wall_now, cancelled, refusal_exceptions,
                 event_capacity, refresh_offers=None, _pre_send_freshness=None):
        self.graph, self.env = graph, envelope
        self.nodes = G.nodes_by_id(graph)
        self.offer_source, self.resolve_endpoint = offer_source, resolve_endpoint
        self.refresh_offers = refresh_offers
        self.pre_send_freshness = _pre_send_freshness
        self.declarations = list((budget_evidence or {}).get("declarations") or [])
        self.exact_tokens = (budget_evidence or {}).get("exact_input_tokens")
        self.transport, self.roles_doc = guarded_transport, roles_doc
        self.clock, self.wall_now = clock, wall_now
        self.cancelled = cancelled or _never
        self.refusal_exceptions = tuple(refusal_exceptions or ())
        self.log = EventLog(event_capacity) if event_capacity else EventLog()
        self.attempts: list[dict] = []
        self.outputs: dict[str, dict] = {}       # result_id -> {"text", "answer", "partial"}
        self.gate_detail: dict[str, dict] = {}   # attempt_id -> {"grounded_issue_ids": [...]}
        self.skipped: dict[str, str] = {}
        self.cancel_requested = False
        self.halt: str | None = None
        self.assumptions = {a["node"]: a for a in graph.get("assumptions", [])}
        self.deadline_mono = None

    # ---- views over the attempts so far (same rules as commit.resolve) ----
    def _latest(self) -> dict[str, dict]:
        out: dict[str, dict] = {}
        for a in self.attempts:
            if a["node"] not in out or a["seq"] > out[a["node"]]["seq"]:
                out[a["node"]] = a
        return out

    def view(self) -> tuple[dict, dict]:
        latest = self._latest()
        outcomes, gates = {}, {}
        for nid in self.nodes:
            if nid in self.skipped:
                outcomes[nid] = "SKIPPED"
            elif nid not in latest:
                outcomes[nid] = "NOT_RUN"
            else:
                outcomes[nid] = "COMPLETED" if latest[nid]["outcome"] == "COMPLETED" else "FAILED"
                for kind, val in latest[nid]["gates"].items():
                    gates[f"{nid}.{kind}"] = val
        return outcomes, gates

    def usable_text(self, nid: str) -> str | None:
        """Output of nid that may feed a consumer: latest attempt COMPLETED, COMPLETE,
        completed_v1 not PARTIAL, and no discarding gate outside its pass set."""
        a = self._latest().get(nid)
        if a is None or a["outcome"] != "COMPLETED" or a["output"]["completion"] != "COMPLETE" \
                or not a["output"]["result_id"]:
            return None
        if a["gates"].get("completed_v1") == "PARTIAL":
            return None
        for g in self.nodes[nid]["gates"]:
            if g["class"] == "DISCARD" and a["gates"].get(g["kind"]) not in GATES[g["kind"]]["pass"]:
                return None
        return self.outputs[a["output"]["result_id"]]["text"]

    def current_footprints(self) -> dict:
        fps: dict[str, Any] = {}
        for a in sorted(self.attempts, key=lambda x: x["seq"]):
            if a["footprint"]:
                fps[a["node"]] = a["footprint"]
        return fps

    def _dispatch_freshness(self, eligible: list[dict], node: dict, fb: int | None, cf: dict,
                            snapshot_at: str, rejections: list) -> dict | None:
        """R1.1-A/R1.1b dispatch-time freshness over the admission-time projection.

        The demonstrated defect: node C dispatched against an offer snapshot
        >24 s old because eligibility reused the `fresh` flag frozen at
        projection, while the freshness contract is 10 s. The window is NOT
        widened and no newer observed_at is fabricated: freshness is
        re-evaluated honestly at dispatch time against the run's wall clock,
        then this stage either (a) refuses (OFFER_STALE) or (b) re-collects
        ONLY the required candidate evidence through the caller's scoped
        refresh source and re-projects — never a whole-fleet refresh.

        R1.1b (Sol reproductions): after EVERY refresh outcome — full, partial,
        zero rows, or a failed refresh whose evaluation continues — a NEW now
        is captured at/after refresh completion and dispatch freshness is
        recomputed for ALL candidates still under consideration (retained AND
        refreshed; a pre-refresh `fresh=true` verdict is never preserved), and
        eligibility is re-run over that post-refresh set. The refresh runs at
        most once (no second refresh loop). Unstamped offers fail closed
        (offers.dispatch_fresh).
        """
        if not eligible:
            return None
        # refreshed offers can share their stale predecessor's offer_id (the id
        # hashes node/endpoint/model, not the observation), so "new" is tracked
        # by OBJECT identity, never by offer_id.
        original_objs = {id(o) for o in eligible}

        def _select(cands: list[dict], now_iso: str, *, record: bool):
            kept, failed = [], []
            for off in cands:
                if O.dispatch_fresh(off, now=now_iso):
                    el = O.eligible(off, node, graph=self.graph, current_footprints=cf,
                                    use_fallback=fb, now=now_iso)
                    if el["ok"]:
                        kept.append(off)
                        continue
                    codes = el["codes"]
                else:
                    codes = ["OFFER_STALE"]
                failed.append((off["offer_id"], codes))
            if record:
                for oid, codes in failed:
                    rejections.append({"offer_id": oid, "stage": "ELIGIBILITY",
                                       "codes": codes})
            return kept, failed

        # phase 1: dispatch-time re-check of the admission-time candidates
        now_iso = self.wall_now()
        kept, failed1 = _select(eligible, now_iso, record=False)
        if not failed1:
            return None                              # stage untouched: all fresh
        rec: dict = {"node": node["id"], "dispatch_now": now_iso, "source": "frozen_snapshot",
                     "stale_offer_ids": [oid for oid, _ in failed1],
                     "added_after_refresh": []}
        if self.refresh_offers is not None:
            try:
                refreshed = list(self.refresh_offers(
                    [o for o in eligible if o["offer_id"] in rec["stale_offer_ids"]],
                    snapshot_at) or [])
                rec["source"] = "scoped_refresh"
            except Exception as exc:   # a failed refresh is a refusal, never a stale dispatch
                rec["error"] = f"{type(exc).__name__}: {exc}"
                refreshed = []
            rec["refreshed_returned"] = len(refreshed)
            # R1-K ordering: newly collected evidence is stamped at ITS
            # collection (at/after the pre-refresh instant); the full re-check
            # below evaluates at a NEW now captured at/after refresh completion.
            post = self.wall_now()
            rec["recheck_now"] = post
            cands = kept + [o for o in refreshed
                            if isinstance(o, dict) and not first_error(o, CAPABILITY_SCHEMA)]
            kept, _failed2 = _select(cands, post, record=True)
            rec["added_after_refresh"] = [o["offer_id"] for o in kept
                                               if id(o) not in original_objs]
        # refusal (no refresh source / failed refresh / still stale after the
        # single post-refresh re-check): record every original candidate that
        # did not survive, exactly once.
        survived = {o["offer_id"] for o in kept}
        recorded = {r["offer_id"] for r in rejections}
        for off in eligible:
            if off["offer_id"] not in survived and off["offer_id"] not in recorded:
                rejections.append({"offer_id": off["offer_id"], "stage": "ELIGIBILITY",
                                   "codes": ["OFFER_STALE"]})
        eligible[:] = kept
        return rec

    # ---- node loop -----------------------------------------------------------
    def run(self) -> None:
        self.deadline_mono = self.clock() + self.graph["deadline_s"]
        for nid in G.topo_order(self.graph) or []:
            if self.halt:
                return
            if self.cancelled():
                self.cancel_requested, self.halt = True, "CANCELLED"
                return
            node = self.nodes[nid]
            outcomes, gates = self.view()
            if not G.evaluate(node.get("when"), outcomes, gates):
                self._skip(nid, "WHEN_NOT_SATISFIED")
                continue
            texts, omitted, missing = {"$input": self.env["text"]}, set(), None
            for inp in node["prompt"]["inputs"]:
                if inp["ref"] == "$input":
                    continue
                t = self.usable_text(G.ref_node(inp["ref"]))
                if t is not None:
                    texts[inp["ref"]] = t
                elif inp.get("on_missing") == "OMIT_INPUT":
                    omitted.add(inp["ref"])
                else:                      # SKIP_NODE (or no policy: fail closed)
                    missing = inp["ref"]
                    break
            if missing:
                self._skip(nid, "INPUT_MISSING_" + G.ref_node(missing))
                continue
            self._run_node(node, texts, omitted)

    def _skip(self, nid: str, reason: str) -> None:
        self.skipped[nid] = reason
        self.log.emit("NODE_SKIPPED", node=nid, detail={"reason": reason})

    def _run_node(self, node: dict, texts: dict, omitted: set) -> None:
        plan = [("PRIMARY", None)] + [("RETRY", None)] * int(node["retry"]) + \
            [("FALLBACK", i) for i in range(len(node["fallback"]))]
        for seq, (kind, fb) in enumerate(plan, 1):
            if self.cancelled():
                self.cancel_requested, self.halt = True, "CANCELLED"
                return
            rec = self._attempt(node, seq, kind, fb, texts, omitted)
            self.attempts.append(rec)
            out = rec["outcome"]
            if out == "COMPLETED":
                return
            if out in PROTECTED:
                self.halt = "PROTECTED"
                return
            if out == "CANCELLED":
                self.cancel_requested, self.halt = True, "CANCELLED"
                return
            if out == "DEADLINE_REFUSED":
                self.halt = "DEADLINE"
                return

    # ---- one attempt ---------------------------------------------------------
    def _attempt(self, node: dict, seq: int, kind: str, fb: int | None, texts: dict, omitted: set) -> dict:
        nid = node["id"]
        att_id = f"att_{nid}_{seq}"
        select = node["select"] if fb is None else node["fallback"][fb]["select"]
        limits = dict(node["limits"])
        timeout = node["timeout_s"]
        if fb is not None:
            limits.update(node["fallback"][fb].get("limits", {}))
            timeout = node["fallback"][fb].get("timeout_s", timeout)
        rec = {"schema": "sb.attempt/v1", "attempt_id": att_id, "node": nid, "seq": seq, "kind": kind,
               "offer_id": None, "footprint": None, "dispatch_class": "UNDISPATCHED", "outcome": None,
               "code": None, "output": {"completion": "NONE", "result_id": None, "streamed": False},
               "gates": {}, "accounting": {"wire_bytes_observed": 0, "provider_usage": None,
                                           "usage_provenance": "NO_REQUEST_SENT"},
               "selection": {"role": select["role"], "constraints": dict(select["constraints"]),
                             "use_fallback": fb, "limits": limits, "timeout_s": timeout},
               "dispatch": {}}
        if kind == "FALLBACK":
            self.log.emit("FALLBACK_USED", node=nid, attempt_id=att_id,
                          detail={"fallback_index": fb, "after_seq": seq - 1})

        # ---- selection (enforced budget window starts here) -------------------
        sel_start = self.clock()
        snapshot_at = self.wall_now()
        try:
            offers = list(self.offer_source(snapshot_at) or [])
            source_error = None
        except Exception as exc:  # the source is the caller's; its failure is not an offer
            offers, source_error = [], f"{type(exc).__name__}: {exc}"
        cf = self.current_footprints()
        rejections, eligible = [], []
        for off in offers:
            err = first_error(off, CAPABILITY_SCHEMA)
            if err:
                rejections.append({"offer_id": off.get("offer_id") if isinstance(off, dict) else None,
                                   "stage": "SCHEMA", "codes": ["OFFER_SCHEMA_INVALID"], "detail": err})
                continue
            el = O.eligible(off, node, graph=self.graph, current_footprints=cf, use_fallback=fb)
            if el["ok"]:
                eligible.append(off)
            else:
                rejections.append({"offer_id": off["offer_id"], "stage": "ELIGIBILITY", "codes": el["codes"]})
        # R1.1-A: no node dispatches on evidence older than the freshness
        # window at dispatch time — re-check, scoped-refresh or refuse.
        refresh = self._dispatch_freshness(eligible, node, fb, cf, snapshot_at, rejections)
        try:
            rendered = render(node, envelope=self.env, texts=texts, omitted=omitted)
            render_refusal = None
        except RenderRefused as r:
            rendered, render_refusal = None, {"reason": r.reason, "detail": r.detail}
        ranked = O.rank(eligible, select["role"], self.roles_doc)
        chosen = endpoint = verdict = reval = None
        for off in ranked if rendered is not None else []:
            ep = None
            try:
                ep = self.resolve_endpoint(off)
            except Exception as exc:
                rejections.append({"offer_id": off["offer_id"], "stage": "ENDPOINT",
                                   "codes": ["CAPABILITY_UNAVAILABLE"],
                                   "detail": f"resolver error {type(exc).__name__}"})
                continue
            if not isinstance(ep, dict) or not isinstance(ep.get("worker"), dict) \
                    or not isinstance(ep.get("serving_scope"), dict):
                rejections.append({"offer_id": off["offer_id"], "stage": "ENDPOINT",
                                   "codes": ["CAPABILITY_UNAVAILABLE"], "detail": "ENDPOINT_UNRESOLVED"})
                continue
            fold = bool(ep["worker"].get("fold_system_into_user"))
            if ep["serving_scope"].get("fold_system_into_user") is not fold:
                rejections.append({"offer_id": off["offer_id"], "stage": "ENDPOINT",
                                   "codes": ["DECLARATION_SCOPE_MISMATCH"],
                                   "detail": "worker fold_system_into_user differs from serving scope"})
                continue
            scope = rendering_scope(ep["serving_scope"], node["prompt"]["system_template"],
                                    self.env.get("system_text") or "")
            v = B.evaluate(input_bytes=rendered_input_bytes(rendered, fold_system_into_user=fold),
                           output_reserve_tokens=limits["max_output_tokens"],
                           capacity=off["static"].get("context"), scope=scope,
                           declarations=self.declarations, exact_input_tokens=self.exact_tokens)
            if v["verdict"] != "FITS_PROVEN":
                rejections.append({"offer_id": off["offer_id"], "stage": "BUDGET", "codes": [v["code"]],
                                   "budget": v})
                continue
            ra = None
            if nid in self.assumptions:
                ra = B.revalidate_assumption(self.assumptions[nid], capacity=off["static"].get("context"),
                                             scope=scope, declarations=self.declarations)
                if not ra["ok"]:
                    rejections.append({"offer_id": off["offer_id"], "stage": "ASSUMPTION",
                                       "codes": [ra["code"]], "reasons": ra["reasons"]})
                    continue
            chosen, endpoint, verdict, reval = off, ep, v, ra
            break
        sel_done = self.clock()
        rec["selection"].update(snapshot_at=snapshot_at, offers_seen=len(offers), source_error=source_error,
                                ranked=[o["offer_id"] for o in ranked], rejections=rejections,
                                refresh=refresh,
                                render=render_refusal or {"blocks": rendered["blocks"],
                                                          "system_bytes": rendered["system_bytes"],
                                                          "user_bytes": rendered["user_bytes"]})
        if chosen is None:
            if render_refusal is not None:
                rec.update(outcome="CONTEXT_REFUSED", code=None)
            else:
                ctx = [c for r in rejections if r["stage"] in ("BUDGET", "ASSUMPTION", "ENDPOINT")
                       for c in r["codes"] if c in CONTEXT_CODES]
                if ctx:
                    rec.update(outcome="CONTEXT_REFUSED", code=ctx[0])
                else:
                    elig = [r for r in rejections if r["stage"] == "ELIGIBILITY"]
                    stale = bool(offers) and len(elig) == len(offers) and \
                        all("OFFER_STALE" in r["codes"] for r in elig)
                    rec.update(outcome="CAPABILITY_UNAVAILABLE",
                               code="OFFER_STALE" if stale else "CAPABILITY_UNAVAILABLE")
            return self._finish(rec)

        rec.update(offer_id=chosen["offer_id"], footprint=chosen["footprint"])
        rec["selection"].update(offer_node=chosen["node"],
                                observed_model=chosen["realization"]["observed_model"],
                                identity_evidence=chosen["realization"]["identity_evidence"],
                                budget=verdict, assumption=reval)
        self.log.emit("NODE_SELECTED", node=nid, attempt_id=att_id,
                      detail={"offer_id": chosen["offer_id"], "host": chosen["node"], "kind": kind,
                              "seq": seq, "observed_model": chosen["realization"]["observed_model"]})

        # ---- dispatch authorization (enforced selection budget + remaining time)
        auth = D.authorize_dispatch(graph_deadline_mono=self.deadline_mono, selection_started_mono=sel_start,
                                    selection_completed_mono=sel_done, now_mono=self.clock(),
                                    selection_budget_s=self.graph["timing"]["selection_budget_s"],
                                    timeout_s=timeout, tolerance_s=self.graph["timing"]["tolerance_s"])
        rec["selection"]["authorization"] = auth
        if not auth["authorized"]:
            rec.update(outcome="DEADLINE_REFUSED", code=auth["code"])
            return self._finish(rec)

        # ---- dispatch-boundary freshness (R1.1b item 1, fail-early) ---------
        # ALL non-dispatch preparation (rendering, endpoint resolution, budget,
        # assumption revalidation, deadline authorization) is COMPLETE above;
        # only dict building and log emits remain before the transport call.
        # The check captures a NOW at this boundary and recomputes the SAME
        # 0 <= age <= 10 s contract from the offer's own observed_at — never a
        # previously-computed boolean — and refuses BEFORE inference if the
        # selected offer aged out during selection. No refresh happens here:
        # the refresh opportunity was the earlier bounded scoped refresh only
        # (no second refresh loop at the dispatch boundary).
        # R1.1c: the production guarded transport may still block after this
        # point (reservation acquisition, fleet-policy read, dispatch
        # marking), so this is the CHEAP FAIL-EARLY check. The AUTHORITATIVE
        # literal-send decision is the pre_send_freshness callback below,
        # evaluated inside the transport immediately before the HTTP send
        # under the SAME single policy (offers.dispatch_fresh).
        final_now = self.wall_now()
        if not O.dispatch_fresh(chosen, now=final_now):
            rec["selection"]["final_freshness"] = {"now": final_now, "ok": False, "boundary": "executor"}
            rejections.append({"offer_id": chosen["offer_id"], "stage": "ELIGIBILITY",
                               "codes": ["OFFER_STALE"]})
            rec["selection"]["rejections"] = rejections
            rec.update(outcome="CAPABILITY_UNAVAILABLE", code="OFFER_STALE")
            return self._finish(rec)
        rec["selection"]["final_freshness"] = {"now": final_now, "ok": True, "boundary": "executor"}

        # ---- one guarded, bounded attempt ------------------------------------
        worker = dict(endpoint["worker"])
        worker["max_tokens"] = limits["max_output_tokens"]
        worker["system"] = rendered["system"]
        tlimits = {"max_wire_bytes": limits["max_wire_bytes"], "max_output_bytes": limits["max_output_bytes"],
                   "max_events": max_events_for(limits["max_output_tokens"])}

        def on_chunk(text: str) -> None:
            self.log.emit("NODE_STREAM", node=nid, attempt_id=att_id,
                          chunk_bytes=len(text.encode("utf-8")))

        self.log.emit("NODE_STARTED", node=nid, attempt_id=att_id,
                      detail={"stream": bool(node["stream"]), "timeout_s": timeout})
        try:
            tr = self.transport(worker, rendered["user"], system=rendered["system"], stream=bool(node["stream"]),
                                deadline_ts=auth["must_end_by_mono"], attempt_id=att_id,
                                cancelled=self.cancelled, limits=tlimits,
                                on_chunk=on_chunk if node["stream"] else None,
                                pre_send_freshness=(lambda: self.pre_send_freshness(chosen))
                                if self.pre_send_freshness is not None else None)
        except self.refusal_exceptions as exc:
            # declared pre-dispatch refusal of the guarded boundary: nothing was sent
            rec.update(outcome="GUARD_REFUSED", dispatch_class="UNDISPATCHED")
            rec["dispatch"] = {"error": f"{type(exc).__name__}: {exc}", "guard": "REFUSED_BY_EXCEPTION"}
            return self._finish(rec)
        except Exception as exc:
            # unknown failure at the guarded boundary: dispatch cannot be excluded
            rec.update(outcome="GUARD_UNCERTAIN", dispatch_class="POTENTIALLY_DISPATCHED")
            rec["dispatch"] = {"error": f"{type(exc).__name__}: {exc}", "guard": "UNCERTAIN_BY_EXCEPTION"}
            return self._finish(rec)
        ps_refusal = next((op for op in (tr.get("guard_ops") or [])
                           if op.get("op") == "pre_send_freshness"
                           and op.get("status") == "refused"), None)
        if tr.get("outcome") == "GUARD_REFUSED" and ps_refusal is not None:
            # R1.1c: the AUTHORITATIVE literal-send freshness check (inside the
            # transport, after all reservation/policy/transport preparation)
            # refused the selected offer immediately before the HTTP send.
            # Preserve the truthful OFFER_STALE refusal semantics: the record
            # reflects the transport's own UNDISPATCHED accounting (zero send,
            # guard_ops proving the boundary order); no refresh, retry or
            # alternate dispatch exists, and the caller's reservation cleanup
            # has already run inside the transport's guard stack.
            rec["selection"]["final_freshness"] = {"ok": False, "boundary": "transport",
                                                    "reason": ps_refusal.get("detail")}
            rec.update(outcome="CAPABILITY_UNAVAILABLE",
                       code=ps_refusal.get("detail") or "OFFER_STALE",
                       dispatch_class="UNDISPATCHED")
            rec["dispatch"] = {"error": tr.get("error"),
                               "guard_ops": tr.get("guard_ops") or [],
                               "guard_errors": tr.get("guard_errors") or [],
                               "callback_errors": tr.get("callback_errors") or [],
                               "guard": "PRE_SEND_FRESHNESS_REFUSED"}
            return self._finish(rec)
        return self._adapt(rec, tr, chosen, node)

    def _adapt(self, rec: dict, tr: dict, offer: dict, node: dict) -> dict:
        outcome = tr.get("outcome")
        if outcome not in ATTEMPT_OUTCOMES:
            outcome = "TRANSPORT_FAILED"
        completion = tr.get("completion") if tr.get("completion") in ("COMPLETE", "PREFIX", "NONE") else "NONE"
        acc = tr.get("accounting") or {}
        usage = acc.get("provider_usage")
        rec.update(outcome=outcome, code=tr.get("code"),
                   dispatch_class=tr.get("dispatch_class") or "POTENTIALLY_DISPATCHED")
        rec["output"] = {"completion": completion, "result_id": None, "streamed": bool(tr.get("streamed"))}
        rec["accounting"] = {**acc, "wire_bytes_observed": int(acc.get("wire_bytes_observed") or 0),
                             "provider_usage": usage,
                             "usage_provenance": ("PROVIDER_REPORTED" if usage is not None else
                                                  "NO_REQUEST_SENT" if rec["dispatch_class"] == "UNDISPATCHED" else
                                                  "NOT_REPORTED_BY_PROVIDER" if completion == "COMPLETE" else
                                                  "UNKNOWN_PREFIX_ONLY" if completion == "PREFIX" else
                                                  "NO_RESPONSE_OBSERVED")}
        rec["dispatch"] = {"http_status": tr.get("http_status"), "content_type": tr.get("content_type"),
                           "returned_model": tr.get("returned_model"), "finish_reason": tr.get("finish_reason"),
                           "error": tr.get("error"), "guard_ops": tr.get("guard_ops") or [],
                           "guard_errors": tr.get("guard_errors") or [],
                           "callback_errors": tr.get("callback_errors") or [],
                           "hash_scope": tr.get("hash_scope"), "content_sha256": tr.get("content_sha256"),
                           "stream_result_id": tr.get("stream_result_id"), "transport": tr.get("transport")}
        text = tr.get("content_text")
        if outcome == "COMPLETED":
            expected = offer["realization"]["observed_model"]
            returned = tr.get("returned_model")
            if returned and expected and str(returned).casefold() != str(expected).casefold():
                rec.update(outcome="MODEL_CHANGED", code=None)
                rec["dispatch"]["model_check"] = {"expected": expected, "returned": returned}
                return self._finish(rec)
            rec["dispatch"]["model_check"] = {"expected": expected, "returned": returned,
                                              "verified": bool(returned)}
            try:
                answer = self._gates(rec, node, text or "", completion, tr.get("finish_reason"))
            except GT.GateError as exc:
                rec.update(outcome="BAD_RESPONSE", code=None)
                rec["dispatch"]["gate_error"] = str(exc)
                return self._finish(rec)
            rid = "res_" + rec["attempt_id"]
            rec["output"]["result_id"] = rid
            self.outputs[rid] = {"text": text or "", "answer": answer if answer is not None else (text or ""),
                                 "partial": False}
        elif completion == "PREFIX" and text:
            rid = "res_" + rec["attempt_id"]           # observed prefix: only ever a partial candidate
            rec["output"]["result_id"] = rid
            self.outputs[rid] = {"text": text, "answer": text, "partial": True}
        return self._finish(rec)

    def _gates(self, rec: dict, node: dict, text: str, completion: str, finish_reason) -> str | None:
        answer = None
        for g in node["gates"]:
            kind, params = g["kind"], g["params"]
            if kind == "completed_v1":
                rec["gates"][kind] = GT.completed_v1(text, completion=completion, finish_reason=finish_reason)
            elif kind == "grounded_issues_v1":
                against = params.get("against", "$input")
                primary = self.env["text"] if against == "$input" else self.usable_text(G.ref_node(against))
                if primary is None:
                    raise GT.GateError("AGAINST_UNAVAILABLE")
                r = GT.grounded_issues_v1(text, primary, max_issues=params.get("max_issues", 4))
                rec["gates"][kind] = r["outcome"]
                self.gate_detail[rec["attempt_id"]] = {"grounded_issue_ids": r["issue_ids"]}
            elif kind == "verified_revision_v1":
                src = self._latest().get(params.get("issues_from"))
                ids = (self.gate_detail.get(src["attempt_id"], {}).get("grounded_issue_ids", [])
                       if src else [])
                reqs = list(self.env.get("requirements") or []) if params.get("preserve_requirements") else []
                r = GT.verified_revision_v1(text, review_issue_ids=ids, requirements=reqs)
                rec["gates"][kind] = r["outcome"]
                if r["outcome"] == "PASS":
                    answer = r["answer"]
            else:  # validate() already refused unknown gate kinds
                raise GT.GateError("UNKNOWN_GATE_" + kind)
        if rec["attempt_id"] in self.gate_detail:
            rec["dispatch"]["grounded_issue_ids"] = self.gate_detail[rec["attempt_id"]]["grounded_issue_ids"]
        return answer

    def _finish(self, rec: dict) -> dict:
        err = first_error(rec, ATTEMPT_SCHEMA)
        if err:
            raise AssertionError(f"executor produced an invalid attempt record: {err}")
        detail = {"outcome": rec["outcome"], "code": rec["code"], "dispatch_class": rec["dispatch_class"],
                  "completion": rec["output"]["completion"]}
        if rec["outcome"] == "COMPLETED":
            self.log.emit("NODE_COMPLETED", node=rec["node"], attempt_id=rec["attempt_id"], detail=detail)
        else:
            self.log.emit("NODE_FAILED", node=rec["node"], attempt_id=rec["attempt_id"], detail=detail)
        if rec["gates"]:
            self.log.emit("NODE_GATED", node=rec["node"], attempt_id=rec["attempt_id"], detail=dict(rec["gates"]))
        return rec


# ---------------------------------------------------------------- public ---
def execute(graph: dict, envelope: dict, *, offer_source: Callable[[str], list],
            resolve_endpoint: Callable[[dict], dict | None], budget_evidence: dict,
            guarded_transport: Callable[..., dict], roles_doc: dict,
            clock: Callable[[], float] = time.monotonic, wall_now: Callable[[], str] = _utc_now,
            cancelled: Callable[[], bool] | None = None, refusal_exceptions: tuple = (),
            event_capacity: int | None = None,
            refresh_offers: Callable[[list, str], list] | None = None,
            pre_send_freshness: Callable[[dict], Any] | None = None) -> dict:
    """Execute one DIRECT / CRITIQUE / REFINE graph. Every dependency is explicit.

    offer_source(now_iso) -> [sb.capability/v1]   fresh snapshot, called per attempt
    refresh_offers(stale_offers, snapshot_at) -> [sb.capability/v1]   R1.1-A scoped
        re-collection for ONLY the nodes of the offers that went stale at
        dispatch time; re-projected offers are re-checked for freshness and
        eligibility before use. Omitted -> a dispatch-time-stale stage is
        refused (OFFER_STALE); evidence is never widened to cover it.
    resolve_endpoint(offer) -> {"worker": trusted transport profile,
                                "serving_scope": {realization_key, backend, runtime_version,
                                                  chat_template_digest, fold_system_into_user,
                                                  template_kwargs}} | None
    budget_evidence = {"declarations": [TOKENIZER_BOUND / OVERHEAD ...], "exact_input_tokens": None}
    guarded_transport(worker, user_text, *, system, stream, deadline_ts, attempt_id, cancelled,
                      limits, on_chunk) -> fabric_transport attempt record. It must carry its own
        guard (e.g. fabric_transport.attempt.guarded_attempt with a guard, or the reservation
        adapter). Exceptions in refusal_exceptions are pre-dispatch refusals (GUARD_REFUSED);
        any other exception is GUARD_UNCERTAIN. Both halt the graph.
    clock: monotonic seconds shared with the transport's deadline_ts.

    pre_send_freshness (R1.1c, optional) is the AUTHORITATIVE literal-send
    freshness decision for the selected offer, evaluated inside the guarded
    transport AFTER all potentially blocking reservation/policy preparation
    and IMMEDIATELY BEFORE the HTTP worker send; pre_send_freshness(offer)
    returns None when the offer is still fresh, a truthy refusal reason when
    it is not (or raises for a fail-closed uncertainty). The executor's own
    dispatch-boundary check above remains the cheap fail-early check; the
    transport-boundary decision is the final authority for the 0 <= age <= 10 s
    contract — the ONE policy owner is offers.dispatch_fresh, never the
    transport. No refresh runs at this boundary: stale there is a refusal and
    nothing else. Omitted -> the transport performs no extra freshness read
    (the executor-side check still applies).
    """
    for name, dep in (("offer_source", offer_source), ("resolve_endpoint", resolve_endpoint),
                      ("guarded_transport", guarded_transport)):
        if not callable(dep):
            raise ValueError(f"{name} must be supplied explicitly; there is no default")
    if not isinstance(budget_evidence, dict):
        raise ValueError("budget_evidence must be supplied explicitly (may be empty, never defaulted)")
    run = _Run(graph, envelope, offer_source=offer_source, resolve_endpoint=resolve_endpoint,
               budget_evidence=budget_evidence, guarded_transport=guarded_transport, roles_doc=roles_doc,
               clock=clock, wall_now=wall_now, cancelled=cancelled, refusal_exceptions=refusal_exceptions,
               event_capacity=event_capacity, refresh_offers=refresh_offers,
               _pre_send_freshness=pre_send_freshness)
    v = validate(graph)
    reason = None
    if not v["ok"]:
        reason = (v["code"], v["detail"])
    elif _unsupported_reason(graph):
        reason = ("UNSUPPORTED_GRAPH_SHAPE", _unsupported_reason(graph))
    elif _envelope_error(graph, envelope):
        reason = ("ENVELOPE_INVALID", _envelope_error(graph, envelope))
    if reason is not None:
        run.log.emit("GRAPH_REJECTED", detail={"code": reason[0], "detail": reason[1][:400]})
        return {"schema": RUN_SCHEMA, "accepted": False, "validation": v, "rejection": reason[0],
                "result": None, "answer": None, "annotations": [], "attempts": [], "skipped": {},
                "events": run.log.events, "events_dropped": run.log.dropped}
    run.log.emit("GRAPH_ACCEPTED", detail={"graph_id": graph.get("graph_id"), "template": graph.get("template"),
                                           "wcet_s": v["wcet_s"], "planned_attempts": v["planned_attempts"],
                                           "deadline_s": graph["deadline_s"]})
    run.run()
    result = C.resolve(graph, run.attempts, skipped=run.skipped, cancel_requested=run.cancel_requested)
    err = first_error(result, RESULT_SCHEMA)
    if err:
        raise AssertionError(f"commit.resolve produced an invalid result: {err}")
    answer, annotations = None, []
    if result["commit"]:
        c = result["commit"]
        out = run.outputs[c["result_id"]]
        answer = {"text": out["answer"], "node": c["node"], "attempt_id": c["attempt_id"],
                  "basis": c["basis"], "partial": c["partial"], "state": result["state"],
                  "content_trust": result["content_trust"], "authority": result["authority"]}
        for ann in result.get("annotations", []):
            annotations.append({**ann, "text": run.outputs[ann["result_id"]]["text"],
                                "content_trust": "UNTRUSTED_MODEL_OUTPUT"})
        run.log.emit("GRAPH_COMMITTED", node=c["node"], attempt_id=c["attempt_id"],
                     detail={"basis": c["basis"], "partial": c["partial"], "warnings": list(result["warnings"])})
    terminal = {"COMPLETED": "GRAPH_COMPLETED", "DEGRADED": "GRAPH_DEGRADED", "FAILED": "GRAPH_FAILED",
                "CANCELLED": "GRAPH_CANCELLED"}[result["state"]]
    run.log.emit(terminal, detail={"state": result["state"], "terminal_code": result["terminal_code"],
                                   "halt": run.halt})
    for ev in run.log.events:
        e = first_error(ev, EVENT_SCHEMA)
        if e:
            raise AssertionError(f"invalid event: {e}")
    return {"schema": RUN_SCHEMA, "accepted": True, "validation": v, "rejection": None, "result": result,
            "answer": answer, "annotations": annotations, "attempts": run.attempts, "skipped": run.skipped,
            "halt": run.halt, "events": run.log.events, "events_dropped": run.log.dropped,
            "labels": {"authority": "NONE", "content_trust": "UNTRUSTED_MODEL_OUTPUT",
                       "execution": "SEQUENTIAL_IN_PROCESS"}}
