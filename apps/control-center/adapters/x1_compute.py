"""X1-only fixed R0.1 adapter. No alternate lifecycle or process management.

Uses the accepted Fabric SQLite task journal: claim before dispatch, no replay
of unfinished claims. A small preview/gate table serializes X1 operator clicks.
The default service cannot mutate until explicitly enabled outside the browser.
"""
from __future__ import annotations

from contextlib import closing
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import threading
import time

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from typing import Literal

from adapters.fabric_task import TaskStore, canonical

ACTIONS = ('enter', 'restore', 'reconcile')
PHASES = ('PREFLIGHT', 'STOPPING', 'STOPPED', 'RESTORING', 'VERIFYING', 'COMPLETE', 'FAILED', 'UNKNOWN')
PS = r'<local-path>\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
BRIDGE = Path(__file__).resolve().parents[1] / 'tools' / 'x1-compute-bridge.ps1'


class Refused(Exception):
    def __init__(self, code, blockers=()):
        self.code, self.blockers = code, list(blockers)


class FixedRunner:
    """Only seven compile-time calls. Never shell=True or browser arguments."""
    def __call__(self, operation):
        if operation not in ('status', 'enter-preview', 'restore-preview', 'reconcile-preview', *ACTIONS):
            raise Refused('FIXED_OPERATION_REQUIRED')
        # Child inherits the legitimate CC identity; no runas, token copy or ACL edits.
        child = subprocess.Popen([PS, '-NoLogo', '-NoProfile', '-NonInteractive',
                                  '-File', str(BRIDGE), '-Operation', operation],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        try:
            out, _err = child.communicate(timeout=600 if operation in ACTIONS else 180)
        except subprocess.TimeoutExpired:
            # Do not kill the script after a possibly committed lifecycle request.
            # Drain/reap without retrying. Durable uncertainty blocks new dispatch.
            threading.Thread(target=child.communicate, daemon=True).start()
            raise Refused('OPERATION_TIMEOUT_UNCERTAIN') from None
        try:
            result = json.loads(out.decode('utf-8-sig'))
            if not isinstance(result, dict):
                raise ValueError()
        except (UnicodeError, ValueError):
            raise Refused('ADAPTER_RESPONSE_UNKNOWN') from None
        if child.returncode:
            raise Refused(result.get('code') if result.get('code') in (
                'SCRIPT_PIN_MISMATCH', 'LIVE_DISPATCH_DISABLED') else 'OBSERVATION_OR_AUTHORITY_UNAVAILABLE')
        return result


def fingerprint(s):
    fields = ('mode', 'record', 'generation', 'engine', 'model', 'worker',
              'identity_verified', 'profile_verified', 'reservation', 'scratch',
              'port_8082', 'port_8083', 'blockers', 'genuine_record')
    return hashlib.sha256(canonical({k: s.get(k) for k in fields}).encode()).hexdigest()


def applicable(action, s):
    if s.get('blockers') != []:
        return False
    if action == 'enter':
        return s.get('mode') == 'NORMAL'
    if action == 'restore':
        return (s.get('record') in ('ACTIVE', 'FAILED', 'PREPARED')
                and s.get('desired') == 'STOPPED' and s.get('engine') == 'STOPPED'
                and s.get('port_8082') is False)
    if action == 'reconcile':
        return (s.get('record') == 'ACTIVE' and s.get('desired') == 'RUNNING'
                and s.get('identity_verified') is True and s.get('available') is True)
    return False


class Ledger(TaskStore):
    def __init__(self, path):
        self.path = Path(path)

    def _initialize(self):
        super().__init__(self.path)
        with closing(self._connect()) as db, db:
            db.execute('CREATE TABLE IF NOT EXISTS x1_previews '
                       '(id TEXT PRIMARY KEY, action TEXT, fingerprint TEXT, expires REAL)')
            db.execute('CREATE TABLE IF NOT EXISTS x1_gate (node TEXT PRIMARY KEY, operation TEXT)')

    def preview(self, action, digest, now):
        self._initialize()
        token = secrets.token_hex(24)
        with closing(self._connect()) as db, db:
            db.execute('INSERT INTO x1_previews VALUES (?,?,?,?)', (token, action, digest, now + 120))
        return token

    def admit(self, token, now):
        if not self.path.is_file():
            raise Refused('PREFLIGHT_EXPIRED_OR_UNKNOWN')
        with closing(self._connect()) as db, db:
            db.execute('BEGIN IMMEDIATE')
            previous = db.execute('SELECT request FROM fabric_tasks WHERE task_id=?', (token,)).fetchone()
            if previous:
                return json.loads(previous[0]), False
            row = db.execute('SELECT action,fingerprint,expires FROM x1_previews WHERE id=?', (token,)).fetchone()
            if not row or row[2] < now:
                raise Refused('PREFLIGHT_EXPIRED_OR_UNKNOWN')
            if db.execute('SELECT operation FROM x1_gate WHERE node="X1"').fetchone():
                raise Refused('OPERATION_ACTIVE_OR_UNCERTAIN')
            request = {'action': row[0], 'fingerprint': row[1]}
            encoded = canonical(request)
            db.execute('INSERT INTO fabric_tasks VALUES (?,?,?,NULL)',
                       (token, hashlib.sha256(encoded.encode()).hexdigest(), encoded))
            db.execute('INSERT INTO x1_gate VALUES ("X1",?)', (token,))
            return request, True

    def latest(self):
        if not self.path.is_file():
            return None
        with closing(self._read()) as db:
            row = db.execute('SELECT task_id FROM fabric_tasks ORDER BY rowid DESC LIMIT 1').fetchone()
        return row[0] if row else None

    def release(self, token):
        with closing(self._connect()) as db, db:
            db.execute('DELETE FROM x1_gate WHERE operation=?', (token,))

    def blocked(self):
        if not self.path.is_file():
            return False
        with closing(self._read()) as db:
            return bool(db.execute('SELECT 1 FROM x1_gate').fetchone())

    def _read(self):
        return sqlite3.connect(self.path.resolve().as_uri() + '?mode=ro', uri=True, timeout=5)

    def inspect(self, token):
        if not self.path.is_file():
            return None
        with closing(self._read()) as db:
            row = db.execute('SELECT request,artifact FROM fabric_tasks WHERE task_id=?', (token,)).fetchone()
            if row is None:
                return None
            audit = [json.loads(r[0]) for r in db.execute(
                'SELECT record FROM fabric_task_audit WHERE task_id=? ORDER BY seq', (token,))]
        return {'request':json.loads(row[0]), 'artifact':json.loads(row[1]) if row[1] else None, 'audit':audit}


class Service:
    def __init__(self, path, runner=None, *, enabled=False, clock=time.time):
        self.store = Ledger(path)
        self.runner = runner or FixedRunner()
        self.enabled, self.clock = enabled, clock
        self.active = set()
        self.lock = threading.Lock()

    def observe(self):
        try:
            s = self.runner('status')
            if s.get('schema') != 'x1.compute/v1' or s.get('mode') not in (
                    'NORMAL', 'EXPERIMENT', 'TRANSITIONING', 'DRIFT', 'UNKNOWN'):
                raise Refused('OBSERVATION_SCHEMA_UNKNOWN')
            return s
        except Exception:
            return {'mode': 'UNKNOWN', 'blockers': ['OBSERVATION_OR_AUTHORITY_UNAVAILABLE']}

    def status(self):
        s = self.observe()
        s['dispatch_enabled'] = self.enabled
        s['operation'] = self.operation(self.store.latest())
        op = s['operation']
        if op and op['result'] is None and op['phase'] != 'UNKNOWN':
            if op['action'] == 'enter' and s.get('desired') == 'STOPPED':
                op['phase'] = 'STOPPED' if s.get('mode') == 'EXPERIMENT' else 'STOPPING'
            elif op['action'] == 'restore' and s.get('desired') == 'RUNNING':
                op['phase'] = 'VERIFYING' if s.get('identity_verified') else 'RESTORING'
        s['operation_blocks_dispatch'] = self.store.blocked()
        s['can_preview'] = {a: applicable(a, s) and not self.store.blocked() for a in ACTIONS}
        return s

    def preview(self, action):
        if action not in ACTIONS:
            raise Refused('FIXED_OPERATION_REQUIRED')
        s = self.observe()
        if self.store.blocked():
            raise Refused('OPERATION_ACTIVE_OR_UNCERTAIN')
        if not applicable(action, s):
            raise Refused('PREFLIGHT_REFUSED', s.get('blockers', []))
        result = self.runner(action + '-preview')
        if result.get('ok') is not True:
            raise Refused('SCRIPT_PREFLIGHT_REFUSED', result.get('blockers', []))
        # Reobserve after the script, never bind confirmation to stale initial state.
        after = self.observe()
        if not applicable(action, after) or fingerprint(s) != fingerprint(after):
            raise Refused('STATE_CHANGED_DURING_PREFLIGHT')
        token = self.store.preview(action, fingerprint(after), self.clock())
        return {'action': action, 'phase': 'PREFLIGHT', 'passed': True,
                'confirmation': token, 'expires_in_seconds': 120,
                'dispatch_enabled': self.enabled, 'snapshot': after}

    def confirm(self, token, confirmed):
        if confirmed is not True:
            raise Refused('EXPLICIT_CONFIRMATION_REQUIRED')
        if not self.enabled:
            raise Refused('LIVE_DISPATCH_DISABLED')
        request, fresh = self.store.admit(token, self.clock())
        if fresh:
            with self.lock:
                self.active.add(token)
            # A failure here leaves the durable claim UNKNOWN, never retryable.
            threading.Thread(target=self._run, args=(token, request), daemon=True).start()
        return self.operation(token)

    def _event(self, token, phase, code):
        self.store.append(token, {'phase': phase, 'code': code, 'at': self.clock()})

    def _run(self, token, request):
        dispatched = False
        returned = False
        try:
            action = request['action']
            self._event(token, 'PREFLIGHT', 'RECHECKING')
            s = self.observe()
            if fingerprint(s) != request['fingerprint'] or not applicable(action, s):
                raise Refused('STATE_CHANGED_CONFIRM_AGAIN')
            # R0.1 live entrypoints run their own authoritative preflight again.
            # Additional UI guards are also repeated by the bridge immediately before entry.
            self._event(token, 'VERIFYING', 'DISPATCH_CLAIMED')
            dispatched = True
            result = self.runner(action)
            returned = True
            self._event(token, 'VERIFYING', 'SCRIPT_RETURNED')
            after = self.observe()
            expected = 'EXPERIMENT' if action == 'enter' else 'NORMAL'
            verified = (result.get('ok') is True and after.get('mode') == expected
                        and after.get('reservation') == 'CLEAR'
                        and after.get('blockers') == [])
            if action == 'reconcile':
                verified = verified and after.get('record_reconciled') is True
            if not verified:
                raise Refused('SCRIPT_FAILED_OR_OUTCOME_UNVERIFIED')
            if action == 'enter':
                self._event(token, 'STOPPED', 'PORT_DOWN_DESIRED_STOPPED')
            self._event(token, 'COMPLETE', 'VERIFIED_RECORD_ONLY' if action == 'reconcile' else 'VERIFIED')
            self.store.finish(token, {'phase': 'COMPLETE', 'code': 'VERIFIED', 'record_only': action == 'reconcile'})
            self.store.release(token)
        except Exception as exc:
            uncertain = dispatched and not returned
            code = exc.code if isinstance(exc, Refused) else 'PERSISTENCE_OR_EXECUTION_FAILURE'
            phase = 'UNKNOWN' if uncertain else 'FAILED'
            try:
                self._event(token, phase, code)
                self.store.finish(token, {'phase': phase, 'code': code})
                if not uncertain:
                    self.store.release(token)
            except Exception:
                pass  # Durable unfinished claim remains blocking after store failure.
        finally:
            with self.lock:
                self.active.discard(token)

    def operation(self, token):
        if not token:
            return None
        row = self.store.inspect(token)
        if not row:
            raise Refused('OPERATION_NOT_FOUND')
        phase = (row['artifact'] or {}).get('phase')
        if not phase:
            with self.lock:
                live = token in self.active
            phase = row['audit'][-1]['phase'] if live and row['audit'] else 'UNKNOWN'
        return {'id': token, 'action': row['request']['action'], 'phase': phase,
                'record_only': row['request']['action'] == 'reconcile',
                'audit': row['audit'], 'result': row['artifact']}


class Preview(BaseModel):
    model_config = ConfigDict(extra='forbid')
    action: Literal['enter', 'restore', 'reconcile']


class Confirm(BaseModel):
    model_config = ConfigDict(extra='forbid')
    confirmation: str = Field(pattern=r'^[a-f0-9]{48}$')
    confirmed: StrictBool


def boundary(request):
    # Same-origin convention, narrowed to local X1. Never trust forwarded headers.
    try:
        host_ok = request.url.hostname == 'localhost' or ipaddress.ip_address(request.url.hostname).is_loopback
        peer_ok = ipaddress.ip_address(request.client.host).is_loopback
    except (ValueError, AttributeError):
        raise HTTPException(403, 'LOCAL_X1_ORIGIN_REQUIRED') from None
    if not host_ok or not peer_ok or request.headers.get('sec-fetch-site') in ('cross-site', 'same-site'):
        raise HTTPException(403, 'LOCAL_X1_ORIGIN_REQUIRED')
    origin = request.headers.get('origin')
    if origin and origin != str(request.base_url).rstrip('/'):
        raise HTTPException(403, 'SAME_ORIGIN_REQUIRED')
    if request.method == 'POST' and (origin != str(request.base_url).rstrip('/')
            or request.headers.get('x-x1-compute') != '1'
            or request.headers.get('content-type', '').split(';')[0] != 'application/json'):
        raise HTTPException(403, 'EXPLICIT_SAME_ORIGIN_ACTION_REQUIRED')
    if request.query_params:
        raise HTTPException(400, 'QUERY_ARGUMENTS_REFUSED')


def build_router(service=None):
    router = APIRouter(prefix='/api/compute/x1')
    holder = [service]
    lock = threading.Lock()

    def ctl():
        with lock:
            if holder[0] is None:
                import cc_config
                holder[0] = Service(cc_config.RUNS_DIR / 'x1-compute' / 'operations.sqlite3',
                                    enabled=os.environ.get('CC_X1_EXPERIMENT_LIVE') == '1')
        return holder[0]

    def call(request, response, fn):
        boundary(request)
        response.headers['Cache-Control'] = 'no-store'
        try:
            return fn(ctl())
        except Refused as exc:
            raise HTTPException(409, {'code': exc.code, 'blockers': exc.blockers}) from None
        except Exception:
            raise HTTPException(503, 'COMPUTE_STATE_UNAVAILABLE') from None

    @router.get('/status')
    def status(request: Request, response: Response):
        return call(request, response, lambda s: s.status())

    @router.post('/preflight')
    def preflight(body: Preview, request: Request, response: Response):
        return call(request, response, lambda s: s.preview(body.action))

    @router.post('/confirm', status_code=202)
    def confirm(body: Confirm, request: Request, response: Response):
        return call(request, response, lambda s: s.confirm(body.confirmation, body.confirmed))

    @router.get('/operations/{operation_id}')
    def operation(operation_id: str, request: Request, response: Response):
        if len(operation_id) != 48 or any(c not in '0123456789abcdef' for c in operation_id):
            raise HTTPException(400, 'INVALID_OPERATION_ID')
        return call(request, response, lambda s: s.operation(operation_id))

    return router
