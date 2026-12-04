"""Node health adapter.

Reuses coordinator._http and worker profiles. Adds a state model on top of
the coordinator's binary AVAILABLE/UNAVAILABLE:

    ONLINE   — health endpoint answered 2xx
    LOADING  — server reachable but model still loading (llama.cpp 503)
    DEGRADED — reachable but health endpoint returned an HTTP error
    OFFLINE  — transport failure (refused / timeout / unreachable)
    UNKNOWN  — not probed (node disabled, or no check yet)

A node being OFFLINE never raises; every probe returns a record.
Detected model comes from /v1/models when available; a node is never
marked OFFLINE just because the models endpoint is unsupported.
"""

from __future__ import annotations

import http.client
import json
import re
import ssl
import time
import urllib.error
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import wait as _futures_wait
from datetime import datetime, timezone
from threading import Event, Lock
from typing import Any
from urllib.parse import urlsplit

from cc_config import CONFIG, node_definitions
from coordinator import _http  # reuse the coordinator's HTTP helper unchanged

STATES = ("ONLINE", "OFFLINE", "DEGRADED", "LOADING", "UNKNOWN")

_cache: dict[str, Any] = {"nodes": None, "checked_at": 0.0}
_lock = Lock()

# ---------------------------------------------------------------------------
# Per-node freshness publication (FLEET HEALTH per-node freshness correction).
#
# The fleet cache above is still the published fleet list (same object that
# probe_all returns), but it is now assembled from PER-NODE entries, each
# published the moment that node's own probe completes:
#
#   records[id]   last COMPLETE probe_node() record for the node (never partial)
#   done_at[id]   _clock() when that record was published (per-node TTL basis)
#   attempt_at[id] _clock() of the node's last finished attempt (ok or raised);
#                 gates retries so a failing node is not re-probed per request
#   inflight[id]  (token, Future) of the node's single in-flight probe
#   errors[id]    PUBLIC allowlisted classification of the node's last
#                 attempt, if it raised (see _public_refresh_error); never
#                 exception text
#
# Single-flight per node: a request never starts a second probe for a node
# that already has one in flight; it joins it. Probes run on ONE bounded,
# lazily created executor (health.max_probe_workers, default 8). A slow node
# therefore delays only its own entry; every other node's completed
# observation is publishable independently.
# ---------------------------------------------------------------------------
_clock = time.time  # injectable for deterministic tests
_store: dict[str, Any] = {"records": {}, "done_at": {}, "attempt_at": {}, "inflight": {},
                          "errors": {}, "generation": 0, "order": [], "published": None}
_executor: ThreadPoolExecutor | None = None

# ---------------------------------------------------------------------------
# Public refresh-error contract (/api/nodes.refresh_errors).
#
# ALLOWLIST, not redaction: a raised probe exception is mapped by isinstance
# against this ordered table to FIXED constant strings. Nothing derived from
# the exception instance - str(), repr(), args, headers, URLs, filenames, or
# even the raised subclass's own __name__ - can reach the public record; only
# the matched table row's literals plus the attempt timestamp. Unmatched
# exceptions collapse to PROBE_EXCEPTION. Raw exception text is neither stored
# in _store nor logged here.
#
#   {"error_type": str, "error_code": str, "safe_message": str,
#    "timestamp": ISO-8601 UTC of the failed attempt's completion}
# Order matters: subclasses precede their bases.
# ---------------------------------------------------------------------------
_REFRESH_ERROR_TABLE: tuple[tuple[type, str, str, str], ...] = (
    (TimeoutError, "TimeoutError", "TIMEOUT", "node probe timed out"),
    (ConnectionRefusedError, "ConnectionRefusedError", "CONNECTION_REFUSED", "node refused the connection"),
    (ConnectionResetError, "ConnectionResetError", "CONNECTION_RESET", "connection reset by node"),
    (ConnectionAbortedError, "ConnectionAbortedError", "CONNECTION_ABORTED", "connection aborted"),
    (ConnectionError, "ConnectionError", "CONNECTION_ERROR", "connection to node failed"),
    (urllib.error.HTTPError, "HTTPError", "HTTP_ERROR", "node returned an HTTP error"),
    (urllib.error.URLError, "URLError", "UNREACHABLE", "node unreachable"),
    (ssl.SSLError, "SSLError", "TLS_ERROR", "TLS error talking to node"),
    (http.client.HTTPException, "HTTPException", "PROTOCOL_ERROR", "malformed HTTP exchange with node"),
    (json.JSONDecodeError, "JSONDecodeError", "INVALID_RESPONSE", "node response was not valid JSON"),
    (UnicodeError, "UnicodeError", "INVALID_RESPONSE", "node response could not be decoded"),
    (OSError, "OSError", "OS_ERROR", "operating-system error during node probe"),
    (ValueError, "ValueError", "INVALID_DATA", "invalid value while evaluating node probe"),
    (TypeError, "TypeError", "INVALID_DATA", "unexpected data type while evaluating node probe"),
    (LookupError, "LookupError", "INVALID_DATA", "missing field while evaluating node probe"),
    (AttributeError, "AttributeError", "INVALID_DATA", "unexpected data shape while evaluating node probe"),
    (RuntimeError, "RuntimeError", "PROBE_RUNTIME_ERROR", "node probe failed at runtime"),
)
_REFRESH_ERROR_FALLBACK = ("Exception", "PROBE_EXCEPTION", "node probe raised an unclassified exception")
REFRESH_ERROR_KEYS = ("error_type", "error_code", "safe_message", "timestamp")


