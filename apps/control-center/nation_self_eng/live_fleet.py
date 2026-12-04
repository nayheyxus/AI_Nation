"""Doctor Fleet Collectors R0.3 — four-node read-only observation from X1.

Depends on landed Foundation R0.1 + Live Collectors R0.2.
Does not start engines, acquire RA-1, provision TO, or ENGAGE Superbrain.
"""
from __future__ import annotations

from node_reservation import guarded

import json
from datetime import datetime, timezone

from nation_self_eng.doctor import diagnose
from nation_self_eng.doctor_collect import (
    EngineProbe, HostReader, ReadOnlyCollectors, ReservationSnapshotReader,
    RpcReader, SnapshotOnlyReservation, TrustedObservationReader, collect_snapshot,
)
from nation_self_eng.isolate import allocate
from nation_self_eng.live_http import HttpTransport, tcp_open
from nation_self_eng.live_x1 import (
    X1DesiredReader, X1ReinsReader, _listening_pid, _reins_headers,
)

R03_CONTRACT = "AI_NATION_DOCTOR_FLEET_R0.3"

FLEET_PROFILES = (
    {
        "node_id": "X1", "lan": "127.0.0.1", "reins_url": "http://127.0.0.1:8790",
        "reins_port": 8790, "engine_host": "127.0.0.1", "engine_port": 8082,
        "engine_base": "http://127.0.0.1:8082/v1",
        "engine_health": "http://127.0.0.1:8082/health",
        "rpc_port": None, "to_policy": "unsupported", "local": True,
        "semantics": "loaded", "role": "independent_model_worker",
    },
    {
        "node_id": "MSI", "lan": "127.0.0.1", "reins_url": "http://127.0.0.1:8791",
        "reins_port": 8791, "engine_host": "127.0.0.1", "engine_port": 8080,
        "engine_base": "http://127.0.0.1:8080/v1",
        "engine_health": "http://127.0.0.1:8080/health",
        "rpc_port": 50052, "to_policy": "expected_fail_closed", "local": False,
        "semantics": "loaded", "role": "independent_model_worker",
    },
    {
        "node_id": "DESKTOP", "lan": "127.0.0.1", "reins_url": "http://127.0.0.1:8791",
        "reins_port": 8791, "engine_host": "127.0.0.1", "engine_port": 8081,
        "engine_base": "http://127.0.0.1:8081/v1",
        "engine_health": "http://127.0.0.1:8081/health",
        "rpc_port": 50052, "to_policy": "expected_fail_closed", "local": False,
        "semantics": "loaded", "role": "independent_model_worker",
    },
    {
        "node_id": "MAC", "lan": "127.0.0.1", "reins_url": "http://127.0.0.1:8791",
        "reins_port": 8791, "engine_host": "127.0.0.1", "engine_port": 8081,
        "engine_base": "http://127.0.0.1:8081/v1",
        "engine_health": "http://127.0.0.1:8081/health",
        "rpc_port": 50053, "to_policy": "unsupported", "local": False,
        "semantics": "catalog", "role": "independent_model_worker",
    },
)


def _now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def configured_identity(engine, catalog):
    """Resolve one REINS profile to its declared served ID; never infer by node.

    loaded_model/current_model_id are profile IDs. When stopped, the configured
    default is the next selected recipe. Missing/ambiguous inventory is unknown.
    """
    selected = engine.get('loaded_model') or engine.get('current_model_id') or engine.get('configured_default_model')
    rows = catalog.get('models') if isinstance(catalog, dict) else None
    if not isinstance(selected, str) or not selected or not isinstance(rows, list):
        return None, None
    matches = [r for r in rows if isinstance(r, dict) and r.get('id') == selected]
    if len(matches) != 1:
        return selected, None
    row = matches[0]
    expected = row.get('alias') if row.get('alias') is not None else selected
    if not isinstance(expected, str) or not expected.strip() or expected != expected.strip():
        return selected, None
    return selected, expected


