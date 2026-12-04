"""Genuine R1 boundary audit; only known benign fixture and truncated derivative.

Timeout uses a documented test-only .3 second native-process budget. Cancellation
waits for the fixture's Java child. No imported program is executed.
"""
import argparse,base64,json,time,threading,psutil
from pathlib import Path
from .core import Lab,IDENTITY,Refusal,encoded,digest,require
from .headless import HeadlessEngine
from .integration import Integration
from .fixture import binary
from . import headless

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--root',required=True);ap.add_argument('--out',required=True);ap.add_argument('--pin',required=True);a=ap.parse_args()
    root=Path(a.root).resolve();out=Path(a.out).resolve();out.mkdir(parents=True,exist_ok=True)
    lab=Lab(root,['CASE-SYN-A','CASE-SYN-B'],HeadlessEngine(json.loads(Path(a.pin).read_bytes())))
    service=Integration(lab,lambda c:{'packet':{'investigation_id':c,'target':{'target_id':'TARGET-A' if c=='CASE-SYN-A' else 'TARGET-B'}}})
    checks=[];records=[]
    def check(n,v):checks.append({'name':n,'pass':bool(v)});print(('PASS ' if v else 'FAIL ')+n,flush=True);require(v,'PROOF_'+n)
    def refuses(n,fn):
        try:fn()
        except Refusal as e:check(n,True);return e.code
        raise AssertionError(n)
    initial=next(j for j in lab.jobs.values() if j['state']=='SUCCEEDED');sel={k:initial[k] for k in IDENTITY}
    def query(op,**kwargs):return service.query({'case_id':'CASE-SYN-A','selection':sel,'call':{'name':'ghidra.'+op,'arguments':sel|kwargs}})
    try:
        results={op:query(op,**arg) for op,arg in [('list_functions',{}),('search_symbols',{'query':'checksum'}),('search_strings',{'query':'BENIGN'}),('decompile_function',{'address':'00400120'}),('get_references',{'address':'00400120'}),('get_callers',{'address':'00400120'}),('get_callees',{'address':'00400100'}),('get_program_info',{})]}
        (out/'eight-real-tools.json').write_bytes(encoded(results));check('all eight tools return bounded genuine derived results',all(r['engine']=='GHIDRA' and len(encoded(r))<=4096 for r in results.values()))
        check('genuine caller and reference match',bool(results['get_callers']['data']) and bool(results['get_references']['data']))
        refuses('wrong case refused against genuine job',lambda:service.binding('CASE-SYN-B',sel))
        refuses('wrong program refused against genuine job',lambda:service.binding('CASE-SYN-A',sel|{'program_id':'wrong'}))
        refuses('wrong function refused against genuine job',lambda:query('decompile_function',address='00400999'))
        refuses('malformed synthetic tool selection refused',lambda:service.simulate('CASE-SYN-A',sel,'Inspect',lambda *args:{'name':'ghidra.exec','arguments':sel}))
        def artifact(n,data):
            return service.handoff({'case_id':'CASE-SYN-A','target_id':'TARGET-A','session_id':'NATIVE-BOUNDARY','artifact_id':n,'name':n+'.elf','sha256':digest(data),'byte_length':len(data),'source':'synthetic-fixture','acquisition':'Known benign R0 fixture; '+n,'imported_at':'2026-10-20T00:00:00Z','bytes_base64':base64.b64encode(data).decode(),'approved':True})
        def run(n,data,config,expected,cancel=False):
            ar=artifact(n,data);j=service.start({'case_id':'CASE-SYN-A','artifact_id':ar['artifact_id'],'configuration':config,'approved':True})
            observed=[]
            if cancel:
                deadline=time.monotonic()+140
                while time.monotonic()<deadline and lab.threads[j['job_id']].is_alive():
                    observed=[p.pid for p in psutil.Process().children(recursive=True) if p.name().lower()=='java.exe']
                    if observed:lab.cancel('CASE-SYN-A',j['job_id']);break
                    time.sleep(.05)
                check('native Java observed before cancellation',bool(observed))
            lab.threads[j['job_id']].join(180);j=lab.get('CASE-SYN-A',j['job_id']);check(n+' terminal '+expected,j['state']==expected)
            records.append({'record':j,'java_pids':observed});directory=lab.directory(j)
            log=directory/'headless.log'
            if log.exists():(out/(n+'-headless.log')).write_bytes(log.read_bytes())
            check(n+' original bytes remain intact',lab.original('CASE-SYN-A',ar['artifact_id'])==data)
            check(n+' worker and Java descendants stopped',not lab.threads[j['job_id']].is_alive() and not any(psutil.pid_exists(pid) for pid in observed))
        run('unsupported-architecture',binary(),{'language':'NOTREAL:LE:64:default'},'FAILED')
        run('truncated-benign-elf',binary()[:32],{},'FAILED')
        run('cancel-benign-analysis',binary(),{},'CANCELLED',True)
        native=headless.run_bounded
        def short_budget(*args,**kwargs):return native(*args,**(kwargs|{'wall':.3}))
        headless.run_bounded=short_budget
        try:run('timeout-benign-analysis',binary(),{},'TIMED_OUT')
        finally:headless.run_bounded=native
    finally:
        lab.close();(out/'native-boundary-results.json').write_bytes(encoded({'checks':checks,'jobs':records,'timeout_override_seconds':.3,'workers_alive':sum(t.is_alive() for t in lab.threads.values()),'model_calls':0}))
if __name__=='__main__':main()
