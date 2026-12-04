"""Dormant authenticated resident observation. No lifecycle or governance API.

Node application code injects read-only REINS/OS probes and pinned artifacts.
HMAC challenge/response binds a node, audience, origin, nonce and the WHOLE row.
Only this verified transport creates the in-process observation capability.
"""
from __future__ import annotations

import copy
import math
import hashlib
import hmac
import os
import re
import secrets
import time
import threading
import asyncio
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

import httpx

from adapters import molding_identity as identity
from adapters.evidence_contracts import epoch, utc_now
from adapters.molding_receipts import PinnedReceipt, PinnedRuntimeBundle, ReceiptError

PATH = '/model-molding/observation'
MAX_BYTES = 65536
MAX_AGE_S = 10
# Request-auth only: bounded client-ahead tolerance; observation ages stay strict.
MAX_FUTURE_SKEW_S = 2
_MARK = object()
READ_TIMEOUT_S = 3
OBSERVATION_CLIENT_READ_TIMEOUT_S = 8
_READ_SLOTS = threading.BoundedSemaphore(4)
_READ_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix='molding-read-only')


def _unknown(message):
    raise identity.IdentityError('RUNTIME_IDENTITY_UNKNOWN', message)


def _origin(value, *, loopback=False):
    parsed = urlsplit(value)
    allowed_http = loopback and parsed.hostname in ('127.0.0.1', '::1')
    if (parsed.scheme != 'https' and not (allowed_http and parsed.scheme == 'http') or
            not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or
            parsed.path not in ('', '/') or value.endswith('/')):
        raise ValueError('fixed HTTPS origin (or local inference loopback) required')
    return value


def _key(value):
    if not isinstance(value, bytes) or len(value) < 32: raise ValueError('dedicated observation key needs at least 32 bytes')
    return value


def _mac(key, domain, body):
    return hmac.new(key, domain + identity.canonical(body).encode('utf-8'), hashlib.sha256).hexdigest()


def _fresh(at, now, age=MAX_AGE_S):
    start, end = epoch(at), epoch(now)
    return start is not None and end is not None and 0 <= end-start <= age


def _fresh_request(requested_at, server_now):
    """Inclusive auth window: -2s <= server_now - requested_at <= 10s.

    Separate from observation/receipt freshness. A signed request can remain
    eligible for 12s; response nonce challenge checks are unchanged.
    """
    start, end = epoch(requested_at), epoch(server_now)
    return (start is not None and end is not None and
            math.isfinite(start) and math.isfinite(end) and
            -MAX_FUTURE_SKEW_S <= end-start <= MAX_AGE_S)


# Windows psutil.boot_time() floats differ across processes (~1ms measured on MSI).
# Receipts keep the raw float; validation uses a bounded absolute comparison only.
BOOT_TIME_TOLERANCE_S = 0.1


def _valid_boot_time(value):
    if type(value) not in (int, float) or isinstance(value, bool):
        return False
    try:
        return math.isfinite(value) and value > 0
    except TypeError:
        return False


def same_host_boot(left, right):
    """True when two raw boot-time samples name the same Windows boot.

    Uses abs(a-b) <= BOOT_TIME_TOLERANCE_S (0.1s). Justified by live MSI sampling
    (24 independent Python processes spanned ~1.001ms; receipt vs cluster <=~1.2ms).
    Does not relax node/hostname/RAM/PID/model/runtime checks.
    """
    return _valid_boot_time(left) and _valid_boot_time(right) and abs(left - right) <= BOOT_TIME_TOLERANCE_S




def _exact_path_equal(left, right):
    """Ordinary exact path equality (normcase + abspath). MSI keeps this only."""
    if not isinstance(left, str) or not isinstance(right, str) or not left or not right:
        return False
    return (os.path.normcase(os.path.abspath(left))
            == os.path.normcase(os.path.abspath(right)))


def _strip_extended_path(path):
    if not isinstance(path, str):
        return path
    if path.startswith('\\\\?\\'):
        return path[4:]
    if path.startswith('\\\\.\\'):
        return path[4:]
    return path


