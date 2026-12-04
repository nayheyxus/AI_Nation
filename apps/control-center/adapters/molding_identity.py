"""Exact, passive identity contracts. No file discovery, model or runtime I/O."""
from __future__ import annotations

import copy
import hashlib
import json
import re

from adapters.evidence_contracts import epoch, number, utc_now

SCHEMA = 1


class IdentityError(ValueError):
    """Only an explicit identity check may produce an identity diagnostic."""
    def __init__(self, code, message):
        if code not in {'IDENTITY_INCOMPLETE','IDENTITY_MISMATCH','ARTIFACT_HASH_MISMATCH','RUNTIME_IDENTITY_UNKNOWN'}:
            raise ValueError('identity error code')
        self.code = code
        super().__init__(message)

DIMENSIONS = ('GENERAL', 'CODING', 'POWERSHELL', 'FAST_TECHNICAL', 'RESEARCH',
              'CRITIQUE', 'REASONING', 'INSTRUCTION_FOLLOWING', 'WRITING',
              'LONG_CONTEXT', 'AI_NATION_GROUNDED', 'DEGENERATION', 'BEHAVIOR')
ROUTE_DIMENSIONS = {'general': 'GENERAL', 'coding': 'CODING', 'technical': 'FAST_TECHNICAL',
                    'research': 'RESEARCH', 'critique': 'CRITIQUE', 'writing': 'WRITING',
                    'instruction_following': 'INSTRUCTION_FOLLOWING', 'long_context': 'LONG_CONTEXT',
                    'grounding': 'AI_NATION_GROUNDED', 'powershell': 'POWERSHELL', 'reasoning': 'REASONING'}
MODEL_FIELDS = {'model_id', 'display_name', 'family', 'architecture', 'source_provenance',
                'artifact', 'format', 'quantization', 'mmproj', 'chat_template_sha256',
                'tokenizer_sha256', 'timestamp', 'provenance'}
# An omitted algorithm remains a legacy opaque hash; it is never silently v1.
MODEL_OPTIONAL_FIELDS = {'tokenizer_fingerprint_algorithm'}
SOURCE_KINDS = {'UPSTREAM_PROVEN', 'ARTIFACT_ONLY'}
DEPLOYMENT_FIELDS = {'model_identity_id', 'node', 'runtime_family', 'runtime_version', 'runtime_sha256',
                     'backend', 'device', 'host_ram_bytes', 'vram_bytes', 'context_tokens',
                     'parameters', 'served_template', 'timestamp', 'provenance'}
DEPLOYMENT_OPTIONAL_FIELDS = {'runtime_bundle'}
RUNTIME_BUNDLE_ALGORITHM = 'llama-cpp-windows-cuda-bundle-v1'
MAX_RUNTIME_COMPONENTS = 64
RUNTIME_COMPONENTS = {
    'llama-server.exe':'primary', 'llama-server-impl.dll':'server_implementation',
    'llama-common.dll':'common', 'mtmd.dll':'multimodal', 'llama.dll':'llama',
    'ggml.dll':'ggml', 'ggml-base.dll':'ggml_base', 'ggml-cuda.dll':'cuda_backend',
}


def runtime_bundle(value):
    """Canonical flat Windows CUDA distribution closure, never file discovery.

    v1 deliberately supports only this known layout. All shipped CPU variants
    are mandatory; the receipt checks their directory set independently.
    """
    def invalid():
        raise IdentityError('RUNTIME_IDENTITY_UNKNOWN', 'complete versioned runtime bundle required')
    if (not isinstance(value, dict) or set(value) != {'schema_version','algorithm','components'} or
            type(value.get('schema_version')) is not int or value['schema_version'] != 1 or
            value.get('algorithm') != RUNTIME_BUNDLE_ALGORITHM or
            not isinstance(value.get('components'), list) or
            not 9 <= len(value['components']) <= MAX_RUNTIME_COMPONENTS): invalid()
    components, seen = [], set()
    for component in value['components']:
        if not isinstance(component, dict) or set(component) != {'relative_path','role','size_bytes','sha256'}: invalid()
        path = component['relative_path']
        if (not isinstance(path, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,119}', path) or
                '..' in path): invalid()
        path = path.lower()  # Windows filename identity; reject case aliases.
        cpu = re.fullmatch(r'ggml-cpu-[a-z0-9][a-z0-9_.-]*\.dll', path) is not None
        role = 'cpu_backend' if cpu else RUNTIME_COMPONENTS.get(path)
        if (role is None or component['role'] != role or path in seen or
                type(component['size_bytes']) is not int or not 0 < component['size_bytes'] <= 64 * 1024**3 or
                not sha(component['sha256'])): invalid()
        seen.add(path)
        components.append({**component, 'relative_path':path})
    if not set(RUNTIME_COMPONENTS).issubset(seen) or not any(c['role'] == 'cpu_backend' for c in components): invalid()
    return {'schema_version':1, 'algorithm':RUNTIME_BUNDLE_ALGORITHM,
            'components':sorted(components, key=lambda c:c['relative_path'])}


