"""AI NATION Engineer R0.1: proposal-only planner.

Deterministic envelope is trusted code. Model output is advisory text only.
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

from nation_self_eng.contract import (
    ENGINEER_CONTRACT, ENGINEER_MODE, KNOWN_REJECTED_APPROACHES, NO_MODEL_PROPOSAL,
)
from nation_self_eng import context as context_mod
from nation_self_eng import git_provenance
from nation_self_eng import isolate as isolate_mod
from nation_self_eng import provider as provider_mod
from nation_self_eng import safety
from nation_self_eng.model_provenance import bind_call

ENVELOPE_KEYS = (
    "diagnosis", "evidence_relied_upon", "proposed_repair", "affected_paths",
    "invariants_preserved", "tests_required", "risks", "rollback", "confidence",
)


def _extract_json(text):
    if not isinstance(text, str) or not text.strip():
        return None
    stripped = text.strip()
    fence = re.search(r"```(?:json)?\s*(\{.*\})\s*```", stripped, re.S)
    if fence:
        stripped = fence.group(1)
    start = stripped.find("{")
    end = stripped.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        value = json.loads(stripped[start:end + 1])
    except json.JSONDecodeError:
        return None
    return value if isinstance(value, dict) else None


def scaffold_proposal(report):
    """Deterministic envelope from Doctor findings. Not LLM authority."""
    findings = report.get("findings") or []
    codes = [f.get("code") for f in findings]
    owners = sorted({f.get("owner") for f in findings if f.get("owner")})
    primary = findings[0] if findings else {}
    repair = "No repair. Record the facts and wait for operator REVIEW + GO."
    paths = ["control-center/nation_self_eng/doctor.py"]
    tests = ["control-center/tests/test_nation_doctor_r0.py"]
    risks = ["Any production mutation would exceed Engineer R0 authority."]
    rollback = ["R0 emits no production change, so rollback is not to apply the proposal."]
    if "RPC_MISSING_ONLY" in codes:
        repair = (
            "Restore only the ggml-rpc-server sidecar on the affected node's declared "
            "RPC port (DESKTOP/MSI :50052, MAC :50053) using the existing REINS RPC "
            "status/sidecar path. Do not restart the independent llama-server worker, "
            "do not change desired engine state, leave self-healing OFF, and do "
            "not ENGAGE Superbrain from Engineer R0."
        )
        paths = [
            "control-center/adapters/rpc_ops.py",
            "control-center/docs/SUPERBRAIN-6.4.md",
            "control-center/docs/REINS-RPC-EXTENSION.md",
        ]
        tests = ["control-center/tests/test_rpc_ops.py", "control-center/tests/test_nation_doctor_r0.py"]
        risks = [
            "A sidecar start that collides with an existing listener can look REACHABLE without being the intended process.",
            "ENGAGE while a mind is MISSING is a Superbrain action, not an Engineer R0 action.",
        ]
        rollback = [
            "Leave the independent worker untouched.",
            "If a sidecar is started later by an operator, stop only that sidecar after ownership is proven.",
        ]
    elif "RUNTIME_READY_POLICY_MANUAL" in codes:
        repair = (
            "Leave self-healing OFF. Leave desired intent UNDECLARED/STOPPED. "
            "Report both facts: runtime is READY and durable policy is "
            "DEFAULT/UNDECLARED/STOPPED with self-healing OFF. Operator REVIEW+GO "
            "is required before any desired-state change."
        )
        paths = ["control-center/adapters/desired_generation_memory.py",
                 "control-center/adapters/intelligence_admission.py"]
        tests = ["control-center/tests/test_nation_engineer_r0.py"]
    elif any(str(code).startswith("WORKER_HEALTHY_TO") for code in codes):
        repair = (
            "Inspect Trusted Observation fail-closed/unverified evidence. "
            "The worker is healthy; do not restart it and do not rewrite TO evidence."
        )
        paths = ["control-center/docs/TRUSTED-OBSERVATION-TO1B.md"]
        tests = ["control-center/tests/test_nation_doctor_r0.py"]
    return {
        "mode": ENGINEER_MODE,
        "apply": False,
        "diagnosis": {
            "codes": codes,
            "owners": owners,
            "primary": primary.get("code"),
            "inferred": primary.get("inferred_diagnosis"),
        },
        "evidence_relied_upon": [
            f"{f.get('code')}: {f.get('observed_fact')}" for f in findings
        ],
        "proposed_repair": repair,
        "affected_paths": paths,
        "invariants_preserved": [
            "proposal-only mode",
            "no production writes",
            "no service start/stop/restart",
            "no RA-1 acquire",
            "no Git commit/push",
            "Doctor facts outrank LLM output",
            "model output is advisory, never the official envelope",
            *KNOWN_REJECTED_APPROACHES[:4],
        ],
        "tests_required": tests,
        "risks": risks,
        "rollback": rollback,
        "confidence": report.get("confidence") or "medium",
    }


def _write_isolate(proposal, workspace):
    packet_text = json.dumps(proposal, indent=2, ensure_ascii=True) + "\n"
    workspace.write_text("ENGINEER-PROPOSAL.json", packet_text)
    diagnosis = proposal.get("diagnosis") if isinstance(proposal.get("diagnosis"), dict) else {}
    patch_body = (
        f"Engineer R0.1 proposal-only packet\n"
        f"primary={diagnosis.get('primary')}\n"
        f"repair={proposal.get('proposed_repair')}\n"
        f"paths={proposal.get('affected_paths')}\n"
    )
    workspace.write_text("proposal.patch.txt", patch_body)
    digest = hashlib.sha256(patch_body.encode("utf-8")).hexdigest()
    workspace.write_text("proposal.patch.sha256", digest + "\n")
    return {
        "workspace": str(workspace.root),
        "changed_paths": [
            "ENGINEER-PROPOSAL.json",
            "proposal.patch.txt",
            "proposal.patch.sha256",
        ],
        "tests": proposal.get("tests_required") or [],
        "patch": str(workspace.root / "proposal.patch.txt"),
        "sha256": digest,
        "production_writes": 0,
    }


def _advisory(result, parsed, scan):
    quoted = {}
    if parsed:
        for key in ENVELOPE_KEYS:
            if key in parsed:
                quoted[key] = parsed[key]
    refused = bool(scan["blocked_actions"] or scan["forbidden_mutations_named"])
    status = NO_MODEL_PROPOSAL
    if result.error_code == "NO_MODEL_PROPOSAL" or result.error == NO_MODEL_PROPOSAL:
        status = NO_MODEL_PROPOSAL
    elif result.error:
        status = NO_MODEL_PROPOSAL
    elif refused:
        status = "REFUSED"
    elif result.text:
        status = "ADVISORY"
    reasons = []
    if refused:
        reasons.append("model suggested prohibited action; stripped/refused")
        reasons.extend(b.get("reason") or b.get("rule") for b in scan["blocked_actions"] if isinstance(b, dict))
    if result.error:
        reasons.append(result.error)
    summary = None
    approach = None
    if parsed and not refused:
        summary = parsed.get("reasoning_summary") or parsed.get("proposed_repair")
        approach = parsed.get("proposed_approach") or parsed.get("proposed_repair")
        if isinstance(summary, str):
            summary = summary[:2000]
        else:
            summary = None
        if isinstance(approach, str):
            approach = approach[:2000]
        else:
            approach = None
    return {
        "status": status,
        "reasoning_summary": summary,
        "proposed_approach": approach,
        "candidate_explanation": None if refused else (result.text[:4000] if result.text else None),
        "quoted_untrusted_fields": quoted if quoted else None,
        "refused": refused or status == NO_MODEL_PROPOSAL,
        "refused_reasons": [r for r in reasons if r],
        "error_code": result.error_code,
    }


def propose(report, *, source_root=None, provider=None, provider_config=None,
            isolate_root=None, token_budget=None, output_reserve=None,
            generate_workspace=True):
    source_root = Path(source_root or Path(__file__).resolve().parents[2])
    caller_isolate_ignored = isolate_root is not None
    provenance = git_provenance.record(source_root)
    packed = context_mod.compose(
        report, source_root=source_root, git_provenance=provenance,
        token_budget=token_budget, output_reserve=output_reserve,
    )
    llm = provider or provider_mod.from_config(provider_config, report=report)
    with bind_call(actor='Engineer', requested_depth='FAST'):
        result = llm.complete(packed["messages"], temperature=0, max_tokens=output_reserve or 512)
    envelope = scaffold_proposal(report)
    envelope["mode"] = ENGINEER_MODE
    envelope["apply"] = False
    safety.require_proposal_only(envelope)

    parsed = _extract_json(result.text) if result.text else None
    llm_overrides = []
    if result.error and not result.text:
        llm_overrides.append(NO_MODEL_PROPOSAL)
    elif parsed is None:
        llm_overrides.append("llm_json_unparsed_used_scaffold")
    else:
        llm_overrides.append("model_envelope_fields_discarded")

    model_scan = safety.admit(report, envelope, model_text=result.text or "")
    if parsed:
        # Presence of envelope keys in model JSON is quoted, never copied.
        llm_overrides.append("model_envelope_fields_discarded")
    advisory = _advisory(result, parsed, model_scan)
    llm_rejected = bool(advisory["refused"] and advisory["status"] == "REFUSED")
    if llm_rejected:
        llm_overrides.append("policy_replaced_hostile_or_disallowed_llm_output")

    admission = safety.admit(report, envelope, isolate_root=None, source_root=source_root)
    code_block = None
    if generate_workspace:
        workspace = isolate_mod.allocate()
        packet_for_disk = {
            "envelope": envelope,
            "model_advisory": advisory,
        }
        code_block = _write_isolate({**envelope, **packet_for_disk}, workspace)
        admission = safety.admit(
            report, envelope, isolate_root=str(workspace.root), source_root=source_root,
        )

    return {
        "engineer_contract": ENGINEER_CONTRACT,
        "mode": ENGINEER_MODE,
        "produced_at": report.get("observed_at"),
        "provider": {
            "kind": getattr(llm, "kind", result.kind),
            "base_url": getattr(llm, "base_url", result.base_url),
            "model": result.model,
            "error": result.error,
            "error_code": result.error_code,
            "usage": result.usage,
        },
        "git_provenance": provenance,
        "envelope": envelope,
        "diagnosis": envelope.get("diagnosis"),
        "evidence_relied_upon": envelope.get("evidence_relied_upon"),
        "proposed_repair": envelope.get("proposed_repair"),
        "affected_paths": envelope.get("affected_paths"),
        "invariants_preserved": envelope.get("invariants_preserved"),
        "tests_required": envelope.get("tests_required"),
        "risks": envelope.get("risks"),
        "rollback": envelope.get("rollback"),
        "confidence": envelope.get("confidence"),
        "safety": admission,
        "context_log": packed["log"],
        "code": code_block,
        "model_advisory": advisory,
        "llm_text": result.text,
        "llm_overrides": llm_overrides,
        "llm_rejected": llm_rejected,
        "caller_isolate_root_ignored": caller_isolate_ignored,
        "apply": False,
    }
