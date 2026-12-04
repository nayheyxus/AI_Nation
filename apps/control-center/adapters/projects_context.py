"""AI NATION PROJECTS — context selection, capability routing, the Ask
bridge, and request evidence.

The two separations this module exists to keep separate:

    asset BELONGS to a project      (projects_store / projects_folders)
    asset IS ACTIVE CONTEXT         (the explicit selection here)

and:

    Ask the Lab without a project   (adapters/ask.py — UNTOUCHED, and
                                     byte-identical to before this subsystem
                                     existed)
    Ask the Lab with a project      (this module composes a bounded context
                                     block, checks capability, then calls
                                     the same untouched ask.submit)

Capability layer: a request's required modalities come from its selection
({"text"}, plus "vision" when an image is selected). Worker modalities come
from config.json (`modalities`, default ["text"]) — additive metadata; the
coordinator is not modified. No capable route -> the request is REFUSED with
the actual reason (VISION_BACKEND_UNAVAILABLE today, since no worker
declares vision). Unsupported/binary selections and oversized contexts are
refused with specifics — nothing is silently truncated or injected.

Evidence: every project request writes an immutable record naming the exact
assets/chunks/folder-files used, each with the sha256 OF THE BYTES USED at
request time. Evidence copies hashes, so removing an asset later cannot
corrupt history.
"""

from __future__ import annotations

import hashlib
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import cc_config
from adapters import projects_folders as pf
from adapters import projects_store as ps

MAX_CONTEXT_CHARS = 12_000   # inside ask's 20k prompt cap, with headroom


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# Selection — explicit, stored, never implied
# ---------------------------------------------------------------------------

def _context_path(pid: str) -> Path:
    return ps.project_dir(pid) / "context.json"


def get_selection(pid: str) -> dict[str, Any]:
    stored = ps._read_json(_context_path(pid)) or {}
    return {"selected_assets": stored.get("selected_assets") or [],
            "selected_folder_files": stored.get("selected_folder_files") or [],
            "updated_at": stored.get("updated_at"),
            "by": stored.get("by")}


def set_selection(pid: str, *, selected_assets: list[dict[str, Any]],
                  selected_folder_files: list[dict[str, Any]],
                  by: str = "operator") -> tuple[bool, dict[str, Any]]:
    if ps.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    clean_assets = []
    for item in selected_assets or []:
        asset_id = str(item.get("asset_id") or "")
        asset = ps.get_asset(pid, asset_id)
        if asset is None:
            return False, {"detail": f"unknown asset {asset_id}"}
        if asset.get("removed"):
            return False, {"detail": f"{asset_id} is removed — it cannot be "
                                     "selected"}
        chunk_ids = item.get("chunk_ids")
        lines = item.get("lines")
        if chunk_ids is not None and lines is not None:
            return False, {"detail": f"{asset_id}: choose chunks OR a line "
                                     "range, not both"}
        if chunk_ids is not None:
            known = {c["id"] for c in
                     (ps.get_chunks(pid, asset_id) or {}).get("chunks") or []}
            unknown = [c for c in chunk_ids if c not in known]
            if unknown:
                return False, {"detail": f"unknown chunks for {asset_id}: "
                                         f"{', '.join(unknown)}"}
        err = _validate_lines(lines)
        if err:
            return False, {"detail": f"{asset_id}: {err}"}
        clean_assets.append({"asset_id": asset_id, "chunk_ids": chunk_ids,
                             "lines": lines})
    clean_files = []
    for item in selected_folder_files or []:
        folder_id = str(item.get("folder_id") or "")
        relpath = str(item.get("relpath") or "")
        if pf.get_folder(pid, folder_id) is None:
            return False, {"detail": f"unknown folder {folder_id}"}
        lines = item.get("lines")
        err = _validate_lines(lines)
        if err:
            return False, {"detail": f"{relpath}: {err}"}
        clean_files.append({"folder_id": folder_id, "relpath": relpath,
                            "lines": lines})
    record = {"selected_assets": clean_assets,
              "selected_folder_files": clean_files,
              "updated_at": _now(), "by": by}
    ps._write_json(_context_path(pid), record)
    return True, record


