"""I2-P: evidence-specific admission, never lifecycle or fleet authority."""
import threading
import time
from contextvars import ContextVar
from contextlib import contextmanager
from datetime import datetime, timezone

STATES = ('AVAILABLE', 'BUSY', 'RESERVED', 'OPERATOR_STOPPED', 'UNMANAGED',
          'OWNERSHIP_UNKNOWN', 'UNHEALTHY', 'OFFLINE', 'STOPPED', 'CONFLICTING_WORKLOAD')
_lock = threading.RLock()
_leases = {}
_lease_proof = {}  # node -> (lease token, chat_probe_checked_at) for external dispatch freshness
_lease_context = ContextVar('intelligence_admission_lease', default=None)


def lease_owned_by_current_context(node):
    with _lock:
        token = _lease_context.get()
        return (token is not None and _leases.get(node) is token
                and token[1] == threading.get_ident())


def lease_held(node):
    """True while any in-process task holds this node's one-slot lease."""
    with _lock:
        return node in _leases


def current_lease_proof(node):
    """The chat-proof timestamp stored with THIS context's lease, or None.

    Only the exact lease token owned by the current thread is returned, so a
    final pre-dispatch freshness gate can re-check wall-clock age immediately
    before the provider call without trusting an older observation anchor.
    """
    with _lock:
        token = _lease_context.get()
        record = _lease_proof.get(node)
        if (token is not None and record is not None and record[0] is token
                and token[1] == threading.get_ident()):
            return record[1]
    return None


def chat_operating_schema(node):
    """CC R0.1: chat admission opts into the REINS operating-modes /desired (schema 3).

    Status-only external profiles have no /desired and keep their existing
    REINS status-evidence path (require_fleet refuses them with the opt-in)."""
    from companion_admission import _status_only_profile
    return _status_only_profile(node) is None


# IR1 2026-11-26 (t1607u): request-scoped /desired reuse, one bounded retry for a
# transient settings-read failure, and the actual exclusion reason recorded.
# Scope = ONE model-selection decision (selection_decision()). Nothing is persisted or
# shared across requests/threads (ContextVar, discarded when the decision ends). A
# detected lifecycle transition or generation/identity change on the node's row
# forces a fresh read. Dispatch-time checks (lease(), external_scope) run outside
# any decision and therefore always read fresh, exactly as before.
_decision = ContextVar('intelligence_admission_selection_decision', default=None)
# companion_admission classifies DESIRED_TIMEOUT and DESIRED_READ_FAILED as
# DESIRED_UNAVAILABLE; that transient transport class is the only one retried.
DESIRED_RETRY_CODES = frozenset({'DESIRED_UNAVAILABLE'})
DESIRED_RETRY_DELAY_S = 0.25
_TRANSITION_ENGINE_STATES = frozenset({'STARTING', 'STOPPING', 'LOADING', 'UNLOADING',
                                       'SWITCHING', 'RESTARTING'})


@contextmanager
def selection_decision():
    """One model-selection decision; yields its record (reads, rejections)."""
    record = {'memo': {}, 'fingerprints': {}, 'rejected': [], 'reads': []}
    token = _decision.set(record)
    try:
        yield record
    finally:
        _decision.reset(token)


def note_rejection(node, check, reason):
    """Record why a candidate node was excluded (no-op outside a decision)."""
    record = _decision.get()
    if record is None:
        return
    entry = {'node': node, 'check': str(check), 'reason': str(reason)[:500]}
    if entry not in record['rejected']:
        record['rejected'].append(entry)


def rejections(record, node=None):
    return [dict(r) for r in ((record or {}).get('rejected') or []) if node is None or r['node'] == node]


def rejection_text(record, node=None):
    # Same 'NODE=STATE (reason)' shape as the admission verdicts it replaces.
    return '; '.join(f"{r['node']}={r['check']} ({r['reason']})" for r in rejections(record, node))


def _row_fingerprint(row):
    o = row.get('admission') if isinstance(row.get('admission'), dict) else {}
    d = o.get('desired_engine') if isinstance(o.get('desired_engine'), dict) else {}
    op = o.get('operating') if isinstance(o.get('operating'), dict) else {}
    return repr((row.get('node'), row.get('reins_engine_state'), row.get('state'), row.get('engine'),
                 row.get('observed_model'), row.get('loaded_model'), o.get('desired_intent'),
                 o.get('desired_set_by'), o.get('desired_declaration'), o.get('operator_stop'),
                 op.get('observed_mode'), op.get('transition_state'), op.get('generation'),
                 d.get('intent'), d.get('generation'), d.get('declaration_generation')))