def _public_refresh_error(exc: BaseException, at: float) -> dict[str, str]:
    """Bounded, non-secret public classification of a raised probe."""
    error_type, code, message = _REFRESH_ERROR_FALLBACK
    for cls, name, row_code, row_message in _REFRESH_ERROR_TABLE:
        if isinstance(exc, cls):
            error_type, code, message = name, row_code, row_message
            break
    try:
        stamp = datetime.fromtimestamp(float(at), timezone.utc).isoformat()
    except (OverflowError, OSError, ValueError):
        stamp = datetime.now(timezone.utc).isoformat()
    return {"error_type": error_type, "error_code": code,
            "safe_message": message, "timestamp": stamp}


def _payload_text(payload: Any, limit: int = 400) -> str:
    if payload is None:
        return ""
    if isinstance(payload, str):
        return payload[:limit]
    try:
        return json.dumps(payload)[:limit]
    except Exception:
        return str(payload)[:limit]


def short_model_name(name: str | None) -> str | None:
    """Human-friendly model label: last path segment, no .gguf suffix.

    'mlx-community/gemma-4-e2b-it-4bit' -> 'gemma-4-e2b-it-4bit'
    'Qwen3.8-27B-UD-IQ2_XXS.gguf'       -> 'Qwen3.8-27B-UD-IQ2_XXS'
    Presentation only — full ids remain in configured_model/detected_models.
    """
    if not name:
        return None
    s = str(name).strip().replace("\\", "/").rstrip("/")
    s = s.rsplit("/", 1)[-1]
    if s.lower().endswith(".gguf"):
        s = s[:-5]
    return s or None


def classify(http_status: int, payload: Any) -> str:
    if http_status == 0:
        return "OFFLINE"
    if 200 <= http_status < 300:
        return "ONLINE"
    text = _payload_text(payload).lower()
    if http_status == 503 and "load" in text:
        return "LOADING"
    return "DEGRADED"


def _detected_models(node: dict[str, Any], health_payload: Any) -> tuple[list[str], list[str]]:
    """Best-effort model id list from /v1/models. Never affects
    ONLINE/OFFLINE. Identity judgment happens in identity_assessment(),
    which knows the endpoint's SEMANTICS — not here."""
    payload = None
    if node.get("health_kind") == "models":
        payload = health_payload  # MAC: health probe IS /v1/models
    else:
        timeout = float(CONFIG.get("health", {}).get("models_probe_timeout_s", 6))
        url = (node.get("endpoint") or "").rstrip("/") + "/models"
        status, payload, _ms = _http("GET", url, timeout=timeout)
        if not (200 <= status < 300):
            return [], ["MODELS_PROBE_UNSUPPORTED"]
    ids: list[str] = []
    if isinstance(payload, dict):
        for m in payload.get("data") or []:
            if isinstance(m, dict) and m.get("id"):
                ids.append(str(m["id"]))
    return ids, []



