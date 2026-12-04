"""Append-only, hash-chained SQLite ledger. Atomic multi-event writes; GET never writes.

Owned by the Control Center OS account. The hash chain detects corruption, not
malicious replacement by an administrator with full filesystem authority.
"""
from __future__ import annotations

from contextlib import contextmanager
import errno
import logging
import os
from pathlib import Path
import sqlite3
import tempfile

from adapters.molding_identity import bounded, canonical, digest, sha, strict_json

MAX_EVENTS = 50000
MAX_DATABASE_BYTES = 256 * 1024 * 1024
KINDS = {'candidate', 'preflight', 'run', 'case', 'run_end', 'mold', 'decision', 'apex', 'recovery'}


class CorruptLedger(ValueError):
    pass


def validate_events(events):
    """Validate envelopes even when project() is called without Ledger.read()."""
    try:
        if not isinstance(events, list) or len(events) > MAX_EVENTS:
            raise ValueError('event bound/type')
        previous = '0'*64
        for seq, event in enumerate(events, 1):
            if not isinstance(event, dict) or set(event) != {'seq','kind','entity','payload','previous','hash'}:
                raise ValueError('event fields')
            if (type(event['seq']) is not int or event['seq'] != seq or event['kind'] not in KINDS or
                    not isinstance(event['entity'], str) or not isinstance(event['payload'], dict) or
                    event['previous'] != previous or not sha(event['hash'])):
                raise ValueError('event lineage')
            bounded(event['payload'], 131072)
            if digest({k:v for k,v in event.items() if k != 'hash'}) != event['hash']:
                raise ValueError('event hash')
            previous = event['hash']
        return events
    except (KeyError, TypeError, ValueError, RecursionError, UnicodeError) as exc:
        raise CorruptLedger('Model Molding event lineage corrupt') from exc


