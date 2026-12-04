"""SUPERBRAIN adapter — Phase 6.4.

SUPERBRAIN is a machine-level operating state, not a ninth operating mode.
It assembles ONE distributed 27B model across four physically distinct
machines and keeps it resident so that many prompts reuse the same loaded
context:

    X1        Vulkan0   local          coordinator + compute
    DESKTOP   RPC0      direct LAN     CUDA
    MSI       RPC1      direct LAN     CUDA
    MAC       RPC2      direct LAN     Metal

State model (never optimistic — every transition is backed by observed
evidence from the coordinator process, its log, and its health endpoint):

    OFFLINE        nothing assembled
    INCOMPLETE     a required mind is absent; ENGAGE must not pretend
    ASSEMBLING     coordinator started, weights being placed
    READY          model loaded AND all four devices verified to hold layers
    THINKING       an inference is in flight on the resident model
    ERROR          assembly or verification failed — never READY
    DISASSEMBLING  coordinator being stopped and the port verified closed

Safety boundaries:
- Only the isolated runtime below <local-path> is ever started, and only
  the fixed llama-server binary named in superbrain.json with a fixed argument
  vector. No shell, no user-supplied arguments, no remote process control.
- The three remote RPC sidecars are PREREQUISITES. This phase probes them and
  reports exactly which mind is absent. It never starts or stops them.
- Production inference (X1 8082, MSI 8080, Desktop 8081, Mac MLX 8081; EXO 52415 rollback-only),
  REINS, AUTO ROUTE, QUALITY and FULL COUNCIL are untouched. The SUPERBRAIN
  coordinator binds its own port and refuses to start if that port is busy.

Test seams: _tcp_open, _file_stat, _spawn_coordinator, _http_get, _read_log
are module-level and monkeypatched by the deterministic suite.
"""

from __future__ import annotations
from node_reservation import guarded_many

import json
import os
import re
import socket
import subprocess
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
import copy

import cc_config

# ---------------------------------------------------------------------------
# States
# ---------------------------------------------------------------------------

OFFLINE = "OFFLINE"
INCOMPLETE = "INCOMPLETE"
ASSEMBLING = "ASSEMBLING"
READY = "READY"
THINKING = "THINKING"
ERROR = "ERROR"
DISASSEMBLING = "DISASSEMBLING"

STATES = (OFFLINE, INCOMPLETE, ASSEMBLING, READY, THINKING, ERROR, DISASSEMBLING)
BUSY_STATES = frozenset({ASSEMBLING, READY, THINKING, DISASSEMBLING})

# Ordered, log-derived assembly ladder. There is no real percentage available
# from llama.cpp during a distributed load, so progress is expressed as
# observed stages plus elapsed time — never a fabricated bar.
STAGE_LADDER: tuple[tuple[str, str], ...] = (
    ("RUNTIME_LOADED", "backends loaded"),
    ("DEVICES_ENUMERATED", "four devices enumerated"),
    ("MODEL_OPENED", "model file opened"),
    ("PLACEMENT_PLANNED", "layers assigned to devices"),
    ("WEIGHTS_UPLOADED", "weights resident on every device"),
    ("KV_ALLOCATED", "KV cache allocated"),
    ("GRAPH_RESERVED", "compute graph reserved"),
    ("SERVING", "coordinator listening"),
)
STAGE_IDS = tuple(s for s, _ in STAGE_LADDER)

MIND_ABSENT = "ABSENT"
MIND_WAITING = "WAITING"
MIND_CONNECTED = "CONNECTED"
MIND_ASSIGNED = "ASSIGNED"
MIND_RESIDENT = "RESIDENT"

SUPERBRAIN_SYSTEM = (
    "You are SUPERBRAIN: one model whose layers are physically distributed "
    "across four machines in a small private lab. Answer the user directly, "
    "technically and completely. Do not describe your own internal mechanics "
    "unless the user asks about them."
)

PROFILE_PATH_ENV = "CC_SUPERBRAIN_PROFILE_PATH"

_lock = threading.RLock()
_session: dict[str, Any] = {}
_process: Any = None
_profile_cache: dict[str, Any] | None = None


# ---------------------------------------------------------------------------
# Profile
# ---------------------------------------------------------------------------

def profile_path() -> Path:
    override = os.environ.get(PROFILE_PATH_ENV)
    return Path(override) if override else (cc_config.CONTROL_CENTER_DIR / "superbrain.json")


def profile(reload: bool = False) -> dict[str, Any]:
    global _profile_cache
    if _profile_cache is not None and not reload:
        return _profile_cache
    try:
        loaded = json.loads(profile_path().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError):
        loaded = {}
    if not isinstance(loaded, dict):
        loaded = {}
    try:
        # Model-manager overlay (Phase 6.7). Identity — byte-for-byte — when
        # the active model is the catalog default, so the proven production
        # profile is never altered by the manager's mere existence.
        from adapters import superbrain_models
        loaded = superbrain_models.apply_active_model(loaded)
    except Exception:
        pass  # a broken catalog must never take the known-good profile down
    _profile_cache = loaded
    return _profile_cache


def minds() -> list[dict[str, Any]]:
    return [m for m in (profile().get("minds") or []) if isinstance(m, dict)]


def required_minds() -> list[dict[str, Any]]:
    return [m for m in minds() if m.get("required", True)]


def _timeout(key: str, fallback: float) -> float:
    try:
        return float((profile().get("timeouts") or {}).get(key, fallback))
    except (TypeError, ValueError):
        return fallback


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Injectable I/O seams
# ---------------------------------------------------------------------------

