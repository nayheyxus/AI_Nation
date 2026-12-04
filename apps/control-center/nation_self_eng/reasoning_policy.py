"""Availability-only FAST/DEEP/SUPERBRAIN policy. No lifecycle operations."""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class AvailableModel:
    profile: str
    provider_id: str
    model: str
    base_url: str
    context_limit: int
    ready: bool
    held_session: bool = False
    historical_success: float | None = None


def select_model(models, *, requested_depth='AUTO', context_size=0, prior_failures=0,
                 complexity='routine', allow_fallback=False):
    if requested_depth not in {'AUTO', 'FAST', 'DEEP', 'SUPERBRAIN'}:
        raise ValueError('invalid_depth')
    desired = requested_depth
    if desired == 'AUTO':
        desired = 'SUPERBRAIN' if complexity == 'major' else (
            'DEEP' if prior_failures or complexity in {'architecture', 'multi_file', 'debugging'} else 'FAST')
    profiles = [desired]
    if allow_fallback:
        profiles += [p for p in ('DEEP', 'FAST') if p != desired]
    for profile in profiles:
        options = [m for m in models if m.profile == profile and m.ready
                   and m.context_limit >= context_size
                   and (profile != 'SUPERBRAIN' or m.held_session)]
        options.sort(key=lambda m: (-(m.historical_success if m.historical_success is not None else -1), m.provider_id))
        if options:
            return {'status': 'AVAILABLE', 'requested_profile': desired,
                    'selected': options[0], 'fallback': profile != desired,
                    'lifecycle_actions': []}
    return {'status': 'SUPERBRAIN_REQUIRED_NOT_AVAILABLE' if desired == 'SUPERBRAIN' else desired + '_NOT_AVAILABLE',
            'requested_profile': desired, 'selected': None, 'fallback': False, 'lifecycle_actions': []}
