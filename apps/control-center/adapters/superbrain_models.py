"""SUPERBRAIN model manager — catalog + safe switching state machine.

The catalog (control-center/superbrain-models.json) is the single source of
truth for which distributed models exist: file path, quantization, layer
count, required minds, tensor split and known-good preset. Both the backend
and the UI read it through this module; no model logic lives in GUI code.

Availability is PROBED, never asserted: a catalog entry whose .gguf is not on
disk reports MISSING_FILES no matter what the file says. There is no fake
"installed" status and no fake benchmark number — every figure surfaced here
is either probed right now or carries its recorded provenance.

Switching state machine:

    IDLE          no switch in progress
    VALIDATING    files, split, RPC nodes and launch parameters checked
    STOPPING      the current coordinator being disengaged
    LOADING       the new model applied and ENGAGE issued
    ASSEMBLING    the coordinator is loading; progress mirrors its own log
    READY         the requested model is loaded with verified placement
    ERROR         the switch failed — the actual error is recorded
    ROLLING_BACK  restoring the previously working configuration

Rules enforced here:
- duplicate switch requests are refused while one is active
- LOADING/ASSEMBLING are never presented as READY — READY is only set after
  adapters/superbrain.py reports verified placement
- there is no silent fallback: a failed switch surfaces its error, then
  attempts rollback to the recorded previous configuration when safe, and
  records whether that rollback succeeded
- RPC ownership release is part of the switch transaction: sidecars held by
  the coordinator being replaced are tolerated during validation (they are
  ours and STOPPING frees them), verified reachable again after STOPPING and
  before LOADING, and sidecars held by anything we do NOT own still refuse
  the switch (RPC_NODE_ABSENT)

Integration: the active model is an overlay applied by superbrain.profile().
When the active model IS the catalog default (today's known-good Qwen 27B),
the overlay is the identity and the existing SUPERBRAIN behaviour is
byte-for-byte unchanged. The Mac RPC sidecar on 50053, production inference,
REINS and Ask-the-Lab routing are never touched from here.

Test seams: this module deliberately calls superbrain._file_stat,
superbrain._tcp_open and superbrain._timeout at call time, so the existing
monkeypatched fake world governs it too.
"""

from __future__ import annotations

import json
import os
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import cc_config
import sys as _sys
from pathlib import Path as _Path
_REINS = _Path(__file__).resolve().parents[2] / "reins"
_REINS_NEXT = _Path(__file__).resolve().parents[2] / "reins-next"
for _p in (_REINS, _REINS_NEXT):
    if str(_p) not in _sys.path:
        _sys.path.insert(0, str(_p))


def _require_control_policy_admission(cfg=None) -> None:
    """Fail-closed B-4 gate for Superbrain model switch.

    Uses authoritative node CONFIG (reins_config.load_config) unless *cfg*
    is supplied (tests / explicit callers). Never admits on a hardcoded {}.
    """
    import companion_control_policy as _CCP
    _CCP.require_admission_for_node(cfg)


try:  # sibling adapter — package and flat imports both occur in this repo
    from adapters import superbrain
except ImportError:  # pragma: no cover
    import superbrain  # type: ignore

# ---------------------------------------------------------------------------
# Switch states
# ---------------------------------------------------------------------------

IDLE = "IDLE"
VALIDATING = "VALIDATING"
STOPPING = "STOPPING"
LOADING = "LOADING"
ASSEMBLING = "ASSEMBLING"
READY = "READY"
ERROR = "ERROR"
ROLLING_BACK = "ROLLING_BACK"

SWITCH_STATES = (IDLE, VALIDATING, STOPPING, LOADING, ASSEMBLING, READY, ERROR, ROLLING_BACK)
ACTIVE_SWITCH_STATES = frozenset({VALIDATING, STOPPING, LOADING, ASSEMBLING, ROLLING_BACK})

# Availability of a catalog entry (about files and provenance, not about
# whether the model is currently loaded — that is superbrain state):
STATUS_READY = "READY"                # legacy token; file probes never emit it
STATUS_INSTALLED = "INSTALLED"        # files present, no known-good preset yet
STATUS_MISSING = "MISSING_FILES"      # the model file is not on disk

CATALOG_PATH_ENV = "CC_SUPERBRAIN_CATALOG_PATH"
ACTIVE_PATH_ENV = "CC_SUPERBRAIN_ACTIVE_PATH"

_lock = threading.RLock()
_catalog_cache: dict[str, Any] | None = None
_switch: dict[str, Any] = {}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Catalog
# ---------------------------------------------------------------------------

def catalog_path() -> Path:
    override = os.environ.get(CATALOG_PATH_ENV)
    return Path(override) if override else (cc_config.CONTROL_CENTER_DIR / "superbrain-models.json")


