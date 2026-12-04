"""Typed Model Molding operations; no model-visible mutation registration."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr

from adapters import molding_gauntlet as gauntlet, molding_packs as packs
from adapters.model_molding import Operator, default_service
from adapters.molding_store import CorruptLedger


class BoundedRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()
        async def bounded_handler(request):
            if request.method in {'POST','PUT'}:
                body = bytearray()
                async for chunk in request.stream():
                    body.extend(chunk)
                    if len(body)>131072: raise HTTPException(413,'Model Molding request exceeds bound')
                request._body = bytes(body)
            try: return await handler(request)
            except CorruptLedger as exc: raise HTTPException(503,str(exc)) from None
            except PermissionError as exc: raise HTTPException(403,str(exc)) from None
            except LookupError as exc: raise HTTPException(404,str(exc)) from None
            except ValueError as exc: raise HTTPException(409,str(exc)) from None
            except RuntimeError as exc: raise HTTPException(423,str(exc)) from None
        return bounded_handler


class StrictBody(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)


class Inventory(StrictBody):
    model: dict
    deployment: dict
    reason: StrictStr = Field(min_length=1,max_length=2000)


class Preflight(StrictBody):
    facts: dict
    expected_revision: StrictInt = Field(ge=1)


class Run(StrictBody):
    pack_id: StrictStr = Field(min_length=1,max_length=128)
    version: StrictStr = Field(min_length=1,max_length=128)
    expected_hash: StrictStr = Field(pattern='^[a-f0-9]{64}$')
    expected_revision: StrictInt = Field(ge=1)


class Recommendation(StrictBody):
    run_ids: list[StrictStr] = Field(min_length=1,max_length=13)
    expected_revision: StrictInt = Field(ge=1)
    reason: StrictStr = Field(min_length=1,max_length=2000)
    supersedes: StrictStr | None = None


class Decision(StrictBody):
    decision: Literal['ADMIT','HOLD','REJECT']
    allowed_capabilities: list[StrictStr] = Field(max_length=13)
    expected_revision: StrictInt = Field(ge=1)
    reason: StrictStr = Field(min_length=1,max_length=2000)


class Apex(StrictBody):
    mold_id: StrictStr = Field(min_length=1,max_length=128)
    expected_revision: StrictInt = Field(ge=0)
    reason: StrictStr = Field(min_length=1,max_length=2000)


class Recovery(StrictBody):
    reason: StrictStr = Field(min_length=1,max_length=2000)


def authority(policy):
    """Attribute browser actions to one locally designated operator.

    Policy is installed out of band; no HTTP endpoint grants these roles.
    Qualification and lead-only decisions remain enforced by the service.
    """
    def authenticate():
        entries = policy()
        if not isinstance(entries,list) or len(entries)>16: raise HTTPException(503,'invalid operator policy')
        matched = []
        for entry in entries:
            if not isinstance(entry,dict) or entry.get('role') not in ('AI_NATION_LEAD','MODEL_LAB_OPERATOR'): continue
            if entry.get('designation') != 'local_control_center': continue
            if not all(isinstance(entry.get(k),str) and entry[k].strip() for k in ('principal','credential_id')): continue
            matched.append(Operator(entry['principal'],entry['role'],entry['credential_id']))
        if len(matched)!=1: raise HTTPException(403,'local operator is not uniquely designated for Model Lab authority')
        return matched[0]
    return authenticate


def build_router(service, authenticate):
    router = APIRouter(prefix='/api/model-molding',tags=['Dasher — Benchmark Mode'],route_class=BoundedRoute)

    @router.get('/status')
    def status():
        state = service.snapshot()
        enabled = service.driver is not None and getattr(service.driver, 'execution_enabled', False) is True
        return {'schema_version':1,'execution_enabled':enabled,
                'execution_reason':None if enabled else 'Live Gauntlet is disabled pending separate authorization and a reviewed resident-only driver.',
                'counts':{k:len(state[k]) for k in ('candidates','runs','molds')},
                'ready':sum(c['state']=='READY_FOR_GAUNTLET' for c in state['candidates'].values()),
                'evaluating':sum(r['state']=='EVALUATING' for r in state['runs'].values()),
                'authority':'EVALUATED != ADMITTED; only designated human operators decide', 'sequence':state['sequence']}

    @router.get('/candidates')
    def candidates(offset: int=Query(0,ge=0), limit: int=Query(50,ge=1,le=100)):
        values = list(service.snapshot()['candidates'].values())
        return {'candidates':values[offset:offset+limit],'total':len(values)}

    @router.get('/candidates/{cid}')
    def candidate(cid: str): return service.candidate(cid)

    @router.post('/candidates',status_code=201)
    def inventory(body: Inventory, operator=Depends(authenticate)):
        return service.inventory(body.model,body.deployment,operator,body.reason)

    @router.post('/candidates/{cid}/preflight')
    def check(cid: str, body: Preflight, operator=Depends(authenticate)):
        return service.preflight(cid,body.facts,body.expected_revision,operator)

    @router.get('/packs')
    def definitions(): return {'packs':[{**p,'definition_hash':packs.pack_hash(p)} for p in packs.definitions()]}

    @router.get('/runs')
    def runs(offset: int=Query(0,ge=0),limit: int=Query(50,ge=1,le=100)):
        values = list(service.snapshot()['runs'].values())
        return {'runs':values[offset:offset+limit],'total':len(values)}

    @router.get('/runs/{rid}')
    def run(rid: str): return service.run(rid)

    @router.post('/candidates/{cid}/gauntlet',status_code=201)
    async def create_run(cid: str, body: Run, operator=Depends(authenticate)):
        run = service.create_run(cid,body.pack_id,body.version,body.expected_hash,body.expected_revision,operator)
        return await gauntlet.execute(service,run['run_id'],service.driver)

    @router.post('/runs/{rid}/recover')
    def recover(rid: str,body: Recovery,operator=Depends(authenticate)):
        return service.recover(rid,operator,body.reason)

    @router.get('/comparison')
    def comparison(left: str,right: str):
        return gauntlet.comparison(service.run(left),service.run(right),service.now())

    @router.get('/molds')
    def molds(offset: int=Query(0,ge=0),limit: int=Query(50,ge=1,le=100)):
        values = list(service.snapshot()['molds'].values())
        return {'molds':values[offset:offset+limit],'total':len(values)}

    @router.get('/molds/{mid}')
    def mold(mid: str): return service.mold(mid)

    @router.post('/candidates/{cid}/mold-recommendations',status_code=201)
    def recommend(cid: str,body: Recommendation,operator=Depends(authenticate)):
        return service.recommend(cid,body.run_ids,body.expected_revision,operator,body.reason,body.supersedes)

    @router.post('/molds/{mid}/decisions',status_code=201)
    def decide(mid: str,body: Decision,operator=Depends(authenticate)):
        return service.decide(mid,body.decision,body.allowed_capabilities,body.expected_revision,operator,body.reason)

    @router.get('/apex')
    def apex(): return {'apex':service.apex()}

    @router.put('/apex/{capability}')
    def set_apex(capability: str,body: Apex,operator=Depends(authenticate)):
        return service.set_apex(capability,body.mold_id,body.expected_revision,operator,body.reason)

    @router.get('/history')
    def history(offset: int=Query(0,ge=0),limit: int=Query(50,ge=1,le=100)):
        events = service.ledger.read()
        return {'events':events[offset:offset+limit],'total':len(events)}

    return router


def default_router():
    def policy():
        import cc_config
        path = cc_config.CONTROL_CENTER_DIR/'model-molding-operators.json'
        if not path.exists(): return []
        if path.is_symlink() or path.stat().st_size>16384: raise HTTPException(503,'invalid operator policy')
        try: return json.loads(path.read_text(encoding='utf-8'))['operators']
        except (ValueError,KeyError,OSError): raise HTTPException(503,'operator policy unavailable') from None
    return build_router(default_service(),authority(policy))