def _windows_live_model_identity(path):
    """Open live argv --model path (junctions traversed) and bind handle identity.

    Returns (volume_serial, file_index, final_path). Fail closed on errors.
    Does not reopen or replace the receipt pin; live side only.
    """
    if os.name != 'nt' or not isinstance(path, str) or not path or '\x00' in path:
        raise OSError('windows live model identity unavailable')
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)

    class BY_HANDLE_FILE_INFORMATION(ctypes.Structure):
        _fields_ = [
            ('dwFileAttributes', wintypes.DWORD),
            ('ftCreationTime', wintypes.FILETIME),
            ('ftLastAccessTime', wintypes.FILETIME),
            ('ftLastWriteTime', wintypes.FILETIME),
            ('dwVolumeSerialNumber', wintypes.DWORD),
            ('nFileSizeHigh', wintypes.DWORD),
            ('nFileSizeLow', wintypes.DWORD),
            ('nNumberOfLinks', wintypes.DWORD),
            ('nFileIndexHigh', wintypes.DWORD),
            ('nFileIndexLow', wintypes.DWORD),
        ]

    CreateFileW = kernel.CreateFileW
    CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
                            wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    CreateFileW.restype = wintypes.HANDLE
    CloseHandle = kernel.CloseHandle
    CloseHandle.argtypes = [wintypes.HANDLE]
    CloseHandle.restype = wintypes.BOOL
    GetFileInformationByHandle = kernel.GetFileInformationByHandle
    GetFileInformationByHandle.argtypes = [wintypes.HANDLE, ctypes.POINTER(BY_HANDLE_FILE_INFORMATION)]
    GetFileInformationByHandle.restype = wintypes.BOOL
    GetFinalPathNameByHandleW = kernel.GetFinalPathNameByHandleW
    GetFinalPathNameByHandleW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
    GetFinalPathNameByHandleW.restype = wintypes.DWORD

    GENERIC_READ = 0x80000000
    FILE_SHARE_READ = 0x00000001
    FILE_SHARE_WRITE = 0x00000002
    FILE_SHARE_DELETE = 0x00000004
    OPEN_EXISTING = 3
    INVALID = ctypes.c_void_p(-1).value

    # Traverse reparse points; share so this coexists with the pin (FILE_SHARE_READ).
    handle = CreateFileW(
        path, GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        None, OPEN_EXISTING, 0, None,
    )
    if handle == INVALID:
        raise OSError(ctypes.get_last_error(), 'CreateFileW failed for live model identity')
    try:
        info = BY_HANDLE_FILE_INFORMATION()
        if not GetFileInformationByHandle(handle, ctypes.byref(info)):
            raise OSError(ctypes.get_last_error(), 'GetFileInformationByHandle failed')
        buf = ctypes.create_unicode_buffer(32768)
        n = GetFinalPathNameByHandleW(handle, buf, len(buf), 0)
        if n == 0 or n >= len(buf) or not buf.value:
            raise OSError(ctypes.get_last_error(), 'GetFinalPathNameByHandleW failed')
        file_index = (int(info.nFileIndexHigh) << 32) | int(info.nFileIndexLow)
        return (int(info.dwVolumeSerialNumber), file_index, buf.value)
    finally:
        CloseHandle(handle)


def model_path_matches_receipt(live_model_path, model_receipt, *, node):
    """Compare live argv --model to the authoritative pinned receipt object.

    Policy R1 (Desktop model path equality) — pin-anchored:
    - ``PinnedReceipt`` plain path + sealed Windows file identity remain authority.
    - Exact path equality always passes (MSI + Desktop ordinary case).
    - DESKTOP only: open the live argv path and require its handle identity to
      equal the receipt's **pin-time sealed** (volume_serial, file_index) from the
      held pin handle (re-validated). Also require GetFinalPathNameByHandle of the
      live path to name the receipt's plain physical path.
    - Does NOT compare two independent live reopens of receipt vs argv.
    - Non-DESKTOP/MSI: exact equality only.
    - Fail closed on broken/retargeted junction, identity mismatch, pin drift.
    """
    if not isinstance(model_receipt, PinnedReceipt):
        return False
    if _exact_path_equal(live_model_path, model_receipt.path):
        return True
    if node != 'DESKTOP':
        return False
    try:
        sealed = model_receipt.sealed_windows_file_identity()
        vol, idx, final_path = _windows_live_model_identity(live_model_path)
    except (OSError, ValueError, TypeError, OverflowError, ReceiptError):
        return False
    if (vol, idx) != sealed:
        return False
    # Live final path must be the authoritative plain receipt path (junction land).
    final_norm = os.path.normcase(os.path.abspath(_strip_extended_path(final_path)))
    receipt_norm = os.path.normcase(os.path.abspath(model_receipt.path))
    return final_norm == receipt_norm



