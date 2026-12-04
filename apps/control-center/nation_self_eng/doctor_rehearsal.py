"""Known-playbook Doctor recovery rehearsal using in-memory process/listener facts.

There is deliberately no real process, socket, reservation or lifecycle adapter.
"""
from __future__ import annotations

import copy
import hashlib
import json

from nation_self_eng.doctor import diagnose
from nation_self_eng.isolate import allocate
from nation_self_eng.paths import admit_source_path

KNOWN_GOOD = 'control-center/docs/DOCTOR-RPC-KNOWN-GOOD-R0.json'


def load_known_good(source_root):
    rel, path = admit_source_path(KNOWN_GOOD, source_root)
    raw = path.read_bytes()
    value = json.loads(raw)
    if value.get('evidence_kind') != 'synthetic_reviewed_fixture':
        raise ValueError('R0 only supports the synthetic rehearsal fixture')
    return value, {'path': rel, 'sha256': hashlib.sha256(raw).hexdigest(),
                   'record_id': value['record_id'], 'evidence_kind': value['evidence_kind']}


def repair_plan(snapshot, known_good, source_ref):
    report = diagnose(snapshot)
    node_id = known_good['node_id']
    node = report['fleet'].get(node_id)
    finding = next((f for f in report['findings'] if f['owner'] == node_id
                    and f['code'] == 'RPC_MISSING_ONLY'), None)
    if not finding or not node or not node['worker_healthy']:
        raise ValueError('requires healthy independent worker and RPC_MISSING_ONLY')
    if known_good.get('evidence_kind') != 'synthetic_reviewed_fixture':
        raise ValueError('unreviewed_known_good')
    rpc = known_good['rpc']
    observed_port = (node['rpc'].get('sidecar_listener') or {}).get('port')
    if (rpc.get('image') != 'ggml-rpc-server.exe' or rpc.get('port') != observed_port
            or not isinstance(rpc.get('artifact_sha256'), str) or len(rpc['artifact_sha256']) != 64):
        raise ValueError('known_good_does_not_match_incident')
    worker = node['engine']
    return {'contract': 'AI_NATION_DOCTOR_RECOVERY_R0', 'kind': 'REPAIR_EXISTING_RPC_ONLY',
        'simulation_only': True, 'apply': False, 'node_id': node_id,
        'doctor_finding': finding, 'known_good': copy.deepcopy(known_good), 'sources': [source_ref],
        'protected_worker': {'pid': worker['pid'], 'served_model': worker['served_model'],
                             'listener': copy.deepcopy(worker['listener']), 'inference_ok': True},
        'preconditions': ['Independent worker still generates with unchanged PID/identity.',
                          'Declared RPC port is vacant or owned by the exact reviewed sidecar.',
                          'Real artifact/ownership must be revalidated before any later HUMAN GO.'],
        'steps': ['Restore only the exact reviewed ggml-rpc-server sidecar.',
                  'Prove the declared listener belongs to the newly launched sidecar.',
                  'Read-only re-probe of the Superbrain mind only if an already-held session is expected.',
                  'Verify independent worker PID, identity, listener and generation remain unchanged.'],
        'post_repair_verification': ['RPC artifact and launched-process identity match reviewed evidence.',
            'RPC listener port ' + str(rpc['port']) + ' is owned by the launched sidecar.',
            'Expected held-session placement includes this node, or explicitly NOT_APPLICABLE.',
            'Independent worker generation and policy remain unchanged.'],
        'rollback': 'Stop only the sidecar PID created by this attempt, after ownership validation.',
        'forbidden_actions': ['restart_worker', 'change_desired', 'acquire_lease', 'engage_superbrain'],
        'remaining_risks': ['Synthetic known-good artifact is not production binary identity.',
                            'Fake success is not proof that a real sidecar will start or join a held session.']}


class FakeRpcHost:
    """All state is in memory. No OS calls are exposed."""
    def __init__(self, worker, *, port_collision=False, start_fails=False,
                 listener_fails=False, mind_visible=True):
        self.worker = copy.deepcopy(worker)
        self.port_collision = port_collision
        self.start_fails, self.listener_fails = start_fails, listener_fails
        self.mind_visible = mind_visible
        self.created = {}
        self.events = []

    def simulate_start(self, rpc):
        if self.port_collision:
            raise ValueError('RPC_PORT_OWNED_BY_OTHER_PROCESS')
        if self.start_fails:
            raise ValueError('RPC_START_FAILED')
        pid = self.worker['pid'] + 100000
        self.created[pid] = copy.deepcopy(rpc)
        self.events.append({'action': 'simulate_start_rpc', 'pid': pid})
        return pid

    def simulate_listener(self, pid, port):
        return not self.listener_fails and self.created.get(pid, {}).get('port') == port

    def simulate_stop_created(self, pid):
        if pid == self.worker['pid'] or pid not in self.created:
            raise ValueError('ROLLBACK_OWNERSHIP_NOT_PROVEN')
        del self.created[pid]
        self.events.append({'action': 'simulate_stop_owned_rpc', 'pid': pid})


def rehearse(plan, fake=None):
    fake = fake or FakeRpcHost(plan['protected_worker'])
    if type(fake) is not FakeRpcHost:
        raise TypeError('only in-memory FakeRpcHost is supported')
    before = copy.deepcopy(fake.worker)
    if before != plan['protected_worker'] or not plan.get('simulation_only'):
        raise ValueError('protected_worker_precondition_changed')
    pid = None
    result = {'simulation_only': True, 'forward_verified': False, 'rollback_verified': False,
              'error': None, 'post_checks': {}}
    try:
        rpc = plan['known_good']['rpc']
        pid = fake.simulate_start(rpc)
        listener = fake.simulate_listener(pid, rpc['port'])
        expected = plan['known_good']['session_expected']
        mind = fake.mind_visible if expected else 'NOT_APPLICABLE'
        result['post_checks'] = {'owned_rpc_listener': listener,
            'superbrain_mind': mind, 'protected_worker_unchanged': fake.worker == before}
        if not listener or (expected and mind is not True) or fake.worker != before:
            raise ValueError('POST_REPAIR_VERIFICATION_FAILED')
        result['forward_verified'] = True
    except ValueError as exc:
        result['error'] = str(exc)
    finally:
        if pid is not None:
            fake.simulate_stop_created(pid)
        result['rollback_verified'] = not fake.created and fake.worker == before
        result['events'] = copy.deepcopy(fake.events)
        result['worker_after'] = copy.deepcopy(fake.worker)
    return result


def recovery_candidate(snapshot, *, source_root):
    known_good, ref = load_known_good(source_root)
    plan = repair_plan(snapshot, known_good, ref)
    result = rehearse(plan)
    packet = {'title': 'DOCTOR RPC RECOVERY REHEARSAL R0', 'plan': plan, 'rehearsal': result,
              'status': 'SIMULATED_RECOVERY_CANDIDATE' if result['forward_verified'] else 'FAILED_REHEARSAL',
              'independent_review': None, 'human_go': None, 'live_repair_performed': False}
    iso = allocate()
    body = json.dumps(packet, indent=2, sort_keys=True) + '\n'
    iso.write_text('RECOVERY-CANDIDATE.json', body)
    iso.write_text('RECOVERY-CANDIDATE.sha256', hashlib.sha256(
        (iso.root/'RECOVERY-CANDIDATE.json').read_bytes()).hexdigest()+'\n')
    return packet, iso
