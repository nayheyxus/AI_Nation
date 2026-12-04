"""Dual-boot environment resolution for one physical node (M1 adaptive node R0).

One physical machine can boot more than one operating system. The Control
Center keeps ONE fleet identity for it (config key, reservation key, card
position) and asks, on each refresh, which configured environment is answering.

Contract
--------
* A refresh ROUND observes every configured environment endpoint once. Rounds
  are numbered from a process-local monotonic sequence when they START. A round
  publishes only if its sequence is newer than the published one, whatever the
  outcome (confirmed, OFFLINE, UNKNOWN, CONFLICT). A slower, older round can
  therefore never overwrite a newer result.
* Positive evidence for an environment is an AUTHENTICATED `/system` reply on
  that environment's configured endpoint carrying `node_id == <fleet id>` and
  `platform == <the environment's declared platform>`. Nothing else qualifies:
  not /health, not a TCP connect, not an IP address, not inference traffic.
* Within one round: two positives -> CONFLICT (completion order is irrelevant);
  any contradiction (wrong node_id, a platform belonging to another environment
  or to no supported platform family) -> CONFLICT; exactly one positive -> that
  environment is confirmed; otherwise UNKNOWN (something answered but could
  not be verified) or OFFLINE (nothing answered).
* Ages and ordering use ONE clock: time.monotonic(). The identity timestamp is
  taken when the authenticated /system reply arrived, never when a later
  telemetry or engine read finished.
* A confirmation is current while its identity age <= fresh_s (inclusive).
  Older, it is reported as STALE and grants nothing.
* The last confirmed environment is kept as HISTORY and never presented as
  current.
* Control admission: an environment can be admitted only when its configured
  endpoint is the node's dispatch endpoint (`reins_url`) AND its configuration
  says ADMITTED. Mutations are always dispatched to `reins_url`, so a change of
  active environment never changes where a mutation goes, and an environment
  observed on another endpoint can never be granted control.
* The non-dispatch endpoint is OBSERVED ONLY: GET /health, /system,
  /system/telemetry and /engine/status. It is never sent a mutation and never
  read for /desired, so it contributes nothing to desired-generation memory.

Nodes without an `environments` block are untouched: every function below is a
no-op for them.
"""

from __future__ import annotations

import itertools
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Callable

import cc_config

# Round outcome vocabulary (published `state`).
CONFIRMED_SUFFIX = "_CONFIRMED"
OFFLINE = "OFFLINE"
UNKNOWN = "UNKNOWN"
CONFLICT = "CONFLICT"
STALE = "STALE"

# Per-endpoint verdicts.
POSITIVE = "POSITIVE"
UNVERIFIED = "UNVERIFIED"
CONTRADICTED = "CONTRADICTED"
NEGATIVE = "NEGATIVE"

ADMITTED = "ADMITTED"
NOT_ADMITTED = "NOT_ADMITTED"

KNOWN_PLATFORMS = frozenset({"macos", "linux", "windows"})
UNSUPPORTED_PLATFORMS = frozenset({"", "unknown", "unsupported"})

DEFAULT_FRESH_S = 30.0
ROUND_TTL_S = 6.0            # same reuse window as reins_ops.CACHE_TTL_S

# Observation-only endpoint reads, in order. Nothing else is ever requested.
OBSERVATION_PATHS = ("/health", "/system", "/system/telemetry", "/engine/status")
HEALTH_TIMEOUT_S = 3.0
PROTECTED_TIMEOUT_S = 10.0

_clock: Callable[[], float] = time.monotonic   # injectable for tests
_seq = itertools.count(1)
_lock = threading.RLock()
_published: dict[str, dict[str, Any]] = {}    # node -> newest published round
_history: dict[str, dict[str, Any]] = {}      # node -> last confirmed environment


def _wall() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

def _node(node_id: str) -> dict[str, Any] | None:
    for node in cc_config.node_definitions():
        if node.get("id") == node_id:
            return node
    return None


def _norm_url(url: Any) -> str:
    return str(url or "").strip().rstrip("/")


