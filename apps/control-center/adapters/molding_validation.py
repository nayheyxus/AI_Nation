"""Pure validation of persisted v1 authority and its evidence linkage.

Versionless event kinds are the original v1 schema, not an open extension bag.
Validation uses event time; evidence aging and installed-pack checks remain live
eligibility checks. A full administrator rewrite is outside hash-chain trust.
"""
from adapters import molding_identity as identity, molding_gauntlet as gauntlet
from adapters.evidence_contracts import epoch, identifier
from adapters.molding_preflight import preflight


FIELDS = {
    'candidate': 'schema_version candidate_id model deployment model_identity_id deployment_profile_id identity_gaps operator at reason',
    'preflight': 'candidate_id operator at result',
    'run': 'schema_version kind run_id candidate_id model_identity_id deployment_profile_id exact_model_identity deployment exact_profile identity_verified pack_id pack_version pack_hash pack node started_at operator provenance',
    'case': 'run_id candidate_id index result',
    'run_end': 'run_id candidate_id ended_at state aggregate',
    'mold': 'schema_version mold_id candidate_id model_identity_id deployment_profile_id candidate_identity deployment exact_profile evidence_run_ids capability_profile performance_profile memory_evidence observed_strengths observed_weaknesses failure_modes recommendation recommendation_provenance created_at supersedes',
    'decision': 'decision_id candidate_id mold_id decision allowed_capabilities operator at reason expected_revision',
    'apex': 'apex_id capability mold_id exact_profile supporting_evidence operator at reason replaces',
    'recovery': 'run_id operator at reason',
}
ENTITY = {'candidate':'candidate_id','preflight':'candidate_id','run':'run_id','case':'run_id',
          'run_end':'run_id','mold':'mold_id','decision':'decision_id','apex':'apex_id','recovery':'run_id'}


def same(left, right):
    # Python equality alone equates True with 1, including inside dictionaries.
    return identity.canonical(left) == identity.canonical(right)


def actor(value):
    if (not isinstance(value, dict) or set(value) != {'principal','role','credential_id'} or
            value['role'] not in ('AI_NATION_LEAD','MODEL_LAB_OPERATOR') or
            not identity.text(value['principal'],80) or not identity.text(value['credential_id'],128)):
        raise ValueError('persisted operator authority')


def selected_runs(state, candidate, ids, at):
    if not isinstance(ids,list) or not 1 <= len(ids) <= 13 or len(set(ids)) != len(ids):
        raise ValueError('evidence selection')
    result, dimensions = [], set()
    for rid in ids:
        run = state['runs'][rid]
        if (run['candidate_id'] != candidate['candidate_id'] or run['provenance']['mode'] != 'controlled_resident' or
                not gauntlet.comparison(run,run,at)['comparable']):
            raise ValueError('unaccepted evidence lineage')
        dim = run['pack']['capability']
        if dim in dimensions: raise ValueError('duplicate evidence dimension')
        dimensions.add(dim); result.append(run)
    return result


def mold_measurements(runs):
    capabilities = {}
    for run in runs:
        dim, agg = run['pack']['capability'], run['aggregate']
        fraction = agg['pass_fraction']
        capabilities[dim] = {'measurement':agg,'supported':dim!='BEHAVIOR' and fraction is not None and fraction >= 2/3 and not agg['degeneration_cases'],
                            'run_id':run['run_id'],'evaluation_pack':run['pack_id'],'evaluation_version':run['pack_version'],
                            'evaluation_hash':run['pack_hash'],'limitations':run['pack']['limitations']}
    return {'capability_profile':capabilities,
            'performance_profile':{r['pack']['capability']:r['aggregate']['metrics'] for r in runs},
            'memory_evidence':{r['pack']['capability']:r['aggregate']['memory_evidence'] for r in runs},
            'observed_strengths':[d for d,c in capabilities.items() if c['supported']],
            'observed_weaknesses':[d for d,c in capabilities.items() if not c['supported']],
            'failure_modes':{r['run_id']:r['aggregate']['degeneration_cases']+r['aggregate']['failures'] for r in runs},
            'recommendation':'REVIEW_FOR_ADMISSION' if any(c['supported'] for c in capabilities.values()) else 'HOLD'}


