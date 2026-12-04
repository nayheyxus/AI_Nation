"""Deny-only reservations: explicit remote authority or single-host LOCAL SQLite.

Fleet consumers use AI_NATION_RESERVATION_URL; SQLite belongs on the authority
host. No network filesystem and no default/fallback database. Provisioning is
explicit. See control-center/docs/RESERVATION-AUTHORITY-RA1.md.
"""
from __future__ import annotations

import contextlib
import contextvars
import functools
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import socket
import sqlite3
import sys
import time
import uuid
from typing import Protocol

# Source checkout and standalone payload share the same policy module.
sys.path.append(str(Path(__file__).resolve().parent / 'reins'))

PROTOCOL = 'ai-nation-node-reservation-v1'
MAX_TTL_S = 3600
QUARANTINE_S = 600
_context = contextvars.ContextVar('node_protected_reservation', default={})
_incarnation = uuid.uuid4().hex


class ReservationBlocked(RuntimeError):
    pass


class ReservationUncertain(ReservationBlocked):
    """Unverified authority outcome. Never retry a mutation automatically."""


class ReservationAuthority(Protocol):
    def snapshot(self, node): ...
    def acquire(self, node, owner, *, kind='GAUNTLET', ttl_s=240): ...


def _linux_local(path, mountinfo):
    mounts = []
    for line in mountinfo.splitlines():
        left, right = line.split(' - ', 1)
        mount = PurePosixPath(re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), left.split()[4]))
        if PurePosixPath(path).is_relative_to(mount): mounts.append((len(mount.parts), right.split()[0]))
    return bool(mounts) and max(mounts)[1] in {'ext2','ext3','ext4','xfs','btrfs','zfs','tmpfs','overlay'}


def local_path(value):
    """Reject remote/unknown filesystems, including mapped drives and mounts.

    This is an admission check, not protection against a privileged mount or
    filesystem administrator replacing storage after admission.
    """
    path = Path(value)
    if not path.is_absolute() or str(value).startswith(('\\\\', '//')):
        raise ReservationBlocked('absolute local reservation path required')
    path = path.resolve()
    if os.name == 'nt':
        import ctypes
        if str(path).startswith('\\\\') or ctypes.windll.kernel32.GetDriveTypeW(str(path.anchor)) not in (3, 6):
            raise ReservationBlocked('reservation storage must be local')
    elif sys.platform == 'linux':
        try:
            if not _linux_local(path, Path('/proc/self/mountinfo').read_text()):
                raise ReservationBlocked('reservation storage must be a qualified local filesystem')
        except (OSError, ValueError, IndexError):
            raise ReservationBlocked('cannot verify local reservation storage') from None
    else:
        raise ReservationBlocked('local storage unsupported here; configure remote authority')
    return path


