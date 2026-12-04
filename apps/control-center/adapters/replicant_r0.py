"""Replicant R0: bounded local snapshots and durable human review. No outbound IO.

The source document is immutable; current decisions are projections of append-only
events. Verdicts are recomputed, never accepted from the browser or a model.
"""
from __future__ import annotations

import hashlib
import ipaddress
import json
import os
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr, ValidationError, field_validator, model_validator

MAX_BYTES = 8 * 1024 * 1024
ROUTES = ('Correction queue', 'Provisioning / dispatch', 'Billing', 'Lookup / needs information')
REPO = Path(__file__).resolve().parents[2]


def now():
    return datetime.now(timezone.utc).isoformat()


def date(value):
    if not isinstance(value, str):
        raise ValueError('timestamp must be an ISO 8601 string with timezone')
    try:
        d = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        raise ValueError('timestamp must be ISO 8601 with timezone') from None
    if d.tzinfo is None:
        raise ValueError('timestamp requires timezone')
    return d


class Shape(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)

    @field_validator('*')
    @classmethod
    def safe_identity(cls, value, info):
        if info.field_name.endswith('_id') or info.field_name == 'attribute':
            if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:#-]{0,119}', value) or value in ('__proto__', 'constructor', 'prototype'):
                raise ValueError('identity must be a safe nonblank identifier')
        return value


class Source(Shape):
    source_id: StrictStr = Field(min_length=1, max_length=120)
    label: StrictStr = Field(min_length=1, max_length=300)
    kind: StrictStr = Field(min_length=1, max_length=120)
    as_of: StrictStr | None
    available: StrictBool
    writes: Literal[False]
    max_age_hours: float | int | None = Field(default=None, gt=0, le=87600)

    @model_validator(mode='after')
    def time_semantics(self):
        if self.as_of is None:
            if self.available:
                raise ValueError('available source requires as_of; null is only valid with available:false')
        else:
            date(self.as_of)
        return self


class Check(Shape):
    check_id: StrictStr = Field(min_length=1, max_length=120)
    attribute: StrictStr = Field(min_length=1, max_length=120)
    label: StrictStr = Field(min_length=1, max_length=300)
    action: Literal['ADD', 'REMOVE', 'CHANGE', 'NO_CHANGE']
    expected: StrictStr | None = Field(max_length=2000)
    display_expected: StrictStr = Field(max_length=1000)
    required: StrictBool

    @model_validator(mode='after')
    def expected_semantics(self):
        if self.action in ('ADD', 'CHANGE') and not (self.expected and self.expected.strip()):
            raise ValueError('ADD/CHANGE requires a nonblank expected value')
        if self.action == 'REMOVE' and self.expected is not None:
            raise ValueError('REMOVE expected must be null')
        return self


class Fact(Shape):
    attribute: StrictStr = Field(min_length=1, max_length=120)
    status: Literal['PRESENT', 'ABSENT', 'UNAVAILABLE']
    value: StrictStr | None = Field(max_length=2000)
    display: StrictStr | None = Field(max_length=2000)
    source_id: StrictStr = Field(min_length=1, max_length=120)

    @model_validator(mode='after')
    def value_semantics(self):
        if self.status != 'PRESENT' and self.value is not None:
            raise ValueError('ABSENT/UNAVAILABLE fact value must be null')
        return self


class Customer(Shape):
    display_name: StrictStr = Field(min_length=1, max_length=300)
    account_number: StrictStr = Field(min_length=1, max_length=120)


class Service(Shape):
    service_id: StrictStr = Field(min_length=1, max_length=120)
    address: StrictStr | None = Field(max_length=500)


class Note(Shape):
    text: StrictStr = Field(max_length=4000)
    source_id: StrictStr = Field(min_length=1, max_length=120)


