"""SUPERBRAIN RPC telemetry — Phase 6.5.

The lesson this module encodes, in one sentence: a reachable port is not a
running sidecar, a running sidecar is not the sidecar you meant, and none of
those is a working cache.

Live failure that produced this design: a non-cache Mac RPC process already
owned :50053. A second process launched with `-c` failed because the port was
occupied. TCP stayed reachable throughout. Every reachability-based check said
cache-ready. It was not. So:

    REACHABLE            a TCP connection was accepted
    OWNERSHIP CONFIRMED  the process holding that port is provably ours
    CACHE ENABLED        that process was launched with caching on
    CACHE POPULATED      the cache directory currently holds bytes

are four separate facts here, computed from different evidence, and this
module will report UNKNOWN rather than infer one from another.

Evidence sources, in descending strength:
  REINS_RPC_STATUS  the node's own authenticated /rpc/status (Phase 6.5 agent)
  TCP_ONLY          a socket connected, and that is genuinely all we know

An OPERATOR ATTESTATION is a fourth thing and deliberately not an evidence
source. The Phase 6.3.1 corrective proof established that Mac RPC caching does
work (104 files, 5,367,992,320 bytes, PID 39392 on MTL0), but that was true at
proof time on a machine we cannot query. Recording it is useful; letting it
answer "is the cache ready right now?" would reintroduce exactly the error this
module exists to prevent. So an attestation is carried in its own field, always
dated, and never merged into `cache` — a live UNKNOWN stays UNKNOWN.

The RPC data plane is read from superbrain.json so this phase does not fork a
second copy of the topology. Nothing here starts, stops or clears anything:
cache deletion is deliberately out of scope, because a populated cache is
valuable experimental state.
"""

from __future__ import annotations

import json
import os
import socket
import time
from datetime import datetime, timezone
from typing import Any

import cc_config
from adapters import reins as reins_adapter
from adapters import superbrain as superbrain_adapter

# Evidence strength.
SOURCE_REINS = "REINS_RPC_STATUS"
SOURCE_TCP = "TCP_ONLY"
SOURCE_NONE = "NONE"

# How this cycle's reachability was obtained. A disposable TCP client is a
# real cost against a single-threaded ggml-rpc-server with listen(fd, 1): it
# completes in the kernel, waits in a one-deep queue, and is already dead by
# the time the server returns to accept(). Hardware-confirmed on macOS: a
# RESET queued connection makes setsockopt(TCP_NODELAY) fail with EINVAL and
# b10516 exits. So while SUPERBRAIN holds the sidecar we prefer the node's own
# authoritative listener evidence and open nothing.
PROBE_LIVE = "TCP_PROBE"
PROBE_SUPPRESSED = "SUPPRESSED_NODE_EVIDENCE"
PROBE_DEFERRED = "DEFERRED"

REACHABLE = "REACHABLE"
UNREACHABLE = "UNREACHABLE"

CONFIRMED = "CONFIRMED"
REFUSED = "REFUSED"
UNKNOWN = "UNKNOWN"

CACHE_ENABLED = "ENABLED"
CACHE_DISABLED = "DISABLED"
CACHE_UNKNOWN = "UNKNOWN"

CACHE_POPULATED = "POPULATED"
CACHE_EMPTY = "EMPTY"
CACHE_PATH_MISSING = "PATH_MISSING"
CACHE_CONTENTS_UNKNOWN = "UNKNOWN"

COORDINATOR_AVAILABLE = "AVAILABLE"
COORDINATOR_OCCUPIED = "OCCUPIED"

TELEMETRY_FILE = "rpc-telemetry.json"
PROBE_TIMEOUT_S = 2.0
RPC_STATUS_TIMEOUT_S = 15.0
# A start waits for the sidecar to bind and be verified; a stop waits for the
# port to be released. Both are bounded on the node, so this only has to be
# more generous than the node's own timeouts.
RPC_ACTION_TIMEOUT_S = 90.0

_overlay_cache: dict[str, Any] | None = None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