def spec(node_id: str) -> dict[str, Any] | None:
    """Validated environment specification, or None when the feature is not
    configured for this node. An invalid block is returned with `error` set so
    that the node fails CLOSED (no environment can be confirmed or admitted)
    rather than silently reverting to single-environment behaviour."""
    node = _node(node_id)
    if not node:
        return None
    envs = node.get("environments")
    if not envs:
        return None
    dispatch = _norm_url(node.get("reins_url"))
    out: dict[str, Any] = {"node": node_id, "dispatch_url": dispatch, "envs": {},
                           "fresh_s": DEFAULT_FRESH_S, "error": None,
                           "physical": dict(node.get("physical") or {})}
    try:
        fresh = float(node.get("environment_fresh_s", DEFAULT_FRESH_S))
        if not fresh > 0:
            raise ValueError
        out["fresh_s"] = fresh
    except (TypeError, ValueError):
        out["error"] = "environment_fresh_s must be a positive number"
    if not isinstance(envs, dict):
        out["error"] = "environments must be an object"
        return out
    platforms, urls = set(), set()
    for name, env in envs.items():
        if not isinstance(env, dict):
            out["error"] = f"environment {name!r} must be an object"
            continue
        platform = str(env.get("platform") or "").strip().lower()
        url = _norm_url(env.get("reins_url"))
        if platform not in KNOWN_PLATFORMS or not url.startswith(("http://", "https://")):
            out["error"] = f"environment {name!r} needs a supported platform and an http(s) reins_url"
        if platform in platforms or url in urls:
            out["error"] = "each environment needs its own platform and endpoint"
        platforms.add(platform)
        urls.add(url)
        is_dispatch = url == dispatch
        out["envs"][name] = {
            "name": name,
            "label": str(env.get("label") or name.upper()),
            "platform": platform,
            "reins_url": url,
            "runtime": env.get("runtime"),
            "routing_profile": env.get("routing_profile"),
            "dispatch": is_dispatch,
            # Admission is effective only on the dispatch endpoint.
            "control_admission": (ADMITTED if is_dispatch and env.get("control_admission") == ADMITTED
                                  else NOT_ADMITTED),
            "configured_admission": env.get("control_admission") or NOT_ADMITTED,
        }
    if sum(1 for e in out["envs"].values() if e["dispatch"]) != 1:
        out["error"] = out["error"] or "exactly one environment must use the node's reins_url"
    return out


def configured(node_id: str) -> bool:
    return spec(node_id) is not None


# ---------------------------------------------------------------------------
# Per-endpoint verdict
# ---------------------------------------------------------------------------

_ABSENT = object()


def _auth_text(value: Any) -> str:
    if value is _ABSENT:
        return "missing"
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "false" if value is False else "true"
    return "malformed " + type(value).__name__


def verdict(observation: dict[str, Any], env: dict[str, Any], node_id: str) -> tuple[str, str]:
    """(verdict, reason) for one endpoint observation.

    observation keys: reins_state (reins_ops vocabulary), node_id, platform.
    """
    state = observation.get("reins_state")
    if state in ("UNREACHABLE", "NOT_CONFIGURED", None):
        return NEGATIVE, "no REINS answer on this endpoint"
    if state == "AUTH_FAILED":
        return UNVERIFIED, "REINS answered but rejected our credential"
    if state == "DEGRADED":
        return UNVERIFIED, "REINS answered /health but its protected /system did not"
    if state not in ("AUTHENTICATED", "AUTH_DISABLED"):
        return UNVERIFIED, f"REINS state {state} carries no identity"
    # P1: authentication must be ESTABLISHED by the authenticated /system reply
    # itself: literal JSON boolean true. false, missing, null or any other value
    # (no truthiness, no default) leaves the observation unverified. /health is
    # never consulted for this.
    if observation.get("auth_enabled") is not True:
        return UNVERIFIED, ("authentication not established by /system (auth_enabled is "
                            + _auth_text(observation.get("auth_enabled", _ABSENT)) + ")")
    reported = observation.get("node_id")
    if reported in (None, ""):
        return UNVERIFIED, "authenticated /system carried no node_id"
    if str(reported) != node_id:
        return CONTRADICTED, f"endpoint identifies as node {reported!r}, not {node_id}"
    platform = str(observation.get("platform") or "").strip().lower()
    if platform in UNSUPPORTED_PLATFORMS:
        return UNVERIFIED, "agent reports no supported platform"
    if platform != env["platform"]:
        return CONTRADICTED, (f"{env['label']} endpoint reports platform {platform!r}, "
                              f"expected {env['platform']!r}")
    if observation.get("identity_mono") is None:
        return UNVERIFIED, "identity observation has no timestamp"
    return POSITIVE, f"authenticated {platform} identity {node_id}"


# ---------------------------------------------------------------------------
# Observation of the non-dispatch endpoint (GET only)
# ---------------------------------------------------------------------------