def _chat_probe(node):
    """Identity-bound liveness evidence; time is captured before network I/O."""
    model = node.get('configured_model')
    endpoint = str(node.get('endpoint') or '').rstrip('/')
    evidence = {'ok': False, 'warning': 'CHAT_PROBE_FAILED', 'checked_at': time.time(),
                'requested_model': model, 'served_model': None, 'endpoint': endpoint}
    if not model or not endpoint:
        return {**evidence, 'warning': 'CHAT_PROBE_NO_MODEL'}
    body = {'model': model, 'messages': [{'role': 'user', 'content': 'Reply with exactly: OK'}],
            'max_tokens': 8, 'temperature': 0, 'stream': False,
            'chat_template_kwargs': {'enable_thinking': False}}
    if node.get('backend') == 'MLX_EXTERNAL_OPENAI':
        body.pop('chat_template_kwargs')  # t1325u: normal chat only on the external MLX endpoint
    timeout = min(12.0, float(CONFIG.get('health', {}).get('chat_probe_timeout_s', 12)))
    try:
        from node_reservation import operation
        with operation(node.get('id'), 'INFERENCE', ttl_s=30):
            status, payload, _ = _http('POST', endpoint + '/chat/completions', timeout=timeout, body=body)
        if not 200 <= status < 300:
            return {**evidence, 'warning': 'CHAT_PROBE_HTTP'}
        served = payload.get('model') if isinstance(payload, dict) else None
        evidence['served_model'] = served
        if not isinstance(served, str) or served.casefold() != str(model).casefold():
            return {**evidence, 'warning': 'CHAT_PROBE_MODEL_MISMATCH'}
        choices = payload.get('choices') or []
        message = choices[0].get('message') if choices and isinstance(choices[0], dict) else None
        if not isinstance(message, dict) or not any(isinstance(message.get(k), str) and message[k].strip()
                for k in ('content', 'reasoning_content')):
            return {**evidence, 'warning': 'CHAT_PROBE_EMPTY'}
        if not 0 <= time.time() - evidence['checked_at'] <= 30:
            return {**evidence, 'warning': 'CHAT_PROBE_EXPIRED'}
        return {**evidence, 'ok': True, 'warning': None}
    except Exception as exc:
        return {**evidence, 'warning': 'CHAT_PROBE_ERROR:' + type(exc).__name__}


# R1-K served-context producer: the physical capacity authority for a
# REINS-managed node is its serving endpoint's own /props
# (default_generation_settings.n_ctx — the established read-only llama.cpp
# surface; b11160 acceptance evidence). /props is served at the PROVIDER
# ORIGIN root (next to /health), not under the OpenAI /v1 API prefix —
# derived via _props_url. Read-only observation only: never
# lifecycle. Results are cached per (node, endpoint, provider pid) with a
# short TTL so force-refresh snapshots do not hammer /props; a cached entry
# keeps its ORIGINAL collection timestamp (observed_at is when the
# observation was made, never re-stamped on a cache hit).
_props_context_cache: dict[str, dict[str, Any]] = {}
_props_lock = Lock()


def _props_url(endpoint: Any) -> str:
    """Derive the physical llama.cpp /props URL from the configured serving
    base.

    The configured base is the OpenAI API root (http[s]://host:port,
    http[s]://host:port/ or the same with a /v1 suffix); llama.cpp serves
    /props at the ORIGIN root, so only the /v1 API prefix — never hostname
    text, query strings, fragments or arbitrary path segments — is removed.
    Structured parsing (urllib.parse.urlsplit); no string concatenation on
    the raw base. Any other serving path fails closed (ValueError) rather
    than silently deriving an unrelated URL.
    """
    parts = urlsplit(str(endpoint))
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise ValueError(f"unsupported serving endpoint: {endpoint!r}")
    if parts.query or parts.fragment:
        raise ValueError(f"unsupported serving endpoint (query/fragment): {endpoint!r}")
    path = parts.path
    if path not in ("", "/") and path.rstrip("/") != "/v1":
        raise ValueError(f"unexpected serving path {path!r} on {endpoint!r}")
    return f"{parts.scheme}://{parts.netloc}/props"


def _props_observation(node: dict[str, Any], record: dict[str, Any]) -> dict[str, Any]:
    """Read-only GET /props observation for one REINS-managed node.

    The physical URL is derived from the configured serving base by
    _props_url (origin-root /props, not {base}/v1/props — blind suffixing
    answered 404 live). Returns {endpoint, source, model_alias, n_ctx,
    observed_at[, error]}.
    n_ctx is None unless /props answered 200 with a positive integer
    default_generation_settings.n_ctx. observed_at is the collection time
    (stamped when the request is issued), so an evaluation clock captured
    after collection can never precede it. No value is invented: any
    failure leaves n_ctx None with an explicit error.
    """
    key = "|".join((str(node.get("id")), str(node.get("endpoint")),
                    str((record.get("reins") or {}).get("pid"))))
    ttl = float(CONFIG.get("health", {}).get("props_ttl_s", 20))
    with _props_lock:
        entry = _props_context_cache.get(key)
        if entry and 0 <= time.time() - entry["epoch"] < ttl:
            return dict(entry["observation"])
    observation: dict[str, Any] = {
        "endpoint": node.get("endpoint"),
        "source": "GET /props default_generation_settings (read-only)",
        "observed_at": datetime.now(timezone.utc).isoformat(),
        "model_alias": None, "n_ctx": None,
    }
    try:
        url = _props_url(node.get("endpoint"))
        status, payload, _ms = _http("GET", url, timeout=5)
        if status != 200 or not isinstance(payload, dict):
            raise ValueError(f"props http {status}")
        generation = payload.get("default_generation_settings")
        n_ctx = generation.get("n_ctx") if isinstance(generation, dict) else None
        if not (type(n_ctx) is int and n_ctx > 0):
            raise ValueError("props n_ctx missing")
        alias = payload.get("model_alias")
        observation["model_alias"] = alias if isinstance(alias, str) and alias else None
        observation["n_ctx"] = n_ctx
    except Exception as exc:
        observation["error"] = f"{type(exc).__name__}: {exc}"
    with _props_lock:
        _props_context_cache[key] = {"epoch": time.time(), "observation": dict(observation)}
    return dict(observation)


