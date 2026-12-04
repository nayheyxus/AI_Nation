"""Bounded controlled execution through an injected, trusted resident-only driver.

No live driver is installed by this review candidate. Drivers are application
code, never HTTP/model-supplied callables. A driver must honor cancellation and
return only after its request is closed; it cannot load/start/switch a worker.
"""
from __future__ import annotations

import asyncio
import copy
import statistics
import time

from adapters.evidence_contracts import epoch, number
from adapters import molding_packs as packs
from adapters.molding_identity import digest, canonical, sha, IdentityError
from adapters.performance_evidence import METRIC_KEYS, metric_provenance


class AdmissionBlocked(RuntimeError):
    pass


class ModelError(RuntimeError):
    pass


ERRORS = {'TIMEOUT','CRASH','MODEL_ERROR','EVALUATION_ERROR','INTERNAL_ERROR','IDENTITY_INCOMPLETE',
          'IDENTITY_MISMATCH','ARTIFACT_HASH_MISMATCH','RUNTIME_IDENTITY_UNKNOWN','ADMISSION_BLOCKED'}


def case_result(case, response, constraints, elapsed_ms, error=None):
    """Transport envelope is independent of model text. Never parse tool calls."""
    status, output, metrics = 'COMPLETE', '', {k: None for k in sorted(METRIC_KEYS)}
    memory = None
    if error:
        status = error
    elif (not isinstance(response, dict) or set(response) - {'text', 'metrics', 'memory', 'completed'}
          or not isinstance(response.get('text'), str) or type(response.get('completed')) is not bool):
        status = 'MALFORMED'
    else:
        output = response['text']
        if not response['completed']: status = 'PARTIAL'
        supplied = response.get('metrics')
        if isinstance(supplied, dict):
            for key in metrics:
                value = supplied.get(key)
                if key != 'elapsed_ms' and number(value, integer=key in {'prompt_tokens','generated_tokens'}): metrics[key] = value
        # Separately authenticated peak-memory evidence is retained, not
        # synthesized from model prose or artifact size. Missing stays unknown.
        sample = response.get('memory')
        if isinstance(sample, dict) and sample.get('provenance') == 'authenticated_telemetry' and sample.get('reference'):
            counters = {k: sample.get(k) for k in ('peak_host_bytes', 'peak_vram_bytes')}
            if all(v is None or number(v, integer=True) for v in counters.values()): memory = {**counters, 'reference':sample['reference'], 'provenance': sample['provenance']}
    metrics['elapsed_ms'] = elapsed_ms
    try: receipt = packs.output_receipt(output, constraints['max_output_bytes'])
    except UnicodeError:
        status, output = 'MALFORMED', ''
        receipt = packs.output_receipt(output, constraints['max_output_bytes'])
    if receipt['truncated']: status = 'OUTPUT_LIMIT'
    signal = packs.degeneration(receipt['text'])
    scoring = packs.score(case, receipt['text']) if status == 'COMPLETE' else {'passed': False}
    if signal['flagged'] and scoring['passed'] is not None: scoring['passed'] = False
    return {'case_id': case['case_id'], 'status': status, 'output': receipt, 'scoring': scoring,
            'metrics': metrics, 'metric_provenance': metric_provenance(metrics), 'memory': memory,
            'degeneration': signal, 'error': error}


def aggregate(pack, cases):
    passed = [r['scoring']['passed'] for r in cases if r['scoring']['passed'] is not None]
    complete = len(cases) == len(pack['cases']) and all(c['status']=='COMPLETE' for c in cases)
    metrics = {}
    for key in sorted(METRIC_KEYS):
        values = [c['metrics'][key] for c in cases if c['metrics'][key] is not None]
        metrics[key] = {'median': statistics.median(values) if values else None, 'samples':len(values),
                        'coverage':len(values)/len(pack['cases'])}
    return {'case_count': len(pack['cases']), 'completed_cases':len(cases), 'complete':complete,
            'pass_count': sum(v is True for v in passed),
            'pass_fraction': sum(v is True for v in passed)/len(pack['cases']) if passed else None,
            'metrics':metrics, 'memory_evidence':[c['memory'] for c in cases if c['memory'] is not None],
            'degeneration_cases':[c['case_id'] for c in cases if c['degeneration']['flagged']],
            'failures':[{'case_id':c['case_id'],'status':c['status']} for c in cases if c['status']!='COMPLETE'],
            'context_capacity_claim': None, 'quality_claim': 'only the exact objective pack; no global intelligence score'}