class FleetHostReader(HostReader):
    def __init__(self, profile, tcp=tcp_open):
        self.profile = profile
        self.tcp = tcp

    def read_host(self, node):
        lan = self.profile["lan"]
        reins_up = bool(self.tcp(self.profile["engine_host"] if self.profile["local"] else lan,
                                 self.profile["reins_port"]))
        engine_up = bool(self.tcp(self.profile["engine_host"], self.profile["engine_port"]))
        return {
            "reachable": bool(reins_up or engine_up or self.profile["local"]),
            "physical_lan_address": lan,
            "route": "loopback/local" if self.profile["local"] else "X1→LAN",
            "interface": "local" if self.profile["local"] else "LAN",
            "confidence": "observed" if (reins_up or engine_up) else "configured",
            "node_identity": self.profile["node_id"],
            "reins_reachable": reins_up,
            "engine_listener_reachable": engine_up,
        }


class FleetEngineProbe(EngineProbe):
    def __init__(self, profile, http=None, tcp=tcp_open, pid_lookup=None, allow_inference=False):
        self.profile = profile
        self.http = http or HttpTransport()
        self.tcp = tcp
        self.allow_inference = allow_inference
        self.pid_lookup = pid_lookup or (_listening_pid if profile["local"] else (lambda port: None))

    def read_engine(self, node):
        if getattr(self, "_cached", None) is not None:
            return self._cached
        host = self.profile["engine_host"]
        port = self.profile["engine_port"]
        listening = bool(self.tcp(host, port))
        pid = self.pid_lookup(port) if listening and self.profile["local"] else None
        health = self.http.get(self.profile["engine_health"], timeout=3)
        http_status = health.get("status") if isinstance(health.get("status"), int) else 0
        http_class = "ONLINE" if 200 <= http_status < 300 else ("OFFLINE" if http_status == 0 else "DEGRADED")
        models = self.http.get(self.profile["engine_base"].rstrip("/") + "/models", timeout=5)
        served = None
        ids = []
        if models.get("status") == 200 and isinstance(models.get("body"), dict):
            data = models["body"].get("data") or models["body"].get("models") or []
            if isinstance(data, list):
                for row in data:
                    if isinstance(row, dict):
                        ident = row.get("id") or row.get("name")
                        if ident:
                            ids.append(str(ident))
                served = ids[0] if ids else None
        reins_engine = self.http.get(
            self.profile["reins_url"].rstrip("/") + "/engine/status",
            timeout=5, headers=_reins_headers(),
        )
        reins_body = reins_engine.get("body") if isinstance(reins_engine.get("body"), dict) else {}
        inventory = self.http.get(self.profile['reins_url'].rstrip('/') + '/models',
                                  timeout=5, headers=_reins_headers())
        profile_id, configured = configured_identity(reins_body, inventory.get('body')) \
            if reins_engine.get('status') == 200 and inventory.get('status') == 200 else (None, None)
        from adapters.health import identity_assessment
        identity, _ = identity_assessment(self.profile.get('semantics'), ids, configured)
        reported = reins_body.get("state") if isinstance(reins_engine.get("status"), int) and 200 <= reins_engine["status"] < 300 else None
        state = reported if reported in ("STOPPED", "STARTING", "LOADING", "READY", "ERROR", "UNKNOWN") else "UNKNOWN"
        # Remote identity is protected REINS evidence, never a port-to-PID guess.
        # Current REINS exposes its managed PID/aliveness; use the same ownership
        # projection as normal operator controls. Explicit producer refusals win.
        from adapters.reins_ops import assess_ownership
        ownership_raw = reins_body.get("ownership")
        ownership = (ownership_raw.get("ownership") if isinstance(ownership_raw, dict) else ownership_raw)
        if ownership is None:
            ownership = assess_ownership({**reins_body, "state": state})["ownership"]
        reported_pid = reins_body.get("pid")
        alive = reins_body.get("pid_alive")
        authoritative = (ownership == "CONFIRMED" and type(reported_pid) is int
                         and reported_pid > 0 and alive is True and state != "UNKNOWN")
        if not self.profile["local"]:
            pid = reported_pid if authoritative else None
        if len(ids) != 1 and self.profile.get("semantics") != "catalog":
            identity = "UNKNOWN"
        ready_for_inference = state == "READY" and listening is True and http_class == "ONLINE"
        if ready_for_inference and self.allow_inference and configured and identity in {'VERIFIED', 'UNVERIFIED_BY_BACKEND'}:
            inference = self._tiny_proof(configured if self.profile.get("semantics") != "catalog" else (served or configured))
        else:
            reasons = [] if self.allow_inference else ["explicit VERIFY INFERENCE required"]
            if state != "READY":
                reasons.append("reins_engine_state=" + str(state))
            if listening is not True:
                reasons.append("listener_absent")
            if http_class != "ONLINE":
                reasons.append("http_health=" + str(http_class))
            if not configured or identity not in {'VERIFIED', 'UNVERIFIED_BY_BACKEND'}:
                reasons.append("selected_profile_identity=" + identity)
            inference = {
                "ok": None, "kind": "chat_completion", "warning": "NOT_ATTEMPTED",
                "reason": "inference requires READY + listener + HTTP health; " + ", ".join(reasons),
            }
        out = {
            "process_present": (bool(listening or pid) if self.profile["local"] else
                                True if authoritative else
                                False if state == "STOPPED" and not reported_pid and not listening
                                and not reins_body.get("unmanaged_pids") else None),
            "pid": pid,
            "reported_pid": reported_pid,
            "pid_alive": alive,
            "ownership": ownership,
            "engine_healthy": reins_body.get("engine_healthy"),
            "loaded_model": reins_body.get("loaded_model"),
            "backend_control": reins_body.get("backend_control"),
            "busy": reins_body.get("busy"),
            "reserved": reins_body.get("reserved"),
            "workload_owner": reins_body.get("workload_owner"),
            "unmanaged_pids": reins_body.get("unmanaged_pids"),
            "served_model_ids": ids,
            "start_time": None,
            "listener": {"present": listening, "port": port, "bind": host},
            "http_health": {"status": http_status, "class": http_class},
            "inference_proof": inference,
            "served_model": served,
            "configured_model": configured,
            "configured_profile_id": profile_id,
            "catalog_identity": ",".join(ids) if self.profile.get("semantics") == "catalog" else None,
            "identity": identity,
            "state": state,
        }
        self._cached = out
        return out

    @guarded(lambda self, *a, **k: self.profile['node_id'], 'INFERENCE', ttl_s=30, allow_operating_schema=True)
    def _tiny_proof(self, model, *, expected_policy=None):
        if expected_policy is not None:
            # The existing guard has acquired its normal inference claim and
            # checked policy. Re-read the exact document before this probe POST;
            # changed generation/profile/recipe/self-healing must not dispatch.
            import companion_admission as admission
            from nation_self_eng.doctor_remediation import Refused, fingerprint
            evidence, reason = admission.fleet_evidence_result(self.profile['node_id'], allow_operating_schema=True)
            if reason is not None or fingerprint(evidence.get('document')) != expected_policy:
                raise Refused('INFERENCE_POLICY_CHANGED')
        from nation_self_eng import model_provenance
        import time
        url = self.profile["engine_base"].rstrip("/") + "/chat/completions"
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": "Reply with exactly: OK"}],
            "max_tokens": 8, "temperature": 0, "stream": False,
            "chat_template_kwargs": {"enable_thinking": False},
        }
        started = time.monotonic()
        started_at = model_provenance._now()
        result = self.http.post_json(url, payload, timeout=12)
        body = result.get("body") if isinstance(result.get("body"), dict) else {}
        usage = body.get("usage") if isinstance(body.get("usage"), dict) else {}
        error = None
        if result.get("status") != 200 or not isinstance(result.get("body"), dict):
            error = result.get("error") or "CHAT_HTTP"
            proof = {"ok": False, "kind": "chat_completion", "warning": error}
        else:
            served = body.get("model")
            choices = body.get("choices") or []
            message = choices[0].get("message") if choices and isinstance(choices[0], dict) else {}
            text = (message.get("content") or message.get("reasoning_content") or "") if isinstance(message, dict) else ""
            ok = isinstance(text, str) and bool(str(text).strip())
            warning = None if ok else "CHAT_PROBE_EMPTY"
            proof = {"ok": ok, "kind": "chat_completion", "warning": warning, "served_model": served}
        model_provenance.record(
            actor="Doctor", provider="doctor_inference_probe", endpoint=url,
            requested_model=model, returned_model=body.get("model") if isinstance(body.get("model"), str) else None,
            response_id=body.get("id") if isinstance(body.get("id"), str) else None,
            started_at=started_at, elapsed_seconds=time.monotonic() - started, usage=usage,
            finish_reason=None, error=error or proof.get("warning"))
        return proof