def _stamp_served_context(node: dict[str, Any], record: dict[str, Any]) -> None:
    """Bind /props capacity evidence to node + observed model + endpoint.

    served_context is populated ONLY when the endpoint's own /props
    model_alias matches the pinned observed model (loaded semantics, single
    id — the same pin rule auto_route applies). Identity mismatch, missing
    observation or an unhealthy endpoint leaves served_context None (the
    capacity projection then fails closed with CAPACITY_UNPROVEN) and
    records an explicit warning. Never invents or hardcodes a value.
    """
    props = _props_observation(node, record)
    record["props_observation"] = props
    n_ctx, alias = props.get("n_ctx"), props.get("model_alias")
    if not (type(n_ctx) is int and n_ctx > 0) or not isinstance(alias, str) or not alias:
        if "PROPS_CONTEXT_UNAVAILABLE" not in record["warnings"]:
            record["warnings"].append("PROPS_CONTEXT_UNAVAILABLE")
        return
    ids = record.get("detected_models") or []
    observed = (ids[0] if record.get("models_kind") == "loaded"
                and record.get("models_endpoint_semantics") == "loaded"
                and len(ids) == 1 else None)
    if observed and str(alias).casefold() == str(observed).casefold():
        record["served_context"] = n_ctx
    elif "PROPS_ALIAS_MISMATCH" not in record["warnings"]:
        record["warnings"].append("PROPS_ALIAS_MISMATCH")


_chat_probe_cache = {}
_chat_probe_lock = Lock()


def _chat_probe_cache_key(node):
    return (node.get('id'), node.get('endpoint'), str(node.get('configured_model') or '').casefold())


def _chat_probe_cached(node):
    """Single-flight waiters retain their leader object, even after cache replacement."""
    key = _chat_probe_cache_key(node)
    from external_execution import external_node
    ttl = 20 if external_node(node.get('id')) is not None else float(CONFIG.get('health', {}).get('chat_probe_ttl_s', 90))
    with _chat_probe_lock:
        entry = _chat_probe_cache.get(key)
        if entry and entry['event'].is_set() and 0 <= time.time() - entry['evidence']['checked_at'] < ttl:
            return dict(entry['evidence'])
        leader = entry is None or entry['event'].is_set()
        if leader:
            entry = {'event': Event(), 'evidence': None}
            _chat_probe_cache[key] = entry
    if leader:
        started = time.time()
        try:
            entry['evidence'] = _chat_probe(node)
        except Exception as exc:
            entry['evidence'] = {'ok': False, 'warning': 'CHAT_PROBE_ERROR:' + type(exc).__name__,
                'checked_at': started, 'endpoint': node.get('endpoint'),
                'requested_model': node.get('configured_model'), 'served_model': None}
        finally:
            entry['event'].set()
    elif not entry['event'].wait(timeout=17):
        return {'ok': False, 'warning': 'CHAT_PROBE_SINGLEFLIGHT_TIMEOUT', 'checked_at': None,
                'endpoint': node.get('endpoint'), 'requested_model': node.get('configured_model'), 'served_model': None}
    return dict(entry['evidence'])


_REASON_CODE_OK = re.compile(r"^[A-Z0-9_:]{1,64}$")