class Ledger:
    def __init__(self, path):
        self.path = Path(path).absolute()

    def _safe(self):
        for path in (self.path, *self.path.parents):
            if path.is_symlink() or (hasattr(path, 'is_junction') and path.is_junction()):
                raise CorruptLedger('linked ledger path refused')
        if self.path.exists() and self.path.stat().st_size > MAX_DATABASE_BYTES:
            raise CorruptLedger('ledger bound reached; explicit archival review required')

    def _rows(self, connection):
        try:
            if connection.execute('PRAGMA user_version').fetchone()[0] != 0:
                raise CorruptLedger('unsupported database schema version')
            columns = [(r[1],r[2]) for r in connection.execute('PRAGMA table_info(events)')]
            if columns != [('seq','INTEGER'),('kind','TEXT'),('entity','TEXT'),('payload','TEXT'),('previous','TEXT'),('hash','TEXT')]:
                raise CorruptLedger('unsupported event table schema')
            rows = connection.execute('SELECT seq, kind, entity, payload, previous, hash FROM events ORDER BY seq LIMIT ?',
                                      (MAX_EVENTS+1,)).fetchall()
            if len(rows) > MAX_EVENTS: raise CorruptLedger('event bound reached')
            result = []
            for seq, kind, entity, payload, prev, checksum in rows:
                if not isinstance(payload, str) or len(payload.encode('utf-8')) > 131072:
                    raise CorruptLedger('payload bound/type')
                obj = strict_json(payload)
                # Writers have always stored canonical JSON. Reject alternative
                # encodings, duplicate keys and byte drift, even after rehashing.
                if canonical(obj) != payload: raise CorruptLedger('noncanonical payload')
                envelope = {'seq': seq, 'kind': kind, 'entity': entity, 'payload': obj, 'previous': prev}
                result.append({**envelope, 'hash': checksum})
            return validate_events(result)
        except (sqlite3.Error, TypeError, ValueError, RecursionError) as exc:
            raise CorruptLedger('unreadable or corrupt Model Molding ledger') from exc

    def read(self):
        self._safe()
        if not self.path.exists(): return []
        try:
            with sqlite3.connect(self.path.as_uri()+'?mode=ro', uri=True, timeout=3) as conn:
                return self._rows(conn)
        except sqlite3.Error as exc:
            raise CorruptLedger('ledger unavailable') from exc

    @contextmanager
    def _transaction_target(self):
        """Keep first writes private until validated, committed and closed.

        Concurrent first requests can both observe absence. Publishing with a
        no-replace hard link elects one winner; a failed request only cleans its
        own private database/sidecars, never a competitor's published ledger.
        """
        existed = self.path.exists()
        created, private, failure = [], None, None
        resources = {'closed': True}
        def pristine_sidecars():
            for suffix in ('-journal','-wal','-shm'):
                sidecar = Path(str(self.path)+suffix)
                if sidecar.exists() or sidecar.is_symlink():
                    raise CorruptLedger('orphan SQLite sidecar blocks first ledger publication')
        try:
            if not existed: pristine_sidecars()
            missing = []
            parent = self.path.parent
            while not parent.exists():
                missing.append(parent)
                parent = parent.parent
            for parent in reversed(missing):
                try: parent.mkdir()
                except FileExistsError: pass  # Another writer owns this directory.
                else: created.append(parent)
            self._safe()
            if existed:
                target = self.path
            else:
                private = Path(tempfile.mkdtemp(prefix='.molding-transaction-', dir=self.path.parent))
                target = private/'ledger.sqlite3'
            yield target, existed, resources
            if not existed:
                self._safe()
                pristine_sidecars()
                try: os.link(target, self.path)
                except FileExistsError as exc:
                    raise ValueError('ledger created concurrently; reload before retrying') from exc
        except BaseException as exc:
            failure = exc
            raise
        finally:
            def cleanup(action, allow_nonempty=False):
                try: action()
                except FileNotFoundError: pass
                except OSError as exc:
                    if allow_nonempty and exc.errno in (errno.ENOTEMPTY, errno.EEXIST): return
                    # A filesystem failure must never replace the application
                    # exception or report a committed publication as rolled back.
                    if failure is not None: failure.add_note('Ledger cleanup failed: '+str(exc))
                    else: logging.getLogger(__name__).warning('Ledger cleanup failed: %s', exc)
            if private is not None and resources['closed']:
                for suffix in ('-journal','-wal','-shm',''):
                    cleanup(lambda suffix=suffix: (private/('ledger.sqlite3'+suffix)).unlink())
                cleanup(private.rmdir)
            elif private is not None:
                if failure is not None: failure.add_note('Private ledger retained because connection close did not complete')
            # Remove only directories this call created, and only if empty.
            # A successful or concurrent publication keeps its parent intact.
            for parent in reversed(created): cleanup(parent.rmdir, allow_nonempty=True)

    @contextmanager
    def transaction(self):
        self._safe()
        with self._transaction_target() as (target, existed, resources):
            with self._write_transaction(target, existed, resources) as operation:
                yield operation

    @contextmanager
    def _write_transaction(self, target, existed, resources):
        # mode=rw must not recreate an existing ledger removed by another actor.
        location = target.as_uri()+'?mode=rw' if existed else str(target)
        connection = sqlite3.connect(location, uri=existed, timeout=5, isolation_level=None)
        resources['closed'] = False
        failure = None
        try:
            connection.execute('PRAGMA synchronous=FULL')
            connection.execute('BEGIN IMMEDIATE')
            # An independently existing empty/corrupt DB is not a first write.
            if existed: self._rows(connection)
            connection.execute('CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, '
                               'entity TEXT NOT NULL, payload TEXT NOT NULL, previous TEXT NOT NULL, hash TEXT NOT NULL UNIQUE)')
            # Defense against accidental SQL mutation; only INSERT is supported.
            connection.execute("CREATE TRIGGER IF NOT EXISTS no_event_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'immutable'); END")
            connection.execute("CREATE TRIGGER IF NOT EXISTS no_event_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'immutable'); END")
            events = self._rows(connection)
            def append(kind, entity, payload):
                if kind not in KINDS or len(events) >= MAX_EVENTS: raise ValueError('invalid event/bound')
                payload = bounded(payload, 131072)
                item = {'seq': len(events)+1, 'kind': kind, 'entity': entity, 'payload': payload,
                        'previous': events[-1]['hash'] if events else '0'*64}
                item['hash'] = digest(item)
                from adapters.molding_identity import canonical
                connection.execute('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?)',
                                   (item['seq'], kind, entity, canonical(payload), item['previous'], item['hash']))
                events.append(item)
                return item
            yield events, append
            # Reject a malformed multi-event write atomically, before it can
            # poison future reads. Import locally to keep projection pure.
            from adapters.model_molding import project
            project(events)
            connection.execute('COMMIT')
        except BaseException as exc:
            failure = exc
            try: connection.rollback()
            except BaseException as rollback_error:
                exc.add_note('Ledger rollback failed: '+str(rollback_error))
            raise
        finally:
            try:
                connection.close()
                resources['closed'] = True
            except BaseException as close_error:
                if failure is None: raise
                failure.add_note('Ledger connection close failed: '+str(close_error))
