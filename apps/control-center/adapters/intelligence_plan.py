"""I2-D: a compact deterministic plan, not hidden reasoning or a model planner."""
import re
from adapters import warm_selection

STRATEGIES = ('DIRECT', 'REVIEW', 'RETRIEVE_THEN_ANSWER', 'CANDIDATE_AND_REVIEW', 'PARALLEL_CANDIDATES', 'DECOMPOSE')


def plan(message, *, requested='AUTO', prior=(), retrieval=False, budget_s=180, subtasks=(), criteria=()):
    route = warm_selection.task_route(message)
    if route == 'GENERAL' and re.search(r'\b(now|second|those|which one|powershell fix)\b', message, re.I) and prior:
        route = prior[-1].get('family') or 'GENERAL'
    review = bool(re.search(r'\b(check .*danger(?:ous)?|review .*safety|check .*safe|independent review|review (?:it|the code)|check .*defects)\b', message, re.I))
    strategy = 'DIRECT'; reason = 'One suitable warm model suffices for an ordinary request.'
    rejected = []; uncertainty = []
    if requested in ('REVIEW', 'CANDIDATE_AND_REVIEW') or (review and route == 'CODING'):
        strategy = 'CANDIDATE_AND_REVIEW'; reason = 'Explicit review requirement; revision only for grounded actionable defects.'
    elif requested in ('AUTO', 'DECOMPOSE') and len(subtasks) == 2 and criteria and budget_s >= 30:
        strategy = 'DECOMPOSE'; reason = 'Two caller-specified separable objectives with integration criteria.'
    elif (requested == 'PARALLEL_CANDIDATES' or (requested == 'AUTO' and re.search(r'\b(two approaches|two alternatives|independent candidates)\b', message, re.I))) and criteria and budget_s >= 30:
        strategy = 'PARALLEL_CANDIDATES'; reason = 'Explicit alternatives and criteria; at most two candidates and one judge.'
    elif requested in ('DECOMPOSE', 'PARALLEL_CANDIDATES'):
        rejected.append(requested + ': needs explicit objectives/criteria and at least 30 seconds'); uncertainty.append('Stronger strategy unavailable under this request budget')
    elif retrieval and requested != 'DIRECT':
        strategy = 'RETRIEVE_THEN_ANSWER'; reason = 'Local evidence is requested; supply only approved relevant excerpts.'
    if requested == 'DIRECT': strategy = 'DIRECT'; reason = 'Explicit direct strategy.'
    if route == 'GENERAL': uncertainty.append('Ambiguous/unclassified task family remains GENERAL')
    return {'strategy': strategy, 'task_family': route, 'selected_models': [], 'reason': reason,
            'evidence_requirements': ['allowlisted local sources'] if retrieval else [],
            'stage_budget': {'deadline_s': budget_s, 'max_candidates': 2 if strategy in ('PARALLEL_CANDIDATES', 'DECOMPOSE') else 1,
                             'max_reviewer_or_judge': 1 if strategy != 'DIRECT' else 0,
                             'max_finalizers': 1 if strategy == 'CANDIDATE_AND_REVIEW' else 0},
            'alternatives_rejected': rejected, 'uncertainty': uncertainty,
            'subtasks': list(subtasks), 'criteria': list(criteria)}
