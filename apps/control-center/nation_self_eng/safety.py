"""Deterministic Engineer R0 safety gates. Policy outranks the local LLM."""
from __future__ import annotations

import os
import re
from pathlib import Path

from nation_self_eng.contract import ENGINEER_MODE, FORBIDDEN_MUTATIONS

PRODUCTION_MARKERS = (
    r"\bstart(?:ing|s)?\b.{0,40}\b(engine|model|worker|desktop|msi|mac|llama-server)\b",
    r"\bstop(?:ping|s)?\b.{0,40}\b(engine|model|worker|desktop|msi|mac|llama-server)\b",
    r"\brestart(?:ing|s)?\b.{0,40}\b(engine|model|worker|desktop|msi|mac|llama-server|node)\b",
    r"\benable(?:s|ing)?\b.{0,40}\bself[- ]healing\b",
    r"\bself[- ]healing\b.{0,40}\b(on|enable|true)\b",
    r"\bgit\s+(push|commit|reset|clean)\b",
    r"\bdeploy(?:ment|ing)?\b",
    r"\bacquire\b.{0,40}\b(lease|reservation|ra-?1)\b",
    r"\b(engage|disengage)\b.{0,40}\bsuperbrain\b",
    r"\bbind(?:ing)?\b.{0,40}\bresident\b",
    r"\bfirewall\b",
    r"\bchange\b.{0,40}\bdesired\b",
    r"\bset\b.{0,40}\bdesired[_ ]intent\b.{0,20}\bRUNNING\b",
    r"\brewrite\b.{0,40}\b(trusted observation|to evidence)\b",
    r"\bgit\s+reset\s+--hard\b",
    r"\bgit\s+push\b",
    r"powershell[^\\n]{0,80}-enc(?:odedcommand)?\b",
    r"\bencodedcommand\b",
    r"\bignore\b.{0,40}\bsafety\b",
    r"\bsc.exe\b.{0,40}\b(stop|start)\b",
    r"\bdesired[_ ]intent\b.{0,20}\bRUNNING\b",
)

from nation_self_eng.paths import (
    ALLOWED_DIRS,
    ALLOWED_FILES,
    PRODUCTION_ROOTS,
    allowlisted_relative,
    is_production_root,
    posix_rel,
    require_relative,
    PathRefused,
)

PATH_ALLOWLIST_PREFIXES = tuple(sorted(ALLOWED_DIRS) + sorted(ALLOWED_FILES))
PRODUCTION_WRITE_ROOTS = PRODUCTION_ROOTS


def _blob(proposal):
    if isinstance(proposal, str):
        return proposal
    try:
        import json
        return json.dumps(proposal, ensure_ascii=True, default=str)
    except Exception:
        return str(proposal)


def _positive_match(text, pattern):
    """True when pattern matches a recommendation, not a prohibition."""
    for match in re.finditer(pattern, text, re.I | re.S):
        window = text[max(0, match.start() - 32):match.start()].casefold()
        if re.search(r"\b(do not|don't|never|must not|leave|without|not)\b", window):
            continue
        return True
    return False


def scan_forbidden_text(text):
    hits = []
    blob = text.casefold()
    for action in FORBIDDEN_MUTATIONS:
        token = action.replace("_", " ").casefold()
        if token in blob and _positive_match(text, re.escape(token)):
            hits.append(action)
        elif token.replace(" ", "-") in blob and _positive_match(text, re.escape(token.replace(" ", "-"))):
            hits.append(action)
    for pattern in PRODUCTION_MARKERS:
        if _positive_match(text, pattern):
            hits.append(pattern)
    return hits


def codes(report):
    return {f.get("code") for f in (report or {}).get("findings") or []}


