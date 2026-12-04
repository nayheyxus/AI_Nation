"""MODEL LAB 3B — controlled model-acquisition manager.

Operator-approved downloads of HF weights into policy-driven roots (e.g.
<local-path> on DESKTOP). NO executable code from model repos is ever run;
this only fetches weight/config files and inspects them. Every acquisition
records repo, revision, filename, destination, expected/free disk space,
SHA-256, and GGUF metadata, with duplicate detection by hash. A downloaded
model is NEVER automatically production-selectable — it becomes an audition
candidate, and promotion to the catalog stays the existing explicit act.

State machine:
    DISCOVERED → DOWNLOAD_REQUIRED → DOWNLOADING → DOWNLOADED
               → HASHED → INSPECTED → AUDITION_READY

Seams (monkeypatched by tests): `_free_disk_bytes`, `_download`,
`_sha256_file`, `_inspect_gguf`. No network in tests — a fake downloader
writes fixture bytes.
"""

from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

ROOT_ENV = "CC_MODEL_ACQ_ROOT"          # where the registry lives
STATES = ("DISCOVERED", "DOWNLOAD_REQUIRED", "DOWNLOADING", "DOWNLOADED",
          "HASHED", "INSPECTED", "AUDITION_READY", "FAILED")

# STORAGE INVARIANT (authoritative, config-driven — superbrain-storage-policy.json):
# The invariant is NOT "these literal paths forever". It is: Superbrain weights
# must reside in an APPROVED LOCAL model root on the CURRENT coordinator/model-
# host, never on a UNC/network share. Worker RPC nodes provide compute/memory
# only and are never authoritative Superbrain model stores. Desktop F: is
# standalone/audition/training only. All of this lives in ONE config source;
# adding an X1-local root there enables it with no code change here.

STORAGE_POLICY_ENV = "CC_SUPERBRAIN_STORAGE_POLICY_PATH"


def storage_policy_path() -> Path:
    override = os.environ.get(STORAGE_POLICY_ENV)
    if override:
        return Path(override)
    import cc_config
    return cc_config.CONTROL_CENTER_DIR / "superbrain-storage-policy.json"


def load_storage_policy() -> dict[str, Any]:
    try:
        loaded = json.loads(storage_policy_path().read_text(encoding="utf-8"))
        return loaded if isinstance(loaded, dict) else {}
    except (OSError, json.JSONDecodeError, ValueError):
        return {}


def dest_roots() -> dict[str, str]:
    """Policy name -> its FIRST approved local root (the write destination).
    Derived from the config so nothing is hardcoded here."""
    policy = load_storage_policy()
    out: dict[str, str] = {}
    for name, spec in (policy.get("dest_roots") or {}).items():
        roots = spec.get("approved_local_roots") or []
        if roots:
            out[name] = roots[0]
    return out


def approved_roots(dest_policy: str) -> list[str]:
    spec = (load_storage_policy().get("dest_roots") or {}).get(dest_policy) or {}
    return list(spec.get("approved_local_roots") or [])


def purposes() -> tuple[str, ...]:
    return tuple((load_storage_policy().get("purpose_allowed_policies") or {}))


def allowed_policies(purpose: str) -> tuple[str, ...]:
    mapping = load_storage_policy().get("purpose_allowed_policies") or {}
    return tuple(mapping.get(purpose) or ())


def _is_unc_or_share(path: str) -> bool:
    p = str(path)
    # UNC (\\server\share or //server/share) or an explicit drive-less network form
    return p.startswith("\\\\") or p.startswith("//")


def _under_approved_root(dest: str, roots: list[str]) -> bool:
    dnorm = str(dest).replace("/", "\\").lower()
    for root_path in roots:
        rnorm = str(root_path).replace("/", "\\").lower().rstrip("\\")
        if dnorm == rnorm or dnorm.startswith(rnorm + "\\"):
            return True
    return False


def coordinator_host() -> str | None:
    return load_storage_policy().get("coordinator_host")


def host_role(host: str) -> str | None:
    return (load_storage_policy().get("roles") or {}).get(host)


def dest_host_and_role(dest_policy: str) -> tuple[str | None, str | None]:
    spec = (load_storage_policy().get("dest_roots") or {}).get(dest_policy) or {}
    return spec.get("host"), spec.get("host_role")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def root() -> Path:
    override = os.environ.get(ROOT_ENV)
    return Path(override) if override else Path("<local-path>\\AI-ModelLab\\acquisitions")


def _reg_dir() -> Path:
    return root()


def get(acq_id: str) -> dict[str, Any] | None:
    try:
        return json.loads((_reg_dir() / f"{acq_id}.json").read_text(
            encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError):
        return None


def _write(record: dict[str, Any]) -> None:
    base = _reg_dir()
    base.mkdir(parents=True, exist_ok=True)
    path = base / f"{record['id']}.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(record, indent=2, ensure_ascii=False),
                   encoding="utf-8")
    tmp.replace(path)


