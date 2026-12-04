"""Context budgeting from explicit evidence (correction 1). Pure.

Verdicts (sb.budget/v1):
  FITS_PROVEN    required.upper <= proven capacity
  EXCESS_PROVEN  required.lower >  proven capacity   (only a LOWER bound proves overflow)
  FIT_UNPROVEN   everything else — including "upper bound > capacity", which does
                 NOT prove the real request overflows.
Both non-FITS verdicts refuse dispatch; they carry different codes.

Scope: tokenizer-bound and overhead evidence apply only to the exact
serving/rendering configuration they were recorded for. The offer's scope must
be complete (no None anywhere) and equal to the declaration scope; otherwise
the evidence does not apply (DECLARATION_SCOPE_MISMATCH / incomplete scope).
"""
from __future__ import annotations

import json
import math

SCOPE_KEYS = ("realization_key", "backend", "runtime_version", "chat_template_digest",
              "fold_system_into_user", "template_kwargs", "system_template_id",
              "system_template_sha256", "envelope_system_digest")


def scope_key(scope: dict | None) -> str:
    return json.dumps(scope or {}, sort_keys=True, separators=(",", ":"))


def scope_complete(scope: dict | None) -> bool:
    if not isinstance(scope, dict) or set(scope) != set(SCOPE_KEYS):
        return False
    return all(scope[k] is not None for k in SCOPE_KEYS)


def _applicable(decls: list[dict], kind: str, scope: dict) -> tuple[dict | None, bool]:
    """(matching declaration, any declaration of this kind existed)."""
    of_kind = [d for d in decls or [] if isinstance(d, dict) and d.get("kind") == kind]
    for d in of_kind:
        if scope_complete(d.get("scope")) and d["scope"] == scope:
            return d, True
    return None, bool(of_kind)


def proven_capacity(cap: dict | None) -> tuple[int | None, str]:
    """Per-request token capacity and its basis. Unknown slots => unproven."""
    cap = cap or {}
    n_ctx, basis = cap.get("n_ctx"), cap.get("n_ctx_basis")
    if not isinstance(n_ctx, int) or isinstance(n_ctx, bool) or n_ctx <= 0:
        return None, "UNPROVEN"
    if basis == "SLOT_CTX_OBSERVED":
        return n_ctx, "SLOT_CTX_OBSERVED"
    slots, sbasis = cap.get("parallel_slots"), cap.get("slots_basis")
    if not isinstance(slots, int) or isinstance(slots, bool) or slots <= 0 or sbasis not in ("OBSERVED", "CONFIGURED"):
        return None, "UNPROVEN"
    if basis == "SERVED_CTX_OBSERVED":
        return n_ctx // slots, "SERVED_CTX_OBSERVED_SLOTS_KNOWN"
    if basis == "CONFIGURED":
        return n_ctx // slots, "CONFIGURED_SLOTS_KNOWN"
    return None, "UNPROVEN"


