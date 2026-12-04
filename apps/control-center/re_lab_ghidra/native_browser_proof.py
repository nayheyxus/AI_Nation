"""Merged Field Station + real router/job/broker; recorded provider test double.

NO LIVE INFERENCE. Cached genuine Ghidra analysis is used. The JSON final answer
is synthetic, and every screenshot is visibly marked as replay verification.
"""
import argparse,ast,json,shutil,socket,sys,threading,time
from pathlib import Path
import uvicorn
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from playwright.sync_api import sync_playwright
from .core import Lab,encoded,require
from .integration import Integration
from adapters.re_lab_ghidra import build_router
from adapters.ghidra_native import Sessions

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--root',required=True);ap.add_argument('--out',required=True);args=ap.parse_args()
    cc=Path(__file__).resolve().parent.parent;sys.path.insert(0,str(cc/'tests'))
    from test_ghidra_native import FIX,CASE,TARGET,SELECTION,RecordedRuntime,WireReplay
    root=Path(args.root).resolve();require(not root.exists(),'FRESH_ROOT_REQUIRED');shutil.copytree(FIX/'native-work',root)
    out=Path(args.out).resolve();out.mkdir(parents=True,exist_ok=True)
    lab=Lab(root,[CASE,'CASE-SYN-B'],RecordedRuntime());service=Integration(lab,lambda c:{'packet':{'investigation_id':c,'target':{'target_id':TARGET if c==CASE else 'TARGET-B'}}})
    providers=[];holds=[];entered=[]
    def factory(deadline,save):
        p=WireReplay(strict=False,final=True);release=threading.Event();start=threading.Event();old=p.exchange
        def count(body):
            measured=json.loads((FIX/'current-template-accounting'/('exchange-%02d.json'%(p.i+1))).read_bytes())
            expected=measured['template_request'];actual={k:body[k] for k in expected if k!='add_generation_prompt'}
            require(actual=={k:v for k,v in expected.items() if k!='add_generation_prompt'},'MEASURED_CONTEXT_MISMATCH')
            return len(measured['tokenization']['tokens'])
        p.count=count
        def exchange(body):
            if p.i==0:start.set();require(release.wait(40),'TEST_RELEASE_TIMEOUT')
            time.sleep(.08);result=old(body);result.pop('usage',None);return result
        p.exchange=exchange;providers.append(p);holds.append(release);entered.append(start);return p
    sessions=Sessions(service,provider_factory=factory)
    app=FastAPI();app.include_router(build_router(service,native_sessions=sessions));app.mount('/static/future-modules',StaticFiles(directory=str(cc/'static/future-modules')))
    sock=socket.socket();sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    server=uvicorn.Server(uvicorn.Config(app,host='127.0.0.1',port=port,log_level='error',access_log=False));thread=threading.Thread(target=server.run,kwargs={'sockets':[sock]});thread.start()
    while not server.started:time.sleep(.02)
    origin='http://127.0.0.1:'+str(port);checks=[];errors=[];blocked=[];posts=[]
    def check(name,ok):checks.append({'name':name,'pass':bool(ok)});print(('PASS ' if ok else 'FAIL ')+name,flush=True);require(ok,name)
    proofs=cc/'tools/relab-r1-case-proof';values={}
    for n in ast.parse((proofs/'scrappy_unified_r0_proof.py').read_text(encoding='utf8')).body:
        if isinstance(n,ast.Assign) and isinstance(n.value,ast.Constant):
            for target in n.targets:
                if isinstance(target,ast.Name):values[target.id]=n.value.value
    fixture=(proofs/'scrappy_unified_r0_page.js').read_text(encoding='utf8')
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch();ctx=browser.new_context(viewport={'width':1800,'height':1120},service_workers='block')
            def route(r):
                if r.request.url.startswith(origin+'/') and '/Art/' not in r.request.url:r.continue_()
                else:blocked.append(r.request.url);r.abort()
            ctx.route('**/*',route)
            ctx.add_init_script('window.__ghFetch=window.fetch.bind(window);'+fixture+'''
              const caseFetch=window.fetch;window.fetch=(u,i)=>new URL(typeof u==='string'?u:u.url,location.href).pathname.startsWith('/api/ghidra/')?window.__ghFetch(u,i):caseFetch(u,i);
              window.__serialCalls=0;Object.defineProperty(navigator,'serial',{value:{requestPort(){__serialCalls++;throw Error('FORBIDDEN');},getPorts(){__serialCalls++;throw Error('FORBIDDEN');}},configurable:true});
              window.__RC_UNIFIED_OPTS={avatarIdle:false};
            ''')
            page=ctx.new_page();page.set_default_timeout(10000);page.on('pageerror',lambda e:errors.append(str(e)))
            page.on('request',lambda r:posts.append(json.loads(r.post_data)) if r.url.endswith('/tool-start') else None)
            page.goto(origin+'/static/future-modules/re-lab-case.html');page.evaluate(values['SETUP_CASES'])
            page.evaluate('''([caseId,target])=>{const c=structuredClone(__M.cases['CASE-SYN-A']);c.packet.investigation_id=caseId;c.packet.target.target_id=target;__M.cases[caseId]=c;__RC_APP.openCase(caseId);
              const b=document.createElement('div');b.textContent='WORK REPLAY PROOF — RECORDED TOOL CALLS / SYNTHETIC FINAL / NO LIVE QWEN';b.style='position:fixed;top:0;left:0;right:0;z-index:999999;background:#412b00;color:#fff;padding:8px;text-align:center;font:bold 14px sans-serif';document.body.appendChild(b);}''',[CASE,TARGET])
            page.wait_for_function('(c)=>__RC_APP._state.context?.packet?.investigation_id===c',arg=CASE)
            def open_analysis():
                page.click('[data-act="ghidra-open"]');page.wait_for_function("document.querySelector('[data-field=job]')?.options.length>1")
                page.select_option('[data-field="job"]',SELECTION['job_id']);page.wait_for_selector('.gh-native')
            def ask():
                question=json.loads((FIX/'exchange-01-request.raw.json').read_bytes())['messages'][1]['content']
                page.fill('[data-native="question"]',question)
                page.check('[data-native="mode"]');page.click('[data-native="ask"]');page.wait_for_selector('.gh-native[data-native-state="WAITING_QWEN"]')
            open_analysis();check('mode requires explicit selection',page.locator('[data-native="ask"]').is_disabled() and len(providers)==0)
            check('Field Station dock remains present',page.locator('.fs-companion').is_visible())
            page.locator('.gh-native').scroll_into_view_if_needed();page.screenshot(path=str(out/'01-explicit-native-mode.png'))
            ask();check('one job in existing Ask registry',len(providers)==1 and entered[0].is_set())
            page.screenshot(path=str(out/'02-waiting-real-job-replay.png'))
            page.evaluate('''()=>{const original=window.fetch;window.fetch=(u,i)=>String(u).includes('/tool-job?')?(window.fetch=original,Promise.reject(Error('TEST lost status response'))):original(u,i);}''')
            page.click('[data-native="check"]');page.wait_for_selector('.gh-native[data-native-state="UNKNOWN"]')
            check('lost browser status is UNKNOWN while backend still waits',next(iter(sessions.records.values()))['state']=='WAITING_QWEN' and len(posts)==1)
            page.screenshot(path=str(out/'03-unknown-recover-exact-job.png'))
            page.click('[data-native="check"]');holds[0].set();page.wait_for_selector('.gh-native[data-native-state="COMPLETE"]')
            check('recovery does not duplicate submission',len(posts)==1 and providers[0].i==4)
            check('three actual broker receipts visible',page.locator('.gh-native details').count()==6)
            check('final categories and exact citations visible',all(t in page.locator('.gh-native').inner_text() for t in ['ACTUAL GHIDRA RESULT','AI INTERPRETATION','UNSUPPORTED HYPOTHESIS','UNKNOWN','00400120','00400100',SELECTION['program_id']]))
            check('no automatic case or journal writes',page.evaluate("__M.caseAsks.length===0&&__M.posts.length===0") and not list((root/'notes').glob('*.json')))
            page.locator('.gh-native h3').first.scroll_into_view_if_needed();page.screenshot(path=str(out/'04-final-categories-and-citations.png'))
            page.screenshot(path=str(out/'04b-full-replay-session.png'),full_page=True)
            first=next(iter(sessions.records.values()));(out/'completed-replay-job.json').write_bytes(encoded(first))
            page.click('[data-native="new"]');ask();page.click('[data-native="cancel"]')
            check('cancellation remains unconfirmed while exchange is held',list(sessions.records.values())[1]['state']=='WAITING_QWEN')
            holds[1].set();page.wait_for_selector('.gh-native[data-native-state="CANCELLED"]');check('cancellation prevents tool execution and next exchange',providers[1].i==1 and list(sessions.records.values())[1]['native']['tool_calls']==0)
            page.click('[data-native="new"]');ask()
            page.evaluate("__RC_APP.openCase('CASE-SYN-B')");page.wait_for_function("__RC_APP._state.caseId==='CASE-SYN-B'")
            holds[2].set();page.wait_for_timeout(1000)
            check('late original-case completion cannot enter another case',page.locator('.gh-native').count()==0 and page.evaluate('__RC_APP._state.caseId')=='CASE-SYN-B')
            page.evaluate('(c)=>__RC_APP.openCase(c)',CASE);page.wait_for_function('(c)=>__RC_APP._state.caseId===c&&!__RC_APP._state.loadingConversation',arg=CASE)
            open_analysis();check('remount does not resubmit inference',len(posts)==3)
            page.click('[data-native="check"]');page.wait_for_selector('.gh-native[data-native-state="COMPLETE"]');check('explicit remount recovery uses exact original job',len(posts)==3)
            # Exercise accepted general client with a synthetic transport only.
            general=page.evaluate('''async()=>{const requests=[];const client=AINationRELabScrappyPre.ScrappyPreClient({fetch:async(u,i)=>{if(i.method==='POST'){requests.push(JSON.parse(i.body));return {ok:true,status:200,text:async()=>JSON.stringify({job_id:'general1',state:'RECEIVED'})};}return {ok:true,status:200,text:async()=>JSON.stringify({id:'general1',state:'COMPLETE',result:{answer:'SYNTHETIC GENERAL CLIENT CHECK'}})};}});await client.ask('Hello','technical');return requests;}''')
            check('general Scrappy keeps tools false',len(general)==1 and general[0]['tools'] is False and general[0]['mode']=='X1_ONLY')
            check('no serial or external requests or JS errors',page.evaluate('__serialCalls')==0 and not blocked and not errors)
            ctx.close();browser.close()
    finally:
        for event in holds:event.set()
        sessions.close();server.should_exit=True;thread.join(10);sock.close();lab.close()
        (out/'proof-results.json').write_bytes(encoded({'classification':'OFFLINE UI REPLAY; SYNTHETIC FINAL; NO LIVE MODEL',
            'checks':checks,'errors':errors,'blocked':blocked,'submissions':len(posts),'server_stopped':not thread.is_alive()}))
    print(json.dumps({'checks':len(checks),'no_live_inference':True}))
if __name__=='__main__':main()
