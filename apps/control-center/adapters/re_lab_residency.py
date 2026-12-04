"""RE Lab demand client; REINS remains the only worker lifecycle authority."""
from contextlib import contextmanager
from contextvars import ContextVar
import math
import time

from adapters import reins, auto_route, warm_selection

_budget = ContextVar('re_lab_request_deadline', default=None)
_selection = ContextVar('re_lab_residency_selection', default=None)


def remaining(reserve=0):
    from adapters.re_lab_case import Refusal
    deadline = _budget.get()
    left = deadline - time.time() if deadline is not None else 600
    if left <= reserve:
        raise Refusal('MODEL_TIMEOUT', 504)
    return left - reserve


@contextmanager
def request_budget(request):
    from adapters.re_lab_case import Refusal
    deadline = request.get('deadline_at')
    if type(deadline) not in (int, float) or not math.isfinite(deadline) or deadline > time.time()+600:
        raise Refusal('MODULE_UNAVAILABLE', 503)
    token = _budget.set(deadline)
    try:
        remaining()
        yield
    finally:
        _budget.reset(token)


def selected():
    return _selection.get()


class AnalystResidency:
    def call(self, node, route, body=None):
        from adapters.re_lab_case import Refusal
        base = reins.reins_url_for(node)
        if not base:
            raise Refusal('MODEL_UNAVAILABLE', 503)
        timeout = min(360 if route == 'acquire' else 15, remaining())
        status, data = reins._call(base+'/residency'+('/'+route if route else ''),
                                  method='POST' if body is not None else 'GET', body=body, timeout=timeout)
        if status != 200 or not isinstance(data, dict):
            code = data.get('code') if isinstance(data, dict) else None
            raise Refusal(code if code in {'NODE_PAUSED','ANALYST_UNAVAILABLE','RESIDENCY_OUTCOME_UNKNOWN'} else
                          'MODEL_TIMEOUT' if status == 0 and remaining() < 1 else 'MODEL_UNAVAILABLE', 503)
        return data

    def snapshot(self, node=None):
        # Managed incarnation/served-context proof from REINS, bounded by the
        # request deadline. Reuse curator selection without unrelated fleet or
        # external-worker probes during a cold-load request.
        from external_execution import external_node
        rows = []
        for candidate in warm_selection.NODE_TIEBREAK:
            if external_node(candidate) is not None or node and candidate != node or not reins.reins_url_for(candidate):
                continue
            worker = auto_route.worker_profile(candidate)
            if not worker:
                continue
            try:
                state = self.call(candidate, '')
            except Exception:
                continue
            resident = (state.get('state') in {'READY','WORKING','KEEPING_WARM'}
                        and bool(state.get('worker_identity')))
            rows.append({'node': candidate, 'observed_model': state.get('served_model'),
                'configured_model': worker.get('model'), 'served_context': state.get('served_context'),
                'resident': resident, 'process_healthy': resident,
                'profile_id': state.get('profile_id'), 'profile_revision': state.get('profile_revision')})
        remaining()
        return rows

    def choose(self, request, mode, node):
        from adapters.re_lab_case import Refusal
        capability = warm_selection.ROUTE_CAPABILITY[mode]
        exclusions = [request['challenge']['primary_analyst']['node']] if request.get('challenge') else []
        required = request['packet']['budget']['conservative_required_context_tokens']
        from external_execution import external_node
        external = [candidate for candidate in warm_selection.NODE_TIEBREAK
                    if (not node or node == candidate) and external_node(candidate) is not None]
        external_rows = []
        if external:
            standing = auto_route.availability_snapshot(force=True, node_ids=[node] if node else None)
            remaining()
            existing = warm_selection.candidates(standing, capability, override=node,
                exclusions=exclusions, required_context=required)
            if existing and external_node(existing[0]['node']) is not None:
                return {**existing[0], 'external_borrow': True}
            external_rows = [row for row in standing if row['node'] in external]
        snapshot = self.snapshot(node) + external_rows
        warm = warm_selection.candidates(snapshot, capability, override=node, exclusions=exclusions, required_context=required)
        # External warm services keep the existing borrower/inference admission.
        # No native profile, managed ownership, start or stop is invented.
        if warm and external_node(warm[0]['node']) is not None:
            return {**warm[0], 'external_borrow': True}
        order = list(dict.fromkeys([r['node'] for r in warm] + list(warm_selection.NODE_TIEBREAK)))
        choices, paused = [], False
        for candidate in order:
            if candidate in exclusions or node and candidate != node:
                continue
            worker = auto_route.worker_profile(candidate)
            if not worker or not reins.reins_url_for(candidate):
                continue
            try:
                catalog = self.call(candidate, 'profiles')
            except Refusal:
                continue
            paused = paused or catalog.get('reason') == 'NODE_PAUSED'
            for profile in catalog.get('profiles', []):
                if (profile.get('allowed') is not True or type(profile.get('context')) is not int
                        or profile['context'] < required or not isinstance(profile.get('served_model'), str)
                        or profile['served_model'].casefold() != str(worker.get('model','')).casefold()
                        or capability not in warm_selection.CAPABILITIES.get(profile['served_model'].casefold(), ())):
                    continue
                choices.append({'node': candidate, **profile, 'generation': catalog['generation']})
        if not choices:
            raise Refusal('NODE_PAUSED' if paused else 'MODEL_UNAVAILABLE', 503)
        return choices[0]

    @contextmanager
    def demand(self, request, mode, node):
        from adapters.re_lab_case import Refusal
        choice = self.choose(request, mode, node)
        if choice.get('external_borrow'):
            token = _selection.set(choice)
            try:
                yield choice  # Existing external scope owns each inference lease.
            finally:
                _selection.reset(token)
            return
        demand_id = 'relab_' + request['request_id']
        body = {'demand_id': demand_id, 'consumer': 're_lab', 'case_id': request['investigation_id'],
                'request_id': request['request_id'], 'profile_id': choice['profile_id'],
                'profile_revision': choice['profile_revision'], 'expected_generation': choice['generation'],
                'deadline_at': request['deadline_at'],
                'required_context': request['packet']['budget']['conservative_required_context_tokens']}
        state = self.call(choice['node'], 'acquire', body)
        if state.get('state') != 'WORKING' or not state.get('worker_identity'):
            raise Refusal('ANALYST_UNAVAILABLE', 503)
        token = _selection.set(choice)
        try:
            yield choice
        finally:
            _selection.reset(token)
            # Finish changes only durable demand/grace. It never directly stops
            # a process. A lost finish remains bounded by the persisted deadline.
            try:
                self.call(choice['node'], 'finish', {'demand_id': demand_id})
            except Refusal:
                pass

    def close_case(self, case_id):
        result = {}
        for node in warm_selection.NODE_TIEBREAK:
            if reins.reins_url_for(node):
                try:
                    result[node] = self.call(node, 'close-case', {'consumer':'re_lab','case_id':case_id})
                except Exception:
                    result[node] = {'state':'UNKNOWN','reason':'DEMAND_CLOSE_UNCONFIRMED'}
        return result

    def status(self, case_id):
        # Observation only: opening a case/polling never creates/renews demand.
        rows = []
        for node in warm_selection.NODE_TIEBREAK:
            if not reins.reins_url_for(node):
                continue
            try:
                data = self.call(node, '')
                rows.append({k:data.get(k) for k in ('node','state','reason','profile_id','profile_revision',
                                                    'owned_start','operator_retained','grace_expiry','served_model','served_context')})
            except Exception:
                rows.append({'node':node,'state':'UNKNOWN'})
        return {'schema':1,'investigation_id':case_id,'nodes':rows,'keep_warm_seconds':300}