def _tcp_open(host: str, port: int, timeout: float) -> tuple[bool, str]:
    """True when a TCP connection can be established. Never raises."""
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True, "tcp connect ok"
    except Exception as exc:  # refused / timeout / dns / unreachable
        return False, f"{type(exc).__name__}: {exc}"


def _file_stat(path: str) -> tuple[bool, int]:
    try:
        st = os.stat(path)
        return True, int(st.st_size)
    except OSError:
        return False, 0


def _read_log(path: str) -> str:
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _file_sha256(path: str) -> str | None:
    """SHA-256 of a file, or None. Never raises — evidence collection must
    not be able to block a launch."""
    import hashlib

    try:
        digest = hashlib.sha256()
        with open(path, "rb") as handle:
            for chunk in iter(lambda: handle.read(1 << 20), b""):
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return None


def _http_get(url: str, timeout: float) -> int:
    from coordinator import _http  # reuse the coordinator HTTP helper unchanged

    status, _payload, _ms = _http("GET", url, timeout=timeout)
    return int(status or 0)


def _spawn_coordinator(argv: list[str], log_path: str) -> Any:
    """Start the isolated SUPERBRAIN coordinator. Fixed binary, fixed argv,
    no shell. Returns a Popen-like handle."""
    Path(log_path).parent.mkdir(parents=True, exist_ok=True)
    creationflags = 0
    if os.name == "nt":
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    with open(log_path, "wb") as handle:  # the child keeps its own duplicate
        return subprocess.Popen(  # noqa: S603 — fixed argv from local config, never user input
            argv,
            stdout=handle,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            creationflags=creationflags,
            close_fds=True,
        )


# ---------------------------------------------------------------------------
# Prerequisites
# ---------------------------------------------------------------------------

def probe_minds() -> list[dict[str, Any]]:
    """One row per required mind. Remote minds are probed on their canonical
    direct-LAN RPC endpoint; the Mac Tailscale endpoint is deliberately not
    part of this data plane."""
    rows: list[dict[str, Any]] = []
    prof = profile()
    runtime = prof.get("runtime") or {}
    model = prof.get("model") or {}
    probe_timeout = _timeout("rpc_probe_s", 2.0)
    for mind in minds():
        row = {
            "id": mind.get("id"),
            "display": mind.get("display") or mind.get("id"),
            "device": mind.get("device"),
            "backend": mind.get("backend"),
            "transport": mind.get("transport"),
            "required": bool(mind.get("required", True)),
            "endpoint": None,
            "present": False,
            "detail": "",
        }
        if mind.get("rpc_host"):
            row["endpoint"] = f"{mind['rpc_host']}:{mind['rpc_port']}"
            ok, detail = _tcp_open(str(mind["rpc_host"]), int(mind["rpc_port"]), probe_timeout)
            row["present"] = ok
            row["detail"] = ("RPC sidecar reachable" if ok
                             else f"RPC sidecar not reachable — {detail}")
        else:
            # X1 is local: its participation depends on the isolated runtime
            # binary and the canonical model file being present on this machine.
            server = str(runtime.get("llama_server") or "")
            exists_server, _size = _file_stat(server)
            exists_model, size = _file_stat(str(model.get("path") or ""))
            expected = int(model.get("bytes") or 0)
            if not exists_server:
                row["detail"] = f"isolated runtime missing: {server or '(unconfigured)'}"
            elif not exists_model:
                row["detail"] = f"model file missing: {model.get('path') or '(unconfigured)'}"
            elif expected and size != expected:
                row["detail"] = (f"model size mismatch: {size} bytes on disk, "
                                 f"{expected} expected")
            else:
                row["present"] = True
                row["detail"] = "local Vulkan runtime and canonical model present"
            row["endpoint"] = str(runtime.get("llama_server") or "") or None
        rows.append(row)
    return rows


def absent_minds(rows: list[dict[str, Any]] | None = None) -> list[str]:
    rows = rows if rows is not None else probe_minds()
    return [str(r["id"]) for r in rows if r.get("required") and not r.get("present")]


# ---------------------------------------------------------------------------
# Log parsing — all assembly evidence is derived from the coordinator's own log
# ---------------------------------------------------------------------------

_RE_DEVICE_ENUM = re.compile(r"-\s+(RPC\d+)\s*:\s*([0-9a-fA-F.:]+:\d+)")
_RE_VULKAN_ENUM = re.compile(r"-\s+(Vulkan\d+)\s*:")
_RE_LAYER = re.compile(r"layer\s+(\d+)\s+assigned to device\s+(\S+?),")
_RE_BUFFER = re.compile(r"model buffer size\s*=", re.I)
_RE_BUFFER_DEV = re.compile(r"load_tensors:\s+(\S+?)(?:\[([0-9a-fA-F.:]+:\d+)\])?\s+model buffer size")


def device_host_map(log_text: str) -> dict[str, str]:
    """Device token -> 'host:port', straight from the coordinator's own
    device enumeration. This is what makes the RPC0/RPC1/RPC2 -> machine
    mapping evidence rather than assumption."""
    return {dev: addr for dev, addr in _RE_DEVICE_ENUM.findall(log_text or "")}


def layer_assignments(log_text: str) -> dict[str, list[int]]:
    out: dict[str, list[int]] = {}
    for layer, device in _RE_LAYER.findall(log_text or ""):
        out.setdefault(device, []).append(int(layer))
    for device in out:
        out[device] = sorted(set(out[device]))
    return out


