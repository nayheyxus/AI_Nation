"""Capability offer projection and per-attempt eligibility. Pure.

Inputs are plain rows the caller already holds (auto_route availability rows
plus the caller's admission decision), an sb.occupancy/v1 projection and the
curated roles document. Static capability, current availability and policy
permission are computed separately and never merged into one boolean.

Policy permission is PROJECTED from caller-supplied admission evidence
(node rows: `admission_state`; SB-DIST: the subject-bound `admission` record,
see dist_policy()). Availability never grants permission, and missing,
malformed, stale or inapplicable evidence yields permitted=False with an
explicit reason. A positive projection is an eligibility input only: it does
NOT replace the future executor's admission leases or reservation guards,
which must still run at dispatch time.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime

from fabric import placement
from fabric.codes import CODES
from fabric.contracts import IDENTITY_STRENGTH

IDENTITY_COMPLETE_KEYS = ("model_id", "model_sha256", "quantization", "backend", "runtime_version",
                          "node", "hardware", "context", "settings")
DIST_NODE = "SUPERBRAIN-DIST"
# Mirrors control-center/adapters/intelligence_admission.py STATES (+ SELECTABLE from
# describe_external) at 12f5895. PERMITTING states are those the legacy admission
# treats as selectable/available; BUSY is an availability fact, not a policy denial.
ADMISSION_STATES = ("AVAILABLE", "SELECTABLE", "BUSY", "RESERVED", "OPERATOR_STOPPED", "UNMANAGED",
                    "OWNERSHIP_UNKNOWN", "UNHEALTHY", "OFFLINE", "STOPPED", "CONFLICTING_WORKLOAD")
PERMITTING_STATES = ("AVAILABLE", "SELECTABLE", "BUSY")


def _age(observed_at, now) -> float | None:
    try:
        return (datetime.fromisoformat(str(now)) - datetime.fromisoformat(str(observed_at))).total_seconds()
    except (TypeError, ValueError):
        return None


def _exact_complete(p) -> bool:
    return isinstance(p, dict) and all(p.get(k) is not None for k in IDENTITY_COMPLETE_KEYS)


def offer_id(node, endpoint_ref, observed_model, exact_profile) -> str:
    digest = json.dumps(exact_profile, sort_keys=True) if exact_profile else ""
    raw = "|".join(str(x) for x in (node, endpoint_ref, observed_model, digest))
    return "off_" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def _roles(model, roles_doc, accepted, exact_profile) -> list[dict]:
    out = [{"role": r, "basis": "CURATED"} for r in roles_doc.get("models", {}).get(str(model or "").casefold(), [])]
    if _exact_complete(exact_profile):
        for rec in accepted or []:
            if (isinstance(rec, dict) and rec.get("tier") == "ACCEPTED" and rec.get("identity") == exact_profile
                    and rec.get("eligible") is True and rec.get("role") in ("GENERAL", "CODE", "CRITIC", "SYNTHESIZER")):
                out = [o for o in out if o["role"] != rec["role"]]
                out.append({"role": rec["role"], "basis": "ACCEPTED", "evidence_id": str(rec.get("id"))})
    return sorted(out, key=lambda o: o["role"])


def dist_policy(dist_row: dict, *, now: str, freshness_s: float) -> dict:
    """Policy permission for the SB-DIST offer from its subject-bound admission record.

    Expected dist_row["admission"]:
        {"subject": {"node": "SUPERBRAIN-DIST", "observed_model": <dist_row observed_model>},
         "state": <one of ADMISSION_STATES>, "observed_at": <ISO-8601>, "source": <str>}
    Outcomes (all schema-valid, explicit):
        missing                           -> POLICY_EVIDENCE_MISSING
        malformed (shape/type/unknown)    -> POLICY_EVIDENCE_MALFORMED
        wrong subject or stale            -> POLICY_EVIDENCE_INAPPLICABLE
        known non-permitting state        -> OFFER_NOT_PERMITTED (+ ADMISSION_STATE_<state>)
        permitting state, applicable      -> permitted
    """
    ev = dist_row.get("admission") if isinstance(dist_row, dict) else None
    if ev is None:
        return {"permitted": False, "reasons": ["POLICY_EVIDENCE_MISSING"]}
    if (not isinstance(ev, dict) or not isinstance(ev.get("subject"), dict)
            or not isinstance(ev.get("state"), str) or ev["state"] not in ADMISSION_STATES
            or not isinstance(ev.get("observed_at"), str)):
        return {"permitted": False, "reasons": ["POLICY_EVIDENCE_MALFORMED"]}
    subject = ev["subject"]
    if subject.get("node") != DIST_NODE or subject.get("observed_model") != dist_row.get("observed_model") \
            or not dist_row.get("observed_model"):
        return {"permitted": False, "reasons": ["POLICY_EVIDENCE_INAPPLICABLE", "SUBJECT_MISMATCH"]}
    age = _age(ev["observed_at"], now)
    if age is None or not 0 <= age <= freshness_s:
        return {"permitted": False, "reasons": ["POLICY_EVIDENCE_INAPPLICABLE", "STALE_OR_UNPARSEABLE"]}
    if ev["state"] not in PERMITTING_STATES:
        return {"permitted": False, "reasons": ["OFFER_NOT_PERMITTED", "ADMISSION_STATE_" + ev["state"]]}
    return {"permitted": True, "reasons": []}


def project_offers(rows: list[dict], *, roles_doc: dict, accepted_records: list[dict] | None,
                   occupancy: dict, now: str, freshness_s: float = 10.0,
                   dist_row: dict | None = None) -> list[dict]:
    offers = []
    occ_nodes = (occupancy or {}).get("nodes", {})
    for row in rows or []:
        node = row.get("node")
        observed, configured = row.get("observed_model"), row.get("configured_model")
        exact = row.get("exact_profile") if _exact_complete(row.get("exact_profile")) else None
        age = _age(row.get("observed_at"), now)
        fresh = age is not None and 0 <= age <= freshness_s
        occ = occ_nodes.get(node)
        reasons_av: list[str] = []
        if not fresh:
            state = "UNKNOWN"; reasons_av.append("OFFER_STALE")
        elif not isinstance(occ, dict) or occ.get("status") != "FREE":
            state = "UNAVAILABLE"
            reasons_av += (occ or {}).get("codes") or ["SB_STATE_UNRESOLVED"]
        elif row.get("admission_state") in ("AVAILABLE", "SELECTABLE"):
            state = "BUSY" if int(row.get("in_flight") or 0) >= 1 else "AVAILABLE"
        elif row.get("admission_state") == "BUSY":
            state = "BUSY"
        else:
            state = "UNAVAILABLE"; reasons_av.append(str(row.get("admission_state") or "ADMISSION_UNKNOWN"))
        reasons_pol = []
        if row.get("admission_state") not in ("AVAILABLE", "SELECTABLE", "BUSY"):
            reasons_pol.append("OFFER_NOT_PERMITTED")
        if not observed or str(observed).casefold() != str(configured or "").casefold():
            reasons_pol.append("OBSERVED_MODEL_NOT_PINNED")
        identity = "exact_profile" if exact else (row.get("identity_evidence") if row.get("identity_evidence")
                                                   in ("loaded_endpoint", "chat_probe_pin") else "none")
        offers.append({
            "schema": "sb.capability/v1",
            "offer_id": offer_id(node, row.get("endpoint_ref"), observed, exact),
            "node": node, "footprint": [node] if isinstance(node, str) and node else None,
            "realization": {"observed_model": observed, "configured_model": configured,
                            "identity_evidence": identity, "exact_profile": exact,
                            "companion_ref": None, "status": "RESOLVED" if exact else "UNRESOLVED"},
            "static": {"backend": row.get("backend"), "endpoint_ref": row.get("endpoint_ref"),
                       "context": row.get("context") or {"n_ctx": None, "n_ctx_basis": None},
                       "latency_class": roles_doc.get("latency_class", {}).get(str(observed or "").casefold()),
                       "performance": row.get("performance"), "in_flight": int(row.get("in_flight") or 0)},
            "roles": _roles(observed, roles_doc, accepted_records, exact),
            "availability": {"state": state, "observed_at": row.get("observed_at"), "fresh": fresh,
                             "reasons": reasons_av},
            "policy": {"permitted": not reasons_pol, "reasons": reasons_pol},
        })
    dist_state = ((occupancy or {}).get("dist_offer") or {}).get("state", "UNKNOWN")
    if dist_row is not None and dist_state != "ABSENT":
        fp = occupancy.get("footprint") if occupancy.get("footprint_resolved") else None
        state = {"AVAILABLE": "AVAILABLE", "BUSY": "BUSY", "UNAVAILABLE": "UNAVAILABLE"}.get(dist_state, "UNKNOWN")
        model = dist_row.get("observed_model")
        offers.append({
            "schema": "sb.capability/v1",
            "offer_id": offer_id(DIST_NODE, dist_row.get("endpoint_ref"), model, None),
            "node": DIST_NODE, "footprint": fp or None,
            "realization": {"observed_model": model, "configured_model": dist_row.get("configured_model"),
                            "identity_evidence": "sb_session", "exact_profile": None,
                            "companion_ref": None, "status": "UNRESOLVED"},
            "static": {"backend": "LLAMA_CPP_DISTRIBUTED", "endpoint_ref": dist_row.get("endpoint_ref"),
                       "context": dist_row.get("context") or {"n_ctx": None, "n_ctx_basis": None},
                       "latency_class": None, "performance": dist_row.get("performance"),
                       "in_flight": 1 if state == "BUSY" else 0},
            "roles": _roles(model, roles_doc, None, None),
            "availability": {"state": state, "observed_at": None, "fresh": state in ("AVAILABLE", "BUSY"),
                             "reasons": list((occupancy.get("dist_offer") or {}).get("reasons", []))},
            "policy": dist_policy(dist_row, now=now, freshness_s=freshness_s),
        })
    return offers


# SUPERBRAIN R1.1-A (HUMAN GO 2026-10-04): the freshness window is ONE contract
# enforced at BOTH projection and dispatch. This constant restates the same
# value project_offers defaults to; it never widens it.
DISPATCH_FRESHNESS_S = 10.0


def dispatch_fresh(offer: dict, *, now: str, freshness_s: float = DISPATCH_FRESHNESS_S) -> bool:
    """Re-evaluate availability freshness of a PROJECTED offer NOW.

    project_offers freezes `availability.fresh` from the row's observed_at and
    the projection clock. A long graph run can let a much later node attempt
    reuse that frozen verdict after the window has honestly lapsed (the
    demonstrated R1.1 defect: node C dispatched on a >24 s-old snapshot under
    a 10 s contract). This recomputes the SAME rule (age in [0, freshness_s])
    against the current time; it never refreshes evidence, never fabricates a
    newer observed_at and never widens the window — it can only refuse.

    R1.1b: runtime dispatch requires an AUTHORITATIVE observation timestamp.
    An offer whose availability carries no parseable observed_at is NOT
    dispatch-fresh (fail closed) regardless of any frozen projection flag:
    a historical/frozen `fresh` boolean is not dispatch evidence, and no
    timestamp is ever synthesized here. (Offline fixtures that intentionally
    supply timeless offers must pin the run clock AND stamp the offers; the
    live executor boundary never trusts unstamped evidence.)
    """
    av = offer.get("availability") or {}
    if not av.get("fresh"):
        return False
    age = _age(av.get("observed_at"), now)
    if age is None:
        return False
    return 0 <= age <= freshness_s


def _identity_rank(offer) -> int:
    ev = offer["realization"]["identity_evidence"]
    return {"companion_receipt": 2, "exact_profile": 1}.get(ev, 0)


def eligible(offer: dict, node: dict, *, graph: dict, current_footprints: dict,
             use_fallback: int | None = None, now: str | None = None) -> dict:
    """Is `offer` eligible for an attempt of graph node `node`? Pure.

    now (R1.1-A): when supplied, availability freshness is re-evaluated at
    that time (dispatch time) in addition to the frozen projection verdict;
    the window is the same 10 s contract, never widened. Omitted (or None)
    keeps the exact pre-R1.1 behavior for existing callers/tests."""
    select = node["select"] if use_fallback is None else node["fallback"][use_fallback]["select"]
    limits = dict(node["limits"])
    timeout = node["timeout_s"]
    if use_fallback is not None:
        limits.update(node["fallback"][use_fallback].get("limits", {}))
        timeout = node["fallback"][use_fallback].get("timeout_s", timeout)
    codes = []
    av = offer["availability"]
    if not av["fresh"]:
        codes.append("OFFER_STALE")
    elif now is not None and not dispatch_fresh(offer, now=now):
        codes.append("OFFER_STALE")
    if av["state"] != "AVAILABLE":
        codes.append("CAPABILITY_UNAVAILABLE")
    if not offer["policy"]["permitted"]:
        codes.append("OFFER_NOT_PERMITTED")
        # expose the policy-specific registered reason (e.g. POLICY_EVIDENCE_MISSING)
        codes += [r for r in offer["policy"]["reasons"] if r in CODES and r not in codes]
    if select["role"] not in {r["role"] for r in offer["roles"]}:
        codes.append("OFFER_ROLE_MISMATCH")
    c = select["constraints"]
    if "latency_class" in c and offer["static"].get("latency_class") != c["latency_class"]:
        codes.append("OFFER_CONSTRAINT_MISMATCH")
    if "require_identity" in c and _identity_rank(offer) < IDENTITY_STRENGTH.index(c["require_identity"]):
        codes.append("OFFER_CONSTRAINT_MISMATCH")
    if "min_context_tokens" in c:
        ctx = (offer["static"].get("context") or {})
        if ctx.get("n_ctx_basis") != "SLOT_CTX_OBSERVED" or not isinstance(ctx.get("n_ctx"), int) \
                or ctx["n_ctx"] < c["min_context_tokens"]:
            codes.append("OFFER_CONSTRAINT_MISMATCH")
    perf = offer["static"].get("performance")
    if isinstance(perf, dict) and isinstance(perf.get("decode_tok_s"), (int, float)) and perf["decode_tok_s"] > 0 \
            and perf.get("evidence_id"):
        need = limits["max_output_tokens"] / perf["decode_tok_s"] + float(perf.get("ttft_s") or 0)
        if need > timeout:
            codes.append("TIMEOUT_INFEASIBLE_FOR_OFFER")
    pl = placement.check(graph, node["id"], offer["footprint"], current_footprints)
    if not pl["ok"]:
        codes.append(pl["code"])
    return {"ok": not codes, "codes": codes}


def rank(offers: list[dict], role: str, roles_doc: dict) -> list[dict]:
    pref = roles_doc.get("preference", {})
    order = pref.get("GENERAL" if role == "GENERAL" else "SPECIALIST", [])
    nodes = roles_doc.get("node_order", [])

    def key(o):
        basis = next((r["basis"] for r in o["roles"] if r["role"] == role), "CURATED")
        model = str(o["realization"]["observed_model"] or "").casefold()
        return (0 if basis == "ACCEPTED" else 1,
                order.index(model) if model in order else len(order),
                o["static"].get("in_flight", 0),
                nodes.index(o["node"]) if o["node"] in nodes else len(nodes),
                o["offer_id"])
    return sorted(offers, key=key)
