"""PROJECTS — vision compose path (SCAFFOLDING; no live vision worker exists).

The dedicated vision worker/profile concept from projects/VISION-GATE.md §4:
a vision worker is NEVER part of `coordinator.WORKERS`, never enters
AUTO ROUTE/QUALITY/COUNCIL, and is described by exactly one profile file —
`control-center/vision-profile.json` (env `CC_VISION_PROFILE_PATH`).

**No profile file ships with this scaffolding.** Until the operator creates
one after the approved scratch-server proof, `profile()` returns None and
Projects image requests keep refusing with VISION_BACKEND_UNAVAILABLE —
exactly the behavior that existed before this module.

Profile shape (written by the operator at the vision gate, validated here):

    {"kind": "vision-profile", "id": "VISION-DESKTOP-SCRATCH",
     "display": "Desktop vision worker (scratch)",
     "base": "http://127.0.0.1:8186/v1",
     "model": "qwen2.5-vl-7b-instruct-q4_k_m",
     "system": "You are the vision assistant of a private home AI lab. "
               "Describe and analyze the supplied images directly.",
     "timeout_s": 120, "max_tokens": 700, "enabled": true}

Message construction is OpenAI-style multimodal content parts: ONE user
message whose parts are the composed text context + prompt, followed by one
`image_url` part per selected image, as a data: URL built from the asset's
snapshot bytes (media type from the asset record, hash already recorded in
request evidence by projects_context). Nothing is fetched from anywhere —
the bytes travel inline.

Failure honesty: an absent profile is UNAVAILABLE; an unreachable endpoint
or an HTTP error is surfaced with the actual status/detail; no failure path
fabricates an answer.
"""

from __future__ import annotations
from node_reservation import guarded

import base64
import json
import os
import time
from pathlib import Path
from typing import Any
from urllib import error as urlerror
from urllib import request as urlrequest

import cc_config
from adapters import projects_store as ps

PROFILE_ENV = "CC_VISION_PROFILE_PATH"

REQUIRED_PROFILE_FIELDS = ("id", "node", "base", "model")


def profile_path() -> Path:
    override = os.environ.get(PROFILE_ENV)
    return (Path(override) if override
            else cc_config.CONTROL_CENTER_DIR / "vision-profile.json")


def profile() -> dict[str, Any] | None:
    """The vision profile, or None. None is the shipped state: no vision
    worker exists until the operator writes this file after the approved
    scratch proof."""
    try:
        raw = json.loads(profile_path().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError):
        return None
    if not isinstance(raw, dict) or not raw.get("enabled", False):
        return None
    if any(not str(raw.get(field) or "").strip()
           for field in REQUIRED_PROFILE_FIELDS):
        return None
    return raw


def public_state() -> dict[str, Any]:
    prof = profile()
    if prof is None:
        return {"available": False, "profile": None,
                "note": "no vision worker profile — images refuse with "
                        "VISION_BACKEND_UNAVAILABLE (see projects/"
                        "VISION-GATE.md)"}
    return {"available": True,
            "profile": {"id": prof.get("id"), "display": prof.get("display"),
                        "model": prof.get("model"), "base": prof.get("base")}}


# ---------------------------------------------------------------------------
# Message construction — OpenAI-style multimodal content parts
# ---------------------------------------------------------------------------