def overlay(reload: bool = False) -> dict[str, Any]:
    global _overlay_cache
    if _overlay_cache is not None and not reload:
        return _overlay_cache
    path = os.environ.get("CC_RPC_TELEMETRY_PATH") or str(
        cc_config.CONTROL_CENTER_DIR / TELEMETRY_FILE)
    try:
        loaded = json.loads(open(path, encoding="utf-8").read())
    except (OSError, json.JSONDecodeError, ValueError):
        loaded = {}
    _overlay_cache = loaded if isinstance(loaded, dict) else {}
    return _overlay_cache


def _node_overlay(node_id: str) -> dict[str, Any]:
    nodes = overlay().get("nodes") or {}
    value = nodes.get(node_id)
    return value if isinstance(value, dict) else {}


def coordinator_config() -> dict[str, Any]:
    cfg = overlay().get("coordinator") or {}
    profile_cfg = (superbrain_adapter.profile().get("coordinator") or {})
    return {
        "host": cfg.get("host") or profile_cfg.get("bind_host") or "127.0.0.1",
        "port": int(cfg.get("port") or profile_cfg.get("port") or 8184),
    }


def sidecars() -> list[dict[str, Any]]:
    """RPC sidecars, straight from the SUPERBRAIN data plane. A mind without
    an rpc_host (the local X1 coordinator) is not a sidecar."""
    out = []
    for mind in superbrain_adapter.minds():
        if not mind.get("rpc_host"):
            continue
        out.append({
            "id": mind.get("id"),
            "display": mind.get("display") or mind.get("id"),
            "host": str(mind["rpc_host"]),
            "port": int(mind["rpc_port"]),
            "device": mind.get("device"),
            "backend": mind.get("backend"),
            "transport": mind.get("transport"),
            "required": bool(mind.get("required", True)),
        })
    return out


# ---------------------------------------------------------------------------
# Injectable I/O seams
# ---------------------------------------------------------------------------

def _tcp_open(host: str, port: int, timeout: float = PROBE_TIMEOUT_S) -> tuple[bool, str, float]:
    started = time.monotonic()
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True, "tcp connect accepted", round((time.monotonic() - started) * 1000, 1)
    except Exception as exc:
        return False, f"{type(exc).__name__}: {exc}", round((time.monotonic() - started) * 1000, 1)


def _fetch_rpc_status(reins_node: str) -> tuple[int, Any]:
    base = reins_adapter.reins_url_for(reins_node)
    if not base:
        return 0, {"error": "no REINS endpoint"}
    return reins_adapter._call(base + "/rpc/status", timeout=RPC_STATUS_TIMEOUT_S)


# ---------------------------------------------------------------------------
# Per-sidecar telemetry
# ---------------------------------------------------------------------------

def attestation(node_id: str) -> dict[str, Any] | None:
    """An operator-recorded historical measurement for a node we cannot query.

    Returned in its own field so the interface can show "this was proven, on
    this date" beside a live reading without either one contaminating the
    other. It never sets `cache`, never sets `ownership`, and never makes a
    required preflight check pass.
    """
    block = _node_overlay(node_id).get("attestation")
    if not isinstance(block, dict):
        return None
    return {
        "source": block.get("source"),
        "verified_at": block.get("verified_at"),
        "cache_enabled": block.get("cache_enabled"),
        "cache_populated": block.get("cache_populated"),
        "file_count": block.get("file_count"),
        "total_bytes": block.get("total_bytes"),
        "pid_at_proof": block.get("pid_at_proof"),
        "endpoint": block.get("endpoint"),
        "device": block.get("device"),
        "cache_dir": block.get("cache_dir"),
        "detail": block.get("detail"),
        "prior_failure": block.get("prior_failure"),
        "live": False,
        "note": ("operator-recorded proof, not live telemetry — it describes "
                 "what was true on the stated date and does not report the "
                 "current state of this machine"),
    }


