"""I2-E: append-only observations; never edits capability policy or PAIR history."""
import json
import re
from pathlib import Path
import cc_config
from adapters import intelligence_profiles as profiles


def record(job):
    stages = job.get('intelligence_stages', [])
    actual = [s for s in stages if s.get('called')]
    identities = [s.get('exact_profile') for s in actual]
    identity_complete = bool(identities) and all(profiles.complete(i) for i in identities)
    primary = (job.get('primary_answer') or {}).get('text')
    final = (job.get('final_answer') or {}).get('text')
    return {'task_id': job['id'], 'task_family': job.get('route_class'), 'strategy': job.get('plan', {}).get('strategy'),
            'participants': actual, 'identity_complete': identity_complete,
            'comparable': False, 'comparability_reason': 'Task outcomes are observations, not a controlled accepted evaluation pack',
            'retrieval_used': bool(job.get('local_sources')), 'source_ids': [s['source_id'] for s in job.get('local_sources', [])],
            'total_latency_ms': job.get('total_latency_ms'), 'stage_latencies_ms': job.get('stage_latencies_ms'),
            'truncated': bool(job.get('partial_answer')), 'degraded': bool(job.get('degraded')),
            'retries': 0 if job.get('composition') else max(0, sum(s.get('stage') == 'primary' for s in actual)-1),
            'reviewer_actionable_issue': job.get('review_actionable'),
            'finalizer_changed_answer': final != primary if final and primary else None,
            'quality_improved': None, 'user_override': job.get('node_override'), 'user_rating': None,
            'policy_feedback': 'operator review only'}


def persist(job):
    value = record(job);job['outcome'] = value
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', job['id']): raise ValueError('Unsafe task id')
    p = cc_config.RUNS_DIR / 'intelligence' / 'outcomes' / (job['id'] + '.json')
    if not p.resolve().is_relative_to(cc_config.RUNS_DIR.resolve()) or p.is_symlink(): raise ValueError('Unsafe outcome path')
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open('x', encoding='utf-8') as f: json.dump(value, f, ensure_ascii=False, indent=2)
