"""AI NATION Doctor v0.1: deterministic diagnosis over passive checkpoint facts.

No transport or lifecycle imports. Unknown is never promoted to healthy, an
alias is never exact identity, and an old observation is never current failure.
"""
from __future__ import annotations

from adapters.evidence_contracts import STALE_SECONDS, epoch, identifier, memory_evidence, number
from adapters.performance_evidence import MAX_RECORDS, validate

RANK = {"HIGH": 0, "WARNING": 1, "INFO": 2}
CONTROL_STATES = {"NOT_CONFIGURED", "UNREACHABLE", "DEGRADED", "AUTH_FAILED",
                  "AUTH_DISABLED", "AUTHENTICATED"}
ENGINE_STATES = {"STOPPED", "STARTING", "LOADING", "READY", "ERROR", "UNKNOWN"}


def _object(value):
    if not isinstance(value, dict):
        raise ValueError("expected object")
    return value


def _age(at, now):
    stamp = epoch(at)
    if stamp is None or stamp > epoch(now):
        raise ValueError("invalid observation time")
    return epoch(now) - stamp


def diagnose(snapshot, *, now):
    """Pure bounded report. Each failed section remains visibly inconclusive."""
    if epoch(now) is None:
        raise ValueError("Doctor requires an aware report time")
    findings, checks = [], []

    def add(code, severity, owner, title, facts, why, recommendation):
        findings.append(dict(code=code, severity=severity, owner=owner, title=title,
                             facts=facts, why=why, recommendation=recommendation))

    def invalid(owner, source):
        add("EVIDENCE_INVALID", "WARNING", owner, "Evidence could not be trusted",
            [f"{source}: missing, malformed or unavailable"],
            "This part of the lab cannot be assessed from the available evidence.",
            "Inspect the source evidence and Control Center logs; do not infer healthy state.")

    snapshot = snapshot if isinstance(snapshot, dict) else {}
    try:
        nodes = snapshot["nodes"]
        if not isinstance(nodes, list) or not 1 <= len(nodes) <= 32:
            raise ValueError("inventory")
        ids = [identifier(_object(n)["id"]) for n in nodes]
        if len(set(ids)) != len(ids):
            raise ValueError("duplicate node")
    except (KeyError, ValueError, TypeError):
        nodes = []
        invalid("LAB", "node configuration")

    try:
        traffic = _object(snapshot["traffic"])
        activity = _object(traffic["nodes"])
        stats = _object(traffic["capture"])
        if len(activity) > 32 or any(not number(stats.get(k), integer=True)
                                    for k in ("queued", "dropped", "write_failed", "written")):
            raise ValueError("capture counters")
        if stats["dropped"] or stats["write_failed"]:
            add("CAPTURE_LOSS", "WARNING", "EVIDENCE", "Some evidence was not retained",
                [f"Process lifetime dropped={stats['dropped']}; write_failed={stats['write_failed']}"],
                "History is incomplete; these cumulative counters do not prove a current inference failure.",
                "Inspect evidence queue/storage availability and compare capture counters on a later read.")
    except (KeyError, ValueError, TypeError):
        activity = {}
        invalid("EVIDENCE", "request/capture snapshot")

    try:
        cached = _object(snapshot["cached"])
    except (KeyError, ValueError):
        cached = None
        invalid("REINS", "status cache")

    for node in nodes:
        owner = node["id"]
        start = len(findings)
        try:
            for key in ("enabled", "optional", "reins_optional", "shared_machine"):
                if key in node and type(node[key]) is not bool:
                    raise ValueError("configuration flag")
            if node.get("enabled") is False:
                add("NODE_DISABLED", "INFO", owner, "Node disabled in configuration",
                    ["Configured enabled=false"], "Availability is not expected by this configuration.",
                    "Check the intended node configuration if this machine should participate.")
                checks.append(dict(owner=owner, state="DISABLED", detail="Disabled in configuration"))
                continue
            active = None
            if owner in activity:
                entry = _object(activity[owner])
                active = entry.get("active_requests")
                if not number(active, integer=True):
                    raise ValueError("active request counter")
                if _age(entry.get("sampled_at"), now) > STALE_SECONDS:
                    add("ACTIVITY_STALE", "WARNING", owner, "Request snapshot is stale",
                        [f"sampled_at={entry['sampled_at']}"], "Request counts cannot describe current activity.",
                        "Read Doctor again and inspect the passive request capture if timestamps do not advance.")
                    active = None
            if cached is None:
                checks.append(dict(owner=owner, state="UNKNOWN", detail="Status cache unavailable"))
                continue
            entry = _object(cached[owner]) if owner in cached else {}
            latest = _object(entry["latest"]) if "latest" in entry else {}
            reins = _object(latest["reins"]) if "reins" in latest else {}
            state = reins.get("state")
            if not latest or state == "NOT_CONFIGURED":
                add("NO_PROBE", "INFO", owner, "No control-plane probe evidence",
                    ["No cached probe" if not latest else "REINS state=NOT_CONFIGURED"],
                    "No probe is different from a failed probe; node health remains unknown.",
                    "Check REINS configuration or use the existing operator probe when ready.")
                checks.append(dict(owner=owner, state="UNKNOWN", detail="No control-plane probe evidence"))
                continue
            if not isinstance(state, str) or state not in CONTROL_STATES:
                raise ValueError("control state")
            at = latest.get("probed_at")
            age = _age(at, now)
            stale = age > STALE_SECONDS
            last_success = entry.get("last_success_at")
            if last_success is not None:
                _age(last_success, now)
                if epoch(last_success) > epoch(at):
                    raise ValueError("success newer than latest probe")
            facts = [f"REINS state={state}; observed_at={at}; age_s={round(age, 1)}",
                     f"Last successful observation={last_success or 'not observed'}"]
            if stale:
                add("EVIDENCE_STALE", "WARNING", owner, "Evidence is stale",
                    facts + [f"Freshness threshold={STALE_SECONDS}s"],
                    "The last observation cannot establish what is wrong right now.",
                    "Verify REINS reachability using the existing operator probe and inspect its latest result.")
            optional = node.get("optional") is True or node.get("reins_optional") is True
            other_boot = _confirmed_other_environment(entry.get("environment"))
            if state == "UNREACHABLE" and other_boot:
                add("ENVIRONMENT_INACTIVE", "INFO", owner,
                    f"{other_boot['dispatch']} control plane not expected; {other_boot['active']} is booted",
                    facts + [f"Environment {other_boot['state']} ({other_boot['active']}, authenticated identity "
                             f"{other_boot['age']}); dispatch endpoint belongs to {other_boot['dispatch']}"],
                    "The machine is confirmed booted into its other operating system, so its "
                    f"{other_boot['dispatch']} REINS is intentionally absent. This is not a control-plane failure.",
                    f"No action for {other_boot['dispatch']} REINS. Boot {other_boot['dispatch']} to use its controls.")
            elif state == "UNREACHABLE":
                add("CONTROL_UNREACHABLE", "INFO" if stale or optional else "HIGH", owner,
                    "Last probe could not reach REINS", facts + _environment_facts(entry.get("environment")),
                    "The control plane did not answer. This does not prove the whole machine or inference is down.",
                    "Check the node's connectivity and REINS availability; inspect the next protected probe.")
            elif state in {"AUTH_FAILED", "DEGRADED"}:
                add("PROBE_FAILED", "INFO" if stale else "WARNING", owner,
                    "Protected probe failed", facts,
                    "Reachability alone cannot establish the engine state.",
                    "Check REINS authentication and the protected status response in the existing diagnostics.")
            else:
                engine = _object(latest.get("engine"))
                es = engine.get("state")
                if es is not None and (not isinstance(es, str) or es not in ENGINE_STATES):
                    raise ValueError("engine state")
                healthy = engine.get("engine_healthy")
                if healthy is not None and type(healthy) is not bool:
                    raise ValueError("engine health flag")
                error = engine.get("probe_error")
                if error is not None and not isinstance(error, str):
                    raise ValueError("probe error")
                ef = facts + [f"Engine state={es}; engine_healthy={healthy}"]
                engine_findings_start = len(findings)
                if error:
                    add("PROBE_FAILED", "INFO" if stale else "WARNING", owner, "Engine probe failed",
                        facts + ["engine.probe_error is present"], "Engine state was not established by this probe.",
                        "Inspect the protected engine/status response and REINS diagnostics.")
                elif es == "ERROR":
                    add("ENGINE_ERROR", "INFO" if stale else "HIGH", owner, "Engine reported ERROR", ef,
                        "The engine reported a failure; Doctor does not infer the underlying cause.",
                        "Inspect the engine's last error and recent startup/runtime logs.")
                elif es == "STOPPED":
                    unexpected = active is not None and active > 0 and not stale
                    add("ENGINE_STOPPED_UNEXPECTED" if unexpected else "ENGINE_STOPPED", "WARNING" if unexpected else "INFO",
                        owner, "Engine stopped with tracked requests" if unexpected else "Engine is stopped", ef,
                        "Tracked work suggests a serving expectation." if unexpected else
                        "Enabled configuration alone does not mean this engine should be running.",
                        "Check whether a workload expects this engine and inspect its last transition.")
                elif es in {"STARTING", "LOADING"}:
                    add("ENGINE_TRANSITION", "INFO", owner, "Engine is transitioning", ef,
                        "A transition is not by itself a fault; no duration is inferred.",
                        "Check load progress if this state persists.")
                elif healthy is False:
                    add("ENGINE_UNHEALTHY", "INFO" if stale else "WARNING", owner, "Engine did not report healthy", ef,
                        "The protected engine observation did not establish readiness.",
                        "Check engine state and recent runtime logs in the node detail.")
                elif es != "READY" or healthy is not True:
                    add("ENGINE_UNKNOWN", "INFO", owner, "Engine readiness is unknown", ef,
                        "A reachable control plane does not prove a ready engine.",
                        "Inspect a successful protected engine status observation.")
                if not error and ((es in {"ERROR", "STOPPED"} and healthy is True) or
                                  (es == "READY" and healthy is False)):
                    # Neither upstream field wins. Keep reported-field findings and
                    # flag their disagreement, even when the observation is stale.
                    severity = min(["WARNING"] + [f["severity"] for f in findings[engine_findings_start:]],
                                   key=RANK.__getitem__)
                    add("EVIDENCE_CONFLICT", severity, owner, "Engine evidence disagrees", ef,
                        "Neither field overrides the other; Doctor cannot determine which is correct. "
                        "Accompanying engine findings describe reported fields, not a resolved engine state.",
                        "Compare state and engine_healthy in the cached protected response and the next operator observation.")
                if active and not stale and not error and es not in {"STARTING", "LOADING"} and (es in {"STOPPED", "ERROR"} or healthy is False):
                    add("ACTIVE_REQUEST_ANOMALY", "WARNING", owner, "Tracked activity conflicts with engine readiness",
                        ef + [f"Tracked active requests={active}"],
                        "Snapshots are not atomic; this may be a transition or a failed request, not a stuck job.",
                        "Compare request completion and the next engine observation before drawing a causal conclusion.")
            checks.append(dict(owner=owner, state="STALE" if stale else "OBSERVED",
                               detail=f"Last protected observation: {state}", observed_at=at))
            _memory(node, latest, now, add)
        except (KeyError, ValueError, TypeError, OverflowError, RecursionError):
            # Keep findings already supported by independent facts; never emit a green check.
            invalid(owner, "node cache/configuration")
            checks.append(dict(owner=owner, state="UNKNOWN", detail="Invalid node evidence"))
        if len(findings) == start:
            checks[-1]["detail"] = "No anomaly in fresh cached node evidence"

    try:
        store = _object(snapshot["store"])
        status, records = store["status"], store["records"]
        if status not in {"available", "not_observed", "unavailable_or_invalid"}:
            raise ValueError("store status")
        if not isinstance(records, list) or len(records) > MAX_RECORDS:
            raise ValueError("history bound")
        if status == "unavailable_or_invalid":
            invalid("EVIDENCE", "performance store")
        elif status == "not_observed":
            add("HISTORY_UNAVAILABLE", "INFO", "EVIDENCE", "No retained request history",
                ["Performance store not observed"], "There is no retained execution identity evidence to assess.",
                "Inspect evidence capture after an ordinary local request; Doctor does not generate one.")
        if status != "available" and records:
            raise ValueError("records contradict store status")
        validated = [validate(r, now=now) for r in records]
        if len({r['source_id'] for r in validated}) != len(validated):
            raise ValueError("duplicate history")
        latest_records = {}
        for r in sorted(validated, key=lambda r: (epoch(r["timestamp"]), r["source_id"]), reverse=True):
            latest_records.setdefault((r["node_id"], r["execution_scope"]), r)
        for (owner, scope), r in latest_records.items():
            if r["identity_gaps"]:
                add("EXECUTION_IDENTITY_INCOMPLETE", "INFO", owner, "Execution identity is incomplete",
                    [f"Latest retained {scope} record={r['source_id']}; at={r['timestamp']}",
                     "Missing dimensions: " + ", ".join(r["identity_gaps"])],
                    "This historical record is not exact identity proof for the current engine. Aliases stay configured assertions.",
                    "Inspect independently reported model, runtime and device identity before comparing executions.")
    except (KeyError, ValueError, TypeError, OverflowError, RecursionError):
        invalid("EVIDENCE", "performance history")

    try:
        sb = _object(snapshot["superbrain"])
        if not sb:
            add("SUPERBRAIN_NOT_OBSERVED", "INFO", "SUPERBRAIN", "No bound Superbrain session",
                ["Passive session snapshot is empty"], "This is not proof of an outage or a complete topology.",
                "Inspect Superbrain session details if an assembly is expected.")
        else:
            identifier(sb["session_id"])
            state = sb["state"]
            if not isinstance(state, str) or state not in {"OFFLINE", "INCOMPLETE", "ASSEMBLING", "READY", "THINKING", "ERROR", "DISASSEMBLING", "DEGRADED"}:
                raise ValueError("session state")
            sf = [f"Session state={state}; session_id={sb['session_id']}",
                  "Process-local session state; no fresh participant/network probe"]
            if state in {"ERROR", "INCOMPLETE", "DEGRADED"}:
                add("SUPERBRAIN_" + state, "HIGH" if state == "ERROR" else "WARNING", "SUPERBRAIN",
                    "Superbrain reports " + state.lower(), sf,
                    "The recorded session is not ready to serve its complete assembly.",
                    "Inspect the session error, participant availability and placement evidence.")
            elif state in {"READY", "THINKING"}:
                placement = sb.get("placement")
                if placement is not None:
                    placement = _object(placement)
                    if "verified" in placement and type(placement["verified"]) is not bool:
                        raise ValueError("placement flag")
                    if placement.get("verified") is True:
                        rows = placement.get("rows")
                        if not isinstance(rows, list) or not 1 <= len(rows) <= 32:
                            raise ValueError("placement rows")
                        row_ids = [identifier(_object(row)["id"]) for row in rows]
                        if len(set(row_ids)) != len(row_ids):
                            raise ValueError("duplicate participant")
                if not placement or placement.get("verified") is not True:
                    add("SUPERBRAIN_TOPOLOGY_UNKNOWN", "INFO", "SUPERBRAIN", "Topology is not verified", sf,
                        "A ready session label does not establish exact participant placement.",
                        "Inspect the session's placement verification and participant details.")
            else:
                add("SUPERBRAIN_IDLE_TRANSITION", "INFO", "SUPERBRAIN", "Superbrain is " + state.lower(), sf,
                    "Idle or transitional state is not by itself an anomaly.", "Check session progress if an active assembly is expected.")
            checks.append(dict(owner="SUPERBRAIN", state=state, detail="Recorded session only; participant liveness not probed"))
    except (KeyError, ValueError, TypeError):
        invalid("SUPERBRAIN", "passive session snapshot")

    findings.sort(key=lambda f: (RANK[f["severity"]], f["owner"], f["code"]))
    counts = {s: sum(f["severity"] == s for f in findings) for s in RANK}
    overall = "ATTENTION" if counts["HIGH"] else "CHECK" if counts["WARNING"] else "LIMITED" if findings else "CLEAR"
    return dict(schema_version="DoctorReportV1", as_of=now, read_only=True,
                overall=overall, counts=counts, findings=findings, checks=checks,
                basis="Cached observations and passive session facts; no new probes. Clear means no detected anomaly in this evidence, not full lab certification.",
                stale_after_s=STALE_SECONDS)


