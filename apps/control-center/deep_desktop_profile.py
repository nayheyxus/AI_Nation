"""Desktop Deep (Slice C): explicit, disabled-by-default CC mode DEEP_DESKTOP.

Never the X1 DEEP_LOCAL mode, never Auto, no fallback, no tools. The mode is
listed (once) only when CC_DEEP_DESKTOP_PROFILE_PATH names an enabled profile
that passes the same fail-closed checks REINS applies. Slice C ships the mode
as NOT WIRED (no CC runner): requests are owned by REINS on the Desktop and the
CC -> REINS route is a later slice.
"""
import json
import os
from pathlib import Path

MODE = 'DEEP_DESKTOP'
LABEL = 'Deep (Desktop)'
ENV = 'CC_DEEP_DESKTOP_PROFILE_PATH'
NODE = 'DESKTOP'
SCHEMA = 'ain.desktop-deep-profile/1'
PROFILE_ID = 'desktop-deep-v41-iq1s'
BUNDLE_ID = 'deepseek-v41-flash-1017-ud-iq1s+llama-b11985-noprefetch-r0'
MANIFEST_ID = 'desktop-deep-r0-corrected2'
ENDPOINT = '127.0.0.1:18080'
MODEL = {'revision': '66759cfe1316e3d388898daa34fdc134b3f825d9',
         'alias': 'deepseek-v4.1-flash-1017-ud-iq1_s',
         'path': r'<local-path>\DeepSeek-V4.1-Flash-1017-UD-IQ1_S'
                 r'\DeepSeek-V4.1-Flash-1017-UD-IQ1_S-00001-of-00005.gguf'}
RUNTIME = {'build': 11985, 'commit': '6f4cc4d72',
           'root': r'<local-path>\DEEPSEEK-DESKTOP-RUNTIME-OPT-R0\runtime-noprefetch',
           'exe_sha256': '2c86c04bb32b226d6f8a0d37be021cfa2b5dec0a9a57327f7eb062ca7f106b94',
           'dll_sha256': '730bb6d2cf5da8d211fe47b6428e4ac9f1a83cd8d35c059175eb45278ec2a662',
           'threads': 8, 'batch_threads': 8}
LIMITS = {'context_tokens': 512, 'output_tokens': 64, 'parallel': 1}
TOP = {'schema', 'profile_id', 'bundle_id', 'manifest_id', 'enabled', 'work_only', 'selection',
       'model', 'runtime', 'endpoint', 'limits', 'reasoning', 'tools', 'fallback', 'auto_route'}


def _fail(code):
    raise ValueError('DEEP_DESKTOP_PROFILE_' + code)


def validate(p):
    if not isinstance(p, dict):
        _fail('SCHEMA: root must be a JSON object')
    if set(p) != TOP:
        _fail('SCHEMA: keys')
    if p['schema'] != SCHEMA:
        _fail('SCHEMA: version')
    for key, want in (('profile_id', PROFILE_ID), ('bundle_id', BUNDLE_ID),
                      ('manifest_id', MANIFEST_ID)):
        if not isinstance(p[key], str) or not p[key]:
            _fail('IDENTITY: ' + key)
        if p[key] != want:
            _fail('UNKNOWN_ID: ' + key)
    if p['enabled'] not in (True, False) or p['work_only'] is not True \
            or p['selection'] != 'explicit':
        _fail('SELECTION')
    for key in ('reasoning', 'tools', 'fallback', 'auto_route'):
        if p[key] is not False:
            _fail('FLAG: ' + key)
    if not isinstance(p['model'], dict) or p['model'] != MODEL:
        _fail('IDENTITY: model')
    if not isinstance(p['runtime'], dict) or set(p['runtime']) != set(RUNTIME) or \
            any(p['runtime'][k] in (None, '') for k in RUNTIME) or p['runtime'] != RUNTIME:
        _fail('PINS: runtime')
    if p['endpoint'] != ENDPOINT:
        _fail('ENDPOINT')
    lim = p['limits']
    if not isinstance(lim, dict) or set(lim) != set(LIMITS) or \
            any(type(lim[k]) is not int for k in LIMITS) or lim != LIMITS:
        _fail('LIMITS')
    return p


def profile():
    path = os.environ.get(ENV)
    if not path:
        return None
    p = validate(json.loads(Path(path).read_text(encoding='utf-8')))
    return p if p['enabled'] is True else None


def selectable():
    # A broken optional profile cannot break mode enumeration.
    try:
        return profile() is not None
    except (ValueError, OSError):
        return False


def mode():
    return dict(id=MODE, label=LABEL, wired=False, strategy='deep_desktop', node=NODE,
                auto=False, fallback=False, tools=False,
                description='DeepSeek V4.1 Flash on the Desktop (REINS-owned). Explicit '
                            'selection only, single prompts; 512-token context, 64-token '
                            'output, no thinking, tools or fallback.')