def resident_devices(log_text: str) -> set[str]:
    """Devices that reported a model buffer, i.e. weights actually landed.
    llama.cpp labels every RPC buffer 'RPC0[host:port]', so the address is
    the reliable identifier and the bare token is only a fallback."""
    found: set[str] = set()
    for token, addr in _RE_BUFFER_DEV.findall(log_text or ""):
        found.add(addr or token)
    return found


def observed_stages(log_text: str) -> list[str]:
    text = log_text or ""
    seen: list[str] = []
    if "load_backend:" in text:
        seen.append("RUNTIME_LOADED")
    enumerated = device_host_map(text)
    if enumerated and _RE_VULKAN_ENUM.search(text):
        seen.append("DEVICES_ENUMERATED")
    if "loading model '" in text or "loading model tensors" in text:
        seen.append("MODEL_OPENED")
    if _RE_LAYER.search(text):
        seen.append("PLACEMENT_PLANNED")
    if _RE_BUFFER.search(text):
        seen.append("WEIGHTS_UPLOADED")
    if "KV buffer size" in text:
        seen.append("KV_ALLOCATED")
    if "graph splits" in text:
        seen.append("GRAPH_RESERVED")
    if "listening on http" in text:
        seen.append("SERVING")
    return [s for s in STAGE_IDS if s in seen]


def _mind_address(mind: dict[str, Any]) -> str | None:
    if mind.get("rpc_host"):
        return f"{mind['rpc_host']}:{mind['rpc_port']}"
    return None


def resolve_placement(log_text: str) -> dict[str, Any]:
    """Map observed device layer assignments onto the four required minds.

    Devices are matched by the address the coordinator itself enumerated;
    the configured device token is only used when the log offers no address
    (as for the local Vulkan device)."""
    dev_addr = device_host_map(log_text)
    addr_dev = {addr: dev for dev, addr in dev_addr.items()}
    assignments = layer_assignments(log_text)
    resident = resident_devices(log_text)
    rows: list[dict[str, Any]] = []
    for mind in minds():
        addr = _mind_address(mind)
        device = addr_dev.get(addr) if addr else mind.get("device")
        if device is None:
            device = mind.get("device")
        layers = assignments.get(str(device), [])
        is_resident = (addr in resident) if addr else (str(device) in resident)
        rows.append({
            "id": mind.get("id"),
            "display": mind.get("display") or mind.get("id"),
            "device": device,
            "device_configured": mind.get("device"),
            "backend": mind.get("backend"),
            "transport": mind.get("transport"),
            "address": addr,
            "layer_count": len(layers),
            "first_layer": layers[0] if layers else None,
            "last_layer": layers[-1] if layers else None,
            "layers_label": (f"layers {layers[0]}-{layers[-1]}" if layers else "no layers"),
            "contiguous": bool(layers) and layers[-1] - layers[0] + 1 == len(layers),
            "resident": bool(is_resident),
        })
    total = sum(r["layer_count"] for r in rows)
    missing = [r["id"] for r in rows if r["layer_count"] == 0]
    unknown_devices = sorted(set(assignments) - {str(r["device"]) for r in rows})
    return {
        "rows": rows,
        "total_layers": total,
        "minds_with_layers": sum(1 for r in rows if r["layer_count"]),
        "minds_required": len(required_minds()),
        "missing": missing,
        "unexpected_devices": unknown_devices,
        "verified": not missing and not unknown_devices and total > 0,
    }


def mind_progress(rows: list[dict[str, Any]], log_text: str) -> list[dict[str, Any]]:
    """Per-mind live status during ASSEMBLING, derived from the log only."""
    dev_addr = device_host_map(log_text)
    addr_dev = {addr: dev for dev, addr in dev_addr.items()}
    assignments = layer_assignments(log_text)
    resident = resident_devices(log_text)
    out = []
    for row in rows:
        mind = next((m for m in minds() if m.get("id") == row.get("id")), {})
        addr = _mind_address(mind)
        device = addr_dev.get(addr) if addr else mind.get("device")
        status = MIND_WAITING
        if not row.get("present"):
            status = MIND_ABSENT
        elif addr and addr in resident or (not addr and str(device) in resident):
            status = MIND_RESIDENT
        elif device and assignments.get(str(device)):
            status = MIND_ASSIGNED
        elif device is not None and (not addr or addr in addr_dev.values() or addr in dev_addr.values()):
            status = MIND_CONNECTED
        out.append({**row, "device_observed": device, "assembly_status": status})
    return out


# ---------------------------------------------------------------------------
# Session record
# ---------------------------------------------------------------------------

def _blank_session() -> dict[str, Any]:
    return {
        "session_id": None,
        "state": OFFLINE,
        "since": _now(),
        "engaged_at": None,
        "ready_at": None,
        "assembly_ms": None,
        "last_error": None,
        "error_code": None,
        "minds": [],
        "stages": [],
        "stage_events": [],
        "placement": None,
        "log_path": None,
        "pid": None,
        "argv": None,
        "runtime_sha256": None,
        "requests": 0,
        "active_job": None,
        "model_reloads": 0,
        "disassembled_at": None,
        "port_closed_verified": None,
    }


def evidence_session_facts() -> dict[str, Any]:
    """Bound read-only copy of independently observed session facts.

    Never calls `_state()` (which initializes an empty session). Evidence
    readers must not create session policy state as a side effect.
    """
    with _lock:
        if not _session or not _session.get("session_id"):
            return {}
        keys = ("session_id", "state", "pid", "argv", "runtime_sha256",
                "placement", "engaged_at", "ready_at", "log_path")
        return {k: copy.deepcopy(_session.get(k)) for k in keys}


