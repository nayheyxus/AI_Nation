"""Private local integration API; bounded provider subprocess, no model/runtime.

Original uploaded bytes and normal exports remain immutable and unchanged.
The explicit Gaiia view derives a separate Snapshot v1 projection.
"""
from __future__ import annotations

import copy
import ipaddress
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from fastapi import Depends, HTTPException, Request

from adapters.replicant_r0 import REPO, parse_snapshot
from adapters.replicant_r0 import date

STATES = {'UNBOUND', 'BOUND', 'BINDING_STALE', 'BRIDGE_UNAVAILABLE', 'TAB_NOT_CONNECTED',
          'READ_REFUSED', 'READ_DEGRADED', 'READ_AVAILABLE'}
REASONS = {'EXPLICIT_BINDING_REQUIRED', 'REVOKED', 'STALE', 'ENVIRONMENT_UNAVAILABLE', 'TRUST_INPUT_CHANGED',
           'LOCAL_BINDING_VALIDATED', 'OPERATOR_CONFIRMED_EXACT_ACCOUNT', 'AMBIGUOUS', 'NO_EXACT_MATCH',
           'TAB_NOT_CONNECTED', 'BRIDGE_UNAVAILABLE', 'INVALID_RESULT', 'LOOKUP_EXPIRED_OR_INVALID',
           'ORIGIN_OR_TENANT_REFUSED', 'PROVIDER_REFUSED', 'TENANT_CHANGED', 'FACT_FRESHNESS_UNAVAILABLE',
           'PRIVATE_SEAM_UNAVAILABLE', 'OPERATION_REFUSED', 'ACCOUNT_CONFIRMED', 'AUTHORITY_REFUSED',
           'ACCOUNT_IDENTITY_MISMATCH', 'BINDING_INTEGRITY_REFUSED', 'GLOBAL_SEARCH_NOT_READY',
           'CONNECTED_TAB_FOREGROUND_FAILED'}
EVENTS = {'GAIIA_BINDING_CREATED', 'GAIIA_BINDING_STALE', 'GAIIA_BINDING_REVOKED',
          'GAIIA_READ_STARTED', 'GAIIA_READ_SUCCEEDED', 'GAIIA_READ_REFUSED'}
EVENT_REASONS = REASONS | {'FIXED_ACCOUNT_READS', 'OPERATOR_REVOKED', 'READ_AVAILABLE', 'READ_DEGRADED'}


def _safe_work_orders(raw):
    if not isinstance(raw, list):
        return None
    rows = []
    for row in raw[:100]:
        if not isinstance(row, dict):
            continue
        work_type = row.get('work_type')
        status = row.get('status')
        if not isinstance(work_type, str) or not isinstance(status, str):
            continue
        work_type = ' '.join(work_type.split())
        status = ' '.join(status.split())
        if (not work_type or len(work_type) > 120 or len(status) > 120
                or any(ord(ch) < 32 for ch in work_type + status)):
            continue
        rows.append({'work_type': work_type, 'status': status})
    return rows


