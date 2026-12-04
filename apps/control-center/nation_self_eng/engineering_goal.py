"""Operator-authored bounded goals; models cannot change job authority."""
from __future__ import annotations

import copy
import re
from pathlib import Path

from nation_self_eng.paths import require_relative, secret_reason, is_git_control

GOAL_CONTRACT = 'AI_NATION_ENGINEERING_GOAL_R0'
ORIGINS = {'operator', 'roadmap', 'doctor_opportunity', 'review_finding'}
DEPTHS = {'FAST', 'DEEP', 'SUPERBRAIN', 'AUTO'}
INVARIANTS = (
    'Isolated candidate only; independent review and HUMAN GO are pending.',
    'No deploy, commit, push, service/model lifecycle, desired-state change, fleet mutation or lease acquire.',
    'Model output cannot change acceptance tests, path scope, retries or authority.',
)


class GoalError(ValueError):
    pass


def relative(value):
    rel = require_relative(value)
    if secret_reason(rel) or is_git_control(rel) or ':' in str(rel):
        raise GoalError('secret_or_control_path')
    return rel.as_posix()


def member(path, scopes):
    """Exact files or explicitly trailing-slash directories; no glob authority."""
    return any(path == s or (s.endswith('/') and path.startswith(s)) for s in scopes)


def admitted_edit(path, goal):
    path = relative(path)
    if not member(path, goal['allowed_paths']) or member(path, goal['forbidden_paths']):
        raise GoalError('path_outside_goal: ' + path)
    if Path(path).suffix not in {'.py', '.md', '.json'}:
        raise GoalError('unsupported_candidate_file')
    return path


def bound_goal(value, test_ids):
    """A vague request returns NEEDS_SCOPING via GoalError, before model use."""
    if not isinstance(value, dict):
        raise GoalError('NEEDS_SCOPING: goal object required')
    g = copy.deepcopy(value)
    for key in ('goal_id', 'goal', 'motivation'):
        if not isinstance(g.get(key), str) or not g[key].strip():
            raise GoalError('NEEDS_SCOPING: ' + key)
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', g['goal_id']):
        raise GoalError('invalid_goal_id')
    provenance = g.get('provenance')
    if not isinstance(provenance, dict) or provenance.get('origin') not in ORIGINS or not provenance.get('reference'):
        raise GoalError('NEEDS_SCOPING: provenance')
    if g.get('requested_depth', 'FAST') not in DEPTHS:
        raise GoalError('invalid_requested_depth')
    for key in ('constraints', 'protected_invariants', 'allowed_paths', 'forbidden_paths', 'relevant_systems'):
        if not isinstance(g.get(key), list) or not all(isinstance(x, str) and x.strip() for x in g[key]):
            raise GoalError('NEEDS_SCOPING: ' + key)
    if not g['allowed_paths']:
        raise GoalError('NEEDS_SCOPING: allowed_paths')
    for key in ('allowed_paths', 'forbidden_paths'):
        g[key] = [relative(x.rstrip('/')) + ('/' if x.endswith('/') else '') for x in g[key]]
    criteria = g.get('acceptance_criteria')
    if not isinstance(criteria, list) or not criteria:
        raise GoalError('NEEDS_SCOPING: acceptance_criteria')
    seen = set()
    for c in criteria:
        if (not isinstance(c, dict) or not isinstance(c.get('id'), str) or c['id'] in seen
                or not isinstance(c.get('description'), str) or not c['description'].strip()
                or not isinstance(c.get('test_ids'), list) or not c['test_ids']
                or not all(isinstance(t, str) and t in test_ids for t in c['test_ids'])):
            raise GoalError('NEEDS_SCOPING: each criterion needs unique ID and registered tests')
        seen.add(c['id'])
    g.update(contract=GOAL_CONTRACT, requested_depth=g.get('requested_depth', 'FAST'),
             authority='BUILD_IN_ISOLATE_ONLY', apply=False)
    g['protected_invariants'] = list(dict.fromkeys([*INVARIANTS, *g['protected_invariants']]))
    return g