def status_axes(record: dict[str, Any]) -> dict[str, Any]:
    """ANL-28: two independent, advisory status axes derived ONLY from evidence already in `record`.

    inference         - what the serving endpoint itself showed (reachability, identity, chat proof).
    management_policy - what the Control Center's own admission policy decided about the node.

    This never changes `state` or `warnings` (a policy failure stays visible and keeps its
    state), performs no I/O, and grants nothing: it is a presentation of existing evidence.
    """
    warnings = [str(w) for w in (record.get("warnings") or [])]
    status = record.get("http_status")
    reachable = isinstance(status, int) and not isinstance(status, bool) and 200 <= status < 300
    policy_warns = [w for w in warnings if w == "STATUS_ONLY_ADMISSION_DENIED"
                    or w.startswith("CHAT_PROBE_ERROR:PolicyAdmissionError")]
    chat_policy_refused = any(w.startswith("CHAT_PROBE_ERROR:PolicyAdmissionError") for w in warnings)
    ok = record.get("chat_probe_ok")
    if ok is True:
        chat = "PASSED"
    elif not record.get("health_chat_probe"):
        chat = "NOT_REQUIRED"
    elif chat_policy_refused:
        chat = "WITHHELD_BY_POLICY"
    elif ok is False:
        chat = "FAILED"
    else:
        chat = "NOT_RUN"
    state = record.get("state")
    if state == "OFFLINE":
        readiness = "UNREACHABLE"
    elif state in (None, "UNKNOWN"):
        readiness = "NOT_PROBED"
    elif state == "LOADING":
        readiness = "LOADING"
    elif not reachable:
        readiness = "ENDPOINT_ERROR"
    elif chat == "FAILED":
        readiness = "CHAT_PROOF_FAILED"
    elif chat == "WITHHELD_BY_POLICY":
        readiness = "ENDPOINT_REACHABLE_CHAT_PROOF_WITHHELD_BY_POLICY"
    elif chat == "PASSED":
        readiness = "CHAT_PROVEN"
    else:
        readiness = "ENDPOINT_REACHABLE"
    observation = record.get("status_only_observation")
    obs = observation if isinstance(observation, dict) else {}
    reasons = [str(r) for r in (obs.get("reasons") or []) if _REASON_CODE_OK.match(str(r))][:12]
    if policy_warns or obs.get("allowed") is False:
        policy = "DENIED"
    elif obs.get("allowed") is True:
        policy = "ALLOWED"
    else:
        policy = "NOT_APPLICABLE"
    engine = {k: obs.get(k) for k in ("state", "engine_healthy", "busy") if k in obs}
    return {
        "inference": {"readiness": readiness, "endpoint_reachable": reachable, "http_status": status,
                      "model_identity": record.get("identity"), "chat_proof": chat,
                      **({"engine_reported": engine} if engine else {})},
        "management_policy": {"state": policy, "reasons": reasons, "warnings": policy_warns,
                              "advisory_only": True},
    }


def probe_node(node: dict[str, Any]) -> dict[str, Any]:
    """Probe one node and return one complete record.

    last_checked is the COMPLETION time of this node's observation (stamped
    after every probe step - health, models, chat proof, /props - has
    finished), never the fleet probe start. Nested evidence keeps its own
    timestamps unchanged (chat_probe_checked_at, props_observation.observed_at,
    reins.status_observed_at)."""
    record = _observe_node(node)
    record["last_checked"] = datetime.now(timezone.utc).isoformat()
    record["status_axes"] = status_axes(record)  # ANL-28: additive; state/warnings untouched
    return record