def _row_in_transition(row):
    o = row.get('admission') if isinstance(row.get('admission'), dict) else {}
    op = o.get('operating') if isinstance(o.get('operating'), dict) else {}
    return (row.get('reins_engine_state') in _TRANSITION_ENGINE_STATES
            or op.get('transition_state') not in (None, 'IDLE'))


def _note_row(row):
    """Decision scope only: a changed fingerprint or a transition drops reuse for the node."""
    record = _decision.get()
    if record is None or not isinstance(row, dict) or row.get('node') is None:
        return
    node, fp = row.get('node'), _row_fingerprint(row)
    prior = record['fingerprints'].get(node)
    if _row_in_transition(row):
        record['memo'].pop(node, None)
        record['fingerprints'][node] = None  # never reuse while transitioning
        return
    if prior is not None and prior != fp:
        record['memo'].pop(node, None)
    record['fingerprints'][node] = fp


def _desired_code(node):
    record = _decision.get()
    entry = (record or {}).get('memo', {}).get(node)
    return entry['code'] if entry else None


def chat_fleet_projection(node):
    """Policy projection for chat: the existing authenticated, authority-bound reader
    (fleet_evidence_result with allow_operating_schema) and the existing projector.
    Same node binding, service ids, reservation authority and policy validation as
    require_fleet(..., allow_operating_schema=True); legacy callers are unchanged.
    IR1: inside selection_decision() the result is read once (one bounded retry for a
    transient read failure) and reused for that decision only."""
    from companion_admission import fleet_evidence_result, fleet_projection
    import companion_control_policy as CCP
    if not chat_operating_schema(node):
        return fleet_projection(node)
    record = _decision.get()
    if record is not None:
        entry = record['memo'].get(node)
        if entry is not None:
            return dict(entry['projection'])
    attempts = 2 if record is not None else 1
    for attempt in range(1, attempts + 1):
        evidence, code = fleet_evidence_result(node, allow_operating_schema=True)
        if record is not None:
            record['reads'].append({'node': node, 'attempt': attempt, 'code': code})
        if code not in DESIRED_RETRY_CODES or attempt == attempts:
            break
        time.sleep(DESIRED_RETRY_DELAY_S)
    projection = CCP.project_desired_document(evidence['document'], expected_node_id=node,
        required_service_ids=('rpc', 'engine'), load_error=evidence['load_error'])
    if record is not None and record['fingerprints'].get(node, '') is not None:
        record['memo'][node] = {'projection': dict(projection), 'code': code}
    return projection


def require_chat_fleet(node, row=None):
    """Chat-scoped require_fleet: raises PolicyAdmissionError exactly as require_fleet does.
    IR1: inside a decision, a projection already read for this node is reused (same
    projector, same admission_allowed / deny_admission_reason); otherwise unchanged."""
    from companion_admission import require_fleet
    if chat_operating_schema(node):
        if row is not None:
            _note_row(row)
        record = _decision.get()
        entry = record['memo'].get(node) if record is not None else None
        if entry is not None:
            import companion_control_policy as CCP
            projection = dict(entry['projection'])
            if not CCP.admission_allowed(projection):
                code = entry.get('code')
                raise CCP.PolicyAdmissionError(CCP.deny_admission_reason(projection)
                                               + (f' [desired evidence: {code}]' if code else ''), projection)
            return projection
        return require_fleet(node, allow_operating_schema=True)
    return require_fleet(node)


def _utc(value):
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.strip())
    except (TypeError, ValueError, OverflowError):
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(timezone.utc)


def _ownership_observation_trusted(admission, now=None):
    """True when this REINS ownership observation is fresh.

    observed_at is the /engine/status stamp. A forced fleet probe also carries
    observation_completed_at, this node's own last_checked. The 30s window is
    then that stamp to that completion, so a slower sibling cannot age the
    candidate out after its own probe finished. A completion that precedes the
    status stamp is not an anchor. A missing anchor, a cache, or an injected
    row keeps the wall-clock age of observed_at. fresh is required either way.
    A future stamp fails closed. The window is not widened and is not invented.
    """
    if admission.get('fresh') is not True:
        return False
    now = now or datetime.now(timezone.utc)
    status = _utc(admission.get('observed_at'))
    if status is None or (status - now).total_seconds() > 1e-3:
        return False
    raw_completed = admission.get('observation_completed_at')
    completed = _utc(raw_completed) if raw_completed is not None else None
    if raw_completed is not None and completed is None:
        return False
    if completed is not None:
        if (completed - now).total_seconds() > 1e-3:
            return False
        span = (completed - status).total_seconds()
        if span > 30:
            return False
        if span >= 0:
            return True
    age = (now - status).total_seconds()
    return 0 <= age <= 30


