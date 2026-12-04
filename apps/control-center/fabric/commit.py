"""Terminal resolution of a graph run -> sb.result/v1 (correction 3). Pure.

Precedence (evaluated BEFORE ordinary commit/degradation rules):
  1. any attempt GUARD_UNCERTAIN  -> FAILED  PROTECTED_GUARD_UNCERTAIN  (no commit)
  2. any attempt GUARD_REFUSED    -> FAILED  PROTECTED_GUARD_REFUSED    (no commit)
  3. cancellation requested       -> CANCELLED GRAPH_CANCELLED          (no commit)
  4. ordinary rules: first committable prefer node + first matching basis rule;
     else first partial_ok candidate (PARTIAL, DEGRADED);
     else FAILED NO_COMMITTABLE_OUTPUT.

Non-resurrection: an output that was DISCARDED — by a discarding gate, or
superseded by a later attempt of the same node (retry / same-node fallback) —
can never be committed, not even as a partial.

Streams are identified by attempt (stream_id = "str_" + attempt_id). Every
streamed attempt that is not the committed attempt appears in `supersedes`,
including a same-node fallback superseding its own node's earlier stream.

Accounting separates: unused planned slots (never started), UNDISPATCHED
(refused before any request byte was sent), POTENTIALLY_DISPATCHED (a request
may have reached the provider; no response observed), DISPATCHED (a response
was observed: COMPLETE, PREFIX, or NO_OUTPUT for error/empty responses), and
CONTRADICTORY records whose dispatch_class conflicts with their own response
evidence (see classify()). Classification never uses the error `code`.
Contradictory outputs are never committed (disposition DISCARDED,
reason CONTRADICTORY_DISPATCH_RECORD) and are listed in accounting_anomalies.
"""
from __future__ import annotations

from fabric import graph as G
from fabric.contracts import GATES


def stream_id(attempt_id: str) -> str:
    return "str_" + attempt_id


def _latest(attempts: list[dict]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for a in attempts:
        cur = out.get(a["node"])
        if cur is None or a["seq"] > cur["seq"]:
            out[a["node"]] = a
    return out


def _discard_reason(a: dict, node: dict, latest: dict[str, dict]) -> str | None:
    if latest.get(a["node"]) is not a:
        return "SUPERSEDED_BY_LATER_ATTEMPT"
    for gate in node["gates"]:
        if gate["class"] == "DISCARD":
            outcome = a.get("gates", {}).get(gate["kind"])
            if outcome is not None and outcome not in GATES[gate["kind"]]["pass"]:
                return f"GATE_{gate['kind']}_{outcome}"
    return None


def response_evidence(a: dict) -> dict:
    """Evidence that a provider response was received — independent of any error code."""
    acc = a.get("accounting") or {}
    ev = {"wire_bytes_observed": int(acc.get("wire_bytes_observed") or 0),
          "completion": a["output"]["completion"],
          "result_id_present": bool(a["output"].get("result_id")),
          "provider_usage_present": acc.get("provider_usage") is not None}
    ev["any"] = (ev["wire_bytes_observed"] > 0 or ev["completion"] != "NONE"
                 or ev["result_id_present"] or ev["provider_usage_present"])
    return ev


def classify(a: dict) -> tuple[str, str | None]:
    """Accounting bucket from dispatch_class + response evidence (never from `code`).

    UNDISPATCHED            certainly no request left: only valid with NO response evidence
    POTENTIALLY_DISPATCHED  request may have left, no response observed: only valid with NO
                            response evidence
    DISPATCHED              response observed: COMPLETE / PREFIX / NO_OUTPUT (error or empty)
    Records whose class contradicts their own evidence are CONTRADICTORY: they are
    counted separately, reported in `accounting_anomalies`, and never counted as
    certain in either direction.
    """
    dc = a["dispatch_class"]
    ev = response_evidence(a)
    if dc == "UNDISPATCHED":
        return ("contradictory", "UNDISPATCHED_WITH_RESPONSE_EVIDENCE") if ev["any"] else ("undispatched", None)
    if dc == "POTENTIALLY_DISPATCHED":
        return ("contradictory", "POTENTIALLY_DISPATCHED_WITH_RESPONSE_EVIDENCE") if ev["any"] \
            else ("potentially_dispatched", None)
    completion = ev["completion"]
    if completion == "COMPLETE":
        return "dispatched_complete", None
    if completion == "PREFIX":
        return "dispatched_prefix", None
    return "dispatched_no_output", None


def _totals(graph: dict, attempts: list[dict]) -> tuple[dict, list[dict]]:
    planned = sum(G.planned_attempts(n) for n in graph["nodes"])
    t = {"planned_attempt_slots": planned, "unused_attempt_slots": max(0, planned - len(attempts)),
         "undispatched": 0, "potentially_dispatched": 0, "dispatched_complete": 0,
         "dispatched_prefix": 0, "dispatched_no_output": 0, "contradictory": 0,
         "wire_bytes_observed": 0, "attempts_with_unknown_usage": 0,
         "provider_usage_sum": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}}
    anomalies = []
    for a in attempts:
        acc = a.get("accounting") or {}
        t["wire_bytes_observed"] += int(acc.get("wire_bytes_observed") or 0)   # evidence is never erased
        bucket, reason = classify(a)
        t[bucket] += 1
        if bucket == "contradictory":
            ev = response_evidence(a)
            anomalies.append({"attempt_id": a["attempt_id"], "dispatch_class": a["dispatch_class"],
                              "reason": reason, "evidence": {k: v for k, v in ev.items() if k != "any"}})
        if bucket == "undispatched":
            continue
        usage = acc.get("provider_usage")
        if bucket == "dispatched_complete" and isinstance(usage, dict):
            for k in t["provider_usage_sum"]:
                t["provider_usage_sum"][k] += int(usage.get(k) or 0)
        else:
            t["attempts_with_unknown_usage"] += 1
    return t, anomalies


