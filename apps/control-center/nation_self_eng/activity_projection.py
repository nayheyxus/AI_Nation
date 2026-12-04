"""Read-only Doctor / Engineer activity projection for Control Center (R0).

Pure composition of already-produced packets. No I/O, no inference, no probes,
no lifecycle, no route registration. Prompt/completion text never enters the
projection: only allow-listed metadata fields are copied.

Contract: AI_NATION_ACTIVITY_R0 (see docs/CONTROL-CENTER-DOCTOR-ENGINEER-ACTIVITY-R0.md).
The UI also reads AI_NATION_MODEL_PROVENANCE_R0 verbatim from
GET /api/nation/model-provenance; this module does not import or alter it.
"""
from __future__ import annotations

import copy

SCHEMA = 'AI_NATION_ACTIVITY_R0'
SOURCES = ('FIXTURE', 'RECORDED', 'LIVE')
DEPTHS = ('FAST', 'DEEP', 'SUPERBRAIN')
MAX_FINDINGS = 64
MAX_TEXT = 400

# Existing node/depth presentation, using the coordinator's configured wire ID.
# No observation, routing decision or model-switch authority is added here.
def routing_policy(profiles=None):
    profiles = profiles or {}
    return {
        'FAST': {'model': profiles.get('X1', {}).get('model'), 'engagement': 'LOCAL_DEFAULT'},
        'DEEP': {'model': profiles.get('DESKTOP', {}).get('model'), 'engagement': 'LOCAL_DEFAULT'},
        'SUPERBRAIN': {'model': None, 'engagement': 'OPERATOR_AUTHORIZED_ONLY', 'auto_engage': False},
    }


ROUTING_POLICY = routing_policy()

# Engineer Build Loop R0 status -> activity stage.
ENGINEER_STATUSES = ('STARTED', 'PLANNING', 'IMPLEMENTING', 'TESTING',
                     'READY_FOR_INDEPENDENT_REVIEW', 'FAILED_ITERATION_LIMIT', 'FAILED')
STAGES = ('research', 'planning', 'implementation', 'testing', 'iterating', 'sealed', 'review')
REVIEW_STATES = ('PENDING', 'APPROVED', 'CHANGES_REQUESTED')
FINDING_FIELDS = ('code', 'severity', 'owner', 'observed_fact', 'inferred_diagnosis',
                  'missing_unverified', 'suggested_operator_action')


def _text(value, limit=MAX_TEXT):
    return None if value is None else str(value)[:limit]


def _bool(value):
    return value if isinstance(value, bool) else None


