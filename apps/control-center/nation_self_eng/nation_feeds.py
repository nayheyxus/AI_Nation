"""GET-only Control Center feeds for landed Doctor/Engineer activity.

Does not probe the fleet, run inference, or load test fixtures as live data.
Doctor stays null unless a current Doctor report is supplied (LIVE has none).
Engineer is idle unless stored Engineer provenance is inside the R0.1 freshness
window. Provenance-derived Engineer activity never invents goal, tests, review,
or candidate results.

R0.1 freshness: last Engineer event ended_at/started_at within FRESHNESS_SECONDS
of as_of. Outside that window Engineer is idle; recent_engineer_calls remain.

Backlog MODEL_PROVENANCE_SHARED_STORE_R1: the jsonl path follows the Windows
account via LOCALAPPDATA unless NATION_MODEL_PROVENANCE_PATH is set. This feed
does not claim a cross-account shared store.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter

from nation_self_eng.activity_projection import compose
from nation_self_eng import model_provenance

# Approved AI_NATION_MODEL_PROVENANCE_R0 record() fields. Unknown jsonl keys drop.
PROVENANCE_EVENT_FIELDS = (
    'schema', 'event_id', 'case_id', 'actor', 'requested_depth', 'provider',
    'endpoint', 'requested_model', 'returned_model', 'response_id', 'started_at',
    'ended_at', 'elapsed_seconds', 'prompt_tokens', 'context_tokens',
    'completion_tokens', 'finish_reason', 'status', 'error', 'isolate_id',
    'candidate_id',
)
PROVENANCE_EVENT_FIELD_SET = frozenset(PROVENANCE_EVENT_FIELDS)

# Provenance-derived Engineer activity. No goal/tests/review/acceptance keys.
ENGINEER_ACTIVITY_FIELDS = (
    'case_id', 'actor', 'requested_depth', 'selected_model', 'provider',
    'last_call_status', 'call_count', 'elapsed_seconds', 'last_activity_at',
    'candidate_id', 'stage', 'execution',
)

FRESHNESS_SECONDS = 1800  # 30 minutes. Documented R0.1 window.
MAX_TAIL_BYTES = 262144   # 256 KiB. Newest lines retained; no full-file read.
STAGE_UNKNOWN = 'UNKNOWN'
EXECUTION_RECENT = 'recent'
STORE_BACKLOG = 'MODEL_PROVENANCE_SHARED_STORE_R1'


def _now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _parse_time(value):
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith('Z'):
        text = text[:-1] + '+00:00'
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def _as_of_text(value):
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    if isinstance(value, str) and value.strip():
        return value.strip()
    return _now()


def _project_event(raw):
    """Allowlisted provenance metadata only. Unknown keys, including secret-like
    names, are dropped without inspecting values."""
    if not isinstance(raw, dict):
        return None
    if raw.get('schema') != model_provenance.SCHEMA:
        return None
    event = {key: raw[key] for key in PROVENANCE_EVENT_FIELDS if key in raw}
    if event.get('actor') not in model_provenance.ACTORS:
        return None
    return event


def _log_path():
    override = getattr(model_provenance, '_path_override', None)
    if override:
        return Path(override)
    return model_provenance.default_path()


def _tail_lines(path, *, max_bytes=MAX_TAIL_BYTES, max_lines=model_provenance.MAX_EVENTS):
    """Bounded newest-first read. Does not load an unbounded log into memory."""
    try:
        size = path.stat().st_size
    except OSError:
        return []
    if size <= 0:
        return []
    try:
        with path.open('rb') as handle:
            if size > max_bytes:
                handle.seek(size - max_bytes)
                blob = handle.read(max_bytes)
                newline = blob.find(b'\n')
                if newline >= 0:
                    blob = blob[newline + 1:]
            else:
                blob = handle.read()
    except OSError:
        return []
    text = blob.decode('utf-8', errors='replace')
    lines = text.splitlines()
    if type(max_lines) is not int or max_lines < 1:
        max_lines = model_provenance.MAX_EVENTS
    return lines[-max_lines:]


def _persisted_events():
    rows = []
    path = _log_path()
    if path.is_file():
        for line in _tail_lines(path):
            try:
                raw = json.loads(line)
            except json.JSONDecodeError:
                continue
            event = _project_event(raw)
            if event is not None:
                rows.append(event)
    by_id = {e.get('event_id'): e for e in rows if e.get('event_id')}
    anonymous = [e for e in rows if not e.get('event_id')]
    for event in model_provenance.recent(model_provenance.MAX_EVENTS):
        projected = _project_event(event)
        if projected is None:
            continue
        if projected.get('event_id'):
            by_id[projected['event_id']] = projected
        else:
            anonymous.append(projected)
    ordered = list(by_id.values()) + anonymous
    ordered.sort(key=lambda e: str(e.get('started_at') or e.get('ended_at') or ''))
    return ordered[-model_provenance.MAX_EVENTS:]


def _event_time(event):
    return _parse_time(event.get('ended_at')) or _parse_time(event.get('started_at'))


def _is_fresh(event, as_of):
    moment = _event_time(event)
    now = _parse_time(as_of) or _parse_time(_now())
    if moment is None or now is None:
        return False
    age = (now - moment).total_seconds()
    return -1 <= age <= FRESHNESS_SECONDS


def _engineer_from_provenance(events, as_of):
    engineers = [e for e in events if e.get('actor') == 'Engineer']
    if not engineers:
        return None
    last = engineers[-1]
    if not _is_fresh(last, as_of):
        return None
    case_id = last.get('case_id')
    if case_id:
        case_events = [e for e in engineers if e.get('case_id') == case_id]
    else:
        case_events = [last]
    elapsed = 0.0
    have_elapsed = False
    candidate_id = None
    for event in case_events:
        value = event.get('elapsed_seconds')
        if not isinstance(value, bool) and isinstance(value, (int, float)) and value == value and value >= 0:
            elapsed += float(value)
            have_elapsed = True
        if event.get('candidate_id'):
            candidate_id = event.get('candidate_id')
    activity = {
        'case_id': last.get('case_id'),
        'actor': 'Engineer',
        'requested_depth': last.get('requested_depth'),
        'selected_model': last.get('returned_model') or last.get('requested_model'),
        'provider': last.get('provider'),
        'last_call_status': last.get('status'),
        'call_count': len(case_events),
        'elapsed_seconds': round(elapsed, 3) if have_elapsed else None,
        'last_activity_at': last.get('ended_at') or last.get('started_at'),
        'candidate_id': candidate_id,
        'stage': STAGE_UNKNOWN,
        'execution': EXECUTION_RECENT,
    }
    return {key: activity[key] for key in ENGINEER_ACTIVITY_FIELDS}


def _store_notice():
    return {
        'shared': False,
        'follows_windows_account': True,
        'backlog': STORE_BACKLOG,
        'note': 'jsonl path uses LOCALAPPDATA unless NATION_MODEL_PROVENANCE_PATH is set',
    }


def live_activity(*, now=None, controller=None):
    """LIVE projection. Fixtures are never used. Doctor is null without a
    stored checkup report. Engineer is null unless Engineer provenance is fresh."""
    as_of = _as_of_text(now)
    from nation_self_eng.doctor_run import get_controller

    ctl = controller if controller is not None else get_controller()
    status = ctl.snapshot(include_report=True)
    report = status.get('latest_report')
    import cc_config
    view = compose(as_of=as_of, source='LIVE', doctor_report=report,
                   worker_profiles=cc_config.worker_profiles())
    view['engineer'] = _engineer_from_provenance(_persisted_events(), as_of)
    checkup = {
        'state': status.get('state'),
        'run_id': status.get('run_id'),
        'started_at': status.get('started_at'),
        'completed_at': status.get('completed_at'),
        'error_code': status.get('error_code'),
        'error_type': status.get('error_type'),
        'latest_report_run_id': status.get('latest_report_run_id'),
        'latest_report_completed_at': status.get('latest_report_completed_at'),
        'repairs': False,
    }
    if status.get('state') in ('IDLE', None) and report is None:
        return view
    if view['doctor'] is None and status.get('state') in ('QUEUED', 'RUNNING', 'ERROR', 'COMPLETE'):
        view['doctor'] = {
            'contract': None,
            'observed_at': None,
            'severity': None,
            'confidence': None,
            'counts': {'HIGH': None, 'WARNING': None, 'INFO': None},
            'nodes': [],
            'findings': [],
            'requested_depth': None,
            'superbrain': {'assembled': None, 'held_session': None},
            'rehearsal': None,
        }
    if view['doctor'] is not None:
        view['doctor']['checkup'] = checkup
    return view


def live_provenance(limit=20):
    if type(limit) is not int or not 1 <= limit <= model_provenance.MAX_EVENTS:
        limit = 20
    events = _persisted_events()
    engineers = [e for e in events if e.get('actor') == 'Engineer'][-limit:]
    doctors = [e for e in events if e.get('actor') == 'Doctor'][-limit:]
    current = None
    if engineers:
        last = engineers[-1]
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
        'schema': model_provenance.SCHEMA,
        'read_only': True,
        'apply': False,
        'recent_engineer_calls': engineers,
        'recent_doctor_calls': doctors,
        'current_case': current,
        'store': _store_notice(),
    }


def build_router(*, activity_fn=None, provenance_fn=None):
    router = APIRouter()
    activity = activity_fn or live_activity
    provenance = provenance_fn or live_provenance

    @router.get('/api/nation/activity')
    def get_activity():
        return activity()

    @router.get('/api/nation/model-provenance')
    def get_provenance():
        return provenance()

    return router


def default_router():
    return build_router()