def expected_absence(node_id: str, reachable: bool) -> dict[str, Any] | None:
    """A known, documented reason this sidecar may be absent.

    Phase 6.3.2 characterised one: the canonical Mac LAN RPC survives a long
    resident session and a long idle, then exits after coordinator DISENGAGE,
    while the DESKTOP and MSI sidecars survive the same DISENGAGE. An operator
    who sees MAC RPC UNREACHABLE straight after a session is looking at routine
    behaviour, not a fault — but only if we say so.

    Returned ONLY when the sidecar is actually unreachable. It explains an
    absence; it never softens the UNREACHABLE reading, never satisfies a check,
    and never implies a remote restart exists.
    """
    if reachable:
        return None
    block = _node_overlay(node_id).get("expected_absence")
    if not isinstance(block, dict):
        return None
    return {
        "source": block.get("source"),
        "observed_at": block.get("observed_at"),
        "condition": block.get("condition"),
        "detail": block.get("detail"),
        "remedy": block.get("remedy"),
        "note": ("a documented reason this sidecar may be absent — it explains "
                 "the absence, it does not excuse it"),
    }


def _blank_cache(reason: str) -> dict[str, Any]:
    return {
        "state": CACHE_UNKNOWN, "reason": reason, "path": None,
        "contents": CACHE_CONTENTS_UNKNOWN, "contents_reason": reason,
        "file_count": None, "total_bytes": None, "last_modified": None,
        "populated": None,
    }


def _normalise_cache(payload: Any) -> dict[str, Any]:
    """Force a remote node's cache block into the shape everything downstream
    reads.

    A node is a separate program on a separate machine that can be upgraded,
    downgraded or half-deployed independently of this one. Trusting its JSON
    shape means a version skew turns into a 500 on /api/rpc AND on preflight —
    the two endpoints an operator reaches for precisely when something is
    already wrong. Unknown beats a stack trace.
    """
    base = _blank_cache("no cache block was returned by this node")
    if not isinstance(payload, dict):
        return base
    out = dict(base)
    for key in out:
        if key in payload:
            out[key] = payload[key]
    if out["state"] not in (CACHE_ENABLED, CACHE_DISABLED, CACHE_UNKNOWN):
        out["state"] = CACHE_UNKNOWN
        out["reason"] = "this node reported a cache state we do not recognise"
    if out["contents"] not in (CACHE_POPULATED, CACHE_EMPTY,
                               CACHE_PATH_MISSING, CACHE_CONTENTS_UNKNOWN):
        out["contents"] = CACHE_CONTENTS_UNKNOWN
        out["contents_reason"] = ("this node reported cache contents we do not "
                                  "recognise")
    out["reason"] = str(out.get("reason") or base["reason"])
    out["contents_reason"] = str(out.get("contents_reason")
                                 or base["contents_reason"])
    return out


def _superbrain_holds(node_id: str) -> tuple[bool, str]:
    """Is a live SUPERBRAIN session currently using THIS sidecar?

    Imported lazily so the RPC module keeps no import-time dependency on the
    SUPERBRAIN adapter. Never raises: an unavailable answer is simply "no",
    which falls back to the ordinary TCP probe rather than to a guess.
    """
    try:
        from adapters import superbrain

        state = superbrain.public_state(probe=False)
    except Exception:
        return False, ""
    holder = str(state.get("state") or "")
    if holder not in COORDINATOR_EXPECTED_HOLDERS:
        return False, ""
    rows = (state.get("placement") or {}).get("rows") or []
    if any(str(r.get("id")) == node_id and r.get("layer_count") for r in rows):
        return True, holder
    # ASSEMBLING has no verified placement yet, but the coordinator is already
    # connected to every participant it enumerated.
    if holder == "ASSEMBLING" and any(
            str(m.get("id")) == node_id for m in state.get("minds") or []):
        return True, holder
    return False, ""


def _apply_reachability(record: dict[str, Any], *, reachable: bool, source: str,
                        note: str, probe_state: str, probe_reason: str,
                        detail: str = "", latency: float | None = None) -> None:
    """One place where a reachability verdict is written, so no path can set
    half of it. `reachable` is always a measurement or a node's own report —
    never an assumption."""
    record["reachability"] = REACHABLE if reachable else UNREACHABLE
    record["reachability_detail"] = detail
    record["latency_ms"] = latency
    record["reachability_note"] = note
    record["evidence_source"] = source if reachable else (
        source if source == SOURCE_REINS else SOURCE_NONE)
    record["tcp_probe"] = {"state": probe_state, "reason": probe_reason}
    record["attestation_superseded_by_live"] = (
        not reachable or source == SOURCE_REINS)
    record["expected_absence"] = expected_absence(str(record["node"]), reachable)