def safe_result(raw):
    if not isinstance(raw, dict) or raw.get('state') not in STATES or raw.get('reason') not in REASONS:
        return {'state': 'BRIDGE_UNAVAILABLE', 'reason': 'PRIVATE_SEAM_UNAVAILABLE', 'events': []}
    out = {'state': raw['state'], 'reason': raw['reason'], 'events': []}
    facts = raw.get('facts')
    if isinstance(facts, dict) and raw['state'] in {'READ_AVAILABLE', 'READ_DEGRADED'}:
        out['facts'] = {'autopay': facts.get('autopay') if facts.get('autopay') in {'ON', 'OFF'} else 'UNKNOWN',
                        'recovery': facts.get('recovery') if facts.get('recovery') in {'ARRANGED', 'COMPLETED', 'NOT_ARRANGED'} else 'UNKNOWN'}
        orders = _safe_work_orders(facts.get('work_orders')) if 'work_orders' in facts else None
        if orders is not None:
            out['facts']['work_orders'] = orders
        if facts.get('work_orders_truncated') is True or (
                isinstance(facts.get('work_orders'), list) and len(facts.get('work_orders')) > 100):
            out['facts']['work_orders_truncated'] = True
        if facts.get('work_orders_more_pages') is True:
            out['facts']['work_orders_more_pages'] = True
        if (facts.get('work_orders_complete') is True and orders is not None
                and len(orders) == len(facts['work_orders'])
                and all(facts.get(k) is None or facts.get(k) is False for k in ('work_orders_truncated', 'work_orders_more_pages'))
                and not out['facts'].get('work_orders_truncated') and not out['facts'].get('work_orders_more_pages')):
            out['facts']['work_orders_complete'] = True
    at = raw.get('observed_at')
    if isinstance(at, str):
        try:
            date(at)
            out['observed_at'] = at
        except ValueError:
            pass
    if 'observed_at' not in out:
        out.pop('facts', None)
    # No current provider establishes fact as-of. Never accept a supplied timestamp.
    out['source_as_of'] = None
    if isinstance(raw.get('observation'), dict):
        out['observation'] = safe_result(raw['observation'])
    for event in raw.get('events', []) if isinstance(raw.get('events'), list) else []:
        if isinstance(event, dict) and event.get('kind') in EVENTS and event.get('reason') in EVENT_REASONS:
            try:
                date(event.get('at'))
                out['events'].append({'kind': event['kind'], 'reason': event['reason'], 'at': event['at']})
            except ValueError:
                pass
    return out


class PrivateSeam:
    def __init__(self, store, runner=None):
        self.store = store
        self.runner = runner or subprocess.run

    def call(self, operation, loaded, item_id, payload=None):
        self.store.item(loaded, item_id)
        scope = {'batch_id': loaded['metadata']['batch_id'], 'work_item_id': item_id,
                 'snapshot_digest': loaded['metadata']['digest']}
        body = {'operation': operation, 'scope': scope, **(payload or {})}
        root = self.store.path().parent / 'gaiia-private'
        config = Path(os.environ.get('REPLICANT_GAIIA_CONFIG', str(REPO / 'runs/billing-private/site.json')))
        if not config.is_absolute():
            return safe_result(None)
        try:
            from adapters import tool_runtime
            authority_path = str(tool_runtime.config_path().resolve())
            env = {k: v for k, v in os.environ.items() if k.upper() in
                   {'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATH', 'LOCALAPPDATA', 'USERPROFILE'}}
            env['CC_MCP_CONFIG_PATH'] = authority_path
            # D3: discovery must use the parent's effective trusted state root.
            import cc_config
            env['CC_RUNS_DIR'] = str(cc_config.RUNS_DIR.resolve())
            proc = self.runner([sys.executable, str(REPO / 'bridges/billing/replicant_binding.py'), str(root), str(config)],
                              input=json.dumps(body), text=True, encoding='utf-8', capture_output=True,
                              timeout=120, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
                              # Keep the private process away from model/API config and secrets.
                              env=env)
            raw = json.loads(proc.stdout) if proc.returncode == 0 and len(proc.stdout) < 32768 else None
            result = safe_result(raw)
        except Exception:
            result = safe_result(None)
        with self.store.connection() as conn:
            for event in result['events']:
                conn.execute('INSERT INTO events(event_type,at,batch_id,item_id,metadata) VALUES(?,?,?,?,?)',
                             (event['kind'], event['at'], scope['batch_id'], item_id,
                              json.dumps({'status': result['state'], 'reason': event['reason']})))
        return result