def _call(url: str, timeout: float) -> tuple[int, Any]:
    """The ONLY network seam used for non-dispatch endpoints. Always GET.

    Goes through reins_ops' injectable `_call` seam (token handling stays in
    adapters/reins.py), so every existing test double covers it too."""
    from adapters import reins_ops
    status, payload, _ms = reins_ops._call(url, method="GET", timeout=timeout)
    return status, payload


def observe_endpoint(base: str) -> dict[str, Any]:
    """Read-only observation of one environment endpoint. Never raises."""
    started = _clock()
    obs: dict[str, Any] = {"endpoint": base, "started_mono": started, "observed_at": _wall(),
                           "reins_state": "UNREACHABLE", "node_id": None, "platform": None,
                           "identity_mono": None, "identity_at": None, "facts": {}, "detail": None}
    try:
        st, health = _call(base + "/health", HEALTH_TIMEOUT_S)
        if st != 200 or not isinstance(health, dict) or health.get("agent") != "reins":
            obs["detail"] = "no answer from the REINS agent" if st == 0 else f"/health HTTP {st}"
            return obs
        obs["facts"]["reins_version"] = health.get("version")
        st, system = _call(base + "/system", PROTECTED_TIMEOUT_S)
        if st == 401:
            obs["reins_state"], obs["detail"] = "AUTH_FAILED", "/system refused our credential"
            return obs
        if st != 200 or not isinstance(system, dict):
            obs["reins_state"], obs["detail"] = "DEGRADED", f"/system HTTP {st}"
            return obs
        obs["identity_mono"], obs["identity_at"] = _clock(), _wall()
        obs["reins_state"] = "AUTH_DISABLED" if system.get("auth_enabled") is False else "AUTHENTICATED"
        # Raw /system value, never defaulted; verdict() requires literal true.
        obs["auth_enabled"] = system["auth_enabled"] if "auth_enabled" in system else _ABSENT
        obs["node_id"] = system.get("node_id")
        obs["platform"] = system.get("platform")
        obs["facts"].update({k: system.get(k) for k in ("backend", "backend_control", "reins_version")
                             if system.get(k) is not None})
        st, tele = _call(base + "/system/telemetry", HEALTH_TIMEOUT_S)
        if st == 200 and isinstance(tele, dict):
            t = tele.get("telemetry") if isinstance(tele.get("telemetry"), dict) else {}
            gpu = t.get("gpu") if isinstance(t.get("gpu"), dict) else {}
            obs["facts"].update({
                "hostname": t.get("hostname"), "os": t.get("os"), "os_name": t.get("os_name"),
                "os_version": t.get("os_version"), "os_build": t.get("os_build"),
                "architecture": t.get("architecture"), "cpu": t.get("cpu"),
                "gpu_driver": gpu.get("driver") if gpu.get("available") else None,
                "telemetry_at": tele.get("at"),
            })
        st, engine = _call(base + "/engine/status", PROTECTED_TIMEOUT_S)
        if st == 200 and isinstance(engine, dict):
            obs["facts"].update({"engine_state": engine.get("state"),
                                 "engine_backend": engine.get("backend"),
                                 "loaded_model": engine.get("loaded_model")})
    except Exception as exc:  # observation must never break the dashboard
        obs["detail"] = f"observation error: {type(exc).__name__}"
    obs["completed_mono"] = _clock()
    return obs


def _from_reins_ops(record: dict[str, Any]) -> dict[str, Any]:
    """Map the dispatch endpoint's existing reins_ops probe to an observation."""
    reins = record.get("reins") or {}
    engine = record.get("engine") or {}
    return {
        "endpoint": reins.get("endpoint"),
        "started_mono": reins.get("probe_started_mono"),
        "observed_at": record.get("probed_at"),
        "reins_state": reins.get("state"),
        "node_id": reins.get("node_id"),
        "platform": reins.get("platform"),
        # Raw /system auth_enabled as recorded by reins_ops (None when absent or
        # when /system did not answer); verdict() requires literal true.
        "auth_enabled": reins.get("auth_enabled"),
        "identity_mono": reins.get("identity_mono"),
        "identity_at": reins.get("identity_at"),
        "detail": reins.get("detail"),
        "facts": {"backend": reins.get("backend"), "reins_version": reins.get("version"),
                  "engine_state": engine.get("state"), "loaded_model": engine.get("loaded_model")},
    }


