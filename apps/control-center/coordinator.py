#!/usr/bin/env python3
"""X1-COORDINATOR first-pass multi-worker proof of concept.

Direct HTTP. No LangGraph, CrewAI, databases, RAG, or tool execution.
Workers may be offline; the run continues with whoever is AVAILABLE.

X1 synthesis never receives raw provider JSON. Each worker result is
normalized first. Verified lab facts outrank model votes.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
if __name__ == "__main__":
    sys.modules.setdefault("coordinator", sys.modules[__name__])
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from node_reservation import guarded_inference, guarded
from external_execution import (require_external_admission_lease,
                                require_transport_freshness, scope as external_scope)

from lab_facts import VERIFIED_LAB_FACTS, facts_as_text
from normalize import format_report_for_synthesis, normalize_response

# ---------------------------------------------------------------------------
# Worker profiles — request quirks live here, not in call-site logic.
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Worker profiles.
#
# This edition ships no fleet roster. Every machine profile is written by
# nation_boot.py from the operator's own fleet.json before these profiles are
# used, so WORKERS starts empty and X1_LOCAL is a placeholder that is always
# rebound. The laboratory's own roster, its hardware notes and its addresses are
# not part of this distribution.
# ---------------------------------------------------------------------------

WORKERS: list[dict[str, Any]] = []

MAC_PROFILE_ENV = "CC_MAC_WORKER_PROFILE"
MAC_OMARCHY_MLX_PROFILE_ID = "OMARCHY_MLX"
MAC_INFERENCE_KEY_FILE_ENV = "CC_MAC_INFERENCE_KEY_FILE"
MAC_INFERENCE_KEY_FILE_DEFAULT = ""
MAC_OMARCHY_MLX: dict[str, Any] = {}


def _select_mac_profile() -> None:
    """No stored MAC profile ships; a machine is only what the operator registers."""
    if os.environ.get(MAC_PROFILE_ENV, ""):
        raise RuntimeError(
            "UNKNOWN_MAC_WORKER_PROFILE: this edition stores no MAC profile. "
            "Register the machine in fleet.json instead."
        )


_select_mac_profile()

# ------------------------------------------- optional: Desktop selected engine ---
# The Desktop engine forward is a private-lab feature. Nothing is configured here;
# an operator who runs that service points their own configuration at it.
DESKTOP_REINS_BASE = "http://127.0.0.1:8791"
DESKTOP_INKLING_PROFILE_ID = "desktop-inkling-2-mini-sq-10"
DESKTOP_INKLING: dict[str, Any] = {}
FORWARD_PROFILES: list[dict[str, Any]] = []


X1_LOCAL: dict[str, Any] = {
    "id": "coordinator",
    "name": "LOCAL",
    "role": "COORDINATOR",
    "backend": "OPENAI_COMPATIBLE",
    "base": "http://127.0.0.1:8080/v1",
    "health": "http://127.0.0.1:8080/health",
    "health_kind": "health",
    "model": "",
    "system": "You are a local intelligence on the operator's computer.",
    "timeout_s": 240,
    "max_tokens": 900,
    "send_thinking_kwargs": False,
    "fold_system_into_user": False,
}

# ------------------------------------------------------------ serving scope ---
# One trusted producer of the budget serving-scope identity. A scope exists only
# for a realization the operator has actually recorded; this edition records
# none, so the mapping is empty and an unrecorded scope is refused rather than
# invented.
_SERVING_SCOPE_TEMPLATE_DIGEST = "sha256:server-default-chat-template-undigested"
_SERVING_SCOPE_TEMPLATE_KWARGS = {"enable_thinking": False}
_SERVING_SCOPE_REALIZATION: dict[str, str] = {}
_SERVING_SCOPE_RUNTIME_VERSION: dict[str, str] = {}

MSI_PROFILE_ENV = "CC_MSI_WORKER_PROFILE"
MSI_UBUNTU_PROFILE_ID = "UBUNTU"
MSI_UBUNTU: dict[str, Any] = {}


def _select_msi_profile() -> None:
    if os.environ.get(MSI_PROFILE_ENV, ""):
        raise RuntimeError(
            "UNKNOWN_MSI_WORKER_PROFILE: this edition stores no MSI profile. "
            "Register the machine in fleet.json instead."
        )


_select_msi_profile()

# ---------------------------------------------------- experimental realizations ---
# Experimental realizations are opt-in and none is configured here.
EXPERIMENT_ENV = "CC_FABRIC_EXPERIMENT"
EXPERIMENT_EXP01 = "EXP-01"
X1_EXP01_27B_ALIAS = ""
X1_8B_B11160_REALIZATION_KEY = ""
X1_8B_B11160_RUNTIME_VERSION = ""
_EXPERIMENT_REALIZATIONS: dict[tuple[str, str], dict[str, Any]] = {}


def experiment_active() -> str | None:
    """The active experiment id, or None. Exact match only; never guessed."""
    return EXPERIMENT_EXP01 if os.environ.get(EXPERIMENT_ENV, "") == EXPERIMENT_EXP01 else None


def _baseline_worker(node_id: str) -> dict:
    return next(w for w in WORKERS if w.get("id") == node_id) \
        if node_id in {w.get("id") for w in WORKERS} else X1_LOCAL


def _experimental_realization(node_id: str, observed_model: str) -> dict:
    """The admitted experimental realization for (node, observed alias), or KeyError."""
    entry = _EXPERIMENT_REALIZATIONS.get((node_id, str(observed_model).casefold()))
    if entry is None or experiment_active() != entry["experiment"]:
        raise KeyError(f"no trusted realization for node {node_id!r} serving {observed_model!r}")
    return entry


def serving_scope_for(node_id: str, observed_model: str | None = None) -> dict:
    """The canonical, immutable 6-key serving scope of a trusted worker.

    Values for X1 and MSI are the exact identities already proven by the live
    R1-C declarations and the multi-model REFINE live proof. DESKTOP and MAC
    are deliberately NOT canonicalized here: their separate identity/evidence
    findings remain open, and no scope may be invented for them.

    observed_model (EXP-01): omitted, or equal to the trusted profile's own
    model, returns the baseline scope unchanged. Any other observed alias is
    admitted only as an explicit experimental realization while its experiment
    flag is set; otherwise KeyError (no trusted realization -> no offer).
    """
    if node_id not in _SERVING_SCOPE_REALIZATION:
        raise KeyError(f"no canonical serving scope for node {node_id!r}")
    worker = _baseline_worker(node_id)
    realization_key = _SERVING_SCOPE_REALIZATION[node_id]
    runtime_version = _SERVING_SCOPE_RUNTIME_VERSION[node_id]
    if observed_model is not None and \
            str(observed_model).casefold() != str(worker["model"]).casefold():
        entry = _experimental_realization(node_id, observed_model)
        realization_key, runtime_version = entry["realization_key"], entry["runtime_version"]
    scope = {
        "realization_key": realization_key,
        "backend": worker["backend"],                      # derived from the profile
        "runtime_version": runtime_version,
        "chat_template_digest": _SERVING_SCOPE_TEMPLATE_DIGEST,
        "fold_system_into_user": bool(worker["fold_system_into_user"]),
        "template_kwargs": dict(_SERVING_SCOPE_TEMPLATE_KWARGS),
    }
    return scope


def serving_scopes() -> dict:
    # {node_id: scope} for every canonicalized worker (fresh copies).
    return {nid: serving_scope_for(nid) for nid in sorted(_SERVING_SCOPE_REALIZATION)}


def trusted_endpoint_seam(node_id: str, observed_model: str | None = None) -> dict:
    """The dispatch seam pair: trusted request profile + canonical serving scope.

    Consumers (endpoint resolvers) must take BOTH from here so the scope can
    never drift from the profile that answers on the wire.

    observed_model (EXP-01): see serving_scope_for. For an admitted
    experimental realization the request profile names that realization's own
    served alias, so the wire model and the returned-model check agree.
    """
    worker = dict(_baseline_worker(node_id))
    scope = serving_scope_for(node_id, observed_model)
    if observed_model is not None and \
            str(observed_model).casefold() != str(worker["model"]).casefold():
        worker["model"] = _experimental_realization(node_id, observed_model)["model"]
    return {"worker": worker, "serving_scope": scope}


def _coherence():
    """Fail at import if the canonical scopes drift from their own profiles."""
    ids = {w.get("id") for w in WORKERS} | {"X1"}
    assert set(_SERVING_SCOPE_REALIZATION) <= ids, "serving scope for unknown node"
    for nid in _SERVING_SCOPE_REALIZATION:
        scope = serving_scope_for(nid)
        assert set(scope) == {"realization_key", "backend", "runtime_version",
                              "chat_template_digest", "fold_system_into_user",
                              "template_kwargs"}
        assert scope["backend"] in ("LLAMA_CPP_VULKAN", "LLAMA_CPP_CUDA", "MLX_DIRECT_METAL")
        assert scope["realization_key"].startswith("sha256:")
    for (nid, alias), entry in _EXPERIMENT_REALIZATIONS.items():
        assert nid in _SERVING_SCOPE_REALIZATION, "experimental realization for unknown node"
        assert alias == alias.casefold() == str(entry["model"]).casefold()
        assert alias != str(_baseline_worker(nid)["model"]).casefold(), "must not shadow the baseline"
        assert entry["realization_key"].startswith("sha256:")
        assert entry["realization_key"] != _SERVING_SCOPE_REALIZATION[nid]
    # R1.1: realization_key identifies ONE served realization and is unique across the
    # baseline and every experimental entry. runtime_version names the engine BUILD and
    # may be shared by distinct realizations served from the same llama.cpp build.
    keys = list(_SERVING_SCOPE_REALIZATION.values()) + \
        [e["realization_key"] for e in _EXPERIMENT_REALIZATIONS.values()]
    assert len(keys) == len(set(keys)), "realization_key must identify exactly one realization"


_coherence()

# Run-history root. CC_RUNS_DIR is the same explicit override honored by
# cc_config.RUNS_DIR and nation_config.runs_dir(): readers and the council
# writer must agree on one root, and deliberate isolated tests repoint ALL
# writers (including this one) away from production history. The default is
# the repo-root runs/ directory, derived from this file rather than hardcoded,
# so a relocated checkout still resolves its own history.
RUNS_DIR = Path(os.environ.get("CC_RUNS_DIR") or (Path(__file__).resolve().parent / "runs"))
RAW_FILENAMES = {
    "MSI": "raw-msi.json",
    "MAC": "raw-mac.json",
    "DESKTOP": "raw-desktop.json",
    "X1": "raw-x1.json",
}

DEFAULT_PROMPT = (
    "A MINISFORUM AI X1 Pro (AMD Ryzen AI 9 HX 370, Radeon 890M, 64 GB RAM, Windows 11) "
    "is being commissioned as both a standalone local-inference machine and the coordinator "
    "of a four-node lab. Existing workers: (1) MSI GP66 RTX 3080 Laptop 8 GB running CUDA "
    "llama.cpp, (2) a Mac on EXO/MLX/Metal, (3) a dedicated AI NATION Desktop lab node with RTX 3080 Ti 12 GB VRAM, 48 GB RAM @ 3200 MT/s, workload-dependent availability, "
    "running a heavily quantized 27B GGUF. The X1 currently has no discrete GPU; OCuLink is "
    "available later. Ethernet 2.5GbE is unplugged; the box is on Wi-Fi. Device Manager is "
    "clean. The 890M reports a 2 GB dedicated reservation but ~46 GB shared GPU memory.\n\n"
    "Question: what is the most practical first production role for the X1 over the next 30 "
    "days, which model-size class should it own itself, and which risks would actually break "
    "this lab if ignored? Be specific and technical. Do not give generic 'it depends' advice."
)

# ---------------------------------------------------------------------------


def _remaining(deadline, fallback=120):
    if deadline is None: return fallback
    remaining = deadline - time.monotonic()
    if remaining <= 0: raise TimeoutError("Task deadline reached")
    return min(fallback, remaining)


def _bounded_read(response, deadline, *, lines=False):
    """Bound each provider read by the remaining request deadline.

    HTTPResponse uses a buffered socket; read1 prevents a peer's slow drip
    from restarting the deadline while filling a large read buffer.
    """
    pending = b""
    while True:
        remaining = _remaining(deadline)
        sock = getattr(getattr(getattr(response, "fp", None), "raw", None), "_sock", None)
        if deadline is not None and sock is not None: sock.settimeout(remaining)
        chunk = response.read1(65536)
        _remaining(deadline)
        if not chunk:
            if pending: yield pending
            return
        if not lines:
            yield chunk
        else:
            pending += chunk
            while b"\n" in pending:
                line, pending = pending.split(b"\n", 1)
                yield line + b"\n"


# ------------------------------------------------ t1325u: credentialed providers ---
class WorkerCredentialUnavailable(RuntimeError):
    """The configured credential reference could not be read (value never echoed)."""


class ContextBudgetExceeded(ValueError):
    """Request does not fit the provider's qualified context budget; never retried."""