class FleetRpcReader(RpcReader):
    def __init__(self, profile, tcp=tcp_open, session_fn=None):
        self.profile = profile
        self.tcp = tcp
        self.session_fn = session_fn

    def read_rpc(self, node):
        port = self.profile.get("rpc_port")
        if not port:
            return {
                "kind": "independent_model_worker", "sidecar_present": None,
                "superbrain_mind": "NOT_APPLICABLE", "coordinator_state": None,
                "distributed_model": "NOT_APPLICABLE",
            }
        present = bool(self.tcp(self.profile["lan"], int(port)))
        session = {}
        if self.session_fn:
            try:
                session = self.session_fn() or {}
            except Exception:
                session = {}
        placement = session.get("placement") if isinstance(session.get("placement"), dict) else {}
        mind_ids = {str(r.get("id")) for r in (placement.get("rows") or []) if isinstance(r, dict)}
        mind = "PRESENT" if self.profile["node_id"] in mind_ids else "MISSING"
        return {
            "kind": "rpc_sidecar",
            "sidecar_present": present,
            "sidecar_listener": {"present": present, "port": int(port), "host": self.profile["lan"]},
            "superbrain_mind": mind,
            "coordinator_state": session.get("state"),
            "distributed_model": "READY" if session.get("state") in ("READY", "THINKING") else (
                "ERROR" if session.get("state") == "ERROR" else "OFFLINE"
            ),
        }


