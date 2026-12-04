"""Isolated accepted Field Station + actual WORK API + synthetic Ghidra fixture.
Only loopback is permitted. Existing case transport is synthetic. No model call.
"""
import ast, json, os, sys, threading, time
from pathlib import Path
from playwright.sync_api import sync_playwright
from .core import Lab, MockEngine, encoded
from .work_server import make_server

OUT=Path(os.environ['GHIDRA_PROOF_OUT']).resolve();OUT.mkdir(parents=True,exist_ok=True)
ROOT=Path(os.environ['GHIDRA_PROOF_ROOT']).resolve();ROOT.mkdir(parents=True,exist_ok=True);(ROOT/'GHIDRA_WORK_ONLY').touch()
CC=Path(__file__).resolve().parent.parent
PROOFS=CC/'tools/relab-r1-case-proof'
values={}
for n in ast.parse((PROOFS/'scrappy_unified_r0_proof.py').read_text(encoding='utf8')).body:
    if isinstance(n,ast.Assign) and isinstance(n.value,ast.Constant):
        for target in n.targets:
            if isinstance(target,ast.Name):values[target.id]=n.value.value
fixture=(PROOFS/'scrappy_unified_r0_page.js').read_text(encoding='utf8')
checks=[];errors=[];blocked=[]
def check(name,ok,detail=None):
    checks.append({'name':name,'pass':bool(ok),'detail':detail});print(('PASS ' if ok else 'FAIL ')+name,flush=True)