def _origin(url: str) -> tuple[str, str, int]:
    parts = urlsplit(str(url or ""))
    scheme = (parts.scheme or "").lower()
    return scheme, (parts.hostname or "").lower(), parts.port or (443 if scheme == "https" else 80)


def credentialed_profile(url: str) -> dict[str, Any] | None:
    """The active profile whose inference ORIGIN owns this URL and declares auth.

    Origin-bound: the credential is only ever attached to its own provider's
    scheme/host/port, never to another node, REINS or a redirect target."""
    target = _origin(url)
    for profile in list(WORKERS) + [X1_LOCAL] + list(FORWARD_PROFILES):
        if profile.get("auth") and _origin(profile.get("base")) == target:
            return profile
    return None


def _bearer(profile: dict[str, Any]) -> str:
    auth = profile.get("auth") or {}
    if auth.get("scheme") != "bearer":
        raise WorkerCredentialUnavailable("WORKER_CREDENTIAL_SCHEME_UNSUPPORTED")
    path = os.environ.get(str(auth.get("key_file_env") or "")) or auth.get("default_key_file")
    try:
        value = Path(str(path)).read_text(encoding="utf-8").strip()
    except (OSError, ValueError, TypeError):
        raise WorkerCredentialUnavailable("WORKER_CREDENTIAL_UNAVAILABLE") from None
    if not value or any(ch.isspace() for ch in value):
        raise WorkerCredentialUnavailable("WORKER_CREDENTIAL_INVALID")
    return "Bearer " + value