def load_catalog(reload: bool = False) -> tuple[dict[str, Any], str | None]:
    """Parse the catalog. Returns (catalog, error). A malformed catalog is an
    ERROR surfaced to the caller, never silently replaced with defaults."""
    global _catalog_cache
    if _catalog_cache is not None and not reload:
        return _catalog_cache, None
    try:
        raw = json.loads(catalog_path().read_text(encoding="utf-8"))
    except OSError as exc:
        return {"models": [], "default_model": None}, f"catalog unreadable: {exc}"
    except (json.JSONDecodeError, ValueError) as exc:
        return {"models": [], "default_model": None}, f"catalog malformed: {exc}"
    if not isinstance(raw, dict) or not isinstance(raw.get("models"), list):
        return {"models": [], "default_model": None}, "catalog malformed: expected {models: [...]}"
    seen: set[str] = set()
    models: list[dict[str, Any]] = []
    for entry in raw["models"]:
        if not isinstance(entry, dict):
            return {"models": [], "default_model": None}, "catalog malformed: model entry is not an object"
        mid = entry.get("id")
        if not mid or not isinstance(mid, str):
            return {"models": [], "default_model": None}, "catalog malformed: model entry without id"
        if mid in seen:
            return {"models": [], "default_model": None}, f"catalog malformed: duplicate model id {mid!r}"
        seen.add(mid)
        models.append(entry)
    catalog = {"default_model": raw.get("default_model"), "models": models}
    _catalog_cache = catalog
    return catalog, None


def entries() -> list[dict[str, Any]]:
    return load_catalog()[0]["models"]


def default_model_id() -> str | None:
    return load_catalog()[0].get("default_model")


# Ephemeral entries (elastic planned-load, superbrain_elastic.py). These are
# in-memory only: resolvable by entry() so the EXISTING switch FSM can load
# them, but NEVER written to the catalog file and NEVER listed by entries(),
# so a planned ad-hoc topology cannot pollute the durable catalog.
_EPHEMERAL: dict[str, dict[str, Any]] = {}


def register_ephemeral(ent: dict[str, Any]) -> None:
    _EPHEMERAL[str(ent["id"])] = ent


def clear_ephemeral(model_id: str) -> None:
    _EPHEMERAL.pop(str(model_id), None)


def ephemeral_ids() -> list[str]:
    return sorted(_EPHEMERAL)


def entry(model_id: str) -> dict[str, Any] | None:
    if model_id in _EPHEMERAL:
        return _EPHEMERAL[model_id]
    return next((e for e in entries() if e.get("id") == model_id), None)


def catalog_identity(model_id: str | None) -> str | None:
    """The catalog model an overlay id represents. Ephemeral planned-load
    ids (`MODEL__planned_abc123`) resolve to the catalog model they were
    planned from; ordinary catalog ids are returned unchanged."""
    if not model_id:
        return None
    ent = entry(model_id)
    if ent is None:
        return model_id
    pf = ent.get("planned_from")
    if isinstance(pf, dict) and pf.get("model_id"):
        return str(pf["model_id"])
    return str(ent.get("id") or model_id)


# ---------------------------------------------------------------------------
# Active model state (persisted so a restart keeps the operator's choice)
# ---------------------------------------------------------------------------

def active_path() -> Path:
    override = os.environ.get(ACTIVE_PATH_ENV)
    return Path(override) if override else (cc_config.CONTROL_CENTER_DIR / "superbrain-active.json")