# ---------------------------------------------------------------------------
# Round resolution (pure)
# ---------------------------------------------------------------------------

def resolve(sp: dict[str, Any], observations: dict[str, dict[str, Any]], *,
            seq: int, started_mono: float) -> dict[str, Any]:
    """One coherent result from one round's observations. Pure function."""
    rows: dict[str, dict[str, Any]] = {}
    for name, env in sp["envs"].items():
        obs = observations.get(name) or {"reins_state": None}
        v, why = verdict(obs, env, sp["node"])
        rows[name] = {"environment": name, "label": env["label"], "platform": env["platform"],
                      "endpoint": env["reins_url"], "dispatch": env["dispatch"],
                      "verdict": v, "reason": why,
                      "identity_mono": obs.get("identity_mono") if v == POSITIVE else None,
                      "identity_at": obs.get("identity_at") if v == POSITIVE else None,
                      "observed_at": obs.get("observed_at"),
                      "facts": dict(obs.get("facts") or {})}
    positives = [r for r in rows.values() if r["verdict"] == POSITIVE]
    contradictions = [r for r in rows.values() if r["verdict"] == CONTRADICTED]
    result: dict[str, Any] = {"node": sp["node"], "seq": seq, "started_mono": started_mono,
                              "fresh_s": sp["fresh_s"], "endpoints": rows,
                              "active": None, "identity_mono": None, "identity_at": None}
    if sp.get("error"):
        result.update(state=UNKNOWN, reason="environment configuration invalid: " + sp["error"])
    elif contradictions:
        result.update(state=CONFLICT, reason="; ".join(r["reason"] for r in contradictions))
    elif len(positives) > 1:
        result.update(state=CONFLICT, reason="more than one environment answered with valid "
                                             "identity in the same refresh")
    elif len(positives) == 1:
        p = positives[0]
        result.update(state=p["platform"].upper() + CONFIRMED_SUFFIX, active=p["environment"],
                      identity_mono=p["identity_mono"], identity_at=p["identity_at"],
                      reason=p["reason"])
    elif any(r["verdict"] == UNVERIFIED for r in rows.values()):
        result.update(state=UNKNOWN, reason="; ".join(r["reason"] for r in rows.values()
                                                       if r["verdict"] == UNVERIFIED))
    else:
        result.update(state=OFFLINE, reason="no configured environment endpoint answered")
    return result


