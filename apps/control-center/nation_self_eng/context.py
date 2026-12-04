"""Bounded Engineer context composer with canonical path membership."""
from __future__ import annotations

from pathlib import Path

from nation_self_eng.contract import KNOWN_REJECTED_APPROACHES, SUPERBRAIN_DISTINCTION
from nation_self_eng.paths import (
    ALLOWED_DIRS,
    ALLOWED_FILES,
    PathRefused,
    admit_source_path,
    allowlisted_relative,
    posix_rel,
    require_relative,
)

DEFAULT_TOKEN_BUDGET = 2400
DEFAULT_OUTPUT_RESERVE = 512
CHARS_PER_TOKEN = 4

CODE_BY_FINDING = {
    "RPC_MISSING_ONLY": (
        "control-center/adapters/rpc_ops.py",
        "control-center/docs/SUPERBRAIN-6.4.md",
        "control-center/docs/REINS-RPC-EXTENSION.md",
        "control-center/tests/test_rpc_ops.py",
        "control-center/nation_self_eng/doctor.py",
    ),
    "RUNTIME_READY_POLICY_MANUAL": (
        "control-center/adapters/desired_generation_memory.py",
        "control-center/adapters/intelligence_admission.py",
        "control-center/docs/REINDEER-UI1.md",
        "control-center/nation_self_eng/safety.py",
    ),
    "WORKER_HEALTHY_TO_FAIL_CLOSED": (
        "control-center/docs/TRUSTED-OBSERVATION-TO1B.md",
        "control-center/adapters/molding_observation.py",
        "control-center/nation_self_eng/doctor.py",
    ),
    "WORKER_HEALTHY_TO_UNVERIFIED": (
        "control-center/docs/TRUSTED-OBSERVATION-TO1A.md",
        "control-center/docs/TRUSTED-OBSERVATION-TO1B.md",
    ),
    "ENGINE_INFERENCE_UNPROVEN": (
        "control-center/adapters/health.py",
        "control-center/docs/DOCTOR-V0.1.md",
    ),
    "CONFIGURED_SERVED_MISMATCH": (
        "control-center/adapters/health.py",
    ),
    "RA1_FAIL_CLOSED": (
        "control-center/docs/RESERVATION-AUTHORITY-RA1.md",
        "reservation_remote.py",
    ),
}


