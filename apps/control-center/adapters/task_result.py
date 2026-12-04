"""Additive, provider-neutral task result. No I/O or lifecycle authority."""
from __future__ import annotations


def useful(report):
    return bool(report and report.get('ok') and str(report.get('answer') or '').strip())


def answer(report, node=None, partial=False):
    if not report or not str(report.get('answer') or '').strip():
        return None
    return {'text': report['answer'], 'node': node or report.get('worker'),
            'model': report.get('returned_model'),
            'configured_model': report.get('model'),
            'identity_evidence': 'provider_reported' if report.get('returned_model') else 'unknown',
            'partial': bool(partial or report.get('possibly_truncated') or report.get('finish_reason') == 'length')}


def contract(job):
    result = job.get('result') or {}
    final = job.get('final_answer')
    fallback = job.get('fallback_answer')
    partial = job.get('partial_answer')
    if not (final or fallback or partial) and result.get('answer'):
        a = answer(result, partial=job.get('state') == 'INTERRUPTED')
        if a['partial']: partial = a
        else: final = a
    if not partial and (job.get('stream_partial_text') or (job.get('state') in ('FAILED', 'INTERRUPTED') and job.get('stream_text'))):
        partial = {'text': job.get('stream_partial_text') or job['stream_text'],
                   'node': job.get('selected_node'), 'model': None,
                   'identity_evidence': 'unknown', 'partial': True}
    chosen = final or fallback or partial
    selected = job.get('selection') or ({'node':chosen.get('node'), 'model':chosen.get('model'),
                 'identity_evidence':chosen.get('identity_evidence'), 'reason':'Identity from the returned answer.'} if chosen else {})
    artifacts = {k: v for k, v in {'route': job.get('route_artifact'),
                 'run_id': result.get('run_id'), 'run_md': result.get('run_md')}.items() if v}
    return {'version': 1, 'task_id': job['id'], 'state': job['state'],
            'strategy': job.get('selected_strategy') or job.get('requested_mode', job.get('mode')),
            'selection': selected, 'stages': list(job.get('stages') or []),
            'conversation': job.get('conversation_envelope'), 'plan': job.get('plan'),
            'sources': job.get('local_sources', []), 'outcome': job.get('outcome'),
            'composition': job.get('composition'),
            'admission': job.get('admission', []),
            'primary_answer': job.get('primary_answer') or (final if job.get('mode') in ('X1_ONLY','SUPERBRAIN') else None), 'final_answer': final,
            'fallback_answer': fallback, 'partial_answer': partial,
            'warnings': list(dict.fromkeys((job.get('task_warnings') or []) + (result.get('warnings') or []) + (job.get('artifact_warnings') or []))),
            'degraded': bool(job.get('degraded') or fallback or partial or job.get('artifact_warnings')),
            'failure': job.get('error'), 'degradation_reason': job.get('degradation_reason'),
            'timings': {'total_ms': job.get('total_latency_ms') or job.get('route_elapsed_ms'),
                        'stages_ms': job.get('stage_latencies_ms') or {}},
            'artifacts': artifacts}
