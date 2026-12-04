"""Field Station proof against a completed genuine benign Ghidra WORK analysis.

GHIDRA_PROOF_ROOT must be the existing proof.py root. Existing case transport is
synthetic; Ghidra transport is the actual WORK server. Ask Scrappy is intercepted
by the existing synthetic case transport; no model request leaves the page.
"""
import ast, json, os, threading
from pathlib import Path
from playwright.sync_api import sync_playwright
from .core import Lab, encoded, require
from .headless import HeadlessEngine
from .work_server import make_server

def main():
    out=Path(os.environ['GHIDRA_PROOF_OUT']).resolve();out.mkdir(parents=True,exist_ok=True)
    root=Path(os.environ['GHIDRA_PROOF_ROOT']).resolve()
    pin=json.loads(Path(os.environ['GHIDRA_PROOF_PIN']).read_bytes())
    case='SYNTHETIC-BENIGN-PROOF';lab=Lab(root,[case],HeadlessEngine(pin))
    require(len(lab.jobs)==1,'ONE_BENIGN_PROOF_JOB_REQUIRED')
    job=next(iter(lab.jobs.values()));require(job['state']=='SUCCEEDED' and job['engine']=='GHIDRA','REAL_SUCCESS_REQUIRED')
    proofs=Path(__file__).resolve().parent.parent/'tools/relab-r1-case-proof'
    values={}
    for n in ast.parse((proofs/'scrappy_unified_r0_proof.py').read_text(encoding='utf8')).body:
        if isinstance(n,ast.Assign) and isinstance(n.value,ast.Constant):
            for t in n.targets:
                if isinstance(t,ast.Name):values[t.id]=n.value.value
    fixture=(proofs/'scrappy_unified_r0_page.js').read_text(encoding='utf8')
    server=make_server(lab);thread=threading.Thread(target=server.serve_forever);thread.start()
    origin='http://127.0.0.1:'+str(server.server_port);checks=[];blocked=[];errors=[]
    def check(name,ok):
        checks.append({'name':name,'pass':bool(ok)});require(ok,'BROWSER_PROOF_FAILED_'+name)
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch(headless=True)
            ctx=browser.new_context(viewport={'width':1500,'height':1050},service_workers='block')
            def route(r):
                if r.request.url.startswith(origin+'/'):r.continue_()
                else:blocked.append(r.request.url);r.abort()
            ctx.route('**/*',route)
            ctx.add_init_script('window.__ghRealFetch=window.fetch.bind(window);'+fixture+'''
              const syntheticFetch=window.fetch;
              window.fetch=(u,i)=>new URL(typeof u==='string'?u:u.url,location.href).pathname.startsWith('/api/ghidra/')?window.__ghRealFetch(u,i):syntheticFetch(u,i);
            ''')
            ctx.add_init_script('window.__RC_UNIFIED_OPTS={avatarIdle:false};')
            page=ctx.new_page();page.set_default_timeout(10000);page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(origin+'/static/future-modules/re-lab-case.html')
            # R1 legacy-component regression only: retain R0 standalone API contract.
            page.evaluate("() => {const m=AINationGhidra.mount;AINationGhidra.mount=(h,o)=>m(h,{...o,converged:false});}")
            page.evaluate(values['SETUP_CASES'].replace('CASE-SYN-A',case));page.evaluate('() => __RC_APP.loadHome()')
            page.click('button.rc-case[data-arg="'+case+'"]');page.click('[data-act="ghidra-open"]')
            page.wait_for_selector('.gh-banner:has-text("PINNED GHIDRA 12.1.4")')
            page.wait_for_function("document.querySelector('[data-field=job]').options.length>1")
            page.select_option('[data-field="job"]',job['job_id']);page.wait_for_selector('[data-gh="function"]')
            check('real functions listed',page.locator('[data-gh="function"]').count()>=2)
            page.click('[data-gh="function"][data-address="00400120"]');page.wait_for_selector('.gh-code:has-text("+ 7")')
            check('actual decompilation displayed','param_1' in page.locator('.gh-code').first.inner_text())
            page.click('[data-gh="callers"]');page.wait_for_selector('.gh-result:has-text("00400100")')
            check('real result provenance visible','DERIVED_ANALYSIS' in page.locator('.gh-result').inner_text())
            page.screenshot(path=str(out/'01-real-functions-and-callers.png'))
            page.click('[data-gh="prepare"]');page.wait_for_selector('[data-gh="ask"]')
            check('operator-assisted handoff available',page.locator('[data-gh="ask"]').is_enabled())
            page.fill('[data-field="note"]','Real Ghidra decompiles the benign fixture checksum as the first byte plus seven. This remains derived analysis, not a verified device finding.')
            page.fill('[data-field="reviewer"]','Benign fixture proof reviewer');page.click('[data-gh="note"]')
            page.wait_for_selector('[data-gh="badgerbook"]');page.click('[data-gh="badgerbook"]')
            page.wait_for_selector('.gh-status:has-text("unverified research note")')
            journal=page.evaluate('(c)=>AINationRELabScrappyJournal.JournalStore().load(c)',case)
            note=journal['entries'][-1];(out/'browser-badgerbook-entry.json').write_bytes(encoded(note))
            check('reviewed note still unverified',note['source_provenance']['case_fabric_status']=='NOT_ADMITTED' and note['source_provenance']['source_classification']=='DERIVED_ANALYSIS')
            page.locator('.gh-review').scroll_into_view_if_needed();page.screenshot(path=str(out/'02-real-question-and-note.png'))
            # Exercise the existing submission callback only through synthetic fetch.
            # No actual inference: this page's accepted case transport is a test double.
            page.click('[data-gh="ask"]')
            page.wait_for_function('__M.caseAsks.length===1')
            check('existing case request receives bounded Ghidra question',page.evaluate("__M.caseAsks[0].bytes>0 && __M.caseAsks[0].bytes<=2048 && __M.caseAsks[0].id==='SYNTHETIC-BENIGN-PROOF'"))
            page.evaluate('__M.caseAsks[0].release(false)')
            page.wait_for_function('!__RC_APP._state.asking')
            check('case transport refuses without fabricated model answer',page.evaluate('__M.caseAsks[0].released===true'))
            check('legacy model request route unused',page.evaluate('__M.posts.length===0'))
            (out/'synthetic-case-request.json').write_bytes(encoded(page.evaluate('__M.caseAsks')))
            check('no external network',not blocked);check('no JavaScript errors',not errors)
            ctx.close();browser.close()
    finally:
        server.shutdown();server.server_close();thread.join();lab.close()
        (out/'browser-results.json').write_bytes(encoded({'checks':checks,'errors':errors,'blocked':blocked,'engine':'GHIDRA','case_transport':'SYNTHETIC_NO_INFERENCE','server_closed':True,'analysis_threads_alive':sum(t.is_alive() for t in lab.threads.values())}))
    print(json.dumps({'checks':len(checks),'real_qwen':'NOT_CALLED'}))

if __name__=='__main__':main()