def probe_sidecar(sidecar: dict[str, Any]) -> dict[str, Any]:
    """One sidecar, with every fact kept separate. Never raises.

    Routine polling prefers the node's own authoritative listener evidence
    while SUPERBRAIN owns the sidecar, and opens a disposable TCP client only
    when that evidence is unavailable. Reachability is never fabricated: if
    the node cannot tell us, we measure it ourselves after all.
    """
    record = _probe_sidecar_inner(sidecar)
    if (record.get("tcp_probe") or {}).get("state") == PROBE_DEFERRED:
        reachable, detail, latency = _tcp_open(sidecar["host"], sidecar["port"])
        _apply_reachability(
            record, reachable=reachable, source=SOURCE_TCP,
            detail=detail, latency=latency,
            note=("a TCP connection was accepted — this proves a listener exists "
                  "and nothing more" if reachable else
                  "nothing accepted a connection on the expected RPC port"),
            probe_state=PROBE_LIVE,
            probe_reason=("the node supplied no usable listener evidence this "
                          "cycle, so the port was measured directly"))
        listener = record.get("listening")
        if reachable and listener is False:
            record["conflict"] = ("the port accepted a connection from here, but "
                                  "the node reports no local listener on it")
        if not reachable and listener is True:
            record["conflict"] = ("the node reports a local listener, but the "
                                  "port did not accept a connection from the X1 "
                                  "— check the firewall or the bind address")
    return record


