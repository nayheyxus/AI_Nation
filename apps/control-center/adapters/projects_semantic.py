"""AI NATION PROJECTS — Phase 6 seams: optional semantic retrieval.

Normative design: projects/ARCHITECTURE.md §13. Lexical search (§12.4) is
the always-available baseline; a semantic backend may SUPPLEMENT it. This
module ships the protocol, registry, versioned vector index, and query path
with ONE registered backend: `fake-hash@1`, a deterministic dependency-free
embedder that exists to prove the seams. NO real embedding model is
installed, downloaded, or run here — that is a separate approved gate.

Invariants:
- embeddings are local-only; the backend identity (id/model/version/hash)
  is recorded in the index and re-checked at query time — a changed backend
  refuses (VECTOR_INDEX_STALE) until an explicit rebuild
- the corpus rules are exactly §12.4's (binary assets structurally absent;
  LIVE files change only at explicit rebuild)
- retrieved chunks carry the same evidence as lexical results and become
  context ONLY through the explicit §12.5 attach path
"""

from __future__ import annotations

import hashlib
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol

from adapters import projects_search as psearch
from adapters import projects_store as ps

VECTOR_DIMENSIONS = 64
SIM_DECIMALS = 6


class EmbeddingBackend(Protocol):
    id: str
    model: str
    version: str

    def availability(self) -> dict[str, Any]: ...
    def identity_hash(self) -> str: ...
    def embed(self, texts: list[str]) -> list[list[float]]: ...


class FakeHashEmbedder:
    """Deterministic token-hash bag vectors. NOT a semantic model — a test
    double proving the storage/protocol/evidence seams. Its availability
    record says exactly that."""

    id = "fake-hash@1"
    model = "fake-token-hash-bag"
    version = "1"

    def availability(self) -> dict[str, Any]:
        return {"available": True, "external": False,
                "reason": None,
                "note": "deterministic FAKE embedder — proves the Phase 6 "
                        "seams; a real local embedding model is a separate "
                        "approved gate"}

    def identity_hash(self) -> str:
        ident = f"{self.id}|{self.model}|{self.version}|d{VECTOR_DIMENSIONS}"
        return hashlib.sha256(ident.encode("utf-8")).hexdigest()

    def embed(self, texts: list[str]) -> list[list[float]]:
        out = []
        for text in texts:
            vector = [0.0] * VECTOR_DIMENSIONS
            for token in psearch.tokenize(text):
                digest = hashlib.sha256(token.encode("utf-8")).digest()
                slot = digest[0] % VECTOR_DIMENSIONS
                sign = 1.0 if digest[1] % 2 == 0 else -1.0
                vector[slot] += sign
            norm = math.sqrt(sum(v * v for v in vector)) or 1.0
            out.append([round(v / norm, 8) for v in vector])
        return out


_BACKENDS: dict[str, Any] = {FakeHashEmbedder.id: FakeHashEmbedder()}


def ids() -> list[str]:
    return sorted(_BACKENDS)


def get(backend_id: str) -> Any | None:
    return _BACKENDS.get(backend_id)


def availability_all() -> list[dict[str, Any]]:
    out = []
    for backend_id in ids():
        backend = _BACKENDS[backend_id]
        out.append({"id": backend_id, "model": backend.model,
                    "version": backend.version,
                    **backend.availability()})
    return out


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def vector_index_path(pid: str) -> Path:
    return ps.project_dir(pid) / "search" / "vector-index.json"


def get_vector_index(pid: str) -> dict[str, Any] | None:
    return ps._read_json(vector_index_path(pid))


