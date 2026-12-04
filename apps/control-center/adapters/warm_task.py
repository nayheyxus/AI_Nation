"""Bounded warm-only execution over existing provider and artifact adapters.

No lifecycle imports. One alternate before output, one optional critic and
finalizer. A stage owns its output; review never overwrites the primary.
"""
from __future__ import annotations
import time
from contextlib import nullcontext
from adapters import task_result, warm_selection
from external_execution import scope as external_scope


def run(job, *, route=None, review=False, override=None, selector=None, prepare=None, stage_guard=None, review_policy=None, final_policy=None):
    # Lazy import avoids a cycle; ask owns jobs, evidence, streaming and persistence.
    from adapters import ask, auto_route
    route = route or warm_selection.task_route(job['prompt'])
    choose = selector or warm_selection.candidates
    started = time.monotonic()
    deadline = job.setdefault('deadline_monotonic', started + 180)
    execution = {'classifier': {'bypassed': True, 'reason': 'explicit capability policy'},
                 'attempts': [], 'primary': None, 'critique': None, 'synthesis': None}
    job.update(auto_wake_enabled=False, routing_source='WARM_CAPABILITY', route_class=route)
    job['quality_stage_status'] = {'primary': 'WAITING', 'critique': 'WAITING', 'synthesis': 'WAITING'}
    job['quality_stages'] = {}
    job['stage_latencies_ms'] = {}
    # Probe scope (Scrappy R2 X1 routing): a direct single-node mode (X1_ONLY sets
    # job['probe_scope'] = ['X1']) re-checks ONLY its authorized node(s) - both at ROUTING
    # and in the per-inference freshness refresh - via the candidate-scoped probe
    # (health.probe_all(node_ids=...): fresh, no shared fleet cache). It never probes,
    # chat-probes or waits on other workers. Absent -> unchanged full-fleet snapshot.
    scope = job.get('probe_scope')
    scope = [str(n) for n in scope] if isinstance(scope, (list, tuple)) and scope else None

    def snapshot_now():
        if scope:
            snap = auto_route.availability_snapshot(force=True, node_ids=list(scope))
        else:
            snap = auto_route.availability_snapshot(force=True)
        if job.get('desktop_selected_engine'):
            # Inkling Chat R1: re-resolve the active Desktop engine before EACH inference.
            from adapters import desktop_inkling
            snap = desktop_inkling.resolve(snap)
        return snap

    def stage(row, text, name, system=None, stream=False):
        if time.monotonic() >= deadline:
            raise TimeoutError('Task deadline reached')
        # Refresh before EACH inference. A stale initial snapshot is not authority.
        fresh = snapshot_now()
        # IR1: this readiness re-check is its own decision (fresh /desired read).
        from adapters.intelligence_admission import selection_decision, rejection_text
        with selection_decision() as decision:
            eligible = choose(fresh, row['capability'], override=row['node'],
                        required_context=job.get('required_context'))
        if not eligible:
            why = rejection_text(decision, row['node'])
            raise RuntimeError('Selected resident model changed or became unavailable'
                               + (f' [{why}]' if why else ''))
        if eligible[0]['observed_model'] != row['observed_model']:
            raise RuntimeError('Selected resident model changed or became unavailable'
                               f" [{row['node']}=MODEL_CHANGED (observed {eligible[0]['observed_model']!r} != selected {row['observed_model']!r})]")
        row = eligible[0]
        if time.monotonic() >= deadline:
            raise TimeoutError('Task deadline reached during readiness check')
        if row.get('engine') == 'inkling':
            from adapters import desktop_inkling
            worker = desktop_inkling.worker()
        else:
            worker = dict(auto_route.worker_profile(row['node']) or {})
        if not worker: raise RuntimeError('Worker profile unavailable')
        if str(worker.get('model') or '').casefold() != row['observed_model'].casefold():
            raise RuntimeError('Worker profile changed after model identity observation')
        worker.update(timeout_s=min(float(worker.get('timeout_s', 120)), max(.01, deadline-time.monotonic())),
                      request_deadline=deadline, no_stream_retry=True)
        # CC R0.1: chat dispatch re-checks policy against the operating-schema /desired.
        from adapters.intelligence_admission import chat_operating_schema
        if chat_operating_schema(row['node']):
            worker['allow_operating_schema'] = True
        if prepare:
            worker, text, system = prepare(row, worker, text, system, name)
        job['selection'] = {'node': row['node'], 'model': row['observed_model'],
                            'identity_evidence': row['identity_evidence'], 'reason': row['reason'],
                            'runtime': row.get('runtime') or worker.get('runtime'),
                            'backend': worker.get('backend'), 'engine_profile': row.get('exact_profile')}
        job['selected_node'] = row['node']
        job['route_reason'] = row['reason']
        job['quality_stage_status'][name] = 'ANSWERING'
        if name == 'synthesis':
            job['stream_text'] = job['stream_partial_text'] = ''
        ask._advance(job, {'primary':'CALLING_WORKER', 'critique':'CRITIQUE', 'synthesis':'SYNTHESIZING'}[name], row['reason'])
        before = time.monotonic()
        # I2-D: structured revision drafts stay private until validated. The
        # original answer remains the UI's useful output while review finishes.
        stream_job = {**job, 'stream_text': '', 'stream_partial_text': ''} if name == 'synthesis' and final_policy else job
        with external_scope(worker, capability=row['capability'], required_context=job.get('required_context')), (stage_guard(row) if stage_guard else nullcontext()):
            if stream:
                report, raw, metrics, payload = ask._query_streamed(stream_job, worker, text, system=system)
            else:
                payload = ask.coordinator.build_chat_body(worker, text, system)
                report, raw = {}, {}
                try:
                    report, raw = ask.coordinator.query_worker(worker, text, system=system)
                finally:
                    ask._evidence_call('finish_unary', worker, report, {k:payload[k] for k in ('max_tokens','temperature','top_p','seed') if k in payload}, len(text))
                metrics = {}
        rec = {'node': row['node'], 'request_payload': payload, 'raw_response': raw,
               'normalized_report': report, 'stream_metrics': metrics,
               'physical_identity': report.get('worker'), 'latency_ms': round((time.monotonic()-before)*1000,1)}
        execution[name] = rec
        execution['attempts'].append(rec)
        job['quality_stages'][name] = rec
        prefix = 'critic' if name == 'critique' else name
        job[prefix + '_physical_identity'] = report.get('worker')
        job[name + '_request'] = payload
        job[name + '_raw_response'] = raw
        if name == 'primary':
            execution['worker'] = {'selected_node':row['node'], 'request_payload':payload,
                                   'raw_provider_response':raw, 'normalized_report':report,
                                   'stream_metrics':metrics}
        job['stage_latencies_ms'][name] = rec['latency_ms']
        partial = bool(report.get('possibly_truncated') or report.get('finish_reason') == 'length' or
                       (stream and stream_job.get('stream_status') == 'INTERRUPTED'))
        job['quality_stage_status'][name] = 'INTERRUPTED' if partial else 'COMPLETE' if task_result.useful(report) else 'FAILED'
        return report, partial

    def deliver(report, node, *, fallback=False, partial=False, warning=None):
        a = task_result.answer(report, node, partial)
        job['result'] = {**report, 'worker': node, 'physical_worker_reported':report.get('worker')}
        if warning: job.setdefault('task_warnings', []).append(warning)
        key = 'partial_answer' if partial else 'fallback_answer' if fallback else 'final_answer'
        job[key] = a
        job['degraded'] = fallback or partial
        prior = job.get('selection') or {}
        job['selection'] = {'node': node, 'model': a['model'], 'identity_evidence': a['identity_evidence'],
                            'reason': 'Showing the preserved primary answer.' if fallback else job.get('route_reason'),
                            # Inkling Chat R1: keep the dispatched engine's runtime attribution.
                            **{k: prior[k] for k in ('runtime', 'backend', 'engine_profile')
                               if k in prior and prior.get('node') == node}}
        job['stream_text'] = a['text']
        job['stream_status'] = 'INTERRUPTED' if partial else 'FALLBACK_COMPLETE' if fallback else 'COMPLETE'
        job['stream_partial_text'] = a['text'] if partial else ''
        ask._advance(job, 'INTERRUPTED' if partial else 'COMPLETE', warning or ('Partial answer' if partial else 'Answer complete'))

    try:
        ask._advance(job, 'ROUTING', 'Selecting a suitable already-resident model')
        snapshot = snapshot_now()
        job['node_availability_snapshot'] = snapshot
        if scope: job['probe_scope_applied'] = list(scope)
        from adapters.intelligence_admission import selection_decision, rejection_text, rejections
        with selection_decision() as decision:
            rows = choose(snapshot, warm_selection.ROUTE_CAPABILITY.get(route, 'general'),
                      override=override or job.get('node_override'), exclusions=job.get('exclusions', ()),
                      required_context=job.get('required_context'))
        job['dispatch_selection_rejections'] = rejections(decision)
        if not rows:
            why = rejection_text(decision, override or job.get('node_override'))
            raise RuntimeError('No suitable healthy resident model with sufficient identity/context evidence'
                               + (f' [{why}]' if why else ''))
        job['preferred_node'] = rows[0]['node']
        primary = None
        for index, row in enumerate(rows[:1 if override or job.get('node_override') else 2]):
            job['fallback_used'] = bool(index)
            job['stream_text'] = job['stream_partial_text'] = ''
            try:
                report, partial = stage(row, job['prompt'], 'primary',
                    system='Answer the user directly. Do not infer your capabilities from the machine name.', stream=True)
            except Exception as exc:
                execution['attempts'].append({'node':row['node'], 'error':f'{type(exc).__name__}: {exc}'})
                if job.get('stream_text'):
                    deliver({'answer':job['stream_text'], 'ok':False}, row['node'], partial=True,
                            warning='Generation interrupted; showing partial output.')
                    return
                job.setdefault('task_warnings', []).append(f"{row['node']} unavailable before output: {type(exc).__name__}: {str(exc)[:400]}")
                continue
            if partial and (job.get('stream_text') or task_result.useful(report)):
                report = {**report, 'answer': job.get('stream_text') or report['answer']}
                deliver(report, row['node'], partial=True, warning='Output is partial or truncated.')
                return
            if task_result.useful(report):
                primary = report; break
            # Provider-reported errors are not answers. Any emitted text remains partial.
            if job.get('stream_text'):
                deliver({**report, 'answer':job['stream_text']}, row['node'], partial=True)
                return
            job['stream_partial_text'] = ''  # a provider error message is not generated partial output
        if not primary: raise RuntimeError('No useful answer after bounded warm attempts')
        primary_node = row['node']
        job['selected_primary'] = primary_node
        job['preferred_primary'] = job['preferred_node']
        job['quality_primary_route'] = route
        job['primary_fallback_used'] = job['fallback_used']
        job['primary_route_reason'] = job.get('route_reason')
        job['primary_answer'] = task_result.answer(primary, primary_node)
        ask._advance(job, 'WORKER_COMPLETE', 'Primary answer preserved')
        if not review:
            deliver(primary, primary_node); return
        try:
            critics = choose(auto_route.availability_snapshot(force=True), 'critique',
                       exclusions=set(job.get('exclusions', ())) | {primary_node})
            if not critics: raise RuntimeError('No suitable resident independent critic')
            job['critic_node'] = critics[0]['node']
            critique, cut = stage(critics[0], ask._quality_critique_prompt(job['prompt'], primary['answer']),
                                  'critique', ask.QUALITY_CRITIC_SYSTEM)
            if not task_result.useful(critique) or cut: raise RuntimeError('Review failed or truncated')
            job['critique_status'] = 'COMPLETE'
        except Exception as exc:
            job['critique_status'] = 'FAILED'
            job['quality_stage_status']['critique'] = 'FAILED'
            job['quality_stage_status']['synthesis'] = 'SKIPPED_UNAVAILABLE'
            job['degradation_reason'] = str(exc)
            deliver(primary, primary_node, fallback=True, warning='Review unavailable; showing original answer.')
            return
        if review_policy:
            action, detail = review_policy(critique, primary)
            job['review_actionable'] = action
            if action is not True:
                deliver(primary, primary_node, fallback=action is None, warning=detail)
                return
        job['stream_text'] = job['stream_partial_text'] = ''
        try:
            finalizers = choose(auto_route.availability_snapshot(force=True), 'synthesis',
                          exclusions=job.get('exclusions', ()))
            if not finalizers: raise RuntimeError('No suitable resident finalizer')
            final, cut = stage(finalizers[0], ask._quality_synthesis_prompt(job['prompt'], primary['answer'], critique['answer']),
                               'synthesis', ask.QUALITY_SYNTHESIS_SYSTEM, stream=True)
            if not task_result.useful(final) or cut:
                if cut: job['partial_answer'] = task_result.answer(final, finalizers[0]['node'], True)
                raise RuntimeError('Finalization failed or truncated')
            if final_policy:
                revised = final_policy(final, primary)
                if revised is None:
                    deliver(primary, primary_node, warning='Review suggestions were not verified; original answer retained.')
                    return
                final = revised
            deliver(final, finalizers[0]['node'])
        except Exception as exc:
            if job.get('stream_text'):
                job['partial_answer'] = task_result.answer({'answer':job['stream_text']}, job.get('selected_node'), True)
            job['quality_stage_status']['synthesis'] = 'FAILED'
            job['degradation_reason'] = str(exc)
            deliver(primary, primary_node, fallback=True, warning='Finalization unavailable; showing original answer.')
    except Exception as exc:
        job['error'] = f'{type(exc).__name__}: {exc}'
        ask._advance(job, 'FAILED', job['error'])
    finally:
        job['total_latency_ms'] = job['route_elapsed_ms'] = round((time.monotonic()-started)*1000,1)
        job['task_result'] = task_result.contract(job)
        (ask._persist_quality if review else ask._persist_auto_route)(job, execution)