def _observe_node(node: dict[str, Any]) -> dict[str, Any]:
    record = {
        **{k: node.get(k) for k in (
            "id", "display_name", "role", "backend", "endpoint",
            "configured_model", "machine", "capabilities",
            "optional", "shared_machine", "enabled",
            "models_endpoint_semantics",
            "health_chat_probe", "opt_in_models", "forbid_surprise_model_swap", "external_admission",
        )},
        "detected_model": None,       # kept for v0.1 API compatibility (joined string)
        "detected_models": [],        # full id list (presentation: expandable details)
        "models_count": 0,
        "models_kind": None,          # "loaded" | "catalog" (catalog ≠ proof of loaded model)
        "identity": "UNKNOWN",        # VERIFIED | MISMATCH | UNVERIFIED_BY_BACKEND | UNKNOWN
        "model_display": short_model_name(node.get("configured_model")),
        "chat_probe_ok": None,  # True/False when health_chat_probe; else None
        "state": "UNKNOWN",
        "http_status": None,
        "latency_ms": None,
        "warnings": list(node.get("always_warnings") or []),
        "telemetry": None,  # no telemetry source exists yet; UI must say "Telemetry unavailable"
        "served_context": None,     # R1-K: /props-observed slot n_ctx (REINS-managed ONLINE only)
        "props_observation": None,  # R1-K: raw read-only /props observation receipt
        "last_checked": datetime.now(timezone.utc).isoformat(),
    }
    if node.get("id") == "DESKTOP" and "WORKLOAD_DEPENDENT_AVAILABILITY" not in record["warnings"]:
        record["warnings"].append("WORKLOAD_DEPENDENT_AVAILABILITY")

    # REINS enrichment: best-effort, never affects inference-based state.
    record["reins"] = None
    from external_execution import external_node
    _external = external_node(node.get('id'))
    if _external is not None and _external.get('fleet_admission') == 'REINS_STATUS_ONLY':
        # t1325u: operator-managed external engine; read-only status evidence only.
        from companion_admission import status_only_observation
        record['status_only_observation'] = status_only_observation(_external)
        if not record['status_only_observation'].get('allowed'):
            record['warnings'].append('STATUS_ONLY_ADMISSION_DENIED')
    elif _external is not None:
        from adapters import desired_generation_memory as memory
        from adapters.reins import _token
        try:
            record['desired_observation'] = memory.read_desired(node['id'], node.get('reins_url') or '', _token())
        except (RuntimeError, OSError, ValueError) as exc:
            record['desired_observation'] = {'error': str(exc)}
    elif node.get("reins_url"):
        try:
            from adapters import reins as reins_adapter

            record["reins"] = reins_adapter.summary(node["id"])
        except Exception:
            record["reins"] = {"configured": True, "available": False, "detail": "adapter error"}
        if record["reins"] and not record["reins"].get("available"):
            record["warnings"].append("REINS_UNAVAILABLE")
    if not node.get("enabled", True):
        record["warnings"].append("NODE_DISABLED")
        return record

    health_url = node.get("health_url")
    if not health_url:
        record["warnings"].append("NO_HEALTH_URL")
        return record

    try:
        status, payload, ms = _http("GET", health_url, timeout=8)
    except Exception as e:  # _http already catches transport errors; belt and braces
        record["state"] = "OFFLINE"
        record["warnings"].append("WORKER_UNAVAILABLE")
        record["detail"] = str(e)[:200]
        return record

    record["http_status"] = status
    record["latency_ms"] = round(ms, 1)
    record["state"] = classify(status, payload)
    if record["state"] == "OFFLINE":
        record["warnings"].append("WORKER_UNAVAILABLE")
        record["detail"] = _payload_text(payload, 200)
    elif record["state"] == "DEGRADED":
        record["warnings"].append("HTTP_ERROR")
        record["detail"] = _payload_text(payload, 200)
    elif record["state"] == "ONLINE":
        ids, extra = _detected_models(node, payload)
        record["detected_models"] = ids
        record["models_count"] = len(ids)
        semantics = node.get("models_endpoint_semantics")
        detected, display, kind = presentation_fields(ids, node.get("configured_model"), semantics)
        if detected is not None:
            record["detected_model"] = detected
        if display is not None:
            record["model_display"] = display
        record["models_kind"] = kind
        identity, id_warns = identity_assessment(kind, ids, node.get("configured_model"))
        record["identity"] = identity
        for w in extra + id_warns:
            if w not in record["warnings"]:
                record["warnings"].append(w)
        if node.get("health_chat_probe"):
            # Use TTL/single-flight cache: force HTTP refresh must not re-fire
            # an uncached generate on every availability_snapshot(force=True).
            proof = _chat_probe_cached(node)
            ok, warn = proof['ok'], proof['warning']
            record['chat_probe_ok'] = ok
            record.update({'chat_probe_' + key: proof.get(key) for key in
                           ('checked_at', 'endpoint', 'requested_model', 'served_model')})
            if not ok:
                # Do not DEGRADE solely for single-flight wait timeout when a
                # prior cached result is absent — still fail closed (DEGRADED)
                # because generate proof is missing; TTL/single-flight mitigates
                # queue storms so this path is rare.
                record["state"] = "DEGRADED"
                w = warn or "CHAT_PROBE_FAILED"
                if w not in record["warnings"]:
                    record["warnings"].append(w)
        if node.get("reins_url") and node.get("endpoint"):
            # R1-K served-context producer: a read-only /props observation of
            # the REINS-managed serving endpoint (observation only — never
            # lifecycle). Populates served_context when the endpoint's own
            # /props alias matches the pinned observed model; otherwise the
            # row keeps served_context=None and the capacity projection
            # fails closed (CAPACITY_UNPROVEN).
            _stamp_served_context(node, record)
    return record


CATALOG_THRESHOLD = 3  # heuristic FALLBACK only, for nodes with no configured semantics


def presentation_fields(
    ids: list[str], configured: str | None, semantics: str | None = None
) -> tuple[str | None, str | None, str | None]:
    """(detected_model, model_display, models_kind).

    Semantics are EXPLICIT per node ("models_endpoint_semantics" in
    control-center/config.json): "loaded" means /v1/models reports what is
    actually served (llama.cpp single-model); "catalog" means it lists
    available/downloadable models and proves nothing about what is loaded
    (EXO). The list-length heuristic survives only as a fallback for nodes
    that haven't declared semantics — a declared value always wins, so a
    future 4-model llama.cpp router stays "loaded" and a 2-entry EXO
    catalog stays "catalog"."""
    if not ids:
        return None, None, None
    detected = ids[0] if len(ids) == 1 else ", ".join(ids)
    if semantics in ("loaded", "catalog"):
        kind = semantics
    else:
        kind = "catalog" if len(ids) > CATALOG_THRESHOLD else "loaded"
    if kind == "catalog":
        display = short_model_name(configured) or short_model_name(ids[0])
        return detected, display, "catalog"
    return detected, short_model_name(ids[0]), "loaded"