def _confirmed_other_environment(env):
    """Dual-boot only: a CURRENT authenticated confirmation of a non-dispatch environment.

    Anything else (absent, malformed, STALE, OFFLINE, UNKNOWN, CONFLICT, or the
    dispatch environment itself) returns None, leaving the existing findings intact."""
    try:
        if not isinstance(env, dict) or not isinstance(env.get("state"), str):
            return None
        if not env["state"].endswith("_CONFIRMED"):
            return None
        envs = env.get("environments")
        current = env.get("current")
        if not isinstance(envs, dict) or current not in envs or envs[current].get("dispatch") is not False:
            return None
        dispatch = [e for e in envs.values() if isinstance(e, dict) and e.get("dispatch") is True]
        if len(dispatch) != 1:
            return None
        age = env.get("identity_age_s")
        fresh = env.get("fresh_s")
        if not number(age) or not number(fresh) or not 0 <= age <= fresh:
            return None
        return {"state": env["state"], "active": str(envs[current].get("label") or current),
                "dispatch": str(dispatch[0].get("label") or "dispatch"), "age": f"{age:g} s old"}
    except (KeyError, TypeError, ValueError, AttributeError):
        return None


def _environment_facts(env):
    if not isinstance(env, dict) or not isinstance(env.get("state"), str):
        return []
    return [f"Environment {env['state']}: {str(env.get('reason') or 'no reason recorded')[:160]}"]