class FleetTOReader(TrustedObservationReader):
    def __init__(self, profile, http=None):
        self.profile = profile
        self.http = http or HttpTransport()

    def read_trusted_observation(self, node):
        policy = self.profile.get("to_policy") or "unsupported"
        if policy == "unsupported":
            return {
                "status": "absent",
                "detail": self.profile["node_id"] + " Trusted Observation is unsupported/disabled; Doctor does not provision it",
            }
        url = self.profile.get("to_url")
        if not url:
            return {
                "status": "unavailable",
                "detail": "observation origin not configured in Doctor R0.3; authenticated 503 may be normal",
            }
        result = self.http.get(url, timeout=5)
        status = result.get("status") if isinstance(result.get("status"), int) else 0
        if status == 401 or status == 403:
            return {"status": "auth_failure", "detail": "HTTP_" + str(status)}
        if status == 503:
            return {"status": "fail_closed_503", "detail": "authenticated fail-closed or unauthenticated 503"}
        if 200 <= status < 300:
            return {"status": "verified", "detail": "HTTP_" + str(status)}
        if status == 0:
            return {"status": "absent", "detail": result.get("error") or "unreachable"}
        return {"status": "unavailable", "detail": "HTTP_" + str(status)}


class FleetReservationReader(ReservationSnapshotReader):
    def __init__(self, snapshot_fn=None):
        self._snapshot_fn = snapshot_fn

    def read_reservation(self, node):
        from nation_self_eng.ra1_snapshot import doctor_reservation_read, load_adapter
        if self._snapshot_fn is None:
            return doctor_reservation_read(node)
        try:
            adapter = load_adapter(snapshot_fn=self._snapshot_fn)
            return adapter.read_reservation(node)
        except Exception as exc:
            from nation_self_eng.ra1_snapshot import _fail_closed
            return _fail_closed(exc)


def node_collectors(profile, *, http=None, tcp=tcp_open, snapshot_fn=None, session_fn=None, pid_lookup=None, allow_inference=False):
    http = http or HttpTransport()
    return ReadOnlyCollectors([
        FleetHostReader(profile, tcp=tcp),
        X1ReinsReader(profile=profile, http=http),
        X1DesiredReader(profile=profile, http=http),
        FleetEngineProbe(profile, http=http, tcp=tcp, pid_lookup=pid_lookup, allow_inference=allow_inference),
        FleetReservationReader(snapshot_fn=snapshot_fn),
        FleetTOReader(profile, http=http),
        FleetRpcReader(profile, tcp=tcp, session_fn=session_fn),
    ])