class _Observation(dict):
    """JSON cannot recreate this capability. Not a defense against code admins."""
    def __deepcopy__(self, memo):
        result = _Observation(copy.deepcopy(dict(self), memo))
        result._mark = self._mark
        result._row_hash = self._row_hash
        result._bound_keys = self._bound_keys
        result._verified_monotonic = self._verified_monotonic
        return result


def require_verified(row, now=None):
    observation = row.get('molding_observation') if isinstance(row, dict) else None
    if (type(observation) is not _Observation or getattr(observation, '_mark', None) is not _MARK or
            not 0 <= time.monotonic()-observation._verified_monotonic <= MAX_AGE_S or
            not _fresh(observation.get('observed_at'), now or utc_now()) or
            observation._row_hash != identity.digest({k:row.get(k) for k in observation._bound_keys})):
        _unknown('verified authenticated transport capability required; labels and uploaded JSON are not proof')
    return observation


def resident_binding(row):
    require_verified(row)
    admission = row.get('admission') or {}
    evidence = row.get('runtime_evidence') or {}
    if (admission.get('owner') != 'REINS' or admission.get('busy') is not False or admission.get('reserved') is not False or
            admission.get('operator_stop') is not False or admission.get('desired_intent') != 'RUNNING' or
            admission.get('unmanaged_pids') != [] or admission.get('protected_workloads') != [] or
            admission.get('fresh') is not True or admission.get('pid_alive') is not True or
            not _fresh(admission.get('observed_at'), utc_now()) or row.get('resident') is not True or
            row.get('process_healthy') is not True or row.get('state') != 'ONLINE' or row.get('reins_engine_state') != 'READY'):
        from adapters.molding_gauntlet import AdmissionBlocked
        raise AdmissionBlocked('explicit fresh residence, ownership, intent and no-conflict proof required')
    binding = {'node':row['node'], 'engine_pid':admission.get('managed_pid'),
            'engine_started_at':admission.get('engine_started_at'), 'inference_origin':row.get('inference_origin'),
            'model_receipt_id':(evidence.get('model_receipt') or {}).get('receipt_id'),
            'runtime_receipt_id':(evidence.get('runtime_receipt') or {}).get('receipt_id')}
    if (type(binding['engine_pid']) is not int or binding['engine_pid'] <= 0 or
            not identity.text(binding['engine_started_at']) or not identity.text(binding['inference_origin']) or
            not identity.sha(binding['model_receipt_id']) or not identity.sha(binding['runtime_receipt_id'])):
        _unknown('resident process/receipt lineage incomplete')
    if 'runtime_bundle_id' in (row.get('exact_profile') or {}):
        _runtime_lineage(row)
    # Preserve the persisted run-binding schema: runtime_receipt_id now binds
    # the aggregate receipt; explicit bundle lineage is already in exact_profile.
    return binding


def _runtime_lineage(row):
    """Reject legacy/inconsistent runtime evidence at both transport seams.

    Historical identity parsing stays separate from creating a new authenticated
    observation capability. This verifies lineage, not bytes on a remote host.
    """
    try:
        exact = row['exact_profile']
        evidence = row['runtime_evidence']
        receipt = evidence['runtime_receipt']
        if set(receipt) != {'receipt_id','sha256','size_bytes','tokenizer','chat_templates','cache_policy',
                            'runtime_bundle_id','runtime_bundle','component_receipts'}:
            raise ValueError()
        bundle = identity.runtime_bundle(receipt['runtime_bundle'])
        bundle_id = identity.runtime_bundle_id(bundle)
        primary = next(c for c in bundle['components'] if c['role'] == 'primary')
        components = receipt['component_receipts']
        if (not isinstance(components, list) or len(components) != len(bundle['components']) or
                any(not isinstance(r, dict) or set(r) != {'relative_path','receipt_id'} or
                    r['relative_path'] != c['relative_path'] or not identity.sha(r['receipt_id'])
                    for r,c in zip(components,bundle['components']))): raise ValueError()
        if (receipt['runtime_bundle_id'] != bundle_id or exact['runtime_bundle_id'] != bundle_id or
                receipt['sha256'] != primary['sha256'] or exact['runtime_sha256'] != primary['sha256'] or
                type(receipt['size_bytes']) is not int or receipt['size_bytes'] != primary['size_bytes'] or
                evidence['resident_artifact_binding']['runtime_bundle_id'] != bundle_id or
                evidence['resident_artifact_binding']['runtime_sha256'] != primary['sha256'] or
                receipt['cache_policy'] != 'windows-deny-write-delete-bundle-pin-v1' or
                receipt['receipt_id'] != identity.digest({'algorithm':'pinned-runtime-bundle-receipt-v1',
                    'runtime_bundle_id':bundle_id,'component_receipts':components})):
            raise ValueError()
        return bundle_id
    except (ValueError, KeyError, TypeError, StopIteration):
        _unknown('complete consistent runtime bundle observation lineage required')


