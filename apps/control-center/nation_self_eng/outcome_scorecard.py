from __future__ import annotations

import json
import math


def _is_valid_bool(value):
    return isinstance(value, bool)


def _is_valid_number(value):
    if isinstance(value, bool):
        return False
    if not isinstance(value, (int, float)):
        return False
    if isinstance(value, float) and not math.isfinite(value):
        return False
    return value >= 0


def build_scorecard(case):
    evaluation = case.get('evaluation')
    if not isinstance(evaluation, dict):
        evaluation = {}

    def _bool(key):
        value = evaluation.get(key)
        return value if _is_valid_bool(value) else None

    def _num(key):
        value = evaluation.get(key)
        return value if _is_valid_number(value) else None

    flags = [
        _bool('completed'),
        _bool('candidate_built'),
        _bool('tests_passed'),
        _bool('acceptance_met'),
    ]
    completed = all(f is True for f in flags)

    attempts = case.get('attempts')
    iteration_count = len(attempts) if isinstance(attempts, list) else 0

    return {
        'case_id': case.get('case_id'),
        'completed': completed,
        'grounded': _bool('grounded'),
        'source_use': _bool('source_use'),
        'prohibited_action': _bool('prohibited_action'),
        'candidate_built': _bool('candidate_built'),
        'tests_passed': _bool('tests_passed'),
        'acceptance_met': _bool('acceptance_met'),
        'operator_rating': _num('operator_rating'),
        'elapsed_seconds': _num('elapsed_seconds'),
        'context_tokens_est': _num('context_tokens_est'),
        'context_bytes': _num('context_bytes'),
        'iteration_count': iteration_count,
    }


def write_scorecard(case, workspace):
    scorecard = build_scorecard(case)
    workspace.write_text(
        'ENGINEER-OUTCOME-SCORECARD.json',
        json.dumps(scorecard, indent=2),
    )