def _read_active() -> dict[str, Any]:
    try:
        raw = json.loads(active_path().read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except (OSError, json.JSONDecodeError, ValueError):
        return {}


def _write_active(payload: dict[str, Any]) -> None:
    from adapters import superbrain
    from node_reservation import operations
    with operations([m.get('id') for m in superbrain.minds()], 'MUTATION', policy=True):
        return _write_active_reserved(payload)


def _write_active_reserved(payload: dict[str, Any]) -> None:
    path = active_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    temp.replace(path)


def active_model_id() -> str | None:
    stored = _read_active().get("active_model")
    if stored and entry(str(stored)) is not None:
        return str(stored)
    return default_model_id()


def _set_active(model_id: str) -> None:
    record = _read_active()
    record.update({"active_model": model_id, "activated_at": _now()})
    _write_active(record)
    superbrain.profile(reload=True)  # the overlay changed


# ---------------------------------------------------------------------------
# Profile overlay — called by superbrain.profile()
# ---------------------------------------------------------------------------

def apply_active_model(base: dict[str, Any]) -> dict[str, Any]:
    """Merge the active catalog entry over the base superbrain.json profile.

    Identity when the active model is the catalog default or cannot be
    resolved: the proven production profile must never be altered by the mere
    existence of this module."""
    active = active_model_id()
    if not active or active == default_model_id():
        return base
    ent = entry(active)
    if ent is None:
        return base
    merged = dict(base)
    # Planned-load overlays keep an ephemeral session id internally so they
    # never pollute the catalog; the served identity is still the catalog
    # model they were planned from.
    display_id = catalog_identity(active) or ent.get("id")
    merged["model"] = {
        "id": display_id,
        "display": ent.get("display"),
        "path": ent.get("path"),
        "quantization": ent.get("quantization"),
        "bytes": ent.get("bytes"),
        "sha256": ent.get("sha256"),
    }
    base_inference = dict(base.get("inference") or {})
    base_inference.update({
        "alias": display_id,
        "split_mode": ent.get("split_mode") or "layer",
        "tensor_split": ent.get("tensor_split"),
        "n_gpu_layers": ent.get("n_gpu_layers", 99),
        "context": ent.get("context", base_inference.get("context")),
        "parallel": ent.get("parallel", base_inference.get("parallel", 1)),
        "max_tokens": ent.get("max_tokens", base_inference.get("max_tokens")),
        "timeout_s": ent.get("timeout_s", base_inference.get("timeout_s")),
    })
    # Opaque per-model backend options (validated at switch time) — a generic
    # slot for anything a runtime accepts: KV-cache types, precision tails,
    # speculative decoding, a fork's own flags. No option is interpreted here.
    if isinstance(ent.get("launch_options"), list):
        base_inference["launch_options"] = [str(a) for a in ent["launch_options"]]
    merged["inference"] = base_inference
    # Optional per-model runtime override — a different coordinator binary
    # (another llama.cpp build, a fork). Merged over the base runtime block so
    # log_dir and friends stay unless the entry overrides them too.
    if isinstance(ent.get("runtime"), dict):
        base_runtime = dict(base.get("runtime") or {})
        base_runtime.update(ent["runtime"])
        merged["runtime"] = base_runtime
    required = set(ent.get("required_minds") or [])
    if required:
        merged["minds"] = [m for m in (base.get("minds") or [])
                           if isinstance(m, dict) and m.get("id") in required]
    return merged


# ---------------------------------------------------------------------------
# Availability — probed live, never asserted
# ---------------------------------------------------------------------------

def aux_files(ent: dict[str, Any]) -> list[dict[str, Any]]:
    """Additional files the model needs beyond its main GGUF (e.g. a draft
    model for speculative decoding, a projector). Entries are strings or
    {label, path} objects; availability probing covers every one of them."""
    out: list[dict[str, Any]] = []
    for item in ent.get("aux_files") or []:
        if isinstance(item, str):
            out.append({"label": None, "path": item})
        elif isinstance(item, dict) and item.get("path"):
            out.append({"label": item.get("label"), "path": str(item["path"])})
    return out


def probe_entry(ent: dict[str, Any]) -> dict[str, Any]:
    path = str(ent.get("path") or "")
    exists, size = superbrain._file_stat(path)
    expected = ent.get("bytes")
    missing_aux = [a for a in aux_files(ent) if not superbrain._file_stat(a["path"])[0]]
    detail = ""
    if not exists:
        status = STATUS_MISSING
        detail = f"model file not found: {path or '(no path configured)'}"
    elif expected and int(expected) != size:
        status = STATUS_MISSING
        detail = f"model file is {size} bytes; catalog expects {int(expected)}"
    elif missing_aux:
        status = STATUS_MISSING
        names = ", ".join((a["label"] + ": " if a["label"] else "") + a["path"]
                          for a in missing_aux)
        detail = f"required companion file missing: {names}"
    elif ent.get("known_good"):
        status = STATUS_INSTALLED
        detail = "files present · historically known-good preset; residence not established"
    else:
        status = STATUS_INSTALLED
        detail = "files present · no known-good preset yet"
    return {"status": status, "detail": detail, "bytes_on_disk": size if exists else None,
            "installed": status != STATUS_MISSING,
            "hash_verified": None, "launch_tested": None, "inference_tested": None,
            "resident": False, "process_healthy": None, "askable": False,
            "unknown": ["hash_verified", "launch_tested", "inference_tested", "process_healthy"],
            "historical_verification": {"known_good": bool(ent.get("known_good")),
                                        "declared_sha256": ent.get("sha256"),
                                        "catalog_status_claim": ent.get("status"),
                                        "preset_source": ent.get("preset_source")}}


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

# Flags the coordinator launch vector owns. A catalog entry's launch_options
# may carry anything a runtime accepts EXCEPT these — mirroring the rule that
# routing, placement and identity are decided by the manager, never by an
# options list.
RESERVED_LAUNCH_FLAGS = frozenset({
    "-m", "--model", "-a", "--alias", "--host", "--port",
    "-c", "--ctx-size", "-ngl", "--gpu-layers", "--n-gpu-layers",
    "-sm", "--split-mode", "-ts", "--tensor-split", "--rpc",
    "-np", "--parallel",
})


def _validate_launch_options(ent: dict[str, Any]) -> str | None:
    """launch_options is an opaque list of argv strings. Opaque is not
    unchecked: every element must be a non-empty string, and none may claim a
    flag the coordinator launch vector owns."""
    opts = ent.get("launch_options")
    if opts is None:
        return None
    if not isinstance(opts, list):
        return "launch_options must be a list of strings"
    for item in opts:
        if not isinstance(item, str) or not item.strip():
            return f"launch_options contains a non-string or empty element: {item!r}"
        flag = item.split("=", 1)[0].strip()
        if flag in RESERVED_LAUNCH_FLAGS:
            return (f"launch_options may not set {flag!r} — that flag is owned "
                    "by the coordinator launch vector")
    return None


def _validate_split(ent: dict[str, Any], minds: list[dict[str, Any]]) -> str | None:
    """The tensor split must name exactly one share per participating device
    (RPC minds in order, then the local device last) and every required mind
    must hold layers."""
    raw = str(ent.get("tensor_split") or "").strip()
    if not raw:
        return "no tensor_split defined"
    parts = [p.strip() for p in raw.split(",")]
    try:
        shares = [float(p) for p in parts]
    except ValueError:
        return f"tensor_split {raw!r} is not numeric"
    if any(s < 0 for s in shares):
        return f"tensor_split {raw!r} contains a negative share"
    rpc_minds = [m for m in minds if m.get("rpc_host")]
    local_minds = [m for m in minds if not m.get("rpc_host")]
    expected = len(rpc_minds) + len(local_minds)
    if len(shares) != expected:
        return (f"tensor_split {raw!r} has {len(shares)} shares but the model "
                f"requires {expected} devices ({len(rpc_minds)} RPC + {len(local_minds)} local)")
    if sum(shares) <= 0:
        return f"tensor_split {raw!r} assigns no layers at all"
    ordered = rpc_minds + local_minds
    for mind, share in zip(ordered, shares):
        if share == 0:
            return (f"tensor_split {raw!r} leaves required mind "
                    f"{mind.get('id')} without layers")
    return None


def _held_rpc_endpoints() -> set[str]:
    """RPC endpoints the currently-owned coordinator is holding open.

    llama.cpp RPC sidecars are effectively single-client: while a coordinator
    THIS process owns is connected, a fresh TCP probe of that sidecar can hang
    until timeout (observed live: DESKTOP/MSI probes timed out while the 35B
    session held them; free MAC answered). Those endpoints are not absent —
    they are ours, and the switch's own STOPPING step releases them, after
    which _wait_rpc_released() verifies real reachability before LOADING.

    Endpoints are listed ONLY when we own a live coordinator, and only the
    ACTIVE model's own RPC minds are listed — anything held by a process we
    do not own is never excused, so foreign workloads stay protected."""
    if not superbrain.has_owned_coordinator():
        return set()
    return {f"{m['rpc_host']}:{m['rpc_port']}"
            for m in superbrain.minds() if m.get("rpc_host")}


def _wait_rpc_released(ent: dict[str, Any]) -> tuple[bool, str]:
    """After STOPPING, verify every required RPC sidecar of the target model
    is actually accepting connections again before LOADING engages it.

    The previous coordinator's death releases its sidecar connections, but
    the sidecar needs a beat to return to accept(); this waits on that real
    observable condition, bounded by rpc_release_wait_s — never a blind
    sleep. Failure here is a genuine RPC_NODE_ABSENT."""
    try:
        base_profile = json.loads(superbrain.profile_path().read_text(encoding="utf-8"))
        base_minds = {m.get("id"): m for m in (base_profile.get("minds") or [])
                      if isinstance(m, dict)}
    except (OSError, json.JSONDecodeError, ValueError):
        base_minds = {m.get("id"): m for m in superbrain.minds()}
    probe_timeout = superbrain._timeout("rpc_probe_s", 2.0)
    deadline = time.time() + superbrain._timeout("rpc_release_wait_s", 20.0)
    for mid in ent.get("required_minds") or []:
        mind = base_minds.get(mid)
        if not (isinstance(mind, dict) and mind.get("rpc_host")):
            continue
        host, port = str(mind["rpc_host"]), int(mind["rpc_port"])
        ok, detail = superbrain._tcp_open(host, port, probe_timeout)
        while not ok and time.time() < deadline:
            time.sleep(min(0.5, max(0.01, probe_timeout)))
            ok, detail = superbrain._tcp_open(host, port, probe_timeout)
        if not ok:
            return False, (f"required RPC node {mid} ({host}:{port}) did not "
                           f"become reachable after the previous coordinator "
                           f"was stopped — {detail}")
    return True, ""


def validate_switch(model_id: str, *, rpc_wait_s: float | None = None,
                    ) -> tuple[dict[str, Any] | None, str | None, str | None]:
    """Full pre-switch validation. Returns (entry, error_code, detail).

    RPC probing tolerates endpoints held by the coordinator this process
    owns (see _held_rpc_endpoints): a replacement switch stops that
    coordinator before loading, so its own sidecars being busy is not
    absence. `rpc_wait_s` adds a bounded retry window for post-stop
    contexts (rollback re-engage), where a sidecar may still be returning
    to accept()."""
    try:
        _require_control_policy_admission()
    except Exception as _exc:
        return None, "CONTROL_POLICY_DENIED", str(_exc)
    catalog, cat_err = load_catalog(reload=True)
    if cat_err:
        return None, "CATALOG_ERROR", cat_err
    ent = entry(model_id)
    if ent is None:
        return None, "UNKNOWN_MODEL", f"no catalog entry with id {model_id!r}"
    if not ent.get("selectable", False):
        return ent, "NOT_SELECTABLE", (ent.get("unselectable_reason")
                                       or f"{model_id} is not selectable")

    # 1 — model files
    availability = probe_entry(ent)
    if availability["status"] == STATUS_MISSING:
        return ent, "MODEL_FILES_MISSING", availability["detail"]

    # 2 — required minds must exist in the profile and their RPC nodes answer
    base_profile: dict[str, Any] = {}
    base_minds = {m.get("id"): m for m in superbrain.minds()}
    # minds() may already be filtered by an overlay; validate against the base
    # profile file so a switch can widen the set again.
    try:
        base_profile = json.loads(superbrain.profile_path().read_text(encoding="utf-8"))
        base_minds = {m.get("id"): m for m in (base_profile.get("minds") or [])
                      if isinstance(m, dict)}
    except (OSError, json.JSONDecodeError, ValueError):
        base_profile = {}
    required = list(ent.get("required_minds") or [])
    if not required:
        return ent, "INVALID_PRESET", "entry defines no required minds"
    resolved: list[dict[str, Any]] = []
    for mid in required:
        mind = base_minds.get(mid)
        if mind is None:
            return ent, "UNKNOWN_MIND", f"required mind {mid!r} is not defined in superbrain.json"
        resolved.append(mind)
    probe_timeout = superbrain._timeout("rpc_probe_s", 2.0)
    held = _held_rpc_endpoints()
    deadline = (time.time() + rpc_wait_s) if rpc_wait_s else None
    for mind in resolved:
        if mind.get("rpc_host"):
            endpoint = f"{mind['rpc_host']}:{mind['rpc_port']}"
            ok, detail = superbrain._tcp_open(str(mind["rpc_host"]), int(mind["rpc_port"]),
                                              probe_timeout)
            while not ok and deadline is not None and time.time() < deadline \
                    and endpoint not in held:
                # bounded post-stop retry: the sidecar may still be returning
                # to accept() after its previous client vanished
                time.sleep(min(0.5, max(0.01, probe_timeout)))
                ok, detail = superbrain._tcp_open(str(mind["rpc_host"]),
                                                  int(mind["rpc_port"]), probe_timeout)
            if not ok and endpoint in held:
                # single-client sidecar held by the coordinator THIS switch
                # will stop — not absent. STOPPING releases it and
                # _run_switch re-verifies reachability before LOADING.
                continue
            if not ok:
                return ent, "RPC_NODE_ABSENT", (
                    f"required RPC node {mind.get('id')} "
                    f"({mind['rpc_host']}:{mind['rpc_port']}) is not reachable — {detail}")

    # 3 — launch parameters. The runtime binary is the EFFECTIVE one for this
    # entry: its own runtime override when it has one, the base profile's
    # otherwise — never the currently-active model's.
    base_runtime = dict(base_profile.get("runtime")
                        or superbrain.profile().get("runtime") or {})
    if isinstance(ent.get("runtime"), dict):
        base_runtime.update(ent["runtime"])
    server = str(base_runtime.get("llama_server") or "")
    if not superbrain._file_stat(server)[0]:
        return ent, "RUNTIME_MISSING", f"isolated coordinator runtime not found: {server}"
    opts_err = _validate_launch_options(ent)
    if opts_err:
        return ent, "INVALID_LAUNCH_OPTIONS", opts_err
    split_err = _validate_split(ent, resolved)
    if split_err:
        return ent, "INVALID_SPLIT", split_err
    return ent, None, None


# ---------------------------------------------------------------------------
# Switch state machine
# ---------------------------------------------------------------------------

def _blank_switch() -> dict[str, Any]:
    return {
        "op_id": None,
        "state": IDLE,
        "since": _now(),
        "target_model": None,
        "previous": None,          # {model_id, was_ready}
        "started_at": None,
        "finished_at": None,
        "error": None,
        "error_code": None,
        "rollback": None,          # {attempted, reengaged, succeeded, detail}
        "steps": [],
    }


def _switch_state() -> dict[str, Any]:
    if not _switch:
        _switch.update(_blank_switch())
    return _switch


def _enter(op_id: str, state: str, **extra: Any) -> bool:
    """Advance the switch machine. Refuses to act for a stale operation."""
    with _lock:
        sw = _switch_state()
        if sw.get("op_id") != op_id:
            return False
        sw["state"] = state
        sw["since"] = _now()
        sw["steps"].append({"state": state, "at": _now()})
        sw.update(extra)
        return True


def _finish(op_id: str, state: str, **extra: Any) -> None:
    # The record is persisted while STILL holding the lock, before any
    # observer can see the terminal state: whoever reads ERROR/READY can
    # always find the switch record (the same rule superbrain sessions
    # follow for READY).
    with _lock:
        if _enter(op_id, state, finished_at=_now(), **extra):
            _persist_switch()


def switch_public() -> dict[str, Any]:
    with _lock:
        sw = dict(_switch_state())
    sw["states"] = list(SWITCH_STATES)
    sw["in_progress"] = sw["state"] in ACTIVE_SWITCH_STATES
    # honest live progress: while the coordinator assembles, mirror its own
    # observed stages rather than inventing a percentage
    if sw["state"] == ASSEMBLING:
        sb = superbrain.public_state(probe=False)
        sw["assembly_stages"] = sb.get("stages") or []
        sw["assembly_elapsed_s"] = sb.get("elapsed_s")
    return sw


# Lifecycle status — a durable, small vocabulary describing a model's ROLE,
# orthogonal to file availability (READY/INSTALLED/MISSING) and to whether it
# is currently loaded. This is what distinguishes the production default from
# an audition-verified experimental alternate from an unverified entry, so
# "known_good:false" is never collapsed into "not useful / not selectable".
STATUS_PRODUCTION = "production"                  # the default Superbrain
STATUS_EXPERIMENTAL_VERIFIED = "experimental-verified"  # auditioned, selectable, not default
STATUS_UNVERIFIED = "unverified"                  # no audition yet
LIFECYCLE_STATUSES = (STATUS_PRODUCTION, STATUS_EXPERIMENTAL_VERIFIED,
                      STATUS_UNVERIFIED)


def lifecycle_status(ent: dict[str, Any], default_id: str | None) -> str:
    """The entry's own durable `status` wins. Fallback is conservative: the
    default model is production; anything else is unverified until a catalog
    author records that it was auditioned (the audition result is a human
    judgement, not derivable from files or known_good)."""
    declared = ent.get("status")
    if declared in LIFECYCLE_STATUSES:
        return declared
    if ent.get("id") == default_id:
        return STATUS_PRODUCTION
    return STATUS_UNVERIFIED


def models_public() -> dict[str, Any]:
    catalog, cat_err = load_catalog(reload=True)
    active = active_model_id()
    catalog_active = catalog_identity(active)
    default_id = catalog.get("default_model")
    sb = superbrain.public_state(probe=True)
    loaded_ready = sb.get("can_ask") is True
    rows = []
    for ent in catalog["models"]:
        availability = probe_entry(ent)
        is_active = ent.get("id") in {active, catalog_active}
        readiness = {**availability,
                     "resident": bool(is_active and sb.get("resident")),
                     "process_healthy": sb.get("process_healthy") if is_active else None,
                     "launch_tested": True if is_active and sb.get("resident") else None,
                     "askable": bool(is_active and loaded_ready)}
        readiness["unknown"] = [k for k in ("hash_verified", "launch_tested", "inference_tested", "process_healthy") if readiness[k] is None]
        rows.append({
            "id": ent.get("id"),
            "display": ent.get("display"),
            "path": ent.get("path"),
            "quantization": ent.get("quantization"),
            "architecture": ent.get("architecture"),
            "parameters": ent.get("parameters"),
            "layer_count": ent.get("layer_count"),
            "context": ent.get("context"),
            "required_minds": ent.get("required_minds") or [],
            "tensor_split": ent.get("tensor_split"),
            "split_mode": ent.get("split_mode"),
            "runtime": ent.get("runtime"),
            "launch_options": ent.get("launch_options") or [],
            "aux_files": aux_files(ent),
            "known_good": bool(ent.get("known_good")),
            "selectable": bool(ent.get("selectable")),
            "unselectable_reason": ent.get("unselectable_reason"),
            "preset_source": ent.get("preset_source"),
            "notes": ent.get("notes"),
            "availability": availability["status"],
            "availability_detail": availability["detail"],
            "status": ("historical-record" if lifecycle_status(ent, default_id) == "experimental-verified"
                       else lifecycle_status(ent, default_id)),
            "historical_catalog_status": lifecycle_status(ent, default_id),
            "configured_active": is_active,
            "active": bool(is_active and loaded_ready),
            "loaded": bool(is_active and sb.get("resident")),
            "readiness": readiness,
        })
    return {
        "catalog_error": cat_err,
        "default_model": catalog.get("default_model"),
        "active_model": catalog_active or active,
        "superbrain_state": sb.get("state"),
        "models": rows,
        "switch": switch_public(),
    }


def request_switch(model_id: str) -> tuple[bool, dict[str, Any]]:
    """Begin a validated model switch. Refuses duplicates and unsafe moments."""
    with _lock:
        sw = _switch_state()
        if sw["state"] in ACTIVE_SWITCH_STATES:
            return False, {"detail": (f"a model switch to {sw.get('target_model')} is already "
                                      f"{sw['state']}; duplicate requests are refused"),
                           "state": sw["state"], "op_id": sw.get("op_id")}
        sb_state = superbrain.public_state(probe=False).get("state")
        if sb_state in (superbrain.THINKING, superbrain.ASSEMBLING, superbrain.DISASSEMBLING):
            return False, {"detail": f"SUPERBRAIN is {sb_state}; wait for it to settle "
                                     "before switching models",
                           "state": sw["state"]}
        if model_id == active_model_id() and sb_state == superbrain.READY:
            return False, {"detail": f"{model_id} is already loaded and READY",
                           "state": sw["state"]}
        _catalog, cat_err = load_catalog(reload=True)
        if cat_err:
            return False, {"detail": cat_err, "state": sw["state"]}
        if entry(model_id) is None:
            return False, {"detail": f"no catalog entry with id {model_id!r}",
                           "state": sw["state"], "unknown_model": True}
        try:
            _require_control_policy_admission()
        except Exception as _exc:
            return False, {"detail": str(_exc), "error": "CONTROL_POLICY_DENIED",
                           "state": sw["state"]}
        op_id = uuid.uuid4().hex[:12]
        _switch.clear()
        _switch.update(_blank_switch())
        _switch.update({
            "op_id": op_id,
            "state": VALIDATING,
            "target_model": model_id,
            "started_at": _now(),
            "steps": [{"state": VALIDATING, "at": _now()}],
        })
    threading.Thread(target=_run_switch, args=(op_id, model_id), daemon=True,
                     name=f"sb-switch-{op_id}").start()
    return True, {"state": VALIDATING, "op_id": op_id, "target_model": model_id}


def _wait_for_superbrain(op_id: str, session_id: str) -> str:
    """Wait on the SPECIFIC session engage() started. Reads that session's own
    state (never probes), so it cannot be misled by a concurrent reconcile and
    cannot abandon a healthy assembly. Returns the terminal SUPERBRAIN state
    (READY / ERROR / INCOMPLETE / OFFLINE / SUPERSEDED / TIMEOUT)."""
    deadline = time.time() + superbrain._timeout("assemble_timeout_s", 1800.0) + 30.0
    poll = max(0.01, min(superbrain._timeout("health_poll_interval_s", 3.0), 1.0))
    while time.time() < deadline:
        with _lock:
            if _switch_state().get("op_id") != op_id:
                return "SUPERSEDED"
        st = superbrain.session_status(session_id)
        if not st.get("matched"):
            return "SUPERSEDED"                     # a different session took over
        state = st.get("state")
        if state == superbrain.READY:
            return superbrain.READY
        if state == superbrain.ERROR:
            return superbrain.ERROR
        if state == superbrain.INCOMPLETE:
            return superbrain.INCOMPLETE
        if state == superbrain.OFFLINE:
            # For OUR bound session, OFFLINE is a real terminal ONLY if the
            # session was genuinely torn down (engaged_at cleared). A healthy
            # assembly never sets its own session OFFLINE; a transient OFFLINE
            # with engaged_at still set is a spurious read — keep waiting rather
            # than abandon and orphan the coordinator.
            if st.get("engaged_at") is None:
                return superbrain.OFFLINE
        # ASSEMBLING, or a transient OFFLINE-while-engaged: keep waiting
        time.sleep(poll)
    return "TIMEOUT"


def _engage_and_wait(op_id: str) -> tuple[bool, str, str]:
    """ENGAGE and wait, BOUND to the session engage() returns. Returns
    (ok, code, detail)."""
    if not _enter(op_id, ASSEMBLING):
        return False, "SUPERSEDED", "switch superseded before assembly"
    ok, payload = superbrain.engage(_inline=True)
    if not ok:
        return False, "ENGAGE_REFUSED", str(payload.get("detail") or "engage refused")
    session_id = str(payload.get("session_id") or "")
    if not _enter(op_id, ASSEMBLING, session_id=session_id):
        return False, "SUPERSEDED", "switch superseded during assembly"
    terminal = _wait_for_superbrain(op_id, session_id)
    if terminal == superbrain.READY:
        return True, "", ""
    sb = superbrain.public_state(probe=False)
    detail = sb.get("last_error") or f"assembly ended in {terminal}"
    code = sb.get("error_code") or ("ASSEMBLY_TIMEOUT" if terminal == "TIMEOUT"
                                    else f"ASSEMBLY_{terminal}")
    return False, str(code), str(detail)


def _stop_current(op_id: str) -> tuple[bool, str]:
    """Disengage any running/owned coordinator. True when the port is
    verifiably free afterwards. Crucially, this tears down an OWNED coordinator
    even when the state reads OFFLINE/INCOMPLETE — so a rollback can never
    abandon a coordinator this switch actually started (the orphan bug)."""
    state = superbrain.public_state(probe=False).get("state")
    needs_stop = (state in (superbrain.READY, superbrain.ERROR,
                            superbrain.ASSEMBLING, superbrain.THINKING)
                  or superbrain.has_owned_coordinator())
    if needs_stop:
        ok, payload = superbrain.disengage(force=True)
        if not ok and payload.get("state") not in (superbrain.OFFLINE, superbrain.INCOMPLETE):
            return False, str(payload.get("detail") or "disengage failed")
    return True, ""


def _run_switch(op_id: str, model_id: str) -> None:
    return _run_switch_reserved(op_id, model_id)


def _run_switch_reserved(op_id: str, model_id: str) -> None:
    from contextlib import ExitStack
    from node_reservation import operations, ReservationBlocked
    from companion_control_policy import PolicyAdmissionError
    admission = ExitStack()
    try:
        previous_id = active_model_id()
        previous_ready = superbrain.public_state(probe=False).get("state") == superbrain.READY

        # 1-3 — validate files, minds/RPC, launch parameters. Nothing has been
        # touched yet, so failure here is ERROR with no rollback needed.
        ent, code, detail = validate_switch(model_id)
        if code:
            _finish(op_id, ERROR, error=detail, error_code=code,
                    rollback={"attempted": False, "reengaged": False, "succeeded": None,
                              "detail": "nothing was changed; rollback not needed"})
            return

        # Validation refusals keep their specific code. Only a valid switch
        # reaches the execution fence; hold both old and new participants so
        # teardown, launch and rollback cannot outrun maintenance admission.
        participants = sorted({m['id'] for m in superbrain.minds()} |
                              set(ent.get('required_minds') or []))
        admission.enter_context(operations(participants, 'MUTATION', ttl_s=3600, policy=True))

        # 4 — record the working configuration we can return to
        if not _enter(op_id, VALIDATING,
                      previous={"model_id": previous_id, "was_ready": previous_ready}):
            return

        # STOPPING — bring the current coordinator down first
        if not _enter(op_id, STOPPING):
            return
        stopped, stop_detail = _stop_current(op_id)
        if not stopped:
            _finish(op_id, ERROR, error=f"could not stop the current coordinator: {stop_detail}",
                    error_code="STOP_FAILED",
                    rollback={"attempted": False, "reengaged": False, "succeeded": None,
                              "detail": "active model unchanged; coordinator state is surfaced, not hidden"})
            return

        # The stopped coordinator held single-client RPC sidecars; verify
        # they are genuinely accepting again BEFORE the new model engages,
        # so ownership release is part of the switch transaction itself
        # (the 35B→27B restore edge case: a catalog load while the old
        # session still owned the sidecars failed RPC_NODE_ABSENT).
        released, rel_detail = _wait_rpc_released(ent)
        if not released:
            _rollback(op_id, previous_id, previous_ready, "RPC_NODE_ABSENT", rel_detail)
            return

        # LOADING — apply the new model and start assembly
        if not _enter(op_id, LOADING):
            return
        _set_active(model_id)
        ok, code, detail = _engage_and_wait(op_id)
        if ok:
            record = _read_active()
            record["last_known_good"] = {"model_id": model_id, "ready_at": _now()}
            _write_active(record)
            _finish(op_id, READY)
            return

        # Failure — surface the actual error, then roll back when safe.
        _rollback(op_id, previous_id, previous_ready, code, detail)
    except PolicyAdmissionError as exc:
        _finish(op_id, ERROR, error=str(exc), error_code='ADMISSION_DENIED')
    except ReservationBlocked as exc:
        _finish(op_id, ERROR, error=str(exc), error_code='NODE_RESERVED')
    except Exception as exc:  # a switch failure must never crash the server
        _finish(op_id, ERROR, error=f"{type(exc).__name__}: {exc}",
                error_code="SWITCH_CRASHED",
                rollback={"attempted": False, "reengaged": False, "succeeded": None,
                          "detail": "switch thread crashed before rollback could be evaluated"})
    finally:
        admission.close()


def _rollback(op_id: str, previous_id: str | None, previous_ready: bool,
              code: str, detail: str) -> None:
    if not _enter(op_id, ROLLING_BACK, error=detail, error_code=code):
        return
    rollback: dict[str, Any] = {"attempted": True, "reengaged": False,
                                "succeeded": None, "detail": ""}
    try:
        # make sure the failed attempt's coordinator is not left half-up
        _stop_current(op_id)
        if previous_id:
            _set_active(previous_id)
            rollback["detail"] = f"active model restored to {previous_id}"
        else:
            rollback["detail"] = "no previous model recorded; active pointer left as-is"

        if previous_id and previous_ready:
            # the previous model was actually running — try to bring it back.
            # Its sidecars were just released by _stop_current; give them the
            # same bounded window to return to accept() before giving up.
            _, val_code, val_detail = validate_switch(
                previous_id,
                rpc_wait_s=superbrain._timeout("rpc_release_wait_s", 20.0))
            if val_code:
                rollback["succeeded"] = False
                rollback["detail"] += f"; re-engage skipped: {val_detail}"
            else:
                ok, re_code, re_detail = _engage_and_wait(op_id)
                rollback["reengaged"] = ok
                rollback["succeeded"] = ok
                if not ok:
                    rollback["detail"] += f"; re-engage failed: {re_detail} ({re_code})"
                else:
                    rollback["detail"] += "; previous model re-engaged and READY"
        else:
            # nothing was running before — restoring the configuration is the
            # whole rollback
            rollback["succeeded"] = bool(previous_id)
    except Exception as exc:
        rollback["succeeded"] = False
        rollback["detail"] += f"; rollback crashed: {type(exc).__name__}: {exc}"
    _finish(op_id, ERROR, error=detail, error_code=code, rollback=rollback)


# ---------------------------------------------------------------------------
# Persistence — switch records live beside SUPERBRAIN session records
# ---------------------------------------------------------------------------

def _persist_switch() -> None:
    with _lock:
        sw = dict(_switch_state())
    op_id = sw.get("op_id")
    if not op_id:
        return
    try:
        path = cc_config.RUNS_DIR / "superbrain" / "switches" / f"{op_id}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps({"kind": "superbrain-switch", "switch": sw},
                                   indent=2, ensure_ascii=False, default=str),
                        encoding="utf-8")
        temp.replace(path)
    except Exception:
        pass  # a record failure must never disturb the switch itself


def _reset_for_tests() -> None:
    global _catalog_cache
    with _lock:
        _switch.clear()
        _switch.update(_blank_switch())
        _EPHEMERAL.clear()
    _catalog_cache = None
