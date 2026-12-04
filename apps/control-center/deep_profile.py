"""Explicit, disabled-by-default Deep selection; never an automatic route."""
import json
import os
from pathlib import Path

MODE = 'DEEP_LOCAL'
ALIAS = 'deepseek-v41-flash-x1'
ENDPOINT = 'http://127.0.0.1:18084/v1'
NODE = 'X1'


def limits(p):
    """Only the reviewed 512-context reply experiments; no arbitrary expansion."""
    value = p.get('limits', {})
    if not isinstance(value, dict) or set(value) - {'context_tokens', 'output_tokens'}:
        raise ValueError('DEEP_PROFILE_LIMITS: unknown limits')
    context = value.get('context_tokens', 512)
    output = value.get('output_tokens', 8)
    if type(context) is not int or context != 512:
        raise ValueError('DEEP_PROFILE_LIMITS: context must remain 512')
    if type(output) is not int or output not in (8, 32, 64):
        raise ValueError('DEEP_PROFILE_LIMITS: output must be 8, 32 or 64')
    return dict(context_tokens=context, output_tokens=output)


def profile():
    path = os.environ.get('CC_DEEP_PROFILE_PATH')
    if not path:
        return None
    p = json.loads(Path(path).read_text(encoding='utf-8'))
    if not isinstance(p, dict):
        raise ValueError('DEEP_PROFILE_SCHEMA: root must be a JSON object')
    if p.get('enabled') is not True:
        return None
    if p.get('schema') != 1:
        raise ValueError('DEEP_PROFILE_SCHEMA: expected 1')
    for key in ('runtime_dir', 'model_dir', 'identity_file', 'evidence_dir'):
        if not isinstance(p.get(key), str) or not Path(p[key]).is_absolute():
            raise ValueError('DEEP_PROFILE_PATH: '+key)
    limits(p)
    return p


def selectable():
    # A broken optional profile cannot break the existing models/config page.
    try:
        return profile() is not None
    except (ValueError, OSError):
        return False


def mode():
    bound = limits(profile() or {})
    return dict(id=MODE, label='Deep (X1)', wired=True, strategy='deep_local',
                description='DeepSeek V4.1 Flash on X1. Experimental single prompts, no history; '
                            f"512-token context, {bound['output_tokens']}-token output, no tools or fallback.")
