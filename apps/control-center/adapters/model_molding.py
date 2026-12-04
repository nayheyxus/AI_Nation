"""Model Molding authority, lineage and projections. EVALUATED != ADMITTED.

No lifecycle, transport, downloads, task-outcome ingestion or model tools.
All externally exposed writes require a server-authenticated Operator.
"""
from __future__ import annotations

import copy
from dataclasses import dataclass
import uuid
import threading
from contextlib import contextmanager

from adapters.evidence_contracts import epoch, identifier, utc_now
from adapters import molding_identity as identity, molding_packs as packs, molding_gauntlet as gauntlet
from adapters.molding_store import Ledger, CorruptLedger, validate_events
from adapters import molding_validation as validation
from adapters.molding_preflight import preflight


@dataclass(frozen=True)
class Operator:
    principal: str
    role: str
    credential_id: str


def require_operator(operator):
    if (not isinstance(operator, Operator) or operator.role not in ('AI_NATION_LEAD','MODEL_LAB_OPERATOR')
            or not identity.text(operator.principal, 80) or not identity.text(operator.credential_id, 128)):
        raise PermissionError('designated authenticated Model Lab operator required')
    return {'principal':operator.principal, 'role':operator.role, 'credential_id':operator.credential_id}


def new_id(prefix):
    return prefix+'_'+uuid.uuid4().hex


def reason_text(reason):
    if not identity.text(reason, 2000): raise ValueError('an explicit reason is required')
    return reason.strip()


