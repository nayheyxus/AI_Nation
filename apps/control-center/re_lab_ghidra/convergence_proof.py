"""R1 merged frontend -> actual same-origin bridge -> genuine benign Ghidra.

Only case transport is synthetic. No fabricated Ghidra result/model answer.
All Ghidra calls use the same FastAPI router registered by server.py.
"""
import argparse,ast,json,socket,threading,time
from pathlib import Path
import uvicorn
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from playwright.sync_api import sync_playwright
from .core import Lab,IDENTITY,encoded,require,digest,Refusal
from .fixture import binary
from .headless import HeadlessEngine
from .integration import Integration
from adapters.re_lab_ghidra import build_router

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--root',required=True);ap.add_argument('--out',required=True);ap.add_argument('--pin',required=True);a=ap.parse_args()
    root=Path(a.root).resolve();require(not root.exists(),'FRESH_ROOT_REQUIRED');root.mkdir(parents=True);(root/'GHIDRA_WORK_ONLY').touch()
    out=Path(a.out).resolve();out.mkdir(parents=True,exist_ok=True);(out/'benign-r0.elf').write_bytes(binary())
    targets={'CASE-SYN-A':'TARGET-A','CASE-SYN-B':'TARGET-B'}
    lab=Lab(root,targets,HeadlessEngine(json.loads(Path(a.pin).read_bytes())))
    service=Integration(lab,lambda c:{'packet':{'investigation_id':c,'target':{'target_id':targets[c]}}})
    cc=Path(__file__).resolve().parent.parent;proofs=cc/'tools/relab-r1-case-proof';values={}
    for n in ast.parse((proofs/'scrappy_unified_r0_proof.py').read_text(encoding='utf8')).body:
        if isinstance(n,ast.Assign) and isinstance(n.value,ast.Constant):
            for t in n.targets:
                if isinstance(t,ast.Name):values[t.id]=n.value.value
    fixture=(proofs/'scrappy_unified_r0_page.js').read_text(encoding='utf8')
    app=FastAPI();app.include_router(build_router(service));app.mount('/static/future-modules',StaticFiles(directory=str(cc/'static/future-modules')))
    sock=socket.socket();sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    server=uvicorn.Server(uvicorn.Config(app,host='127.0.0.1',port=port,log_level='error',access_log=False));thread=threading.Thread(target=server.run,kwargs={'sockets':[sock]});thread.start()
    while not server.started:time.sleep(.02)
    origin='http://127.0.0.1:'+str(port);checks=[];errors=[];blocked=[]
    def check(name,ok):
        checks.append({'name':name,'pass':bool(ok)});print(('PASS ' if ok else 'FAIL ')+name,flush=True);require(ok,'PROOF_'+name)
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch();ctx=browser.new_context(viewport={'width':1900,'height':1150},service_workers='block')
            def route(r):
                if r.request.url.startswith(origin+'/'):r.continue_()
                else:blocked.append(r.request.url);r.abort()
            ctx.route('**/*',route)
            ctx.add_init_script('window.__ghFetch=window.fetch.bind(window);'+fixture+'''
              const syntheticFetch=window.fetch;
              window.fetch=(u,i)=>new URL(typeof u==='string'?u:u.url,location.href).pathname.startsWith('/api/ghidra/')?window.__ghFetch(u,i):syntheticFetch(u,i);
              window.__serialCalls=0;Object.defineProperty(navigator,'serial',{value:{requestPort(){__serialCalls++;throw Error('FORBIDDEN');},getPorts(){__serialCalls++;throw Error('FORBIDDEN');}},configurable:true});
              window.__RC_UNIFIED_OPTS={avatarIdle:false};
            ''')
            page=ctx.new_page();page.set_default_timeout(10000);page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(origin+'/static/future-modules/re-lab-case.html');page.evaluate(values['SETUP_CASES'])
            page.evaluate("() => {__M.cases['CASE-SYN-A'].packet.target.target_id='TARGET-A';__M.cases['CASE-SYN-B'].packet.target.target_id='TARGET-B';__RC_APP.openCase('CASE-SYN-A');}")
            page.wait_for_function("__RC_APP._state.context?.packet?.target?.target_id==='TARGET-A'")
            page.click('[data-act="tab"][data-arg="cleanroom"]');page.fill('#cr-new-name','Benign Ghidra convergence');page.click('[data-act="cr-new"]')
            page.set_input_files('#cr-file',str(out/'benign-r0.elf'));page.wait_for_function('!!__RC_CLEANROOM_CTL._view.selId')
            handoff=page.evaluate('__RC_CLEANROOM_CTL.ghidraSelection(__RC_CLEANROOM_CTL._view.selId)')
            (out/'cleanroom-selection.json').write_bytes(encoded({k:v for k,v in handoff.items() if k!='bytes_base64'}))
            check('Cleanroom establishes exact fixture hash and length',handoff['sha256']==digest(binary()) and handoff['byte_length']==1280)
            check('no implicit native upload or start',not lab.artifacts and not lab.jobs)
            page.screenshot(path=str(out/'01-cleanroom-selected-binary.png'),full_page=True)
            page.click('[data-act="cr-ghidra"]');page.wait_for_selector('.gh-integrated .gh-banner:has-text("PINNED GHIDRA")')
            check('Field Station case navigation and RPG dock remain visible',page.locator('.rc-left').is_visible() and page.locator('.fs-companion').is_visible() and page.locator('.fs-companion .rsa-box').is_visible())
            check('analysis still requires explicit approval',page.locator('[data-gh="start"]').is_disabled() and not lab.jobs)
            page.evaluate("() => {const c=__RC_CLEANROOM_CTL,e=c._store().sessions.find(x=>x.bytesById[c._view.selId]);window.__savedBinary=e.bytesById[c._view.selId];delete e.bytesById[c._view.selId];}")
            page.check('[data-field="approved"]');page.click('[data-gh="start"]');page.wait_for_selector('.gh-status:has-text("bytes unavailable")')
            check('bytes removed after review cannot be uploaded or analyzed',not lab.artifacts and not lab.jobs)
            page.evaluate("() => {const c=__RC_CLEANROOM_CTL,e=c._store().sessions.find(x=>x.session.artifacts.some(a=>a.id===c._view.selId));e.bytesById[c._view.selId]=window.__savedBinary;}")
            page.evaluate("() => {window.__beforeHandoffFetch=window.fetch;window.fetch=async(u,i)=>{const r=await __beforeHandoffFetch(u,i);if(String(u).endsWith('/handoff')){window.__handoffHeld=true;await new Promise(resolve=>window.__releaseHandoff=resolve);}return r;};}")
            page.click('[data-gh="start"]');page.wait_for_function('window.__handoffHeld===true')
            check('transfer alone cannot launch a native analysis',len(lab.artifacts)==1 and not lab.jobs)
            page.evaluate("__RC_APP.openCase('CASE-SYN-B')");page.wait_for_function("__RC_APP._state.context?.packet?.target?.target_id==='TARGET-B'")
            page.evaluate("__RC_APP.openCase('CASE-SYN-A')");page.wait_for_function("__RC_APP._state.context?.packet?.target?.target_id==='TARGET-A'")
            page.evaluate('() => {window.__releaseHandoff();window.fetch=window.__beforeHandoffFetch;}');page.wait_for_timeout(100)
            check('A B A late transfer cannot start analysis or restore old view',not lab.jobs and page.locator('.gh-integrated').count()==0)
            page.click('[data-act="tab"][data-arg="cleanroom"]');page.click('[data-act="cr-ghidra"]');page.wait_for_selector('.gh-banner:has-text("PINNED GHIDRA")')
            page.check('[data-field="approved"]');page.click('[data-gh="start"]');page.wait_for_selector('[data-gh="function"]',timeout=160000)
            job=next(iter(lab.jobs.values()));selection={k:job[k] for k in IDENTITY}
            (out/'job-record.json').write_bytes(encoded(job))
            check('genuine headless job succeeds through merged bridge',job['state']=='SUCCEEDED' and job['engine']=='GHIDRA')
            check('case target and acquisition provenance preserved',job['target_id']=='TARGET-A' and job['cleanroom']['artifact_id']==handoff['artifact_id'] and job['cleanroom']['acquisition']==handoff['acquisition'])
            check('native project created',bool(list(lab.directory(job).glob('project/*.gpr'))))
            page.click('[data-gh="function"][data-address="00400120"]');page.wait_for_selector('.gh-code:has-text("+ 7")',timeout=160000)
            check('genuine checksum decompilation shown','param_1' in page.locator('.gh-code').first.inner_text())
            page.click('[data-gh="callers"]');page.wait_for_selector('.gh-result:has-text("00400100")')
            check('actual caller and original source identity visible','provenance_sha256' in page.locator('.gh-result').inner_text())
            page.screenshot(path=str(out/'02-integrated-real-analysis.png'),full_page=True)
            page.locator('.gh-header').scroll_into_view_if_needed();page.screenshot(path=str(out/'02b-analysis-with-scrappy-dock.png'))
            page.fill('[data-field="query"]','GHIDRA_R0_BENIGN_FIXTURE');page.click('[data-gh="strings"]');page.wait_for_selector('.gh-result:has-text("GHIDRA_R0_BENIGN_FIXTURE")')
            check('known genuine string recovered',True)
            page.click('[data-gh="prepare"]');page.wait_for_selector('[data-gh="ask"]')
            check('explicit Ghidra-assisted context review',page.locator('.gh-review').inner_text().find('/ 2048 UTF-8 bytes')>=0)
            page.select_option('[data-field="kind"]','review-proposal');page.fill('[data-field="note"]','Proposed finding: the benign checksum reads a byte and adds seven. Derived static analysis, not confirmed device evidence.')
            page.fill('[data-field="reviewer"]','Convergence proof operator');page.click('[data-gh="note"]');page.wait_for_selector('[data-gh="badgerbook"]');page.click('[data-gh="badgerbook"]')
            page.wait_for_selector('.gh-status:has-text("unverified research note")')
            journal=page.evaluate("AINationRELabScrappyJournal.JournalStore().load('CASE-SYN-A')")
            note=journal['entries'][-1];(out/'badgerbook-proposal.json').write_bytes(encoded(note))
            check('proposal remains unverified with Cleanroom provenance',note['source_provenance']['case_fabric_status']=='NOT_ADMITTED' and note['source_provenance']['cleanroom']['sha256']==handoff['sha256'])
            page.locator('.gh-review').scroll_into_view_if_needed();page.screenshot(path=str(out/'03-review-question-and-proposal.png'))
            page.click('[data-gh="ask"]');page.wait_for_function('__M.caseAsks.length===1')
            requests=page.evaluate('__M.caseAsks');(out/'operator-question-submission.json').write_bytes(encoded(requests))
            check('existing case ask receives exact bounded question',requests[0]['id']=='CASE-SYN-A' and 0<requests[0]['bytes']<=2048)
            page.evaluate('__M.caseAsks[0].release(false)') # Explicit refusal: never fabricate a model answer.
            page.wait_for_function('!__RC_APP._state.asking')
            check('no fabricated AI completion or general tools',page.evaluate("__M.posts.length===0 && !__M.cases['CASE-SYN-A'].conversation.some(x=>String(x.turn_id).startsWith('syn-a-'))"))
            page.click('[data-act="ghidra-open"]');page.wait_for_function("document.querySelector('[data-field=job]').options.length>1")
            page.select_option('[data-field="job"]',job['job_id']);page.wait_for_selector('[data-gh="function"]')
            page.check('[data-field="approved"]');page.click('[data-gh="start"]');page.wait_for_selector('[data-gh="function"]')
            check('repeat analysis reuses exact job cache',len(lab.jobs)==1)
            page.select_option('[data-field="artifact"]','')
            check('manual artifact switch clears prior analysis and approval',page.locator('.gh-code').count()==0 and not page.locator('[data-field="approved"]').is_checked() and page.locator('[data-gh="start"]').is_disabled())
            page.select_option('[data-field="job"]',job['job_id']);page.wait_for_selector('[data-gh="function"]')
            page.evaluate('''() => {const original=window.fetch;window.fetch=async(u,i)=>{const r=await original(u,i);if(String(u).endsWith('/query')&&i&&JSON.parse(i.body).call.name==='ghidra.decompile_function'){window.__held=true;await new Promise(resolve=>window.__release=resolve);}return r;};}''')
            page.click('[data-gh="function"][data-address="00400120"]');page.wait_for_function('window.__held===true')
            page.evaluate("__RC_APP.openCase('CASE-SYN-B')");page.wait_for_function("__RC_APP._state.context?.packet?.target?.target_id==='TARGET-B'")
            page.click('[data-act="ghidra-open"]');page.wait_for_selector('.gh-banner:has-text("PINNED GHIDRA")')
            check('other case receives no source artifacts or jobs',page.locator('[data-field="artifact"] option').count()==1 and page.locator('[data-field="job"] option').count()==1)
            page.evaluate("__RC_APP.openCase('CASE-SYN-A')");page.wait_for_function("__RC_APP._state.context?.packet?.target?.target_id==='TARGET-A'");page.evaluate('window.__release()')
            check('A B A late response cannot restore stale analysis',page.locator('.gh-integrated').count()==0)
            check('no serial or USB calls',page.evaluate('__serialCalls===0'))
            check('no external requests or page errors',not blocked and not errors)
            ctx.close();browser.close()
        stage=0
        def selector(messages,schemas,identity):
            nonlocal stage;stage+=1
            if stage==1:return {'name':'ghidra.list_functions','arguments':identity}
            if stage==2:return {'name':'ghidra.decompile_function','arguments':identity|{'address':'00400120'}}
            require(messages[-1]['content']['engine']=='GHIDRA','REAL_OUTPUT_REQUIRED')
            return {'answer':'SIMULATED selector final: inspect checksum at 00400120; no model ran.','citations':[identity|{'address':'00400120'}]}
        trace=service.simulate(job['case_id'],selection,'Inspect the selected checksum',selector);(out/'simulated-tool-exchange.json').write_bytes(encoded(trace))
        check('bounded simulated selector receives genuine structured output',trace['model_calls']==3 and len(trace['trace'])==2 and trace['context_bytes']<=12000)
        (out/'full-analysis.json').write_bytes(encoded({'job':job,'analysis':lab.analysis(job)}))
        (out/'full-function.json').write_bytes(encoded(lab.full_function(job['case_id'],selection,'00400120')))
        check('original fixture preserved',lab.original(job['case_id'],job['artifact_id'])==binary())
    finally:
        server.should_exit=True;thread.join(10);sock.close();lab.close()
        (out/'proof-results.json').write_bytes(encoded({'checks':checks,'errors':errors,'blocked':blocked,'real_engine':'GHIDRA','real_model':'NOT_CALLED','case_transport':'SYNTHETIC_TEST_ONLY','server_stopped':not thread.is_alive(),'workers_alive':sum(t.is_alive() for t in lab.threads.values())}))
    print(json.dumps({'checks':len(checks),'real_qwen':'PENDING'}))
if __name__=='__main__':main()
