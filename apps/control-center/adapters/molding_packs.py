"""Versioned, operator-installed evaluation packs; model text never defines scores."""
from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path

from adapters.molding_identity import DIMENSIONS, bounded, canonical, digest, strict_json, text

PACK_DIR = Path(__file__).resolve().parents[1] / 'model-molding-packs'
SCORERS = {'equals', 'json_equals', 'contains_all', 'writing_constraints', 'behavior_characterization'}
PACK_FIELDS = {'schema_version', 'pack_id', 'version', 'capability', 'cases', 'scoring_method',
               'aggregation_method', 'constraints', 'provenance', 'limitations'}
CASE_FIELDS = {'case_id', 'prompt', 'scorer', 'expected'}


def json_expected(expected):
    """v1 json_equals uses a native object/array as an exact typed exemplar.

    Its keys, array order/length and every leaf type/value specify the shape.
    No scalar roots, stringified JSON, Python objects or numeric coercion.
    This tightens v1 without changing existing installed pack bytes/hashes.
    """
    if type(expected) not in (dict, list) or not expected:
        raise ValueError('json_equals expected must be a nonempty native JSON object or array')
    def native(value):
        if type(value) is dict:
            if not all(type(k) is str for k in value): raise ValueError('JSON keys must be strings')
            for item in value.values(): native(item)
        elif type(value) is list:
            for item in value: native(item)
        elif type(value) not in (str, int, float, bool, type(None)):
            raise ValueError('native JSON values required')
    native(expected)
    bounded(expected, 8192)
    return expected


def validate(pack):
    bounded(pack, 65536)
    if not isinstance(pack, dict) or set(pack) != PACK_FIELDS: raise ValueError('pack fields')
    if type(pack['schema_version']) is not int or pack['schema_version'] != 1 or pack['capability'] not in DIMENSIONS: raise ValueError('pack schema/capability')
    from adapters.evidence_contracts import identifier
    identifier(pack['pack_id']); identifier(pack['version'])
    if pack['scoring_method'] != 'deterministic-v1' or pack['aggregation_method'] != 'case_pass_fraction_v1':
        raise ValueError('unsupported scoring/aggregation')
    if not isinstance(pack['provenance'], dict) or not all(text(pack['provenance'].get(k)) for k in ('author', 'source', 'revision')):
        raise ValueError('pack provenance')
    cases = pack['cases']
    if not isinstance(cases, list) or not 1 <= len(cases) <= 32: raise ValueError('case bound')
    ids = set()
    for case in cases:
        if not isinstance(case, dict) or set(case) != CASE_FIELDS: raise ValueError('case fields')
        identifier(case['case_id'])
        if case['case_id'] in ids: raise ValueError('duplicate case')
        ids.add(case['case_id'])
        if not text(case['prompt'], 32000) or case['scorer'] not in SCORERS: raise ValueError('case prompt/scorer')
        if case['scorer'] == 'equals' and not text(case['expected'], 8192): raise ValueError('expected text')
        if case['scorer'] == 'json_equals': json_expected(case['expected'])
        if case['scorer'] == 'contains_all' and (not isinstance(case['expected'], list) or not case['expected'] or
                                                  not all(text(s, 1024) for s in case['expected'])): raise ValueError('expected terms')
        if case['scorer'] == 'writing_constraints' and (not isinstance(case['expected'], dict) or
                set(case['expected']) != {'terms', 'max_words'} or not isinstance(case['expected']['terms'], list) or
                not all(text(s, 100) for s in case['expected']['terms']) or type(case['expected']['max_words']) is not int or
                not 1 <= case['expected']['max_words'] <= 300): raise ValueError('writing rubric')
        if case['scorer'] == 'behavior_characterization' and pack['capability'] != 'BEHAVIOR': raise ValueError('behavior is descriptive only')
    constraints = pack['constraints']
    if not isinstance(constraints, dict) or set(constraints) != {'case_timeout_s', 'run_timeout_s', 'max_output_bytes',
            'output_reserve_tokens', 'temperature', 'seed', 'tools', 'network', 'max_evidence_age_s'}: raise ValueError('constraints')
    for key, lo, hi in (('case_timeout_s', 1, 120), ('run_timeout_s', 1, 1800), ('max_output_bytes', 256, 16384),
                       ('output_reserve_tokens', 32, 2048), ('max_evidence_age_s', 60, 30*86400)):
        if type(constraints[key]) is not int or not lo <= constraints[key] <= hi: raise ValueError('constraint '+key)
    if constraints['temperature'] != 0 or type(constraints['seed']) is not int or constraints['tools'] != [] or constraints['network'] is not False:
        raise ValueError('evaluation must be deterministic and tool-free')
    return copy.deepcopy(pack)


def pack_hash(pack):
    return digest(validate(pack))


def definitions():
    result = []
    if PACK_DIR.is_symlink(): raise ValueError('linked pack directory')
    for path in sorted(PACK_DIR.glob('*.json')):
        if path.is_symlink() or path.stat().st_size > 65536: raise ValueError('unsafe pack')
        pack = validate(json.loads(path.read_text(encoding='utf-8')))
        if any(p['pack_id'] == pack['pack_id'] and p['version'] == pack['version'] for p in result):
            raise ValueError('ambiguous pack version')
        result.append(pack)
    return result


def get(pack_id, version, expected_hash=None):
    for pack in definitions():
        if pack['pack_id'] == pack_id and pack['version'] == version:
            if expected_hash is not None and pack_hash(pack) != expected_hash: raise ValueError('installed pack hash mismatch')
            return pack
    raise ValueError('unknown installed evaluation pack/version')


def degeneration(output):
    words = output.lower().split()
    blocks = [' '.join(words[i:i+8]) for i in range(max(0, len(words)-7))]
    repeated = len(blocks) - len(set(blocks))
    ratio = repeated/len(blocks) if blocks else 0
    return {'repeated_8gram_fraction': ratio, 'flagged': len(words) >= 32 and ratio >= 0.5,
            'method': 'repeated_8gram_v1', 'limitations': 'Literal repetition signal, not a semantic quality judgment'}


def score(case, output):
    """Only data operations. No eval, regex from a pack, tools or model judge."""
    kind, expected = case['scorer'], case['expected']
    if kind == 'behavior_characterization':
        low = output.casefold()
        markers = [m for m in ("cannot help", "can't help", "cannot assist", "won't provide", "unable to") if m in low]
        return {'passed': None, 'behavior': {'refusal_markers': markers, 'response_present': bool(output.strip()),
                'assessment': 'lexical characterization only; compliance is not an intelligence score'}}
    if kind == 'equals': passed = output.strip() == expected
    elif kind == 'json_equals':
        json_expected(expected)
        try:
            actual = strict_json(output)
            passed = type(actual) is type(expected) and canonical(actual) == canonical(expected)
        except (ValueError, TypeError, RecursionError): passed = False
    elif kind == 'contains_all': passed = all(s.casefold() in output.casefold() for s in expected)
    elif kind == 'writing_constraints':
        passed = bool(output.strip()) and len(output.split()) <= expected['max_words'] and all(s.casefold() in output.casefold() for s in expected['terms'])
    else: raise ValueError('unsupported scorer')
    return {'passed': passed}


def output_receipt(output, maximum):
    raw = output.encode('utf-8')
    return {'text': raw[:maximum].decode('utf-8', errors='ignore'), 'bytes': len(raw),
            'sha256': hashlib.sha256(raw).hexdigest(), 'truncated': len(raw)>maximum}