def describe(row):
    from companion_admission import _status_only_profile
    import companion_control_policy as CCP
    if _status_only_profile(row.get('node')) is not None:
        # t1325u: a status-only external engine has no /desired control policy to
        # project; describe_external -> require_fleet enforces its REINS status
        # evidence instead (fail closed on any mismatch).
        return describe_external(row)
    _note_row(row)
    projection = chat_fleet_projection(row.get('node'))
    if not CCP.admission_allowed(projection):
        code = _desired_code(row.get('node'))
        return {'state': 'CONTROL_POLICY_DENIED', 'reason': CCP.deny_admission_reason(projection)
                + (f' [desired evidence: {code}]' if code else ''), 'evidence': projection}
    from external_execution import external_node
    if external_node(row.get('node')) is not None:
        return describe_external(row)
    o = row.get('admission') or {}
    evidence = {**o, 'engine_state': row.get('reins_engine_state'),
                'inference_state': row.get('state'), 'resident': row.get('resident'),
                'process_healthy': row.get('process_healthy')}
    def result(state, reason): return {'state': state, 'reason': reason, 'evidence': evidence}
    # Explicit STOP stays a veto even when observations later become stale.
    if o.get('operator_stop') is True:
        return result('OPERATOR_STOPPED', 'REINS Next explicitly records operator STOP')
    if row.get('reins_engine_state') == 'STOPPED':
        return result('STOPPED', 'Stopped engine observed')
    if o.get('desired_intent') == 'STOPPED' and not undeclared_default_stop(o, row) \
            and not explicit_inkling_authorized(o, row):
        return result('STOPPED', 'Stopped intent observed; operator attribution is not established')
    if row.get('state') == 'OFFLINE': return result('OFFLINE', 'Inference health transport unavailable')
    if not _ownership_observation_trusted(o):
        return result('OWNERSHIP_UNKNOWN', 'No fresh trusted ownership observation')
    if o.get('owner') in ('Training', 'Studio', 'FreeToken', 'distributed_superbrain'):
        return result('CONFLICTING_WORKLOAD', 'Existing status identifies a protected/other workload')
    if o.get('unmanaged_pids'):
        return result('UNMANAGED', 'Observed unmanaged process IDs; no admission authority over them')
    if o.get('reserved') is True: return result('RESERVED', 'Existing status reports reservation')
    if o.get('busy') is True: return result('BUSY', o.get('busy_reason') or 'REINS reports busy')
    if row.get('state') in ('DEGRADED', 'LOADING') or row.get('reins_engine_state') in ('ERROR', 'STARTING', 'LOADING'):
        return result('UNHEALTHY', 'Engine is unhealthy or not ready')
    if not row.get('process_healthy'):
        return result('OWNERSHIP_UNKNOWN', 'Engine/ownership status could not be established; no positive unhealthy observation')
    if o.get('owner') != 'REINS':
        return result('OWNERSHIP_UNKNOWN', 'Managed live-process ownership is not established')
    desired_http = o.get('desired_status_http');desired = o.get('desired_engine')
    if desired_http not in (None, 404) and (desired_http != 200 or not isinstance(desired, dict) or desired.get('intent') not in ('RUNNING', 'STOPPED')):
        return result('OWNERSHIP_UNKNOWN', 'Desired-state authority is unreachable or malformed')
    if o.get('busy') is not False:
        return result('OWNERSHIP_UNKNOWN', 'Busy state is unknown; missing does not mean free')
    if not row.get('resident'):
        return result('UNHEALTHY', 'Loaded model residence is not established')
    from node_reservation import require_available, ReservationBlocked
    try: require_available(row.get('node'))
    except ReservationBlocked as exc:
        return result('RESERVED',str(exc))
    with _lock:
        if row['node'] in _leases: return result('BUSY', 'Another in-process task holds the one-slot lease')
    return result('AVAILABLE', 'Fresh owned warm process; REINS explicitly reports busy=false')


