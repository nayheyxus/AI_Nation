"""TRAINING Phase 3 — artifact registry, lineage, taint, export/promotion.

The registry FEEDS the existing model catalog; it never duplicates it
(training/ARCHITECTURE.md §6). Lineage is ids all the way down:

    source → record → dataset_version → job → adapter → eval_run → export

and every artifact carries SHA-256 where bytes exist. Tainted lineage
propagates FORWARD: a revoked source taints its dataset versions
(training_datasets), and this module marks every adapter trained on a
tainted version — and that adapter's exports — `tainted_lineage: true`.
Nothing is deleted; the operator can see exactly what to retire.

Promotion (§6.3) is the ONLY path from training into the model catalog, and
it is an explicit operator act: it appends a catalog entry with a full
`provenance` block, `known_good: false`, and `selectable: false` (a fresh
export has no known-good distributed preset — it earns one the same way
every catalog model does). Availability is then probed live by the model
manager like any other entry. No code path promotes automatically, on any
signal, ever. Phase 3 performs no real GGUF conversion: `record_export`
registers and hashes a file that already exists (fixtures, in tests).

Storage:
    <project>/adapters/<adp_id>/adapter.json
    <root>/registry.json                       global id → {project, kind}
"""

from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from adapters import training_backends as tb
from adapters import training_datasets as td
from adapters import training_projects as tp


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _adapters_dir(pid: str) -> Path:
    return tp.project_dir(pid) / "adapters"


def _index_path() -> Path:
    return tp.root() / "registry.json"