def runtime_bundle_id(value):
    return 'rb_' + digest(runtime_bundle(value))


def require_runtime_bundle(profile):
    bundle = runtime_bundle(profile.get('runtime_bundle'))
    primary = next(c for c in bundle['components'] if c['role'] == 'primary')
    if (primary['sha256'] != profile.get('runtime_sha256') or
            profile.get('runtime_family') != 'llama.cpp' or profile.get('backend') != 'CUDA'):
        raise IdentityError('RUNTIME_IDENTITY_UNKNOWN', 'runtime bundle primary/family/backend mismatch')
    return bundle


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def strict_json(value):
    def pairs(items):
        result = {}
        for key, item in items:
            if key in result: raise ValueError('duplicate JSON key')
            result[key] = item
        return result
    def invalid(constant): raise ValueError('non-finite JSON constant')
    return json.loads(value, object_pairs_hook=pairs, parse_constant=invalid)


def digest(value):
    return hashlib.sha256(canonical(value).encode('utf-8')).hexdigest()


def sha(value):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value) is not None


def text(value, limit=1024):
    return isinstance(value, str) and 0 < len(value.strip()) <= limit


def bounded(value, limit=65536):
    try:
        if len(canonical(value).encode('utf-8')) > limit: raise ValueError('record exceeds bound')
    except (TypeError, RecursionError, OverflowError) as exc:
        raise ValueError('invalid JSON value') from exc
    return copy.deepcopy(value)


def provenance_gaps(provenance, fields, now):
    if not isinstance(provenance, dict): return ['provenance']
    gaps = []
    if provenance.get('method') not in ('operator_verified_manifest', 'authenticated_runtime_observation'):
        gaps.append('provenance.method')
    if not text(provenance.get('source')) or not text(provenance.get('reference')):
        gaps.append('provenance.source/reference')
    if epoch(provenance.get('observed_at')) is None or epoch(provenance['observed_at']) > epoch(now):
        gaps.append('provenance.observed_at')
    verified = provenance.get('verified_fields')
    if not isinstance(verified, list) or not set(fields).issubset(set(v for v in verified if isinstance(v, str))):
        gaps.append('provenance.verified_fields')
    return gaps


def artifact_gaps(value, prefix):
    if not isinstance(value, dict): return [prefix]
    return [prefix+'.'+key for key, ok in (
        ('filename', text(value.get('filename'))), ('sha256', sha(value.get('sha256'))),
        ('size_bytes', number(value.get('size_bytes'), integer=True) and value['size_bytes'] > 0)) if not ok]


def model_gaps(model, now=None):
    now = now or utc_now()
    if not isinstance(model, dict): return ['model']
    gaps = ['model.'+k for k in MODEL_FIELDS - {'artifact', 'mmproj', 'timestamp', 'provenance', 'source_provenance',
                                             'chat_template_sha256', 'tokenizer_sha256'} if not text(model.get(k))]
    gaps += artifact_gaps(model.get('artifact'), 'artifact')
    for key in ('chat_template_sha256', 'tokenizer_sha256'):
        if not sha(model.get(key)): gaps.append(key)
    if 'mmproj' not in model: gaps.append('mmproj (explicit null required when inapplicable)')
    elif model['mmproj'] is not None: gaps += artifact_gaps(model['mmproj'], 'mmproj')
    if epoch(model.get('timestamp')) is None or epoch(model['timestamp']) > epoch(now): gaps.append('timestamp')
    gaps += provenance_gaps(model.get('provenance'), ['artifact', 'source_provenance', 'tokenizer', 'chat_template', 'mmproj'], now)
    if set(model) - MODEL_FIELDS - MODEL_OPTIONAL_FIELDS: gaps.append('unknown model fields')
    if ('tokenizer_fingerprint_algorithm' in model and
            model['tokenizer_fingerprint_algorithm'] != 'gguf-tokenizer-kv-v1'):
        gaps.append('tokenizer_fingerprint_algorithm')
    source = model.get('source_provenance')
    if not isinstance(source, dict) or set(source) != {'kind', 'repository', 'revision'}:
        gaps.append('source_provenance typed schema')
    elif source['kind'] == 'ARTIFACT_ONLY':
        if source['repository'] is not None or source['revision'] is not None:
            gaps.append('artifact-only upstream claims must be explicitly null')
    elif source['kind'] == 'UPSTREAM_PROVEN':
        # Supported upstream is a full Git SHA-1 commit, not a branch, tag,
        # artifact SHA-256 or arbitrary nonempty text. Provenance remains an
        # explicit operator-verified assertion, not automatic upstream lookup.
        repository, revision = source['repository'], source['revision']
        if (not text(repository) or repository.startswith(('local:', 'sha256:')) or sha(repository)
                or not isinstance(revision, str) or not re.fullmatch('[a-f0-9]{40}', revision)
                or revision == (model.get('artifact') or {}).get('sha256')):
            gaps.append('proven upstream repository/full Git commit required')
    else:
        gaps.append('source_provenance kind')
    return sorted(gaps)