def explicit_inkling_authorized(o, row):
    """True only for a READY Inkling whose STOPPED intent is a residency projection.

    An explicit /engine/start of desktop-inkling-2-mini-sq-10 stops the 8081
    worker and leaves that residency UNLOADED. Inkling serves its own port and
    does not rewrite the record. REINS then projects engine intent STOPPED
    (intent_of) over a stored declaration that is still the operator's RUNNING.

    t1670u: that stored RUNNING is proven structurally, never by the reason text.
    REINS reports stopped_by_operator = (stored intent == STOPPED and set_by ==
    OPERATOR), and its only intents are RUNNING and STOPPED. So an OPERATOR,
    DECLARED declaration with stopped_by_operator false and a projected STOPPED
    means the operator's stored intent is RUNNING. The reason string ("explicit
    NORMAL", "operator pressed START in the Control Center", or any other) is
    neither required nor sufficient.

    The exemption is this shape only: verified Inkling identity, REINS READY,
    operator_stop false, DECLARED OPERATOR, projected STOPPED with
    stopped_by_operator false, operating desired_mode NORMAL (a PAUSE also
    projects STOPPED and stays a veto), observed_mode DEGRADED with an IDLE
    transition, and REINS' own adoption profile is this exact Inkling profile.
    A live switch, a missing field, a wrong model, a PAUSE and a real operator
    STOP all remain vetoes. Later ownership, freshness, busy, reservation and
    lease gates still apply.
    """
    engine = o.get('desired_engine')
    operating = o.get('operating')
    forward = row.get('inkling_forward') if isinstance(row.get('inkling_forward'), dict) else {}
    if o.get('operator_stop') is not False or row.get('reins_engine_state') != 'READY':
        return False
    if o.get('desired_set_by') != 'OPERATOR' or o.get('desired_declaration') != 'DECLARED':
        return False
    if not isinstance(engine, dict) or engine.get('stopped_by_operator') is not False \
            or engine.get('set_by') != 'OPERATOR' or engine.get('declaration_state') != 'DECLARED' \
            or engine.get('intent') != 'STOPPED':
        return False
    if not isinstance(operating, dict) or operating.get('desired_mode') != 'NORMAL' \
            or operating.get('observed_mode') != 'DEGRADED' \
            or operating.get('transition_state') != 'IDLE':
        return False
    if operating.get('adoption_profile') != 'desktop-inkling-2-mini-sq-10':
        return False
    if row.get('engine') != 'inkling' or forward.get('verified') is not True:
        return False
    if row.get('loaded_model') != 'desktop-inkling-2-mini-sq-10':
        return False
    if row.get('observed_model') != 'inkling-2-mini-sq-10':
        return False
    return True


def undeclared_default_stop(o, row):
    """True only for REINS Next's never-declared default ("never switched on").

    REINS Next reports engine intent STOPPED/DEFAULT/UNDECLARED on a node whose
    desired state was never declared, including while REINS itself runs an owned
    engine started through its lifecycle (/engine/start, e.g. the Desktop model
    selector). That is absence of a declaration, not a stop. It is admissible
    only with positive evidence: literal DEFAULT + UNDECLARED, no operator stop,
    engine READY, and operating mode (when reported) NORMAL with an IDLE
    transition. Every remaining ownership/freshness/busy gate still applies.
    """
    if o.get('desired_set_by') != 'DEFAULT' or o.get('desired_declaration') != 'UNDECLARED':
        return False
    if o.get('operator_stop') is not False or row.get('reins_engine_state') != 'READY':
        return False
    operating = o.get('operating')
    if operating is not None:
        if not isinstance(operating, dict) or operating.get('observed_mode') != 'NORMAL' \
                or operating.get('transition_state') not in (None, 'IDLE'):
            return False
    return True


def assess(row):
    verdict = describe(row)
    if verdict['state'] not in ('AVAILABLE', 'SELECTABLE'):
        note_rejection(row.get('node'), verdict['state'], verdict.get('reason'))
    return verdict['state']


@contextmanager
def lease(row):
    token = (object(), threading.get_ident())
    with _lock:
        decision = describe(row)
        if decision['state'] not in ('AVAILABLE', 'SELECTABLE'): raise RuntimeError(decision['state'] + ': ' + decision['reason'])
        _leases[row['node']] = token
        _lease_proof[row['node']] = (token, row.get('chat_probe_checked_at'))
    context = _lease_context.set(token)
    try: yield
    finally:
        _lease_context.reset(context)
        with _lock:
            if _leases.get(row['node']) is token:
                del _leases[row['node']]
                _lease_proof.pop(row['node'], None)


