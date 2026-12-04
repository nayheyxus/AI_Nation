"""Explicit Superbrain request for the REINS-managed DeepSeek profile.

This is not a second lifecycle controller and it is not a distributed model.
The RPC catalog in superbrain-models.json is unchanged. Port 50052 remains
the Desktop RPC worker. REINS advertises 127.0.0.1:18080. Control Center
runs on X1, so this module checks that advertisement and then uses the
authenticated Desktop REINS forward. It does not dial the loopback itself.

Admission and the reservation are the existing REINS /engine/start checks.
An active different managed engine is refused here before that call, so a
running 27B session is left in place. Stop is a separate explicit call and
posts /engine/stop only when REINS already reports this profile.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any, Callable

PROFILE_ID = "deepseek-v4.1-flash-1017-ud-iq1_s"
NODE_ID = "DESKTOP"
EXPECTED_HOST = "127.0.0.1"
EXPECTED_PORT = 18080
CONTEXT_TOKENS = 512
MAX_COMPLETION_TOKENS = 64
MAX_PROMPT_CHARS = 2000
_ACTIVE = frozenset({"READY", "STARTING", "LOADING"})
_HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class DeepSeekRefused(Exception):
    def __init__(self, code: str, detail: str = "") -> None:
        self.code = code
        self.detail = detail
        super().__init__(f"{code}: {detail}" if detail else code)


def chat_body(prompt: str) -> dict[str, Any]:
    """One non-streaming completion inside the pinned 512-token context."""
    return {
        "model": PROFILE_ID,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0,
        "seed": 1,
        "max_tokens": MAX_COMPLETION_TOKENS,
        "stream": False,
        "chat_template_kwargs": {"enable_thinking": False, "thinking": False},
    }


def identity_of(status: dict[str, Any]) -> str | None:
    for key in ("active_profile_id", "current_model_id", "loaded_model"):
        value = status.get(key)
        if isinstance(value, str) and value:
            return value
    return None


def decide(status: dict[str, Any]) -> str:
    """ready, stopped, or a refusal code. Only STOPPED may start."""
    if not isinstance(status, dict):
        return "ENGINE_STATUS_INVALID"
    state = status.get("state")
    if state == "STOPPED":
        return "stopped"
    if state == "READY" and identity_of(status) == PROFILE_ID:
        return "ready"
    if state in _ACTIVE:
        return "MANAGED_ENGINE_OCCUPIED"
    return "ENGINE_NOT_STOPPED"


def require_endpoint(endpoint: Any) -> dict[str, Any]:
    """Accept only the reported loopback profile port. Never rewrite it."""
    if not isinstance(endpoint, dict):
        raise DeepSeekRefused("ENDPOINT_UNREPORTED", "REINS did not report an active endpoint")
    host = endpoint.get("host")
    try:
        port = int(endpoint.get("port"))
    except (TypeError, ValueError):
        port = 0
    if host != EXPECTED_HOST or port != EXPECTED_PORT:
        raise DeepSeekRefused(
            "ENDPOINT_REFUSED",
            f"reported endpoint {host}:{port} is not {EXPECTED_HOST}:{EXPECTED_PORT}",
        )
    models = endpoint.get("models")
    health = endpoint.get("health")
    expected_models = f"http://{EXPECTED_HOST}:{EXPECTED_PORT}/v1/models"
    expected_health = f"http://{EXPECTED_HOST}:{EXPECTED_PORT}/health"
    if models != expected_models or health != expected_health:
        raise DeepSeekRefused("ENDPOINT_REFUSED", "reported model or health URL does not match the profile port")
    return {"host": host, "port": port, "models": models, "health": health}


def _detail(payload: Any) -> str:
    if isinstance(payload, dict):
        detail = payload.get("detail", payload.get("error", ""))
        if isinstance(detail, dict):
            return str(detail.get("code") or detail.get("detail") or detail.get("reason") or "")[:300]
        return str(detail)[:300]
    return str(payload)[:300]


def _row(models_payload: Any) -> dict[str, Any]:
    rows = models_payload.get("models") if isinstance(models_payload, dict) else None
    if not isinstance(rows, list):
        raise DeepSeekRefused("MODEL_CATALOG_INVALID", "REINS /models did not return a model list")
    found = [row for row in rows if isinstance(row, dict) and row.get("id") == PROFILE_ID]
    if len(found) != 1:
        raise DeepSeekRefused("MODEL_NOT_REGISTERED", "REINS catalog does not list the DeepSeek profile once")
    row = found[0]
    if row.get("context") != CONTEXT_TOKENS:
        raise DeepSeekRefused("CONTEXT_REFUSED", "profile context is not 512")
    if row.get("enabled") is not True:
        raise DeepSeekRefused("MODEL_DISABLED", "profile is not enabled")
    return row


def _served_ids(payload: Any) -> list[str]:
    rows = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise DeepSeekRefused("SERVED_IDENTITY_INVALID", "endpoint /v1/models was not a model list")
    return [str(row.get("id")) for row in rows if isinstance(row, dict) and row.get("id")]


def _prompt(prompt: str) -> str:
    text = (prompt or "").strip()
    if not text:
        raise DeepSeekRefused("PROMPT_EMPTY")
    if len(text) > MAX_PROMPT_CHARS:
        raise DeepSeekRefused("PROMPT_TOO_LONG", f"prompt exceeds {MAX_PROMPT_CHARS} characters")
    return text


class Client:
    """REINS HTTP. Desktop REINS dials the engine loopback."""

    def __init__(self, call: Callable[..., tuple[int, Any]] | None = None,
                 fetch: Callable[..., tuple[int, Any]] | None = None) -> None:
        self._call = call
        self._fetch = fetch

    def call(self, method: str, path: str, body: dict[str, Any] | None = None) -> tuple[int, Any]:
        if self._call is not None:
            return self._call(method, path, body)
        return _live_call(method, path, body)

    def fetch(self, method: str, url: str, body: dict[str, Any] | None = None) -> tuple[int, Any]:
        if self._fetch is not None:
            return self._fetch(method, url, body)
        return _live_fetch(method, url, body)


def _live_call(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, Any]:
    from adapters import reins
    from node_reservation import ReservationBlocked, refuse_control
    base = reins.reins_url_for(NODE_ID)
    if not base:
        return 404, {"detail": "REINS not configured for DESKTOP"}
    if method != "GET":
        try:
            refuse_control(NODE_ID)
        except ReservationBlocked as exc:
            return 409, {"detail": str(exc), "code": "RESERVATION_HELD"}
        refused = reins.environment_refusal(NODE_ID)
        if refused is not None:
            return refused
    if path == "/engine/start":
        timeout = 420.0
    elif path == "/engine/deepseek/chat":
        timeout = 200.0
    elif path == "/engine/deepseek/models":
        timeout = 15.0
    elif method != "GET":
        timeout = 60.0
    else:
        timeout = 10.0
    return reins._call(base + path, method=method, body=body, timeout=timeout)


def _live_fetch(method: str, url: str, body: dict[str, Any] | None) -> tuple[int, Any]:
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with _HTTP.open(request, timeout=180) as response:
            raw = response.read().decode("utf-8", errors="replace")
            try:
                return int(response.status), json.loads(raw)
            except json.JSONDecodeError:
                return int(response.status), {"error": "endpoint returned non-JSON"}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace") if exc.fp else ""
        try:
            payload = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            payload = {"error": raw[:300]}
        return int(exc.code), payload
    except Exception as exc:
        return 0, {"error": str(exc)}


def _status(client: Client) -> dict[str, Any]:
    code, payload = client.call("GET", "/engine/status", None)
    if code != 200 or not isinstance(payload, dict):
        raise DeepSeekRefused("ENGINE_STATUS_UNAVAILABLE", _detail(payload) or f"HTTP {code}")
    return payload


def discover(client: Client | None = None) -> dict[str, Any]:
    """Read the REINS catalog row and engine state. Does not start or stop."""
    client = client or Client()
    code, payload = client.call("GET", "/models", None)
    if code != 200:
        raise DeepSeekRefused("MODEL_CATALOG_UNAVAILABLE", _detail(payload) or f"HTTP {code}")
    row = _row(payload)
    status = _status(client)
    decision = decide(status)
    endpoint = None
    if decision == "ready":
        endpoint = require_endpoint(status.get("active_endpoint"))
    return {
        "profile_id": PROFILE_ID,
        "node_id": NODE_ID,
        "route": "reins",
        "context": CONTEXT_TOKENS,
        "rpc_is_inference": False,
        "catalog": {
            "id": row.get("id"),
            "context": row.get("context"),
            "enabled": row.get("enabled"),
            "switchable": row.get("switchable"),
            "fmms_switch_qualified": row.get("fmms_switch_qualified"),
            "control_status": row.get("control_status"),
        },
        "engine_state": status.get("state"),
        "active_profile_id": identity_of(status),
        "decision": decision,
        "active_endpoint": endpoint,
    }


def _refused_code(payload: Any) -> str | None:
    if not isinstance(payload, dict):
        return None
    detail = payload.get("detail")
    if isinstance(detail, dict) and isinstance(detail.get("code"), str):
        return detail["code"]
    code = payload.get("code")
    return code if isinstance(code, str) else None


def _confirm_served(client: Client, endpoint: dict[str, Any]) -> str:
    """Ask Desktop REINS for the models it just verified. Do not dial endpoint."""
    if endpoint.get("host") != EXPECTED_HOST or int(endpoint.get("port") or 0) != EXPECTED_PORT:
        raise DeepSeekRefused("ENDPOINT_REFUSED", "advertised endpoint was not the DeepSeek loopback")
    code, payload = client.call("GET", "/engine/deepseek/models", None)
    if code != 200:
        refused = _refused_code(payload)
        if refused in {"SERVED_IDENTITY_MISMATCH", "FORWARD_REFUSED"}:
            raise DeepSeekRefused(refused, _detail(payload))
        raise DeepSeekRefused("SERVED_IDENTITY_UNAVAILABLE", _detail(payload) or f"HTTP {code}")
    ids = _served_ids(payload)
    if ids != [PROFILE_ID]:
        raise DeepSeekRefused("SERVED_IDENTITY_MISMATCH", "endpoint is not serving only the DeepSeek profile")
    return ids[0]


def complete(prompt: str, client: Client | None = None) -> dict[str, Any]:
    """Start through REINS when STOPPED, then return one generated completion."""
    text = _prompt(prompt)
    client = client or Client()
    code, payload = client.call("GET", "/models", None)
    if code != 200:
        raise DeepSeekRefused("MODEL_CATALOG_UNAVAILABLE", _detail(payload) or f"HTTP {code}")
    _row(payload)
    status = _status(client)
    decision = decide(status)
    started = False
    if decision == "ready":
        endpoint = require_endpoint(status.get("active_endpoint"))
    elif decision == "stopped":
        code, started_body = client.call("POST", "/engine/start", {"model_id": PROFILE_ID})
        if code != 200 or not isinstance(started_body, dict):
            raise DeepSeekRefused("START_REFUSED", _detail(started_body) or f"HTTP {code}")
        started = True
        try:
            if started_body.get("state") != "READY":
                raise DeepSeekRefused("START_NOT_READY", str(started_body.get("state") or ""))
            if started_body.get("model_id") != PROFILE_ID or started_body.get("active_profile") != PROFILE_ID:
                raise DeepSeekRefused("START_IDENTITY_MISMATCH", "REINS ready profile is not DeepSeek")
            endpoint = require_endpoint(started_body.get("active_endpoint"))
        except DeepSeekRefused:
            _release_started(client)
            raise
    else:
        raise DeepSeekRefused(decision, "the managed engine was not started or stopped")
    try:
        served = _confirm_served(client, endpoint)
        code, chat = client.call("POST", "/engine/deepseek/chat", chat_body(text))
    except DeepSeekRefused:
        if started:
            _release_started(client)
        raise
    if code != 200 or not isinstance(chat, dict):
        if started:
            _release_started(client)
        raise DeepSeekRefused("CHAT_FAILED", _detail(chat) or f"HTTP {code}")
    choices = chat.get("choices")
    message = choices[0].get("message") if isinstance(choices, list) and choices and isinstance(choices[0], dict) else None
    content = message.get("content") if isinstance(message, dict) else None
    if not isinstance(content, str) or not content.strip():
        if started:
            _release_started(client)
        raise DeepSeekRefused("NO_GENERATED_TEXT", "the completion had no assistant content")
    return {
        "answer": content,
        "served_model": served,
        "endpoint": endpoint,
        "started": started,
        "finish_reason": choices[0].get("finish_reason") if isinstance(choices[0], dict) else None,
        "timings": chat.get("timings") if isinstance(chat.get("timings"), dict) else None,
    }


def _release_started(client: Client) -> None:
    """Drop a profile this request started when the completion cannot be returned."""
    try:
        stop(client)
    except DeepSeekRefused:
        return


def stop(client: Client | None = None) -> dict[str, Any]:
    """Explicit owned stop. A different managed engine is not stopped."""
    client = client or Client()
    status = _status(client)
    state = status.get("state")
    if state == "STOPPED":
        return {"state": "STOPPED", "stopped": False, "reason": "ALREADY_STOPPED"}
    if state != "READY" or identity_of(status) != PROFILE_ID:
        raise DeepSeekRefused("STOP_REFUSED", "the managed engine is not the ready DeepSeek profile")
    code, payload = client.call("POST", "/engine/stop", {})
    if code != 200 or not isinstance(payload, dict) or payload.get("state") != "STOPPED":
        raise DeepSeekRefused("STOP_FAILED", _detail(payload) or f"HTTP {code}")
    verification = payload.get("verification") if isinstance(payload.get("verification"), dict) else {}
    if verification.get("stop_method") != "owned_release" or verification.get("pid_exited") is not True:
        raise DeepSeekRefused("STOP_NOT_OWNED", "REINS did not report an owned release of the exited child")
    return {
        "state": "STOPPED",
        "stopped": True,
        "stop_method": verification.get("stop_method"),
        "target_pid": verification.get("target_pid"),
        "pid_exited": True,
    }