def validate_case(pack, result, index):
    if (not isinstance(result, dict) or set(result) != {'case_id','status','output','scoring','metrics','metric_provenance','memory','degeneration','error'} or
            type(index) is not int or not 0 <= index < len(pack['cases'])): raise ValueError('case lineage')
    case = pack['cases'][index]
    if result.get('case_id') != case['case_id']: raise ValueError('case order')
    output = result['output']
    if (not isinstance(output,dict) or set(output) != {'text','bytes','sha256','truncated'} or
            not isinstance(output['text'],str) or type(output['bytes']) is not int or output['bytes'] < 0 or
            type(output['truncated']) is not bool or not sha(output['sha256'])): raise ValueError('output schema')
    if output['truncated'] and (output['bytes'] <= pack['constraints']['max_output_bytes'] or
            not pack['constraints']['max_output_bytes']-3 <= len(output['text'].encode()) <= pack['constraints']['max_output_bytes']):
        raise ValueError('truncated receipt bounds')
    if output['truncated'] is False and output != packs.output_receipt(output['text'], pack['constraints']['max_output_bytes']):
        raise ValueError('case output digest')
    if canonical(result['degeneration']) != canonical(packs.degeneration(output['text'])): raise ValueError('degeneration evidence')
    if result['status']=='COMPLETE' and output['truncated']: raise ValueError('truncated output cannot be complete')
    if result['status'] not in ERRORS | {'COMPLETE','PARTIAL','MALFORMED','OUTPUT_LIMIT'}:
        raise ValueError('case status')
    if result['error'] != (result['status'] if result['status'] in ERRORS else None): raise ValueError('case error linkage')
    expected = packs.score(case, output['text']) if result['status']=='COMPLETE' else {'passed':False}
    if result['degeneration']['flagged'] and expected['passed'] is not None: expected['passed'] = False
    if canonical(result['scoring']) != canonical(expected): raise ValueError('score mismatch')
    if set(result['metrics']) != METRIC_KEYS or canonical(result['metric_provenance']) != canonical(metric_provenance(result['metrics'])):
        raise ValueError('performance contract')
    if not all(v is None or number(v, integer=k in {'prompt_tokens','generated_tokens'}) for k,v in result['metrics'].items()):
        raise ValueError('malformed metric')
    memory = result['memory']
    if memory is not None and (not isinstance(memory,dict) or
            set(memory) != {'peak_host_bytes','peak_vram_bytes','reference','provenance'} or
            memory['provenance']!='authenticated_telemetry' or not isinstance(memory['reference'],str) or not memory['reference'] or
            any(memory[k] is not None and not number(memory[k],integer=True) for k in ('peak_host_bytes','peak_vram_bytes'))):
        raise ValueError('memory evidence schema')


def comparison(left, right, now):
    reasons = []
    for run in (left, right):
        if run.get('kind') != 'controlled_gauntlet': reasons.append('ordinary observations are not controlled evaluation')
        if run.get('state') != 'COMPLETE' or not run.get('aggregate', {}).get('complete'): reasons.append('incomplete run')
        if not run.get('identity_verified'): reasons.append('identity unverified')
        end = epoch(run.get('ended_at'))
        if end is None or not 0 <= epoch(now)-end <= run.get('pack',{}).get('constraints',{}).get('max_evidence_age_s',0): reasons.append('stale evidence')
    for key in ('pack_id','pack_version','pack_hash'):
        if not left.get(key) or left.get(key) != right.get(key): reasons.append(key+' mismatch')
    # Deliberately conservative first rule: repeatability within one exact
    # deployment. Cross-model/device studies require a future explicit protocol.
    for key in ('model_identity_id','deployment_profile_id'):
        if not left.get(key) or left.get(key) != right.get(key): reasons.append(key+' mismatch')
    return {'comparable':not reasons, 'reasons':sorted(set(reasons)), 'rule':'exact-profile-repeatability-v1',
            'comparison': None if reasons else {'left':left['run_id'],'right':right['run_id']}}


