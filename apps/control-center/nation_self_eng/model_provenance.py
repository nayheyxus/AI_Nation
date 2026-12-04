"""Bounded metadata-only record of Doctor/Engineer local-model calls.

Does not store prompt text, completions, credentials, or bearer tokens.
Does not reroute inference through Control Center.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import threading
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

SCHEMA = 'AI_NATION_MODEL_PROVENANCE_R0'
ACTORS = {'Doctor', 'Engineer'}
DEPTHS = {'FAST', 'DEEP', 'SUPERBRAIN'}
MAX_EVENTS = 256
MAX_ERROR = 160
_FORBIDDEN_KEYS = {'messages', 'content', 'text', 'prompt', 'authorization',
                   'bearer', 'password', 'cookie', 'token', 'secret', 'credential'}
_BEARER = re.compile(r'(?i)bearer\s+\S+')
_TOKENISH = re.compile(r'(?i)(token|secret|password|authorization)\s*[:=]\s*\S+')

_lock = threading.Lock()
_bound = ContextVar('nation_model_call_ctx', default=None)
_events: list = []
_path_override = None


def _now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ')


def default_path():
    base = os.environ.get('NATION_MODEL_PROVENANCE_PATH')
    if base:
        return Path(base)
    root = os.environ.get('LOCALAPPDATA') or os.environ.get('TMP') or '.'
    return Path(root) / 'AI-Nation' / 'model-provenance-r0' / 'events.jsonl'


def sanitize_endpoint(url):
    if not isinstance(url, str) or not url.strip():
        return None
    parts = urlsplit(url.strip())
    host = parts.hostname or ''
    if parts.port:
        host = f'{host}:{parts.port}'
    path = parts.path or ''
    if not path.endswith('/chat/completions') and path.rstrip('/').endswith('/v1'):
        path = path.rstrip('/') + '/chat/completions'
    scheme = parts.scheme or 'http'
    return urlunsplit((scheme, host, path, '', ''))


def sanitize_error(value):
    if value is None:
        return None
    text = _BEARER.sub('bearer [redacted]', str(value))
    text = _TOKENISH.sub(r'\1=[redacted]', text)
    return text[:MAX_ERROR]


def _usage_int(usage, *names):
    if not isinstance(usage, dict):
        return None
    for name in names:
        value = usage.get(name)
        if type(value) is int and value >= 0:
            return value
    return None


@contextmanager
def bind_call(**fields):
    current = dict(_bound.get() or {})
    current.update({k: v for k, v in fields.items() if v is not None})
    token = _bound.set(current)
    try:
        yield current
    finally:
        _bound.reset(token)


def _strip_forbidden(value):
    if isinstance(value, dict):
        return {k: _strip_forbidden(v) for k, v in value.items()
                if str(k).casefold() not in _FORBIDDEN_KEYS}
    return value


def record(*, actor=None, provider, endpoint, requested_model, returned_model=None,
           response_id=None, started_at, ended_at=None, elapsed_seconds=0, usage=None,
           finish_reason=None, error=None, case_id=None, requested_depth=None,
           isolate_id=None, candidate_id=None):
    ctx = dict(_bound.get() or {})
    actor = actor or ctx.get('actor') or 'Engineer'
    if actor not in ACTORS:
        actor = 'Engineer'
    depth = requested_depth or ctx.get('requested_depth')
    if depth not in DEPTHS:
        depth = None
    event = {
        'schema': SCHEMA,
        'event_id': secrets.token_hex(8),
        'case_id': case_id or ctx.get('case_id'),
        'actor': actor,
        'requested_depth': depth,
        'provider': str(provider or '')[:64],
        'endpoint': sanitize_endpoint(endpoint),
        'requested_model': None if requested_model is None else str(requested_model)[:128],
        'returned_model': None if returned_model is None else str(returned_model)[:128],
        'response_id': None if not isinstance(response_id, str) else response_id[:128],
        'started_at': started_at,
        'ended_at': ended_at or _now(),
        'elapsed_seconds': round(float(elapsed_seconds or 0), 3),
        'prompt_tokens': _usage_int(usage, 'prompt_tokens'),
        'context_tokens': _usage_int(usage, 'prompt_tokens', 'context_tokens'),
        'completion_tokens': _usage_int(usage, 'completion_tokens'),
        'finish_reason': None if finish_reason is None else str(finish_reason)[:32],
        'status': 'error' if error else 'success',
        'error': sanitize_error(error),
        'isolate_id': isolate_id or ctx.get('isolate_id'),
        'candidate_id': candidate_id or ctx.get('candidate_id'),
    }
    event = _strip_forbidden(event)
    with _lock:
        _events.append(event)
        del _events[:-MAX_EVENTS]
        path = Path(_path_override) if _path_override else default_path()
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('a', encoding='utf-8', newline='\n') as handle:
                handle.write(json.dumps(event, sort_keys=True) + '\n')
        except OSError:
            pass
    return event


def recent(limit=50, *, actor=None, case_id=None):
    if type(limit) is not int or not 1 <= limit <= MAX_EVENTS:
        limit = 50
    with _lock:
        rows = list(_events)
    if actor in ACTORS:
        rows = [e for e in rows if e.get('actor') == actor]
    if case_id:
        rows = [e for e in rows if e.get('case_id') == case_id]
    return rows[-limit:]


def reset_for_tests(path=None):
    global _path_override
    with _lock:
        _events.clear()
        _path_override = str(path) if path is not None else None


def projection(case=None, *, limit=20):
    calls = recent(limit, actor='Engineer')
    current = None
    if isinstance(case, dict):
        evaluation = case.get('evaluation') if isinstance(case.get('evaluation'), dict) else {}
        goal = case.get('goal') if isinstance(case.get('goal'), dict) else {}
        current = {
            'case_id': case.get('case_id') or goal.get('goal_id'),
            'status': case.get('status'),
            'requested_depth': goal.get('requested_depth'),
            'tests_passed': evaluation.get('tests_passed'),
            'candidate_status': case.get('status'),
            'patch_sha256': case.get('patch_sha256'),
            'elapsed_seconds': evaluation.get('elapsed_seconds'),
            'prompt_tokens': evaluation.get('context_tokens_est'),
        }
    elif calls:
        last = calls[-1]
        current = {
            'case_id': last.get('case_id'),
            'status': last.get('status'),
            'requested_depth': last.get('requested_depth'),
            'selected_model': last.get('returned_model') or last.get('requested_model'),
            'elapsed_seconds': last.get('elapsed_seconds'),
            'prompt_tokens': last.get('prompt_tokens'),
            'completion_tokens': last.get('completion_tokens'),
            'isolate_id': last.get('isolate_id'),
            'candidate_id': last.get('candidate_id'),
        }
    return {
        'schema': SCHEMA,
        'read_only': True,
        'apply': False,
        'recent_engineer_calls': calls,
        'current_case': current,
    }


def build_router(store_recent=None):
    from fastapi import APIRouter
    router = APIRouter()
    load = store_recent or (lambda: projection())

    @router.get('/api/nation/model-provenance')
    def get_provenance():
        return load()

    return router