class WorkItem(Shape):
    work_item_id: StrictStr = Field(min_length=1, max_length=120)
    work_order_id: StrictStr = Field(min_length=1, max_length=120)
    type: StrictStr = Field(min_length=1, max_length=120)
    title: StrictStr = Field(min_length=1, max_length=500)
    customer: Customer
    service: Service
    requested_at: StrictStr
    completed_at: StrictStr | None
    notes: list[Note] = Field(max_length=100)
    checks: list[Check] = Field(min_length=1, max_length=100)
    actual: list[Fact] = Field(max_length=100)

    @model_validator(mode='after')
    def semantics(self):
        date(self.requested_at)
        if self.completed_at is not None:
            date(self.completed_at)
        for seq, key in ((self.checks, 'check_id'), (self.checks, 'attribute'), (self.actual, 'attribute')):
            vals = [getattr(x, key) for x in seq]
            if len(set(vals)) != len(vals):
                raise ValueError('duplicate ' + key)
        return self


class Snapshot(Shape):
    schema_version: Literal['REPLICANT SNAPSHOT v1']
    batch_id: StrictStr = Field(min_length=1, max_length=120)
    label: StrictStr = Field(min_length=1, max_length=300)
    source_label: StrictStr = Field(min_length=1, max_length=300)
    as_of: StrictStr
    writes: Literal[False]
    sources: list[Source] = Field(min_length=1, max_length=100)
    work_items: list[WorkItem] = Field(min_length=1, max_length=1000)

    @model_validator(mode='after')
    def references(self):
        date(self.as_of)
        ids = [s.source_id for s in self.sources]
        if len(set(ids)) != len(ids):
            raise ValueError('duplicate source_id')
        items = [w.work_item_id for w in self.work_items]
        if len(set(items)) != len(items):
            raise ValueError('duplicate work_item_id')
        for w in self.work_items:
            for x in [*w.actual, *w.notes]:
                if x.source_id not in ids:
                    raise ValueError('invalid source reference')
        return self


def pairs(values):
    result = {}
    for key, value in values:
        if key in result or key in ('__proto__', 'constructor', 'prototype'):
            raise ValueError('duplicate or dangerous object key')
        if key == 'writes' and value is not False:
            raise ValueError('all source declarations require writes:false')
        result[key] = value
    return result