def project(events):
    """Rebuild current views without overwriting history; fail closed on corruption."""
    validate_events(events)
    state = {'candidates':{}, 'runs':{}, 'molds':{}, 'apex':{}, 'decisions':[], 'sequence':len(events)}
    try:
        unique = set()
        for event in events:
            kind, obj, seq = event['kind'], copy.deepcopy(event['payload']), event['seq']
            validation.record(event,state)
            if kind in ('candidate','run','mold','decision','apex'):
                if event['entity'] in unique: raise ValueError('duplicate record identity')
                unique.add(event['entity'])
            if kind == 'recovery':
                following = events[seq] if seq < len(events) else None
                if (following is None or following['kind']!='run_end' or following['entity']!=event['entity'] or
                        following['payload'].get('state')!='INTERRUPTED'):
                    raise ValueError('partial recovery transaction')
            if kind == 'candidate':
                if obj['schema_version'] != 1: raise ValueError('candidate schema')
                cid = obj['candidate_id']
                if cid in state['candidates'] or obj['model_identity_id'] != identity.model_identity_id(obj['model']) or obj['deployment_profile_id'] != identity.deployment_profile_id(obj['deployment']):
                    raise ValueError('candidate identity')
                state['candidates'][cid] = {**obj,'state':'INVENTORIED','revision':seq,'history':[seq], 'preflight':None}
                continue
            if kind == 'apex':
                state['apex'][obj['capability']] = {**obj, 'revision':seq}
                continue
            if kind == 'recovery': continue
            candidate = state['candidates'][obj['candidate_id']]
            if kind == 'preflight':
                if candidate['state'] not in ('INVENTORIED','PREFLIGHT_BLOCKED','READY_FOR_GAUNTLET','EVALUATED','EVALUATION_FAILED','EVALUATION_INTERRUPTED','HOLD','REJECTED','DECISION_PENDING','ADMITTED'):
                    raise ValueError('preflight state')
                candidate['preflight'] = obj
                # Refreshing compatibility does not undo an operator decision.
                if candidate['state'] not in ('ADMITTED','HOLD','REJECTED','DECISION_PENDING'):
                    candidate['state'] = obj['result']['state']
            elif kind == 'run':
                if obj['schema_version'] != 1: raise ValueError('run schema')
                if obj['run_id'] in state['runs']: raise ValueError('duplicate execution')
                if not validation.same(obj['exact_profile'],identity.validate_exact(candidate['model'], candidate['deployment'], obj['started_at'])): raise ValueError('run identity')
                if (obj['deployment_profile_id'] != candidate['deployment_profile_id'] or
                    obj['model_identity_id'] != candidate['model_identity_id'] or
                    obj['pack_hash'] != packs.pack_hash(obj['pack']) or
                    obj['pack_id'] != obj['pack']['pack_id'] or obj['pack_version'] != obj['pack']['version']): raise ValueError('pack/profile lineage')
                state['runs'][obj['run_id']] = {**obj,'cases':[], 'state':'EVALUATING', 'aggregate':None,'ended_at':None}
                candidate['state'] = 'EVALUATING'
            elif kind == 'case':
                run = state['runs'][obj['run_id']]
                if run['state'] != 'EVALUATING' or run['candidate_id'] != candidate['candidate_id'] or obj['index'] != len(run['cases']): raise ValueError('case state/order')
                gauntlet.validate_case(run['pack'], obj['result'], obj['index'])
                run['cases'].append(obj['result'])
            elif kind == 'run_end':
                run = state['runs'][obj['run_id']]
                if run['state'] != 'EVALUATING' or run['candidate_id'] != candidate['candidate_id']: raise ValueError('run already ended')
                aggregate = gauntlet.aggregate(run['pack'], run['cases'])
                if not validation.same(aggregate,obj['aggregate']): raise ValueError('aggregate mismatch')
                if (obj['state'] not in ('COMPLETE','FAILED','INTERRUPTED') or
                        (obj['state']=='COMPLETE' and not aggregate['complete']) or
                        (obj['state']=='FAILED' and aggregate['complete'])): raise ValueError('run completion')
                run.update({k:obj[k] for k in ('state','aggregate','ended_at')})
                candidate['state'] = {'COMPLETE':'EVALUATED','FAILED':'EVALUATION_FAILED','INTERRUPTED':'EVALUATION_INTERRUPTED'}[obj['state']]
                candidate['last_evaluation'] = {'run_id':run['run_id'],'state':candidate['state'],
                                               'failures':aggregate['failures'],'ended_at':obj['ended_at']}
            elif kind == 'mold':
                if obj['schema_version'] != 1: raise ValueError('Mold schema')
                if obj['mold_id'] in state['molds'] or obj['deployment_profile_id'] != candidate['deployment_profile_id']: raise ValueError('mold identity')
                for rid in obj['evidence_run_ids']:
                    if state['runs'][rid]['candidate_id'] != candidate['candidate_id']: raise ValueError('mold evidence lineage')
                state['molds'][obj['mold_id']] = {**obj, 'acceptance':None, 'status':'RECOMMENDED', 'superseded_by':None, 'latest_decision':None}
                candidate['state'] = 'DECISION_PENDING'
            elif kind == 'decision':
                mold = state['molds'][obj['mold_id']]
                if mold['candidate_id'] != candidate['candidate_id']: raise ValueError('decision lineage')
                if obj['decision'] == 'ADMIT':
                    if mold['acceptance'] is not None: raise ValueError('accepted mold is immutable')
                    mold['acceptance'] = obj
                    mold['status'] = 'ACCEPTED'
                    if mold['supersedes']:
                        old = state['molds'][mold['supersedes']]
                        if old['candidate_id'] != candidate['candidate_id'] or old['status'] != 'ACCEPTED': raise ValueError('supersession lineage')
                        old['superseded_by'] = mold['mold_id']
                    candidate['state'] = 'ADMITTED'
                elif obj['decision'] in ('HOLD','REJECT'):
                    candidate['state'] = 'HOLD' if obj['decision']=='HOLD' else 'REJECTED'
                else: raise ValueError('decision vocabulary')
                mold['latest_decision'] = obj
                state['decisions'].append(obj)
            else: raise ValueError('event kind')
            candidate['revision'] = seq
            candidate['history'].append(seq)
        for candidate in state['candidates'].values():
            molds = [m for m in state['molds'].values() if m['candidate_id']==candidate['candidate_id']]
            candidate['historical_acceptances'] = [m['mold_id'] for m in molds if m['acceptance'] is not None]
            latest = molds[-1] if molds else None
            candidate['current_recommendation'] = None if latest is None else {
                'mold_id':latest['mold_id'],'recommendation':latest['recommendation'],'latest_decision':latest['latest_decision']}
            candidate['pending_decision'] = None if latest is None or latest['latest_decision'] is not None else {
                'mold_id':latest['mold_id'],'state':'REPLACEMENT_PENDING' if latest['supersedes'] else 'REVIEW_PENDING'}
            for mold in molds:
                reason = governance_block(candidate,mold)
                mold['eligibility'] = {'state':'INELIGIBLE' if reason else 'CONDITIONAL',
                                       'reason':reason or 'fresh evidence, admission and exact resident identity required'}
        return state
    except (KeyError, TypeError, ValueError, AttributeError, IndexError, RecursionError, OverflowError) as exc:
        raise CorruptLedger('Model Molding semantic lineage invalid') from exc