def _validate_lines(lines: Any) -> str | None:
    """Optional [start, end], 1-based inclusive — exact line provenance."""
    if lines is None:
        return None
    if (not isinstance(lines, (list, tuple)) or len(lines) != 2 or
            not all(isinstance(x, int) for x in lines)):
        return "lines must be [start, end] integers"
    if lines[0] < 1 or lines[1] < lines[0]:
        return f"lines [{lines[0]}, {lines[1]}] is not a valid 1-based range"
    return None


def _slice_lines(text: str, lines: list[int] | None) -> str:
    if lines is None:
        return text
    split = text.splitlines(keepends=True)
    return "".join(split[lines[0] - 1: lines[1]])


def _pages_covered(pid: str, asset: dict[str, Any],
                   used_lines: tuple[int, int] | None) -> list[int] | None:
    """For extracted documents: which pages the used line range touches.
    None for non-documents or when the page map is absent."""
    if asset.get("asset_kind") != "document":
        return None
    extracted = ps.get_extracted(pid, asset["id"]) or {}
    pages = extracted.get("pages") or []
    if not pages:
        return None
    if used_lines is None:
        return [p["page"] for p in pages if p.get("start_line") is not None]
    lo, hi = used_lines
    return [p["page"] for p in pages
            if p.get("start_line") is not None
            and p["start_line"] <= hi and p["end_line"] >= lo]


def deselect_asset(pid: str, asset_id: str) -> None:
    """Removal support: a removed asset leaves the selection immediately."""
    selection = get_selection(pid)
    kept = [s for s in selection["selected_assets"]
            if s.get("asset_id") != asset_id]
    if len(kept) != len(selection["selected_assets"]):
        ps._write_json(_context_path(pid), {
            "selected_assets": kept,
            "selected_folder_files": selection["selected_folder_files"],
            "updated_at": _now(), "by": "system:asset-removed"})


# ---------------------------------------------------------------------------
# Capability layer — additive config, honest refusals
# ---------------------------------------------------------------------------

def worker_modalities() -> dict[str, list[str]]:
    """Per-node modalities from config.json. Absent metadata means ["text"]
    — no worker is assumed to see images because nothing says it can."""
    out = {}
    for node in cc_config.node_definitions():
        modalities = node.get("modalities")
        out[node["id"]] = (list(modalities)
                          if isinstance(modalities, list) and modalities
                          else ["text"])
    return out


def required_modalities(resolved_items: list[dict[str, Any]]) -> set[str]:
    required = {"text"}
    if any(item.get("modality") == "vision" for item in resolved_items):
        required.add("vision")
    return required


def capable_nodes(required: set[str]) -> list[str]:
    return [node for node, modalities in worker_modalities().items()
            if required <= set(modalities)]


# ---------------------------------------------------------------------------
# Resolution — selection -> bytes/hashes RIGHT NOW, or a specific refusal
# ---------------------------------------------------------------------------