def _trusted_row(body):
    # Private transport-only constructor, after challenge + full-row MAC checks.
    row = copy.deepcopy(body['row'])
    if 'molding_observation' in row: _unknown('nested observation refused')
    observation = _Observation(source='authenticated_runtime_observation', observed_at=body['observed_at'],
                              exact_profile=copy.deepcopy(row.get('exact_profile')),
                              reference=identity.digest(body), node=body['node'],
                              inference_origin=row.get('inference_origin'))
    observation._mark = _MARK
    observation._row_hash = identity.digest(row)
    observation._bound_keys = tuple(row)
    observation._verified_monotonic = time.monotonic()
    row['molding_observation'] = observation
    return row


async def _read_json(url, *, headers, transport, timeout_s=None):
    # Total deadline covers DNS/connect/TLS, slow headers and trickled bodies;
    # per-read inactivity timeouts alone cannot establish a wall-clock bound.
    async with asyncio.timeout(READ_TIMEOUT_S if timeout_s is None else timeout_s):
        async with httpx.AsyncClient(transport=transport, timeout=2 if timeout_s is None else timeout_s, trust_env=False,
                                     follow_redirects=False, verify=True, headers={'Accept-Encoding':'identity'}) as client:
            async with client.stream('GET', url, headers=headers) as response:
                if response.status_code != 200: _unknown('observation HTTP status refused')
                if response.headers.get('content-encoding', 'identity').lower() != 'identity':
                    _unknown('compressed observation responses refused')
                data = bytearray()
                async for chunk in response.aiter_bytes(chunk_size=4096):
                    if len(data)+len(chunk) > MAX_BYTES: _unknown('observation response exceeded bounds')
                    data.extend(chunk)
        return identity.strict_json(data)


def _bounded_get(url, *, headers=None, transport=None, timeout_s=None):
    """Bounded bridge for existing synchronous Service/REINS observation APIs.

    At most four read-only requests exist globally; no unbounded queue/retries.
    Network cancellation runs on its own loop even while the caller's loop is
    executing the synchronous service seam. No model inference uses this pool.
    Only the remote ObservationClient supplies a timeout override; node probes
    retain their existing HTTPX 2s / total 3s / bridge 4s budgets.
    """
    if not _READ_SLOTS.acquire(blocking=False): _unknown('observation read capacity unavailable')
    def read(): return asyncio.run(_read_json(url,headers=headers,transport=transport,timeout_s=timeout_s))
    try: future = _READ_POOL.submit(read)
    except BaseException:
        _READ_SLOTS.release(); raise
    future.add_done_callback(lambda _: _READ_SLOTS.release())
    try: return future.result(timeout=(READ_TIMEOUT_S if timeout_s is None else timeout_s)+1)
    except TimeoutError: _unknown('observation total deadline exceeded')


