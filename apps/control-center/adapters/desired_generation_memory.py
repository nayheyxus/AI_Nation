"""Durable, deny-only desired-generation memory; no lifecycle dependencies."""
from __future__ import annotations
import contextlib
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import stat
import tempfile
import threading
import time
from urllib.parse import urlsplit

CONTRACT = 'STRICT_SERVICE_DECLARATION_V1'
_lock = threading.RLock()


class GenerationError(RuntimeError):
    pass


def binding(node, authority):
    u = urlsplit(authority)
    if (u.scheme not in ('http', 'https') or not u.hostname or u.username
            or u.password or u.query or u.fragment or u.path not in ('', '/')):
        raise GenerationError('INVALID_DESIRED_AUTHORITY')
    port = u.port or (443 if u.scheme == 'https' else 80)
    canonical = f'{u.scheme}://{u.hostname.lower()}:{port}'
    return {'node': node, 'authority': hashlib.sha256(canonical.encode()).hexdigest(),
            'contract': CONTRACT}


def _operating_document(body, node):
    """Require the bound schema-3 document without discarding refusal categories."""
    if 'policy_evidence' not in body:
        raise GenerationError('POLICY_EVIDENCE_MISSING')
    evidence = body.get('policy_evidence')
    if (not isinstance(evidence, dict)
            or set(evidence) != {'document', 'load_error', 'reservation_authority_id'}
            or not isinstance(evidence.get('document'), dict)):
        raise GenerationError('POLICY_EVIDENCE_MALFORMED')
    document = evidence['document']
    if document.get('node_id') != node:
        raise GenerationError('DESIRED_BINDING_MISMATCH')
    if type(document.get('schema')) is not int or document['schema'] not in (2, 3):
        raise GenerationError('UNSUPPORTED_DESIRED_SCHEMA')
    if document['schema'] != 3:
        raise GenerationError('INVALID_DESIRED_CONTRACT')
    if not isinstance(document.get('operating'), dict):
        raise GenerationError('POLICY_EVIDENCE_MALFORMED')
    return document


def _schema_accepted(body, node, allow_operating_schema):
    schema = body.get('schema')
    if type(schema) is int and schema == 2:
        return True
    # Schema 3 is the canonical REINS operating-modes document
    # (desired_state_interpretation._normalise). Only callers that explicitly opt in,
    # and only when the persisted document itself is schema 3 for this node.
    if allow_operating_schema is not True:
        return False
    if type(schema) is not int or schema != 3:
        raise GenerationError('UNSUPPORTED_DESIRED_SCHEMA')
    _operating_document(body, node)
    return True


def validate(observation, node, authority, *, allow_operating_schema=False):
    expected = binding(node, authority)
    if observation.get('binding') != expected or observation.get('status') != 200:
        raise GenerationError('INVALID_DESIRED_AUTHORITY')
    body = observation.get('body')
    if (allow_operating_schema is True and isinstance(body, dict)
            and body.get('node_id') != node):
        raise GenerationError('DESIRED_BINDING_MISMATCH')
    if (not isinstance(body, dict) or body.get('node_id') != node
            or body.get('desired_contract') != CONTRACT
            or not _schema_accepted(body, node, allow_operating_schema)
            or body.get('load_error')):
        raise GenerationError('INVALID_DESIRED_CONTRACT')
    generation = body.get('generation')
    if type(generation) is not int or generation < 0:
        raise GenerationError('INVALID_DESIRED_GENERATION')
    if body['schema'] == 3:
        document = _operating_document(body, node)
        # The interpreted generation and the persisted document must be one fact.
        if type(document.get('generation')) is not int or document['generation'] != generation:
            raise GenerationError('INVALID_DESIRED_GENERATION')
    started = observation.get('started_at')
    if type(started) not in (float, int) or not math.isfinite(started):
        raise GenerationError('INVALID_DESIRED_OBSERVATION')
    services = body.get('services')
    if not isinstance(services, dict):
        raise GenerationError('INVALID_DESIRED_SERVICES')
    for name in ('engine', 'rpc'):
        entry = services.get(name)
        if not isinstance(entry, dict) or entry.get('intent') not in ('RUNNING', 'STOPPED'):
            raise GenerationError('INVALID_DESIRED_SERVICES')
        declaration, who = entry.get('declaration_state'), entry.get('set_by')
        if declaration == 'UNDECLARED' and who == 'DEFAULT' and entry['intent'] == 'STOPPED':
            continue
        if declaration == 'DECLARED' and who in ('OPERATOR', 'ENROLLMENT', 'POLICY', 'CONFIG'):
            continue
        raise GenerationError('INVALID_DESIRED_SERVICES')
    return generation