def build_messages(pid: str, items: list[dict[str, Any]], prompt: str,
                   prof: dict[str, Any]) -> tuple[list[dict[str, Any]] | None,
                                                  dict[str, Any] | None]:
    """(messages, None) or (None, refusal). Text items become the same
    provenance-labelled context block the text path uses; each image item
    becomes an image_url part with a data: URL from the asset's snapshot
    bytes."""
    text_blocks = []
    parts: list[dict[str, Any]] = []
    for item in items:
        if item["modality"] == "text":
            text_blocks.append(f"----- {item['provenance_line']} -----\n"
                               f"{item['text']}\n----- end of {item['label']} -----")
    header = ("PROJECT CONTEXT — the operator explicitly selected these "
              "files and images for this request:\n\n")
    text = (header + "\n\n".join(text_blocks) + "\n\n" if text_blocks else "")
    parts.append({"type": "text", "text": text + "OPERATOR REQUEST:\n" + prompt})

    for item in items:
        if item["modality"] != "vision":
            continue
        asset = ps.get_asset(pid, item["asset_id"])
        data = ps.read_asset_bytes(pid, asset) if asset else None
        if asset is None or data is None:
            return None, {"code": "IMAGE_UNREADABLE",
                          "detail": f"image asset {item.get('asset_id')} "
                                    "could not be read from its snapshot"}
        if ps.sha256_bytes(data) != asset["sha256"]:
            return None, {"code": "IMAGE_HASH_MISMATCH",
                          "detail": f"{asset['name']}: snapshot bytes no "
                                    "longer match the recorded hash — refusing "
                                    "to send unverified bytes"}
        encoded = base64.b64encode(data).decode("ascii")
        parts.append({"type": "image_url",
                      "image_url": {"url": f"data:{asset['media_type']};"
                                           f"base64,{encoded}"}})

    system = str(prof.get("system") or
                 "You are the vision assistant of a private home AI lab. "
                 "Describe and analyze the supplied images directly.")
    return [{"role": "system", "content": system},
            {"role": "user", "content": parts}], None


# ---------------------------------------------------------------------------
# Transport seam — mocked by the deterministic suite; no live worker exists
# ---------------------------------------------------------------------------

@guarded(lambda prof, *a, **k: prof.get('node'), 'INFERENCE', 240,
         completion=lambda result: bool(result[0]))
def _post_chat(prof: dict[str, Any],
               body: dict[str, Any]) -> tuple[int, Any, float]:
    """POST /chat/completions to the profile endpoint. Returns
    (http_status, payload, latency_ms); status 0 means unreachable."""
    url = str(prof["base"]).rstrip("/") + "/chat/completions"
    data = json.dumps(body).encode("utf-8")
    request = urlrequest.Request(url, data=data, method="POST",
                                 headers={"Content-Type": "application/json"})
    started = time.perf_counter()
    try:
        with urlrequest.urlopen(request,
                                timeout=float(prof.get("timeout_s") or 120)) \
                as response:
            payload = json.loads(response.read().decode("utf-8"))
            return int(response.status), payload, \
                round((time.perf_counter() - started) * 1000, 1)
    except urlerror.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:500]
        return int(exc.code), {"error": detail}, \
            round((time.perf_counter() - started) * 1000, 1)
    except (urlerror.URLError, OSError, ValueError) as exc:
        return 0, {"error": f"{type(exc).__name__}: {exc}"}, \
            round((time.perf_counter() - started) * 1000, 1)


def ask_vision(pid: str, items: list[dict[str, Any]], prompt: str) \
        -> tuple[bool, dict[str, Any]]:
    """One synchronous multimodal request against the profile endpoint.
    Success returns the answer plus transport evidence; every failure names
    itself — nothing here can pretend an image was analyzed."""
    prof = profile()
    if prof is None:
        return False, {"code": "VISION_BACKEND_UNAVAILABLE",
                       "detail": "no vision worker profile exists"}
    messages, refusal = build_messages(pid, items, prompt, prof)
    if refusal:
        return False, refusal
    body = {"model": prof["model"], "messages": messages,
            "temperature": 0.2,
            "max_tokens": int(prof.get("max_tokens") or 700),
            "stream": False}
    status, payload, latency_ms = _post_chat(prof, body)
    if status == 0:
        return False, {"code": "VISION_ENDPOINT_UNREACHABLE",
                       "detail": f"the vision endpoint {prof['base']} did not "
                                 f"answer: {(payload or {}).get('error')}"}
    if status >= 400:
        return False, {"code": "VISION_ENDPOINT_ERROR",
                       "detail": f"the vision endpoint returned HTTP {status}: "
                                 f"{(payload or {}).get('error') or payload}"}
    try:
        answer = payload["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        return False, {"code": "VISION_RESPONSE_MALFORMED",
                       "detail": "the vision endpoint answered 200 but the "
                                 "payload carries no message content — "
                                 "refusing to invent one"}
    return True, {"answer": str(answer),
                  "vision": {"profile_id": prof.get("id"),
                             "model": prof.get("model"),
                             "endpoint": prof.get("base"),
                             "http_status": status,
                             "latency_ms": latency_ms}}