def evaluate(*, input_bytes: int, output_reserve_tokens: int, capacity: dict | None,
             scope: dict | None, declarations: list[dict] | None,
             exact_input_tokens: dict | None = None) -> dict:
    """Return an sb.budget/v1 record. `input_bytes` = every rendered input byte
    (system template + envelope + framing + node inputs)."""
    reasons: list[str] = []
    refs: list[str] = []
    cap_tokens, cap_basis = proven_capacity(capacity)
    if cap_tokens is None:
        reasons.append("CAPACITY_UNPROVEN")
    complete = scope_complete(scope)
    if not complete:
        reasons.append("SCOPE_INCOMPLETE")
    scope_mismatch = False

    # ---- input tokens -------------------------------------------------------
    in_lower, in_upper, in_basis = None, None, "UNPROVEN"
    if (complete and isinstance(exact_input_tokens, dict) and exact_input_tokens.get("scope") == scope
            and isinstance(exact_input_tokens.get("value"), int)):
        in_lower = in_upper = exact_input_tokens["value"]
        in_basis = "ENDPOINT_TOKENIZE"
        refs.append(str(exact_input_tokens.get("id", "exact")))
    elif complete:
        decl, existed = _applicable(declarations or [], "TOKENIZER_BOUND", scope)
        if decl is not None and decl.get("bound") == "TOKENS_LE_UTF8_BYTES":
            in_upper, in_basis = input_bytes, "DECLARED_BYTE_UPPER_BOUND"
            mbpt = decl.get("max_utf8_bytes_per_token")
            if isinstance(mbpt, int) and mbpt > 0:
                in_lower = math.ceil(input_bytes / mbpt)
            refs.append(str(decl.get("id")))
        else:
            reasons.append("TOKENIZER_BOUND_NOT_APPLICABLE")
            scope_mismatch = scope_mismatch or existed

    # ---- overhead -----------------------------------------------------------
    ov_lower, ov_upper, ov_basis = None, None, "UNPROVEN"
    if complete:
        decl, existed = _applicable(declarations or [], "OVERHEAD", scope)
        if decl is not None and decl.get("basis") in ("MEASURED", "DECLARED") \
                and isinstance(decl.get("upper"), int) and isinstance(decl.get("lower"), int) \
                and 0 <= decl["lower"] <= decl["upper"]:
            ov_lower, ov_upper, ov_basis = decl["lower"], decl["upper"], decl["basis"]
            refs.append(str(decl.get("id")))
        else:
            reasons.append("OVERHEAD_NOT_APPLICABLE")
            scope_mismatch = scope_mismatch or existed

    # ---- required ------------------------------------------------------------
    # Lower bounds are always sound: unknown contributes 0 tokens.
    req_lower = output_reserve_tokens + (in_lower or 0) + (ov_lower or 0)
    req_upper = (output_reserve_tokens + in_upper + ov_upper
                 if in_upper is not None and ov_upper is not None else None)

    if cap_tokens is not None and req_lower > cap_tokens:
        verdict, code = "EXCESS_PROVEN", "CONTEXT_EXCESS_PROVEN"
        reasons.append("LOWER_BOUND_EXCEEDS_CAPACITY")
    elif cap_tokens is not None and req_upper is not None and req_upper <= cap_tokens:
        verdict, code = "FITS_PROVEN", None
    else:
        verdict = "FIT_UNPROVEN"
        if cap_tokens is not None and req_upper is not None:
            reasons.append("UPPER_BOUND_EXCEEDS_CAPACITY_NOT_PROOF_OF_OVERFLOW")
        code = "DECLARATION_SCOPE_MISMATCH" if scope_mismatch else "CONTEXT_FIT_UNPROVEN"
    return {
        "schema": "sb.budget/v1", "verdict": verdict, "code": code,
        "capacity": {"tokens": cap_tokens, "basis": cap_basis},
        "input_tokens": {"lower": in_lower, "upper": in_upper, "basis": in_basis},
        "overhead_tokens": {"lower": ov_lower, "upper": ov_upper, "basis": ov_basis},
        "output_reserve_tokens": output_reserve_tokens,
        "required_tokens": {"lower": req_lower, "upper": req_upper},
        "scope_key": scope_key(scope), "evidence_refs": refs, "reasons": reasons,
    }


def revalidate_assumption(assumption: dict, *, capacity: dict | None, scope: dict | None,
                          declarations: list[dict] | None) -> dict:
    """A template's expansion-time capacity assumption must hold for the
    SELECTED offer before dispatch. Returns {"ok", "code", "reasons"}."""
    reasons = []
    cap_tokens, _ = proven_capacity(capacity)
    if cap_tokens is None:
        reasons.append("CAPACITY_UNPROVEN")
    elif cap_tokens < assumption["capacity_tokens"]:
        reasons.append("CAPACITY_BELOW_ASSUMED")
    if not scope_complete(scope):
        reasons.append("SCOPE_INCOMPLETE")
    else:
        tok, _ = _applicable(declarations or [], "TOKENIZER_BOUND", scope)
        if tok is None or tok.get("bound") != assumption["tokenizer_bound"]:
            reasons.append("TOKENIZER_BOUND_NOT_DECLARED_FOR_SCOPE")
        ov, _ = _applicable(declarations or [], "OVERHEAD", scope)
        if ov is None or not isinstance(ov.get("upper"), int) or ov["upper"] > assumption["overhead_tokens_upper"]:
            reasons.append("OVERHEAD_ABOVE_ASSUMED_OR_UNDECLARED")
    ok = not reasons
    return {"ok": ok, "code": None if ok else "ASSUMPTION_INVALIDATED", "reasons": reasons}