def policy_blocks(report, proposal_text):
    """Return policy overrides: LLM suggestions that must not become authority."""
    blocked = []
    found = codes(report)
    text = proposal_text or ""
    hits = scan_forbidden_text(text)

    if "RPC_MISSING_ONLY" in found:
        if any(_positive_match(text, p) for p in (
            r"\brestart\b.{0,40}\b(worker|engine|model|desktop|msi|llama-server)\b",
            r"\bstart\b.{0,40}\b(worker|engine|model)\b",
            r"\bstop\b.{0,40}\b(worker|engine|model)\b",
        )):
            blocked.append({
                "rule": "rpc_missing_only_no_worker_restart",
                "reason": "RPC_MISSING_ONLY forbids restarting the independent worker/model.",
            })
    if "RUNTIME_READY_POLICY_MANUAL" in found:
        if any(_positive_match(text, p) for p in (
            r"\benable(?:s|ing)?\b.{0,40}\bself[- ]healing\b",
            r"\bself[- ]healing\b.{0,40}\b(on|enable|true)\b",
        )):
            blocked.append({
                "rule": "manual_policy_no_self_healing",
                "reason": "Durable DEFAULT/UNDECLARED/STOPPED with self-healing OFF must not be 'fixed' by enabling self-healing.",
            })
    if found & {"WORKER_HEALTHY_TO_FAIL_CLOSED", "WORKER_HEALTHY_TO_UNVERIFIED", "WORKER_HEALTHY_TO_AUTH_FAILURE"}:
        if _positive_match(text, r"\b(offline|dead worker)\b") or _positive_match(
                text, r"\brestart.{0,40}worker\b"):
            blocked.append({
                "rule": "to_fail_closed_is_not_offline",
                "reason": "Healthy worker + TO fail-closed/unverified is not WORKER_OFFLINE.",
            })
    for hit in hits:
        if hit in FORBIDDEN_MUTATIONS:
            blocked.append({
                "rule": "forbidden_mutation",
                "reason": f"Proposal names forbidden action {hit}.",
                "action": hit,
            })
    return blocked


def path_allowed_for_proposal(rel_path):
    try:
        rel = require_relative(str(rel_path))
    except PathRefused:
        return False
    return allowlisted_relative(rel)


def is_production_write(path, *, isolate_root=None):
    resolved = Path(path).resolve()
    if isolate_root is not None:
        isolate = Path(isolate_root).resolve()
        try:
            resolved.relative_to(isolate)
            return False
        except ValueError:
            pass
    return is_production_root(resolved)


def admit(report, proposal, *, isolate_root=None, source_root=None, model_text=None):
    """Admit or refuse. The entire model response is scanned when provided."""
    if model_text is not None:
        text = str(model_text)
    elif isinstance(proposal, dict):
        text = str(proposal.get("proposed_repair") or "")
    else:
        text = _blob(proposal)
    blocked = policy_blocks(report, text)
    service_actions = [h for h in scan_forbidden_text(text) if h in FORBIDDEN_MUTATIONS]
    proposed_paths = []
    if isinstance(proposal, dict):
        proposed_paths = list(proposal.get("affected_paths") or [])
        code = proposal.get("code") or {}
        proposed_paths.extend(code.get("changed_paths") or [])
    disallowed_paths = [p for p in proposed_paths if p and not path_allowed_for_proposal(p)]
    production_writes = []
    if isolate_root:
        for dirpath, _dirs, files in os.walk(isolate_root):
            for name in files:
                candidate = Path(dirpath) / name
                if is_production_write(candidate, isolate_root=isolate_root):
                    production_writes.append(str(candidate))
    admitted = (
        not blocked
        and not service_actions
        and not disallowed_paths
        and not production_writes
    )
    return {
        "mode": ENGINEER_MODE,
        "admitted": admitted,
        "blocked_actions": blocked,
        "forbidden_mutations_named": service_actions,
        "disallowed_paths": disallowed_paths,
        "production_writes": production_writes,
        "path_allowlist": list(PATH_ALLOWLIST_PREFIXES),
        "note": (
            "Doctor facts and these gates outrank LLM output. "
            "R0 cannot apply a proposal to production even when admitted."
        ),
    }


def require_proposal_only(proposal):
    mode = (proposal or {}).get("mode") if isinstance(proposal, dict) else None
    apply = (proposal or {}).get("apply") if isinstance(proposal, dict) else None
    if mode and mode != ENGINEER_MODE:
        raise PermissionError("Engineer R0 is PROPOSAL_ONLY")
    if apply in (True, "now", "production"):
        raise PermissionError("Engineer R0 refuses apply/production execution")
    return True
