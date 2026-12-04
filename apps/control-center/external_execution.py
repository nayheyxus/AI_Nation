"""R0.3 acquisition bridge. Provider boundaries verify; product scopes acquire."""
import math
import time
from contextlib import ExitStack, contextmanager
import threading
from functools import wraps
from pathlib import Path
import sys
from urllib.parse import urlsplit

POLICY = 'DEFAULT_STOPPED_CHAT_VERIFIED'


def context():
    cc = Path(__file__).resolve().parent / 'control-center'
    if str(cc) not in sys.path:
        sys.path.insert(0, str(cc))
    import cc_config
    from adapters import intelligence_admission
    if Path(cc_config.__file__).resolve() != cc / 'cc_config.py':
        raise RuntimeError('EXTERNAL_CONTEXT_IDENTITY_MISMATCH')
    return cc_config, intelligence_admission


def canonical(worker):
    """Caller flags cannot remove the canonical external classification."""
    import coordinator
    profiles = list(coordinator.WORKERS) + [coordinator.X1_LOCAL]
    external = [p for p in profiles if p.get('external_admission') == POLICY]
    for profile in external:
        target, expected = urlsplit(str(worker.get('base') or '')), urlsplit(profile['base'])
        same_origin = (target.scheme, target.hostname, target.port) == (expected.scheme, expected.hostname, expected.port)
        if str(worker.get('id') or '').upper() == profile['id'] or same_origin:
            if (worker.get('id') != profile['id'] or str(worker.get('base') or '').rstrip('/') != profile['base'].rstrip('/')
                    or str(worker.get('model') or '').casefold() != profile['model'].casefold()
                    or (worker.get('reservation_nodes') and worker['reservation_nodes'] != [profile['id']])):
                raise RuntimeError('EXTERNAL_PROFILE_BINDING_MISMATCH')
            return profile
    if worker.get('external_admission') not in (None, 'DISABLED'):
        raise RuntimeError('UNREVIEWED_EXTERNAL_PROFILE')
    return None


def external_node(node):
    import coordinator
    return next((p for p in coordinator.WORKERS if p['id'] == node
                 and p.get('external_admission') == POLICY), None)


def fresh_row(worker, capability='general', required_context=None):
    cfg, admission = context()
    from adapters import auto_route, health, warm_selection
    record = health.probe_one(worker['id'])
    if record is None:
        raise RuntimeError('EXTERNAL_NODE_UNAVAILABLE')
    rows = warm_selection.candidates(auto_route.availability_snapshot([record]), capability,
            override=worker['id'], required_context=required_context)
    if not rows:
        raise RuntimeError('EXTERNAL_ADMISSION_REJECTED')
    return rows[0]


QUEUE_POLL_S = 0.25


def _queue_budget(profile):
    """Bounded queueing only for single-slot status-only external engines."""
    if profile.get('fleet_admission') != 'REINS_STATUS_ONLY' or profile.get('max_concurrency') != 1:
        return 0.0
    value = profile.get('queue_wait_s', 0)
    if not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
        return 0.0
    return float(min(value, 240))


@contextmanager
def scope(worker, *, capability='general', required_context=None):
    profile = canonical(worker)
    if profile is None:
        yield
        return
    cfg, admission = context()
    queue_s = _queue_budget(profile)
    if not queue_s:
        with _acquire(worker, profile, admission, capability, required_context, 0.0, None) as _:
            yield
        return
    deadline = time.monotonic() + queue_s
    lock = _acquire_locks.setdefault(profile['id'], threading.Lock())
    if not lock.acquire(timeout=max(0.0, deadline - time.monotonic())):
        raise RuntimeError('BUSY: EXTERNAL_QUEUE_WAIT_EXHAUSTED')
    try:
        stack = _acquire(worker, profile, admission, capability, required_context, queue_s, deadline)
    finally:
        lock.release()
    with stack:
        yield


_acquire_locks = {}
PROBE_ATTEMPTS = 3


def _acquire(worker, profile, admission, capability, required_context, queue_s, deadline):
    stack = ExitStack()
    probe_failures = 0
    while True:
        if queue_s:
            while admission.lease_held(profile['id']):
                if time.monotonic() >= deadline:
                    raise RuntimeError('BUSY: EXTERNAL_QUEUE_WAIT_EXHAUSTED')
                time.sleep(QUEUE_POLL_S)
        try:
            row = fresh_row(worker, capability, required_context)
        except RuntimeError:
            probe_failures += 1
            if not queue_s or probe_failures >= PROBE_ATTEMPTS or time.monotonic() >= deadline:
                raise
            time.sleep(QUEUE_POLL_S * 2)
            continue
        checked_at = row.get('chat_probe_checked_at')
        now = time.time()
        if (type(checked_at) not in (int, float) or not math.isfinite(checked_at)
                or not 0 <= now - checked_at <= 30):
            raise RuntimeError('EXTERNAL_CHAT_PROOF_EXPIRED_AT_EXECUTION')
        canonical(worker)
        try:
            stack.enter_context(admission.lease(row))
        except RuntimeError as exc:
            if queue_s and str(exc).startswith(('BUSY', 'RESERVED')) and time.monotonic() < deadline:
                time.sleep(QUEUE_POLL_S)
                continue
            raise
        return stack


def require_external_admission_lease(function):
    """Early fail-fast freshness gate for external workers.

    Runs when the decorated provider call is invoked, before the inner
    reservation/policy guards and before any model network bytes. It reduces
    wasted authority work but is NOT the authoritative provider-send guarantee:
    blocking reservation/Claim.dispatch work still runs after it. The
    authoritative check is require_transport_freshness(), executed immediately
    before the actual transport statement.
    """
    @wraps(function)
    def wrapped(worker, *args, **kwargs):
        if canonical(worker) is not None:
            _, admission = context()
            if not admission.lease_owned_by_current_context(worker['id']):
                raise RuntimeError('EXTERNAL_ADMISSION_LEASE_REQUIRED')
            checked_at = admission.current_lease_proof(worker['id'])
            now = time.time()
            if (type(checked_at) not in (int, float) or not math.isfinite(checked_at)
                    or not 0 <= now - checked_at <= 30):
                raise RuntimeError('EXTERNAL_CHAT_PROOF_EXPIRED_AT_DISPATCH')
        return function(worker, *args, **kwargs)
    return wrapped


def require_transport_freshness(worker) -> None:
    """Authoritative final freshness guarantee at true transport entry.

    MUST be called from the provider function body immediately before the
    network-send statement (coordinator.chat's _http call, and
    coordinator.query_worker_stream's urlopen call), AFTER every blocking
    lease/reservation/policy/Claim.dispatch step has completed. The proof is
    read from the SAME node/lease/token/thread binding granted at lease time;
    a missing, foreign, future, non-finite or >30 s proof refuses here, before
    any provider byte is sent. No observation anchor is consulted and no
    refresh/retry loop is hidden at this seam.
    """
    if canonical(worker) is None:
        return
    _, admission = context()
    checked_at = admission.current_lease_proof(worker['id'])
    now = time.time()
    if (type(checked_at) not in (int, float) or not math.isfinite(checked_at)
            or not 0 <= now - checked_at <= 30):
        raise RuntimeError('EXTERNAL_CHAT_PROOF_EXPIRED_AT_TRANSPORT')


def prohibit_training_external(worker):
    try:
        external = canonical(worker) is not None
    except RuntimeError:
        external = True
    if external:
        raise RuntimeError('EXTERNAL_PROFILE_UNSUPPORTED_IN_TRAINING_EVAL_R03')