# Identity is a three-state truth, not a boolean:
#   VERIFIED               loaded-semantics endpoint reports the configured model
#   MISMATCH               loaded-semantics endpoint reports something else
#   UNVERIFIED_BY_BACKEND  catalog endpoint — configured model plausible at best;
#                          presence in a catalog is NOT proof it is loaded
#   UNKNOWN                no model ids obtainable
IDENTITY_STATES = ("VERIFIED", "MISMATCH", "UNVERIFIED_BY_BACKEND", "UNKNOWN")


def identity_assessment(
    kind: str | None, ids: list[str], configured: str | None
) -> tuple[str, list[str]]:
    """(identity, warnings). MISMATCH keeps its warning; a catalog missing
    the configured model gets MODEL_NOT_IN_CATALOG (config implausible)
    but never MODEL_ID_MISMATCH, and never counts as verified."""
    if not ids or not configured:
        return "UNKNOWN", []
    ids_cf = {str(i).casefold() for i in ids}
    configured_cf = str(configured).casefold()
    if kind == "catalog":
        if configured_cf in ids_cf:
            return "UNVERIFIED_BY_BACKEND", []
        return "UNVERIFIED_BY_BACKEND", ["MODEL_NOT_IN_CATALOG"]
    if configured_cf in ids_cf:
        return "VERIFIED", []
    return "MISMATCH", ["MODEL_ID_MISMATCH"]


def probe_all(force: bool = False,
              node_ids: list[str] | None = None) -> dict[str, Any]:
    """Probe node health. Default (node_ids=None): the full-fleet probe with
    its shared TTL cache, published PER NODE (see _probe_fleet): a slow node
    never holds back other nodes' completed observations.

    node_ids (EXP-01C2 candidate-scoped probing): probe ONLY these node ids —
    the caller's candidate set — and never read or write the shared fleet
    cache (a partial probe must never masquerade as fleet state, and a scoped
    caller needs a fresh observation, not a cached one). A requested id with
    no node definition simply yields no record; callers fail closed on the
    missing candidate. Global fleet-health probing is unchanged."""
    if node_ids is not None:
        wanted = {str(i).strip().upper() for i in node_ids if str(i).strip()}
        scoped = [n for n in node_definitions()
                  if str(n.get("id") or "").upper() in wanted]
        with ThreadPoolExecutor(max_workers=max(1, len(scoped))) as pool:
            results = list(pool.map(probe_node, scoped))
        return {"nodes": results, "checked_at": time.time(), "cached": False}

    return _probe_fleet(force)


def _health_cfg() -> dict[str, Any]:
    cfg = CONFIG.get("health", {})
    return cfg if isinstance(cfg, dict) else {}


def _get_executor() -> ThreadPoolExecutor:
    global _executor
    if _executor is None:
        workers = max(1, min(32, int(_health_cfg().get("max_probe_workers", 8))))
        _executor = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="cc-health-probe")
    return _executor


def _sync_reset_locked() -> None:
    """Honour an external fleet-cache reset (_cache["nodes"] = None, as tests
    and operators already do): drop every per-node entry and orphan in-flight
    probes of the old generation so they can never republish into the new one."""
    if _cache["nodes"] is None and _store["published"] is not None:
        _clear_locked()


def _clear_locked() -> None:
    for key in ("records", "done_at", "attempt_at", "inflight", "errors"):
        _store[key] = {}
    _store["generation"] += 1
    _store["published"] = None
    _cache["nodes"] = None
    _cache["checked_at"] = 0.0


def reset_cache() -> None:
    """Forget every published node record (tests / operator tooling)."""
    with _lock:
        _clear_locked()


def _republish_locked() -> None:
    """Rebuild the published fleet list from per-node records. The list is
    only published when every configured node has a complete record, so a
    fleet response never carries a partial or missing node."""
    order, records = _store["order"], _store["records"]
    if not order or any(i not in records for i in order):
        return
    nodes = [records[i] for i in order]
    _cache["nodes"] = nodes
    _cache["checked_at"] = min(_store["done_at"][i] for i in order)  # oldest observation
    _store["published"] = nodes


def _probe_job(node: dict[str, Any], token: object, generation: int) -> dict[str, Any]:
    nid = str(node.get("id"))
    record, error = None, None
    try:
        record = probe_node(node)  # module-global lookup: honours monkeypatching
    except Exception as exc:  # probe_node never raises by contract; stay truthful if it does
        error = exc
    with _lock:
        if _store["generation"] == generation:
            entry = _store["inflight"].get(nid)
            if entry is not None and entry[0] is token:
                del _store["inflight"][nid]
            now = _clock()
            _store["attempt_at"][nid] = now
            if error is None:
                _store["records"][nid] = record
                _store["done_at"][nid] = now
                _store["errors"].pop(nid, None)
                _republish_locked()
            else:
                # The previous complete record (if any) is kept untouched: it
                # keeps its OLD last_checked and ages honestly toward STALE.
                # Public record is allowlist-classified, never exception text.
                _store["errors"][nid] = _public_refresh_error(error, now)
    if error is not None:
        raise error
    return record


