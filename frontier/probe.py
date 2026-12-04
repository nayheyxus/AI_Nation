"""Read-only discovery of an OpenAI-compatible endpoint.

Same job Ansel's ``ansel/intel.probe`` does: ask the endpoint what it is serving
and never assume. Nothing here starts, loads, unloads or switches a model, and no
request is sent beyond ``GET /models`` and a best-effort ``GET /props``.
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request

TIMEOUT_DEFAULT = 4.0
MAX_BODY = 64 * 1024


def _key_from_env(variable: str | None) -> str | None:
    if not variable:
        return None
    value = os.environ.get(variable, "").strip()
    return value or None


def _get(url: str, api_key: str | None, timeout: float):
    headers = {"Accept": "application/json"}
    if api_key:
        headers["Authorization"] = "Bearer " + api_key
    request = urllib.request.Request(url, headers=headers, method="GET")
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read(MAX_BODY).decode("utf-8", "replace"))


def _model_ids(payload: dict) -> list[str]:
    ids: list[str] = []
    for row in payload.get("data") or []:
        if isinstance(row, dict):
            value = row.get("id") or row.get("name") or row.get("model")
            if isinstance(value, str) and value and value not in ids:
                ids.append(value)
    for row in payload.get("models") or []:
        if isinstance(row, dict):
            value = row.get("id") or row.get("name") or row.get("model")
        else:
            value = row
        if isinstance(value, str) and value and value not in ids:
            ids.append(value)
    return ids


def _context_from_models(payload: dict) -> int | None:
    for row in payload.get("data") or []:
        if not isinstance(row, dict):
            continue
        meta = row.get("meta")
        if isinstance(meta, dict):
            for key in ("n_ctx", "context_length", "max_context_length"):
                value = meta.get(key)
                if isinstance(value, int) and value > 0:
                    return value
    return None


def _context_from_props(payload: dict) -> int | None:
    settings = payload.get("default_generation_settings")
    if isinstance(settings, dict):
        for key in ("n_ctx", "context_length"):
            value = settings.get(key)
            if isinstance(value, int) and value > 0:
                return value
    for key in ("n_ctx", "context_length", "max_context_length"):
        value = payload.get(key)
        if isinstance(value, int) and value > 0:
            return value
    return None


def probe(endpoint: str, api_key_env: str | None = None, timeout: float = TIMEOUT_DEFAULT) -> dict:
    """What this endpoint is actually serving right now.

    Always returns a dict; an unreachable endpoint is reported as unreachable with
    a short reason, never raised, so a caller can decide what to tell the operator.
    """
    base = str(endpoint or "").strip().rstrip("/")
    result = {
        "endpoint": base,
        "reachable": False,
        "models": [],
        "model": None,
        "context": None,
        "detail": None,
        "checkedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    if not base.startswith(("http://", "https://")):
        result["detail"] = "endpoint is not an http(s) URL"
        return result

    api_key = _key_from_env(api_key_env)
    try:
        payload = _get(base + "/models", api_key, timeout)
    except urllib.error.HTTPError as exc:
        result["detail"] = f"HTTP {exc.code} from {base}/models"
        return result
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        result["detail"] = f"unreachable: {reason}"
        return result
    except (TimeoutError, OSError):
        result["detail"] = "unreachable: connection timed out or was refused"
        return result
    except ValueError:
        result["detail"] = f"{base}/models did not return JSON"
        return result

    if not isinstance(payload, dict):
        result["detail"] = f"{base}/models returned an unexpected document"
        return result

    models = _model_ids(payload)
    result["reachable"] = True
    result["models"] = models
    result["model"] = models[0] if models else None
    result["context"] = _context_from_models(payload)

    if result["context"] is None:
        try:
            props = _get(base + "/props", api_key, timeout)
            if isinstance(props, dict):
                result["context"] = _context_from_props(props)
        except (urllib.error.URLError, urllib.error.HTTPError, ValueError, OSError):
            pass

    if not models:
        result["detail"] = "endpoint answered but reported no model"
    return result
