"""Deterministic compatibility checks over explicitly supplied operator evidence."""
from adapters.evidence_contracts import epoch, utc_now, number
from adapters.molding_identity import model_gaps, deployment_gaps, deployment_profile_id, bounded


def preflight(model, profile, facts, now=None):
    now = now or utc_now()
    bounded(facts)
    checks = []
    def check(name, ok, reason):
        checks.append({'check': name, 'status': 'PASS' if ok else 'BLOCKED', 'reason': reason})
    gaps = model_gaps(model, now) + deployment_gaps(profile, model, now)
    check('identity', not gaps, ', '.join(gaps) if gaps else 'Complete verified manifest and deployment provenance')
    at = epoch(facts.get('observed_at'))
    check('freshness', at is not None and 0 <= epoch(now)-at <= 300, 'Compatibility observation must be at most five minutes old')
    check('profile_binding', facts.get('deployment_profile_id') == deployment_profile_id(profile), 'Facts bind to this exact deployment')
    check('provenance', facts.get('source') == 'operator_verified_inventory' and bool(facts.get('reference')), 'Explicit operator inventory reference required')
    for name, value, field in (('format', model.get('format'), 'formats'), ('architecture', model.get('architecture'), 'architectures'),
                               ('runtime', profile.get('runtime_family'), 'runtime_families'), ('backend', profile.get('backend'), 'backends')):
        values = facts.get(field)
        check(name, isinstance(values, list) and value in values, 'Must be supported by the recorded compatibility inventory')
    memory = facts.get('memory', {})
    if not isinstance(memory, dict): memory = {}
    required, available = memory.get('required_bytes'), memory.get('available_bytes')
    check('memory_fit', number(required, integer=True) and required > 0 and number(available, integer=True)
          and required <= available and memory.get('verified') is True and bool(memory.get('reference')),
          'Verified deployment footprint including KV/runtime overhead must fit; artifact size alone is insufficient')
    capacity = facts.get('max_context_tokens')
    check('context', number(capacity, integer=True) and type(profile.get('context_tokens')) is int
          and capacity >= profile['context_tokens'], 'Intended context must fit the verified runtime configuration')
    check('tokenizer_template', facts.get('tokenizer_available') is True and facts.get('chat_template_available') is True,
          'Tokenizer and chat template availability must be explicit')
    check('mmproj', 'mmproj_required' in facts and (facts['mmproj_required'] is False or
          (facts['mmproj_required'] is True and model.get('mmproj') is not None and facts.get('mmproj_available') is True)),
          'Multimodal projection requirements must be resolved')
    check('known_incompatibilities', facts.get('known_incompatibilities') == [], 'Known incompatibilities must be inspected explicitly')
    check('node_suitability', facts.get('node_suitable') is True, 'Node suitability must be established')
    check('residence', facts.get('resident') is True and facts.get('runnable') is True,
          'Not resident/runnable means blocked; preflight never loads a model')
    return {'schema_version': 1, 'at': now, 'checks': checks, 'facts': facts,
            'state': 'READY_FOR_GAUNTLET' if all(c['status']=='PASS' for c in checks) else 'PREFLIGHT_BLOCKED',
            'authority': 'compatibility only; fresh admission and exact identity are required again at execution'}