def build_vector_index(pid: str, *, backend_id: str = FakeHashEmbedder.id,
                       by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Explicit, versioned rebuild. Requires a current lexical index — the
    corpus definition lives there (§12.4) and is reused verbatim, so the
    two views can never disagree about what is searchable."""
    if ps.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    backend = get(backend_id)
    if backend is None:
        return False, {"code": "UNKNOWN_BACKEND",
                       "detail": f"no embedding backend {backend_id!r}; "
                                 f"available: {', '.join(ids())}"}
    if not backend.availability().get("available"):
        return False, {"code": "BACKEND_UNAVAILABLE",
                       "detail": backend.availability().get("reason")}
    index = psearch.get_index(pid)
    if index is None:
        return False, {"code": "INDEX_ABSENT",
                       "detail": "build the lexical index first — it defines "
                                 "the corpus the vector index embeds"}

    entries = index["entries"]
    previews = [entry["preview"] for entry in entries]
    vectors = backend.embed(previews)
    record = {
        "kind": "project-vector-index", "schema_version": 1,
        "project_id": pid, "built_at": _now(), "by": by,
        "backend": {"id": backend.id, "model": backend.model,
                    "version": backend.version,
                    "identity_hash": backend.identity_hash(),
                    "dimensions": VECTOR_DIMENSIONS},
        "lexical_built_at": index["built_at"],
        "chunk_count": len(entries),
        "vectors": [{"chunk_id": entry["chunk_id"], "vector": vector}
                    for entry, vector in zip(entries, vectors)],
    }
    ps._write_json(vector_index_path(pid), record)
    ps._audit("vector_index", f"{pid} backend={backend.id} "
                              f"chunks={len(entries)}")
    return True, {k: v for k, v in record.items() if k != "vectors"}


def semantic_search(pid: str, query: str, *, limit: int = 10,
                    backend_id: str = FakeHashEmbedder.id,
                    ) -> tuple[bool, dict[str, Any]]:
    """Cosine similarity over the versioned vector index. Refuses on any
    backend-identity mismatch instead of silently reusing stale vectors."""
    if ps.get_project(pid) is None:
        return False, {"detail": f"unknown project {pid}"}
    backend = get(backend_id)
    if backend is None:
        return False, {"code": "UNKNOWN_BACKEND",
                       "detail": f"no embedding backend {backend_id!r}"}
    vindex = get_vector_index(pid)
    if vindex is None:
        return False, {"code": "VECTOR_INDEX_ABSENT",
                       "detail": "no vector index — build it explicitly "
                                 "(POST …/search/vector-index)"}
    recorded = vindex.get("backend") or {}
    if recorded.get("identity_hash") != backend.identity_hash():
        return False, {"code": "VECTOR_INDEX_STALE",
                       "detail": f"vector index was built by "
                                 f"{recorded.get('id')} "
                                 f"({recorded.get('identity_hash', '')[:16]}…) "
                                 f"but the current backend is {backend.id} "
                                 f"({backend.identity_hash()[:16]}…) — "
                                 "rebuild explicitly; nothing is reused "
                                 "silently"}
    index = psearch.get_index(pid)
    if index is None or index["built_at"] != vindex.get("lexical_built_at"):
        return False, {"code": "VECTOR_INDEX_STALE",
                       "detail": "the lexical index changed since the vector "
                                 "index was built — rebuild the vector index "
                                 "explicitly"}

    query_vector = backend.embed([query or ""])[0]
    by_chunk = {entry["chunk_id"]: entry for entry in index["entries"]}
    limit = max(1, min(int(limit), psearch.MAX_RESULTS))

    scored = []
    for row in vindex["vectors"]:
        entry = by_chunk.get(row["chunk_id"])
        if entry is None:
            continue
        similarity = round(sum(a * b for a, b in
                               zip(query_vector, row["vector"])),
                           SIM_DECIMALS)
        if similarity > 0:
            scored.append((similarity, entry))
    scored.sort(key=lambda pair: (-pair[0], pair[1]["chunk_id"]))

    results = []
    for similarity, entry in scored[:limit]:
        results.append({
            "similarity": similarity,
            "chunk_id": entry["chunk_id"],
            "asset_id": entry["source"].get("asset_id"),
            "folder_id": entry["source"].get("folder_id"),
            "relpath": entry["source"].get("relpath"),
            "name": entry["source"]["name"],
            "source_sha256": entry["source"]["sha256"],
            "lines": [entry["start_line"], entry["end_line"]],
            "pages": entry.get("pages"),
            "preview": entry["preview"],
            "backend": {"id": backend.id, "model": backend.model,
                        "version": backend.version,
                        "identity_hash": backend.identity_hash()},
        })
    return True, {"query": query, "backend": backend.id,
                  "index_built_at": vindex["built_at"],
                  "results": results}