def execution_identity_facts() -> dict[str, Any]:
    """Passive Superbrain identity dimensions for evidence records only."""
    from adapters.execution_identity import from_superbrain_session
    return from_superbrain_session(evidence_session_facts())


def _state() -> dict[str, Any]:
    if not _session:
        _session.update(_blank_session())
    return _session


def _set_state(state: str, *, error: str | None = None, code: str | None = None) -> None:
    session = _state()
    if session.get("state") != state:
        session["since"] = _now()
    session["state"] = state
    session["last_error"] = error
    session["error_code"] = code


def _note_stage(stage: str) -> None:
    with _lock:
        session = _state()
        if stage not in session["stages"]:
            session["stages"].append(stage)
            session["stage_events"].append({"stage": stage, "at": _now()})


# ---------------------------------------------------------------------------
# Public state
# ---------------------------------------------------------------------------

def _resident_health(probe: bool = True) -> bool:
    """Revalidate only the owned process and its existing health endpoint.

    HTTP happens outside the lock. Compare-and-set prevents a late probe from
    reviving or damaging another session. Read-only callers use a five-second
    health lease plus a fresh process check; expired evidence is not READY.
    """
    with _lock:
        session = _state()
        sid, proc, state = session.get("session_id"), _process, session.get("state")
        if state not in (READY, THINKING): return False
        try: alive = proc is not None and proc.poll() is None
        except Exception: alive = False
        checked = session.get("health_checked_monotonic", 0)
    healthy = alive and time.monotonic() - checked <= 5
    if alive and probe:
        try: healthy = _http_get(worker_profile()["health"], 2.0) == 200
        except Exception: healthy = False
    with _lock:
        current = _state()
        if current.get("session_id") != sid or _process is not proc or current.get("state") != state:
            return False
        if not alive or (probe and not healthy):
            _set_state(ERROR)
            current["last_error"] = "Resident process or health check failed"
            current["error_code"] = "RESIDENT_HEALTH_FAILED"
        if probe: current["health_checked_monotonic"] = time.monotonic() if healthy else 0
        return bool(healthy)


def public_state(probe: bool = True) -> dict[str, Any]:
    healthy = _resident_health(probe)
    prof = profile()
    model = prof.get("model") or {}
    inference = prof.get("inference") or {}
    coordinator_cfg = prof.get("coordinator") or {}
    with _lock:
        session = dict(_state())
    state = session["state"]
    if state == READY and not healthy:
        # Assembly may have completed while the first observation was in flight.
        healthy = _resident_health(False)
        if not healthy: state = "UNKNOWN"

    if probe and state in (OFFLINE, INCOMPLETE, ERROR):
        rows = probe_minds()
        absent = [r["id"] for r in rows if r.get("required") and not r.get("present")]
        if state in (OFFLINE, INCOMPLETE):
            # COMPARE-AND-SET. probe_minds() ran WITHOUT the lock (~seconds),
            # so a concurrent engage() may have moved the session to ASSEMBLING
            # meanwhile. Re-read the live state under the lock and reconcile
            # ONLY if it is still idle/incomplete — never clobber a live
            # ASSEMBLING/READY/THINKING/DISASSEMBLING transition (that false
            # OFFLINE is exactly what made the switch FSM roll back a healthy
            # assembly and orphan its coordinator).
            with _lock:
                current = _state().get("state")
                if current in (OFFLINE, INCOMPLETE):
                    state = INCOMPLETE if absent else OFFLINE
                    _state()["state"] = state
                    _state()["minds"] = rows
                else:
                    # a transition won during the probe — respect it, report
                    # the live session's own minds, and touch nothing
                    state = current
                    rows = _state().get("minds") or rows
                    absent = [r["id"] for r in rows
                              if r.get("required") and not r.get("present")]
    else:
        rows = session.get("minds") or []
        absent = [r["id"] for r in rows if r.get("required") and not r.get("present")]

    log_text = ""
    if state in (ASSEMBLING, DISASSEMBLING) and session.get("log_path"):
        log_text = _read_log(str(session["log_path"]))
    stages = observed_stages(log_text) if log_text else session.get("stages") or []
    elapsed_s = None
    if session.get("engaged_at") and state in (ASSEMBLING, DISASSEMBLING):
        elapsed_s = round(time.time() - float(session.get("engaged_monotonic") or time.time()), 1)

    present = sum(1 for r in rows if r.get("required") and r.get("present"))
    required = len(required_minds())

    placement = session.get("placement")
    if state == ASSEMBLING and log_text:
        rows = mind_progress(rows, log_text)

    accepted = prof.get("accepted_profile") or {}
    return {
        "capability": "SUPERBRAIN",
        "phase": prof.get("phase") or "6.4",
        "experimental": True,
        "counts_toward_modes": False,
        "state": state,
        "since": session.get("since"),
        "session_id": session.get("session_id"),
        "assembly": {"present": present, "required": required,
                     "label": f"{present} / {required}",
                     "complete": present == required,
                     "absent": absent},
        "minds": rows,
        "model": {
            "id": model.get("id"),
            "display": model.get("display"),
            "quantization": model.get("quantization"),
            "bytes": model.get("bytes"),
            "path": model.get("path"),
        },
        "context": inference.get("context"),
        "tensor_split": inference.get("tensor_split"),
        "endpoint": coordinator_cfg.get("endpoint"),
        "placement": placement,
        "stages": stages,
        "stage_ladder": [{"id": sid, "label": label} for sid, label in STAGE_LADDER],
        "stage_events": session.get("stage_events") or [],
        "elapsed_s": elapsed_s,
        "assembly_ms": session.get("assembly_ms"),
        "engaged_at": session.get("engaged_at"),
        "ready_at": session.get("ready_at"),
        "requests": session.get("requests", 0),
        "model_reloads": session.get("model_reloads", 0),
        "active_job": session.get("active_job"),
        "pid": session.get("pid"),
        "argv": session.get("argv"),
        "runtime_sha256": session.get("runtime_sha256"),
        "log_path": session.get("log_path"),
        "last_error": session.get("last_error"),
        "error_code": session.get("error_code"),
        "port_closed_verified": session.get("port_closed_verified"),
        "accepted_profile": accepted,
        "engineering_history": prof.get("engineering_history") or [],
        "data_plane": prof.get("data_plane") or {},
        "can_engage": state in (OFFLINE, INCOMPLETE, ERROR),
        "can_ask": state == READY and healthy,
        "process_healthy": healthy,
        "resident": healthy and state in (READY, THINKING),
        "can_disengage": state in (READY, ERROR, ASSEMBLING),
    }


