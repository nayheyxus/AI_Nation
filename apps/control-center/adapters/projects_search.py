"""AI NATION PROJECTS — Phase 5: deterministic lexical project search.

Normative design: projects/ARCHITECTURE.md §12.4–§12.5. Local, inspectable,
deterministic BM25 over chunk-granular text the project already knows:
snapshot text/log/source assets, PDF/HTML extracted text, derived analysis
reports, and hashed context-eligible folder-inventory files. No external
service, no embedding model, no watchers.

Invariants owned here:
- the index is built ONLY by an explicit rebuild; snapshots are immutable
  and LIVE folder files change the index only at the next rebuild
- binary/unsupported assets are structurally absent — nothing without
  extraction.supported is read, so search can never surface binary bytes
- results carry full evidence: source ids, chunk id, score, matched terms,
  line/page provenance, preview, source hash
- searching NEVER mutates the context selection; attaching a result is an
  explicit operator act that goes through the ordinary validated selection
"""

from __future__ import annotations

import math
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from adapters import projects_folders as pf
from adapters import projects_store as ps

BM25_K1 = 1.5
BM25_B = 0.75
SCORE_DECIMALS = 6
MAX_RESULTS = 50
_TOKEN = re.compile(r"[a-z0-9_]+")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def tokenize(text: str) -> list[str]:
    """Lowercased [a-z0-9_]+ runs. No stemming, no stopwords — simple
    enough to verify a ranking by hand."""
    return _TOKEN.findall(text.lower())


def index_path(pid: str) -> Path:
    return ps.project_dir(pid) / "search" / "index.json"


def get_index(pid: str) -> dict[str, Any] | None:
    return ps._read_json(index_path(pid))


# ---------------------------------------------------------------------------
# Building — explicit, snapshot-in-time, honest about what it read
# ---------------------------------------------------------------------------

def _chunk_entries_for_asset(pid: str,
                             asset: dict[str, Any]) -> list[dict[str, Any]]:
    table = (ps.get_chunks(pid, asset["id"]) or {}).get("chunks") or []
    bodies = ps.chunk_bodies(pid, asset)
    out = []
    for chunk in table:
        body = bodies.get(chunk["id"])
        if body is None:
            continue
        tokens = tokenize(body)
        if not tokens:
            continue
        out.append({
            "chunk_id": chunk["id"],
            "source": {"asset_id": asset["id"], "name": asset["name"],
                       "sha256": asset["sha256"],
                       "origin": (asset.get("provenance") or {}).get("origin")},
            "start_line": chunk["start_line"], "end_line": chunk["end_line"],
            "pages": chunk.get("pages"),
            "preview": chunk.get("preview") or "",
            "chars": chunk["chars"], "sha256": chunk["sha256"],
            "length": len(tokens),
            "tf": _term_frequencies(tokens),
        })
    return out


def _term_frequencies(tokens: list[str]) -> dict[str, int]:
    freq: dict[str, int] = {}
    for token in tokens:
        freq[token] = freq.get(token, 0) + 1
    return freq


def _chunk_entries_for_folder_file(pid: str, folder: dict[str, Any],
                                   inv_file: dict[str, Any],
                                   ) -> list[dict[str, Any]]:
    data, err = pf.read_folder_file(pid, folder["id"], inv_file["relpath"])
    if err:
        return []
    text = data.decode("utf-8", errors="replace")
    sha_now = ps.sha256_bytes(data)
    pseudo_id = f"live_{folder['id']}_{inv_file['relpath']}"
    table = ps.chunk_text(pseudo_id, text)
    lines = text.splitlines(keepends=True)
    out = []
    for chunk in table["chunks"]:
        body = "".join(lines[chunk["start_line"] - 1: chunk["end_line"]])
        tokens = tokenize(body)
        if not tokens:
            continue
        out.append({
            "chunk_id": chunk["id"],
            "source": {"folder_id": folder["id"],
                       "relpath": inv_file["relpath"],
                       "name": inv_file["relpath"],
                       "sha256": sha_now, "origin": "folder_live",
                       "differs_from_last_scan":
                           sha_now != inv_file.get("sha256")},
            "start_line": chunk["start_line"], "end_line": chunk["end_line"],
            "pages": None,
            "preview": chunk.get("preview") or "",
            "chars": chunk["chars"], "sha256": chunk["sha256"],
            "length": len(tokens),
            "tf": _term_frequencies(tokens),
        })
    return out


def build_index(pid: str, *, by: str = "operator",
                ) -> tuple[bool, dict[str, Any]]:
    """Explicit rebuild of the whole project index. Deterministic for the
    same corpus bytes. Removed assets simply stop appearing here —
    historical request/conversation evidence is untouched."""
    if ps.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}

    entries: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for asset in ps.list_assets(pid):
        if asset.get("removed"):
            skipped.append({"name": asset["name"], "reason": "removed"})
            continue
        if not (asset.get("extraction") or {}).get("supported"):
            skipped.append({"name": asset["name"],
                            "reason": "no extracted text (binary/image/"
                                      "unsupported) — never indexed"})
            continue
        entries.extend(_chunk_entries_for_asset(pid, asset))

    for folder in pf.list_folders(pid):
        inventory = pf.get_inventory(pid, folder["id"]) or {}
        for inv_file in inventory.get("files") or []:
            if not inv_file.get("context_eligible") or not inv_file.get("sha256"):
                continue
            entries.extend(_chunk_entries_for_folder_file(pid, folder,
                                                          inv_file))

    total_len = sum(e["length"] for e in entries)
    df: dict[str, int] = {}
    for entry in entries:
        for term in entry["tf"]:
            df[term] = df.get(term, 0) + 1

    record = {
        "kind": "project-search-index", "schema_version": 1,
        "project_id": pid, "built_at": _now(), "by": by,
        "tokenizer": "lower-alnum-underscore",
        "ranking": f"bm25 k1={BM25_K1} b={BM25_B} ln-idf",
        "chunk_count": len(entries),
        "avg_chunk_tokens": (round(total_len / len(entries), 4)
                             if entries else 0.0),
        "skipped": skipped,
        "df": df,
        "entries": entries,
    }
    ps._write_json(index_path(pid), record)
    ps._audit("search_index", f"{pid} chunks={len(entries)}")
    return True, {k: v for k, v in record.items()
                  if k not in ("df", "entries")}