def _probe_sidecar_inner(sidecar: dict[str, Any]) -> dict[str, Any]:
    node_id = str(sidecar["id"])
    ov = _node_overlay(node_id)

    holds, holder_state = _superbrain_holds(node_id)
    suppress = bool(holds and ov.get("reins_node"))
    if suppress:
        reachable, detail, latency = None, "", None
    else:
        reachable, detail, latency = _tcp_open(sidecar["host"], sidecar["port"])

    record: dict[str, Any] = {
        "node": node_id,
        "display": sidecar["display"],
        "endpoint": f"{sidecar['host']}:{sidecar['port']}",
        "host": sidecar["host"],
        "port": sidecar["port"],
        "device": sidecar["device"],
        "backend": sidecar["backend"],
        "transport": sidecar["transport"],
        "required": sidecar["required"],
        "management": ov.get("management") or "UNKNOWN",
        # The pre-deployment caption only. Cleared the moment the node starts
        # supplying its own telemetry: a first-class node must not still be
        # labelled "operator managed".
        "presentation": ov.get("presentation") or ov.get("presentation_when_unmanaged"),
        "reachability": (None if suppress else
                         (REACHABLE if reachable else UNREACHABLE)),
        "reachability_detail": detail,
        "latency_ms": latency,
        "reachability_note": (
            "awaiting the node's own listener evidence" if suppress else
            ("a TCP connection was accepted — this proves a listener exists and "
             "nothing more" if reachable else
             "nothing accepted a connection on the expected RPC port")),
        "evidence_source": (SOURCE_NONE if suppress else
                            (SOURCE_TCP if reachable else SOURCE_NONE)),
        "tcp_probe": {
            "state": PROBE_DEFERRED if suppress else PROBE_LIVE,
            "reason": (
                f"SUPERBRAIN is {holder_state} and holds this sidecar; a "
                f"disposable TCP client would queue behind the live coordinator "
                f"session on a listen-backlog-1 server" if suppress else
                "no live SUPERBRAIN session holds this sidecar"),
        },
        # RPC LISTENING as reported by the node itself — a different fact from
        # "the X1 could open a socket to it".
        "listening": None,
        "listening_reason": "no local evidence source for this node",
        "expected_device": ov.get("expected_device"),
        "expected_cache_dir": ov.get("expected_cache_dir"),
        "expected_build_tag": ov.get("expected_build_tag"),
        "attestation": attestation(node_id),
        # A historical proof must never out-rank a live reading. Superseded in
        # BOTH directions: when the sidecar is unreachable now (so "CACHE
        # PROVEN WORKING · 5.0 GiB" cannot sit reassuringly beside a machine
        # that is not answering), and — Phase 6.6 — once the node supplies its
        # own authenticated telemetry, at which point a dated proof has nothing
        # left to add and must not compete with the live reading.
        "attestation_superseded_by_live": bool(suppress or not reachable),
        "expected_absence": (None if suppress
                             else expected_absence(node_id, reachable)),
        "ownership": UNKNOWN,
        "ownership_reason": "",
        "process": None,
        "launch_evidence": None,
        "build": None,
        "cache": _blank_cache("no evidence source for this node"),
        "lifecycle": {
            "supported": False,
            "posture": ov.get("lifecycle") or "STATUS_ONLY",
            "reason": ov.get("lifecycle_reason") or
                      "RPC lifecycle is not exposed in Phase 6.5",
        },
        "probed_at": _now(),
    }

    reins_node = ov.get("reins_node")
    if not reins_node:
        record["ownership_reason"] = (
            ov.get("evidence_note") or
            "this machine runs no REINS agent, so process identity and cache "
            "state cannot be evidenced remotely")
        record["cache"] = _blank_cache(record["ownership_reason"])
        return record

    # Ask the node itself. Requires the Phase 6.5 agent to be deployed there.
    status, payload = _fetch_rpc_status(reins_node)
    if status == 404 or status == 405:
        record["ownership_reason"] = (
            ov.get("deploy_hint")
            and f"this node has no /rpc/status endpoint — deploy REINS with "
                f"{ov['deploy_hint']} to obtain real ownership and cache evidence"
            or "this node's REINS agent predates the Phase 6.5 /rpc/status "
               "endpoint — deploy the RPC telemetry extension to obtain real "
               "ownership and cache evidence")
        record["cache"] = _blank_cache(record["ownership_reason"])
        record["agent_upgrade_required"] = True
        return record
    if status == 401:
        record["ownership_reason"] = (
            "this node's REINS agent rejected our credential, so no RPC "
            "evidence could be collected")
        record["cache"] = _blank_cache(record["ownership_reason"])
        return record
    if status != 200 or not isinstance(payload, dict):
        record["ownership_reason"] = (
            f"RPC telemetry probe failed (HTTP {status})")
        record["cache"] = _blank_cache(record["ownership_reason"])
        return record
    if not payload.get("configured"):
        record["ownership_reason"] = (
            payload.get("reason") or
            "this node's REINS agent has no RPC block configured")
        record["cache"] = _blank_cache(record["ownership_reason"])
        record["agent_rpc_unconfigured"] = True
        return record

    record["evidence_source"] = SOURCE_REINS
    record["presentation"] = None
    # Live telemetry has arrived: the historical attestation is now strictly
    # history, whatever it says and whichever way the live reading goes.
    record["attestation_superseded_by_live"] = True
    ownership = payload.get("ownership")
    record["ownership"] = (ownership if ownership in (CONFIRMED, REFUSED, UNKNOWN)
                           else UNKNOWN)
    record["ownership_reason"] = str(payload.get("ownership_reason") or "")
    if ownership not in (CONFIRMED, REFUSED, UNKNOWN):
        record["ownership_reason"] = ("this node reported an ownership value we "
                                      "do not recognise")
    process = payload.get("process") or {}
    record["process"] = {
        "running": process.get("running"),
        "pid": process.get("pid"),
        "image": process.get("image"),
        "executable_path_available": process.get("executable_path_available"),
        "detail": process.get("detail"),
    }
    record["launch_evidence"] = payload.get("launch_evidence")
    record["build"] = payload.get("build")
    record["cache"] = _normalise_cache(payload.get("cache"))
    record["expected"] = payload.get("expected")
    # A configuration that can never confirm ownership must read as a typo,
    # not as a hostile process holding the port.
    record["config_warning"] = (payload.get("expected") or {}).get("config_warning")
    if isinstance(payload.get("lifecycle"), dict):
        life = payload["lifecycle"]
        supported = bool(life.get("supported"))
        record["lifecycle"] = {
            "supported": supported,
            # Phase 6.6: a node that advertises an approved launch profile is
            # MANAGED; everything else stays status-only with its reason.
            "posture": ("MANAGED" if supported
                        else (ov.get("lifecycle") or "STATUS_ONLY")),
            "reason": life.get("reason") or record["lifecycle"]["reason"],
            "requirements": life.get("requirements") or [],
            "state": life.get("state"),
            "port_state": life.get("port_state"),
            "listener_pid": life.get("listener_pid"),
            "detail": life.get("detail"),
            "foreign_executable": life.get("foreign_executable"),
            "managed": life.get("managed"),
            "profile": life.get("profile"),
            "actions": life.get("actions") or {},
        }

    # Cross-check the node's own view against ours. A listener the node cannot
    # see, or a port we cannot reach while the node insists it is serving, is
    # worth surfacing rather than silently preferring one side.
    listener = (payload.get("listener") or {}).get("present")
    record["listening"] = listener
    record["listening_reason"] = (
        f"the node reports a local listener on :{(payload.get('listener') or {}).get('port')}"
        if listener else "the node reports no local listener on the expected port")

    if suppress:
        # The node's own view of its listener is stronger evidence than a
        # handshake from here — and unlike a handshake it costs the sidecar
        # nothing. Only a definite answer resolves it; `None` stays deferred
        # so the wrapper measures the port rather than inventing a verdict.
        if listener is True or listener is False:
            _apply_reachability(
                record, reachable=bool(listener), source=SOURCE_REINS,
                detail=str(record["listening_reason"]),
                note=("the node reports a live listener on the expected port; no "
                      "TCP client was opened because SUPERBRAIN "
                      f"({holder_state}) is holding this sidecar" if listener else
                      "the node reports no local listener on the expected port"),
                probe_state=PROBE_SUPPRESSED,
                probe_reason=(record.get("tcp_probe") or {}).get("reason") or "")
        return record

    if reachable and listener is False:
        record["conflict"] = ("the port accepted a connection from here, but the "
                              "node reports no local listener on it")
    if not reachable and listener is True:
        record["conflict"] = ("the node reports a local listener, but the port "
                              "did not accept a connection from the X1 — check "
                              "the firewall or the bind address")
    return record