# ---------------------------------------------------------------------------
# ENGAGE
# ---------------------------------------------------------------------------

def _argv() -> list[str]:
    prof = profile()
    runtime = prof.get("runtime") or {}
    model = prof.get("model") or {}
    inference = prof.get("inference") or {}
    coordinator_cfg = prof.get("coordinator") or {}
    rpc = ",".join(f"{m['rpc_host']}:{m['rpc_port']}" for m in minds() if m.get("rpc_host"))
    # Optional per-model launch options from the catalog entry (an opaque,
    # validated list of strings — e.g. KV-cache types or a fork's flags).
    # They are validated by the model manager BEFORE a switch is accepted
    # (strings only, reserved coordinator-controlled flags refused) and are
    # config-file data, never request input. The default profile defines none,
    # so the proven launch vector is unchanged when this list is absent.
    extra = inference.get("launch_options")
    extra_args = [str(a) for a in extra] if isinstance(extra, list) else []
    return [
        str(runtime.get("llama_server")),
        "--model", str(model.get("path")),
        "--alias", str(inference.get("alias") or model.get("id") or "SUPERBRAIN"),
        "--host", str(coordinator_cfg.get("bind_host") or "127.0.0.1"),
        "--port", str(coordinator_cfg.get("port") or 8184),
        "--ctx-size", str(inference.get("context") or 4096),
        "--n-gpu-layers", str(inference.get("n_gpu_layers") or 99),
        "--split-mode", str(inference.get("split_mode") or "layer"),
        "--tensor-split", str(inference.get("tensor_split") or "2,9,5,7"),
        "--rpc", rpc,
        "--parallel", str(inference.get("parallel") or 1),
        *extra_args,
        # Verbosity 5 is REQUIRED: the per-layer device assignment lines that
        # prove four-machine placement are debug level. Placed after any
        # per-model options so nothing can lower it.
        "-lv", "5",
    ]


def _log_path(session_id: str) -> str:
    runtime = profile().get("runtime") or {}
    base = Path(str(runtime.get("log_dir") or (Path(str(runtime.get("root") or ".")) / "logs")))
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    return str(base / f"superbrain-{stamp}-{session_id}.log")


def engage(*, _inline: bool = False) -> tuple[bool, dict[str, Any]]:
    """Verify, launch, load once, verify placement, hold resident."""
    # B-4: refuse engage unless effective control policy is ACTIVE (fail closed).
    try:
        import sys as _sys
        from pathlib import Path as _Path
        _REINS = _Path(__file__).resolve().parents[2] / "reins"
        _REINS_NEXT = _Path(__file__).resolve().parents[2] / "reins-next"
        for _p in (_REINS, _REINS_NEXT):
            if str(_p) not in _sys.path:
                _sys.path.insert(0, str(_p))
        import companion_control_policy as _CCP
        _CCP.require_admission_for_node()
    except Exception as _exc:
        return False, {"detail": str(_exc), "error": "CONTROL_POLICY_DENIED",
                       "state": _state().get("state")}
    with _lock:
        session = _state()
        if session["state"] in BUSY_STATES:
            return False, {"detail": f"SUPERBRAIN is already {session['state']}",
                           "state": session["state"]}
        session.update(_blank_session())
        session["session_id"] = uuid.uuid4().hex[:12]
        session["engaged_at"] = _now()
        session["engaged_monotonic"] = time.time()
        session["state"] = ASSEMBLING
        session["since"] = _now()
        session_id = session["session_id"]
    if _inline:
        # A model switch already owns the participant reservations. Execute in
        # that same context, rather than handing its claims to another thread.
        _assemble(session_id)
    else:
        threading.Thread(target=_assemble, args=(session_id,), daemon=True,
                         name=f"superbrain-{session_id}").start()
    return True, {"state": ASSEMBLING, "session_id": session_id}


def _current(session_id: str) -> bool:
    """An assembly attempt may only mutate the session it started. Anything
    else (a later ENGAGE, a DISENGAGE, a test reset) makes it stale, and a
    stale attempt must never write state — least of all READY."""
    return _state().get("session_id") == session_id