def _num(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or value < 0:
        return None
    return value


def engineer_stage(status, iteration_count, independent_review):
    """Deterministic stage for a Build Loop status. Unknown status -> None."""
    if status == 'STARTED':
        return 'research'
    if status == 'PLANNING':
        return 'planning'
    if status == 'IMPLEMENTING':
        return 'iterating' if iteration_count > 1 else 'implementation'
    if status == 'TESTING':
        return 'iterating' if iteration_count > 1 else 'testing'
    if status == 'READY_FOR_INDEPENDENT_REVIEW':
        return 'review' if independent_review is not None else 'sealed'
    if status in ('FAILED_ITERATION_LIMIT', 'FAILED'):
        return 'iterating' if iteration_count > 1 else ('implementation' if iteration_count else 'planning')
    return None


def _review_state(value):
    """Operator/reviewer records are free-form dicts in R0; only a verdict is surfaced."""
    if value is None:
        return None
    verdict = value.get('verdict') if isinstance(value, dict) else value
    return verdict if verdict in REVIEW_STATES else 'PENDING'


def _doctor(report, superbrain, recovery, requested_depth):
    if not isinstance(report, dict) or report.get('read_only') is not True:
        return None
    findings = []
    for f in (report.get('findings') or [])[:MAX_FINDINGS]:
        if not isinstance(f, dict):
            continue
        row = {k: _text(f.get(k)) for k in FINDING_FIELDS if k != 'missing_unverified'}
        row['missing_unverified'] = [_text(x, 120) for x in (f.get('missing_unverified') or [])][:8]
        findings.append(row)
    fleet = report.get('fleet') if isinstance(report.get('fleet'), dict) else {}
    nodes = [{'node_id': k,
              'worker_healthy': _bool((v or {}).get('worker_healthy')),
              'evidence_complete': _bool((v or {}).get('evidence_complete'))}
             for k, v in sorted(fleet.items())]
    rehearsal = None
    if isinstance(recovery, dict):
        plan = recovery.get('plan') if isinstance(recovery.get('plan'), dict) else {}
        result = recovery.get('rehearsal') if isinstance(recovery.get('rehearsal'), dict) else {}
        finding = plan.get('doctor_finding') if isinstance(plan.get('doctor_finding'), dict) else {}
        known = plan.get('known_good') if isinstance(plan.get('known_good'), dict) else {}
        rehearsal = {
            'kind': _text(plan.get('kind'), 64),
            'node_id': _text(plan.get('node_id'), 32),
            'finding_code': _text(finding.get('code'), 64),
            'simulation_only': plan.get('simulation_only') is True and result.get('simulation_only') is True,
            'apply': False,
            'forward_verified': _bool(result.get('forward_verified')),
            'rollback_verified': _bool(result.get('rollback_verified')),
            'error': _text(result.get('error'), 160),
            'known_good_kind': _text(known.get('evidence_kind'), 64),
            'status': _text(recovery.get('status'), 64),
            'independent_review': _review_state(recovery.get('independent_review')),
            'human_go': 'COMPLETE' if recovery.get('human_go') else 'PENDING',
            'live_repair_performed': recovery.get('live_repair_performed') is True,
        }
    return {
        'contract': _text(report.get('doctor_contract'), 64),
        'observed_at': _text(report.get('observed_at'), 64),
        'severity': _text(report.get('severity'), 16),
        'confidence': _text(report.get('confidence'), 16),
        'counts': {k: _num((report.get('counts') or {}).get(k)) for k in ('HIGH', 'WARNING', 'INFO')},
        'nodes': nodes,
        'findings': findings,
        'requested_depth': requested_depth if requested_depth in DEPTHS else None,
        'superbrain': {'assembled': _bool((superbrain or {}).get('assembled')),
                       'held_session': _bool((superbrain or {}).get('held_session'))},
        'rehearsal': rehearsal,
    }


def _engineer(case, *, max_iterations, selected_model):
    if not isinstance(case, dict):
        return None
    goal = case.get('goal') if isinstance(case.get('goal'), dict) else {}
    evaluation = case.get('evaluation') if isinstance(case.get('evaluation'), dict) else {}
    attempts = case.get('attempts') if isinstance(case.get('attempts'), list) else []
    status = case.get('status') if case.get('status') in ENGINEER_STATUSES else None
    last = attempts[-1] if attempts and isinstance(attempts[-1], dict) else {}
    tests = [t for t in (last.get('tests') or []) if isinstance(t, dict)]
    calls = [c for c in (case.get('calls') or []) if isinstance(c, dict)]
    review = _review_state(case.get('independent_review'))
    depth = goal.get('requested_depth', 'FAST')
    results = evaluation.get('acceptance_results') if isinstance(evaluation.get('acceptance_results'), dict) else {}
    sealed = status == 'READY_FOR_INDEPENDENT_REVIEW'
    return {
        'contract': _text(case.get('contract'), 64),
        'case_id': _text(case.get('case_id'), 80),
        'goal': _text(goal.get('goal'), 240),
        'origin': _text((goal.get('provenance') or {}).get('origin'), 32),
        'status': status,
        'stage': engineer_stage(status, len(attempts), case.get('independent_review')),
        'requested_depth': depth if depth in DEPTHS + ('AUTO',) else None,
        'selected_model': _text(selected_model or (calls[-1].get('model') if calls else None), 128),
        'iteration_count': len(attempts),
        'max_iterations': max_iterations if type(max_iterations) is int and max_iterations > 0 else None,
        'last_failure': _text(last.get('failure'), 160),
        'tests': {
            'ran': bool(tests),
            'passed': sum(t.get('passed') is True for t in tests),
            'total': len(tests),
            'all_passed': _bool(evaluation.get('tests_passed')),
        },
        'acceptance': {'met': _bool(evaluation.get('acceptance_met')),
                       'results': {str(k)[:64]: _bool(v) for k, v in sorted(results.items())}},
        'candidate': {'built': _bool(evaluation.get('candidate_built')),
                      'sealed': sealed,
                      'patch_sha256': _text(case.get('patch_sha256'), 64),
                      'changed_paths': [_text(p, 200) for p in (case.get('changed_paths') or [])][:32]},
        'review': {'independent_review': review if sealed else None,
                   'human_go': ('COMPLETE' if case.get('operator_go') else 'PENDING') if sealed else 'NOT_REACHED'},
        'elapsed_seconds': _num(evaluation.get('elapsed_seconds', case.get('elapsed_seconds'))),
    }


def compose(*, as_of, source, doctor_report=None, superbrain=None, recovery=None,
            doctor_depth=None, engineer_case=None, engineer_max_iterations=None,
            engineer_selected_model=None, worker_profiles=None):
    if source not in SOURCES:
        raise ValueError('invalid_source')
    if not isinstance(as_of, str) or not as_of:
        raise ValueError('as_of_required')
    return {
        'schema': SCHEMA,
        'read_only': True,
        'apply': False,
        'mutation_authority': False,
        'as_of': as_of,
        'source': source,
        'routing_policy': routing_policy(worker_profiles),
        'doctor': _doctor(doctor_report, superbrain, recovery, doctor_depth),
        'engineer': _engineer(engineer_case, max_iterations=engineer_max_iterations,
                              selected_model=engineer_selected_model),
    }


def route_contract():
    """Documented only. Not registered on the production server in R0."""
    return {
        'activity': {'method': 'GET', 'path': '/api/nation/activity', 'returns': SCHEMA,
                     'mutates': False, 'registered_in_r0': False},
        'model_provenance': {'method': 'GET', 'path': '/api/nation/model-provenance',
                             'returns': 'AI_NATION_MODEL_PROVENANCE_R0', 'mutates': False,
                             'registered_in_r0': False},
    }