def current_molds(state, cid):
    return [m for m in state['molds'].values() if m['candidate_id']==cid and m['acceptance'] is not None and not m['superseded_by']]


def supersession(state, candidate, target):
    current = current_molds(state,candidate['candidate_id'])
    if (current and (len(current)!=1 or current[0]['mold_id']!=target)) or (target and not current):
        raise ValueError('current accepted Mold supersession lineage')


def record(event, state):
    kind, obj = event['kind'], event['payload']
    if set(obj) != set(FIELDS[kind].split()): raise ValueError('record schema/fields: '+kind)
    if 'schema_version' in obj and (type(obj['schema_version']) is not int or obj['schema_version'] != 1):
        raise ValueError('unsupported schema version')
    for name in ('candidate_id','run_id','mold_id','decision_id','apex_id'):
        if name in obj: identifier(obj[name])
    if obj[ENTITY[kind]] != event['entity']: raise ValueError('entity linkage')
    for name in ('at','started_at','ended_at','created_at'):
        if name in obj and epoch(obj[name]) is None: raise ValueError('event timestamp')
    if 'operator' in obj: actor(obj['operator'])
    if 'reason' in obj and not identity.text(obj['reason'],2000): raise ValueError('event reason')
    if kind == 'candidate':
        if not isinstance(obj['model'],dict) or not isinstance(obj['deployment'],dict): raise ValueError('identity objects')
        gaps = identity.model_gaps(obj['model'],obj['at'])+identity.deployment_gaps(obj['deployment'],obj['model'],obj['at'])
        if not same(gaps,obj['identity_gaps']): raise ValueError('identity gaps')
        if any(c['deployment_profile_id']==obj['deployment_profile_id'] for c in state['candidates'].values()):
            raise ValueError('duplicate deployment inventory')
        return
    if kind == 'recovery':
        if state['runs'][obj['run_id']]['state'] != 'EVALUATING': raise ValueError('recovery lineage')
        return
    if kind == 'apex':
        mold = state['molds'][obj['mold_id']]
        candidate = state['candidates'][mold['candidate_id']]
        cap = obj['capability']
        if cap not in identity.DIMENSIONS or cap=='BEHAVIOR': raise ValueError('Apex capability')
        if candidate['state']!='ADMITTED' or mold['acceptance'] is None or mold['superseded_by']:
            raise ValueError('Apex requires currently accepted Mold')
        latest = [m for m in state['molds'].values() if m['candidate_id']==candidate['candidate_id']][-1]
        if latest['latest_decision'] is None: raise ValueError('Apex blocked by pending operator review')
        if cap not in mold['acceptance']['allowed_capabilities']: raise ValueError('Apex authority scope')
        selected_runs(state,candidate,mold['evidence_run_ids'],obj['at'])
        previous = state['apex'].get(cap)
        if (obj['replaces'] != (previous['apex_id'] if previous else None) or
                not same(obj['exact_profile'],mold['exact_profile']) or
                not same(obj['supporting_evidence'],mold['capability_profile'][cap])):
            raise ValueError('Apex evidence/replacement linkage')
        return
    candidate = state['candidates'][obj['candidate_id']]
    if kind == 'preflight':
        result = obj['result']
        if not 0 <= epoch(obj['at'])-epoch(result['at']) <= 300: raise ValueError('preflight timestamp')
        if not same(result,preflight(candidate['model'],candidate['deployment'],result['facts'],result['at'])):
            raise ValueError('preflight evidence mismatch')
    elif kind == 'run':
        pf = candidate['preflight']
        if (candidate['state'] not in ('READY_FOR_GAUNTLET','EVALUATED','DECISION_PENDING','ADMITTED','HOLD','REJECTED') or
                pf is None or pf['result']['state']!='READY_FOR_GAUNTLET' or
                not 0 <= epoch(obj['started_at'])-epoch(pf['at']) <= 300): raise ValueError('run preflight linkage')
        if (obj['kind']!='controlled_gauntlet' or obj['identity_verified'] is not True or
                not same(obj['exact_model_identity'],candidate['model']) or not same(obj['deployment'],candidate['deployment']) or
                obj['node']!=candidate['deployment']['node']): raise ValueError('run exact identity linkage')
        provenance = obj['provenance']
        if (set(provenance) not in ({'source','driver','mode'}, {'source','driver','mode','resident_binding'}) or provenance['source']!='controlled_gauntlet_executor' or
                not identity.text(provenance['driver']) or provenance['mode'] not in ('controlled_resident','offline_simulation')):
            raise ValueError('run provenance')
        binding = provenance.get('resident_binding')
        if binding is not None:
            if (not isinstance(binding, dict) or set(binding) != {'node','engine_pid','engine_started_at','inference_origin','model_receipt_id','runtime_receipt_id'} or
                    binding['node'] != obj['node'] or type(binding['engine_pid']) is not int or binding['engine_pid'] <= 0 or
                    not identity.text(binding['engine_started_at']) or not identity.text(binding['inference_origin']) or
                    not identity.sha(binding['model_receipt_id']) or not identity.sha(binding['runtime_receipt_id'])):
                raise ValueError('resident process lineage')
        if provenance['driver'] == 'llama-cpp-resident-http-v2' and binding is None:
            raise ValueError('resident v2 lineage required')
        if any(r['state']=='EVALUATING' and r['node']==obj['node'] for r in state['runs'].values()): raise ValueError('single-flight lineage')
        if any(len(c['prompt'].encode())+obj['pack']['constraints']['output_reserve_tokens']+256 > obj['exact_profile']['context'] for c in obj['pack']['cases']):
            raise ValueError('run context bound')
    elif kind in ('case','run_end'):
        run = state['runs'][obj['run_id']]
        if kind=='case' and (type(obj['index']) is not int or obj['index'] < 0): raise ValueError('case index')
        if kind=='run_end' and epoch(obj['ended_at']) < epoch(run['started_at']): raise ValueError('run end timestamp')
    elif kind == 'mold':
        if candidate['state']=='EVALUATING': raise ValueError('active evaluation')
        if (obj['model_identity_id']!=candidate['model_identity_id'] or
                not same(obj['candidate_identity'],candidate['model']) or not same(obj['deployment'],candidate['deployment']) or
                not same(obj['exact_profile'],identity.validate_exact(candidate['model'],candidate['deployment'],obj['created_at']))):
            raise ValueError('Mold exact identity linkage')
        runs = selected_runs(state,candidate,obj['evidence_run_ids'],obj['created_at'])
        if any(not same(obj[k],v) for k,v in mold_measurements(runs).items()): raise ValueError('Mold derived evidence mismatch')
        provenance = obj['recommendation_provenance']
        if set(provenance) != {'method','operator','reason'} or provenance['method']!='objective-pack-threshold-v1':
            raise ValueError('recommendation provenance')
        actor(provenance['operator'])
        if not identity.text(provenance['reason'],2000): raise ValueError('recommendation reason')
        supersession(state,candidate,obj['supersedes'])
    elif kind == 'decision':
        mold = state['molds'][obj['mold_id']]
        if (type(obj['expected_revision']) is not int or obj['expected_revision']!=candidate['revision'] or
                candidate['state']=='EVALUATING' or mold['superseded_by']): raise ValueError('decision revision/state')
        caps = obj['allowed_capabilities']
        if not isinstance(caps,list) or len(set(caps))!=len(caps) or any(c not in identity.DIMENSIONS for c in caps):
            raise ValueError('decision capabilities')
        if obj['decision']=='ADMIT':
            supersession(state,candidate,mold['supersedes'])
            selected_runs(state,candidate,mold['evidence_run_ids'],obj['at'])
            if not caps or any(not mold['capability_profile'].get(c,{}).get('supported') for c in caps):
                raise ValueError('ADMIT evidence scope')
        elif obj['decision'] not in ('HOLD','REJECT') or caps: raise ValueError('decision authority')
