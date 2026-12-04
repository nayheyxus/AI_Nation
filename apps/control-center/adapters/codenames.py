"""AI NATION display metadata only. Claude's frozen ain-codename/1 derivation.

No object lookup, model input, evidence mutation or service transport. Each operation
owns a connection and an IMMEDIATE transaction; historical aliases are never released.
The registry belongs to CC_STATE_DIR, never a release. See docs/codenames-r2.md.
"""
from __future__ import annotations

from contextlib import closing, contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import time
import unicodedata

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from adapters.replicant_r0 import local_only

REPO = Path(__file__).resolve().parents[2]
VOCAB_BYTES = (Path(__file__).resolve().parents[1] / 'static/future-modules/codename-vocab-v1.json').read_bytes()
if hashlib.sha256(VOCAB_BYTES).hexdigest() != '1436966cd3ed64ca0440c7fb56136a9a9171b958a6cef99daa045501be41916d':
    raise RuntimeError('Frozen codename vocabulary changed')
VOCAB = json.loads(VOCAB_BYTES)
VERSION = VOCAB['version']
KINDS = ('case', 'target', 'project', 'experiment', 'job', 'report', 'session')
MAX_SALT = 64
ID = re.compile(r'[A-Za-z0-9_.:-]{1,200}', re.ASCII)
COLS = ('kind', 'canonical_id', 'generated', 'salt', 'version', 'label', 'alias', 'pinned_at', 'renamed_at', 'renamed_by')
RES_COLS = ('kind', 'alias_key', 'canonical_id', 'since')
SCHEMA = '''
CREATE TABLE IF NOT EXISTS codename (
 kind TEXT NOT NULL, canonical_id TEXT NOT NULL, generated TEXT NOT NULL,
 salt INTEGER NOT NULL, version TEXT NOT NULL, label TEXT, alias TEXT NOT NULL,
 pinned_at REAL NOT NULL, renamed_at REAL, renamed_by TEXT,
 PRIMARY KEY(kind, canonical_id), UNIQUE(kind, alias COLLATE NOCASE));
CREATE TABLE IF NOT EXISTS alias_reservation (
 kind TEXT NOT NULL, alias_key TEXT NOT NULL, canonical_id TEXT NOT NULL,
 since REAL NOT NULL, PRIMARY KEY(kind, alias_key),
 FOREIGN KEY(kind, canonical_id) REFERENCES codename(kind, canonical_id));
'''


class Conflict(ValueError):
    pass


def identity(kind, cid):
    if kind not in KINDS or not isinstance(cid, str) or not ID.fullmatch(cid):
        raise ValueError('Valid kind and 1–200 character ASCII canonical ID required')


def derive(kind, canonical_id, salt=0):
    identity(kind, canonical_id)
    if type(salt) is not int or not 0 <= salt < MAX_SALT:
        raise ValueError('Salt must be an integer from 0 to 63')
    digest = hashlib.sha256('\x1f'.join((VERSION, kind, canonical_id, str(salt))).encode('utf8')).digest()
    return [VOCAB[k][digest[i] & 127] for i, k in enumerate(('modifiers', 'creatures', 'motions'))]


def alias_of(words):
    return ''.join(w[:1].upper() + w[1:] for w in words)


def alias_from_label(label):
    folded = unicodedata.normalize('NFKD', label).encode('ascii', 'ignore').decode()
    alias = alias_of(re.findall(r'[A-Za-z0-9]+', folded))
    if not 3 <= len(alias) <= 40 or not alias[0].isalpha():
        raise ValueError('Name must contain 3–40 letters or digits and start with a letter')
    if re.fullmatch(r'[0-9a-f]{8,}', alias.lower()):
        raise ValueError('Name must not look like a canonical ID')
    return alias


def label_value(label):
    if label is None:
        return None
    if not isinstance(label, str) or len(label) > 256:
        raise ValueError('Name must be 1–48 characters')
    label = ' '.join(label.split())
    if not 1 <= len(label) <= 48 or any(unicodedata.category(c).startswith('C') for c in label):
        raise ValueError('Name must be 1–48 printable characters')
    alias_from_label(label)
    return label