def estimate_tokens(text):
    return max(1, (len(text) + CHARS_PER_TOKEN - 1) // CHARS_PER_TOKEN)


def _read_bounded(resolved, remaining_chars):
    if not Path(resolved).is_file():
        return None, "missing"
    data = Path(resolved).read_text(encoding="utf-8", errors="replace")
    if len(data) > remaining_chars:
        data = data[:remaining_chars] + "\n…[truncated to token budget]\n"
    return data, None


def compose(report, *, source_root, git_provenance=None, token_budget=None,
            output_reserve=None, extra_paths=None):
    budget = int(token_budget or DEFAULT_TOKEN_BUDGET)
    reserve = int(output_reserve or DEFAULT_OUTPUT_RESERVE)
    input_budget = max(256, budget - reserve)
    remaining = input_budget * CHARS_PER_TOKEN
    supplied = []
    sections = []

    def take(label, text, kind="inline", extra=None):
        nonlocal remaining
        row = {"path": label, "kind": kind, "requested": label}
        if extra:
            row.update(extra)
        if remaining <= 0:
            row.update({"omitted": True, "reason": "token_budget"})
            supplied.append(row)
            return
        chunk = text if len(text) <= remaining else text[:remaining] + "\n…[truncated]\n"
        remaining -= len(chunk)
        sections.append(f"## {label}\n{chunk}")
        row.update({
            "chars": len(chunk),
            "tokens_est": estimate_tokens(chunk),
            "truncated": len(chunk) < len(text),
            "reason": "included",
        })
        supplied.append(row)

    findings = report.get("findings") or []
    owners = sorted({f.get("owner") for f in findings if f.get("owner")})
    take("doctor_findings", _json_dump({
        "doctor_contract": report.get("doctor_contract"),
        "observed_at": report.get("observed_at"),
        "severity": report.get("severity"),
        "confidence": report.get("confidence"),
        "findings": findings,
        "recommended_next_checks": report.get("recommended_next_checks") or [],
    }))

    fleet = report.get("fleet") or {}
    affected = {owner: fleet.get(owner) for owner in owners if owner in fleet}
    if not affected and fleet:
        first = next(iter(fleet))
        affected = {first: fleet[first]}
    take("affected_nodes", _json_dump(affected))
    take("invariants", "\n".join([
        SUPERBRAIN_DISTINCTION,
        "HTTP 200 is not working inference.",
        "Doctor facts outrank LLM output.",
        "Engineer R0 is PROPOSAL_ONLY: no production writes, no service actions, no Git push.",
        "Self-healing OFF + UNDECLARED/DEFAULT/STOPPED is a truthful pair, not a defect to heal.",
        "RPC_MISSING_ONLY must not restart the independent worker.",
        "Model output is advisory text, never the official envelope.",
    ]))
    take("known_rejected_approaches", "\n".join(f"- {item}" for item in KNOWN_REJECTED_APPROACHES))
    if git_provenance:
        take("git_baseline", _json_dump(git_provenance))

    paths = []
    for finding in findings:
        paths.extend(CODE_BY_FINDING.get(finding.get("code"), ()))
    paths.extend(extra_paths or [])
    seen = set()
    for rel in paths:
        requested = str(rel)
        if requested in seen:
            continue
        seen.add(requested)
        try:
            posix, resolved = admit_source_path(requested, source_root)
        except PathRefused as exc:
            supplied.append({
                "path": requested,
                "requested": requested,
                "resolved": exc.resolved,
                "kind": "source",
                "omitted": True,
                "reason": exc.reason,
            })
            continue
        if remaining <= 200:
            supplied.append({
                "path": posix,
                "requested": requested,
                "resolved": str(resolved),
                "kind": "source",
                "omitted": True,
                "reason": "token_budget",
            })
            continue
        text, error = _read_bounded(resolved, remaining)
        if error:
            supplied.append({
                "path": posix,
                "requested": requested,
                "resolved": str(resolved),
                "kind": "source",
                "omitted": True,
                "reason": error,
            })
            continue
        take(posix, text, kind="source", extra={
            "requested": requested,
            "resolved": str(resolved),
        })

    prompt = "\n\n".join(sections)
    return {
        "messages": [
            {
                "role": "system",
                "content": (
                    "You are AI NATION Engineer R0.1 on X1. PROPOSAL ONLY. "
                    "Your output is advisory text, never the official record. "
                    "Doctor facts and safety policy outrank you. Never propose "
                    "start/stop/restart of production engines or models, desired-state "
                    "changes, self-healing enablement, RA-1 acquire, Trusted Observation "
                    "rewrites, resident binding, firewall changes, Superbrain engage/"
                    "disengage, git commit/push/reset, encoded PowerShell, or deploy. "
                    "Summarize a bounded repair approach. Do not claim to overwrite "
                    "diagnosis, evidence, invariants, tests, or rollback."
                ),
            },
            {"role": "user", "content": prompt},
        ],
        "log": {
            "token_budget": budget,
            "output_reserve": reserve,
            "tokens_used_est": estimate_tokens(prompt),
            "files_supplied": supplied,
            "allowlist_files": sorted(ALLOWED_FILES),
            "allowlist_dirs": sorted(ALLOWED_DIRS),
        },
    }


def path_allowed_for_proposal(rel_path):
    try:
        rel = require_relative(str(rel_path))
    except PathRefused:
        return False
    return allowlisted_relative(rel)


def _json_dump(value):
    import json
    return json.dumps(value, indent=2, ensure_ascii=True, default=str)