lab=Lab(ROOT,['CASE-SYN-A','CASE-SYN-B'],MockEngine());server=make_server(lab);thread=threading.Thread(target=server.serve_forever);thread.start();origin='http://127.0.0.1:'+str(server.server_port)
try:
    with sync_playwright() as p:
        browser=p.chromium.launch(headless=True)
        ctx=browser.new_context(viewport={'width':1500,'height':1050},service_workers='block')
        def route(r):
            if r.request.url.startswith(origin+'/'):r.continue_()
            else:blocked.append(r.request.url);r.abort()
        ctx.route('**/*',route)
        ctx.add_init_script('window.__ghRealFetch=window.fetch.bind(window);'+fixture+'''
          const originalSyntheticFetch=window.fetch;
          window.fetch=(u,i)=>new URL(typeof u==='string'?u:u.url,location.href).pathname.startsWith('/api/ghidra/')?window.__ghRealFetch(u,i):originalSyntheticFetch(u,i);
        ''')
        ctx.add_init_script('window.__RC_UNIFIED_OPTS={avatarIdle:false};')
        page=ctx.new_page();page.set_default_timeout(8000);page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto(origin+'/static/future-modules/re-lab-case.html')
        # R1 legacy-component regression only: retain R0 standalone API contract.
        page.evaluate("() => {const m=AINationGhidra.mount;AINationGhidra.mount=(h,o)=>m(h,{...o,converged:false});}")
        page.evaluate(values['SETUP_CASES']);page.evaluate('() => __RC_APP.loadHome()')
        page.click('button.rc-case[data-arg="CASE-SYN-A"]');page.wait_for_selector('[data-act="ghidra-open"]')
        page.screenshot(path=str(OUT/'01-field-station-entry.png'),full_page=True)
        page.click('[data-act="ghidra-open"]');page.wait_for_selector('.gh-banner:has-text("SYNTHETIC FIXTURE")')
        check('integrated Field Station entry and truthful mock label',page.locator('.gh-integrated').count()==1)
        page.check('[data-field="approved"]');page.click('[data-gh="fixture"]');page.wait_for_function("document.querySelector('[data-field=artifact]').options.length>1")
        check('explicit binary hash recorded',len(lab.artifacts)==1)
        page.click('[data-gh="start"]');page.wait_for_selector('[data-gh="function"]')
        check('job succeeds in mock mode only',all(j['engine']=='MOCK' for j in lab.jobs.values()))
        page.click('[data-gh="function"][data-address="00400120"]');page.wait_for_selector('.gh-code:has-text("+ 7")')
        check('function-by-function decompilation shown',page.locator('.gh-code').first.inner_text().startswith('int checksum'))
        page.click('[data-gh="callers"]');page.wait_for_selector('.gh-result:has-text("00400100")')
        check('callers carry exact analysis identity','analysis_sha256' in page.locator('.gh-result').inner_text())
        page.screenshot(path=str(OUT/'02-functions-and-references.png'))
        page.click('[data-gh="prepare"]');page.wait_for_selector('[data-gh="ask"]')
        check('synthetic output cannot submit real inference',page.locator('[data-gh="ask"]').is_disabled())
        check('model-facing question bounded',page.locator('.gh-review').inner_text().find('/ 2048 UTF-8 bytes')>=0)
        page.fill('[data-field="note"]','The synthetic checksum returns the first byte plus seven. This is not a verified firmware finding.')
        page.fill('[data-field="reviewer"]','Synthetic reviewer');page.click('[data-gh="note"]');page.wait_for_selector('[data-gh="badgerbook"]')
        page.click('[data-gh="badgerbook"]');page.wait_for_selector('.gh-status:has-text("unverified research note")')
        journal=page.evaluate("AINationRELabScrappyJournal.JournalStore().load('CASE-SYN-A')")
        check('BadgerBook note unverified with exact provenance',journal['entries'][-1]['kind']=='operator-note' and journal['entries'][-1]['source_provenance']['case_fabric_status']=='NOT_ADMITTED')
        page.locator('.gh-review').scroll_into_view_if_needed()
        page.screenshot(path=str(OUT/'03-question-and-reviewed-note.png'))
        page.fill('[data-field="query"]','BENIGN');page.click('[data-gh="strings"]');page.wait_for_selector('.gh-result:has-text("GHIDRA_R0_BENIGN_FIXTURE")')
        check('known fixture string searchable',True)
        page.evaluate("__RC_APP.openCase('CASE-SYN-B')");page.wait_for_function("!document.querySelector('.gh-integrated')")
        check('case switch closes original analysis view',True)
        page.click('[data-act="ghidra-open"]');page.wait_for_selector('.gh-banner:has-text("SYNTHETIC FIXTURE")')
        check('other case cannot see selected artifact',page.locator('[data-field="artifact"] option').count()==1)
        page.click('[data-gh="close"]');page.evaluate("__RC_APP.openCase('CASE-SYN-A')")
        page.wait_for_selector('[data-act="ghidra-open"]');page.click('[data-act="ghidra-open"]');page.wait_for_function("document.querySelector('[data-field=job]').options.length>1")
        jid=next(iter(lab.jobs));page.select_option('[data-field="job"]',jid);page.wait_for_selector('[data-gh="function"]')
        # Hold a real WORK API response in the browser, navigate A -> B -> A, then release it.
        page.evaluate('''() => {const original=window.fetch; window.fetch=async(u,i)=>{const r=await original(u,i); if(String(u).endsWith('/query')&&i&&JSON.parse(i.body).call.name==='ghidra.decompile_function'){window.__ghHeldReady=true;await new Promise(resolve=>window.__ghRelease=resolve);}return r;};}''')
        page.click('[data-gh="function"][data-address="00400100"]');page.wait_for_function('window.__ghHeldReady===true')
        page.evaluate("__RC_APP.openCase('CASE-SYN-B')");page.wait_for_function("__RC_APP._state.caseId==='CASE-SYN-B'");page.evaluate("__RC_APP.openCase('CASE-SYN-A')");page.wait_for_selector('[data-act="ghidra-open"]');page.evaluate('window.__ghRelease()')
        check('late response cannot resurrect a prior case visit',page.locator('.gh-integrated').count()==0)
        check('Ghidra flow never submits inference',page.evaluate('__M.posts.length===0 && __M.caseAsks.length===0'))
        check('no external network',not blocked,blocked)
        check('no JavaScript errors',not errors,errors)
        ctx.close();browser.close()
finally:
    server.shutdown();server.server_close();thread.join();lab.close()
    (OUT/'browser-results.json').write_bytes(encoded({'checks':checks,'errors':errors,'blocked':blocked,'mode':'MOCK_ENGINE_REAL_WORK_API','server_closed':True,'analysis_threads_alive':sum(t.is_alive() for t in lab.threads.values())}))
if not checks or not all(c['pass'] for c in checks):raise SystemExit(1)