# The only SUPERBRAIN states in which something legitimately holds the
# coordinator port. Anything else holding it is a conflict — including ERROR
# and DISASSEMBLING, where a leftover process is exactly what one expects.
COORDINATOR_EXPECTED_HOLDERS = ("READY", "THINKING", "ASSEMBLING")


RPC_ACTIONS = ("start", "stop", "restart", "restore")


def request_action(node_id: str, action: str) -> tuple[bool, dict[str, Any]]:
    """Ask a node to run an approved RPC lifecycle action on itself.

    The Control Center forwards a VERB. It never sends a binary, an argument,
    a path or a port — the node's own configuration decides what `start` means,
    and a node that does not advertise `rpc.lifecycle` simply has no such
    endpoint to call.

    Refusals from the node are surfaced verbatim, because the node is the only
    thing that can see whether :50053 is free, ours, or somebody else's.
    """
    if action not in RPC_ACTIONS:
        return False, {"detail": f"unknown action {action!r}"}

    node_id = node_id.upper()
    sidecar = next((s for s in sidecars() if s["id"] == node_id), None)
    if sidecar is None:
        return False, {"detail": f"{node_id} has no RPC sidecar in the data plane"}

    ov = _node_overlay(node_id)
    reins_node = ov.get("reins_node")
    if not reins_node:
        return False, {"detail": (
            f"{node_id} runs no REINS agent, so it has no lifecycle to invoke — "
            f"{ov.get('lifecycle_reason') or 'operator managed'}")}

    base = reins_adapter.reins_url_for(reins_node)
    if not base:
        return False, {"detail": f"no REINS endpoint configured for {node_id}"}

    # Ask the node what it will permit BEFORE asking it to act, so a refusal
    # reads as a refusal rather than as a failed attempt.
    status_code, payload = _fetch_rpc_status(reins_node)
    if status_code == 404:
        return False, {"detail": (
            "this node's REINS agent has no RPC lifecycle endpoint — deploy the "
            "Phase 6.6 agent to it first")}
    if status_code != 200 or not isinstance(payload, dict):
        return False, {"detail": f"RPC status probe failed (HTTP {status_code})"}
    life = payload.get("lifecycle") or {}
    if not life.get("supported"):
        return False, {"detail": life.get("reason")
                       or "this node does not offer RPC lifecycle"}
    permission = (life.get("actions") or {}).get(action) or {}
    if not permission.get("allowed"):
        return False, {"detail": permission.get("reason")
                       or f"{action} is not permitted right now"}

    refused = reins_adapter.environment_refusal(reins_node)
    if refused is not None:
        return False, {"detail": refused[1]["detail"], "code": refused[1]["code"]}
    code, result = reins_adapter._call(
        f"{base}/rpc/{action}", method="POST", body={},
        timeout=RPC_ACTION_TIMEOUT_S)
    if code == 0:
        return False, {"detail": "the node did not answer the lifecycle request"}
    if code >= 400:
        detail = result.get("detail") if isinstance(result, dict) else str(result)
        return False, {"detail": detail or f"the node refused (HTTP {code})"}
    return True, result if isinstance(result, dict) else {"result": result}


