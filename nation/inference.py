"""Read-only discovery of an OpenAI-compatible endpoint.

The Public Edition never starts, stops or downloads a model. It asks the endpoint
the operator names two questions only: *are you there* and *what do you serve*.
An endpoint that does not answer is reported as it is — never substituted.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request

MAX_BODY = 2 * 1024 * 1024
DEFAULT_TIMEOUT = 6.0


class DiscoveryError(Exception):
    """The endpoint could not answer. The message is safe to show."""


def _base(endpoint: str) -> str:
    base = str(endpoint or "").strip().rstrip("/")
    if not base.startswith(("http://", "https://")):
        raise DiscoveryError(f"endpoint {endpoint!r} is not an http(s) URL")
    return base


def _headers(api_key_env: str | None) -> dict[str, str]:
    headers = {"Accept": "application/json", "User-Agent": "ai-nation-public/0.1"}
    key_env = (api_key_env or "").strip()
    if key_env:
        key = os.environ.get(key_env, "").strip()
        if key:
            headers["Authorization"] = "Bearer " + key
    return headers


def _get(url: str, api_key_env: str | None, timeout: float) -> bytes:
    request = urllib.request.Request(url, headers=_headers(api_key_env), method="GET")
    try:
        with urllib.request.urlopen(request, timeout=float(timeout)) as response:
            return response.read(MAX_BODY)
    except urllib.error.HTTPError as exc:
        raise DiscoveryError(f"HTTP {exc.code} from {url}") from exc
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        raise DiscoveryError(f"could not reach {url}: {reason}") from exc
    except (TimeoutError, OSError) as exc:
        raise DiscoveryError(f"request to {url} did not complete: {exc}") from exc


def _context_from(row: dict) -> int | None:
    for key in ("n_ctx", "context_length", "context_window", "max_context"):
        value = row.get(key)
        if isinstance(value, int) and value > 0:
            return value
    meta = row.get("meta")
    if isinstance(meta, dict):
        value = meta.get("n_ctx")
        if isinstance(value, int) and value > 0:
            return value
    return None


def models(endpoint: str, api_key_env: str | None = None,
           timeout: float = DEFAULT_TIMEOUT) -> list[dict]:
    """``GET /models``. Returns [{id, context}] in the order the server lists them."""
    base = _base(endpoint)
    raw = _get(base + "/models", api_key_env, timeout)
    try:
        document = json.loads(raw.decode("utf-8", "replace"))
    except ValueError as exc:
        raise DiscoveryError(f"{base}/models returned a non-JSON reply") from exc
    rows = document.get("data") if isinstance(document, dict) else None
    if not isinstance(rows, list):
        raise DiscoveryError(f"{base}/models returned no model list")
    found: list[dict] = []
    seen: set[str] = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        model_id = row.get("id")
        if not isinstance(model_id, str) or not model_id.strip() or model_id in seen:
            continue
        seen.add(model_id)
        found.append({"id": model_id, "context": _context_from(row)})
    return found


def health(endpoint: str, api_key_env: str | None = None,
           timeout: float = DEFAULT_TIMEOUT) -> tuple[bool, str]:
    """Reachability without inference. Falls back to ``/models`` when there is no
    ``/health`` route, which is what the OpenAI-compatible surface guarantees."""
    base = _base(endpoint)
    root = base[:-3] if base.endswith("/v1") else base
    try:
        _get(root + "/health", api_key_env, timeout)
        return True, "healthy"
    except DiscoveryError:
        pass
    try:
        rows = models(base, api_key_env, timeout)
    except DiscoveryError as exc:
        return False, str(exc)
    return True, f"{len(rows)} model(s) listed"


def choose_model(rows: list[dict], preferred: str | None = None) -> dict | None:
    """The operator's model when it is still served, else the first one listed."""
    if preferred:
        for row in rows:
            if row.get("id") == preferred:
                return row
    return rows[0] if rows else None