def _index() -> dict[str, Any]:
    try:
        obj = json.loads(_index_path().read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else {}
    except (OSError, json.JSONDecodeError, ValueError):
        return {}


def _index_add(artifact_id: str, pid: str, kind: str) -> None:
    table = _index()
    table[artifact_id] = {"project": pid, "kind": kind}
    tp._write_json(_index_path(), table)


def get_adapter(pid: str, adapter_id: str) -> dict[str, Any] | None:
    try:
        obj = json.loads((_adapters_dir(pid) / adapter_id / "adapter.json")
                         .read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else None
    except (OSError, json.JSONDecodeError, ValueError):
        return None


def _write_adapter(pid: str, record: dict[str, Any]) -> None:
    tp._write_json(_adapters_dir(pid) / record["id"] / "adapter.json", record)


def list_adapters(pid: str) -> list[dict[str, Any]]:
    base = _adapters_dir(pid)
    if not base.exists():
        return []
    out = []
    for entry in sorted(base.iterdir()):
        record = get_adapter(pid, entry.name)
        if record:
            out.append(record)
    return out


# ---------------------------------------------------------------------------
# Registration — called when a job COMPLETEs (registration is bookkeeping;
# it is NOT adoption and NOT promotion)
# ---------------------------------------------------------------------------

def register_from_job(pid: str, job: dict[str, Any]) -> dict[str, Any] | None:
    """Create the adapter record for a COMPLETE job: lineage ids, artifact
    hashes (already computed at collection), and the dataset's taint status
    AS OF NOW."""
    if job.get("state") != "COMPLETE":
        return None
    spec = job.get("spec") or {}
    backend = tb.get(str(spec.get("backend") or ""))
    dataset_version = str(spec.get("dataset_version") or "")
    view = td.dataset_view(pid, dataset_version) or {}
    adapter_id = "adp_" + uuid.uuid4().hex[:8]
    record = {
        "kind": "training-adapter", "schema_version": 1,
        "id": adapter_id, "project_id": pid,
        "job_id": job["id"],
        "base_model": spec.get("base_model"),
        "dataset_version": dataset_version,
        "adapter_format": (backend.capabilities().get("adapter_format")
                           if backend else None),
        "files": [{"path": a.get("path"), "sha256": a.get("sha256"),
                   "bytes": a.get("bytes")}
                  for a in job.get("artifacts") or []],
        "created_at": _now(),
        "tainted_lineage": bool(view.get("tainted")),
        "eval_runs": [],
        "verdict": None,
        "exports": [],
    }
    _write_adapter(pid, record)
    _index_add(adapter_id, pid, "adapter")
    tp._audit("register_adapter", f"{pid}/{adapter_id} job={job['id']}")
    return record


def attach_eval(pid: str, adapter_id: str, eval_id: str) -> None:
    record = get_adapter(pid, adapter_id)
    if record is None:
        return
    if eval_id not in record["eval_runs"]:
        record["eval_runs"].append(eval_id)
        _write_adapter(pid, record)


def record_verdict(pid: str, adapter_id: str | None, value: str) -> bool:
    """Mirror the eval verdict onto the adapter record. This is bookkeeping
    of an already-attributed human verdict — it adopts nothing by itself.

    Returns True on success. Returns False if adapter_id was named but the
    adapter record could not be updated (fail closed for set_verdict).
    """
    if not adapter_id:
        return True
    record = get_adapter(pid, adapter_id)
    if record is None:
        return False
    record["verdict"] = value
    _write_adapter(pid, record)
    return True


# ---------------------------------------------------------------------------
# Taint propagation — forward through descendants, nothing deleted
# ---------------------------------------------------------------------------

def propagate_taint(pid: str, tainted_versions: list[str],
                    source_id: str) -> list[str]:
    """Mark every adapter trained on a now-tainted dataset version, and each
    of its exports. Returns the affected adapter ids."""
    affected = []
    for record in list_adapters(pid):
        if record.get("dataset_version") in tainted_versions and \
                not record.get("tainted_lineage"):
            record["tainted_lineage"] = True
            record["taint"] = {"at": _now(), "source_id": source_id,
                               "via_dataset": record.get("dataset_version")}
            for export in record.get("exports") or []:
                export["tainted_lineage"] = True
            _write_adapter(pid, record)
            affected.append(record["id"])
    if affected:
        tp._audit("taint_adapters", f"{pid} {','.join(affected)} "
                                    f"via source {source_id}")
    return affected


# ---------------------------------------------------------------------------
# Lineage — walkable by id, hashes attached where bytes exist
# ---------------------------------------------------------------------------

def lineage(pid: str, adapter_id: str) -> dict[str, Any] | None:
    record = get_adapter(pid, adapter_id)
    if record is None:
        return None
    from adapters import training_jobs as tj
    job = tj.job_view(record["job_id"]) if record.get("job_id") else None
    dataset = td.dataset_view(pid, str(record.get("dataset_version") or ""))
    record_rows = []
    sources = {}
    if dataset:
        listed = (dataset.get("records") or {})
        all_ids = list(listed.get("train") or []) + list(listed.get("val") or [])
        records = tp.load_records(pid)
        for rid in all_ids:
            row = records.get(rid) or {}
            origin = row.get("origin") or {}
            record_rows.append({"id": rid, "status": row.get("status"),
                                "origin_kind": origin.get("kind"),
                                "source_id": origin.get("source_id")})
            sid = origin.get("source_id")
            if sid and sid not in sources:
                src = tp.get_source(pid, sid) or {}
                sources[sid] = {"id": sid,
                                "sha256": (src.get("files") or [{}])[0].get("sha256"),
                                "revoked": src.get("revoked"),
                                "why_included": src.get("why_included")}
    return {
        "adapter": {"id": record["id"], "files": record.get("files"),
                    "tainted_lineage": record.get("tainted_lineage"),
                    "verdict": record.get("verdict")},
        "job": ({"id": job["id"], "state": job["state"],
                 "base_model": (job.get("spec") or {}).get("base_model")}
                if job else None),
        "dataset": ({"id": dataset["id"], "tainted": dataset.get("tainted"),
                     "counts": dataset.get("counts"),
                     "source_hashes": dataset.get("source_hashes")}
                    if dataset else None),
        "records": record_rows,
        "sources": sorted(sources.values(), key=lambda s: s["id"]),
        "eval_runs": record.get("eval_runs") or [],
        "exports": record.get("exports") or [],
    }


# ---------------------------------------------------------------------------
# Exports — register + hash an existing artifact file (no conversion here)
# ---------------------------------------------------------------------------

def record_export(pid: str, adapter_id: str, *, path: str,
                  export_kind: str = "gguf",
                  sha256: str | None = None, bytes_len: int | None = None,
                  by: str = "operator") -> tuple[bool, dict[str, Any]]:
    record = get_adapter(pid, adapter_id)
    if record is None:
        return False, {"detail": f"unknown adapter {adapter_id}"}
    # An export's bytes may live on a training NODE, not the control plane. In
    # that case the node runner already hashed the real bytes and hands the
    # digest here as evidence; only when no digest is supplied do we hash a
    # local file ourselves. Either way the hash comes from real bytes.
    if sha256:
        digest = sha256
    else:
        digest = tb.sha256_file(path)
    if digest is None:
        return False, {"detail": f"export file not readable: {path} — an "
                                 "export is registered from real bytes, "
                                 "never asserted"}
    export = {
        "id": "exp_" + uuid.uuid4().hex[:8],
        "kind": export_kind, "path": path, "sha256": digest,
        "created_at": _now(), "by": by,
        "tainted_lineage": bool(record.get("tainted_lineage")),
        "catalog_id": None,
    }
    record.setdefault("exports", []).append(export)
    _write_adapter(pid, record)
    _index_add(export["id"], pid, "export")
    tp._audit("record_export", f"{pid}/{adapter_id}/{export['id']} {path}")
    return True, export



# ---------------------------------------------------------------------------
# Promotion destination isolation
# ---------------------------------------------------------------------------

DEFAULT_TRAINING_ROOT = Path("<local-path>")


def _live_catalog_path() -> Path:
    """The live Superbrain catalog path with NO env override applied."""
    import cc_config
    return (cc_config.CONTROL_CENTER_DIR / "superbrain-models.json").resolve()


def resolve_promotion_catalog_destination(
        catalog_path_override: str | Path | None = None,
) -> dict:
    """Decide whether a promotion may write, and where.

    Returns {ok, path, isolated, live, refusal?}.

    Rules:
      - alternate CC_TRAINING_ROOT (set and not equivalent to <local-path>)
        + implicit live catalog -> REFUSE
      - alternate training root + explicit private catalog (not live) -> allow
      - path equivalence uses Path.resolve(); a private-looking env that
        resolves to the live catalog is not isolation
      - wrong/similar env vars do not create false isolation
      - default training root (or intentional explicit live path) may promote
        to the live catalog deliberately
    """
    from adapters import superbrain_models as sbm

    training_root = tp.root().resolve()
    default_root = DEFAULT_TRAINING_ROOT.resolve()
    env_root = os.environ.get(tp.ROOT_ENV)
    is_alt_root = bool(env_root) and training_root != default_root

    live = _live_catalog_path()
    explicit_raw = catalog_path_override
    if explicit_raw is None:
        explicit_raw = os.environ.get(sbm.CATALOG_PATH_ENV)
    explicit = bool(explicit_raw)
    dest = Path(explicit_raw).resolve() if explicit_raw else live

    is_live = dest == live
    isolated = is_alt_root and explicit and not is_live

    if is_alt_root and not explicit:
        return {
            "ok": False,
            "path": dest,
            "isolated": False,
            "live": is_live,
            "refusal": {
                "code": "PROMOTION_CATALOG_NOT_ISOLATED",
                "detail": (
                    f"CC_TRAINING_ROOT isolates training at {training_root} "
                    f"but {sbm.CATALOG_PATH_ENV} is unset; refusing to write "
                    f"the live Superbrain catalog at {live}. Set "
                    f"{sbm.CATALOG_PATH_ENV} to a private catalog path "
                    "(or deliberately to the live path)."
                ),
            },
        }

    return {
        "ok": True,
        "path": dest,
        "isolated": isolated,
        "live": is_live,
        "refusal": None,
    }


# ---------------------------------------------------------------------------
# Promotion — the explicit bridge into the model catalog (§6.3)
# ---------------------------------------------------------------------------

def promote_export(pid: str, adapter_id: str, export_id: str, *,
                   catalog_id: str, display: str,
                   quantization: str | None = None,
                   context: int | None = None,
                   by: str = "") -> tuple[bool, dict[str, Any]]:
    """Append ONE catalog entry for an export. Explicit, attributed,
    duplicate-safe, and honest: known_good=false always; selectable=false
    because a fresh export has no known-good preset — it earns promotion to
    ENGAGE-able the same way every model in the catalog did. Existing
    entries are never touched."""
    if not by or not str(by).strip():
        return False, {"detail": "promotion is an attributed operator act — "
                                 "'by' is required"}
    record = get_adapter(pid, adapter_id)
    if record is None:
        return False, {"detail": f"unknown adapter {adapter_id}"}
    export = next((e for e in record.get("exports") or []
                   if e.get("id") == export_id), None)
    if export is None:
        return False, {"detail": f"unknown export {export_id}"}
    if export.get("catalog_id"):
        return False, {"detail": f"{export_id} is already promoted as "
                                 f"{export['catalog_id']} — promotion is "
                                 "not repeatable"}
    if record.get("tainted_lineage"):
        return False, {"detail": "this adapter has tainted lineage (a source "
                                 "was revoked) — rebuild and retrain before "
                                 "anything reaches the catalog"}

    verdict = record.get("verdict")
    if verdict != "ADOPTED":
        return False, {"detail": (
            f"promotion refused: adapter {adapter_id} has verdict "
            f"{verdict!r}; only ADOPTED adapters may be promoted "
            "(fail closed)")}

    # Slice A belt-and-suspenders: even with verdict==ADOPTED, refuse when
    # persisted measurement/eval lineage is missing or mismatched.
    from adapters import training_evals as _te
    ok_m, evidence = _te.verify_measurement_for_adoption(
        pid, adapter_id=adapter_id)
    if not ok_m:
        detail = evidence.get("detail") or "measurement evidence missing"
        code = evidence.get("code")
        return False, {
            "detail": f"promotion refused: {detail}",
            "code": code or "MEASUREMENT_REQUIRED",
            "evidence": evidence,
        }

    from adapters import superbrain_models as sbm
    dest = resolve_promotion_catalog_destination()
    if not dest["ok"]:
        refusal = dict(dest["refusal"] or {})
        refusal["catalog_path"] = str(dest["path"])
        return False, refusal
    catalog_path = Path(dest["path"])
    try:
        catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        return False, {"detail": f"model catalog unreadable: {exc}",
                       "catalog_path": str(catalog_path)}
    # Companion import authority is a separate atomic catalog/receipt protocol.
    # This manual promotion workflow must never mutate that sidecar or mint IDs
    # in its reserved namespace, even through a catalog-path override.
    if "companion_imports" in catalog or str(catalog_id).startswith("import-"):
        return False, {"code": "CATALOG_AUTHORITY_MISMATCH",
                       "detail": "Companion imports require their authoritative transaction"}
    models = catalog.get("models")
    if not isinstance(models, list):
        return False, {"detail": "model catalog malformed — refusing to write"}
    if any(m.get("id") == catalog_id for m in models if isinstance(m, dict)):
        return False, {"detail": f"catalog id {catalog_id!r} already exists — "
                                 "duplicate promotion refused"}

    export_kind = str(export.get("kind") or "gguf")
    if export_kind in ("peft", "peft_adapter", "peft_bundle"):
        unselectable_reason = (
            "PEFT adapter/bundle — not a standalone ENGAGE-able model; "
            "do not select for production inference until a merged/deployable "
            "artifact earns a verified launch configuration"
        )
        artifact_kind = "peft_adapter"
    else:
        unselectable_reason = (
            "freshly trained export — no known-good preset yet; it becomes "
            "selectable when a verified launch configuration earns one"
        )
        artifact_kind = export_kind
    entry = {
        "id": catalog_id,
        "display": display,
        "path": export["path"],
        "quantization": quantization,
        "sha256": export["sha256"],
        "context": context,
        "known_good": False,
        "selectable": False,
        "unselectable_reason": unselectable_reason,
        "artifact_kind": artifact_kind,
        "preset_source": f"AI Nation training promotion by {by.strip()}, "
                         f"{_now()[:10]}",
        "provenance": {
            "kind": "ai-nation-training",
            "adapter_id": adapter_id,
            "job_id": record.get("job_id"),
            "dataset_version": record.get("dataset_version"),
            "base_model": record.get("base_model"),
            "exported_sha256": export["sha256"],
            "export_kind": export_kind,
            "eval_runs": record.get("eval_runs") or [],
            "verdict": record.get("verdict"),
            "peft": export.get("peft"),
        },
    }
    models.append(entry)  # append-only: existing entries untouched
    tp._write_json(catalog_path, catalog)
    sbm.load_catalog(reload=True)

    export["catalog_id"] = catalog_id
    export["promoted_at"] = _now()
    export["promoted_by"] = by.strip()
    _write_adapter(pid, record)
    tp._audit("promote_export",
              f"{pid}/{adapter_id}/{export_id} -> catalog {catalog_id} by={by}")
    return True, {"catalog_id": catalog_id, "entry": entry}

# ---------------------------------------------------------------------------
# Typed PEFT adapter handoff (honest; separate from free-text GGUF export)
# ---------------------------------------------------------------------------

_PEFT_WEIGHT = "adapter_model.safetensors"
_PEFT_CONFIG = "adapter_config.json"


def _peft_file(files: list, name: str) -> dict | None:
    for entry in files or []:
        path = str((entry or {}).get("path") or "").replace("\\", "/")
        if path.endswith(name) or path.endswith("adapter/" + name):
            return entry
    return None


def register_peft_adapter_export(
        pid: str, adapter_id: str, *,
        by: str = "operator",
        eval_id: str | None = None,
) -> tuple[bool, dict[str, Any]]:
    """Register a typed PEFT adapter/bundle export from the adapter's own
    hashed files. Refuses arbitrary unrelated paths — the weights and config
    must already be on the adapter record (from the training job artifacts).
    Does not merge, quantize, enable ENGAGE, or change active/default model.
    """
    record = get_adapter(pid, adapter_id)
    if record is None:
        return False, {"code": "UNKNOWN_ADAPTER",
                       "detail": f"unknown adapter {adapter_id}"}
    if record.get("tainted_lineage"):
        return False, {"code": "TAINTED_LINEAGE",
                       "detail": "tainted lineage — refuse PEFT registration"}

    files = record.get("files") or []
    weights = _peft_file(files, _PEFT_WEIGHT)
    config = _peft_file(files, _PEFT_CONFIG)
    if not weights or not weights.get("sha256"):
        return False, {
            "code": "PEFT_WEIGHTS_MISSING",
            "detail": f"adapter {adapter_id} has no hashed {_PEFT_WEIGHT} "
                      "on record — refusing unrelated file masquerading as "
                      "an evaluated trained artifact",
        }
    if not config or not config.get("sha256"):
        return False, {
            "code": "PEFT_CONFIG_MISSING",
            "detail": f"adapter {adapter_id} has no hashed {_PEFT_CONFIG} "
                      "on record — PEFT bundle incomplete",
        }

    base = record.get("base_model") if isinstance(record.get("base_model"), dict)         else {}
    if not (base.get("repo") or base.get("path")):
        return False, {"code": "BASE_MODEL_MISSING",
                       "detail": "adapter records no pinned base model"}
    if not base.get("revision"):
        return False, {"code": "BASE_REVISION_MISSING",
                       "detail": "adapter pins no immutable base revision"}

    # Prefer an attached eval / recorded verdict identity when present.
    eval_runs = list(record.get("eval_runs") or [])
    if eval_id and eval_id not in eval_runs:
        return False, {"code": "EVAL_NOT_ATTACHED",
                       "detail": f"eval {eval_id} is not attached to "
                                 f"adapter {adapter_id}"}
    chosen_eval = eval_id or (eval_runs[-1] if eval_runs else None)

    export = {
        "id": "exp_" + uuid.uuid4().hex[:8],
        "kind": "peft_adapter",
        "path": str(weights.get("path")),
        "sha256": str(weights.get("sha256")),
        "created_at": _now(),
        "by": by,
        "tainted_lineage": bool(record.get("tainted_lineage")),
        "catalog_id": None,
        "peft": {
            "adapter_id": adapter_id,
            "job_id": record.get("job_id"),
            "dataset_version": record.get("dataset_version"),
            "eval_id": chosen_eval,
            "verdict": record.get("verdict"),
            "base_model": dict(base),
            "weights": {
                "path": weights.get("path"),
                "sha256": weights.get("sha256"),
                "bytes": weights.get("bytes"),
            },
            "config": {
                "path": config.get("path"),
                "sha256": config.get("sha256"),
                "bytes": config.get("bytes"),
            },
        },
    }
    record.setdefault("exports", []).append(export)
    _write_adapter(pid, record)
    _index_add(export["id"], pid, "export")
    tp._audit("register_peft_adapter_export",
              f"{pid}/{adapter_id}/{export['id']}")
    return True, export