def _submit_locked(node: dict[str, Any]):
    token = object()
    future = _get_executor().submit(_probe_job, node, token, _store["generation"])
    entry = (token, future)
    _store["inflight"][str(node.get("id"))] = entry
    return entry


def _result_locked(cached: bool) -> dict[str, Any]:
    nodes = _cache["nodes"]
    if nodes is None:  # only reachable if an external reset raced this call
        nodes = [_store["records"][i] for i in _store["order"] if i in _store["records"]]
    return {"nodes": nodes, "checked_at": _cache["checked_at"], "cached": cached,
            "in_flight": sorted(_store["inflight"]),
            "refresh_errors": {k: dict(v) for k, v in _store["errors"].items()}}


def cached_observations() -> dict[str, Any]:
    """Copy already-published observations without submitting or joining probes."""
    from copy import deepcopy
    with _lock:
        return deepcopy(_result_locked(cached=True))


def _probe_fleet(force: bool) -> dict[str, Any]:
    """Full-fleet probe with per-node publication.

    Cache contract (health.cache_ttl_s, health.publish_wait_s):
      * every node fresh (own completion < ttl) and not force -> cached list,
        no probe;
      * otherwise each stale node gets AT MOST ONE in-flight probe (joined if
        one exists); a non-force request waits at most publish_wait_s for them
        and returns the latest complete record of every node - a node still
        in flight keeps its previous record and old last_checked and is listed
        in in_flight;
      * cold nodes (no record yet) are always waited for, so a fleet response
        never omits a node (first call behaves exactly as before);
      * force=True waits for every node's probe (joining in-flight ones), so a
        forced refresh returns a fully fresh fleet as before;
      * a probe that raises keeps the node's previous record, is reported in
        refresh_errors (allowlisted classification only - see
        _public_refresh_error), and is not retried until ttl elapses; it re-raises on
        force or when the node has no record (prior pool.map behaviour)."""
    cfg = _health_cfg()
    ttl = float(cfg.get("cache_ttl_s", 10))
    publish_wait = max(0.0, float(cfg.get("publish_wait_s", 1.0)))
    nodes = node_definitions()
    ids = [str(n.get("id")) for n in nodes]
    with _lock:
        _sync_reset_locked()
        if ids != _store["order"]:
            _store["order"] = ids
            _store["published"] = None
            _cache["nodes"] = None
            _republish_locked()
        now = _clock()

        def due(nid: str) -> bool:
            if nid not in _store["records"]:
                return True
            last = max(_store["done_at"].get(nid, 0.0), _store["attempt_at"].get(nid, 0.0))
            return not (0 <= now - last < ttl)

        targets = nodes if force else [n for n, i in zip(nodes, ids) if due(i)]
        if not targets and _cache["nodes"] is not None:
            return _result_locked(cached=True)
        waits = {}
        for node in targets:
            nid = str(node.get("id"))
            entry = _store["inflight"].get(nid) or _submit_locked(node)
            waits[nid] = entry[1]
        cold = [i for i in ids if i not in _store["records"]]

    if force:
        _futures_wait(list(waits.values()))  # bounded by probe_node's transport timeouts
    else:
        _futures_wait(list(waits.values()), timeout=publish_wait)
        cold_futures = [waits[i] for i in cold if i in waits]
        if cold_futures:
            _futures_wait(cold_futures)
    for nid, fut in waits.items():
        if fut.done() and fut.exception() is not None and (force or nid in cold):
            raise fut.exception()
    completed = {nid for nid, fut in waits.items() if fut.done()}
    with _lock:
        return _result_locked(cached=not set(ids) <= completed)


def probe_one(node_id: str) -> dict[str, Any] | None:
    for node in node_definitions():
        if node["id"] == node_id:
            return probe_node(node)
    return None


def summary(nodes: list[dict[str, Any]]) -> dict[str, Any]:
    online = sum(1 for n in nodes if n["state"] == "ONLINE")
    counts = {s: 0 for s in STATES}
    for n in nodes:
        counts[n["state"]] = counts.get(n["state"], 0) + 1
    return {
        "nodes_total": len(nodes),
        "nodes_online": online,
        "headline": f"{online} / {len(nodes)} nodes online",
        "states": {n["id"]: n["state"] for n in nodes},
        "state_counts": counts,
        "warnings_total": sum(len(n.get("warnings") or []) for n in nodes),
    }
