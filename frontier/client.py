"""A single bounded chat turn against one registered endpoint.

OpenAI-compatible ``POST /chat/completions``, which every supported local runtime
exposes (llama.cpp server, MLX server, Ollama's OpenAI endpoint). No streaming, no
tools, no retries: one request, one reply, with the reply length capped by the
caller so a small machine is never asked for more than it can give.
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request

MAX_BODY = 4 * 1024 * 1024


class EndpointError(Exception):
    """The endpoint could not answer. The message is safe to show."""


def chat(
    endpoint: str,
    model: str,
    system: str,
    user: str,
    api_key_env: str | None = None,
    max_tokens: int = 512,
    temperature: float = 0.7,
    timeout: float = 180.0,
) -> dict:
    base = str(endpoint or "").strip().rstrip("/")
    if not base.startswith(("http://", "https://")):
        raise EndpointError(f"endpoint {endpoint!r} is not an http(s) URL")
    if not model:
        raise EndpointError("no model selected for this machine")

    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "max_tokens": int(max_tokens),
        "temperature": float(temperature),
        "stream": False,
    }
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    key_env = (api_key_env or "").strip()
    if key_env:
        key = os.environ.get(key_env, "").strip()
        if key:
            headers["Authorization"] = "Bearer " + key

    request = urllib.request.Request(
        base + "/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )

    started = time.time()
    try:
        with urllib.request.urlopen(request, timeout=float(timeout)) as response:
            raw = response.read(MAX_BODY).decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read(400).decode("utf-8", "replace").strip()
        except Exception:  # noqa: BLE001 - diagnostics only
            pass
        message = f"HTTP {exc.code} from {base}/chat/completions"
        if body:
            message += f": {body[:300]}"
        raise EndpointError(message) from exc
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        raise EndpointError(f"could not reach {base}: {reason}") from exc
    except (TimeoutError, OSError) as exc:
        raise EndpointError(f"request to {base} did not complete: {exc}") from exc

    latency_ms = round((time.time() - started) * 1000, 1)
    try:
        document = json.loads(raw)
    except ValueError as exc:
        raise EndpointError(f"{base} returned a non-JSON reply") from exc

    choices = document.get("choices") or []
    if not choices or not isinstance(choices[0], dict):
        raise EndpointError(f"{base} returned no completion")
    choice = choices[0]
    message = choice.get("message") or {}
    text = message.get("content")
    if isinstance(text, list):  # some servers return content parts
        text = "".join(part.get("text", "") for part in text if isinstance(part, dict))
    text = (text or "").strip()
    if not text:
        raise EndpointError(
            "the endpoint returned an empty completion "
            f"(finish_reason={choice.get('finish_reason')}). "
            "A reasoning model often spends a small budget entirely on its own "
            "reasoning and returns no answer text; try a larger --max-tokens "
            "(512 or more), or a model that answers directly."
        )

    return {
        "text": text,
        "model": document.get("model") or model,
        "finishReason": choice.get("finish_reason"),
        "usage": document.get("usage") or {},
        "latencyMs": latency_ms,
    }
