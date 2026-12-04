"""Opt-in same-origin Ghidra WORK bridge. Disabled unless operator-configured.

No catch-all forwarding, browser paths, model/provider client, or service control.
Case/target authority is re-read from the fixed accepted RE Lab context endpoint.
"""
import json, os
from pathlib import Path
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from re_lab_ghidra.core import Lab, Refusal, require, closed, encoded, schemas, IDENTITY, MAX_INPUT, work_root
from re_lab_ghidra.headless import HeadlessEngine
from re_lab_ghidra.integration import Integration, identifier

def current_context(case):
    from adapters.labs_bridge import LabsBridge
    identifier(case);bridge=LabsBridge()
    up=bridge.transport('GET',bridge.upstreams['re-lab']+'/investigations/'+case+'/collaboration/context',None,5)
    require(not up.failure and up.status==200,'CASE_CONTEXT_UNAVAILABLE')
    return json.loads(up.data)

def configured_service():
    config=os.environ.get('GHIDRA_WORK_CONFIG')
    if not config:return None
    p=Path(config);require(p.is_file() and p.stat().st_size<=16384,'WORK_CONFIG_INVALID')
    c=json.loads(p.read_bytes());closed(c,{'root','runtime_pin','cases','native_tools'},{'root','runtime_pin','cases'})
    require(type(c.get('native_tools',False)) is bool,'NATIVE_CONFIG_INVALID')
    require(type(c['cases']) is list and 0<len(c['cases'])<=32,'CASE_QUOTA')
    for case in c['cases']:identifier(case)
    root=work_root(c['root']);require((root/'GHIDRA_WORK_ONLY').is_file(),'WORK_ROOT_REQUIRED')
    pin=Path(c['runtime_pin']);require(pin.is_file() and pin.stat().st_size<=16384,'RUNTIME_PIN_REQUIRED')
    service=Integration(Lab(root,c['cases'],HeadlessEngine(json.loads(pin.read_bytes()))),current_context)
    service.native_enabled=c.get('native_tools',False)
    return service

def build_router(service=None,disabled_reason='WORK_GHIDRA_NOT_CONFIGURED',*,native_sessions=None):
    router=APIRouter(prefix='/api/ghidra')
    if service and getattr(service,'native_enabled',False) and native_sessions is None:
        from adapters.ghidra_native import Sessions
        native_sessions=Sessions(service)
    def dispatch(path,b,q):
        if path=='status':return {'runtime':service.lab.engine.available() if service else {'available':False,'kind':'UNAVAILABLE','reason':disabled_reason},'mode':'GHIDRA_ASSISTED_OPERATOR','real_qwen':'EXPERIMENTAL_OPT_IN' if native_sessions else 'PENDING','schemas':schemas(),'native_tools':{'enabled':native_sessions is not None,'mode':'GHIDRA_NATIVE_EXPERIMENTAL','reason':None if native_sessions else disabled_reason if service is None else 'NATIVE_TOOLS_NOT_CONFIGURED'}}
        require(service is not None,disabled_reason);lab=service.lab
        if path in ('tool-start','tool-job','tool-cancel'):
            require(native_sessions is not None,'NATIVE_TOOLS_NOT_CONFIGURED')
            if path=='tool-start':return native_sessions.start(b)
            if path=='tool-cancel':return native_sessions.cancel(b)
            closed(q,{'case','request','job'},{'case','request','job'})
            return native_sessions.get(q['case'],q['request'],q['job'])
        if path=='handoff':return service.handoff(b)
        if path=='start':return service.start(b)
        if path=='query':return service.query(b)
        if path=='investigation':return service.prepare(b)
        if path=='cancel':
            closed(b,{'case_id','job_id'},{'case_id','job_id'});service.job(b['case_id'],b['job_id']);return lab.cancel(b['case_id'],b['job_id'])
        if path=='notes':
            closed(b,{'case_id','selection','address','text','kind','reviewer'},{'case_id','selection','address','text','kind','reviewer'})
            service.binding(b['case_id'],b['selection']);return lab.note(b['case_id'],b['selection'],b['address'],b['text'],b['kind'],b['reviewer'])
        allowed={'list':{'case'},'job':{'case','job'},'original':{'case','artifact'},'export':{'case','job'},'function':{'case','job','address'}}[path]
        closed(q,allowed,allowed);case=q['case'];target=service.authorize(case)
        if path=='list':
            artifacts=[a for a in list(lab.artifacts.values()) if a['case_id']==case and a.get('target_id')==target]
            ids={a['artifact_id'] for a in artifacts}
            return {'artifacts':artifacts,'jobs':[lab.get(case,k) for k,j in list(lab.jobs.items()) if j['case_id']==case and j['artifact_id'] in ids]}
        if path=='original':service.artifact(case,q['artifact']);return lab.original(case,q['artifact'])
        j=service.job(case,q['job'])
        if path=='job':return j
        if path=='export':return {'record':j,'analysis':lab.analysis(j)}
        return lab.full_function(case,{k:j[k] for k in IDENTITY},q['address'])
    async def handle(request,path):
        try:
            origin=str(request.base_url).rstrip('/')
            if request.method=='POST':
                require(request.headers.get('origin')==origin and request.headers.get('x-ghidra-work')=='1','ORIGIN_REFUSED')
                require(request.headers.get('content-type')=='application/json','CONTENT_TYPE_REFUSED')
                chunks=bytearray()
                async for chunk in request.stream():
                    chunks.extend(chunk);require(len(chunks)<=MAX_INPUT*2,'BODY_BOUND')
                from re_lab_ghidra.native import strict_json
                b=strict_json(chunks)
            else:b={}
            require(len(request.query_params)==len(request.query_params.multi_items()),'DUPLICATE_QUERY')
            if request.method=='POST' or path=='status':require(not request.query_params,'QUERY_FIELDS_REFUSED')
            value=await run_in_threadpool(dispatch,path,b,dict(request.query_params))
            if isinstance(value,bytes):return Response(value,media_type='application/octet-stream',headers={'Cache-Control':'no-store'})
            return JSONResponse(value,headers={'Cache-Control':'no-store'})
        except Refusal as e:return JSONResponse({'error':e.code},status_code=503 if service is None else 422)
        except (ValueError,KeyError,TypeError):return JSONResponse({'error':'MALFORMED_REQUEST'},status_code=422)
        except Exception:return JSONResponse({'error':'GHIDRA_BRIDGE_FAILURE'},status_code=500)
    def endpoint(path):
        async def call(request:Request):return await handle(request,path)
        return call
    for path in ('status','list','job','original','export','function','tool-job'):router.add_api_route('/'+path,endpoint(path),methods=['GET'])
    for path in ('handoff','start','cancel','query','investigation','notes','tool-start','tool-cancel'):router.add_api_route('/'+path,endpoint(path),methods=['POST'])
    if native_sessions:router.add_event_handler('shutdown',native_sessions.close)
    if service:router.add_event_handler('shutdown',service.lab.close)
    return router

def default_router():
    try:return build_router(configured_service())
    except Exception:return build_router(disabled_reason='WORK_GHIDRA_CONFIGURATION_REFUSED')
