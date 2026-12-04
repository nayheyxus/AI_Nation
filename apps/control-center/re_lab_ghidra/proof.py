"""Reproducible synthetic/real engine proof. Always simulated model, never Qwen.
Use a fresh WORK directory. --runtime-pin is required for genuine Ghidra mode.
"""
import argparse, json, time
from pathlib import Path
from .core import *
from .headless import HeadlessEngine, make_pin

def main():
    p=argparse.ArgumentParser();p.add_argument('--work',required=True);p.add_argument('--out',required=True)
    g=p.add_mutually_exclusive_group(required=True);g.add_argument('--mock',action='store_true');g.add_argument('--runtime-pin')
    a=p.parse_args();root=work_root(a.work);out=Path(a.out).resolve();require(not root.exists(),'FRESH_PROOF_ROOT_REQUIRED')
    root.mkdir(parents=True);(root/'GHIDRA_WORK_ONLY').touch();out.mkdir(parents=True,exist_ok=True)
    engine=MockEngine() if a.mock else HeadlessEngine(json.loads(Path(a.runtime_pin).read_bytes()))
    lab=Lab(root,['SYNTHETIC-BENIGN-PROOF'],engine);checks=[]
    def check(name,ok):checks.append({'name':name,'pass':bool(ok)});require(ok,'PROOF_FAILED_'+name)
    try:
        artifact=lab.register('SYNTHETIC-BENIGN-PROOF','benign-r0.elf',binary(),'binary',True)
        (out/'benign-r0.elf').write_bytes(binary());atomic(out/'fixture-identity.json',artifact)
        job=lab.start(artifact['case_id'],artifact['artifact_id'],{},True);lab.threads[job['job_id']].join(130)
        job=lab.get(artifact['case_id'],job['job_id']);atomic(out/'job-record.json',job)
        check('analysis_completed',job['state']=='SUCCEEDED');selection={k:job[k] for k in IDENTITY}
        def query(name,**args):return lab.broker(job['case_id'],selection,{'name':'ghidra.'+name,'arguments':selection|args})
        fs=query('list_functions');atomic(out/'functions.json',fs);check('known_functions',{'entry','checksum'}<=set(f['name'] for f in fs['data']))
        sy=query('search_symbols',query='message');atomic(out/'symbols.json',sy);check('known_symbol',bool(sy['data']))
        st=query('search_strings',query='GHIDRA_R0_BENIGN_FIXTURE');atomic(out/'strings.json',st);check('known_string',bool(st['data']))
        dc=query('decompile_function',address='00400120');atomic(out/'decompiled-checksum.json',dc);check('known_function_decompiled',bool(dc['data']['code']))
        callers=query('get_callers',address='00400120');atomic(out/'callers.json',callers);check('accurate_call_reference',any(r['caller']=='00400100' for r in callers['data']))
        atomic(out/'program-info.json',query('get_program_info'))
        stage=0
        def selector(messages,schemas,identity):
            nonlocal stage;stage+=1
            if stage==1:return {'name':'ghidra.list_functions','arguments':identity}
            if stage==2:return {'name':'ghidra.decompile_function','arguments':identity|{'address':'00400120'}}
            return {'answer':'SIMULATED explanation: checksum at 00400120 is available for operator inspection. This fixture is not a device finding.','citations':[identity|{'address':'00400120'}]}
        trace=simulated_investigation(lab,job['case_id'],selection,'Inspect checksum and cite the analysis',selector);atomic(out/'simulated-model-trace.json',trace)
        check('bounded_simulated_tool_sequence',len(trace['trace'])==2 and trace['model_calls']==3)
        packet=prepare_question(lab,job['case_id'],selection,'00400120','Explain this function and its limits.');atomic(out/'operator-assisted-prompt.json',packet);check('existing_question_byte_limit',packet['bytes']<=2048)
        atomic(out/'full-analysis.json',{'job':job,'analysis':lab.analysis(job)})
        atomic(out/'full-function.json',lab.full_function(job['case_id'],selection,'00400120'))
        note=lab.note(job['case_id'],selection,'00400120','Synthetic proof note; meaning requires review.','hypothesis','Synthetic proof reviewer');atomic(out/'unverified-note.json',note)
        check('note_not_admitted',note['case_fabric_status']=='NOT_ADMITTED')
        check('original_bytes_preserved',lab.original(job['case_id'],artifact['artifact_id'])==binary())
    finally:
        lab.close();atomic(out/'proof-results.json',{'engine':engine.kind,'checks':checks,'real_ghidra':'EXECUTED' if engine.kind=='GHIDRA' else 'PENDING','real_qwen':'PENDING_NOT_AUTHORIZED','model_test':'SIMULATED_ONLY','worker_threads_alive':sum(t.is_alive() for t in lab.threads.values())})
    print(json.dumps({'engine':engine.kind,'checks':len(checks),'out':str(out),'real_qwen':'PENDING'},indent=2))
if __name__=='__main__':main()