class ObservationClient:
    """GET-only fixed TLS peer with dedicated HMAC key; no env/proxy/redirects.

    The key is provisioned out of band; never looked up from operator secrets.
    A MockTransport is the offline test seam, never a caller-supplied HTTP field.
    """
    def __init__(self, *, origin, node, audience, key_id, key, transport=None, now=utc_now):
        self.origin = _origin(origin)
        if not all(identity.text(v, 128) for v in (node, audience, key_id)): raise ValueError('peer binding')
        self.node, self.audience, self.key_id = node, audience, key_id
        self._key, self._transport, self.now = _key(key), transport, now

    def observe(self):
        request = {'schema_version':1, 'node':self.node, 'audience':self.audience, 'origin':self.origin,
                   'key_id':self.key_id, 'nonce':secrets.token_hex(32), 'requested_at':self.now()}
        encoded = identity.canonical(request)
        headers = {'X-Molding-Request':encoded, 'X-Molding-MAC':_mac(self._key, b'molding-request-v1\x00', request)}
        try:
            envelope = _bounded_get(self.origin + PATH, headers=headers, transport=self._transport,
                                    timeout_s=OBSERVATION_CLIENT_READ_TIMEOUT_S)
            if not isinstance(envelope, dict) or set(envelope) != {'body', 'mac'}: _unknown('observation envelope')
            body = envelope['body']
            if (not isinstance(body, dict) or set(body) != set(request) | {'observed_at', 'row'} or
                    any(identity.canonical(body.get(k)) != identity.canonical(v) for k,v in request.items()) or
                    not _fresh(body['observed_at'], self.now()) or not _fresh(request['requested_at'], self.now()) or
                    not identity.sha(envelope['mac']) or
                    not hmac.compare_digest(envelope['mac'], _mac(self._key, b'molding-response-v1\x00', body))):
                _unknown('observation authentication, challenge, binding or freshness failed')
            if not isinstance(body['row'], dict) or body['row'].get('node') != self.node:
                _unknown('observed node mismatch')
            _runtime_lineage(body['row'])
            return _trusted_row(body)
        except identity.IdentityError: raise
        except (httpx.HTTPError, ValueError, KeyError, TypeError, RecursionError, OverflowError):
            _unknown('observation unavailable or malformed')


class ObservationEndpoint:
    """Read-only node handler, not mounted by default. No key in any response."""
    def __init__(self, *, origin, node, audience, key_id, key, observer, now=utc_now):
        self.origin, self.node, self.audience, self.key_id = _origin(origin), node, audience, key_id
        self._key, self._observer, self.now = _key(key), observer, now
        self._sampling = threading.Lock()

    def respond(self, encoded, mac):
        try:
            if not isinstance(encoded, str) or len(encoded.encode('utf-8')) > 2048 or not identity.sha(mac):
                raise ValueError('request bound')
            request = identity.strict_json(encoded)
            if (not isinstance(request, dict) or set(request) != {'schema_version','node','audience','origin','key_id','nonce','requested_at'} or
                    type(request['schema_version']) is not int or request['schema_version'] != 1 or
                    any(request[k] != getattr(self, k) for k in ('node','audience','origin','key_id')) or
                    not isinstance(request['nonce'], str) or not re.fullmatch('[a-f0-9]{64}', request['nonce']) or
                    not _fresh_request(request['requested_at'], self.now()) or
                    not hmac.compare_digest(mac, _mac(self._key, b'molding-request-v1\x00', request))):
                raise ValueError('request authentication')
        except (ValueError, KeyError, TypeError, RecursionError):
            raise PermissionError('observation request authentication refused') from None
        if not self._sampling.acquire(blocking=False): _unknown('observation producer busy')
        try: row = self._observer.observe()
        finally: self._sampling.release()
        if row.get('node') != self.node: _unknown('node producer mismatch')
        _runtime_lineage(row)
        body = {**request, 'observed_at':self.now(), 'row':row}
        result = {'body':body, 'mac':_mac(self._key, b'molding-response-v1\x00', body)}
        identity.bounded(result, MAX_BYTES)
        return result

    def router(self):
        from fastapi import APIRouter, Request, HTTPException
        router = APIRouter()
        # Resolve the Request annotation when postponed annotations are enabled.
        globals()['Request'] = Request
        @router.get(PATH)
        def observation(request: Request):
            try:
                return self.respond(request.headers.get('X-Molding-Request'), request.headers.get('X-Molding-MAC'))
            except PermissionError: raise HTTPException(401, 'observation authentication required') from None
            except (ValueError, OSError, RuntimeError):
                raise HTTPException(503, 'resident observation incomplete/unknown') from None
        return router


SAFE_ARGUMENTS = {'--host','--port','--model','--alias','--n-gpu-layers','--ctx-size','--flash-attn',
                  '--fit','--reasoning','--threads','--threads-batch','--batch-size','--ubatch-size',
                  '--cache-type-k','--cache-type-v','--device','--main-gpu','--tensor-split','--parallel'}

