"""Passive first-live-proof plan and acceptance checkpoint verifier.

No ledger construction, mutation methods, network, driver execution or automatic
approval. Human operators perform each live step later in a reviewed service.
"""
from __future__ import annotations

from adapters import molding_identity as identity, molding_packs as packs

STEPS = (
    ('INVENTORY','Explicit operator inventory of the exact manifest; candidate must be INVENTORIED.'),
    ('IDENTITY_VALIDATION','Verify versioned tokenizer digest, file receipts, local/upstream distinction and exact deployment.'),
    ('PREFLIGHT','Record verified compatibility facts; candidate must be READY_FOR_GAUNTLET.'),
    ('NO_AUTO_ADMISSION','Verify no accepted Mold, no ADMIT decision and no Apex appointment.'),
    ('GAUNTLET','Explicitly authorize one small installed pack/hash against the already resident AVAILABLE model.'),
    ('EVALUATED','Inspect complete case receipts and exact lineage; candidate must be EVALUATED, never automatically ADMITTED.'),
    ('CANDIDATE_MOLD','Explicitly request a candidate Mold; candidate must be DECISION_PENDING and Mold RECOMMENDED.'),
    ('STILL_NOT_ADMITTED','Prove accepted evidence remains absent before the human decision.'),
    ('HUMAN_ADMIT','Separate authenticated human ADMIT with expected revision, reason and explicit capability scope.'),
    ('ACCEPTED_MOLD','Verify ADMITTED candidate and immutable ACCEPTED Mold with the human decision receipt.'),
    ('OPTIONAL_APEX','Optional separate explicit human appointment; safety/admission must still veto unavailable nodes.'),
)


def plan(model=None, deployment=None, *, pack_id='dasher-coding', version='1.0.0'):
    pack = packs.get(pack_id,version)
    gaps = ['model and deployment manifests not supplied']
    exact = None
    if model is not None and deployment is not None:
        gaps = identity.model_gaps(model) + identity.deployment_gaps(deployment,model)
        if model.get('tokenizer_fingerprint_algorithm') != 'gguf-tokenizer-kv-v1': gaps.append('versioned tokenizer fingerprint required')
        if not gaps: exact = identity.exact_profile(model,deployment)
    return {'schema_version':1,'mode':'dry_run_only','live_execution':False,'automatic_admission':False,
            'automatic_apex':False,'identity_gaps':gaps,'exact_profile':exact,
            'pack':{'pack_id':pack['pack_id'],'version':pack['version'],'sha256':packs.pack_hash(pack),
                    'case_count':len(pack['cases']),'constraints':pack['constraints'],'limitations':pack['limitations']},
            'steps':[{'step':index,'checkpoint':name,'instruction':instruction,'requires_human_action':True}
                     for index,(name,instruction) in enumerate(STEPS,1)],
            'stop_rule':'Any failed proof refuses the next step. This plan cannot execute or approve any step.'}


def checkpoint(state, candidate_id, phase, *, mold_id=None):
    """Read a Service snapshot; report verifiable governance facts without writes."""
    if phase not in {'INVENTORIED','READY_FOR_GAUNTLET','EVALUATED','DECISION_PENDING','ADMITTED'}:
        raise ValueError('checkpoint state')
    candidate = state['candidates'][candidate_id]
    molds = [m for m in state['molds'].values() if m['candidate_id']==candidate_id]
    decisions = [d for d in state['decisions'] if d['candidate_id']==candidate_id]
    accepted = [m for m in molds if m['acceptance'] is not None]
    admitted = [d for d in decisions if d['decision']=='ADMIT']
    checks = {'expected_state':candidate['state']==phase}
    if phase != 'ADMITTED':
        checks.update(no_accepted_mold=not accepted, no_admit_decision=not admitted,
                      no_apex=not any(a['mold_id'] in {m['mold_id'] for m in molds} for a in state['apex'].values()))
    else:
        selected = state['molds'].get(mold_id)
        checks['human_acceptance'] = bool(selected and selected['candidate_id']==candidate_id and
            selected['status']=='ACCEPTED' and selected['acceptance'] in admitted and
            selected['acceptance']['operator']['role'] in ('AI_NATION_LEAD','MODEL_LAB_OPERATOR'))
    return {'phase':phase,'passed':all(checks.values()),'checks':checks,'mutated':False}