def session_status(session_id: str) -> dict[str, Any]:
    """Read-only status of a SPECIFIC session, for the switch waiter to bind
    to the session engage() returned. No probing, no mutation — so it can
    never itself trigger the reconcile that clobbers state."""
    with _lock:
        s = _state()
        return {
            "matched": s.get("session_id") == session_id,
            "session_id": s.get("session_id"),
            "state": s.get("state"),
            "ready_at": s.get("ready_at"),
            "error_code": s.get("error_code"),
            "engaged_at": s.get("engaged_at"),
            "pid": s.get("pid"),
        }


def _pid_alive(pid: Any) -> bool:
    """Best-effort cross-platform liveness. Windows-safe (no os.kill, which
    can terminate). Monkeypatched in tests."""
    if not pid:
        return False
    try:
        import psutil  # type: ignore
        return psutil.pid_exists(int(pid))
    except Exception:
        pass
    if os.name == "nt":
        try:
            import ctypes
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            handle = ctypes.windll.kernel32.OpenProcess(  # type: ignore
                PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
            if handle:
                ctypes.windll.kernel32.CloseHandle(handle)  # type: ignore
                return True
            return False
        except Exception:
            return False
    try:
        os.kill(int(pid), 0)
        return True
    except PermissionError:
        return True
    except OSError:
        return False


def has_owned_coordinator() -> bool:
    """True if a Superbrain coordinator this process is responsible for is
    still alive — either the in-process handle, or a recorded pid that is
    still running. Used so a failed switch/disengage can always tear down its
    own coordinator rather than orphaning it."""
    if _process is not None:
        try:
            if _process.poll() is None:
                return True
        except Exception:
            pass
    with _lock:
        pid = _state().get("pid")
    return _pid_alive(pid)


def _reconcile_stale_locked() -> None:
    """Caller holds _lock. If the session records a pid that is no longer
    alive and we hold no process handle, the live-session metadata is stale
    (an orphan we lost track of, since torn down). Reset to a clean OFFLINE so
    can_engage/can_disengage tell the truth."""
    session = _state()
    pid = session.get("pid")
    if pid and _process is None and not _pid_alive(pid):
        session.update(_blank_session())
        session["state"] = OFFLINE


def _fail(session_id: str, code: str, detail: str) -> None:
    with _lock:
        if not _current(session_id):
            return
        _set_state(ERROR, error=detail, code=code)
        _persist_session()


def _incomplete(session_id: str, absent: list[str], rows: list[dict[str, Any]]) -> None:
    with _lock:
        if not _current(session_id):
            return
        session = _state()
        session["minds"] = rows
        _set_state(INCOMPLETE,
                   error="absent minds: " + ", ".join(absent),
                   code="MINDS_ABSENT")
        session["engaged_at"] = None


def _fail_after_cleanup(session_id: str, code: str, detail: str) -> None:
    """Preserve the primary assembly failure even when teardown is refused.

    Cleanup remains subject to current policy; a failed stop must not strand
    the session in ASSEMBLING or replace the failure that required cleanup.
    """
    try:
        _stop_process()
    except Exception as cleanup_error:
        detail += f"; cleanup failed: {type(cleanup_error).__name__}: {cleanup_error}"
    _fail(session_id, code, detail)


def _assemble(session_id: str) -> None:
    return _assemble_reserved(session_id)


def _assemble_reserved(session_id: str) -> None:
    from contextlib import ExitStack
    from node_reservation import operations, ReservationBlocked
    from companion_control_policy import PolicyAdmissionError
    global _process
    admission = ExitStack()
    prof = profile()
    runtime = prof.get("runtime") or {}
    model = prof.get("model") or {}
    coordinator_cfg = prof.get("coordinator") or {}
    started = time.time()

    try:
        # 1 — every required participant must be present before anything starts
        rows = probe_minds()
        with _lock:
            if not _current(session_id):
                return
            _state()["minds"] = rows
        absent = [str(r["id"]) for r in rows if r.get("required") and not r.get("present")]
        if absent:
            _incomplete(session_id, absent, rows)
            return

        # 2 — the canonical model must be the canonical model
        model_path = str(model.get("path") or "")
        exists, size = _file_stat(model_path)
        if not exists:
            _fail(session_id, "MODEL_MISSING", f"canonical model not found: {model_path}")
            return
        expected = int(model.get("bytes") or 0)
        if expected and size != expected:
            _fail(session_id, "MODEL_SIZE_MISMATCH",
                  f"{model_path} is {size} bytes; canonical profile expects {expected}")
            return

        server = str(runtime.get("llama_server") or "")
        if not _file_stat(server)[0]:
            _fail(session_id, "RUNTIME_MISSING", f"isolated coordinator runtime not found: {server}")
            return

        # 3 — never collide with anything already holding the port
        host = str(coordinator_cfg.get("bind_host") or "127.0.0.1")
        port = int(coordinator_cfg.get("port") or 8184)
        busy, _detail = _tcp_open(host, port, _timeout("rpc_probe_s", 2.0))
        if busy:
            _fail(session_id, "PORT_IN_USE",
                  f"{host}:{port} is already in use; refusing to start a second coordinator")
            return

        # Preserve read-only validation outcomes; fence the first mutation and
        # retain all participant claims through launch and readiness checks.
        admission.enter_context(operations([m.get('id') for m in minds()],
                                           'MUTATION', ttl_s=3600, policy=True))
        log_path = _log_path(session_id)
        argv = _argv()
        with _lock:
            if not _current(session_id):
                return
            _state()["log_path"] = log_path
            # The exact launch vector is session evidence: what was actually
            # run, not what the profile currently says. Nothing in it is
            # secret — model paths, split, ports on the private LAN. The
            # binary's SHA-256 completes the runtime identity: argv names the
            # path, the hash pins the bytes behind it.
            _state()["argv"] = argv
            _state()["runtime_sha256"] = _file_sha256(argv[0]) if argv else None
        proc = _spawn_coordinator(argv, log_path)
        _process = proc
        with _lock:
            _state()["pid"] = getattr(proc, "pid", None)

        # 4 — load once, watching the coordinator's own log for real evidence
        health_url = str(coordinator_cfg.get("health") or f"http://{host}:{port}/health")
        deadline = time.time() + _timeout("assemble_timeout_s", 1800.0)
        poll = _timeout("health_poll_interval_s", 3.0)
        serving = False
        while time.time() < deadline:
            with _lock:
                if not _current(session_id) or _state().get("state") == DISASSEMBLING:
                    return
            log_text = _read_log(log_path)
            for stage in observed_stages(log_text):
                _note_stage(stage)
            if proc.poll() is not None:
                tail = "\n".join(log_text.strip().splitlines()[-12:])
                _fail(session_id, "COORDINATOR_EXITED",
                      f"coordinator exited with code {proc.poll()} during assembly\n{tail}")
                return
            if _http_get(health_url, 5.0) == 200:
                serving = True
                break
            time.sleep(poll)

        if not serving:
            _fail_after_cleanup(session_id, "ASSEMBLY_TIMEOUT",
                  f"model did not finish loading within "
                  f"{int(_timeout('assemble_timeout_s', 1800.0))}s")
            return

        # 5 — READY requires verified placement on all four machines
        log_text = _read_log(log_path)
        placement = resolve_placement(log_text)
        with _lock:
            if not _current(session_id):
                return
            _state()["placement"] = placement
        if not placement["verified"]:
            reason = ("no layers on " + ", ".join(placement["missing"])
                      if placement["missing"]
                      else "unexpected devices: " + ", ".join(placement["unexpected_devices"]))
            _fail_after_cleanup(session_id, "PLACEMENT_UNVERIFIED",
                  f"four-machine placement could not be verified — {reason}")
            return

        with _lock:
            if not _current(session_id):
                return
            session = _state()
            session["ready_at"] = _now()
            session["health_checked_monotonic"] = time.monotonic()
            session["assembly_ms"] = round((time.time() - started) * 1000, 1)
            session["minds"] = mind_progress(session.get("minds") or [], log_text)
            _set_state(READY)
            # The record exists before READY is announced, never after: an
            # observer that sees READY can always find the session evidence.
            _persist_session()
    except PolicyAdmissionError as exc:
        _fail(session_id, 'ADMISSION_DENIED', str(exc))
    except ReservationBlocked as exc:
        _fail(session_id, 'NODE_RESERVED', str(exc))
    except Exception as exc:  # assembly failure must never crash the server
        _fail_after_cleanup(session_id, "ASSEMBLY_FAILED", f"{type(exc).__name__}: {exc}")
    finally:
        admission.close()


# ---------------------------------------------------------------------------
# DISENGAGE
# ---------------------------------------------------------------------------

@guarded_many(lambda: [m.get('id') for m in minds()], policy=True)
def _stop_process() -> None:
    global _process
    proc = _process
    if proc is None:
        return
    try:
        if proc.poll() is None:
            proc.terminate()
            deadline = time.time() + _timeout("disassemble_timeout_s", 60.0) / 2
            while time.time() < deadline and proc.poll() is None:
                time.sleep(0.2)
            if proc.poll() is None:
                proc.kill()
    except Exception:
        from node_reservation import current
        for mind in minds(): current(mind['id'], 'MUTATION').retain_uncertainty()
    if proc.poll() is None:
        from node_reservation import current
        for mind in minds(): current(mind['id'], 'MUTATION').retain_uncertainty()
    _process = None


@guarded_many(lambda *a, **k: [m.get('id') for m in minds()], policy=True)
def disengage(force: bool = False) -> tuple[bool, dict[str, Any]]:
    """Stop ONLY the experimental coordinator. Production inference systems
    are never signalled."""
    prof = profile()
    coordinator_cfg = prof.get("coordinator") or {}
    owned = has_owned_coordinator()
    with _lock:
        session = _state()
        state = session["state"]
        if state == THINKING and not force:
            return False, {
                "detail": ("an inference is currently in flight on the resident model; "
                           "wait for it to finish, or repeat with force to abandon it"),
                "state": state, "active_job": session.get("active_job"),
                "requires_force": True,
            }
        if state in (OFFLINE, INCOMPLETE):
            # Normally nothing to stop — BUT a failed switch can leave an OWNED
            # coordinator running while the state reads idle/incomplete (the
            # orphan case). If we own a live coordinator, tear it down instead
            # of refusing; otherwise reconcile any stale pid/session and report.
            if not owned:
                _reconcile_stale_locked()
                return False, {"detail": "SUPERBRAIN is not engaged (no owned "
                                         "coordinator to stop)",
                               "state": _state()["state"]}
        _set_state(DISASSEMBLING)

    _stop_process()

    host = str(coordinator_cfg.get("bind_host") or "127.0.0.1")
    port = int(coordinator_cfg.get("port") or 8184)
    deadline = time.time() + _timeout("disassemble_timeout_s", 60.0)
    closed = False
    while time.time() < deadline:
        open_now, _detail = _tcp_open(host, port, 1.0)
        if not open_now:
            closed = True
            break
        time.sleep(0.5)

    with _lock:
        session = _state()
        session["port_closed_verified"] = closed
        session["disassembled_at"] = _now()
        if closed:
            # Distributed allocations are held by the RPC sidecars for the
            # lifetime of the client connection; closing the coordinator
            # releases them. The sidecars themselves are left running.
            _persist_session()
            session.update(_blank_session())
            session["port_closed_verified"] = True
            _set_state(OFFLINE)
            return True, {"state": OFFLINE, "port_closed_verified": True}
        _set_state(ERROR,
                   error=f"{host}:{port} is still accepting connections after stop",
                   code="PORT_STILL_OPEN")
        _persist_session()
        return False, {"detail": f"{host}:{port} did not close", "state": ERROR}


# ---------------------------------------------------------------------------
# Inference on the resident model
# ---------------------------------------------------------------------------

def worker_profile() -> dict[str, Any]:
    """A coordinator-shaped worker profile for the resident distributed model,
    so SUPERBRAIN answers travel the existing real streaming path."""
    prof = profile()
    coordinator_cfg = prof.get("coordinator") or {}
    inference = prof.get("inference") or {}
    model = prof.get("model") or {}
    endpoint = str(coordinator_cfg.get("endpoint") or "http://127.0.0.1:8184/v1")
    return {
        "id": "SUPERBRAIN",
        "reservation_nodes": [m.get("id") for m in minds()],
        "name": "SUPERBRAIN",
        "role": "DISTRIBUTED_SUPERBRAIN",
        "backend": "LLAMA_CPP_DISTRIBUTED",
        "base": endpoint,
        "health": str(coordinator_cfg.get("health") or endpoint.rstrip("/") + "/health"),
        "health_kind": "health",
        "model": str(inference.get("alias") or model.get("id") or "SUPERBRAIN"),
        "system": SUPERBRAIN_SYSTEM,
        "timeout_s": float(inference.get("timeout_s") or 900),
        "max_tokens": int(inference.get("max_tokens") or 700),
        "send_thinking_kwargs": True,
        "fold_system_into_user": False,
    }


def begin_inference(job_id: str) -> tuple[bool, str | None]:
    if not _resident_health(True):
        return False, "Resident session is not healthy and askable"
    with _lock:
        session = _state()
        if session["state"] != READY:
            return False, (f"SUPERBRAIN is {session['state']}; "
                           "it must be READY before it can be asked anything")
        _set_state(THINKING)
        session["active_job"] = job_id
        session["requests"] = int(session.get("requests") or 0) + 1
        return True, None


def end_inference(job_id: str) -> None:
    healthy = _resident_health(True)
    with _lock:
        session = _state()
        if session.get("active_job") != job_id:
            return
        session["active_job"] = None
        if session["state"] == THINKING:
            _set_state(READY if healthy else ERROR)


def session_snapshot() -> dict[str, Any]:
    """Immutable-ish view recorded on every SUPERBRAIN request."""
    prof = profile()
    with _lock:
        session = dict(_state())
    inference = prof.get("inference") or {}
    model = prof.get("model") or {}
    placement = session.get("placement") or {}
    return {
        "session_id": session.get("session_id"),
        "engaged_at": session.get("engaged_at"),
        "ready_at": session.get("ready_at"),
        "assembly_ms": session.get("assembly_ms"),
        "model": model.get("id"),
        "model_display": model.get("display"),
        "model_path": model.get("path"),
        "model_bytes": model.get("bytes"),
        "quantization": model.get("quantization"),
        "context": inference.get("context"),
        "tensor_split": inference.get("tensor_split"),
        "endpoint": (prof.get("coordinator") or {}).get("endpoint"),
        "per_device_allocation": placement.get("rows"),
        "total_layers": placement.get("total_layers"),
        "request_index": session.get("requests"),
        "model_reloads": session.get("model_reloads", 0),
    }


# ---------------------------------------------------------------------------
# Persistence — SUPERBRAIN records live apart from normal mode runs
# ---------------------------------------------------------------------------

def artifact_dir() -> Path:
    return cc_config.RUNS_DIR / "superbrain"


def session_dir() -> Path:
    return artifact_dir() / "sessions"


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(payload, indent=2, ensure_ascii=False, default=str),
                    encoding="utf-8")
    temp.replace(path)


def _persist_session() -> None:
    with _lock:
        session = dict(_state())
    sid = session.get("session_id")
    if not sid:
        return
    try:
        _write_json(session_dir() / f"{sid}.json", {
            "kind": "superbrain-session",
            "session": {k: v for k, v in session.items() if k != "engaged_monotonic"},
            "profile": {
                "model": profile().get("model"),
                "inference": profile().get("inference"),
                "minds": profile().get("minds"),
                "data_plane": profile().get("data_plane"),
            },
        })
    except Exception:
        pass  # a record failure must never disturb the resident model


def persist_request(payload: dict[str, Any]) -> str | None:
    job_id = str((payload.get("job") or {}).get("id") or "")
    if not re.fullmatch(r"[0-9a-f]{12}", job_id):
        return None
    try:
        path = artifact_dir() / f"{job_id}.json"
        _write_json(path, payload)
        return str(path)
    except Exception:
        return None


def _reset_for_tests() -> None:
    global _process, _profile_cache
    with _lock:
        _session.clear()
        _session.update(_blank_session())
    _process = None
    _profile_cache = None