def describe_external(row):
    from companion_admission import require_fleet
    try:
        require_fleet(row.get('node'))
    except RuntimeError as exc:
        return {'state': 'CONTROL_POLICY_DENIED', 'reason': str(exc), 'evidence': {}}
    # Exact evidence allowlist: EXO engine/PID/ownership/busy/reserved are absent.
    import math
    import time
    from external_execution import POLICY, context, external_node
    from adapters import desired_generation_memory as memory
    profile = external_node(row.get('node'))
    cfg, _ = context()
    node = next((n for n in cfg.node_definitions() if n['id'] == row.get('node')), {})
    def result(state, reason):
        return {'state': state, 'reason': reason, 'evidence': {
            'liveness_basis': 'FRESH_IDENTITY_BOUND_CHAT_PROBE',
            'idleness_basis': 'LOCAL_LEASE_PLUS_RA_EXECUTION_CLAIM',
            'ownership_basis': 'EXTERNAL_ROUTING_PERMISSION_ONLY'}}
    if node.get('external_admission') != POLICY or node.get('enabled') is not True:
        return result('STOPPED', 'EXTERNAL_POLICY_DISABLED')
    if profile.get('fleet_admission') != 'REINS_STATUS_ONLY':
        # Status-only external engines (t1325u) have no /desired document; their
        # authenticated REINS status evidence was already required by require_fleet above.
        try:
            memory.observe(row.get('desired_observation') or {}, node['id'], node['reins_url'])
            engine = row['desired_observation']['body']['services']['engine']
            if (engine['intent'], engine['set_by'], engine['declaration_state']) != ('STOPPED', 'DEFAULT', 'UNDECLARED'):
                return result('STOPPED', 'EXPLICIT_DESIRED_DECLARATION')
        except (RuntimeError, OSError, ValueError, KeyError, TypeError) as exc:
            return result('STOPPED', str(exc))
    timestamp = row.get('chat_probe_checked_at')
    # Freshness is anchored to THIS row's own observation time (its probe
    # completion), not to wall-clock re-assessment time. The fleet snapshot is
    # serialized over all nodes: a healthy candidate that was freshly
    # chat-proven at its own observation must not expire merely because a slow
    # unrelated node (e.g. offline DESKTOP) consumed time before the candidate
    # was re-assessed. The 30 s guarantee is preserved at observation time;
    # rows without a usable observation anchor keep the strict wall-clock check
    # (no freshness bypass).
    now = time.time()
    observed_at = now
    anchor_unsafe = False
    last_checked = row.get('last_checked')
    if isinstance(last_checked, str) and last_checked.strip():
        try:
            observed_at = datetime.fromisoformat(last_checked).timestamp()
        except (TypeError, ValueError):
            observed_at = now                      # malformed -> strict wall-clock
        except (OSError, OverflowError):
            anchor_unsafe = True                   # extreme date -> fail closed
    # Future timestamps can never grant freshness: a future proof, or a future
    # observation anchor (even with a valid relative delta), is refused exactly
    # as the pristine wall-clock check refused future proofs. An anchor that
    # cannot be converted safely (e.g. year 0001 on Windows) is also refused.
    # The anchor is rebuilt from an ISO-8601 string (microsecond precision), so
    # a sub-millisecond positive rounding is tolerated for the anchor only; the
    # raw proof timestamp has no such round-trip and stays strictly compared.
    anchor_future_epsilon = 1e-3
    if (type(timestamp) not in (int, float) or not math.isfinite(timestamp)
            or timestamp > now
            or observed_at - now > anchor_future_epsilon
            or anchor_unsafe
            or not 0 <= observed_at - timestamp <= 30):
        return result('UNHEALTHY', 'CHAT_PROOF_EXPIRED')
    model = profile['model'].casefold()
    if (row.get('state') != 'ONLINE' or row.get('chat_probe_ok') is not True
            or type(row.get('http_status')) is not int or not 200 <= row['http_status'] < 300
            or row.get('chat_probe_endpoint') != profile['base']
            or any(str(row.get(k) or '').casefold() != model for k in
                   ('configured_model', 'chat_probe_requested_model', 'chat_probe_served_model'))):
        return result('UNHEALTHY', 'CHAT_PROOF_IDENTITY_MISMATCH')
    with _lock:
        if node['id'] in _leases:
            return result('BUSY', 'LOCAL_LEASE_CONFLICT')
    return result('SELECTABLE', 'Fresh external routing evidence; execution authorities still required')
