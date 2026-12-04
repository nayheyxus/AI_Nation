"""Narrow adapter over the coordinator request builders (no forking).

build_chat_body/build_stream_chat_body keep their per-worker request behavior;
this module only evaluates them with trusted caller inputs and strips the two
keys this slice forbids. It imports coordinator lazily so importing the
transport package does not load the coordinator module graph.
"""
from __future__ import annotations

import json
from typing import Any

REQUIRED_KEYS = ("base", "id", "system")


def build_request_body(worker: dict[str, Any], user_text: str, *,
                       stream: bool, system: str | None = None) -> dict[str, Any]:
    """Evaluate the coordinator builder; return the exact body that will be sent.

    REQUIRED_KEYS must be present because the builders index them directly.
    The result is the builder's own output (identity of the builder behavior),
    with 'tools'/'tool_choice' removed if a trusted caller profile carried them
    (never added by this slice).
    """
    missing = [k for k in REQUIRED_KEYS if k not in worker]
    if missing:
        raise ValueError("worker profile missing required keys: " + ", ".join(missing))
    if stream:
        body = _call_builder("build_stream_chat_body", worker, user_text, system)
    else:
        body = _call_builder("build_chat_body", worker, user_text, system)
    body.pop("tools", None)
    body.pop("tool_choice", None)
    return body


def encode_body(body: dict[str, Any]) -> bytes:
    """Serialize exactly what will be sent (compact JSON, UTF-8)."""
    return json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _call_builder(name: str, worker: dict[str, Any], user_text: str,
                  system: str | None) -> dict[str, Any]:
    import coordinator  # lazy: only attempt-time, only the committed builders

    fn = getattr(coordinator, name)
    return fn(worker, user_text, system)