def provider_headers(url: str) -> tuple[dict[str, str], dict[str, Any] | None]:
    profile = credentialed_profile(url)
    if profile is None:
        return {}, None
    return {"Authorization": _bearer(profile)}, profile


_gates: dict[tuple, threading.BoundedSemaphore] = {}
_gates_lock = threading.Lock()


def _gate(profile: dict[str, Any]) -> threading.BoundedSemaphore:
    key = (profile.get("id"), _origin(profile.get("base")))
    with _gates_lock:
        gate = _gates.get(key)
        if gate is None:
            gate = _gates[key] = threading.BoundedSemaphore(max(1, int(profile.get("max_concurrency") or 1)))
        return gate


def estimate_prompt_tokens(messages: list[dict[str, Any]]) -> int:
    """Conservative FULL-HISTORY estimate: every message's UTF-8 bytes / 3
    (real tokenizers average more bytes per token) plus per-message framing."""
    total = 8
    for message in messages or []:
        content = message.get("content") if isinstance(message, dict) else message
        if not isinstance(content, str):
            content = json.dumps(content, ensure_ascii=False)
        total += -(-len(content.encode("utf-8")) // 3) + 8
    return total


def apply_context_budget(worker: dict[str, Any], body: dict[str, Any]) -> dict[str, Any]:
    context_tokens = worker.get("context_tokens")
    if not context_tokens:
        return body
    estimate = estimate_prompt_tokens(body.get("messages") or [])
    cap = min(int(body.get("max_tokens") or worker.get("max_tokens") or 512),
              int(worker.get("max_output_tokens") or context_tokens))
    room = int(context_tokens) - estimate
    if room < int(worker.get("min_output_tokens") or 1):
        raise ContextBudgetExceeded(
            f"CONTEXT_BUDGET_EXCEEDED: prompt~{estimate} tokens leaves {room} of {context_tokens}")
    body["max_tokens"] = max(1, min(cap, room))
    return body


from urllib.request import HTTPRedirectHandler as _HTTPRedirectHandler  # noqa: E402


class _NoRedirectCredentialed(_HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class _GatedResponse:
    def __init__(self, response, release):
        self._response, self._release = response, release

    def __enter__(self):
        return self._response

    def __exit__(self, *exc):
        try:
            self._response.close()
        finally:
            self._release()
        return False


def _provider_urlopen(request: Request, timeout: float):
    """urlopen for provider requests: credentialed origins get their bearer
    header, no redirects, no env proxies and the single-generation gate."""
    extra, profile = provider_headers(request.full_url)
    if profile is None:
        return urlopen(request, timeout=timeout)
    from urllib.request import build_opener, ProxyHandler
    for name, value in extra.items():
        request.add_header(name, value)
    gate = _gate(profile)
    if not gate.acquire(timeout=max(0.0, float(timeout))):
        raise TimeoutError("LOCAL_GENERATION_GATE_TIMEOUT")
    try:
        response = build_opener(ProxyHandler({}), _NoRedirectCredentialed()).open(request, timeout=timeout)
    except BaseException:
        gate.release()
        raise
    return _GatedResponse(response, gate.release)


def _http(method: str, url: str, timeout: float, body: dict | None = None, *, deadline=None, response_limit_bytes=None, refuse_redirects=False) -> tuple[int, Any, float]:
    """Provider HTTP. Uncredentialed origins: unchanged single call. Credentialed
    origins: origin-bound bearer, redirects refused, POSTs serialized through the
    provider's generation gate, HTTP 429 retried with bounded exponential backoff
    inside the caller's timeout. Any other status (including the provider's
    context-budget 404) is returned unchanged and never retried."""
    try:
        extra, profile = provider_headers(url)
    except WorkerCredentialUnavailable as exc:
        return 0, {"error": str(exc)}, 0.0
    if profile is None:
        return _http_once(method, url, timeout, body, deadline=deadline,
                          response_limit_bytes=response_limit_bytes, refuse_redirects=refuse_redirects)
    gated = method.upper() == "POST"
    policy = profile.get("retry_429") or {}
    attempts = max(1, int(policy.get("attempts") or 1))
    started = time.perf_counter()
    status, payload, ms = 0, {"error": "not attempted"}, 0.0

    def left() -> float:
        try:
            return _remaining(deadline, timeout) - (time.perf_counter() - started)
        except TimeoutError:
            return 0.0

    for attempt in range(attempts):
        budget = left()
        if budget <= 0:
            break
        gate = _gate(profile) if gated else None
        if gate is not None and not gate.acquire(timeout=budget):
            return 429, {"error": "LOCAL_GENERATION_GATE_TIMEOUT"}, (time.perf_counter() - started) * 1000.0
        try:
            status, payload, ms = _http_once(method, url, budget, body, deadline=deadline,
                                             response_limit_bytes=response_limit_bytes,
                                             refuse_redirects=True, extra_headers=extra)
        finally:
            if gate is not None:
                gate.release()
        if status != 429 or attempt == attempts - 1:
            break
        delay = min(float(policy.get("max_s") or 8.0), float(policy.get("base_s") or 1.0) * (2 ** attempt))
        if delay >= left():
            break
        time.sleep(delay)
    return status, payload, ms


def _http_once(method: str, url: str, timeout: float, body: dict | None = None, *, deadline=None, response_limit_bytes=None, refuse_redirects=False, extra_headers=None) -> tuple[int, Any, float]:
    data = None
    headers = {"Accept": "application/json", "User-Agent": "x1-coordinator/0.2"}
    headers.update(extra_headers or {})
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = Request(url, data=data, headers=headers, method=method)
    t0 = time.perf_counter()
    opener = urlopen
    if refuse_redirects:
        from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler
        class NoRedirect(HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                return None
        opener = build_opener(ProxyHandler({}), NoRedirect()).open
    def read_response(resp):
        if response_limit_bytes is None:
            return b"".join(_bounded_read(resp, deadline)) if deadline else resp.read()
        chunks = []; size = 0
        for chunk in _bounded_read(resp, deadline):
            size += len(chunk)
            if size > response_limit_bytes:
                raise OSError("provider response exceeds byte bound")
            chunks.append(chunk)
        return b"".join(chunks)
    try:
        with opener(req, timeout=_remaining(deadline, timeout)) as resp:
            raw = read_response(resp)
            elapsed = (time.perf_counter() - t0) * 1000.0
            parsed: Any
            try:
                parsed = json.loads(raw.decode("utf-8", errors="replace"))
            except json.JSONDecodeError:
                parsed = raw.decode("utf-8", errors="replace")
            return int(resp.status), parsed, elapsed
    except HTTPError as e:
        elapsed = (time.perf_counter() - t0) * 1000.0
        try:
            raw = read_response(e) if e.fp else b""
        except OSError as read_error:
            return 0, {"error": str(read_error)}, elapsed
        text = raw.decode("utf-8", errors="replace")
        try:
            parsed = json.loads(text) if text else {"error": str(e)}
        except json.JSONDecodeError:
            parsed = text or str(e)
        return int(e.code), parsed, elapsed
    except (URLError, TimeoutError, OSError) as e:
        elapsed = (time.perf_counter() - t0) * 1000.0
        return 0, {"error": str(e)}, elapsed


def check_worker(worker: dict[str, Any]) -> dict[str, Any]:
    timeout = float(worker.get("health_timeout_s") or min(8, worker.get("timeout_s", 30)))
    status, payload, ms = _http("GET", worker["health"], timeout=timeout)
    ok = 200 <= status < 300
    return {
        "id": worker["id"],
        "name": worker["name"],
        "role": worker["role"],
        "backend": worker.get("backend"),
        "base": worker["base"],
        "availability": "AVAILABLE" if ok else "UNAVAILABLE",
        "http_status": status,
        "latency_ms": round(ms, 1),
        "health_payload": payload if not isinstance(payload, str) else payload[:500],
    }


def build_chat_body(worker: dict[str, Any], user_text: str, system: str | None = None) -> dict[str, Any]:
    """Assemble an OpenAI-compatible body using this worker's request profile."""
    sys_text = system or worker["system"]
    if worker.get("fold_system_into_user"):
        messages = [{"role": "user", "content": sys_text + "\n\n" + user_text}]
    else:
        messages = [
            {"role": "system", "content": sys_text},
            {"role": "user", "content": user_text},
        ]
    body: dict[str, Any] = {
        "model": worker.get("model") or "default",
        "messages": messages,
        "temperature": 0.3,
        "max_tokens": worker.get("max_tokens", 700),
        "stream": False,
    }
    # Prefer enable_thinking false on workers that opt in (Qwen + Mac lab-brain).
    if worker.get("send_thinking_kwargs"):
        body["chat_template_kwargs"] = {"enable_thinking": False}
    if worker.get("extra_body"):
        body.update(worker["extra_body"])
    return apply_context_budget(worker, body)


def build_stream_chat_body(
        worker: dict[str, Any], user_text: str, system: str | None = None) -> dict[str, Any]:
    """The normal request profile with real provider streaming enabled."""
    body = build_chat_body(worker, user_text, system)
    body["stream"] = True
    body["stream_options"] = {"include_usage": True}
    return body


@require_external_admission_lease
@guarded(lambda worker, *a, **k: worker.get('id'), 'INFERENCE', completion=lambda result: bool(result.get('http_status')))
def chat(worker: dict[str, Any], user_text: str, system: str | None = None) -> dict[str, Any]:
    """POST /chat/completions. Returns status/payload/latency — no extraction."""
    url = worker["base"].rstrip("/") + "/chat/completions"
    body = build_chat_body(worker, user_text, system)
    kwargs = {"deadline": worker["request_deadline"]} if worker.get("request_deadline") else {}
    if worker.get("response_limit_bytes") is not None:
        kwargs.update(response_limit_bytes=worker["response_limit_bytes"], refuse_redirects=worker.get("refuse_redirects", False))
    # Authoritative freshness guarantee: after every lease/reservation/policy/
    # Claim.dispatch step, immediately before transport.
    require_transport_freshness(worker)
    status, payload, ms = _http("POST", url, timeout=worker.get("timeout_s", 120), body=body, **kwargs)
    return {
        "id": worker["id"],
        "http_status": status,
        "latency_ms": round(ms, 1),
        "payload": payload,
        "request_keys": sorted(body.keys()),
        "sent_thinking_kwargs": "chat_template_kwargs" in body,
        "folded_system": bool(worker.get("fold_system_into_user")),
    }


@require_external_admission_lease
@guarded_inference
def query_worker(worker: dict[str, Any], user_text: str, system: str | None = None) -> tuple[dict[str, Any], Any]:
    raw = chat(worker, user_text, system)
    status = int(raw["http_status"] or 0)
    # HTTP 4xx/5xx means the node answered; only a failed transport is unavailable.
    available = status != 0
    report = normalize_response(
        worker,
        available=available,
        http_status=status,
        latency_ms=raw["latency_ms"],
        payload=raw["payload"],
    )
    report["sent_thinking_kwargs"] = raw["sent_thinking_kwargs"]
    report["folded_system"] = raw["folded_system"]
    return report, raw["payload"]


def _stream_payload(
        *, model: str | None, content: str, reasoning: str,
        finish_reason: str | None, usage: Any, timings: Any) -> dict[str, Any]:
    message: dict[str, Any] = {"role": "assistant", "content": content}
    if reasoning:
        message["reasoning_content"] = reasoning
    payload: dict[str, Any] = {
        "model": model,
        "choices": [{"index": 0, "finish_reason": finish_reason, "message": message}],
    }
    if usage is not None:
        payload["usage"] = usage
    if timings is not None:
        payload["timings"] = timings
    return payload


@require_external_admission_lease
@guarded_inference
def query_worker_stream(
        worker: dict[str, Any], user_text: str, system: str | None = None,
        on_chunk=None) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """Consume an OpenAI-compatible SSE stream and reconstruct the final response.

    If the provider returns a completed JSON response despite ``stream=true``, it
    is normalized as an honest completed-response fallback and no chunks are
    emitted. A failure before any model delta retries through the existing
    non-streaming path. Once any model delta arrives, failure is INTERRUPTED and
    the partial provider output is retained; it is never marked complete.
    """
    body = build_stream_chat_body(worker, user_text, system)
    url = worker["base"].rstrip("/") + "/chat/completions"
    data = json.dumps(body).encode("utf-8")
    request = Request(
        url, data=data,
        headers={"Accept": "text/event-stream", "Content-Type": "application/json",
                 "User-Agent": "x1-coordinator/0.3"},
        method="POST",
    )
    started_wall = datetime.now(timezone.utc)
    started = time.perf_counter()
    events: list[Any] = []
    content_parts: list[str] = []
    reasoning_parts: list[str] = []
    emitted_chunks = 0
    first_token_at: str | None = None
    first_token_ms: float | None = None
    finish_reason: str | None = None
    usage: Any = None
    timings: Any = None
    returned_model: str | None = None
    http_status = 0
    callback_errors: list[str] = []

    def meta(*, supported: bool, completed: bool, fallback: bool,
             error: str | None = None) -> dict[str, Any]:
        total_ms = round((time.perf_counter() - started) * 1000, 1)
        usage_dict = usage if isinstance(usage, dict) else {}
        return {
            "request_start": started_wall.isoformat(),
            "first_token_at": first_token_at,
            "time_to_first_token_ms": first_token_ms,
            "ttft_ms": first_token_ms,
            "stream_duration_ms": (round(total_ms - first_token_ms, 1)
                                   if first_token_ms is not None else None),
            "total_latency_ms": total_ms,
            "streamed_chunk_count": emitted_chunks,
            "provider_event_count": len(events),
            "finish_reason": finish_reason,
            "prompt_tokens": usage_dict.get("prompt_tokens"),
            "final_output_tokens": usage_dict.get("completion_tokens"),
            "total_tokens": usage_dict.get("total_tokens"),
            "usage": usage,
            "timings": timings,
            "streaming_supported": supported,
            "stream_completed": completed,
            "fallback_used": fallback,
            "stream_error": error,
            "callback_errors": callback_errors,
        }

    try:
        # Authoritative freshness guarantee: after every lease/reservation/
        # policy/Claim.dispatch step, immediately before transport.
        require_transport_freshness(worker)
        with _provider_urlopen(request, timeout=_remaining(worker.get("request_deadline"), worker.get("timeout_s", 120))) as response:
            http_status = int(getattr(response, "status", 200) or 200)
            content_type = str(response.headers.get("Content-Type", "")).lower()
            if "text/event-stream" not in content_type:
                raw_bytes = b"".join(_bounded_read(response, worker["request_deadline"])) if worker.get("request_deadline") else response.read()
                completed_payload = json.loads(raw_bytes.decode("utf-8", errors="replace"))
                choices = completed_payload.get("choices") or []
                finish_reason = (choices[0].get("finish_reason") if choices else None)
                usage = completed_payload.get("usage")
                timings = completed_payload.get("timings")
                returned_model = completed_payload.get("model")
                report = normalize_response(
                    worker, available=True, http_status=http_status,
                    latency_ms=(time.perf_counter() - started) * 1000,
                    payload=completed_payload)
                fallback_meta = meta(supported=False, completed=bool(report.get("ok")),
                                     fallback=True)
                return report, {
                    "stream": False, "fallback_completed_response": completed_payload,
                    "request_payload": body,
                }, fallback_meta

            for raw_line in (_bounded_read(response, worker["request_deadline"], lines=True) if worker.get("request_deadline") else response):
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line or line.startswith(":"):
                    continue
                if not line.startswith("data:"):
                    raise ValueError("malformed streaming chunk: missing data prefix")
                encoded = line[5:].strip()
                if encoded == "[DONE]":
                    break
                try:
                    event = json.loads(encoded)
                except json.JSONDecodeError as exc:
                    raise ValueError("malformed streaming chunk: invalid JSON") from exc
                events.append(event)
                if isinstance(event, dict) and event.get("error"):
                    raise RuntimeError(f"provider stream error: {event.get('error')}")
                returned_model = event.get("model") or returned_model
                usage = event.get("usage") or usage
                timings = event.get("timings") or timings
                choices = event.get("choices") or []
                if not choices:
                    continue
                choice = choices[0] or {}
                finish_reason = choice.get("finish_reason") or finish_reason
                delta = choice.get("delta") or {}
                content = delta.get("content") or ""
                reasoning = delta.get("reasoning_content") or delta.get("reasoning") or ""
                if reasoning:
                    reasoning_chunk = str(reasoning)
                    reasoning_parts.append(reasoning_chunk)
                else:
                    reasoning_chunk = ""
                if content:
                    content_parts.append(str(content))
                # EXO/Gemma's established completed-response contract places the
                # useful CRITIQUE answer in reasoning_content. Stream that field
                # for MAC only. QUALITY's MAC stage is deliberately non-streamed,
                # so private pipeline material still cannot reach the UI.
                visible_chunks = []
                if worker.get("id") == "MAC" and reasoning_chunk:
                    visible_chunks.append(reasoning_chunk)
                if content:
                    visible_chunks.append(str(content))
                for chunk in visible_chunks:
                    if first_token_ms is None:
                        first_token_ms = round((time.perf_counter() - started) * 1000, 1)
                        first_token_at = datetime.now(timezone.utc).isoformat()
                    emitted_chunks += 1
                    if on_chunk is not None:
                        try:
                            on_chunk(chunk)
                        except Exception as exc:  # presentation must not abort inference
                            callback_errors.append(f"{type(exc).__name__}: {exc}")

        if finish_reason is None:
            raise RuntimeError("provider stream ended without finish_reason")
        assembled = _stream_payload(
            model=returned_model, content="".join(content_parts),
            reasoning="".join(reasoning_parts), finish_reason=finish_reason,
            usage=usage, timings=timings)
        elapsed_ms = (time.perf_counter() - started) * 1000
        report = normalize_response(
            worker, available=True, http_status=http_status,
            latency_ms=elapsed_ms, payload=assembled)
        complete_meta = meta(supported=True, completed=bool(report.get("ok")), fallback=False)
        return report, {
            "stream": True, "events": events, "assembled_provider_response": assembled,
            "request_payload": body,
        }, complete_meta
    except Exception as exc:
        any_model_delta = bool(content_parts or reasoning_parts)
        if not any_model_delta and worker.get("no_stream_retry"):
            raise  # the warm task executor owns the one allowed alternate
        if not any_model_delta:
            report, raw = query_worker(worker, user_text, system=system)
            finish_reason = report.get("finish_reason")
            if isinstance(raw, dict):
                usage = raw.get("usage")
                timings = raw.get("timings")
                returned_model = raw.get("model")
            fallback_meta = meta(
                supported=False, completed=bool(report.get("ok")), fallback=True,
                error=f"{type(exc).__name__}: {exc}")
            return report, {
                "stream": False, "stream_attempt_events": events,
                "fallback_completed_response": raw, "request_payload": body,
                "stream_error": fallback_meta["stream_error"],
            }, fallback_meta

        partial = _stream_payload(
            model=returned_model, content="".join(content_parts),
            reasoning="".join(reasoning_parts), finish_reason=None,
            usage=usage, timings=timings)
        report = normalize_response(
            worker, available=True, http_status=http_status,
            latency_ms=(time.perf_counter() - started) * 1000, payload=partial)
        report["ok"] = False
        report["possibly_truncated"] = True
        report["finish_reason"] = None
        report.setdefault("warnings", []).append("STREAM_INTERRUPTED")
        interrupted_meta = meta(
            supported=True, completed=False, fallback=False,
            error=f"{type(exc).__name__}: {exc}")
        return report, {
            "stream": True, "events": events, "assembled_partial_response": partial,
            "request_payload": body, "stream_error": interrupted_meta["stream_error"],
        }, interrupted_meta


def md_escape(text: str) -> str:
    return text.replace("\r\n", "\n").strip()


def build_synthesis_prompt(
    user_prompt: str,
    reports: list[dict[str, Any]],
    availability: list[dict[str, Any]],
) -> str:
    lines = [
        "Original task:",
        user_prompt,
        "",
        facts_as_text(),
        "",
        "INDEPENDENT MODEL REPORTS",
        "These are analyses and opinions from specialist models. They may contain mistakes.",
        "Verified facts above are authoritative. Consensus among workers does not override them.",
        "Do not count repeated hallucinations as agreement.",
        "If TRUNCATED is YES, treat that worker's conclusions as incomplete.",
        "",
        "Worker availability:",
    ]
    for a in availability:
        lines.append(
            f"- {a['id']} ({a['role']}, {a.get('backend', '?')}): "
            f"{a['availability']} ({a['latency_ms']} ms)"
        )
    lines.append("")
    for r in reports:
        lines.append("")
        lines.append(format_report_for_synthesis(r))
    lines.append("")
    lines.append(
        "Synthesize using the rules in your system instruction. "
        "Call out fact conflicts explicitly. Preserve genuine disagreements. "
        "Do not treat majority agreement as verification."
    )
    return "\n".join(lines)


def _json_dump(path: Path, obj: Any) -> None:
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False, default=str), encoding="utf-8")


def write_run_markdown(
    path: Path,
    *,
    stamp: str,
    started: datetime,
    elapsed_s: float,
    parallel_ms: float,
    live: list[dict[str, Any]],
    prompt: str,
    availability_all: list[dict[str, Any]],
    reports: list[dict[str, Any]],
    synthesis: dict[str, Any],
) -> None:
    all_conflicts: list[tuple[str, str]] = []
    truncated: list[str] = []
    warning_rows: list[str] = []
    for r in reports + [synthesis]:
        wid = r.get("worker") or r.get("id") or "?"
        warns = r.get("warnings") or []
        if warns:
            warning_rows.append(f"- **{wid}**: {', '.join(warns)}")
        if r.get("possibly_truncated"):
            truncated.append(str(wid))
        for note in r.get("fact_conflicts") or []:
            all_conflicts.append((str(wid), note))

    parts = [
        f"# Four-model coordinator run {stamp}",
        "",
        f"- started: {started.isoformat()}",
        f"- utc: {datetime.now(timezone.utc).isoformat()}",
        f"- total_elapsed_s: {elapsed_s:.1f}",
        f"- parallel_first_pass_ms: {parallel_ms:.1f}",
        f"- live_workers: {', '.join(w['id'] for w in live) or '(none)'}",
        f"- normalization: backend-neutral reports; X1 did not see raw provider JSON",
        "",
        "## Prompt",
        "",
        md_escape(prompt),
        "",
        "## Availability",
        "",
    ]
    for a in availability_all:
        parts.append(
            f"- **{a['id']}** `{a['role']}` `{a.get('backend', '')}` {a['availability']}  "
            f"http={a['http_status']}  {a['latency_ms']} ms  `{a['base']}`"
        )

    parts += ["", "## Quality flags", ""]
    parts.extend(warning_rows or ["- (none)"])

    parts += ["", "## Truncation notices", ""]
    if truncated:
        for wid in truncated:
            parts.append(f"- **{wid}**: possibly_truncated=YES (do not treat its conclusions as complete)")
    else:
        parts.append("- (none)")

    parts += ["", "## Fact conflicts (coordinator heuristic vs verified lab facts)", ""]
    if all_conflicts:
        for wid, note in all_conflicts:
            parts.append(f"- **{wid}**: {note}")
    else:
        parts.append("- (none detected by pattern check; X1 may still flag others)")

    parts += ["", "## Independent reports (normalized)", ""]
    for r in reports:
        parts += [
            f"### {r.get('worker')} — {r.get('role')}",
            "",
            f"- available: {r.get('available')}",
            f"- backend: `{r.get('backend')}`",
            f"- model: `{r.get('model')}`",
            f"- returned_model: `{r.get('returned_model')}`",
            f"- ok: {r.get('ok')}",
            f"- http_status: {r.get('http_status')}",
            f"- latency_ms: {r.get('latency_ms')}",
            f"- finish_reason: {r.get('finish_reason')}",
            f"- possibly_truncated: {r.get('possibly_truncated')}",
            f"- answer_source: {r.get('answer_source')}",
            f"- raw_content_length: {r.get('raw_content_length')}",
            f"- raw_reasoning_length: {r.get('raw_reasoning_length')}",
            f"- warnings: {', '.join(r.get('warnings') or []) or '(none)'}",
            f"- fact_conflicts: {'; '.join(r.get('fact_conflicts') or []) or '(none)'}",
            "",
            "REPORT:",
            "",
            md_escape(r.get("answer") or "(no useful answer)"),
            "",
        ]

    parts += [
        f"## {synthesis.get('worker') or 'UNKNOWN'} synthesis",
        "",
        f"- available: {synthesis.get('available')}",
        f"- backend: `{synthesis.get('backend')}`",
        f"- model: `{synthesis.get('model')}`",
        f"- ok: {synthesis.get('ok')}",
        f"- http_status: {synthesis.get('http_status')}",
        f"- latency_ms: {synthesis.get('latency_ms')}",
        f"- finish_reason: {synthesis.get('finish_reason')}",
        f"- possibly_truncated: {synthesis.get('possibly_truncated')}",
        f"- answer_source: {synthesis.get('answer_source')}",
        f"- warnings: {', '.join(synthesis.get('warnings') or []) or '(none)'}",
        "",
        md_escape(synthesis.get("answer") or ""),
        "",
        "## Disagreements",
        "",
        "Workers did not see each other. Coordinator heuristics flag fact conflicts "
        "against verified measurements; they do not vote. Genuine disagreements among "
        "analyses should be preserved in the X1 synthesis above. Unavailable workers "
        "are not treated as votes.",
        "",
        "## Notes",
        "",
        "- Workers never saw each other's answers on the first pass.",
        "- An UNAVAILABLE worker does not fail the whole run.",
        "- Verified lab facts outrank model consensus.",
        "- No autostart, tools, RAG, or agent framework involved.",
        "",
    ]
    path.write_text("\n".join(parts), encoding="utf-8")


def run(prompt: str, only: str | None = None, no_synth: bool = False, *,
        warm_workers=None, warm_finalizer=None, before_query=None, on_report=None) -> Path:
    RUNS_DIR.mkdir(parents=True, exist_ok=True)
    started = datetime.now().astimezone()
    t_all = time.perf_counter()

    workers = warm_workers if warm_workers is not None else [w for w in WORKERS if only is None or w["id"].upper() == only.upper()]
    finalizer = warm_finalizer if warm_workers is not None else X1_LOCAL
    def council_query(worker, text, system=None, capability="general"):
        try:
            if before_query: before_query(worker)
            with external_scope(worker, capability=capability):
                return query_worker(worker, text, system=system)
        except Exception as exc:
            payload = {"error": f"{type(exc).__name__}: {exc}"}
            return normalize_response(worker, available=False, http_status=0,
                                      latency_ms=0, payload=payload), payload
    if only and not workers:
        raise SystemExit(f"unknown worker id {only!r}; known: {[w['id'] for w in WORKERS]}")

    availability = [check_worker(w) for w in workers]
    x1_avail = check_worker(finalizer) if finalizer else {"id":"FINALIZER", "role":"SYNTHESIS", "base":"",
                                                        "availability":"UNAVAILABLE", "http_status":0, "latency_ms":0}
    availability_all = availability + [x1_avail]

    live: list[dict[str, Any]] = []
    for w, a in zip(workers, availability):
        if a["availability"] == "AVAILABLE":
            live.append(w)

    reports: list[dict[str, Any]] = []
    raw_payloads: dict[str, Any] = {}
    parallel_ms = 0.0

    if live:
        t_par = time.perf_counter()
        with ThreadPoolExecutor(max_workers=len(live)) as pool:
            futs = {pool.submit(council_query, w, prompt): w["id"] for w in live}
            for fut in as_completed(futs):
                report, payload = fut.result()
                reports.append(report)
                if on_report: on_report(report, "primary")
                raw_payloads[report["worker"]] = payload
        parallel_ms = (time.perf_counter() - t_par) * 1000.0

    for w, a in zip(workers, availability):
        if a["availability"] == "UNAVAILABLE":
            report = normalize_response(
                w,
                available=False,
                http_status=a["http_status"],
                latency_ms=a["latency_ms"],
                payload=a.get("health_payload"),
            )
            reports.append(report)
            raw_payloads[w["id"]] = a.get("health_payload")

    order = {w["id"]: i for i, w in enumerate(WORKERS)}
    reports.sort(key=lambda r: order.get(r.get("worker"), 99))

    synthesis: dict[str, Any]
    synth_raw: Any = None
    skip_synth = no_synth or bool(only)
    if skip_synth:
        synthesis = normalize_response(
            X1_LOCAL,
            available=False,
            http_status=0,
            latency_ms=0,
            payload={"error": "Synthesis skipped (--only / --no-synth)."},
        )
        synthesis["answer"] = "Synthesis skipped (--only / --no-synth)."
        synth_raw = {"skipped": True, "reason": "only/no-synth"}
    elif x1_avail["availability"] == "AVAILABLE":
        synth_prompt = build_synthesis_prompt(prompt, reports, availability_all)
        synthesis, synth_raw = council_query(finalizer, synth_prompt, system=X1_LOCAL["system"], capability="synthesis")
    else:
        synthesis = normalize_response(
            X1_LOCAL,
            available=False,
            http_status=x1_avail["http_status"],
            latency_ms=x1_avail["latency_ms"],
            payload=x1_avail.get("health_payload"),
        )
        synthesis["answer"] = (
            "X1 local model UNAVAILABLE — start <local-path>\\scripts\\start-worker.cmd"
        )
        synth_raw = x1_avail.get("health_payload")

    raw_payloads["X1" if warm_workers is None else "SYNTHESIS"] = synth_raw
    if on_report: on_report(synthesis, "synthesis")

    elapsed_s = time.perf_counter() - t_all
    stamp = started.strftime("%Y%m%d-%H%M%S")
    run_dir = RUNS_DIR / stamp
    run_dir.mkdir(parents=True, exist_ok=True)

    write_run_markdown(
        run_dir / "run.md",
        stamp=stamp,
        started=started,
        elapsed_s=elapsed_s,
        parallel_ms=parallel_ms,
        live=live,
        prompt=prompt,
        availability_all=availability_all,
        reports=reports,
        synthesis=synthesis,
    )

    normalized_doc = {
        "stamp": stamp,
        "started": started.isoformat(),
        "elapsed_s": round(elapsed_s, 1),
        "parallel_first_pass_ms": round(parallel_ms, 1),
        "prompt": prompt,
        "availability": availability_all,
        "verified_lab_facts": VERIFIED_LAB_FACTS,
        "workers": reports,
        "synthesis": synthesis,
    }
    _json_dump(run_dir / "normalized.json", normalized_doc)
    if warm_workers is not None:
        _json_dump(run_dir / "raw-synthesis.json", synth_raw)
    for wid, fname in RAW_FILENAMES.items():
        if only and wid not in {only.upper(), "X1"}:
            continue
        _json_dump(run_dir / fname, raw_payloads.get(wid, {"missing": True}))

    return run_dir / "run.md"


def synth_from_run(run_dir: Path) -> Path:
    """Rebuild X1 synthesis from a saved normalized.json without calling workers."""
    run_dir = run_dir.resolve()
    norm_path = run_dir / "normalized.json"
    if not norm_path.is_file():
        raise SystemExit(f"no normalized.json in {run_dir}")
    doc = json.loads(norm_path.read_text(encoding="utf-8"))
    prompt = doc.get("prompt") or DEFAULT_PROMPT
    reports = doc.get("workers") or []
    availability_all = doc.get("availability") or []
    live_ids = [
        a["id"]
        for a in availability_all
        if a.get("availability") == "AVAILABLE" and a.get("id") != "X1"
    ]
    live = [w for w in WORKERS if w["id"] in live_ids]

    x1_avail = check_worker(finalizer) if finalizer else {"availability":"UNAVAILABLE", "http_status":0, "latency_ms":0}
    availability_all = [a for a in availability_all if a.get("id") != "X1"] + [x1_avail]
    if x1_avail["availability"] != "AVAILABLE":
        raise SystemExit("X1 local model UNAVAILABLE — start <local-path>\\scripts\\start-worker.cmd")

    synthesis, synth_raw = query_worker(
        X1_LOCAL, build_synthesis_prompt(prompt, reports, availability_all), system=X1_LOCAL["system"]
    )
    doc["synthesis"] = synthesis
    doc["availability"] = availability_all
    _json_dump(norm_path, doc)
    _json_dump(run_dir / RAW_FILENAMES["X1"], synth_raw)

    started_s = doc.get("started") or datetime.now().astimezone().isoformat()
    try:
        started = datetime.fromisoformat(started_s)
    except ValueError:
        started = datetime.now().astimezone()
    write_run_markdown(
        run_dir / "run.md",
        stamp=doc.get("stamp") or run_dir.name,
        started=started,
        elapsed_s=float(doc.get("elapsed_s") or 0),
        parallel_ms=float(doc.get("parallel_first_pass_ms") or 0),
        live=live,
        prompt=prompt,
        availability_all=availability_all,
        reports=reports,
        synthesis=synthesis,
    )
    return run_dir / "run.md"


def check_only() -> int:
    print("Node check")
    worst = 0
    for w in WORKERS + [X1_LOCAL]:
        a = check_worker(w)
        print(
            f"  {a['id']:8} {a['availability']:13} http={a['http_status']:<3} "
            f"{a['latency_ms']:7.1f} ms  {a.get('backend', ''):18} {a['base']}"
        )
        if a["availability"] != "AVAILABLE":
            worst = 1
    return worst


def main() -> int:
    parser = argparse.ArgumentParser(description="X1 multi-worker coordinator PoC")
    parser.add_argument("--check", action="store_true", help="availability only")
    parser.add_argument("--prompt", default=DEFAULT_PROMPT, help="user prompt for the four-model test")
    parser.add_argument("--prompt-file", help="read prompt from a UTF-8 file")
    parser.add_argument("--only", help="run a single specialist (e.g. MAC); skips X1 synthesis")
    parser.add_argument("--no-synth", action="store_true", help="skip X1 synthesis")
    parser.add_argument(
        "--synth-from",
        help="re-run X1 synthesis only from a saved run directory (does not call specialist workers)",
    )
    args = parser.parse_args()
    if args.check:
        return check_only()
    if args.synth_from:
        path = synth_from_run(Path(args.synth_from))
        print(f"Wrote {path}")
        print(path.read_text(encoding="utf-8"))
        return 0
    prompt = Path(args.prompt_file).read_text(encoding="utf-8") if args.prompt_file else args.prompt
    path = run(prompt, only=args.only, no_synth=args.no_synth)
    print(f"Wrote {path}")
    print(path.read_text(encoding="utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