def observe_fleet(*, http=None, tcp=tcp_open, snapshot_fn=None, session_fn=None, profiles=FLEET_PROFILES, observed_at=None, allow_inference=False):
    nodes = []
    for profile in profiles:
        collectors = node_collectors(profile, http=http, tcp=tcp, snapshot_fn=snapshot_fn, session_fn=session_fn, allow_inference=allow_inference)
        base = {"node_id": profile["node_id"], "role": profile.get("role") or "independent_model_worker",
                "host": {}, "reins": {}, "engine": {}, "reservation": {},
                "trusted_observation": {}, "rpc": {}}
        part = collect_snapshot([base], collectors, observed_at=observed_at or _now())
        nodes.extend(part["nodes"])
    return {
        "observed_at": observed_at or _now(),
        "nodes": nodes,
        "doctor_live_contract": R03_CONTRACT,
        "scope": "FLEET",
        "depends_on": "b1e282ecf58680189376c6d470bc8170bf9e9969",
        "distinctions": {
            "superbrain_vs_orchestration": (
                "Superbrain is distributed inference of one model across RPC sidecars. "
                "AUTO ROUTE / QUALITY / FULL COUNCIL are orchestration modes over independent workers."
            )
        },
    }


def fleet_summary(report):
    rows = []
    for node_id, node in (report.get("fleet") or {}).items():
        engine = node.get("engine") or {}
        reins = node.get("reins") or {}
        rpc = node.get("rpc") or {}
        to = node.get("trusted_observation") or {}
        stale = node.get("stale") or {}
        rows.append({
            "node": node_id,
            "worker_healthy": node.get("worker_healthy"),
            "evidence_complete": node.get("evidence_complete"),
            "host_reachable": (node.get("host") or {}).get("reachable"),
            "lan": (node.get("host") or {}).get("physical_lan_address"),
            "engine_state": engine.get("state"),
            "http_class": engine.get("http_class") or (engine.get("http_health") or {}).get("class"),
            "inference": (engine.get("inference_proof") or {}).get("ok"),
            "served": engine.get("served_model"),
            "configured": engine.get("configured_model"),
            "desired_intent": reins.get("desired_intent"),
            "set_by": reins.get("set_by"),
            "declaration_state": reins.get("declaration_state"),
            "self_healing": reins.get("self_healing"),
            "runtime_ready_policy_manual": stale.get("runtime_ready_policy_manual"),
            "rpc_sidecar": rpc.get("sidecar_present"),
            "superbrain_mind": rpc.get("superbrain_mind"),
            "to": to.get("status"),
            "ra": (node.get("reservation") or {}).get("uncertainty") or (node.get("reservation") or {}).get("state"),
        })
    return {
        "observed_at": report.get("observed_at"),
        "severity": report.get("severity"),
        "confidence": report.get("confidence"),
        "findings": [{"code": f["code"], "owner": f["owner"], "severity": f["severity"],
                      "inferred": f["inferred_diagnosis"]} for f in report.get("findings") or []],
        "nodes": rows,
        "superbrain_assembled": any((n.get("rpc") or {}).get("distributed_model") == "READY"
                                    for n in (report.get("fleet") or {}).values()),
        "ra1_usable": any((n.get("reservation") or {}).get("authenticated_snapshot") is True
                          for n in (report.get("fleet") or {}).values()),
    }


def run_fleet_doctor(*, http=None, tcp=tcp_open, snapshot_fn=None, session_fn=None):
    isolate = allocate()
    snapshot = observe_fleet(http=http, tcp=tcp, snapshot_fn=snapshot_fn, session_fn=session_fn)
    report = diagnose(snapshot)
    report["live_scope"] = "FLEET"
    report["doctor_live_contract"] = R03_CONTRACT
    isolate.write_text("doctor-live-fleet.json", json.dumps(report, indent=2, ensure_ascii=True, default=str) + "\n")
    summary = fleet_summary(report)
    isolate.write_text("doctor-live-fleet-summary.json", json.dumps(summary, indent=2, ensure_ascii=True, default=str) + "\n")
    return report, isolate, summary