def read_desired(node, authority, token=None, *, allow_operating_schema=False):
    """Exactly one GET, no redirect/retry; 5s total and 256 KiB maximum."""
    identity = binding(node, authority)
    u = urlsplit(authority)
    connection = (http.client.HTTPSConnection if u.scheme == 'https'
                  else http.client.HTTPConnection)(u.hostname, u.port, timeout=5)
    started = time.time()
    deadline = time.monotonic() + 5
    headers = {'Accept': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    try:
        connection.request('GET', '/desired', headers=headers)
        if connection.sock:
            connection.sock.settimeout(max(.001, deadline - time.monotonic()))
        transport_socket = connection.sock
        response = connection.getresponse()
        if response.status != 200:
            raise GenerationError('DESIRED_HTTP_' + str(response.status))
        chunks, size = [], 0
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise GenerationError('DESIRED_TIMEOUT')
            if transport_socket:
                transport_socket.settimeout(remaining)
            chunk = response.read1(min(16384, 262145 - size))
            size += len(chunk)
            if size > 262144:
                raise GenerationError('DESIRED_TOO_LARGE')
            if not chunk:
                break
            chunks.append(chunk)
        if time.monotonic() > deadline:
            raise GenerationError('DESIRED_TIMEOUT')
        try:
            body = json.loads(b''.join(chunks))
        except (ValueError, UnicodeError) as exc:
            raise GenerationError('INVALID_DESIRED_CONTRACT') from exc
        result = {'status': 200, 'binding': identity, 'started_at': started, 'body': body}
        validate(result, node, authority, allow_operating_schema=allow_operating_schema)
        return result
    except ValueError:
        # HTTP header validation can include credentials in its exception text.
        # Malformed JSON is classified above; residual reader errors are internal.
        raise GenerationError('DESIRED_READER_ERROR') from None
    except (OSError, http.client.HTTPException) as exc:
        raise GenerationError('DESIRED_READ_FAILED') from exc
    finally:
        connection.close()


def state_path():
    root = os.environ.get('CC_STATE_DIR')
    if root is not None and not Path(root).is_absolute():
        raise GenerationError('CC_STATE_DIR_MUST_BE_ABSOLUTE')
    root = Path(root) if root is not None else Path(__file__).resolve().parents[1] / 'data'
    return root / 'intelligence-admission' / 'desired-generation-watermarks-v1.json'


def _regular(path):
    for p in (path, *path.parents):
        try:
            s = p.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(s.st_mode) or getattr(s, 'st_file_attributes', 0) & 0x400:
            raise GenerationError('GENERATION_MEMORY_UNSAFE_PATH')


@contextlib.contextmanager
def _held(path, create=False):
    with _lock:
        _regular(path)
        if create:
            path.parent.mkdir(parents=True, exist_ok=True)
        if not path.parent.is_dir():
            raise GenerationError('GENERATION_MEMORY_UNINITIALIZED')
        lockpath = path.with_suffix('.lock')
        _regular(lockpath)
        with open(lockpath, 'a+b') as handle:
            handle.seek(0, 2)
            if not handle.tell():
                handle.write(b'0'); handle.flush()
            handle.seek(0)
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            try:
                _regular(path)
                yield
            finally:
                handle.seek(0)
                if os.name == 'nt':
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(handle, fcntl.LOCK_UN)


def _load(path):
    if not path.exists():
        raise GenerationError('GENERATION_MEMORY_UNINITIALIZED')
    try:
        if path.stat().st_size > 262144:
            raise ValueError()
        data = json.loads(path.read_text(encoding='utf-8'))
        if type(data.get('schema')) is not int or data['schema'] != 1 or not isinstance(data['nodes'], dict):
            raise ValueError()
        for node, record in data['nodes'].items():
            if (record['binding']['node'] != node or record['binding']['contract'] != CONTRACT
                    or not isinstance(record['binding']['authority'], str)
                    or len(record['binding']['authority']) != 64
                    or any(c not in '0123456789abcdef' for c in record['binding']['authority'])
                    or type(record['maximum']) is not int or record['maximum'] < 0
                    or not all(type(record[k]) in (int, float) and math.isfinite(record[k])
                               for k in ('initialized_at', 'last_observed_at'))):
                raise ValueError()
        return data
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise GenerationError('GENERATION_MEMORY_CORRUPT') from exc


def _save(path, data):
    fd, name = tempfile.mkstemp(prefix='.watermark-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(data, f, sort_keys=True)
            f.flush(); os.fsync(f.fileno())
        _regular(path)
        os.replace(name, path)
        if os.name != 'nt':
            fd = os.open(path.parent, os.O_RDONLY)
            try: os.fsync(fd)
            finally: os.close(fd)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def bootstrap(observation, node, authority, *, enroll=False):
    """Explicit first enrollment only; never called by admission."""
    generation = validate(observation, node, authority)
    path = state_path()
    with _held(path, create=enroll):
        data = _load(path) if path.exists() else (
            {'schema': 1, 'nodes': {}} if enroll else _load(path))
        record = data['nodes'].get(node)
        if record:
            if record['binding'] != binding(node, authority):
                raise GenerationError('GENERATION_AUTHORITY_CHANGED')
            if generation < record['maximum']:
                raise GenerationError('INVALID_GENERATION_REGRESSION')
        elif not enroll:
            raise GenerationError('GENERATION_MEMORY_UNINITIALIZED')
        now = time.time()
        # Refreshing bootstrap creates a new independent-observation barrier.
        data['nodes'][node] = {'binding': binding(node, authority), 'maximum': generation,
                              'initialized_at': now, 'last_observed_at': now}
        _save(path, data)
    return {'node': node, 'maximum': generation, 'selectable': False}


def observe(observation, node, authority):
    generation = validate(observation, node, authority)
    path = state_path()
    with _held(path):
        data = _load(path)
        record = data['nodes'].get(node)
        if record is None:
            raise GenerationError('GENERATION_MEMORY_UNINITIALIZED')
        if record['binding'] != binding(node, authority):
            raise GenerationError('GENERATION_AUTHORITY_CHANGED')
        if generation < record['maximum']:
            raise GenerationError('INVALID_GENERATION_REGRESSION')
        if not record['initialized_at'] < observation['started_at'] <= time.time():
            raise GenerationError('INDEPENDENT_DESIRED_OBSERVATION_REQUIRED')
        if generation > record['maximum']:
            record.update(maximum=generation, last_observed_at=observation['started_at'])
            _save(path, data)
    return generation
