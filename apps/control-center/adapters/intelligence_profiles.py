"""I2-C/I2-E: exact-profile acceptance, never alias-based numeric invention."""
import json
import math
import re
from pathlib import Path
import cc_config

IDENTITY = ('model_id', 'model_sha256', 'quantization', 'backend', 'runtime_version', 'node', 'hardware', 'context', 'settings')
DIMENSIONS = ('general', 'coding', 'technical', 'research', 'critique', 'synthesis', 'instruction_following',
              'long_context', 'summarization', 'writing', 'grounding', 'degeneration', 'truncation', 'latency_ms', 'ttft_ms', 'decode_rate')
TIERS = ('CURATED', 'MEASURED', 'ACCEPTED', 'INSUFFICIENT', 'UNKNOWN')


def complete(identity):
    return (isinstance(identity, dict) and all(identity.get(k) is not None for k in IDENTITY)
            and all(isinstance(identity.get(k), str) and identity[k].strip() for k in ('model_id','quantization','backend','runtime_version','node','hardware'))
            and bool(re.fullmatch(r'[a-f0-9]{64}', str(identity.get('model_sha256', ''))))
            and type(identity.get('context')) is int and identity['context'] > 0
            and isinstance(identity.get('settings'), dict))


def records():
    # Fixed operator-owned publication file. No model/API write route to it.
    p = cc_config.CONTROL_CENTER_DIR / 'intelligence-capabilities.json'
    try:
        if p.is_symlink() or p.stat().st_size > 128_000: return []
        value = json.loads(p.read_text(encoding='utf-8'))
        rows = value.get('records', []) if isinstance(value, dict) else []
        return rows[:128] if isinstance(rows, list) else []
    except (OSError, ValueError, TypeError): return []


def accepted(row, capability, entries=None):
    # Molding is a read-only consumer. It rechecks admission and fresh exact
    # runtime provenance; missing/invalid evidence keeps the Leap 2 fallback.
    if entries is None:
        from adapters.model_molding import accepted_evidence
        molding = accepted_evidence(row, capability)
        if molding is not None: return molding
    identity = row.get('exact_profile')
    if not complete(identity) or identity['model_id'] != row.get('observed_model') or identity['node'] != row.get('node'): return None
    if row.get('served_context') != identity['context']: return None
    for rec in records() if entries is None else entries:
        if not isinstance(rec, dict): continue
        if rec.get('tier') != 'ACCEPTED' or rec.get('comparable') is not True: continue
        if not rec.get('approved_by') or not rec.get('evaluation_pack') or not rec.get('evaluation_version') or not rec.get('timestamp'): continue
        if rec.get('identity') != identity: continue
        dimensions = rec.get('dimensions')
        if not isinstance(dimensions, dict): continue
        rating = dimensions.get(capability)
        if not isinstance(rating, dict) or rating.get('eligible') is not True: continue
        if any(type(v) is float and not math.isfinite(v) for v in rating.values()): continue
        # Ranking uses an explicit accepted policy priority, not synthetic quality.
        priority = rec.get('policy_priority')
        if type(priority) is not int or not 0 <= priority <= 100: continue
        return {'evidence_id': rec.get('id'), 'tier': 'ACCEPTED', 'identity': identity,
                'dimension': capability, 'measurement': rating, 'policy_priority': priority,
                'evaluation_pack': rec['evaluation_pack'], 'evaluation_version': rec['evaluation_version']}
    return None


def rank(rows, capability, entries=None):
    out = []
    for row in rows:
        evidence = accepted(row, capability, entries)
        out.append({**row, 'capability_evidence': evidence or {'tier': 'CURATED', 'dimension': capability, 'measurement': None}})
    return sorted(out, key=lambda r: (0 if r['capability_evidence']['tier'] == 'ACCEPTED' else 1,
                                     r['capability_evidence'].get('policy_priority', 101)))