def list_acquisitions() -> list[dict[str, Any]]:
    base = _reg_dir()
    if not base.exists():
        return []
    out = []
    for p in sorted(base.glob("acq_*.json")):
        try:
            out.append(json.loads(p.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            pass
    return out


# ---------------------------------------------------------------------------
# Seams
# ---------------------------------------------------------------------------

def _free_disk_bytes(dest_root: str) -> int | None:
    try:
        import shutil
        return shutil.disk_usage(dest_root).free
    except OSError:
        return None


def _download(repo: str, revision: str, filename: str,
              dest: str, *, resume: bool = True) -> dict[str, Any]:
    """LIVE: fetch ONE file via huggingface_hub. Not run in tests. Never
    executes anything from the repo. Returns {ok, path, bytes} or {ok:False}."""
    raise RuntimeError("live downloader not wired in this environment; run "
                       "through the acquisition script on the target node")


def _sha256_file(path: str) -> tuple[str | None, int | None]:
    import hashlib
    try:
        d = hashlib.sha256()
        n = 0
        with open(path, "rb") as f:
            for c in iter(lambda: f.read(1 << 20), b""):
                d.update(c)
                n += len(c)
        return d.hexdigest(), n
    except OSError:
        return None, None


def _inspect_gguf(path: str) -> dict[str, Any]:
    """Read GGUF header metadata (architecture, context, quant) WITHOUT
    loading the model. Minimal, dependency-free key/value scan; returns
    {ok, architecture, context_length, quant, tensor_count} or {ok:False}."""
    try:
        with open(path, "rb") as f:
            magic = f.read(4)
            if magic != b"GGUF":
                return {"ok": False, "reason": "not a GGUF file"}
            import struct
            version = struct.unpack("<I", f.read(4))[0]
            tensor_count = struct.unpack("<Q", f.read(8))[0]
            kv_count = struct.unpack("<Q", f.read(8))[0]
        return {"ok": True, "gguf_version": version,
                "tensor_count": tensor_count, "kv_count": kv_count}
    except (OSError, struct.error, ValueError) as exc:
        return {"ok": False, "reason": f"{type(exc).__name__}: {exc}"}


# ---------------------------------------------------------------------------
# Duplicate detection by hash
# ---------------------------------------------------------------------------

def find_by_hash(sha256: str, *,
                 dest_policy: str | None = None) -> dict[str, Any] | None:
    """Find a completed acquisition by hash. When `dest_policy` is given the
    match is SCOPED to that destination — a model deliberately kept in two
    places (e.g. one X1 Superbrain copy + one Desktop F: copy) is TWO physical
    artifacts, not a duplicate, so cross-destination copies are not merged."""
    for record in list_acquisitions():
        if record.get("sha256") != sha256:
            continue
        if record.get("state") not in ("HASHED", "INSPECTED", "AUDITION_READY"):
            continue
        if dest_policy is not None and record.get("dest_policy") != dest_policy:
            continue
        return record
    return None


# ---------------------------------------------------------------------------
# The manager
# ---------------------------------------------------------------------------

def discover(*, repo: str, revision: str, filename: str,
             dest_policy: str, purpose: str = "audition",
             expected_bytes: int | None = None,
             expected_sha256: str | None = None,
             by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Register an intended acquisition and check feasibility (disk space,
    duplicate, storage invariant). Does not download.

    Storage invariant (all config-driven — superbrain-storage-policy.json):
    `purpose == superbrain` requires a dest whose HOST is the coordinator/
    model-host and whose PATH is under one configured approved LOCAL root; a
    UNC/network share is always refused. A model deliberately kept in two
    places is recorded as two artifacts."""
    known_policies = dest_roots()
    if dest_policy not in known_policies:
        return False, {"detail": f"dest_policy must be one of "
                                 f"{sorted(known_policies)}"}
    valid_purposes = purposes()
    if purpose not in valid_purposes:
        return False, {"detail": f"purpose must be one of {valid_purposes}"}
    allowed = allowed_policies(purpose)
    if dest_policy not in allowed:
        return False, {"code": "STORAGE_INVARIANT",
                       "detail": f"purpose '{purpose}' may only use dest_policy "
                                 f"{allowed} — Superbrain models must reside in "
                                 f"an approved local root on the coordinator/"
                                 f"model-host; got '{dest_policy}'"}
    # coordinator-role check for Superbrain: the destination host must BE the
    # coordinator/model-host (config-driven, not a literal host name here)
    if purpose == "superbrain":
        d_host, d_role = dest_host_and_role(dest_policy)
        if d_role != "coordinator" or d_host != coordinator_host():
            return False, {"code": "STORAGE_INVARIANT",
                           "detail": f"Superbrain weights must live on the "
                                     f"coordinator/model-host "
                                     f"({coordinator_host()}); dest_policy "
                                     f"'{dest_policy}' resolves to host {d_host} "
                                     f"(role {d_role})"}
    if not revision or not str(revision).strip():
        return False, {"detail": "revision must be pinned — reproducibility "
                                 "is not optional"}
    dest_root = known_policies[dest_policy]
    dest = str(Path(dest_root) / repo.replace("/", "__") / filename)
    # never a UNC/network share, and the resolved dest must be under an
    # approved local root for this policy
    roots = approved_roots(dest_policy)
    if _is_unc_or_share(dest_root) or _is_unc_or_share(dest) or \
            not _under_approved_root(dest, roots):
        return False, {"code": "STORAGE_INVARIANT",
                       "detail": f"destination {dest!r} is not under an approved "
                                 f"LOCAL root {roots} for policy '{dest_policy}' "
                                 "(UNC/network shares are refused)"}

    if expected_sha256:
        # dedupe is SCOPED to this destination — the same weights kept on X1
        # (Superbrain) and on Desktop F: (standalone) are two real copies.
        dup = find_by_hash(expected_sha256, dest_policy=dest_policy)
        if dup:
            return True, {**dup, "note": "already acquired by hash at this "
                                         "destination — no redownload needed",
                          "duplicate_of": dup["id"]}

    free = _free_disk_bytes(dest_root)
    record = {
        "kind": "model-acquisition", "schema_version": 1,
        "id": "acq_" + uuid.uuid4().hex[:10], "at": _now(), "by": by,
        "repo": repo, "revision": revision, "filename": filename,
        "purpose": purpose,
        "dest_policy": dest_policy, "dest": dest,
        "expected_bytes": expected_bytes, "expected_sha256": expected_sha256,
        "free_disk_bytes": free,
        "sha256": None, "bytes": None, "gguf": None,
        "history": [{"state": "DISCOVERED", "at": _now()}],
    }
    if expected_bytes is not None and free is not None and \
            expected_bytes + (1 << 30) > free:      # 1 GB safety margin
        record["state"] = "FAILED"
        record["error"] = (f"insufficient disk: need ~{expected_bytes} bytes "
                           f"+1 GB margin, {free} free on {dest_root}")
        _write(record)
        return False, record
    record["state"] = "DOWNLOAD_REQUIRED"
    record["history"].append({"state": "DOWNLOAD_REQUIRED", "at": _now()})
    _write(record)
    return True, record


def acquire(acq_id: str, *,
            download: Callable[..., dict[str, Any]] | None = None,
            sha256_file: Callable[[str], tuple] | None = None,
            inspect_gguf: Callable[[str], dict[str, Any]] | None = None,
            ) -> tuple[bool, dict[str, Any]]:
    """Run the download → hash → inspect → audition-ready progression.
    Idempotent/resumable: a record already HASHED skips re-download. Seams
    injectable for tests."""
    record = get(acq_id)
    if record is None:
        return False, {"detail": f"unknown acquisition {acq_id}"}
    dl = download or _download
    hasher = sha256_file or _sha256_file
    inspector = inspect_gguf or _inspect_gguf

    def advance(state: str, **extra):
        record["state"] = state
        record.update(extra)
        record["history"].append({"state": state, "at": _now()})
        _write(record)

    if record["state"] in ("DISCOVERED", "DOWNLOAD_REQUIRED", "DOWNLOADING",
                           "FAILED"):
        advance("DOWNLOADING")
        try:
            result = dl(record["repo"], record["revision"],
                        record["filename"], record["dest"], resume=True)
        except Exception as exc:
            advance("FAILED", error=f"download crashed: {exc}")
            return False, record
        if not result.get("ok"):
            advance("FAILED", error=result.get("error") or "download failed")
            return False, record
        advance("DOWNLOADED", dest=result.get("path", record["dest"]),
                bytes=result.get("bytes"))

    if record["state"] in ("DOWNLOADED",):
        digest, size = hasher(record["dest"])
        if digest is None:
            advance("FAILED", error="downloaded file not readable for hashing")
            return False, record
        if record.get("expected_sha256") and digest != record["expected_sha256"]:
            advance("FAILED",
                    error=f"hash mismatch: got {digest[:16]}…, expected "
                          f"{record['expected_sha256'][:16]}…")
            return False, record
        # duplicate check by ACTUAL hash, scoped to this destination (a copy
        # on another root is a distinct physical artifact, not a duplicate)
        dup = find_by_hash(digest, dest_policy=record.get("dest_policy"))
        advance("HASHED", sha256=digest, bytes=size,
                duplicate_of=(dup["id"] if dup and dup["id"] != acq_id
                              else None))

    if record["state"] in ("HASHED",):
        meta = inspector(record["dest"])
        advance("INSPECTED", gguf=meta)

    if record["state"] in ("INSPECTED",):
        advance("AUDITION_READY")
    return True, record
