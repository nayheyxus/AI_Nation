"""Deterministic gates. Pure functions over bounded strings.

grounded_issues_v1 / verified_revision_v1 are ports of
control-center/adapters/intelligence.py review_decision / revision at
12f5895. They keep the legacy exception surface exactly: where the legacy
function lets an exception escape (verified_revision on non-object JSON raises
AttributeError), the port raises GateError so the executor maps it to a node
failure (BAD_RESPONSE) — which is what warm_task's surrounding try/except did.

Gate PARITY (tests/test_fabric_gates.py) proves port fidelity only. It makes no
claim that these gates improve answer quality (see design Addendum A §A10).
"""
from __future__ import annotations

import json


class GateError(Exception):
    """The gate could not classify its input; the node attempt fails (BAD_RESPONSE)."""


def completed_v1(text, *, completion: str, finish_reason) -> str:
    """COMPLETE | PARTIAL. Empty output is not classifiable (GateError)."""
    if not isinstance(text, str) or not text.strip():
        raise GateError("EMPTY_OUTPUT")
    if completion != "COMPLETE" or finish_reason is None or finish_reason == "length":
        return "PARTIAL"
    return "COMPLETE"


def grounded_issues_v1(critique_text: str, primary_text: str, *, max_issues: int = 4) -> dict:
    """ACTIONABLE (with issue ids) | NOT_ACTIONABLE | INVALID."""
    try:
        data = json.loads(critique_text)
        issues = data['issues']
        if not isinstance(issues, list) or len(issues) > max_issues:
            raise ValueError()
        if not issues:
            return {"outcome": "NOT_ACTIONABLE", "issue_ids": []}
        for issue in issues:
            if set(issue) != {'id', 'quote', 'defect'} or not all(isinstance(issue[k], str) for k in issue):
                raise ValueError()
            if not 8 <= len(issue['quote']) <= 500 or issue['quote'] not in primary_text \
                    or not 1 <= len(issue['defect']) <= 500:
                raise ValueError()
        return {"outcome": "ACTIONABLE", "issue_ids": [i['id'] for i in issues]}
    except (KeyError, TypeError, ValueError):
        return {"outcome": "INVALID", "issue_ids": []}


def verified_revision_v1(final_text: str, *, review_issue_ids: list, requirements: list) -> dict:
    """PASS (with revised answer) | FAIL. Raises GateError where legacy raised."""
    try:
        data = json.loads(final_text)
        try:
            if data.get('actionable_verified') is not True:
                return {"outcome": "FAIL", "answer": None}
        except AttributeError as exc:     # legacy: escapes revision() -> node failure
            raise GateError("NON_OBJECT_JSON") from exc
        text = data['answer']; ids = data['validated_issue_ids']
        if not isinstance(text, str) or not text.strip() or not isinstance(ids, list) or not ids:
            return {"outcome": "FAIL", "answer": None}
        if not all(i in review_issue_ids for i in ids):
            return {"outcome": "FAIL", "answer": None}
        if any(r not in text for r in requirements):
            return {"outcome": "FAIL", "answer": None}
        return {"outcome": "PASS", "answer": text}
    except (KeyError, TypeError, ValueError):
        return {"outcome": "FAIL", "answer": None}
