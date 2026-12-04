"""Companion process contract: explicit JSON job; start/cancel on stdin; atomic JSON evidence.

The worker waits for 'start' so its owner can attach a Windows kill-on-close job
before any work. EOF on the control pipe cancels work. No production REINS calls.
"""
import argparse
import json
import os
from pathlib import Path
import socket
import sys
import threading
import time

from nn_common import save_report, now_iso
from nn_system import inspect_network, describe_paths
from nn_transport import BenchRun, PayloadServer, comparison


def atomic(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix+'.tmp')
    temporary.write_text(json.dumps(data), encoding='utf-8')
    os.replace(temporary,path)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('operation',choices=['discover','run','serve'])
    parser.add_argument('--config',required=True)
    parser.add_argument('--result',required=True)
    parser.add_argument('--progress',required=True)
    parser.add_argument('--runs-dir',required=True)
    args=parser.parse_args()
    if sys.stdin.readline().strip()!='start':
        return 2
    cancel=threading.Event()
    active=[None]
    def controls():
        for line in sys.stdin:
            if line.strip()=='cancel':
                cancel.set()
                if active[0]: active[0].cancel()
        cancel.set()
        if active[0]: active[0].cancel()
    threading.Thread(target=controls,daemon=True).start()
    try:
        cfg=json.loads(Path(args.config).read_text(encoding='utf-8-sig'))
        if args.operation=='discover':
            data=inspect_network()
            data['paths']=describe_paths(data)
            atomic(args.result,data)
            return 0 if data['available'] else 2
        if args.operation=='serve':
            # Companion's local demonstration listener only. Fleet serving uses explicit CLI.
            endpoint=cfg['endpoint']
            if endpoint['address']!='127.0.0.1':
                raise ValueError('Companion smoke server is loopback only')
            duration=min(600,max(1,float(cfg.get('deadline_seconds',120))))
            server=PayloadServer(collect_evidence=True)
            server.start(bind=endpoint['address'],port=endpoint['port'],mib=cfg.get('mib',64))
            atomic(args.progress,server.snapshot())
            try:
                cancel.wait(duration)
            finally:
                server.stop()
            atomic(args.result,{'success':True,'stopped':True,'cancelled':cancel.is_set()})
            return 0
        suite=bool(cfg.pop('comparison',False))
        inventory=inspect_network()
        paths=cfg.pop('paths')
        allowed={'mib','workers','chunk_kib','timeout','deadline_seconds','strategy','label','mode','count','request_bytes','counters'}
        unknown=set(cfg)-allowed
        if unknown:
            raise ValueError('unsupported run settings: '+', '.join(sorted(unknown)))
        plan=[[p] for p in paths]+[paths] if suite else [paths]
        if suite and len(paths)<2:
            raise ValueError('comparison requires at least two explicit paths')
        # Validate all configurations before transmitting.
        runs=[]
        for index,group in enumerate(plan):
            settings=dict(cfg)
            if suite:
                suffix='combined' if index==len(plan)-1 else str(group[0].get('id',group[0]['source']))+' only'
                settings['label']=str(cfg.get('label','comparison'))+' - '+suffix
            runs.append(BenchRun(paths=group,inventory=inventory,**settings))
        results=[]
        for index,job in enumerate(runs):
            active[0]=job
            if cancel.is_set(): job.cancel()
            def progress(run):
                snap=run.snapshot(since=10**9)
                snap.update(suite_index=index+1,suite_total=len(runs),worker_pid=os.getpid())
                try: atomic(args.progress,snap)
                except OSError: pass  # next sample retries a busy-reader race; no result is discarded
            result=job.run(on_tick=progress)
            result['worker_pid']=os.getpid()
            result['suite']={'index':index+1,'of':len(runs)}
            results.append(result)
            if index==len(runs)-1 and suite: result['comparison']=comparison(results)
            save_report(result,args.runs_dir)
            progress(job)
            if result['cancelled'] or result['deadline_exceeded']: break
        result=results[-1]
        result['comparison']=comparison(results) if suite else None
        atomic(args.result,result)
        return 0 if result['success'] and (not suite or result['comparison']['valid']) else 2
    except Exception as exc:
        atomic(args.result,{'success':False,'error':str(exc),'kind':'worker-failure','started_at':now_iso(),
            'worker_pid':os.getpid(),'cancelled':cancel.is_set(),
            'multipath_evidence':{'status':'TEST FAILED','detail':str(exc)}})
        return 2


if __name__=='__main__':
    sys.exit(main())