def external_path(value):
    p = Path(value)
    if not p.is_absolute():
        raise OSError('Absolute external state path required')
    for part in (p, *p.parents):
        if part.exists() and (part.is_symlink() or (os.name == 'nt' and part.stat(follow_symlinks=False).st_file_attributes & 0x400)):
            raise OSError('Registry paths must not redirect writes')
    p = p.resolve()
    source = Path('<local-path>-SOURCE').resolve()
    if p == REPO or REPO in p.parents or p == source or source in p.parents or any(x.lower() in ('releases', 'release', 'static', 'art') for x in p.parts):
        raise OSError('Registry must stay outside SOURCE and immutable releases')
    return p


def registry_path():
    root = os.environ.get('CC_STATE_DIR')
    if not root:
        raise OSError('CC_STATE_DIR must specify persistent external state')
    return external_path(Path(root) / 'codenames/codenames.sqlite')


class Registry:
    def __init__(self, path):
        self.path = external_path(path)

    @contextmanager
    def connection(self):
        external_path(self.path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        try:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA journal_mode=WAL')
            db.executescript(SCHEMA)
            yield db
        finally:
            db.close()

    @staticmethod
    def _row(db, kind, cid):
        row = db.execute('SELECT * FROM codename WHERE kind=? AND canonical_id=?', (kind, cid)).fetchone()
        if row is None:
            return None
        previous = [r[0] for r in db.execute('SELECT alias_key FROM alias_reservation WHERE kind=? AND canonical_id=? ORDER BY alias_key', (kind, cid))]
        return dict(kind=kind, canonical_id=cid, generated=row['generated'], name=row['label'] or row['generated'], alias=row['alias'], renamed=row['label'] is not None, salt=row['salt'], reserved_aliases=previous, ref=f"{row['alias']} ({cid})")

    @staticmethod
    def _taken(db, kind, alias, cid):
        row = db.execute('SELECT canonical_id FROM alias_reservation WHERE kind=? AND alias_key=?', (kind, alias.lower())).fetchone()
        return row is not None and row[0] != cid

    def resolve(self, kind, items):
        if not isinstance(items, list) or not 1 <= len(items) <= 500:
            raise ValueError('Resolve requires 1–500 items')
        checked = []
        for item in items:
            if not isinstance(item, dict) or set(item) - {'id', 'created_at'} or 'id' not in item:
                raise ValueError('Invalid resolve item')
            cid, created = item['id'], item.get('created_at')
            identity(kind, cid)
            if created is not None and (not isinstance(created, str) or len(created) > 64 or not created.isascii()):
                raise ValueError('Invalid creation ordering value')
            checked.append((cid, created or ''))
        if len({i[0] for i in checked}) != len(checked):
            raise ValueError('Duplicate canonical ID')
        with self.connection() as db:
            db.execute('BEGIN IMMEDIATE')
            try:
                out = {}
                for cid, _ in sorted(checked, key=lambda i: (i[1], i[0])):
                    if self._row(db, kind, cid) is None:
                        for salt in range(MAX_SALT):
                            words = derive(kind, cid, salt)
                            alias = alias_of(words)
                            if not self._taken(db, kind, alias, cid):
                                break
                        else:
                            raise Conflict('Codename space exhausted for this ID')
                        now = time.time()
                        db.execute('INSERT INTO codename VALUES (?,?,?,?,?,NULL,?,?,NULL,NULL)', (kind, cid, ' '.join(words), salt, VERSION, alias, now))
                        db.execute('INSERT INTO alias_reservation VALUES (?,?,?,?)', (kind, alias.lower(), cid, now))
                    out[cid] = self._row(db, kind, cid)
                db.execute('COMMIT')
                return out
            except BaseException:
                db.execute('ROLLBACK')
                raise

    def rename(self, kind, cid, label, by):
        identity(kind, cid)
        label = label_value(label)
        if not isinstance(by, str) or not by.strip() or len(by) > 80 or any(unicodedata.category(c).startswith('C') for c in by):
            raise ValueError('Operator display attribution required (1–80 printable characters)')
        with self.connection() as db:
            db.execute('BEGIN IMMEDIATE')
            try:
                row = self._row(db, kind, cid)
                if row is None:
                    raise KeyError('Resolve this item before renaming it')
                alias = alias_from_label(label) if label is not None else alias_of(row['generated'].split())
                # Check and reserve inside the SAME write transaction: simultaneous renames cannot steal an alias.
                if self._taken(db, kind, alias, cid):
                    raise Conflict('Alias already names another ' + kind)
                now = time.time()
                db.execute('UPDATE codename SET label=?,alias=?,renamed_at=?,renamed_by=? WHERE kind=? AND canonical_id=?', (label, alias, now, by.strip(), kind, cid))
                db.execute('INSERT OR IGNORE INTO alias_reservation VALUES (?,?,?,?)', (kind, alias.lower(), cid, now))
                result = self._row(db, kind, cid)
                db.execute('COMMIT')
                return result
            except BaseException:
                db.execute('ROLLBACK')
                raise

    @staticmethod
    def _export(db):
        return {'schema': 'ain-codenames-registry/1', 'version': VERSION,
                'rows': [dict(zip(COLS, r)) for r in db.execute('SELECT * FROM codename ORDER BY kind,canonical_id')],
                'reservations': [dict(zip(RES_COLS, r)) for r in db.execute('SELECT * FROM alias_reservation ORDER BY kind,alias_key')]}

    def export(self):
        with self.connection() as db:
            db.execute('BEGIN')
            try:
                return self._export(db)
            finally:
                db.execute('ROLLBACK')

    def backup(self, destination):
        """SQLite online backup includes committed WAL state; exclusive destination, hash + logical verification."""
        dest = external_path(destination)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open('xb'):
            pass
        with self.connection() as source, closing(sqlite3.connect(dest)) as target:
            source.execute('BEGIN')
            expected = self._export(source)  # pins a read snapshot
            source.backup(target)
            if target.execute('PRAGMA integrity_check').fetchone()[0] != 'ok' or self._export(target) != expected:
                raise ValueError('Backup integrity or snapshot verification failed')
            source.execute('ROLLBACK')
        return {'path': str(dest), 'sha256': hashlib.sha256(dest.read_bytes()).hexdigest(), 'rows': len(expected['rows']), 'reservations': len(expected['reservations'])}

    @classmethod
    def restore_backup(cls, source, destination, expected_sha256):
        """Explicit maintenance only: restore to an ABSENT registry, never overwrite running state."""
        source, dest = external_path(source), external_path(destination)
        if hashlib.sha256(source.read_bytes()).hexdigest() != expected_sha256:
            raise ValueError('Backup SHA-256 mismatch')
        with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)) as db:
            if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                raise ValueError('Backup integrity check failed')
            data = cls._export(db)
        cls.validate_export(data)
        return cls.restore_export(data, dest)

    @staticmethod
    def validate_export(data):
        if not isinstance(data, dict) or set(data) != {'schema', 'version', 'rows', 'reservations'} or data['schema'] != 'ain-codenames-registry/1' or data['version'] != VERSION:
            raise ValueError('Unsupported registry export')
        if not isinstance(data['rows'], list) or not isinstance(data['reservations'], list) or len(data['rows']) > 100000 or len(data['reservations']) > 1000000:
            raise ValueError('Registry export bounds')
        rows = {}
        for r in data['rows']:
            if not isinstance(r, dict) or set(r) != set(COLS):
                raise ValueError('Invalid registry row')
            identity(r['kind'], r['canonical_id'])
            key = (r['kind'], r['canonical_id'])
            if key in rows or r['version'] != VERSION or ' '.join(derive(*key, r['salt'])) != r['generated'] or label_value(r['label']) != r['label']:
                raise ValueError('Invalid pinned derivation')
            alias = alias_from_label(r['label']) if r['label'] is not None else alias_of(r['generated'].split())
            if alias != r['alias']:
                raise ValueError('Invalid current alias')
            for field in ('pinned_at', 'renamed_at'):
                value = r[field]
                if value is None and field == 'renamed_at':
                    continue
                if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
                    raise ValueError('Invalid registry timestamp')
            if r['renamed_by'] is not None and (not isinstance(r['renamed_by'], str) or not 1 <= len(r['renamed_by']) <= 80):
                raise ValueError('Invalid attribution')
            rows[key] = r
        reserved = {}
        for r in data['reservations']:
            if not isinstance(r, dict) or set(r) != set(RES_COLS):
                raise ValueError('Invalid reservation')
            identity(r['kind'], r['canonical_id'])
            key = (r['kind'], r['alias_key'])
            if not isinstance(r['alias_key'], str) or not re.fullmatch(r'[a-z][a-z0-9]{2,39}', r['alias_key']) or key in reserved or (r['kind'], r['canonical_id']) not in rows or type(r['since']) not in (int, float) or not math.isfinite(r['since']) or r['since'] < 0:
                raise ValueError('Invalid reservation ownership')
            reserved[key] = r['canonical_id']
        for (kind, cid), row in rows.items():
            for alias in (row['alias'].lower(), alias_of(row['generated'].split()).lower()):
                if reserved.get((kind, alias)) != cid:
                    raise ValueError('Missing historical reservation')

    @classmethod
    def restore_export(cls, data, destination):
        cls.validate_export(data)
        dest = external_path(destination)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open('xb'):
            pass
        result = cls(dest)
        with result.connection() as db:
            db.execute('BEGIN IMMEDIATE')
            try:
                db.executemany('INSERT INTO codename VALUES (?,?,?,?,?,?,?,?,?,?)', [[r[k] for k in COLS] for r in data['rows']])
                db.executemany('INSERT INTO alias_reservation VALUES (?,?,?,?)', [[r[k] for k in RES_COLS] for r in data['reservations']])
                db.execute('COMMIT')
                if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                    raise ValueError('Restored registry integrity failed')
            except BaseException:
                if db.in_transaction:
                    db.execute('ROLLBACK')
                raise
        normalized = dict(data, rows=sorted(data['rows'], key=lambda r: (r['kind'], r['canonical_id'])),
                          reservations=sorted(data['reservations'], key=lambda r: (r['kind'], r['alias_key'])))
        if result.export() != normalized:
            raise ValueError('Restored registry does not match export')
        return result