def resolve_selection(pid: str) -> tuple[list[dict[str, Any]] | None,
                                         dict[str, Any] | None]:
    """Returns (items, None) or (None, refusal). Each item:
    {label, provenance_line, text|None, modality, chars, sha256_at_use,
     asset_id|folder_id+relpath, chunk_ids, live}"""
    selection = get_selection(pid)
    items: list[dict[str, Any]] = []

    for entry in selection["selected_assets"]:
        asset = ps.get_asset(pid, entry["asset_id"])
        if asset is None or asset.get("removed"):
            return None, {"code": "SELECTION_STALE",
                          "detail": f"selected asset {entry['asset_id']} is "
                                    "missing or removed — update the selection"}
        if asset["asset_kind"] == "image":
            items.append({"label": asset["name"], "modality": "vision",
                          "text": None, "chars": 0,
                          "sha256_at_use": asset["sha256"],
                          "asset_id": asset["id"], "chunk_ids": None,
                          "live": False,
                          "provenance_line": f"IMAGE {asset['name']} · "
                                             f"snapshot · sha256 "
                                             f"{asset['sha256'][:16]}…"})
            continue
        if not (asset.get("extraction") or {}).get("supported"):
            return None, {
                "code": "UNSUPPORTED_CONTENT",
                "detail": f"{asset['name']} ({asset['asset_kind']}, "
                          f"{asset['bytes']} bytes) has no extractor: "
                          f"{(asset.get('extraction') or {}).get('reason')} — "
                          "a large or binary file needs an explicit analysis "
                          "adapter, never raw prompt injection"}
        lines = entry.get("lines")
        used_range: tuple[int, int] | None = None
        if entry.get("chunk_ids"):
            table = (ps.get_chunks(pid, asset["id"]) or {}).get("chunks") or []
            by_id = {c["id"]: c for c in table}
            bodies = ps.chunk_bodies(pid, asset)
            text = "".join(bodies.get(cid, "") for cid in entry["chunk_ids"])
            picked = [by_id[cid] for cid in entry["chunk_ids"] if cid in by_id]
            if picked:
                used_range = (min(c["start_line"] for c in picked),
                              max(c["end_line"] for c in picked))
            label = f"{asset['name']} ({len(entry['chunk_ids'])} chunks)"
        elif lines:
            whole = ps.read_asset_text(pid, asset) or ""
            text = _slice_lines(whole, lines)
            used_range = (lines[0], lines[1])
            label = f"{asset['name']} (lines {lines[0]}–{lines[1]})"
        else:
            text = ps.read_asset_text(pid, asset) or ""
            label = asset["name"]
        pages = _pages_covered(pid, asset, used_range)
        page_note = (f" · pages {pages[0]}–{pages[-1]}" if pages else "")
        items.append({"label": label, "modality": "text", "text": text,
                      "chars": len(text), "sha256_at_use": _sha(text),
                      "asset_id": asset["id"],
                      "chunk_ids": entry.get("chunk_ids"),
                      "lines": list(used_range) if used_range else None,
                      "pages": pages, "live": False,
                      "provenance_line": f"FILE {label} · snapshot · sha256 "
                                         f"{asset['sha256'][:16]}…{page_note}"})

    for entry in selection["selected_folder_files"]:
        data, err = pf.read_folder_file(pid, entry["folder_id"],
                                        entry["relpath"])
        if err:
            return None, {"code": "FOLDER_FILE_UNAVAILABLE", "detail": err}
        whole = data.decode("utf-8", errors="replace")
        lines = entry.get("lines")
        text = _slice_lines(whole, lines)
        label = entry["relpath"] + (f" (lines {lines[0]}–{lines[1]})"
                                    if lines else "")
        folder = pf.get_folder(pid, entry["folder_id"]) or {}
        items.append({"label": label, "modality": "text",
                      "text": text, "chars": len(text),
                      "sha256_at_use": _sha(text),
                      "folder_id": entry["folder_id"],
                      "relpath": entry["relpath"], "chunk_ids": None,
                      "lines": list(lines) if lines else None,
                      "pages": None, "live": True,
                      "provenance_line": f"FILE {label} · LIVE "
                                         f"from {folder.get('root')} · "
                                         f"sha256-at-use "
                                         f"{ps.sha256_bytes(data)[:16]}…"})
    return items, None


# ---------------------------------------------------------------------------
# The Ask bridge
# ---------------------------------------------------------------------------

def compose(items: list[dict[str, Any]], prompt: str,
            history_block: str | None = None) -> str:
    """Composed order: selected context → conversation history (optional,
    Phase 5) → operator prompt. With history_block=None this is byte-
    identical to the pre-Phase-5 composition."""
    blocks = []
    for item in items:
        if item["modality"] != "text":
            continue
        blocks.append(f"----- {item['provenance_line']} -----\n"
                      f"{item['text']}\n----- end of {item['label']} -----")
    header = ("PROJECT CONTEXT — the operator explicitly selected these "
              "files for this request:\n\n")
    parts = []
    if blocks:
        parts.append(header + "\n\n".join(blocks))
    if history_block:
        parts.append(history_block)
    return "\n\n".join(parts) + "\n\nOPERATOR REQUEST:\n" + prompt


