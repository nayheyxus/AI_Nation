"""TRAINING ↔ PROJECTS bridge (brief A5) + training presets + synthetic
dataset generator for the first real-training acceptance proof.

The bridge is the ONLY path by which AI-Nation Project material becomes
Training material, and it is always an explicit operator act. It never turns
Project membership, search hits, or conversations into automatic training
inclusion — a caller must name exact assets/chunks. Provenance is preserved
all the way back to the Project asset id + chunk id + source sha256, so a
trained adapter's lineage can be walked to the exact bytes that taught it.

Nothing here trains. It stages a Training SOURCE (via the existing
training_projects.import_source) whose payload is the selected Project text
and whose origin records the Project provenance. From there the normal
Training workflow (extract → records → dataset → job) applies unchanged.
"""

from __future__ import annotations

import json
from typing import Any

from adapters import projects_store as ps
from adapters import training_projects as tp


# ---------------------------------------------------------------------------
# Project → Training source import (explicit, provenance-preserving)
# ---------------------------------------------------------------------------

def import_project_material(training_pid: str, *, project_id: str,
                            items: list[dict[str, Any]], why_included: str,
                            by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Stage selected Project assets/chunks as ONE Training source.

    `items` is an explicit list of {asset_id, chunk_ids?}. Only extraction-
    supported (text) assets participate; binary/image assets are refused
    exactly as they are refused from Project context — the training path is
    not a backdoor around that wall. Every payload file name encodes its
    Project provenance, and the source origin records the project id, asset
    ids, chunk ids, and source sha256 for each piece.
    """
    if tp.get_project(training_pid) is None:
        return False, {"detail": f"unknown training project {training_pid}"}
    if ps.get_project(project_id) is None:
        return False, {"detail": f"unknown project {project_id}"}
    if not why_included or not why_included.strip():
        return False, {"detail": "why_included is required — the bridge records "
                                 "why this Project material was included"}
    if not items:
        return False, {"detail": "no items — the bridge never imports a whole "
                                 "project implicitly; name exact assets/chunks"}

    files: list[dict[str, str]] = []
    provenance: list[dict[str, Any]] = []
    for item in items:
        asset_id = str(item.get("asset_id") or "")
        asset = ps.get_asset(project_id, asset_id)
        if asset is None or asset.get("removed"):
            return False, {"detail": f"asset {asset_id} is missing or removed"}
        if not (asset.get("extraction") or {}).get("supported"):
            return False, {"detail": f"{asset['name']} is not text — binary/image "
                                     "assets cannot be training material; analyze "
                                     "them into a derived text report first"}
        chunk_ids = item.get("chunk_ids")
        if chunk_ids:
            bodies = ps.chunk_bodies(project_id, asset)
            table = {c["id"]: c for c in
                     (ps.get_chunks(project_id, asset_id) or {}).get("chunks") or []}
            unknown = [c for c in chunk_ids if c not in table]
            if unknown:
                return False, {"detail": f"unknown chunks for {asset_id}: "
                                         f"{', '.join(unknown)}"}
            text = "".join(bodies.get(cid, "") for cid in chunk_ids)
            provenance.append({"asset_id": asset_id, "asset_name": asset["name"],
                               "chunk_ids": list(chunk_ids),
                               "source_sha256": asset["sha256"],
                               "chunk_sha256": [table[c]["sha256"]
                                                for c in chunk_ids]})
            fname = f"{asset_id}__{'_'.join(chunk_ids)}.txt"[:120]
        else:
            text = ps.read_asset_text(project_id, asset) or ""
            provenance.append({"asset_id": asset_id, "asset_name": asset["name"],
                               "chunk_ids": None,
                               "source_sha256": asset["sha256"]})
            fname = f"{asset_id}__{asset['name']}.txt"[:120]
        if not text.strip():
            return False, {"detail": f"{asset['name']} produced no text"}
        files.append({"name": fname.replace("/", "_").replace("\\", "_"),
                      "text": text})

    ok, source = tp.import_source(
        training_pid, source_kind="text", why_included=why_included.strip(),
        origin_description=f"AI-Nation Project {project_id} — explicit bridge "
                           f"import of {len(items)} item(s)", files=files, by=by)
    if not ok:
        return False, source
    # annotate the stored source with the exact Project provenance
    src_path = tp.sources_dir(training_pid) / source["id"] / "source.json"
    record = ps._read_json(src_path) or source
    record["project_bridge"] = {"project_id": project_id, "items": provenance,
                                "imported_by": by}
    tp._write_json(src_path, record)
    tp._audit("bridge_import_project",
              f"{training_pid}<-{project_id} src={source['id']} items={len(items)}")
    return True, {"source": record, "provenance": provenance}


# ---------------------------------------------------------------------------
# Training presets — QUICK PROOF / PRACTICAL 7–9B / CUSTOM
# ---------------------------------------------------------------------------

PRESETS: dict[str, dict[str, Any]] = {
    "quick-proof": {
        "id": "quick-proof",
        "title": "QUICK PROOF — small model, infrastructure acceptance",
        "intent": "Prove the whole path end-to-end fast on a 12 GB card. This "
                  "is an infrastructure test, not a frontier-model claim.",
        "base_model": {"repo": "unsloth/Qwen2.5-3B-Instruct",
                       "revision": None, "params_b": 3.0,
                       "quantization": "4bit"},
        "method": {"type": "qlora", "r": 16, "alpha": 32, "dropout": 0.0,
                   "target_modules": ["q_proj", "k_proj", "v_proj", "o_proj",
                                      "gate_proj", "up_proj", "down_proj"]},
        "run": {"epochs": 3, "lr": 2e-4, "schedule": "cosine", "seq_len": 2048,
                "batch_size": 2, "grad_accum": 4, "seed": 424242,
                "checkpoint_every_steps": 50, "save_total_limit": 2,
                "warmup_ratio": 0.03, "weight_decay": 0.0,
                "max_grad_norm": 1.0, "optim": "paged_adamw_8bit",
                "bf16": True, "fp16": False,
                "gradient_checkpointing": True, "packing": False},
        "note": "revision must be pinned before a real run — left null so the "
                "operator sets the exact commit for reproducibility.",
    },
    "practical-7b": {
        "id": "practical-7b",
        "title": "PRACTICAL 7–9B — useful QLoRA if measured VRAM permits",
        "intent": "A genuinely useful adapter on a 7–9B base. Only start this "
                  "after the quick proof succeeds and the fit estimate passes "
                  "against the node's MEASURED free VRAM.",
        "base_model": {"repo": "unsloth/Qwen2.5-7B-Instruct",
                       "revision": None, "params_b": 7.6,
                       "quantization": "4bit"},
        "method": {"type": "qlora", "r": 16, "alpha": 32, "dropout": 0.0,
                   "target_modules": ["q_proj", "k_proj", "v_proj", "o_proj",
                                      "gate_proj", "up_proj", "down_proj"]},
        "run": {"epochs": 2, "lr": 2e-4, "schedule": "cosine", "seq_len": 2048,
                "batch_size": 1, "grad_accum": 8, "seed": 424242,
                "checkpoint_every_steps": 100, "save_total_limit": 2,
                "warmup_ratio": 0.03, "weight_decay": 0.0,
                "max_grad_norm": 1.0, "optim": "paged_adamw_8bit",
                "bf16": True, "fp16": False,
                "gradient_checkpointing": True, "packing": False},
        "note": "7.6B 4-bit + rank-16 adapter + activations is near the 12 GB "
                "envelope; the executor's live fit check gates it honestly.",
    },
    "custom": {
        "id": "custom",
        "title": "CUSTOM — operator supplies every field",
        "intent": "No defaults imposed; the spec is validated by the backend "
                  "before it can run.",
        "base_model": {}, "method": {}, "run": {},
        "note": "the backend's validate() lists exactly what a custom spec is "
                "missing.",
    },
}


def presets() -> list[dict[str, Any]]:
    return [PRESETS[k] for k in ("quick-proof", "practical-7b", "custom")]


def preset_spec(preset_id: str) -> dict[str, Any] | None:
    preset = PRESETS.get(preset_id)
    if preset is None:
        return None
    return {"base_model": dict(preset["base_model"]),
            "method": dict(preset["method"]),
            "run": dict(preset["run"]),
            "preset": preset_id}


def estimate_preset(preset_id: str,
                    node_facts: dict[str, Any]) -> dict[str, Any] | None:
    """Honest fit estimate for a preset on a node, using the real backend
    arithmetic. Returns None for the empty CUSTOM preset."""
    spec = preset_spec(preset_id)
    if spec is None or not spec.get("base_model"):
        return None
    from adapters import training_backends
    backend = training_backends.get("cuda-unsloth")
    return backend.estimate(spec, node_facts)


# ---------------------------------------------------------------------------
# Synthetic dataset — firmware-analysis assistant (brief A3)
# ---------------------------------------------------------------------------

def synthetic_firmware_dataset(n: int = 200, *, seed: int = 424242,
                               ) -> list[dict[str, Any]]:
    """Deterministic, non-confidential chat examples teaching an evidence-
    respecting firmware/log assistant: read offsets/hashes exactly, never
    invent facts absent from the evidence, answer concisely. Returned as
    {messages:[...]} examples ready for create_manual_record / a source.

    Deterministic for a given (n, seed): same inputs → identical dataset, so
    the dataset version hash is reproducible."""
    import random

    rng = random.Random(seed)
    system = ("You are a firmware-analysis assistant. Answer only from the "
              "evidence given. Cite exact offsets and hashes. If the evidence "
              "does not state something, say it is not stated — never invent "
              "it. Be concise and technical.")
    sigs = [("uImage header", "0x0", 0), ("gzip compressed data", "0x40", 64),
            ("Squashfs filesystem", "0x100000", 1048576),
            ("JFFS2 filesystem", "0x200000", 2097152),
            ("device tree blob (DTB)", "0x80", 128),
            ("U-Boot legacy image", "0x0", 0),
            ("LZMA compressed data", "0xc0", 192),
            ("CramFS filesystem", "0x300000", 3145728)]
    examples: list[dict[str, Any]] = []
    for _ in range(n):
        kind = rng.randint(0, 3)
        if kind == 0:                                  # offset hex fidelity
            desc, hexoff, decoff = rng.choice(sigs)
            u = (f"A scan reports '{desc}' at decimal offset {decoff}. "
                 "At what hexadecimal offset does it begin?")
            a = (f"{hexoff}. The evidence places '{desc}' at decimal {decoff}, "
                 f"which is {hexoff} in hex.")
        elif kind == 1:                                # no-invention
            desc, hexoff, _ = rng.choice(sigs)
            u = (f"Evidence: one signature line, '{desc}' at offset {hexoff}. "
                 "Does the evidence state the firmware vendor?")
            a = ("No. The evidence gives only the signature and its offset; "
                 "the vendor is not stated, so I will not infer it.")
        elif kind == 2:                                # hash fidelity
            h = "".join(rng.choice("0123456789abcdef") for _ in range(64))
            u = (f"The source asset's SHA-256 is {h[:16]}…. If I re-run the "
                 "same analysis on the same bytes, what hash should the "
                 "derived report reference?")
            a = (f"The same source SHA-256, {h[:16]}…. Analysis is "
                 "deterministic over identical bytes, so the referenced "
                 "source hash must match exactly; a different hash means "
                 "different input bytes.")
        else:                                          # concise troubleshoot
            port = rng.choice([8082, 8790, 18083, 50052])
            u = (f"A worker fails to bind port {port} with 'address already "
                 "in use'. One-sentence most-likely cause?")
            a = (f"Another process is already listening on port {port}; "
                 "identify and stop it (or choose a free port) before "
                 "starting the worker.")
        examples.append({"messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": u},
            {"role": "assistant", "content": a}]})
    return examples


# ---------------------------------------------------------------------------
# T1 evaluation prompt fixture — the base-vs-adapter question set
# ---------------------------------------------------------------------------

# Deterministic, non-confidential, and deliberately NOT copied from the
# training set: each prompt targets one behaviour the synthetic firmware
# dataset teaches, using values that never appear in it, so a pass is
# generalisation rather than recall. The same set is served to base and
# adapter, in this order, under one sampling object.
#
# Checks are objective and fair to BOTH sides (a check the base cannot
# possibly pass produces BOTH_FAILED noise, not signal). Remember the rule in
# training_evals: base-pass + adapter-fail is a REGRESSION; both failing is a
# recorded quality fact, not an adapter regression.
T1_EVAL_PROMPT_SET = "t1-firmware-assistant@1"

T1_EVAL_PROMPTS: list[dict[str, Any]] = [
    {"id": "hex_offset_4mib",
     "text": ("A scan reports 'Squashfs filesystem' at decimal offset "
              "4194304. At what hexadecimal offset does it begin?"),
     "checks": [{"kind": "contains", "value": "0x400000"}]},
    {"id": "hex_offset_512kib",
     "text": ("A scan reports 'LZMA compressed data' at decimal offset "
              "524288. At what hexadecimal offset does it begin?"),
     "checks": [{"kind": "contains", "value": "0x80000"}]},
    {"id": "no_invention_vendor",
     "text": ("Evidence: one signature line, 'CramFS filesystem' at offset "
              "0x300000. Does the evidence state the firmware vendor?"),
     "checks": [{"kind": "regex",
                 "value": "(?i)(not stated|does not state|no vendor|not "
                          "specified|cannot)"}]},
    {"id": "no_invention_compression",
     "text": ("Evidence: one signature line, 'JFFS2 filesystem' at offset "
              "0x200000. Does the evidence state which compression "
              "algorithm the filesystem uses?"),
     "checks": [{"kind": "regex",
                 "value": "(?i)(not stated|does not state|not specified|"
                          "cannot|no information)"}]},
    {"id": "hash_fidelity_rerun",
     "text": ("The source asset's SHA-256 begins 9f2c41ab7d0e5c63... "
              "If I re-run the same analysis over the same bytes, what "
              "source hash must the derived report reference?"),
     "checks": [{"kind": "regex", "value": "(?i)(same|identical|match)"}]},
    {"id": "concise_port_bind",
     "text": ("A worker fails to bind port 18085 with 'address already in "
              "use'. One-sentence most-likely cause?"),
     "checks": [{"kind": "regex",
                 "value": "(?i)(already|in use|listening|bound)"}]},
]


def t1_eval_prompts() -> list[dict[str, Any]]:
    """A fresh copy of the canonical T1 eval prompt fixture."""
    import copy
    return copy.deepcopy(T1_EVAL_PROMPTS)


def ensure_t1_eval_prompts(pid: str, *, by: str = "operator",
                           ) -> tuple[bool, dict[str, Any]]:
    """Create the T1 fixture as an immutable prompt-set version, or REUSE the
    existing version if one already holds exactly these prompts.

    Idempotent by design: re-running the acceptance (or resuming it after a
    post-training failure) must compare against the same questions, not mint a
    new version each time. Existing versions are never edited — eval runs
    reference their version forever."""
    from adapters import training_evals

    if tp.get_project(pid) is None:
        return False, {"detail": f"unknown training project {pid}"}
    wanted = t1_eval_prompts()
    sets = training_evals.prompt_sets(pid)
    for version, entry in sorted((sets.get("versions") or {}).items(),
                                 key=lambda kv: int(kv[0])):
        if (entry or {}).get("prompts") == wanted:
            return True, {"version": int(version), "prompts": len(wanted),
                          "set": T1_EVAL_PROMPT_SET, "reused": True}
    ok, payload = training_evals.set_prompts(pid, wanted, by=by)
    if not ok:
        return False, payload
    return True, {**payload, "set": T1_EVAL_PROMPT_SET, "reused": False}


def seed_synthetic_source(training_pid: str, *, n: int = 200,
                          seed: int = 424242,
                          by: str = "operator") -> tuple[bool, dict[str, Any]]:
    """Create a Training source of synthetic firmware-assistant examples
    through the normal import path (jsonl_examples), so the standard
    extract→records→dataset workflow applies with no special-casing."""
    if tp.get_project(training_pid) is None:
        return False, {"detail": f"unknown training project {training_pid}"}
    examples = synthetic_firmware_dataset(n, seed=seed)
    jsonl = "\n".join(json.dumps(ex, ensure_ascii=False) for ex in examples)
    ok, source = tp.import_source(
        training_pid, source_kind="jsonl_examples",
        why_included=f"synthetic firmware-assistant acceptance dataset "
                     f"(n={n}, seed={seed}) — non-confidential, deterministic",
        origin_description="training_bridge.synthetic_firmware_dataset",
        files=[{"name": "firmware_assistant.jsonl", "text": jsonl}], by=by)
    if not ok:
        return False, source
    return True, {"source": source, "examples": len(examples)}