# Default MSI/Golden vocabulary: valued SAFE_ARGUMENTS + boolean --jinja only.
DEFAULT_BOOL_ARGUMENTS = frozenset({'--jinja'})

# Named Desktop Unsloth llama.cpp launch vocabulary (exact flags only; no --spec-* wildcards).
# Prefer this profile over widening global SAFE_ARGUMENTS.
DESKTOP_UNSLOTH_BOOL_ARGUMENTS = frozenset({
    '--jinja', '--metrics', '--slots', '--kv-unified',
    '--no-context-shift', '--no-webui', '--no-mmproj',
})
DESKTOP_UNSLOTH_SPEC_ARGUMENTS = frozenset({
    '--spec-type', '--spec-draft-n-max',
})
DESKTOP_UNSLOTH_FLAG_ALIASES = {'-m': '--model', '-c': '--ctx-size'}
DESKTOP_UNSLOTH_VALUE_ARGUMENTS = frozenset(SAFE_ARGUMENTS) | DESKTOP_UNSLOTH_SPEC_ARGUMENTS

LAUNCH_VOCABULARIES = {
    'default': {
        'bool': DEFAULT_BOOL_ARGUMENTS,
        'value': frozenset(SAFE_ARGUMENTS),
        'aliases': {},
        'multi_alias': False,
    },
    'desktop_unsloth': {
        'bool': DESKTOP_UNSLOTH_BOOL_ARGUMENTS,
        'value': DESKTOP_UNSLOTH_VALUE_ARGUMENTS,
        'aliases': DESKTOP_UNSLOTH_FLAG_ALIASES,
        'multi_alias': True,
    },
}


def launch_vocabulary_for_node(node):
    """MSI keeps default SAFE_ARGUMENTS; Desktop uses named Unsloth vocabulary."""
    if node == 'DESKTOP':
        return 'desktop_unsloth'
    return 'default'


def alias_matches_identity(alias_arg, identity_alias, *, vocabulary='default'):
    """Exact alias equality, or Desktop Unsloth comma-list membership (no invented alias)."""
    if not isinstance(alias_arg, str) or not isinstance(identity_alias, str):
        return False
    if not identity.text(alias_arg, 4096) or not identity.text(identity_alias, 4096):
        return False
    if alias_arg == identity_alias:
        return True
    vocab = LAUNCH_VOCABULARIES.get(vocabulary) or {}
    if not vocab.get('multi_alias'):
        return False
    # Unsloth launcher uses comma-separated --alias without spaces.
    return identity_alias in alias_arg.split(',')


def launch_arguments(argv, *, vocabulary='default'):
    vocab = LAUNCH_VOCABULARIES.get(vocabulary)
    if vocab is None:
        _unknown('unknown launch vocabulary')
    if not isinstance(argv, list) or not 1 <= len(argv) <= 128 or not all(identity.text(v,4096) for v in argv):
        _unknown('bounded launch arguments required')
    bool_flags, value_flags, aliases = vocab['bool'], vocab['value'], vocab['aliases']
    result, index = {}, 0
    while index < len(argv):
        flag = argv[index]; index += 1
        canonical = aliases.get(flag, flag)
        if canonical in result: _unknown('duplicate launch argument')
        if flag in bool_flags or canonical in bool_flags:
            # Boolean flags are exact tokens; reject aliasing booleans through short forms.
            if flag not in bool_flags:
                _unknown('unsupported launch argument; secrets and lifecycle/router modes are refused')
            result[flag] = True
            continue
        if flag.startswith('--spec-') and canonical not in DESKTOP_UNSLOTH_SPEC_ARGUMENTS:
            # Exact speculative flags only (no --spec-* wildcards), even under desktop_unsloth.
            _unknown('unsupported launch argument; secrets and lifecycle/router modes are refused')
        if canonical not in value_flags:
            _unknown('unsupported launch argument; secrets and lifecycle/router modes are refused')
        if index == len(argv):
            _unknown('unsupported launch argument; secrets and lifecycle/router modes are refused')
        # Store under canonical identity keys (-m/--model, -c/--ctx-size).
        result[canonical] = argv[index]; index += 1
    for flag in ('--host','--port','--model','--alias','--ctx-size'):
        if flag not in result: _unknown('incomplete explicit launch identity')
    return result