def ask_with_context(pid: str, *, prompt: str,
                     mode: str = "X1_ONLY",
                     by: str = "operator",
                     history_block: str | None = None,
                     history_evidence: dict[str, Any] | None = None,
                     ) -> tuple[bool, dict[str, Any]]:
    if ps.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    prompt = (prompt or "").strip()
    if not prompt:
        return False, {"detail": "prompt is empty"}

    items, refusal = resolve_selection(pid)
    if refusal:
        return False, refusal

    # capability check BEFORE anything is composed or sent. The vision route
    # is the DEDICATED profile (adapters/projects_vision.py) — never a
    # coordinator worker, never auto-route.
    required = required_modalities(items)
    vision_route = False
    if "vision" in required:
        from adapters import projects_vision
        if projects_vision.profile() is None:
            return False, {
                "code": "VISION_BACKEND_UNAVAILABLE",
                "detail": "an image is selected but no vision worker profile "
                          "exists — the request is refused rather than "
                          "pretending the image was analyzed. Deselect the "
                          "image, or complete the vision gate (projects/"
                          "VISION-GATE.md) and write vision-profile.json."}
        vision_route = True

    total_chars = sum(item["chars"] for item in items)
    if total_chars > MAX_CONTEXT_CHARS:
        per_item = ", ".join(f"{i['label']}={i['chars']}" for i in items)
        return False, {
            "code": "CONTEXT_TOO_LARGE",
            "detail": f"selected context is {total_chars} chars against a "
                      f"{MAX_CONTEXT_CHARS} char budget ({per_item}) — "
                      "deselect something or select specific chunks; "
                      "nothing is silently truncated"}

    answer = None
    vision_evidence = None
    if vision_route:
        # synchronous multimodal request against the dedicated profile —
        # ask.py and every ordinary route stay untouched
        from adapters import projects_vision
        vision_prompt = (f"{history_block}\n\nOPERATOR REQUEST:\n{prompt}"
                         if history_block else prompt)
        ok, result = projects_vision.ask_vision(pid, items, vision_prompt)
        if not ok:
            return False, result          # the actual endpoint error, verbatim
        answer = result["answer"]
        vision_evidence = result["vision"]
        job = {"id": "vision-" + uuid.uuid4().hex[:8],
               "mode": "PROJECT_VISION", "state": "COMPLETE"}
        composed = (compose(items, prompt, history_block)
                    if (items or history_block) else prompt)
    else:
        composed = (compose(items, prompt, history_block)
                    if (items or history_block) else prompt)
        from adapters import ask  # untouched; no-project requests never get here
        job, err = ask.submit(mode, composed)
        if err:
            return False, {"detail": err}

    request_id = "req_" + uuid.uuid4().hex[:8]
    evidence = {
        "kind": "project-request", "schema_version": 1,
        "id": request_id, "project_id": pid,
        "at": _now(), "by": by,
        "mode": job["mode"],
        "job_id": job["id"],
        "prompt_sha256": _sha(prompt),
        "composed_chars": len(composed),
        "vision": vision_evidence,
        "answer": answer,
        # Phase 5 — which conversation history actually participated
        # (None for ordinary, conversation-free project requests)
        "conversation": history_evidence,
        "context_items": [{
            "label": item["label"],
            "asset_id": item.get("asset_id"),
            "folder_id": item.get("folder_id"),
            "relpath": item.get("relpath"),
            "chunk_ids": item.get("chunk_ids"),
            "lines": item.get("lines"),
            "pages": item.get("pages"),
            "modality": item["modality"],
            "chars_used": item["chars"],
            "sha256_at_use": item["sha256_at_use"],
            "live": item["live"],
        } for item in items],
    }
    ps._write_json(ps.project_dir(pid) / "requests" / f"{request_id}.json",
                   evidence)
    ps._audit("project_ask", f"{pid}/{request_id} job={job['id']} "
                             f"items={len(items)}")
    return True, {"request_id": request_id, "job_id": job["id"],
                  "mode": job["mode"], "state": job["state"],
                  "context_items": len(items),
                  "composed_chars": len(composed),
                  "answer": answer,
                  "vision": vision_evidence}


def list_requests(pid: str, limit: int = 20) -> list[dict[str, Any]]:
    base = ps.project_dir(pid) / "requests"
    if not base.exists():
        return []
    out = []
    for path in sorted(base.glob("req_*.json"), reverse=True)[:limit]:
        record = ps._read_json(path)
        if record:
            out.append(record)
    return out


def get_request(pid: str, request_id: str) -> dict[str, Any] | None:
    return ps._read_json(ps.project_dir(pid) / "requests" /
                         f"{request_id}.json")