def parse_snapshot(raw: bytes):
    if not raw or len(raw) > MAX_BYTES:
        raise HTTPException(413, 'Snapshot must be nonempty and at most 8 MiB')
    try:
        doc = json.loads(raw.decode('utf-8'), object_pairs_hook=pairs,
                         parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite number')))
        Snapshot.model_validate(doc)
    except ValidationError as exc:
        # Never echo imported customer values or credential-like unknown fields.
        errors = ['.'.join(str(x) for x in e['loc']) + ': ' + e['type'] for e in exc.errors()[:12]]
        raise HTTPException(422, {'code': 'INVALID_SNAPSHOT', 'errors': errors}) from None
    except (UnicodeError, ValueError, RecursionError):
        raise HTTPException(422, {'code': 'INVALID_SNAPSHOT', 'errors': ['Invalid JSON, object shape, or read-only declaration']}) from None
    return doc


def evaluate(item, sources, at):
    """Export/summary mirror of frozen ReplicantCore; parity checked against JS.

    String/null values are the v1 contract. No model or saved verdict input.
    """
    facts = {f['attribute']: f for f in item['actual']}
    by_source = {s['source_id']: s for s in sources}
    rows = []
    for c in item['checks']:
        f = facts.get(c['attribute'])
        s = by_source.get(f['source_id']) if f else None
        fresh = 'NO_SOURCE' if not s else 'FRESH'
        if s:
            if not s['available'] or s['as_of'] is None:
                fresh = 'UNAVAILABLE'
            elif (item['completed_at'] and date(s['as_of']) < date(item['completed_at'])) or (
                s.get('max_age_hours') is not None and (date(at) - date(s['as_of'])).total_seconds() > s['max_age_hours'] * 3600):
                fresh = 'STALE'
        state = 'UNKNOWN'
        if f and f['status'] != 'UNAVAILABLE' and fresh == 'FRESH' and not (f['status'] == 'PRESENT' and f['value'] in (None, '')):
            absent = f['status'] == 'ABSENT'
            equal = not absent and str(f['value']).strip().lower() == str(c['expected']).strip().lower()
            if c['action'] in ('ADD', 'CHANGE'):
                state = 'MISSING' if absent else ('MATCH' if equal else 'MISMATCH')
            elif c['action'] == 'REMOVE' or c['expected'] is None:
                state = 'MATCH' if absent else 'MISMATCH'
            else:
                state = 'MATCH' if equal else 'MISMATCH'
        rows.append({'check_id': c['check_id'], 'attribute': c['attribute'], 'label': c['label'],
                     'state': state, 'freshness': fresh, 'required': c['required']})
    required = [r['state'] for r in rows if r['required']]
    verdict = 'NEEDS_ATTENTION' if any(s in ('MISMATCH', 'MISSING') for s in required) else (
        'NEEDS_REVIEW' if not required or 'UNKNOWN' in required else 'COMPLETE')
    return {'work_item_id': item['work_item_id'], 'verdict': verdict, 'rows': rows}


class Store:
    def __init__(self, state_root=None):
        self.root = state_root

    def path(self):
        value = self.root if self.root is not None else os.environ.get('CC_STATE_DIR')
        if not value or not Path(value).is_absolute():
            raise OSError('CC_STATE_DIR must be configured as an absolute external state root')
        configured = Path(value)
        for p in (configured, *configured.parents):
            if p.exists() and (p.is_symlink() or (p.stat(follow_symlinks=False).st_file_attributes & 0x400 if os.name == 'nt' else False)):
                raise OSError('State root must not redirect writes')
        root = configured.resolve()
        source = Path('<local-path>-SOURCE').resolve()
        if root == REPO or REPO in root.parents or root == source or source in root.parents or any(
                p.lower() in ('releases', 'release', 'static', 'future-modules') for p in root.parts):
            raise OSError('State root must be outside SOURCE and immutable releases')
        # Reject links/reparse points so the configured dedicated directory cannot redirect writes.
        folder = root / 'replicant'
        for p in (folder, *folder.parents):
            if p.exists() and (p.is_symlink() or (p.stat(follow_symlinks=False).st_file_attributes & 0x400 if os.name == 'nt' else False)):
                raise OSError('State root must not redirect writes')
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / 'review.sqlite3'
        if path.is_symlink():
            raise OSError('Store must be a regular local file')
        return path

    @contextmanager
    def connection(self):
        try:
            conn = sqlite3.connect(self.path(), timeout=5)
            conn.row_factory = sqlite3.Row
            conn.execute('PRAGMA foreign_keys=ON')
            conn.execute('PRAGMA synchronous=FULL')
            if conn.execute('PRAGMA user_version').fetchone()[0] not in (0, 1):
                raise sqlite3.DatabaseError('Unsupported store schema')
            conn.executescript('''
                CREATE TABLE IF NOT EXISTS batches (
                    batch_id TEXT PRIMARY KEY, digest TEXT NOT NULL, imported_at TEXT NOT NULL,
                    schema_version TEXT NOT NULL, label TEXT NOT NULL, source_label TEXT NOT NULL,
                    as_of TEXT NOT NULL, snapshot BLOB NOT NULL);
                CREATE TABLE IF NOT EXISTS decisions (
                    batch_id TEXT NOT NULL REFERENCES batches(batch_id), item_id TEXT NOT NULL,
                    payload TEXT NOT NULL, PRIMARY KEY(batch_id,item_id));
                CREATE TABLE IF NOT EXISTS feedback (
                    batch_id TEXT NOT NULL REFERENCES batches(batch_id), item_id TEXT NOT NULL,
                    payload TEXT NOT NULL, PRIMARY KEY(batch_id,item_id));
                CREATE TABLE IF NOT EXISTS events (
                    event_id INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL,
                    at TEXT NOT NULL, batch_id TEXT NOT NULL REFERENCES batches(batch_id),
                    item_id TEXT, metadata TEXT NOT NULL);
                CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
                    BEGIN SELECT RAISE(ABORT, 'append-only events'); END;
                CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
                    BEGIN SELECT RAISE(ABORT, 'append-only events'); END;
                CREATE TRIGGER IF NOT EXISTS batches_no_update BEFORE UPDATE ON batches
                    BEGIN SELECT RAISE(ABORT, 'immutable snapshots'); END;
                CREATE TRIGGER IF NOT EXISTS batches_no_delete BEFORE DELETE ON batches
                    BEGIN SELECT RAISE(ABORT, 'immutable snapshots'); END;
                CREATE TABLE IF NOT EXISTS audit_items (
                    batch_id TEXT NOT NULL, item_id TEXT NOT NULL, logical_key TEXT NOT NULL,
                    state TEXT NOT NULL, decision TEXT, reason TEXT NOT NULL DEFAULT '',
                    observed_identity TEXT NOT NULL DEFAULT '', observed_facts TEXT NOT NULL DEFAULT '{}',
                    evidence_at TEXT, attempt_count INTEGER NOT NULL DEFAULT 0,
                    reviewed INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
                    certainty TEXT NOT NULL DEFAULT '', expected_text TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL, PRIMARY KEY(batch_id, item_id));
                CREATE UNIQUE INDEX IF NOT EXISTS audit_items_logical_key ON audit_items(logical_key);
                CREATE TABLE IF NOT EXISTS audit_attempts (
                    attempt_id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT NOT NULL,
                    item_id TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
                    phase TEXT NOT NULL, outcome TEXT, reason TEXT NOT NULL DEFAULT '',
                    observation TEXT NOT NULL DEFAULT '{}');
                PRAGMA user_version=1;
            ''')
            # Serialize projection + event updates and summary/export reads.
            # Every open uses a write transaction, so SQLite may update the file header
            # even when no logical review row changes. Callers compare records, not bytes.
            conn.execute('BEGIN IMMEDIATE')
            with conn:
                yield conn
        except (OSError, sqlite3.Error):
            raise HTTPException(503, {'code': 'DURABLE_STORE_UNAVAILABLE', 'message': 'DURABLE STORE UNAVAILABLE'}) from None
        finally:
            if 'conn' in locals():
                conn.close()

    def event(self, conn, kind, batch, item=None, metadata=None):
        conn.execute('INSERT INTO events(event_type,at,batch_id,item_id,metadata) VALUES(?,?,?,?,?)',
                     (kind, now(), batch, item, json.dumps(metadata or {})))

    def import_batch(self, raw, request=None):
        doc = parse_snapshot(raw)
        digest = hashlib.sha256(raw).hexdigest()
        with self.connection() as conn:
            # The batch id only selects the stored row. An existing R3 shadow
            # stays inside the loopback boundary before any event or current state.
            if request is not None:
                refuse_remote_r3(request, conn, doc['batch_id'])
            previous = conn.execute('SELECT digest FROM batches WHERE batch_id=?', (doc['batch_id'],)).fetchone()
            if previous and previous['digest'] != digest:
                raise HTTPException(409, 'Batch identity already exists with different bytes; use a new batch_id')
            if not previous:
                conn.execute('INSERT INTO batches VALUES(?,?,?,?,?,?,?,?)', (doc['batch_id'], digest, now(),
                             doc['schema_version'], doc['label'], doc['source_label'], doc['as_of'], raw))
            self.event(conn, 'BATCH_IMPORT_REUSED' if previous else 'BATCH_IMPORTED', doc['batch_id'],
                       metadata={'digest': digest, 'schema_version': doc['schema_version'], 'item_count': len(doc['work_items'])})
            result = self.batch(conn, doc['batch_id'])
            result['duplicate'] = bool(previous)
            return result

    def batch(self, conn, batch_id):
        row = conn.execute('SELECT * FROM batches WHERE batch_id=?', (batch_id,)).fetchone()
        if not row:
            raise HTTPException(404, 'Batch not found')
        doc = json.loads(row['snapshot'])
        decisions = {r['item_id']: json.loads(r['payload']) for r in conn.execute('SELECT * FROM decisions WHERE batch_id=?', (batch_id,))}
        feedback = {r['item_id']: json.loads(r['payload']) for r in conn.execute('SELECT * FROM feedback WHERE batch_id=?', (batch_id,))}
        times = conn.execute("SELECT MIN(at),MAX(at) FROM events WHERE batch_id=? AND event_type IN ('ITEM_ACCEPTED','ITEM_FLAGGED')", (batch_id,)).fetchone()
        return {'snapshot': doc, 'metadata': {k: row[k] for k in ('batch_id', 'digest', 'imported_at', 'schema_version', 'source_label', 'as_of')},
                'state': {'batch_id': batch_id, 'opened_at': times[0] or row['imported_at'], 'decisions': decisions, 'feedback': feedback,
                          'first_decision_at': times[0], 'last_decision_at': times[1]}, 'evaluated_at': now()}

    def item(self, loaded, item_id):
        item = next((w for w in loaded['snapshot']['work_items'] if w['work_item_id'] == item_id), None)
        if item is None:
            raise HTTPException(404, 'Work item not found')
        return item

    def decide(self, batch_id, item_id, data):
        with self.connection() as conn:
            loaded = self.batch(conn, batch_id)
            self.item(loaded, item_id)
            if item_id in loaded['state']['decisions']:
                self.event(conn, 'DECISION_SUPERSEDED', batch_id, item_id,
                           {'previous_decision': loaded['state']['decisions'][item_id]['decision']})
            payload = {'decision': data.decision, 'route': data.route, 'note': data.note, 'decided_at': now()}
            conn.execute('INSERT OR REPLACE INTO decisions VALUES(?,?,?)', (batch_id, item_id, json.dumps(payload)))
            self.event(conn, 'ITEM_ACCEPTED' if data.decision == 'ACCEPTED' else 'ITEM_FLAGGED', batch_id, item_id, payload)
            return self.batch(conn, batch_id)['state']

    def undo(self, batch_id, item_id):
        with self.connection() as conn:
            loaded = self.batch(conn, batch_id)
            self.item(loaded, item_id)
            if item_id in loaded['state']['decisions']:
                self.event(conn, 'DECISION_UNDONE', batch_id, item_id,
                           {'previous_decision': loaded['state']['decisions'][item_id]['decision']})
                conn.execute('DELETE FROM decisions WHERE batch_id=? AND item_id=?', (batch_id, item_id))
            return self.batch(conn, batch_id)['state']

    def give_feedback(self, batch_id, item_id, data):
        with self.connection() as conn:
            self.item(self.batch(conn, batch_id), item_id)
            payload = {'work_item_id': item_id, 'feedback': data.feedback, 'correction': data.correction,
                       'at': now(), 'approved_for_training': False}
            conn.execute('INSERT OR REPLACE INTO feedback VALUES(?,?,?)', (batch_id, item_id, json.dumps(payload)))
            self.event(conn, 'FEEDBACK_' + data.feedback, batch_id, item_id, payload)
            return self.batch(conn, batch_id)['state']

    def summary(self, loaded):
        doc, st = loaded['snapshot'], loaded['state']
        counts = {'total': len(doc['work_items']), 'reviewed': len(st['decisions']), 'remaining': len(doc['work_items']) - len(st['decisions']),
                  'accepted': sum(d['decision'] == 'ACCEPTED' for d in st['decisions'].values()),
                  'flagged': sum(d['decision'] == 'FLAGGED' for d in st['decisions'].values()), 'needs_review': 0}
        follow = []
        for item in doc['work_items']:
            e = evaluate(item, doc['sources'], loaded['evaluated_at'])
            d = st['decisions'].get(item['work_item_id'])
            if not d and e['verdict'] == 'NEEDS_REVIEW':
                counts['needs_review'] += 1
            if (d and d['decision'] == 'FLAGGED') or (not d and e['verdict'] != 'COMPLETE'):
                follow.append({'batch_id': doc['batch_id'], 'work_item_id': item['work_item_id'],
                               'customer_display_name': item['customer']['display_name'], 'account_reference': item['customer']['account_number'],
                               'service_reference': item['service']['service_id'], 'work_order_reference': item['work_order_id'],
                               'replicant_verdict': e['verdict'], 'operator_decision': d['decision'] if d else None,
                               'flag_route': d['route'] if d else None, 'flag_note': d['note'] if d else '',
                               'unknown_mismatch_summary': [r for r in e['rows'] if r['state'] != 'MATCH']})
        elapsed = max(0, (date(st['last_decision_at']) - date(st['first_decision_at'])).total_seconds() * 1000) if st['first_decision_at'] else None
        return {'batch_id': doc['batch_id'], 'evaluated_at': loaded['evaluated_at'], 'counts': counts,
                'elapsed_decision_session_ms': elapsed, 'follow_up': follow}


class Decision(Shape):
    decision: Literal['ACCEPTED', 'FLAGGED']
    route: StrictStr | None = None
    note: StrictStr = Field(default='', max_length=1000)

    @model_validator(mode='after')
    def flag_required(self):
        if self.decision == 'FLAGGED' and (self.route not in ROUTES or not self.note.strip()):
            raise ValueError('Flag requires an approved route and nonblank note')
        if self.decision == 'ACCEPTED' and (self.route is not None or self.note):
            raise ValueError('Accept has no flag route/note')
        return self


class Feedback(Shape):
    feedback: Literal['CORRECT', 'WRONG']
    correction: StrictStr = Field(default='', max_length=4000)

    @model_validator(mode='after')
    def correction_required(self):
        if self.feedback == 'WRONG' and not self.correction.strip():
            raise ValueError('Wrong requires what it should have noticed')
        if self.feedback == 'CORRECT' and self.correction:
            raise ValueError('Correct has no correction note')
        return self


def local_address(host):
    if host == 'localhost':
        return True
    try:
        addr = ipaddress.ip_address(host)
        return addr.is_loopback or (addr.is_private and not addr.is_unspecified)
    except ValueError:
        return False


async def local_only(request: Request, response: Response):
    response.headers['Cache-Control'] = 'no-store'
    # TestClient's synthetic peer is permitted only by the in-process transport.
    if not request.client or not (local_address(request.client.host) or request.client.host == 'testclient'):
        raise HTTPException(403, 'Local Control Center clients only')
    if not local_address(request.url.hostname):
        raise HTTPException(403, 'Local Control Center host required')
    origin = request.headers.get('origin')
    if origin and origin != str(request.base_url).rstrip('/'):
        raise HTTPException(403, 'Same-origin Control Center only')
    if request.headers.get('sec-fetch-site') in ('cross-site', 'same-site'):
        raise HTTPException(403, 'Same-origin Control Center only')
    if request.method in ('POST', 'PUT') and request.headers.get('content-type', '').split(';')[0] != 'application/json':
        raise HTTPException(415, 'application/json required')


def r3_shadow(conn, batch_id):
    """True when a legacy batch row belongs to an R3 workday request."""
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='r3_requests'").fetchone() is None:
        return False
    return conn.execute('SELECT 1 FROM r3_requests WHERE batch_id=?', (batch_id,)).fetchone() is not None


def refuse_remote_r3(request, conn, batch_id):
    """R3 shadow snapshots and result events stay inside the loopback boundary."""
    if r3_shadow(conn, batch_id):
        from adapters.replicant_gaiia import private_client
        private_client(request)


def build_router(store=None, gaiia_seam=None, audit_provider=None):
    store = store or Store()
    router = APIRouter(prefix='/api/replicant/r0', dependencies=[Depends(local_only)])
    from adapters.replicant_gaiia import install_routes, private_client
    from adapters.replicant_audit import SeamReadProvider, install_routes as install_audit
    gaiia = install_routes(router, store, gaiia_seam)
    install_audit(router, store, audit_provider or SeamReadProvider(gaiia.seam))
    from adapters.replicant_workday import install_routes as install_workday
    install_workday(router, store, audit_provider or SeamReadProvider(gaiia.seam))

    @router.get('/status')
    def status():
        with store.connection():
            return {'status': 'READY', 'durable_store': 'SQLITE', 'writes_to_sources': False,
                    'analyst_connected': False, 'gaiia_connected': None, 'gaiia_connection_state': 'UNVERIFIED',
                    'approved_for_training': False}

    @router.get('/batches')
    def batches(request: Request):
        from adapters.replicant_gaiia import is_private_client
        with store.connection() as conn:
            rows = [dict(r) for r in conn.execute('SELECT batch_id,label,source_label,as_of,imported_at,digest,schema_version FROM batches ORDER BY imported_at DESC,batch_id')]
            if not is_private_client(request):
                rows = [row for row in rows if not r3_shadow(conn, row['batch_id'])]
            return rows

    @router.post('/batches/import')
    async def import_batch(request: Request):
        raw = bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw) > MAX_BYTES:
                raise HTTPException(413, 'Snapshot exceeds 8 MiB')
        return store.import_batch(bytes(raw), request)

    @router.get('/batches/{batch_id}')
    def batch(batch_id: str, request: Request):
        with store.connection() as conn:
            refuse_remote_r3(request, conn, batch_id)
            return store.batch(conn, batch_id)

    @router.put('/batches/{batch_id}/items/{item_id}/decision')
    def decision(batch_id: str, item_id: str, data: Decision, request: Request):
        with store.connection() as conn:
            refuse_remote_r3(request, conn, batch_id)
        return store.decide(batch_id, item_id, data)

    @router.delete('/batches/{batch_id}/items/{item_id}/decision')
    def undo(batch_id: str, item_id: str, request: Request):
        with store.connection() as conn:
            refuse_remote_r3(request, conn, batch_id)
        return store.undo(batch_id, item_id)

    @router.put('/batches/{batch_id}/items/{item_id}/feedback')
    def feedback(batch_id: str, item_id: str, data: Feedback, request: Request):
        with store.connection() as conn:
            refuse_remote_r3(request, conn, batch_id)
        return store.give_feedback(batch_id, item_id, data)

    @router.get('/batches/{batch_id}/events')
    def events(batch_id: str, request: Request):
        with store.connection() as conn:
            refuse_remote_r3(request, conn, batch_id)
            store.batch(conn, batch_id)
            return [{**dict(r), 'metadata': json.loads(r['metadata'])} for r in conn.execute('SELECT * FROM events WHERE batch_id=? ORDER BY event_id', (batch_id,))]

    @router.get('/batches/{batch_id}/summary')
    def summary(batch_id: str, request: Request, source: str = 'snapshot'):
        if source == 'gaiia':
            private_client(request)
        with store.connection() as conn:
            refuse_remote_r3(request, conn, batch_id)
            loaded = store.batch(conn, batch_id)
        if source == 'gaiia':
            loaded = gaiia.project(loaded)
        return store.summary(loaded)

    @router.get('/batches/{batch_id}/export')
    def export(batch_id: str, request: Request, source: str = 'snapshot'):
        if source == 'gaiia':
            private_client(request)
        with store.connection() as conn:
            refuse_remote_r3(request, conn, batch_id)
            loaded = store.batch(conn, batch_id)
        if source == 'gaiia':
            loaded = gaiia.project(loaded)
        with store.connection() as conn:
            # Reload human decisions in the export transaction without changing facts.
            loaded['state'] = store.batch(conn, batch_id)['state']
            result = store.summary(loaded)
            raw = json.dumps(result, ensure_ascii=False, indent=2).encode('utf-8')
            store.event(conn, 'FOLLOWUP_EXPORTED', batch_id, metadata={'format': 'JSON', 'digest': hashlib.sha256(raw).hexdigest(), 'item_count': len(result['follow_up'])})
        return Response(raw, media_type='application/json', headers={'Content-Disposition': 'attachment; filename="replicant-follow-up.json"', 'Cache-Control': 'no-store'})

    return router
