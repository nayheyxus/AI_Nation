"""Conservative model capabilities. Curated suitability, not benchmark rankings.

Keys are served IDs in current configuration. An alias proves only that alias,
not a weight hash. Catalog listings and REINS configuration alone are not proof
of residence. Unknown/mismatched IDs fail closed; operator can curate later.
"""
from __future__ import annotations
import re

CAPABILITIES = {
    'x1-local': frozenset({'general', 'synthesis', 'critique'}),
    'qwen3.5-9b': frozenset({'general', 'coding', 'technical', 'critique', 'synthesis'}),
    'qwen3.8-27b-ud-iq2_xxs.gguf': frozenset({'general', 'research', 'critique', 'synthesis'}),
    'mlx-community/gemma-4-e2b-it-4bit': frozenset({'general', 'critique'}),  # Mac lab-brain default
    'ai-nation-qwen3-4b-mlx': frozenset({'general', 'critique'}),  # Mac Omarchy MLX (t1325u); normal chat only
    # Inkling Chat R1: general chat only, and only reachable through an explicit DESKTOP
    # request while it is the active Desktop engine (adapters/desktop_inkling). Not in any
    # preference list and never present in an AUTO snapshot.
    'inkling-2-mini-sq-10': frozenset({'general'}),
}
ROUTE_CAPABILITY = {'GENERAL': 'general', 'FAST_TECHNICAL': 'technical',
                    'CODING': 'coding', 'RESEARCH': 'research', 'CRITIQUE': 'critique'}

# Deliberate dispatch policy, not a measured speed/quality or precision ranking.
# GENERAL uses the curated 9B preset first, then the coordinator's local preset.
# Eligibility is always checked first; this never authorizes loading a preset.
GENERAL_PREFERENCE = ('qwen3.5-9b', 'x1-local',
                      'qwen3.8-27b-ud-iq2_xxs.gguf', 'mlx-community/gemma-4-e2b-it-4bit',
                      'ai-nation-qwen3-4b-mlx')
SPECIALIST_PREFERENCE = ('mlx-community/gemma-4-e2b-it-4bit', 'ai-nation-qwen3-4b-mlx', 'qwen3.5-9b',
                         'qwen3.8-27b-ud-iq2_xxs.gguf', 'x1-local')
NODE_TIEBREAK = ('X1', 'MSI', 'DESKTOP', 'MAC')

# Surprise-deny targets for nodes with forbid_surprise_model_swap.
# Binds independently of CAPABILITIES (adding an id to CAPABILITIES alone must
# not defeat the deny). When the forbid flag is set, these ids (plus any
# opt_in_models on the row) are refused for warm selection even if
# observed==configured. Standing cutover: remove the id from this set / from
# opt_in_models after changing the coordinator pin (or clear the forbid flag).
MAC_SURPRISE_DENY = frozenset({
    'lmstudio-community/qwen3.8-27b-mlx-4bit',
})

# Conservative English task hints over a bounded prefix. Mixed or absent hints
# stay GENERAL. Explicit caller capabilities take precedence over these hints.
TASK_HINT_LIMIT = 8192
TASK_HINTS = {
    'CODING': re.compile(r'\b(?:coding|debug|refactor)\b|\b(?:write|fix|review|implement|test)\b.{0,80}\b(?:code|function|python|javascript|typescript|sql|script|unit tests?)\b', re.I),
    'FAST_TECHNICAL': re.compile(r'\b(?:troubleshoot|diagnose|tcp|dns|http|network latency|technical explanation)\b', re.I),
    'RESEARCH': re.compile(r'\b(?:research|literature review|compare studies|survey the literature)\b', re.I),
    'CRITIQUE': re.compile(r'\b(?:critique|evaluate this argument|identify (?:the |its )?risks)\b', re.I),
}


def task_route(prompt):
    """No model call or lifecycle I/O; ambiguity safely retains GENERAL."""
    text = prompt[:TASK_HINT_LIMIT]
    matches = [route for route, hint in TASK_HINTS.items() if hint.search(text)]
    return matches[0] if len(matches) == 1 else 'GENERAL'


def candidates(snapshot, capability='general', *, override=None, exclusions=(), required_context=None):
    out = []
    for row in snapshot:
        node = row.get('node')
        from adapters.intelligence_admission import require_chat_fleet, note_rejection
        try:
            require_chat_fleet(node, row=row)
        except RuntimeError as exc:
            # IR1: record the check that actually refused (was a silent skip).
            note_rejection(node, 'CHAT_FLEET_POLICY', f'{type(exc).__name__}: {exc}')
            continue
        model = row.get('observed_model')
        if node in exclusions or (override and node != override):
            continue
        from external_execution import external_node
        if external_node(node) is not None:
            from adapters.intelligence_admission import assess
            if assess(row) != 'SELECTABLE':
                continue
        elif not (row.get('resident') is True and row.get('process_healthy') is True):
            note_rejection(node, 'NOT_RESIDENT_OR_UNHEALTHY', f"resident={row.get('resident')!r} process_healthy={row.get('process_healthy')!r}")
            continue
        model_cf = (model or '').casefold()
        configured_cf = str(row.get('configured_model') or '').casefold()
        # Flag-driven surprise deny BEFORE pin-equality so it can fire on its
        # own. Under forbid_surprise_model_swap, ids in MAC_SURPRISE_DENY or
        # opt_in_models are not warm-routable — even when observed==configured
        # (wrongly curated pin/CAPABILITIES). Explicit standing cutover: remove
        # the id from MAC_SURPRISE_DENY/opt_in_models after changing the pin
        # (or clear the forbid flag). Capabilities curation alone must not
        # defeat this rail. Flag off => this block is a no-op.
        if row.get('forbid_surprise_model_swap') is True and model:
            opt_in_cf = {str(m).casefold() for m in (row.get('opt_in_models') or [])}
            surprise = {s.casefold() for s in MAC_SURPRISE_DENY} | opt_in_cf
            if model_cf in surprise:
                note_rejection(node, 'SURPRISE_MODEL_DENIED', f'{model} is not warm-routable under forbid_surprise_model_swap')
                continue
        if not model or model_cf != configured_cf:
            note_rejection(node, 'MODEL_IDENTITY_MISMATCH', f"observed {model!r} != configured {row.get('configured_model')!r}")
            continue  # do not send an obsolete alias or its model-specific transport flags
        if capability not in CAPABILITIES.get(model_cf, ()):
            note_rejection(node, 'CAPABILITY_NOT_CURATED', f'{model} is not curated for {capability}')
            continue
        context = row.get('served_context')
        if required_context is not None and (not isinstance(context, int) or context < required_context):
            note_rejection(node, 'INSUFFICIENT_CONTEXT', f'served_context {context!r} < required {required_context}')
            continue
        evidence = 'chat_probe_pin' if row.get('chat_probe_ok') is True else 'loaded_endpoint'
        out.append({**row, 'reason': f'Healthy resident {model}; curated for {capability}.',
                    'identity_evidence': evidence, 'capability': capability})
    preference = GENERAL_PREFERENCE if capability == 'general' else SPECIALIST_PREFERENCE
    ranks = {model: rank for rank, model in enumerate(preference)}
    node_ranks = {node: rank for rank, node in enumerate(NODE_TIEBREAK)}
    return sorted(out, key=lambda row: (ranks.get(row['observed_model'].casefold(), len(ranks)),
                                         node_ranks.get(row['node'], len(node_ranks))))