class ResidentObserver:
    """Compose exact operator manifest + pinned bytes + fresh REINS/OS sample.

    probe.sample() is trusted node application code. All required facts must be
    supplied; the observer cannot infer ownership, residence or device from alias.
    """
    def __init__(self, *, model, deployment, model_receipt, runtime_receipt, probe, inference_origin, now=utc_now):
        self.model, self.deployment = identity.bounded(model), identity.bounded(deployment)
        identity.validate_exact(self.model, self.deployment, now())
        self._runtime_bundle = identity.require_runtime_bundle(self.deployment)
        if not isinstance(runtime_receipt, PinnedRuntimeBundle):
            _unknown('pinned runtime bundle receipt required for new observations')
        if self.model.get('tokenizer_fingerprint_algorithm') != 'gguf-tokenizer-kv-v1':
            _unknown('versioned tokenizer fingerprint required for new observations')
        if self.model['mmproj'] is not None: _unknown('first observer supports text-only single GGUF')
        # Path+argv cannot prove bytes mapped before pin preparation. Retain
        # an explicit operator attestation for the current resident PID/start.
        attestation = self.deployment['provenance'].get('resident_artifact_binding')
        fields = {'method','reference','observed_at','engine_pid','engine_started_at','model_sha256','runtime_sha256','runtime_bundle_id'}
        if (not isinstance(attestation,dict) or set(attestation) != fields or
                attestation['method'] != 'operator_verified_manifest' or not identity.text(attestation['reference']) or
                type(attestation['engine_pid']) is not int or attestation['engine_pid'] <= 0 or
                not identity.text(attestation['engine_started_at']) or
                attestation['model_sha256'] != self.model['artifact']['sha256'] or
                attestation['runtime_sha256'] != self.deployment['runtime_sha256'] or
                attestation['runtime_bundle_id'] != identity.runtime_bundle_id(self._runtime_bundle) or
                epoch(attestation['observed_at']) is None):
            _unknown('explicit operator binding of resident bytes to PID/start time required')
        # Boot validates the binding's structure and identity, not engine liveness.
        # A stopped engine or old binding must not prevent the REINS host starting.
        # observe() remains authoritative for freshness and live PID/start identity.
        self._resident_attestation = copy.deepcopy(attestation)
        self._model_receipt, self._runtime_receipt = model_receipt, runtime_receipt
        self._probe, self.inference_origin, self.now = probe, _origin(inference_origin, loopback=True), now
        launch_arguments(self.deployment['parameters'].get('argv'), vocabulary=launch_vocabulary_for_node(self.deployment.get('node')))

    def observe(self):
        model_file, runtime_file = self._model_receipt.check(), self._runtime_receipt.check()
        sample = identity.bounded(self._probe.sample(), MAX_BYTES)
        attestation = self._resident_attestation
        if (not _fresh(attestation['observed_at'], self.now(),3600) or
                any(identity.canonical(attestation[k]) != identity.canonical(sample.get(k)) for k in ('engine_pid','engine_started_at'))):
            _unknown('resident artifact attestation stale or bound to another process')
        m, p = self.model, self.deployment
        template = p['served_template']
        embedded = (model_file.get('chat_templates') or {})
        if (embedded.get('algorithm') != 'gguf-chat-template-utf8-v1' or
                (embedded.get('templates') or {}).get(template['key']) != template['sha256']):
            _unknown('selected served template is not proven by pinned GGUF bytes')
        if (model_file['sha256'] != m['artifact']['sha256'] or model_file['size_bytes'] != m['artifact']['size_bytes'] or
                runtime_file['sha256'] != p['runtime_sha256'] or
                runtime_file['runtime_bundle_id'] != identity.runtime_bundle_id(self._runtime_bundle) or
                runtime_file['runtime_bundle'] != self._runtime_bundle or
                identity.require_runtime_bundle(p) != self._runtime_bundle or
                (model_file.get('tokenizer') or {}).get('sha256') != m['tokenizer_sha256']):
            raise identity.IdentityError('ARTIFACT_HASH_MISMATCH', 'manifest and pinned artifact mismatch')
        if (not _fresh(sample.get('observed_at'), self.now()) or sample.get('node') != p['node'] or
                type(sample.get('engine_pid')) is not int or sample['engine_pid'] <= 0 or
                not identity.text(sample.get('engine_started_at')) or sample.get('owner') != 'REINS' or
                sample.get('ownership_verified') is not True or sample.get('listener_pid') != sample['engine_pid']):
            _unknown('fresh managed process and listener ownership evidence required')
        argv = sample.get('argv')
        vocabulary = launch_vocabulary_for_node(p.get('node'))
        args = launch_arguments(argv, vocabulary=vocabulary)
        if (os.path.normcase(os.path.abspath(sample.get('executable', ''))) != os.path.normcase(self._runtime_receipt.path) or
                not model_path_matches_receipt(args['--model'], self._model_receipt, node=p.get('node'))):
            _unknown('process artifact/runtime path mismatch')
        if (sample.get('inference_origin') != self.inference_origin or
                str(urlsplit(self.inference_origin).port or 443) != args['--port'] or
                not alias_matches_identity(args['--alias'], m['model_id'], vocabulary=vocabulary) or
                args['--ctx-size'] != str(p['context_tokens'])):
            _unknown('launch endpoint/alias/context mismatch')
        for key, expected in (('model_alias', m['model_id']), ('context_tokens',p['context_tokens']),
                              ('backend',p['backend']), ('device',p['device']), ('host_ram_bytes',p['host_ram_bytes']),
                              ('vram_bytes',p['vram_bytes']), ('parameters',p['parameters']),
                              ('chat_template_sha256',m['chat_template_sha256'])):
            if identity.canonical(sample.get(key)) != identity.canonical(expected):
                _unknown('runtime sample mismatch: ' + key)
        if identity.canonical(argv) != identity.canonical(p['parameters']['argv']): _unknown('launch argv mismatch')
        for flag in ('healthy','resident'):
            if sample.get(flag) is not True: _unknown('healthy resident engine required')
        for flag in ('busy','reserved','operator_stop'):
            if sample.get(flag) is not False: _unknown('workload/stop state unknown or unavailable')
        if (sample.get('unmanaged_pids') != [] or sample.get('protected_workloads') != [] or
                sample.get('desired_intent') != 'RUNNING'): _unknown('conflicting or unknown workload/intent')
        # Detect any path, receipt expiry, or process change across observation.
        if self._model_receipt.check() != model_file or self._runtime_receipt.check() != runtime_file:
            _unknown('artifact/runtime bundle receipt changed during observation')
        if not self._probe.same_process(sample): _unknown('process changed during observation')
        from node_reservation import configured_store
        reservation = configured_store().snapshot(p['node'])
        # The reservation authority read may block. Recheck every pin and the
        # process after it too, before publishing the observed lineage.
        if self._model_receipt.check() != model_file or self._runtime_receipt.check() != runtime_file:
            _unknown('artifact/runtime bundle receipt changed before publication')
        if not self._probe.same_process(sample): _unknown('process changed before publication')
        exact = identity.exact_profile(m,p)
        return {'node':p['node'], 'observed_model':m['model_id'], 'configured_model':m['model_id'],
                'exact_profile':exact, 'served_context':p['context_tokens'], 'resident':True,
                'process_healthy':True, 'state':'ONLINE', 'reins_engine_state':'READY',
                'inference_origin':self.inference_origin,
                'admission':{'observed_at':sample['observed_at'], 'fresh':True, 'owner':'REINS',
                             'managed_pid':sample['engine_pid'], 'engine_started_at':sample['engine_started_at'],
                             'pid_alive':True, 'backend_control':True, 'unmanaged_pids':[], 'busy':False,
                             'reserved':False, 'operator_stop':False, 'desired_intent':'RUNNING', 'protected_workloads':[]},
                'runtime_evidence':{'observed_at':sample['observed_at'], 'node_reservation':reservation, 'model_receipt':model_file,
                                    'runtime_receipt':runtime_file, 'runtime_build':p['runtime_version'],
                                    'build_source':'operator_verified_manifest_bound_to_runtime_bundle_v1',
                                    'manifest_reference':p['provenance']['reference'],
                                    'resident_artifact_binding':attestation,
                                    'engine_pid':sample['engine_pid'], 'engine_started_at':sample['engine_started_at'],
                                    'ownership_basis':sample.get('ownership_basis'),
                                    'listener_pid':sample['listener_pid'], 'parameters':p['parameters'], 'device':p['device'],
                                    'hardware_reference':sample.get('hardware_reference'),
                                    'hardware_method':sample.get('hardware_method'),
                                    'hardware_observed_at':sample.get('hardware_observed_at')}}