def _memory(node, latest, now, add):
    owner, sample = node["id"], latest.get("memory_sample")
    if sample is None:
        platform = latest["reins"].get("platform")
        windows = isinstance(platform, str) and platform.lower().startswith("win")
        add("MEMORY_UNAVAILABLE", "INFO", owner, ("Windows memory telemetry" if windows else "Memory telemetry") + " unavailable",
            ["No authenticated cached memory sample", "Telemetry collection error present=" + str(bool(latest['reins'].get('telemetry_error')))],
            "This may reflect an agent without the telemetry payload or a failed telemetry read; deployment status is not proven.",
            "Check the deployed agent version and telemetry response. Free RAM alone is not model admission authority.")
        return
    sample = _object(sample)
    bad = []
    try:
        age = _age(sample.get("at"), now)
    except ValueError:
        age = None
        bad.append("Invalid or future memory timestamp")
    if sample.get("node_id") not in (None, owner):
        bad.append("Memory sample belongs to a different node")
    for domain in ("system", "accelerator"):
        counters = sample.get(domain)
        if counters is None:
            continue
        counters = _object(counters)
        keys = ("total_bytes", "free_bytes", "used_bytes") if domain == "accelerator" else (
            "total_bytes", "free_bytes", "used_bytes", "commit_limit_bytes", "commit_available_bytes", "commit_used_bytes")
        for key in keys:
            value = counters.get(key)
            if value is not None and not number(value, integer=True):
                bad.append(f"{domain}.{key}: invalid byte counter")
        for total, free, used in (("total_bytes", "free_bytes", "used_bytes"),
                                  ("commit_limit_bytes", "commit_available_bytes", "commit_used_bytes")):
            t, f, u = (counters.get(k) for k in (total, free, used))
            if number(t, integer=True) and (any(number(v, integer=True) and v > t for v in (f, u)) or
                    (number(f, integer=True) and number(u, integer=True) and f + u > t)):
                bad.append(f"{domain}.{total}: contradictory counters")
    for key in ("gpu_visible_bytes", "gpu_reservable_bytes"):
        if sample.get(key) is not None and not number(sample[key], integer=True):
            bad.append(f"{key}: invalid byte counter")
    if sample.get("accelerator_reason"):
        bad.append("Accelerator views could not be assigned to one physical pool")
    if bad:
        add("MEMORY_INVALID", "WARNING", owner, "Memory evidence is invalid or contradictory", bad,
            "These counters cannot support a capacity conclusion; shared pools must never be added together.",
            "Inspect the authenticated telemetry payload, node identity, timestamp and physical memory domains.")
        return
    memory = memory_evidence(node, sample, now)
    if age is not None and age > STALE_SECONDS:
        add("MEMORY_STALE", "WARNING", owner, "Memory evidence is stale",
            [f"Memory observed_at={sample['at']}; age_s={round(age, 1)}"],
            "Old memory counters cannot establish current capacity.", "Inspect a newer authenticated telemetry sample.")
    missing = [d["kind"] for d in memory["domains"] if any(d[k]["value"] is None for k in ("total_bytes", "free_bytes", "used_bytes"))]
    if missing:
        add("MEMORY_UNAVAILABLE", "INFO", owner, "Memory telemetry is incomplete",
            ["Incomplete domains: " + ", ".join(missing)], "Unknown counters are not memory exhaustion.",
            "Check which memory domains the deployed agent exposes.")