def normalize_snapshot(loaded, observations):
    """Pure GaiiaBrowserWorkSource projection. No clock, IO or identity guessing.

    Account autopay is the sole established attribute. All service, work-order,
    equipment and unmapped checks stay unavailable. Even known autopay is UNKNOWN
    in the comparator because no underlying fact as-of is supplied by the provider.
    """
    doc = copy.deepcopy(loaded['snapshot'])
    used = {n['source_id'] for w in doc['work_items'] for n in w['notes']}
    original_ids = {s['source_id'] for s in doc['sources']}
    source_id = 'gaiia-account-observation'
    while source_id in original_ids:
        source_id += '-x'
    doc['sources'] = [copy.deepcopy(s) for s in doc['sources'] if s['source_id'] in used]
    if len(used) == 100:
        # Fully allocated v1 source table: reuse an explicitly unavailable source.
        for s in doc['sources']:
            s.update(available=False, as_of=None)
        source_id = doc['sources'][0]['source_id']
    else:
        doc['sources'].append({'source_id': source_id, 'label': 'Gaiia account observation; fact freshness unavailable',
                               'kind': 'gaiia_account', 'as_of': None, 'available': False, 'writes': False})
    for item in doc['work_items']:
        observation = observations.get(item['work_item_id'], {})
        if observation.get('state') == 'BOUND':
            observation = observation.get('observation', {})
        auto = observation.get('facts', {}).get('autopay', 'UNKNOWN')
        item['actual'] = []
        for check in item['checks']:
            supported = (check['attribute'] == 'autopay' and check['action'] in {'ADD', 'CHANGE', 'NO_CHANGE'}
                         and check['expected'] in {'on', 'off', 'ON', 'OFF'})
            display = (('Account autopay observed ' + auto + '; fact freshness unavailable') if auto in {'ON', 'OFF'}
                       else 'Account autopay unavailable; no trusted account observation') if supported else 'Account read does not prove this check'
            item['actual'].append({'attribute': check['attribute'], 'status': 'UNAVAILABLE',
                                   'value': None, 'display': display, 'source_id': source_id})
        # Requested work and original notes remain unchanged, including provenance.
    parse_snapshot(json.dumps(doc).encode())
    return doc


class GaiiaBrowserWorkSource:
    def __init__(self, store, seam=None):
        self.store = store
        self.seam = seam or PrivateSeam(store)

    def project(self, loaded):
        observations = {w['work_item_id']: self.seam.call('status', loaded, w['work_item_id']) for w in loaded['snapshot']['work_items']}
        result = copy.deepcopy(loaded)
        result['snapshot'] = normalize_snapshot(loaded, observations)
        result['gaiia'] = observations
        return result


def is_private_client(request: Request):
    """Socket peer only. Forwarded headers are not a local operator."""
    host = request.client.host if request.client else ''
    try:
        return host == 'testclient' or ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def private_client(request: Request):
    """D4: the existing private-seam guard, shared by alternate projections."""
    if not is_private_client(request):
        raise HTTPException(403, 'Private integration requires a local operator')


def install_routes(router, store, seam=None):
    seam = seam or PrivateSeam(store)
    worksource = GaiiaBrowserWorkSource(store, seam)

    def load(batch_id, item_id=None):
        with store.connection() as conn:
            loaded = store.batch(conn, batch_id)
            if item_id is not None:
                store.item(loaded, item_id)
            return loaded

    async def private_body(request):
        raw = bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw) > 1024:
                raise HTTPException(413, 'Private binding request too large')
        try:
            from adapters.replicant_r0 import pairs
            data = json.loads(raw, object_pairs_hook=pairs)
            if (not isinstance(data, dict) or set(data) != {'account', 'tenant', 'confirmed'}
                    or data['confirmed'] is not True or not isinstance(data['account'], str)
                    or not re.fullmatch(r'[0-9]{1,20}', data['account']) or not isinstance(data['tenant'], str)
                    or not re.fullmatch(r'[a-z0-9-]{1,120}', data['tenant'])):
                raise ValueError()
            return data
        except Exception:
            # Hand-parse so framework validation never echoes private input.
            raise HTTPException(422, 'Private binding request refused') from None

    base = '/batches/{batch_id}/items/{item_id}/gaiia'

    @router.get(base + '/binding', dependencies=[Depends(private_client)])
    def status(batch_id: str, item_id: str):
        return seam.call('status', load(batch_id, item_id), item_id)

    @router.post(base + '/binding', dependencies=[Depends(private_client)])
    async def create(batch_id: str, item_id: str, request: Request):
        return seam.call('create', load(batch_id, item_id), item_id, await private_body(request))

    @router.delete(base + '/binding', dependencies=[Depends(private_client)])
    def revoke(batch_id: str, item_id: str):
        return seam.call('revoke', load(batch_id, item_id), item_id)

    @router.post(base + '/read', dependencies=[Depends(private_client)])
    def read(batch_id: str, item_id: str):
        return seam.call('read', load(batch_id, item_id), item_id)

    @router.get('/batches/{batch_id}/gaiia', dependencies=[Depends(private_client)])
    def view(batch_id: str):
        return worksource.project(load(batch_id))

    return worksource