def build_router(path=None):
    router = APIRouter(prefix='/api/codenames', dependencies=[Depends(local_only)])

    def dispatch(action, body):
        reg = Registry(path if path is not None else registry_path())
        if action == 'export':
            return reg.export()
        fields = {'kind', 'items'} if action == 'resolve' else {'kind', 'id', 'label', 'by'}
        if not isinstance(body, dict) or set(body) != fields:
            raise ValueError('Unexpected or missing request fields')
        if action == 'resolve':
            return {'names': reg.resolve(body['kind'], body['items'])}
        return reg.rename(body['kind'], body['id'], body['label'], body['by'])

    async def handle(request, action):
        if request.query_params:
            raise HTTPException(422, 'Query fields are not accepted')
        body = None
        if request.method == 'POST':
            if request.headers.get('origin') != str(request.base_url).rstrip('/'):
                raise HTTPException(403, 'Same-origin operator request required')
            raw = bytearray()
            async for chunk in request.stream():
                raw.extend(chunk)
                if len(raw) > 256 * 1024:
                    raise HTTPException(413, 'Codename request too large')
            def unique(pairs):
                obj = {}
                for key, value in pairs:
                    if key in obj:
                        raise ValueError('Duplicate JSON field')
                    obj[key] = value
                return obj
            try:
                body = json.loads(raw, object_pairs_hook=unique)
            except (ValueError, UnicodeError):
                raise HTTPException(422, 'Invalid JSON') from None
        try:
            value = await run_in_threadpool(dispatch, action, body)
            return JSONResponse(value, headers={'Cache-Control': 'no-store'})
        except Conflict as e:
            return JSONResponse({'error': str(e)}, status_code=409)
        except KeyError:
            return JSONResponse({'error': 'Resolve this item before renaming it'}, status_code=404)
        except (ValueError, TypeError) as e:
            return JSONResponse({'error': str(e)}, status_code=422)
        except (OSError, sqlite3.Error):
            return JSONResponse({'error': 'CODENAME_REGISTRY_UNAVAILABLE'}, status_code=503)

    def endpoint(action):
        async def call(request: Request):
            return await handle(request, action)
        return call
    for action, method in (('resolve', 'POST'), ('rename', 'POST'), ('export', 'GET')):
        router.add_api_route('/' + action, endpoint(action), methods=[method])
    return router