def governance_block(candidate, mold):
    if mold['acceptance'] is None: return 'NO_OPERATOR_ACCEPTANCE'
    if mold['superseded_by']: return 'SUPERSEDED'
    if candidate.get('pending_decision'): return 'REPLACEMENT_REVIEW_PENDING' if candidate['pending_decision']['state']=='REPLACEMENT_PENDING' else 'OPERATOR_REVIEW_PENDING'
    if candidate['state']!='ADMITTED':
        return {'HOLD':'OPERATOR_HOLD','REJECTED':'OPERATOR_REJECT','DECISION_PENDING':'OPERATOR_REVIEW_PENDING'}.get(candidate['state'],candidate['state'])
    return None


class Service:
    def __init__(self, ledger, *, now=utc_now, driver=None):
        self.ledger, self.now, self.driver = ledger, now, driver
        self._execution_lock, self._executing = threading.Lock(), set()

    @contextmanager
    def claim_execution(self, run_id, driver):
        with self._execution_lock:
            if driver is not self.driver or getattr(driver, 'execution_enabled', False) is not True:
                raise gauntlet.AdmissionBlocked('installed enabled driver required')
            if run_id in self._executing: raise gauntlet.AdmissionBlocked('run execution already active')
            self._executing.add(run_id)
        try: yield
        finally:
            with self._execution_lock: self._executing.discard(run_id)

    def snapshot(self):
        state = project(self.ledger.read())
        for mold in state['molds'].values():
            if mold['eligibility']['state']=='CONDITIONAL':
                try: self._accepted_runs(state,state['candidates'][mold['candidate_id']],mold['evidence_run_ids'])
                except ValueError as exc:
                    mold['eligibility'] = {'state':'INELIGIBLE','reason':str(exc)}
        return state

    def candidate(self, candidate_id):
        identifier(candidate_id)
        result = self.snapshot()['candidates'].get(candidate_id)
        if result is None: raise LookupError('candidate not found')
        return result

    def run(self, run_id):
        identifier(run_id)
        result = self.snapshot()['runs'].get(run_id)
        if result is None: raise LookupError('Gauntlet run not found')
        return result

    def mold(self, mold_id):
        identifier(mold_id)
        result = self.snapshot()['molds'].get(mold_id)
        if result is None: raise LookupError('Mold not found')
        return result

    @staticmethod
    def _candidate(state, cid, revision=None):
        if cid not in state['candidates']: raise LookupError('candidate not found')
        candidate = state['candidates'][cid]
        if revision is not None and candidate['revision'] != revision: raise ValueError('candidate changed; reload before writing')
        return candidate

    def inventory(self, model, deployment, operator, reason):
        actor = require_operator(operator)
        model, deployment = identity.bounded(model), identity.bounded(deployment)
        if not isinstance(model, dict) or not isinstance(deployment, dict): raise ValueError('identity objects required')
        for manifest in (model, deployment):
            if isinstance(manifest.get('provenance'), dict) and manifest['provenance'].get('method') == 'authenticated_runtime_observation':
                raise ValueError('inventory accepts operator-verified manifests; an uploaded authenticated-observation label is not transport proof')
        # An incomplete candidate is useful inventory, but never evaluable.
        gaps = identity.model_gaps(model, self.now()) + identity.deployment_gaps(deployment, model, self.now())
        cid = new_id('candidate')
        record = {'schema_version':1,'candidate_id':cid,'model':model,'deployment':deployment,
                  'model_identity_id':identity.model_identity_id(model),'deployment_profile_id':identity.deployment_profile_id(deployment),
                  'identity_gaps':gaps,'operator':actor,'at':self.now(),'reason':reason_text(reason)}
        with self.ledger.transaction() as (events, append):
            state = project(events)
            if any(c['deployment_profile_id']==record['deployment_profile_id'] for c in state['candidates'].values()):
                raise ValueError('deployment already inventoried; history must be reused')
            append('candidate', cid, record)
        return self.candidate(cid)

    def preflight(self, cid, facts, revision, operator):
        actor = require_operator(operator)
        with self.ledger.transaction() as (events, append):
            candidate = self._candidate(project(events), cid, revision)
            if candidate['state']=='EVALUATING': raise ValueError('active Gauntlet owns candidate')
            result = preflight(candidate['model'],candidate['deployment'],facts,self.now())
            append('preflight',cid,{'candidate_id':cid,'operator':actor,'at':self.now(),'result':result})
        return self.candidate(cid)

    def create_run(self, cid, pack_id, version, expected_hash, revision, operator):
        actor = require_operator(operator)
        # Separate authorization is intentionally unconfigured in this candidate.
        if self.driver is None or getattr(self.driver, 'execution_enabled', False) is not True:
            raise RuntimeError('Live Gauntlet is disabled: explicit resident driver enablement required')
        pack = packs.get(pack_id,version,expected_hash)
        run_id = new_id('gauntlet')
        with self.ledger.transaction() as (events, append):
            state = project(events)
            candidate = self._candidate(state,cid,revision)
            if candidate['state'] not in ('READY_FOR_GAUNTLET','EVALUATED','DECISION_PENDING','ADMITTED','HOLD','REJECTED'):
                raise ValueError('candidate is not ready for evaluation')
            pf = candidate.get('preflight')
            if pf is None or pf['result']['state']!='READY_FOR_GAUNTLET' or not 0 <= epoch(self.now())-epoch(pf['at']) <= 300:
                raise ValueError('fresh passing preflight required')
            exact = identity.validate_exact(candidate['model'],candidate['deployment'],self.now())
            if any(r['state']=='EVALUATING' and r['node']==candidate['deployment']['node'] for r in state['runs'].values()):
                raise ValueError('single-flight node evaluation already active')
            if any(len(c['prompt'].encode())+pack['constraints']['output_reserve_tokens']+256 > exact['context'] for c in pack['cases']):
                raise ValueError('pack exceeds conservative context budget')
            record = {'schema_version':1,'kind':'controlled_gauntlet','run_id':run_id,'candidate_id':cid,
                      'model_identity_id':candidate['model_identity_id'],'deployment_profile_id':candidate['deployment_profile_id'],
                      'exact_model_identity':candidate['model'],'deployment':candidate['deployment'],'exact_profile':exact,
                      'identity_verified':True,'pack_id':pack_id,'pack_version':version,'pack_hash':packs.pack_hash(pack),
                      'pack':pack,'node':candidate['deployment']['node'],'started_at':self.now(),'operator':actor,
                      'provenance':{'source':'controlled_gauntlet_executor','driver':self.driver.identity,'mode':self.driver.mode}}
            row = self.driver.observe()
            self.verify_observation(record, row)
            from adapters.molding_observation import resident_binding
            record['provenance']['resident_binding'] = resident_binding(row)
            append('run',run_id,record)
        return self.run(run_id)

    def verify_observation(self, run, row):
        from adapters.intelligence_admission import assess
        if not isinstance(row, dict) or assess(row) != 'AVAILABLE': raise gauntlet.AdmissionBlocked('resident admission unavailable')
        from adapters.molding_observation import require_verified, resident_binding
        require_verified(row, self.now())
        from node_reservation import verify_observed
        verify_observed(row['node'], (row.get('runtime_evidence') or {}).get('node_reservation'))
        current_binding = resident_binding(row)
        binding = run.get('provenance', {}).get('resident_binding')
        if binding is not None and not validation.same(binding, current_binding):
            raise identity.IdentityError('IDENTITY_MISMATCH','resident process/endpoint changed since run creation')
        observation = row.get('molding_observation')
        if not isinstance(observation, dict): raise identity.IdentityError('RUNTIME_IDENTITY_UNKNOWN','no independent exact identity observation')
        at = epoch(observation.get('observed_at'))
        if at is None or not 0 <= epoch(self.now())-at <= 30 or observation.get('source')!='authenticated_runtime_observation':
            raise identity.IdentityError('RUNTIME_IDENTITY_UNKNOWN','fresh authenticated exact identity required')
        for observed in (row.get('exact_profile'),observation.get('exact_profile')):
            if not isinstance(observed,dict) or set(observed) != set(run['exact_profile']):
                raise identity.IdentityError('IDENTITY_INCOMPLETE','incomplete observed exact profile')
            if observed.get('model_sha256') != run['exact_profile']['model_sha256']:
                raise identity.IdentityError('ARTIFACT_HASH_MISMATCH','observed artifact hash mismatch')
        if not validation.same(row.get('exact_profile'),run['exact_profile']) or not validation.same(observation.get('exact_profile'),run['exact_profile']):
            raise identity.IdentityError('IDENTITY_MISMATCH','identity mismatch')
        exact = run['exact_profile']
        if row.get('observed_model') != exact['model_id'] or row.get('configured_model') != exact['model_id'] or row.get('node') != exact['node'] or row.get('served_context') != exact['context']:
            raise identity.IdentityError('IDENTITY_MISMATCH','observed deployment mismatch')

    def record_case(self, run_id, index, result):
        # Internal executor seam; intentionally no evidence upload API.
        with self.ledger.transaction() as (events, append):
            run = project(events)['runs'][run_id]
            if run['state']!='EVALUATING' or len(run['cases'])!=index: raise ValueError('execution state changed')
            gauntlet.validate_case(run['pack'],result,index)
            append('case',run_id,{'run_id':run_id,'candidate_id':run['candidate_id'],'index':index,'result':result})

    def finish_run(self, run_id, interrupted=False):
        with self.ledger.transaction() as (events, append):
            run = project(events)['runs'][run_id]
            if run['state']!='EVALUATING': raise ValueError('run is already sealed')
            aggregate = gauntlet.aggregate(run['pack'],run['cases'])
            append('run_end',run_id,{'run_id':run_id,'candidate_id':run['candidate_id'],'ended_at':self.now(),
                    'state':'INTERRUPTED' if interrupted else 'COMPLETE' if aggregate['complete'] else 'FAILED','aggregate':aggregate})
        return self.run(run_id)

    def recover(self, run_id, operator, reason):
        actor = require_operator(operator)
        # Recovery is permitted only with no driver installed; cannot mark an
        # inference still running in this process as stopped or release its lease.
        if self.driver is not None: raise ValueError('recovery requires an offline/restarted service with execution disabled')
        with self.ledger.transaction() as (events, append):
            run = project(events)['runs'].get(run_id)
            if run is None: raise LookupError('run not found')
            if run['state']!='EVALUATING': raise ValueError('only interrupted/unsealed runs may be recovered')
            append('recovery',run_id,{'run_id':run_id,'operator':actor,'at':self.now(),'reason':reason_text(reason)})
            append('run_end',run_id,{'run_id':run_id,'candidate_id':run['candidate_id'],'ended_at':self.now(),'state':'INTERRUPTED',
                                    'aggregate':gauntlet.aggregate(run['pack'],run['cases'])})
        return self.run(run_id)

    def _accepted_runs(self, state, candidate, run_ids):
        if not isinstance(run_ids,list) or not 1 <= len(run_ids) <= 13 or len(set(run_ids))!=len(run_ids):
            raise ValueError('select 1–13 distinct controlled runs')
        result, dimensions = [], set()
        for rid in run_ids:
            run = state['runs'].get(rid)
            if run is None or run['candidate_id']!=candidate['candidate_id']: raise ValueError('foreign/missing evidence')
            if run['provenance']['mode'] != 'controlled_resident': raise ValueError('simulation cannot support admission')
            if not gauntlet.comparison(run,run,self.now())['comparable']: raise ValueError('stale or incomplete evidence')
            packs.get(run['pack_id'],run['pack_version'],run['pack_hash'])
            dim = run['pack']['capability']
            if dim in dimensions: raise ValueError('choose one run per dimension; no hidden cherry-pick aggregation')
            dimensions.add(dim); result.append(run)
        return result

    def recommend(self, cid, run_ids, revision, operator, reason, supersedes=None):
        actor = require_operator(operator)
        mid = new_id('mold')
        with self.ledger.transaction() as (events, append):
            state = project(events)
            candidate = self._candidate(state,cid,revision)
            if candidate['state']=='EVALUATING': raise ValueError('active evaluation')
            runs = self._accepted_runs(state,candidate,run_ids)
            accepted = [m for m in state['molds'].values() if m['candidate_id']==cid and m['status']=='ACCEPTED' and not m['superseded_by']]
            if accepted and (len(accepted)!=1 or accepted[0]['mold_id']!=supersedes): raise ValueError('new revision must explicitly supersede the current accepted Mold')
            if supersedes and not accepted: raise ValueError('superseded Mold is not current')
            record = {'schema_version':1,'mold_id':mid,'candidate_id':cid,'model_identity_id':candidate['model_identity_id'],
                      'deployment_profile_id':candidate['deployment_profile_id'],'candidate_identity':candidate['model'],
                      'deployment':candidate['deployment'],'exact_profile':identity.validate_exact(candidate['model'],candidate['deployment'],self.now()),
                      'evidence_run_ids':run_ids,**validation.mold_measurements(runs),
                      'recommendation_provenance':{'method':'objective-pack-threshold-v1','operator':actor,'reason':reason_text(reason)},
                      'created_at':self.now(),'supersedes':supersedes}
            append('mold',mid,record)
        return self.mold(mid)

    def decide(self, mid, decision, allowed_capabilities, revision, operator, reason):
        actor = require_operator(operator)
        if decision not in ('ADMIT','HOLD','REJECT'): raise ValueError('unknown operator decision')
        if not isinstance(allowed_capabilities,list) or any(c not in identity.DIMENSIONS for c in allowed_capabilities): raise ValueError('capabilities')
        if len(set(allowed_capabilities))!=len(allowed_capabilities): raise ValueError('duplicate capability')
        with self.ledger.transaction() as (events, append):
            state = project(events)
            mold = state['molds'].get(mid)
            if mold is None: raise LookupError('Mold not found')
            candidate = self._candidate(state,mold['candidate_id'],revision)
            if candidate['state']=='EVALUATING': raise ValueError('active evaluation')
            if mold['superseded_by']: raise ValueError('Mold superseded')
            if decision=='ADMIT':
                if mold['acceptance'] is not None: raise ValueError('accepted Mold is immutable; create a revision')
                current = [m for m in state['molds'].values() if m['candidate_id']==candidate['candidate_id']
                           and m['status']=='ACCEPTED' and not m['superseded_by']]
                if current and (len(current)!=1 or mold['supersedes']!=current[0]['mold_id']):
                    raise ValueError('current accepted Mold changed; create a new recommendation')
                if mold['supersedes'] and not current:
                    raise ValueError('supersession target is no longer current')
                self._accepted_runs(state,candidate,mold['evidence_run_ids'])
                if not allowed_capabilities or any(not mold['capability_profile'].get(c,{}).get('supported') for c in allowed_capabilities):
                    raise ValueError('ADMIT requires explicitly selected evidence-supported capabilities')
            elif allowed_capabilities: raise ValueError('HOLD/REJECT cannot grant capabilities')
            record = {'decision_id':new_id('decision'),'candidate_id':candidate['candidate_id'],'mold_id':mid,
                      'decision':decision,'allowed_capabilities':allowed_capabilities,'operator':actor,'at':self.now(),
                      'reason':reason_text(reason),'expected_revision':revision}
            append('decision',record['decision_id'],record)
        return {'decision':record,'mold':self.mold(mid),'candidate':self.candidate(candidate['candidate_id'])}

    def _eligible_mold(self, state, mold, capability):
        candidate = state['candidates'][mold['candidate_id']]
        reason = governance_block(candidate,mold)
        if reason: raise ValueError(reason)
        if capability not in mold['acceptance']['allowed_capabilities']: raise ValueError('capability not admitted')
        self._accepted_runs(state,candidate,mold['evidence_run_ids'])
        return mold['capability_profile'][capability]

    def set_apex(self, capability, mid, expected_revision, operator, reason):
        actor = require_operator(operator)
        if capability not in identity.DIMENSIONS or capability=='BEHAVIOR': raise ValueError('Apex capability')
        with self.ledger.transaction() as (events, append):
            state = project(events)
            previous = state['apex'].get(capability)
            if (previous['revision'] if previous else 0)!=expected_revision: raise ValueError('Apex changed; reload before writing')
            mold = state['molds'].get(mid)
            if mold is None: raise LookupError('Mold not found')
            evidence = self._eligible_mold(state,mold,capability)
            record = {'apex_id':new_id('apex'),'capability':capability,'mold_id':mid,'exact_profile':mold['exact_profile'],
                      'supporting_evidence':evidence,'operator':actor,'at':self.now(),'reason':reason_text(reason),
                      'replaces':previous['apex_id'] if previous else None}
            append('apex',record['apex_id'],record)
        return self.apex()[capability]

    def apex(self):
        state = self.snapshot()
        for capability, selection in state['apex'].items():
            try:
                self._eligible_mold(state,state['molds'][selection['mold_id']],capability)
                selection['effective'] = True; selection['unavailable_reason'] = None
            except (ValueError, KeyError) as exc:
                selection['effective'] = False; selection['unavailable_reason'] = str(exc)
        return state['apex']

    def accepted_evidence(self, row, capability):
        dim = identity.ROUTE_DIMENSIONS.get(capability)
        if dim is None: return None
        state = self.snapshot()
        matches = []
        for mold in state['molds'].values():
            try:
                evidence = self._eligible_mold(state,mold,dim)
                self.verify_observation({'exact_profile':mold['exact_profile']},row)
            except (ValueError, RuntimeError): continue
            apex = state['apex'].get(dim)
            is_apex = bool(apex and apex['mold_id']==mold['mold_id'])
            matches.append({'tier':'ACCEPTED','mold_id':mold['mold_id'],'evidence_id':mold['mold_id'],
                            'exact_profile':mold['exact_profile'],'identity':mold['exact_profile'],'dimension':capability,
                            'measurement':evidence['measurement'],'evaluation_pack':evidence['evaluation_pack'],
                            'evaluation_version':evidence['evaluation_version'],'evaluation_hash':evidence['evaluation_hash'],
                            'policy_priority':0 if is_apex else 50,'apex':is_apex,'accepted_by':mold['acceptance']['operator'],
                            'accepted_at':mold['acceptance']['at'],'accepted_run_ids':mold['evidence_run_ids']})
        return sorted(matches,key=lambda m:(m['policy_priority'],m['mold_id']))[0] if matches else None


def default_service():
    from adapters.model_lab import root
    return Service(Ledger(root()/'molding'/'ledger.sqlite3'))


def accepted_evidence(row, capability):
    """Routing consumer is fail-closed and read-only; absent data keeps Leap 2 usable."""
    try: return default_service().accepted_evidence(row,capability)
    except (OSError, ValueError, LookupError): return None