async def execute(service, run_id, driver):
    with service.claim_execution(run_id, driver):
        from node_reservation import configured_store
        run = service.run(run_id)
        claim = configured_store().acquire(run['node'],run_id,kind='GAUNTLET',
                                           ttl_s=run['pack']['constraints']['run_timeout_s']+30)
        # Hold through HTTP, parsing, post-observation, scoring and case/run
        # evidence decisions. This grants no lifecycle authority.
        with claim.held():
            return await _execute(service, run_id, driver)


async def _execute(service, run_id, driver):
    """Driver methods: observe() and async generate(case, constraints).

    observe() returns a fresh admission row and the separately verified exact
    profile. The service checks it before and after every request. The driver
    owns a cancellable inference connection, never lifecycle operations.
    """
    run = service.run(run_id)
    if run['state'] != 'EVALUATING' or run['cases']: raise ValueError('run cannot be replayed/resumed')
    if run['provenance']['driver'] != driver.identity or run['provenance']['mode'] != driver.mode:
        raise AdmissionBlocked('driver differs from sealed run lineage')
    packs.get(run['pack_id'], run['pack_version'], run['pack_hash'])
    deadline = time.monotonic() + run['pack']['constraints']['run_timeout_s']
    try:
        for index, case in enumerate(run['pack']['cases']):
            constraints = copy.deepcopy(run['pack']['constraints'])
            started = time.monotonic()
            error, response = None, None
            phase = 'observation'
            try:
                from adapters.intelligence_admission import lease
                if getattr(driver, 'execution_enabled', False) is not True:
                    raise AdmissionBlocked('driver execution disabled')
                if time.monotonic() >= deadline: raise TimeoutError()
                row = driver.observe()
                service.verify_observation(run, row)
                phase = 'admission'
                with lease(row):
                    phase = 'generation'
                    case_deadline = min(started + constraints['case_timeout_s'], deadline)
                    remaining = case_deadline-time.monotonic()
                    if remaining <= 0: raise TimeoutError()
                    constraints['_deadline_monotonic'] = case_deadline
                    prompt = {'case_id':case['case_id'], 'prompt':case['prompt']}
                    response = await asyncio.wait_for(driver.generate(prompt, constraints), timeout=remaining)
                phase = 'observation'
                service.verify_observation(run, driver.observe())
                if getattr(driver, 'execution_enabled', False) is not True:
                    raise AdmissionBlocked('driver execution disabled')
                if time.monotonic() > min(started + constraints['case_timeout_s'], deadline): raise TimeoutError()
            except (TimeoutError, asyncio.TimeoutError): error = 'TIMEOUT'
            except IdentityError as exc: error = exc.code
            except AdmissionBlocked: error = 'ADMISSION_BLOCKED'
            except ModelError: error = 'MODEL_ERROR'
            except ValueError: error = 'EVALUATION_ERROR' if phase=='generation' else 'INTERNAL_ERROR'
            except RuntimeError: error = 'ADMISSION_BLOCKED' if phase=='admission' else 'MODEL_ERROR' if phase=='generation' else 'INTERNAL_ERROR'
            except OSError: error = 'CRASH' if phase=='generation' else 'INTERNAL_ERROR'
            except Exception: error = 'INTERNAL_ERROR'
            elapsed = max(0, (time.monotonic()-started)*1000)
            result = case_result(case, response, constraints, elapsed, error)
            from node_reservation import current
            if current(run['node'],'GAUNTLET') is None: raise AdmissionBlocked('case reservation lost')
            service.record_case(run_id, index, result)
            if error: break
        if current(run['node'],'GAUNTLET') is None: raise AdmissionBlocked('run reservation lost')
        return service.finish_run(run_id)
    except BaseException:
        # KeyboardInterrupt/process cancellation retains every committed case.
        # An abrupt process death leaves EVALUATING for explicit recovery.
        service.finish_run(run_id, interrupted=True)
        raise