def effective(result: dict[str, Any] | None, sp: dict[str, Any] | None, now: float | None = None,
              history: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """Public view of a round result at time `now` (freshness applied)."""
    if sp is None:
        return None
    now = _clock() if now is None else now
    if result is None:
        view = {"node": sp["node"], "state": UNKNOWN, "reason": "no environment refresh has completed",
                "active": None, "seq": None, "endpoints": {}}
    else:
        view = {k: v for k, v in result.items() if k not in ("started_mono", "identity_mono")}
        view["endpoints"] = {n: {k: v for k, v in r.items() if k != "identity_mono"}
                             for n, r in result["endpoints"].items()}
        view["round_age_s"] = round(max(0.0, now - result["started_mono"]), 1)
        if result.get("active"):
            age = max(0.0, now - result["identity_mono"])
            view["identity_age_s"] = round(age, 1)
            if age > sp["fresh_s"]:          # equal to fresh_s is still fresh
                view["confirmed_state"] = result["state"]
                view["state"] = STALE
                view["reason"] = (f"last {result['endpoints'][result['active']]['label']} "
                                  f"confirmation is older than {sp['fresh_s']:g} s")
    view["fresh_s"] = sp["fresh_s"]
    view["physical"] = sp.get("physical") or {}
    active = view.get("active") if str(view.get("state", "")).endswith(CONFIRMED_SUFFIX) else None
    env = sp["envs"].get(active) if active else None
    view["current"] = active
    view["label"] = env["label"] if env else None
    view["runtime"] = env.get("runtime") if env else None
    view["control_admission"] = env["control_admission"] if env else NOT_ADMITTED
    view["routing_profile"] = env.get("routing_profile") if env else None
    view["environments"] = {n: {"label": e["label"], "platform": e["platform"], "endpoint": e["reins_url"],
                                "dispatch": e["dispatch"], "control_admission": e["control_admission"],
                                "runtime": e.get("runtime")}
                            for n, e in sp["envs"].items()}
    hist = history if history is not None else _history.get(sp["node"])
    view["history"] = None
    if hist and not active:
        # History is shown only when nothing is currently confirmed.
        view["history"] = {"environment": hist["environment"], "label": hist["label"],
                           "confirmed_at": hist["identity_at"],
                           "age_s": round(max(0.0, now - hist["identity_mono"]), 1)}
    view["evaluated_at"] = _wall()
    return view


# ---------------------------------------------------------------------------
# Rounds and publication
# ---------------------------------------------------------------------------

def _publish(result: dict[str, Any], sp: dict[str, Any]) -> tuple[bool, dict[str, Any]]:
    """Publish if newer. Returns (published, newest)."""
    with _lock:
        current = _published.get(sp["node"])
        if current is not None and current["seq"] >= result["seq"]:
            return False, current
        _published[sp["node"]] = result
        if result.get("active"):
            env = sp["envs"][result["active"]]
            _history[sp["node"]] = {"environment": result["active"], "label": env["label"],
                                    "identity_mono": result["identity_mono"],
                                    "identity_at": result["identity_at"]}
        return True, result


def run_round(node_id: str, *, dispatch_probe: Callable[[], dict[str, Any]] | None = None) -> dict[str, Any] | None:
    """Execute one paired refresh round now and publish it if it is newest.

    Returns the NEWEST published result after this round (which may be a newer
    round that overtook this one), never a superseded one.
    """
    sp = spec(node_id)
    if sp is None:
        return None
    with _lock:
        seq = next(_seq)
    started = _clock()

    def dispatch_obs() -> dict[str, Any]:
        from adapters import reins_ops
        record = dispatch_probe() if dispatch_probe else reins_ops.status(node_id, force=True)
        return _from_reins_ops(record)

    jobs: dict[str, Callable[[], dict[str, Any]]] = {}
    for name, env in sp["envs"].items():
        jobs[name] = dispatch_obs if env["dispatch"] else (lambda u=env["reins_url"]: observe_endpoint(u))
    with ThreadPoolExecutor(max_workers=max(1, len(jobs))) as pool:
        futures = {name: pool.submit(fn) for name, fn in jobs.items()}
        observations = {}
        for name, fut in futures.items():
            try:
                observations[name] = fut.result()
            except Exception as exc:  # a broken probe is a NEGATIVE, not a crash
                observations[name] = {"reins_state": None, "detail": type(exc).__name__}
    result = resolve(sp, observations, seq=seq, started_mono=started)
    _published_now, newest = _publish(result, sp)
    return newest


def refresh(node_id: str, *, force: bool = False) -> dict[str, Any] | None:
    """Dashboard entry: reuse the newest round inside ROUND_TTL_S, else run one."""
    sp = spec(node_id)
    if sp is None:
        return None
    if not force:
        with _lock:
            current = _published.get(node_id)
        if current is not None and _clock() - current["started_mono"] < ROUND_TTL_S:
            return current
    return run_round(node_id)


def current(node_id: str) -> dict[str, Any] | None:
    """Published effective view. No I/O."""
    sp = spec(node_id)
    if sp is None:
        return None
    with _lock:
        result = _published.get(node_id)
    return effective(result, sp)


def admission(view: dict[str, Any] | None) -> tuple[bool, str]:
    """Whether the dispatch endpoint may be controlled under this view."""
    if view is None:
        return True, "no environment configuration"
    state = view.get("state")
    if not str(state).endswith(CONFIRMED_SUFFIX):
        hist = view.get("history")
        tail = f" (last confirmed {hist['label']}, {hist['age_s']:g} s ago)" if hist else ""
        return False, f"environment {state}: {view.get('reason') or 'not confirmed'}{tail} — control refused"
    if view.get("control_admission") != ADMITTED:
        return False, (f"{view.get('label')} is the active environment and its control is "
                       f"{NOT_ADMITTED} — status only")
    return True, f"{view.get('label')} confirmed {view.get('identity_age_s', 0):g} s ago"


def require_dispatch_admitted(node_id: str) -> tuple[bool, str, dict[str, Any] | None]:
    """Action-time gate. Runs a FRESH paired round (never reuses a cached one),
    then judges the newest published result at this moment."""
    sp = spec(node_id)
    if sp is None:
        return True, "no environment configuration", None
    run_round(node_id)
    view = current(node_id)
    ok, why = admission(view)
    return ok, why, view


def _reset_for_tests() -> None:
    global _seq
    with _lock:
        _published.clear()
        _history.clear()
        _seq = itertools.count(1)