# ---------------------------------------------------------------------------
# Query — BM25, rounded, reproducible
# ---------------------------------------------------------------------------

def search(pid: str, query: str, *, limit: int = 10,
           ) -> tuple[bool, dict[str, Any]]:
    if ps.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    index = get_index(pid)
    if index is None:
        return False, {"code": "INDEX_ABSENT",
                       "detail": "no search index yet — build it explicitly "
                                 "(POST …/search/index); nothing is indexed "
                                 "behind your back"}
    terms = tokenize(query or "")
    if not terms:
        return False, {"detail": "query has no searchable terms"}
    limit = max(1, min(int(limit), MAX_RESULTS))

    entries = index["entries"]
    df = index["df"]
    n = max(len(entries), 1)
    avgdl = index["avg_chunk_tokens"] or 1.0

    scored = []
    for entry in entries:
        score = 0.0
        matched: dict[str, int] = {}
        for term in dict.fromkeys(terms):          # unique, query order
            tf = entry["tf"].get(term, 0)
            if tf == 0:
                continue
            matched[term] = tf
            idf = math.log((n - df.get(term, 0) + 0.5) /
                           (df.get(term, 0) + 0.5) + 1.0)
            score += idf * (tf * (BM25_K1 + 1)) / (
                tf + BM25_K1 * (1 - BM25_B + BM25_B *
                                entry["length"] / avgdl))
        if matched:
            scored.append((round(score, SCORE_DECIMALS), entry, matched))
    # deterministic order: score desc, then chunk id asc
    scored.sort(key=lambda row: (-row[0], row[1]["chunk_id"]))

    results = []
    for score, entry, matched in scored[:limit]:
        results.append({
            "score": score,
            "chunk_id": entry["chunk_id"],
            "asset_id": entry["source"].get("asset_id"),
            "folder_id": entry["source"].get("folder_id"),
            "relpath": entry["source"].get("relpath"),
            "name": entry["source"]["name"],
            "source_sha256": entry["source"]["sha256"],
            "origin": entry["source"].get("origin"),
            "differs_from_last_scan":
                entry["source"].get("differs_from_last_scan"),
            "matched_terms": matched,
            "lines": [entry["start_line"], entry["end_line"]],
            "pages": entry.get("pages"),
            "preview": entry["preview"],
        })
    return True, {"query": query, "terms": terms,
                  "index_built_at": index["built_at"],
                  "chunks_searched": len(entries),
                  "results": results}


# ---------------------------------------------------------------------------
# Explicit attach — search results become context ONLY through this act
# ---------------------------------------------------------------------------

def attach_results(pid: str, results: list[dict[str, Any]], *,
                   by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Merge chosen search results into the ordinary context selection via
    the validated set_selection path. One explicit call may carry one chunk
    or a whole result set — either way the operator chose it."""
    from adapters import projects_context

    if not results:
        return False, {"detail": "no results to attach"}
    selection = projects_context.get_selection(pid)
    assets = {entry["asset_id"]: dict(entry)
              for entry in selection["selected_assets"]}
    files = {(entry["folder_id"], entry["relpath"]): dict(entry)
             for entry in selection["selected_folder_files"]}

    for result in results:
        asset_id = result.get("asset_id")
        chunk_id = result.get("chunk_id")
        if asset_id:
            entry = assets.get(asset_id)
            if entry is None:
                assets[asset_id] = {"asset_id": asset_id,
                                    "chunk_ids": [chunk_id], "lines": None}
            elif entry.get("chunk_ids") is None:
                continue     # whole file already selected — a chunk adds nothing
            elif chunk_id not in (entry.get("chunk_ids") or []):
                entry["chunk_ids"] = (entry.get("chunk_ids") or []) + [chunk_id]
        elif result.get("folder_id") and result.get("relpath"):
            key = (result["folder_id"], result["relpath"])
            lines = result.get("lines")
            if key not in files:
                files[key] = {"folder_id": result["folder_id"],
                              "relpath": result["relpath"],
                              "lines": list(lines) if lines else None}
            # an existing selection for this file stays as the operator set it
        else:
            return False, {"detail": "a result needs asset_id+chunk_id or "
                                     "folder_id+relpath"}

    ok, payload = projects_context.set_selection(
        pid, selected_assets=list(assets.values()),
        selected_folder_files=list(files.values()), by=by)
    if not ok:
        return False, payload
    ps._audit("search_attach", f"{pid} attached={len(results)}")
    return True, {"attached": len(results), "selection": payload}
