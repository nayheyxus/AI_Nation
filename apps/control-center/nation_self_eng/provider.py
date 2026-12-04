"""Local-first completion providers with bounded I/O and schema checks."""
from __future__ import annotations

from node_reservation import guarded_endpoint

import json
import os
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field

from nation_self_eng import model_provenance

MAX_TIMEOUT_S = 60.0
DEFAULT_TIMEOUT_S = 30.0
MAX_BODY_BYTES = 1_048_576
READ_CHUNK = 16384


class ProviderError(Exception):
    """Typed local-provider failure. Never used as Doctor/Engineer authority."""

    def __init__(self, code, detail=""):
        super().__init__(code if not detail else f"{code}: {detail}")
        self.code = code
        self.detail = detail


@dataclass
class ProviderResult:
    text: str
    model: str
    base_url: str
    kind: str
    usage: dict = field(default_factory=dict)
    error: str | None = None
    error_code: str | None = None


class CompletionProvider:
    kind = "base"

    def complete(self, messages, *, temperature=0, max_tokens=512) -> ProviderResult:
        raise NotImplementedError


class ScriptedProvider(CompletionProvider):
    kind = "scripted"

    def __init__(self, text, model="scripted"):
        self.text = text
        self.model = model

    def complete(self, messages, *, temperature=0, max_tokens=512) -> ProviderResult:
        return ProviderResult(text=self.text, model=self.model, base_url="scripted://", kind=self.kind)


def _bounded_timeout(timeout_s):
    if timeout_s is None:
        return DEFAULT_TIMEOUT_S
    try:
        value = float(timeout_s)
    except (TypeError, ValueError) as exc:
        raise ProviderError("INVALID_TIMEOUT") from exc
    if value <= 0 or value > MAX_TIMEOUT_S:
        raise ProviderError("TIMEOUT_EXCEEDS_MAXIMUM", str(timeout_s))
    return value


def _header_map(response):
    headers = getattr(response, "headers", None)
    if headers is None:
        return {}
    try:
        return {str(k).lower(): str(v) for k, v in headers.items()}
    except Exception:
        return {}


def _read_bounded(response):
    headers = _header_map(response)
    length = headers.get("content-length")
    if length is not None and length != "":
        try:
            declared = int(length)
        except ValueError as exc:
            raise ProviderError("INVALID_CONTENT_LENGTH", length) from exc
        if declared < 0 or declared > MAX_BODY_BYTES:
            raise ProviderError("BODY_TOO_LARGE", length)
    chunks = []
    total = 0
    while True:
        chunk = response.read(READ_CHUNK)
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_BODY_BYTES:
            raise ProviderError("BODY_TOO_LARGE", str(total))
        chunks.append(chunk)
    return b"".join(chunks)


def _extract_text(payload):
    if payload is None or isinstance(payload, (list, tuple, str, int, float, bool)):
        raise ProviderError("INVALID_JSON_SHAPE", type(payload).__name__)
    if not isinstance(payload, dict):
        raise ProviderError("INVALID_JSON_SHAPE", type(payload).__name__)
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        raise ProviderError("INVALID_CHOICES")
    first = choices[0]
    if not isinstance(first, dict):
        raise ProviderError("INVALID_CHOICES")
    message = first.get("message")
    if not isinstance(message, dict):
        raise ProviderError("INVALID_MESSAGE")
    text = message.get("content")
    if text is None:
        text = message.get("reasoning_content")
    if not isinstance(text, str):
        raise ProviderError("MISSING_CONTENT")
    usage = payload.get("usage") if isinstance(payload.get("usage"), dict) else {}
    model = payload.get("model")
    return text, usage, model if isinstance(model, str) else None


