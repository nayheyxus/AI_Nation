"""Read-only Control Center bridge to landed Studio spine.

Studio remains system-of-record. This adapter only observes providers,
capabilities, and job/artifact metadata. No generate / POST / download.

Note (advisory): constructing StudioOpsService still uses StudioEngine, which
creates runtime work/resource dirs. Pure module import of this adapter does not
mkdir; runtime dirs appear when default_service()/StudioOpsService is built.
Observational list/get prefer HistoryStore reads and do not require generate.
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Query

# Studio package root (studio_spine lives under studio/)
_REPO_ROOT = Path(__file__).resolve().parents[2]
_STUDIO_ROOT = _REPO_ROOT / "studio"
if str(_STUDIO_ROOT) not in sys.path:
    sys.path.insert(0, str(_STUDIO_ROOT))

from studio_spine.engine import StudioEngine  # noqa: E402
from studio_spine.history import CorruptHistoryError, HistoryStore  # noqa: E402
from studio_spine.models import JobRecord  # noqa: E402

MEDIA_TYPES = ("image", "audio", "video", "3d")
MAX_JOBS_LIMIT = 100
DEFAULT_JOBS_LIMIT = 20
# Cap how many raw index rows we pull before dedupe (bounds work).
MAX_INDEX_SCAN = 50_000
JOB_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

# Path-ish keys stripped from observational JobRecord / capabilities responses.
_PATH_KEYS = frozenset(
    {
        "output_path",
        "provider_output_path",
        "history_path",
        "input_paths",
        "path",
        "artifact_path",
        "source",
        "wan_root",
        "qwen_root",
        "trellis_root",
        "markers",
        "checkpoint_dirs_found",
    }
)

_ABS_PATH_RE = re.compile(
    r"(?i)(^([a-z]:[\\/]|/|\\\\)|[\\/].*\.(safetensors|exe|gguf|ckpt|bin)$)"
)

# Substring path tokens redacted in place (B6). Keep useful prefixes like
# "VENV_MISSING: " -- never null a whole failure_reason that contains a path.
_PATH_SUBSTRING_RE = re.compile(
    r"""(?ix)
    (?:
      # Windows drive-absolute: <local-path>\... or <local-path>/...
      [A-Za-z]:[\\/][^\s'"`,;\]\)<>|\n\r]+
      |
      # UNC \\server\share\...
      \\\\[^\s'"`,;\]\)<>|\n\r]+
      |
      # POSIX absolute with 2+ segments (avoid URL schemes via lookbehind)
      (?<![A-Za-z0-9:])/(?:[\w.+-]+/){1,}[\w.+-]*
      |
      # Sensitive path-ish tokens even without a drive letter
      (?:[^\s'"`,;\]\)<>|\n\r]*[\\/])?
      (?:\.venv|Scripts[\\/]python\.exe|bin[\\/]python|
         model\.safetensors|wan_root)
      (?:[\\/][^\s'"`,;\]\)<>|\n\r]*)*
    )
    """
)

_PATH_REDACTED = "<path redacted>"


def _load_studio_config(config: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    cfg: dict[str, Any] = {}
    env_cfg = os.environ.get("STUDIO_CONFIG_PATH")
    default_cfg = _STUDIO_ROOT / "studio_config.json"
    path = Path(env_cfg) if env_cfg else default_cfg
    if path.is_file():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                cfg.update(loaded)
        except (OSError, ValueError, TypeError):
            pass
    if config:
        cfg.update(config)
    # Observational defaults: mock video stays off unless explicitly enabled.
    cfg.setdefault("allow_mock_video", False)
    cfg.setdefault("spine_root", str(_STUDIO_ROOT))
    return cfg


def _resolve_runtime(config: dict[str, Any], runtime_root: Optional[Path] = None) -> Path:
    if runtime_root is not None:
        return Path(runtime_root)
    env = os.environ.get("STUDIO_RUNTIME_ROOT")
    if env:
        return Path(env)
    if config.get("runtime_root"):
        return Path(str(config["runtime_root"]))
    return _STUDIO_ROOT / "studio_runtime"


def classify_provider_status(ok: bool, reason: str) -> str:
    """Map Studio availability into AVAILABLE / UNAVAILABLE / DEFERRED."""
    if ok:
        return "AVAILABLE"
    text = reason or ""
    low = text.lower()
    deferred_markers = (
        "deferred",
        "voicedesign",
        "voice design",
        "not wrapped",
        "register afterward",
        "stub",
        "comfy_workflow_only",
        "no headless cli",
        "live clone",
        "live invoke",
    )
    if any(m in low for m in deferred_markers):
        return "DEFERRED"
    return "UNAVAILABLE"


def validate_job_id(job_id: str) -> str:
    """Refuse malformed / traversal job ids. Raises HTTPException."""
    if job_id is None or not isinstance(job_id, str):
        raise HTTPException(status_code=400, detail="malformed job_id")
    raw = job_id.strip()
    if not raw or raw != job_id:
        raise HTTPException(status_code=400, detail="malformed job_id")
    if any(ch in raw for ch in ("/", "\\", "\x00", "<", ">", "|", "?", "*")):
        raise HTTPException(status_code=400, detail="malformed job_id")
    if ".." in raw or not JOB_ID_RE.match(raw):
        raise HTTPException(status_code=400, detail="malformed job_id")
    return raw


def _looks_like_abs_path(text: str) -> bool:
    """True when the whole string is (or clearly embeds) a filesystem path.

    Used for dict-key drop / list-item drop / gpu_name nulling. Failure-reason
    strings use _redact_path_substrings instead so prefixes stay visible (B6).
    """
    if not text or not isinstance(text, str):
        return False
    s = text.strip()
    if len(s) < 2:
        return False
    if s.startswith(("/", "\\")):
        return True
    if len(s) >= 3 and s[1] == ":" and s[2] in ("/", "\\"):
        return True
    if "\\" in s and any(
        tok in s.lower()
        for tok in (".venv", "python.exe", "model.safetensors", "wan_root", "scripts\\")
    ):
        return True
    return bool(_ABS_PATH_RE.search(s))


def _redact_path_substrings(text: str) -> str:
    """Replace abs-path / sensitive path tokens in place; keep non-path text.

    Examples:
      VENV_MISSING: <local-path>\...\\python.exe  -> VENV_MISSING: <path redacted>
      traceback with mid-string /opt/...   -> prefix kept, path token redacted
    Never returns None solely because a path was present.
    """
    if not text or not isinstance(text, str):
        return text
    return _PATH_SUBSTRING_RE.sub(_PATH_REDACTED, text)


def _strip_paths(value: Any) -> Any:
    """Recursively drop path keys and redact path substrings in string leaves.

    B6: string values are redacted in place (not nulled). Dict keys that are
    themselves abs paths / known path fields are still dropped. List items that
    are pure abs-path strings are dropped (capabilities layout scrub).
    """
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            if k in _PATH_KEYS:
                continue
            if isinstance(k, str) and _looks_like_abs_path(k):
                continue
            out[k] = _strip_paths(v)
        return out
    if isinstance(value, list):
        cleaned = []
        for v in value:
            if isinstance(v, str) and _looks_like_abs_path(v):
                # Pure path list items (capabilities layout) are dropped.
                # Mixed strings with prefixes are kept after substring redaction.
                red = _redact_path_substrings(v).strip()
                leftover = red.replace(_PATH_REDACTED, "").strip()
                if leftover:
                    cleaned.append(red)
                continue
            cleaned.append(_strip_paths(v))
        return cleaned
    if isinstance(value, str):
        return _redact_path_substrings(value)
    return value


def _path_under_root(path: Path, root: Path) -> bool:
    try:
        resolved = path.resolve()
        root_res = root.resolve()
        return resolved == root_res or root_res in resolved.parents
    except OSError:
        return False


def _artifact_filename(record: JobRecord) -> Optional[str]:
    for candidate in (record.output_path, record.provider_output_path):
        if candidate:
            name = Path(str(candidate)).name
            if name and name not in (".", ".."):
                return name
    return None


def _artifact_size_bytes(record: JobRecord, runtime_root: Path) -> Optional[int]:
    """Best-effort size from Studio artifact.json / file; never expose path.

    Reads are contained under runtime_root (advisory containment).
    """
    runtime_root = Path(runtime_root)
    if record.output_path:
        try:
            out = Path(record.output_path)
            if _path_under_root(out, runtime_root):
                meta = out.parent / "artifact.json"
                if meta.is_file() and _path_under_root(meta, runtime_root):
                    data = json.loads(meta.read_text(encoding="utf-8"))
                    size = data.get("bytes")
                    if isinstance(size, int) and size >= 0:
                        return size
                if out.is_file():
                    return int(out.stat().st_size)
        except (OSError, ValueError, TypeError):
            pass
    if record.job_id and record.media_type:
        dest_dir = Path(runtime_root) / "artifacts" / record.media_type / record.job_id
        meta = dest_dir / "artifact.json"
        try:
            if meta.is_file() and _path_under_root(meta, runtime_root):
                data = json.loads(meta.read_text(encoding="utf-8"))
                size = data.get("bytes")
                if isinstance(size, int) and size >= 0:
                    return size
        except (OSError, ValueError, TypeError):
            pass
    return None


def _artifact_count(record: JobRecord) -> int:
    if record.artifact_hash or record.output_path:
        return 1
    return 0


def _safe_history_get(history: HistoryStore, job_id: str) -> JobRecord | None:
    """Return JobRecord, None if missing, raise HTTPException 422 if corrupt."""
    try:
        return history.get(job_id)
    except CorruptHistoryError as exc:
        raise HTTPException(status_code=422, detail=str(exc) or "corrupt job record") from exc


class StudioOpsService:
    """Thin observational facade over StudioEngine / registry / history."""

    def __init__(
        self,
        *,
        runtime_root: Optional[Path] = None,
        config: Optional[dict[str, Any]] = None,
        engine: Optional[StudioEngine] = None,
    ):
        self.config = _load_studio_config(config)
        self.runtime_root = _resolve_runtime(self.config, runtime_root)
        self.config.setdefault("runtime_root", str(self.runtime_root))
        if engine is not None:
            self.engine = engine
        else:
            self.engine = StudioEngine(self.runtime_root, self.config)
        self.history: HistoryStore = self.engine.history
        self.registry = self.engine.registry

    def providers(self) -> dict[str, Any]:
        caps = self.engine.probe()
        caps_d = caps.to_dict()
        by_media: dict[str, list[dict[str, Any]]] = {m: [] for m in MEDIA_TYPES}
        inventory: list[dict[str, Any]] = []
        for provider in self.registry.all():
            ok, reason = provider.is_available(caps_d)
            status = classify_provider_status(ok, reason)
            entry = {
                "provider_id": provider.provider_id,
                "media_type": provider.media_type,
                "status": status,
                "available": bool(ok),
                "reason": reason,
            }
            inventory.append(entry)
            media = provider.media_type if provider.media_type in by_media else None
            if media:
                by_media[media].append(entry)
        return {
            "schema_version": "StudioProviderInventoryV1",
            "allow_mock_video": bool(caps.allow_mock_video),
            "by_media_type": by_media,
            "providers": inventory,
        }

    def capabilities(self) -> dict[str, Any]:
        # Hardware-agnostic: delegate entirely to Studio probe; no Desktop/MSI/X1/Mac topology.
        caps = self.engine.probe()
        payload = caps.to_dict()
        # B2: strip filesystem layout / absolute provider roots from observational JSON.
        controlled = _strip_paths(payload)
        if isinstance(controlled, dict):
            # Strip hostname / path-like gpu leakage from the public capabilities view.
            controlled.pop("hostname", None)
            gpu = controlled.get("gpu_name")
            if isinstance(gpu, str) and _looks_like_abs_path(gpu):
                controlled["gpu_name"] = None
        return {
            "schema_version": "StudioCapabilitiesV1",
            "source": "studio_spine.capability.probe_node",
            "studio_bridge": {"mounted": True, "reason": "ok"},
            "capabilities": controlled,
        }

    def list_jobs(self, limit: int = DEFAULT_JOBS_LIMIT) -> dict[str, Any]:
        if limit < 1:
            raise HTTPException(status_code=400, detail="limit must be >= 1")
        if limit > MAX_JOBS_LIMIT:
            raise HTTPException(
                status_code=400,
                detail=f"limit exceeds safe max ({MAX_JOBS_LIMIT})",
            )
        # Index is append-ordered (every state transition). Newest-first, then
        # B1: dedupe by job_id (newest wins) BEFORE limit slice.
        rows = self.history.list_jobs(limit=MAX_INDEX_SCAN)
        rows = list(reversed(rows))
        seen: set[str] = set()
        deduped: list[dict[str, Any]] = []
        skipped_invalid = 0
        skipped_corrupt = 0
        for row in rows:
            job_id = row.get("job_id")
            if not isinstance(job_id, str):
                skipped_invalid += 1
                continue
            # B4: validate every job_id from index before get / return.
            try:
                jid = validate_job_id(job_id)
            except HTTPException:
                skipped_invalid += 1
                continue
            if jid in seen:
                continue
            seen.add(jid)
            deduped.append(row)
            if len(deduped) >= limit:
                break

        jobs: list[dict[str, Any]] = []
        for row in deduped:
            job_id = row["job_id"]
            try:
                jid = validate_job_id(job_id)
            except HTTPException:
                skipped_invalid += 1
                continue
            try:
                record = self.history.get(jid)
            except CorruptHistoryError:
                # B3: skip corrupt records; listing must not 500.
                skipped_corrupt += 1
                continue
            if record is None:
                jobs.append(
                    _strip_paths(
                        {
                            "job_id": jid,
                            "media_type": row.get("media_type"),
                            "state": row.get("state"),
                            "provider_id": None,
                            "timestamps": {},
                            "duration_s": None,
                            "artifact_count": 0,
                            "failure_reason": None,
                        }
                    )
                )
                continue
            # B6 residual: assemble then _strip_paths (class-close; list==detail redaction
            # for failure_reason, model_identity, and any future string leaves).
            jobs.append(
                _strip_paths(
                    {
                        "job_id": record.job_id,
                        "media_type": record.media_type,
                        "state": record.state,
                        "provider_id": record.provider_id,
                        "timestamps": dict(record.timestamps or {}),
                        "duration_s": record.duration_s,
                        "artifact_count": _artifact_count(record),
                        "failure_reason": record.failure_reason,
                        "model_identity": record.model_identity,
                    }
                )
            )
        return {
            "schema_version": "StudioJobListV1",
            "limit": limit,
            "count": len(jobs),
            "jobs": jobs,
            "partial": bool(skipped_corrupt or skipped_invalid),
            "skipped_corrupt": skipped_corrupt,
            "skipped_invalid": skipped_invalid,
        }

    def get_job(self, job_id: str) -> dict[str, Any]:
        jid = validate_job_id(job_id)
        record = _safe_history_get(self.history, jid)
        if record is None:
            raise HTTPException(status_code=404, detail="job not found")
        raw = record.to_dict()
        controlled = _strip_paths(raw)
        controlled["artifact_count"] = _artifact_count(record)
        controlled["artifact_filename"] = _artifact_filename(record)
        for k in ("output_path", "provider_output_path", "history_path"):
            controlled.pop(k, None)
        if isinstance(controlled.get("request_snapshot"), dict):
            controlled["request_snapshot"].pop("input_paths", None)
        return {
            "schema_version": "StudioJobRecordV1",
            "job": controlled,
        }

    def get_artifacts(self, job_id: str) -> dict[str, Any]:
        jid = validate_job_id(job_id)
        record = _safe_history_get(self.history, jid)
        if record is None:
            raise HTTPException(status_code=404, detail="job not found")
        artifacts: list[dict[str, Any]] = []
        if _artifact_count(record) > 0:
            artifacts.append(
                {
                    "filename": _artifact_filename(record),
                    "media_type": record.media_type,
                    "size_bytes": _artifact_size_bytes(record, self.runtime_root),
                    "sha256": record.artifact_hash,
                    "dimensions": record.dimensions,
                    "duration_s": record.duration_s,
                    "fps": record.fps,
                    "frame_count": record.frame_count,
                }
            )
        return {
            "schema_version": "StudioJobArtifactsV1",
            "job_id": jid,
            "artifacts": artifacts,
            "download": False,
        }


def build_router(service: StudioOpsService) -> APIRouter:
    router = APIRouter(prefix="/api/studio", tags=["AI NATION Studio (read-only)"])

    @router.get("/providers")
    def providers():
        return service.providers()

    @router.get("/capabilities")
    def capabilities():
        return service.capabilities()

    @router.get("/jobs")
    def jobs(limit: int = Query(DEFAULT_JOBS_LIMIT, ge=1, le=MAX_JOBS_LIMIT)):
        return service.list_jobs(limit=limit)

    @router.get("/jobs/{job_id}")
    def job(job_id: str):
        return service.get_job(job_id)

    @router.get("/jobs/{job_id}/artifacts")
    def artifacts(job_id: str):
        return service.get_artifacts(job_id)

    return router


def default_service() -> StudioOpsService:
    return StudioOpsService()


def default_router() -> APIRouter:
    return build_router(default_service())