def model_identity_id(model):
    return 'mi_' + digest({k:v for k,v in model.items() if k not in ('timestamp', 'provenance')})


def deployment_gaps(profile, model, now=None):
    now = now or utc_now()
    if not isinstance(profile, dict): return ['deployment']
    gaps = []
    for key in ('node', 'runtime_family', 'runtime_version', 'backend'):
        if not text(profile.get(key)): gaps.append(key)
    if profile.get('model_identity_id') != model_identity_id(model): gaps.append('model_identity_id')
    if not sha(profile.get('runtime_sha256')): gaps.append('runtime_sha256')
    template = profile.get('served_template')
    if (not isinstance(template, dict) or set(template) != {'kind','key','sha256'} or
            template.get('kind') != 'GGUF_EMBEDDED' or
            not isinstance(template.get('key'), str) or
            not re.fullmatch(r'tokenizer\.chat_template(?:\.[a-z0-9_]+)*', template['key']) or
            not sha(template.get('sha256')) or template['sha256'] != model.get('chat_template_sha256')):
        gaps.append('explicit embedded served_template identity required; overrides unsupported')
    device = profile.get('device')
    if not isinstance(device, dict) or not all(text(device.get(k)) for k in ('id', 'name', 'kind')): gaps.append('device')
    for key in ('context_tokens', 'host_ram_bytes'):
        if not number(profile.get(key), integer=True) or profile[key] <= 0: gaps.append(key)
    if 'vram_bytes' not in profile or (profile['vram_bytes'] is not None and not number(profile['vram_bytes'], integer=True)):
        gaps.append('vram_bytes')
    if not isinstance(profile.get('parameters'), dict) or not profile['parameters']:
        gaps.append('parameters')
    if epoch(profile.get('timestamp')) is None or epoch(profile['timestamp']) > epoch(now): gaps.append('timestamp')
    gaps += provenance_gaps(profile.get('provenance'), ['runtime', 'device', 'context', 'parameters', 'node'], now)
    if set(profile) - DEPLOYMENT_FIELDS - DEPLOYMENT_OPTIONAL_FIELDS: gaps.append('unknown deployment fields')
    if 'runtime_bundle' in profile:
        try: require_runtime_bundle(profile)
        except IdentityError: gaps.append('runtime_bundle')
    return sorted(gaps)


def deployment_profile_id(profile):
    content = {k:v for k,v in profile.items() if k not in ('timestamp', 'provenance')}
    if 'runtime_bundle' in content: content['runtime_bundle'] = runtime_bundle(content['runtime_bundle'])
    return 'dp_' + digest(content)


def exact_profile(model, profile):
    """Extend Leap 2's exact-profile vocabulary; never equate a legacy alias."""
    result = {'model_id': model['model_id'], 'model_sha256': model['artifact']['sha256'],
            'quantization': model['quantization'], 'backend': profile['backend'],
            'runtime_version': profile['runtime_version'], 'node': profile['node'],
            'hardware': canonical(profile['device']), 'context': profile['context_tokens'],
            'settings': copy.deepcopy(profile['parameters']), 'model_identity_id': model_identity_id(model),
            'deployment_profile_id': deployment_profile_id(profile), 'runtime_sha256': profile['runtime_sha256']}
    if 'runtime_bundle' in profile: result['runtime_bundle_id'] = runtime_bundle_id(profile['runtime_bundle'])
    return result


def validate_exact(model, profile, now=None):
    gaps = model_gaps(model, now) + deployment_gaps(profile, model, now)
    if gaps: raise IdentityError('IDENTITY_INCOMPLETE', 'incomplete exact identity: ' + ', '.join(gaps))
    return exact_profile(model, profile)