def node_id(node):
    if not isinstance(node, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', node):
        raise ReservationBlocked('explicit node identity required')
    return node.upper()


def owner_identity():
    import psutil
    return {'host':socket.gethostname(), 'pid':os.getpid(),
            'started_at':psutil.Process(os.getpid()).create_time(), 'incarnation':_incarnation}


def configured_store() -> ReservationAuthority:
    url = os.environ.get('AI_NATION_RESERVATION_URL', '')
    value = os.environ.get('AI_NATION_RESERVATION_DB', '')
    if 'AI_NATION_RESERVATION_URL' in os.environ:
        if not url: raise ReservationBlocked('remote reservation URL is empty')
        if value: raise ReservationBlocked('remote URL and local DB are mutually exclusive')
        from reservation_remote import RemoteStore
        return RemoteStore.from_environment()
    if not value or not Path(value).is_absolute():
        raise ReservationBlocked('reservation authority is not configured')
    return Store(value)


class Store:
    def __init__(self, path, *, clock=time.time):
        self.path, self.clock = local_path(path), clock

    @contextlib.contextmanager
    def _transaction(self):
        local_path(self.path)
        if not self.path.is_file(): raise ReservationBlocked('reservation authority is not provisioned')
        connection = None
        try:
            connection = sqlite3.connect(str(self.path), timeout=2, isolation_level=None)
            connection.execute('PRAGMA busy_timeout=2000')
            connection.execute('BEGIN IMMEDIATE')
            yield connection
            connection.commit()
        except (sqlite3.Error, OSError) as exc:
            raise ReservationBlocked('reservation authority unavailable or corrupt') from exc
        finally:
            if connection is not None:
                connection.rollback(); connection.close()

    def prepare(self):
        """Explicit operator preparation only; never called by a status read."""
        local_path(self.path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(str(self.path), timeout=2) as connection:
            connection.execute('PRAGMA journal_mode=DELETE')
            connection.execute('PRAGMA synchronous=FULL')
            connection.execute('CREATE TABLE IF NOT EXISTS authority (id INTEGER PRIMARY KEY CHECK(id=1), identity TEXT NOT NULL)')
            connection.execute('INSERT OR IGNORE INTO authority VALUES (1,?)', (uuid.uuid4().hex,))
            connection.execute('CREATE TABLE IF NOT EXISTS reservations (node TEXT PRIMARY KEY, record TEXT NOT NULL)')
            connection.execute('CREATE TABLE IF NOT EXISTS authority_replays (key_id TEXT, nonce TEXT, expires_at INTEGER NOT NULL, PRIMARY KEY(key_id,nonce))')
            connection.execute('CREATE TABLE IF NOT EXISTS authority_clock (id INTEGER PRIMARY KEY CHECK(id=1), last_seen REAL NOT NULL)')
            connection.execute('INSERT OR IGNORE INTO authority_clock VALUES (1,0)')

    def _read(self, connection, node):
        raw = connection.execute('SELECT record FROM reservations WHERE node=?', (node,)).fetchone()
        if raw is None: return None
        try:
            from reservation_remote import validate_snapshot, require, matches, decode, HEX64, IDENT
            result = decode(raw[0].encode('utf-8'))
            require(isinstance(result, dict))
            public = {k:v for k,v in result.items() if k not in ('token_hash','principal','sequence')}
            validate_snapshot({'protocol':PROTOCOL,'authority_id':'0'*32,'node':node,'reservation':public}, node, '0'*32)
            require(matches(HEX64, result['token_hash']))
            if 'principal' in result or 'sequence' in result:
                require(isinstance(result.get('principal'), dict) and set(result['principal']) == {'key_id','client_id'})
                require(all(matches(IDENT, v) for v in result['principal'].values()))
                require(type(result.get('sequence')) is int and 0 <= result['sequence'] < 2**53)
            if (result['protocol'] != PROTOCOL or result['node'] != node or
                    not result['acquired_at'] <= result['expires_at'] <= result['acquired_at'] + MAX_TTL_S or
                    not result['expires_at'] <= result['recover_after'] <= result['expires_at'] + QUARANTINE_S):
                raise ValueError()
            return result
        except (ValueError, KeyError, TypeError, ReservationBlocked):
            raise ReservationBlocked('malformed reservation; operator repair required') from None

    def _live(self, record):
        if record is None: return False
        now = self.clock()
        # A clock moving behind acquisition is not evidence that work ended.
        return now < (record['recover_after'] if record['uncertain'] else record['expires_at'])

    def snapshot(self, node):
        node = node_id(node)
        with self._transaction() as connection:
            return self._snapshot(connection, node)

    def _snapshot(self, connection, node):
        authority = connection.execute('SELECT identity FROM authority WHERE id=1').fetchone()
        if not authority: raise ReservationBlocked('reservation authority identity unavailable')
        record = self._read(connection, node)
        public = {k:v for k,v in record.items() if k not in ('token_hash','principal','sequence')} if self._live(record) else None
        return {'protocol':PROTOCOL, 'authority_id':authority[0], 'node':node, 'reservation':public}

    def acquire(self, node, owner, *, kind='GAUNTLET', ttl_s=240):
        with self._transaction() as connection:
            record, token = self._acquire(connection, node, owner, kind, ttl_s, owner_identity())
        return Claim(self, record, token)

    def _acquire(self, connection, node, owner, kind, ttl_s, process, principal=None):
        node = node_id(node)
        if kind not in ('GAUNTLET','INFERENCE','MUTATION') or type(ttl_s) is not int or not 1 <= ttl_s <= MAX_TTL_S:
            raise ReservationBlocked('reservation kind/TTL')
        if not isinstance(owner,str) or not 1 <= len(owner) <= 160: raise ReservationBlocked('reservation owner/run id')
        token = secrets.token_hex(32); now = self.clock()
        record = dict(protocol=PROTOCOL, node=node, owner=owner, kind=kind,
                      process=process, lease_id=uuid.uuid4().hex,
                      acquired_at=now, expires_at=now+ttl_s, recover_after=now+ttl_s+QUARANTINE_S,
                      uncertain=False, phase='ACTIVE', token_hash=hashlib.sha256(token.encode()).hexdigest())
        if principal is not None: record.update(principal=principal, sequence=0)
        if self._live(self._read(connection,node)): raise ReservationBlocked('node has a protected reservation')
        connection.execute('INSERT OR REPLACE INTO reservations VALUES (?,?)', (node,json.dumps(record,sort_keys=True)))
        return record, token

    def _update(self, claim, *, uncertain=None, release=False):
        with self._transaction() as connection:
            return self._update_owned(connection, claim, owner_identity(), uncertain=uncertain, release=release)

    def _update_owned(self, connection, claim, process, *, principal=None, uncertain=None, release=False):
        record = self._read(connection,claim.node)
        if (record is None or record['lease_id'] != claim.record['lease_id'] or
                record['token_hash'] != hashlib.sha256(claim.token.encode()).hexdigest() or
                record.get('principal') != principal):
            raise ReservationBlocked('reservation owner/incarnation changed')
        if record['process'] != process: raise ReservationBlocked('reservation cannot cross process incarnations')
        if not release and (record['phase'] != 'ACTIVE' or self.clock() >= record['expires_at']):
            raise ReservationBlocked('reservation expired/quarantined')
        if uncertain is None and not release: return self._snapshot(connection, claim.node)
        if uncertain is not None: record['uncertain'] = uncertain
        if release and record['uncertain']:
            record['phase'] = 'QUARANTINE'
            # Keep the original durable horizon on owner death; explicit
            # cancellation may shorten it only to a full 10 minutes NOW.
            record['recover_after'] = min(record['recover_after'], max(record['expires_at'], self.clock()+QUARANTINE_S))
        elif release:
            connection.execute('DELETE FROM reservations WHERE node=?', (claim.node,))
            return self._snapshot(connection, claim.node)
        connection.execute('UPDATE reservations SET record=? WHERE node=?', (json.dumps(record,sort_keys=True),claim.node))
        return self._snapshot(connection, claim.node)


class Claim:
    def __init__(self, store, record, token):
        self.store, self.record, self.token = store, record, token
        self.node, self.closed = record['node'], False
        self._incomplete = False

    def check(self):
        if self.closed: raise ReservationBlocked('reservation is closed')
        return self.store._update(self)

    def dispatch(self): self.store._update(self, uncertain=True)
    def completed(self):
        if not self._incomplete: self.store._update(self, uncertain=False)

    def retain_uncertainty(self):
        """A nested operation with an unverified outcome cannot be cleared by its caller."""
        self._incomplete = True
        self.dispatch()

    def release(self):
        if not self.closed:
            self.store._update(self, release=True)
            self.closed = True

    @contextlib.contextmanager
    def held(self):
        previous = _context.set({**_context.get(), self.node:self})
        try:
            self.check()
            yield self
        finally:
            _context.reset(previous)
            self.release()


def current(node, kind=None):
    claim = _context.get().get(node_id(node))
    if claim is None or claim.node != node_id(node) or (kind and claim.record['kind'] != kind): return None
    claim.check()
    # A context copied to another process or a process whose configured
    # authority changed cannot reuse ownership from the previous authority.
    if configured_store().snapshot(node)['authority_id'] != claim.store.snapshot(node)['authority_id']:
        raise ReservationBlocked('configured reservation authority changed')
    return claim


def require_available(node):
    snapshot = configured_store().snapshot(node)
    claim = current(node)
    if snapshot['reservation'] and (claim is None or snapshot['reservation']['lease_id'] != claim.record['lease_id']):
        raise ReservationBlocked('node has a protected reservation')
    return snapshot


def refuse_control(node):
    if configured_store().snapshot(node)['reservation'] is not None:
        raise ReservationBlocked('protected node refuses lifecycle/desired-state/model change')


def verify_observed(node, evidence, *, held=False):
    snapshot = require_available(node)
    if evidence != snapshot: raise ReservationBlocked('node observer and controller do not share exact reservation authority/state')
    if held and current(node,'GAUNTLET') is None: raise ReservationBlocked('controlled reservation required')


@contextlib.contextmanager
def operation(node, kind, *, ttl_s=240, before_dispatch=None, allow_operating_schema=False):
    """Mutations can nest only in mutations; inference only in inference.

    A copied Gauntlet context NEVER authorizes an inference/lifecycle call.
    """
    if kind == 'INFERENCE':
        from companion_admission import require_fleet
        extra = {'allow_operating_schema': True} if allow_operating_schema is True else {}
        require_policy = lambda: require_fleet(node, **extra)
    else:
        require_policy = lambda: None
    existing = current(node)
    if existing is not None:
        if existing.record['kind'] != kind: raise ReservationBlocked('protected operation conflicts with current owner')
        require_policy()
        if before_dispatch is not None: before_dispatch()
        yield existing
        return
    claim = configured_store().acquire(node, uuid.uuid4().hex, kind=kind, ttl_s=ttl_s)
    with claim.held():
        require_policy()
        if before_dispatch is not None: before_dispatch()
        claim.dispatch()
        yield claim
        claim.completed()


def guarded(node_of, kind='MUTATION', ttl_s=240, completion=None, *, allow_operating_schema=False):
    def decorate(function):
        @functools.wraps(function)
        def wrapped(*args, **kwargs):
            extra = {'allow_operating_schema': True} if allow_operating_schema is True else {}
            with operation(node_of(*args, **kwargs),kind,ttl_s=ttl_s,**extra) as claim:
                result = function(*args, **kwargs)
                if completion is not None and not completion(result): claim.retain_uncertainty()
                return result
        return wrapped
    return decorate


@contextlib.contextmanager
def operations(nodes, kind, *, ttl_s=240, complete=True, policy=False, allow_operating_schema=False):
    """Sorted multi-node acquisition, with rollback before dispatch on conflict."""
    if not isinstance(nodes,list) or not 1 <= len(nodes) <= 16:
        raise ReservationBlocked('explicit bounded participant nodes required')
    claims=[]
    participants=[]
    with contextlib.ExitStack() as stack:
        for node in sorted({node_id(n) for n in nodes}):
            claim=current(node)
            if claim is not None:
                if claim.record['kind']!=kind:raise ReservationBlocked('protected participant')
            else:
                deadline=time.monotonic()+2
                while True:
                    try:
                        claim=configured_store().acquire(node,uuid.uuid4().hex,kind=kind,ttl_s=ttl_s)
                        break
                    except ReservationUncertain:
                        raise
                    except ReservationBlocked:
                        prior=configured_store().snapshot(node)['reservation']
                        if prior is None and time.monotonic()<deadline:
                            continue  # the previous owner released between calls
                        # A same-process mutation can be publishing READY just
                        # before its finally releases. Wait briefly; never
                        # steal, and never wait through a GAUNTLET reservation.
                        if (kind!='MUTATION' or not prior or prior['kind']!='MUTATION' or
                                prior['process']!=owner_identity() or time.monotonic()>=deadline):raise
                        time.sleep(.01)
                stack.enter_context(claim.held())
                claims.append(claim)  # nested scopes must not clear outer uncertainty
            participants.append(claim)
        if policy or kind == 'INFERENCE':
            from companion_admission import require_fleet
            extra = {'allow_operating_schema': True} if allow_operating_schema is True else {}
            for claim in participants:
                require_fleet(claim.node, **extra)
        for claim in claims:claim.dispatch()
        yield claims
        if complete:
            for claim in claims:claim.completed()


def guarded_many(nodes_of, kind='MUTATION', ttl_s=240, policy=False):
    def decorate(function):
        @functools.wraps(function)
        def wrapped(*args,**kwargs):
            with operations(nodes_of(*args,**kwargs),kind,ttl_s=ttl_s,policy=policy):
                return function(*args,**kwargs)
        return wrapped
    return decorate


def guarded_inference(function):
    @functools.wraps(function)
    def wrapped(worker,*args,**kwargs):
        nodes=worker.get('reservation_nodes') or [worker.get('id')]
        budget=worker.get('timeout_s',120)
        if not isinstance(budget,(float,int)) or not 0 < budget <= MAX_TTL_S-30:
            raise ReservationBlocked('bounded inference timeout required')
        # Explicit per-call opt-in (set only by the CC chat executor); absent = legacy reader.
        schema = worker.get('allow_operating_schema') is True
        with operations(nodes,'INFERENCE',ttl_s=int(budget)+30,complete=False,policy=True,
                        allow_operating_schema=schema) as claims:
            result=function(worker,*args,**kwargs)
            # A swallowed stream error, partial return or HTTP transport
            # failure is not engine quiescence, even after a successful retry.
            report=result[0]
            complete=bool(report.get('http_status'))
            if len(result)==3:
                complete=complete and result[2].get('stream_completed') is True and not result[2].get('stream_error')
            for claim in claims:
                if complete:claim.completed()
                else:claim.dispatch()
            return result
    return wrapped


def guarded_endpoint(endpoint_of):
    def decorate(fn):
        @functools.wraps(fn)
        def wrapped(*args, **kwargs):
            from companion_admission import guarded_endpoint as policy_guard
            return policy_guard(endpoint_of)(fn)(*args, **kwargs)
        return wrapped
    return decorate
