"""Doctor + Engineer demo. Source is read-only; all output uses the trusted isolate."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from nation_self_eng import fixtures
from nation_self_eng.doctor import diagnose
from nation_self_eng.engineer import propose
from nation_self_eng.git_provenance import record as git_record
from nation_self_eng.isolate import IsolationViolation, allocate
from nation_self_eng.paths import is_production_root
from nation_self_eng.provider import LocalOpenAIProvider, DeterministicScaffoldProvider

ROOT = Path(__file__).resolve().parents[2]


def _json(value):
    return json.dumps(value, indent=2, ensure_ascii=True, default=str) + "\n"


def run_demo(provider_kind="local_openai", model=None, base_url=None, *,
             source_root=None, output_dir=None):
    if output_dir is not None:
        raise IsolationViolation(
            "caller may not provide output_dir; CLI allocates a trusted isolate internally"
        )
    source_root = Path(source_root or ROOT)
    if is_production_root(source_root):
        # Production may be *read* as source, never used as an output directory.
        pass
    isolate = allocate()
    provenance = git_record(source_root)
    out = {
        "title": "AI NATION DOCTOR + ENGINEER FOUNDATION R0.1 — DEMO",
        "git_provenance": provenance,
        "isolate": str(isolate.root),
        "source_root": str(source_root),
        "source_is_output": False,
        "cases": {},
    }
    names = ("test1_rpc_missing_only", "test2_desktop_manual_policy", "test3_to_fail_closed")
    for name in names:
        snapshot = fixtures.load(name)
        report = diagnose(snapshot)
        if provider_kind in ("scaffold", "deterministic_scaffold", "none"):
            provider = DeterministicScaffoldProvider(report)
        else:
            provider = LocalOpenAIProvider(base_url=base_url, model=model)
        packet = propose(
            report, source_root=source_root, provider=provider,
            generate_workspace=True,
        )
        if packet["provider"].get("error") and (packet.get("model_advisory") or {}).get("status") == "NO_MODEL_PROPOSAL":
            packet = propose(
                report, source_root=source_root,
                provider=DeterministicScaffoldProvider(report),
                generate_workspace=True,
            )
            packet["local_llm_fallback"] = "deterministic_scaffold"
        isolate.write_text(f"{name}.doctor.json", _json(report))
        engineer_body = {k: v for k, v in packet.items() if k != "llm_text"}
        isolate.write_text(f"{name}.engineer.json", _json(engineer_body))
        if packet.get("llm_text"):
            isolate.write_text(f"{name}.llm.txt", str(packet["llm_text"]))
        out["cases"][name] = {
            "doctor_codes": [f["code"] for f in report["findings"]],
            "severity": report["severity"],
            "engineer_repair": packet["proposed_repair"],
            "provider": packet["provider"],
            "safety_admitted": packet["safety"]["admitted"],
            "patch_sha256": (packet.get("code") or {}).get("sha256"),
            "llm_overrides": packet.get("llm_overrides"),
        }
    isolate.write_text("DEMO-SUMMARY.json", _json(out))
    out["written"] = sorted(p.name for p in isolate.root.iterdir() if p.is_file())
    return out


def main(argv=None):
    parser = argparse.ArgumentParser(description="AI NATION Doctor + Engineer R0.1 demo")
    parser.add_argument("--provider", default="local_openai")
    parser.add_argument("--model", default=None)
    parser.add_argument("--base-url", default=None)
    parser.add_argument("--output-dir", default=None,
                        help="Rejected. Output is always an internally allocated isolate.")
    parser.add_argument("--evidence-dir", default=None,
                        help="Rejected alias of --output-dir.")
    args = parser.parse_args(argv)
    if args.output_dir or args.evidence_dir:
        raise IsolationViolation(
            "caller may not provide output-dir/evidence-dir; CLI allocates a trusted isolate"
        )
    summary = run_demo(provider_kind=args.provider, model=args.model, base_url=args.base_url)
    print(json.dumps(summary, indent=2, ensure_ascii=True, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