def resolve(graph: dict, attempts: list[dict], *, skipped: dict | None = None,
            cancel_requested: bool = False) -> dict:
    nodes = G.nodes_by_id(graph)
    for a in attempts:
        if a["node"] not in nodes:
            raise ValueError(f"attempt for unknown node {a['node']}")
    per_node = {nid: sum(1 for a in attempts if a["node"] == nid) for nid in nodes}
    for nid, count in per_node.items():
        if count > G.planned_attempts(nodes[nid]):
            raise ValueError(f"{nid}: {count} attempts exceed planned {G.planned_attempts(nodes[nid])}")
    skipped = skipped or {}
    latest = _latest(attempts)

    # node outcomes + gate view (latest attempt only)
    outcomes, gates = {}, {}
    for nid in nodes:
        if nid in skipped:
            outcomes[nid] = "SKIPPED"
        elif nid not in latest:
            outcomes[nid] = "NOT_RUN"
        else:
            outcomes[nid] = "COMPLETED" if latest[nid]["outcome"] == "COMPLETED" else "FAILED"
            for kind, val in (latest[nid].get("gates") or {}).items():
                gates[f"{nid}.{kind}"] = val

    dispositions: dict[str, dict] = {}
    for a in attempts:
        reason = _discard_reason(a, nodes[a["node"]], latest) if a["output"].get("result_id") else None
        if a["output"].get("result_id") and classify(a)[0] == "contradictory":
            reason = "CONTRADICTORY_DISPATCH_RECORD"
        if not a["output"].get("result_id"):
            dispositions[a["attempt_id"]] = {"disposition": "NONE", "reason": None}
        elif reason:
            dispositions[a["attempt_id"]] = {"disposition": "DISCARDED", "reason": reason}
        else:
            dispositions[a["attempt_id"]] = {"disposition": "UNCOMMITTED", "reason": None}

    kinds = {a["outcome"] for a in attempts}
    terminal = None
    if "GUARD_UNCERTAIN" in kinds:
        terminal = ("FAILED", "PROTECTED_GUARD_UNCERTAIN")
    elif "GUARD_REFUSED" in kinds:
        terminal = ("FAILED", "PROTECTED_GUARD_REFUSED")
    elif cancel_requested:
        terminal = ("CANCELLED", "GRAPH_CANCELLED")

    commit = None
    warnings: list[str] = []
    state = None
    if terminal is None:
        res = graph["result"]
        for nid in res["prefer"]:
            a = latest.get(nid)
            if (a is None or outcomes[nid] != "COMPLETED" or a["output"]["completion"] != "COMPLETE"
                    or dispositions[a["attempt_id"]]["disposition"] == "DISCARDED"
                    or gates.get(f"{nid}.completed_v1") not in (None, "COMPLETE")):
                continue
            if any(g["class"] == "DISCARD" and gates.get(f"{nid}.{g['kind']}") not in GATES[g["kind"]]["pass"]
                   for g in nodes[nid]["gates"]):
                continue   # a discarding gate that did not run (or failed) never passes
            rule = next(r for r in res["bases"] if r["commit"] == nid
                        and G.evaluate(r.get("when"), outcomes, gates))
            commit = {"node": nid, "attempt_id": a["attempt_id"], "result_id": a["output"]["result_id"],
                      "basis": rule["basis"], "partial": False}
            state = rule["state"]
            if rule.get("warning"):
                warnings.append(rule["warning"])
            break
        if commit is None:
            for nid in res["partial_ok"]:
                a = latest.get(nid)
                if a is None or not a["output"].get("result_id"):
                    continue
                if dispositions[a["attempt_id"]]["disposition"] == "DISCARDED":
                    continue   # never resurrect discarded output
                is_partial = a["output"]["completion"] == "PREFIX" or \
                    (a["output"]["completion"] == "COMPLETE" and gates.get(f"{nid}.completed_v1") == "PARTIAL")
                if not is_partial:
                    continue
                commit = {"node": nid, "attempt_id": a["attempt_id"], "result_id": a["output"]["result_id"],
                          "basis": "PARTIAL", "partial": True}
                state = "DEGRADED"
                warnings.append("PARTIAL_OUTPUT")
                break
        terminal = (state, None) if commit else ("FAILED", "NO_COMMITTABLE_OUTPUT")

    if commit:
        dispositions[commit["attempt_id"]] = {"disposition": "COMMITTED", "reason": None}
    supersedes = [{"attempt_id": a["attempt_id"], "node": a["node"], "stream_id": stream_id(a["attempt_id"]),
                   "superseded_by": commit["attempt_id"] if commit else None,
                   "reason": ("SAME_NODE_LATER_ATTEMPT" if commit and commit["node"] == a["node"]
                              else "OTHER_NODE_COMMITTED" if commit else terminal[1])}
                  for a in attempts if a["output"].get("streamed") and (not commit or a["attempt_id"] != commit["attempt_id"])]

    annotations = []
    if commit:
        for ann in graph["result"].get("annotations", []):
            a = latest.get(ann["from"])
            if (a and G.evaluate(ann.get("when"), outcomes, gates) and a["output"]["completion"] == "COMPLETE"
                    and dispositions[a["attempt_id"]]["disposition"] != "DISCARDED"):
                annotations.append({"from": ann["from"], "attempt_id": a["attempt_id"],
                                    "result_id": a["output"]["result_id"]})
    totals, anomalies = _totals(graph, attempts)
    if anomalies:
        warnings.append("ACCOUNTING_CONTRADICTION")
    return {"schema": "sb.result/v1", "state": terminal[0], "terminal_code": terminal[1],
            "commit": commit, "authority": "NONE", "side_effects": "NONE",
            "content_trust": "UNTRUSTED_MODEL_OUTPUT", "dispositions": dispositions,
            "supersedes": supersedes, "warnings": warnings, "annotations": annotations,
            "totals": totals, "accounting_anomalies": anomalies}