def coordinator_state() -> dict[str, Any]:
    """Who holds the coordinator port, judged HERE and once.

    The verdict lives in `conflict` so the panel and preflight cannot reach
    opposite conclusions from the same reading — one saying the port is calmly
    held by an engaged coordinator while the other blocks ENGAGE over it.
    """
    cfg = coordinator_config()
    open_now, detail, latency = _tcp_open(cfg["host"], cfg["port"], PROBE_TIMEOUT_S)
    sb_state = superbrain_adapter.public_state(probe=False).get("state")
    expected_holder = bool(open_now and sb_state in COORDINATOR_EXPECTED_HOLDERS)
    conflict = bool(open_now and not expected_holder)
    return {
        "host": cfg["host"],
        "port": cfg["port"],
        "endpoint": f"{cfg['host']}:{cfg['port']}",
        "state": COORDINATOR_OCCUPIED if open_now else COORDINATOR_AVAILABLE,
        "detail": detail,
        "latency_ms": latency,
        "superbrain_state": sb_state,
        "expected_holder": expected_holder,
        "conflict": conflict,
        "conflict_reason": (
            f"{cfg['host']}:{cfg['port']} is already accepting connections while "
            f"SUPERBRAIN reports itself {sb_state} — something else holds the "
            "coordinator port and ENGAGE would refuse to start"
            if conflict else None),
        "probed_at": _now(),
    }


def status_all() -> dict[str, Any]:
    rows = [probe_sidecar(s) for s in sidecars()]
    reachable = sum(1 for r in rows if r["reachability"] == REACHABLE)
    confirmed = sum(1 for r in rows if r["ownership"] == CONFIRMED)
    cache_enabled = sum(1 for r in rows if r["cache"]["state"] == CACHE_ENABLED)
    cache_populated = sum(1 for r in rows if r["cache"]["contents"] == CACHE_POPULATED)
    return {
        "sidecars": rows,
        "coordinator": coordinator_state(),
        "counts": {
            "total": len(rows),
            "reachable": reachable,
            "ownership_confirmed": confirmed,
            "cache_enabled": cache_enabled,
            "cache_populated": cache_populated,
        },
        "headline": f"{reachable} / {len(rows)} RPC reachable",
        "note": ("reachability, ownership and caching are separate facts; "
                 "none of them is inferred from another"),
        "cache_clear_supported": False,
        "cache_clear_reason": ("clearing an RPC cache is deliberately out of "
                               "scope — a populated cache is valuable "
                               "experimental state"),
        "checked_at": _now(),
    }


def _reset_for_tests() -> None:
    global _overlay_cache
    _overlay_cache = None