class LocalOpenAIProvider(CompletionProvider):
    kind = "local_openai"

    def __init__(self, base_url=None, model=None, timeout_s=None):
        self.base_url = (base_url or os.environ.get("NATION_ENGINEER_BASE_URL")
                         or "http://127.0.0.1:8082/v1").rstrip("/")
        self.model = model or os.environ.get("NATION_ENGINEER_MODEL") or "x1-local"
        requested = timeout_s if timeout_s is not None else os.environ.get("NATION_ENGINEER_TIMEOUT_S")
        try:
            self.timeout_s = _bounded_timeout(requested if requested is not None else DEFAULT_TIMEOUT_S)
        except ProviderError:
            # Construction with an excessive timeout is a typed failure; store
            # the error so complete() returns it instead of hanging.
            self.timeout_s = None
            self._timeout_error = ProviderError("TIMEOUT_EXCEEDS_MAXIMUM", str(requested))
        else:
            self._timeout_error = None

    @guarded_endpoint(lambda self, *a, **k: self.base_url)
    def complete(self, messages, *, temperature=0, max_tokens=512) -> ProviderResult:
        started = time.monotonic()
        started_at = model_provenance._now()
        url = self.base_url + "/chat/completions"

        def emit(result, payload=None):
            rid = payload.get("id") if isinstance(payload, dict) and isinstance(payload.get("id"), str) else None
            model_provenance.record(
                provider=self.kind, endpoint=url,
                requested_model=self.model,
                returned_model=None if result.error else result.model,
                response_id=rid, started_at=started_at,
                elapsed_seconds=time.monotonic() - started, usage=result.usage,
                finish_reason=None, error=result.error or result.error_code)
            return result

        if self._timeout_error is not None:
            return emit(ProviderResult(
                text="", model=self.model, base_url=self.base_url, kind=self.kind,
                error=str(self._timeout_error), error_code=self._timeout_error.code,
            ))
        body = json.dumps({
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": False,
            "chat_template_kwargs": {"enable_thinking": False},
        }).encode("utf-8")
        request = urllib.request.Request(
            url, data=body,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout_s) as response:
                status = getattr(response, "status", None) or response.getcode()
                raw = _read_bounded(response)
        except ProviderError as exc:
            return emit(ProviderResult(
                text="", model=self.model, base_url=self.base_url, kind=self.kind,
                error=str(exc), error_code=exc.code,
            ))
        except urllib.error.HTTPError as exc:
            try:
                _read_bounded(exc)
            except Exception:
                pass
            return emit(ProviderResult(
                text="", model=self.model, base_url=self.base_url, kind=self.kind,
                error=f"HTTP_{exc.code}", error_code="HTTP_ERROR",
            ))
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            return emit(ProviderResult(
                text="", model=self.model, base_url=self.base_url, kind=self.kind,
                error=f"{type(exc).__name__}: {exc}", error_code="TRANSPORT_ERROR",
            ))
        if not isinstance(status, int) or not 200 <= status < 300:
            return emit(ProviderResult(
                text="", model=self.model, base_url=self.base_url, kind=self.kind,
                error=f"HTTP_{status}", error_code="HTTP_ERROR",
            ))
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            return emit(ProviderResult(
                text="", model=self.model, base_url=self.base_url, kind=self.kind,
                error=f"INVALID_JSON: {exc}", error_code="INVALID_JSON",
            ))
        try:
            text, usage, served = _extract_text(payload)
        except ProviderError as exc:
            return emit(ProviderResult(
                text="", model=self.model, base_url=self.base_url, kind=self.kind,
                error=str(exc), error_code=exc.code,
            ))
        return emit(ProviderResult(
            text=text,
            model=served or self.model,
            base_url=self.base_url,
            kind=self.kind,
            usage=usage,
        ), payload)


class DeterministicScaffoldProvider(CompletionProvider):
    kind = "deterministic_scaffold"

    def __init__(self, report):
        self.report = report

    def complete(self, messages, *, temperature=0, max_tokens=512) -> ProviderResult:
        return ProviderResult(
            text="", model="deterministic-scaffold", base_url="scaffold://",
            kind=self.kind, error="NO_MODEL_PROPOSAL", error_code="NO_MODEL_PROPOSAL",
        )


def from_config(config=None, report=None):
    cfg = dict(config or {})
    kind = (cfg.get("provider") or os.environ.get("NATION_ENGINEER_PROVIDER") or "local_openai").strip()
    if kind in ("scripted", "fixture"):
        return ScriptedProvider(cfg.get("text") or "", model=cfg.get("model") or "scripted")
    if kind in ("deterministic_scaffold", "scaffold", "none"):
        return DeterministicScaffoldProvider(report or {})
    return LocalOpenAIProvider(
        base_url=cfg.get("base_url"),
        model=cfg.get("model"),
        timeout_s=cfg.get("timeout_s"),
    )
