"""One bounded Deep request, one physical X1 claim, no idle model residency.

The ordinary managed endpoint guard surrounds startup, readiness, generation,
and confirmed shutdown. Never clear uncertainty after an authority failure.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import threading
import time
import urllib.request
import uuid

import psutil
import deep_profile as profile
from node_reservation import current, guarded_endpoint, ReservationBlocked
from adapters.deep_windows import Child, GIB, memory

HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
MODEL_REVISION = '66759cfe1316e3d388898daa34fdc134b3f825d9'
EXE_HASH = 'c8bdc3ffc4a38caad39acaa22366c377d1ccee3c1e78f64b6944a463dba69a0b'
DLL_HASH = '9bfdd374c167852788880dc3e5759c5afc83db37001b0785d9760d1272e3fcc7'
MAX_SECONDS = 300


def occupied(port):
    with socket.socket() as s:
        s.settimeout(.25)
        return s.connect_ex(('127.0.0.1',port)) == 0


def control_response():
    start = time.monotonic()
    try:
        with HTTP.open('http://127.0.0.1:8787/',timeout=2) as response:
            response.read(1)
        return time.monotonic()-start
    except OSError:
        return None


def snapshot():
    m = memory(); d = psutil.disk_io_counters()
    return dict(ram_free_gib=m.available/GIB, commit_free_gib=m.commit_free/GIB,
                commit_limit_gib=m.commit_limit/GIB, disk_free_gib=psutil.disk_usage('<local-path>/').free/GIB,
                read_bytes=d.read_bytes,write_bytes=d.write_bytes,read_ms=d.read_time,
                write_ms=d.write_time,reads=d.read_count,writes=d.write_count,
                cpu_pct=psutil.cpu_percent(),cc_response_s=control_response())


def verify(p):
    """Full hashes are enrolled once; each launch checks stamps and runtime hashes.

    Re-enrollment requires a full five-shard hash check. No automatic re-pinning.
    Stamps are change detection, not a claim to rehash 217 GiB on each request.
    """
    identity = json.loads(Path(p['identity_file']).read_text())
    model = Path(p['model_dir']); runtime = Path(p['runtime_dir'])
    if (identity.get('verified') is not True or identity.get('model_revision') != MODEL_REVISION
            or Path(identity.get('model_root','')).resolve() != model.resolve()
            or len(identity.get('files',[])) != 5):
        raise RuntimeError('DEEP_MODEL_PROVENANCE_INVALID')
    manifest = json.loads((model/'pinned-manifest.json').read_text())
    if manifest['Revision'] != MODEL_REVISION or len(manifest['Files']) != 5:
        raise RuntimeError('DEEP_MODEL_MANIFEST_CHANGED')
    for item, pinned in zip(identity['files'],manifest['Files']):
        if (item['name'],item['bytes'],item['sha256']) != (pinned['Name'],pinned['Bytes'],pinned['SHA256']):
            raise RuntimeError('DEEP_SHARD_PIN_CHANGED')
        path = model/item['name']; st = path.stat()
        if path.parent.resolve() != model.resolve() or (st.st_size,st.st_mtime_ns) != (item['bytes'],item['mtime_ns']):
            raise RuntimeError('DEEP_SHARD_CHANGED: full verification required')
    if (identity['runtime'].get('llama-server.exe') != EXE_HASH or
            identity['runtime'].get('llama.dll') != DLL_HASH):
        raise RuntimeError('DEEP_BACKEND_IDENTITY_INVALID')
    if {f.name for f in runtime.iterdir() if f.suffix.lower() in ('.dll','.exe')} != set(identity['runtime']):
        raise RuntimeError('DEEP_BACKEND_INVENTORY_CHANGED')
    for name,digest in identity['runtime'].items():
        path = runtime/name
        if path.parent.resolve() != runtime.resolve(): raise RuntimeError('DEEP_RUNTIME_PATH_INVALID')
        with path.open('rb') as f:
            if hashlib.file_digest(f,'sha256').hexdigest() != digest:
                raise RuntimeError('DEEP_BACKEND_CHANGED: '+name)
    return model/identity['files'][0]['name'],runtime/'llama-server.exe'


def preflight():
    if (os.name != 'nt' or os.environ.get('AI_NATION_RESERVATION_URL') != 'https://127.0.0.1:9443'
            or os.environ.get('AI_NATION_RESERVATION_DB')):
        raise RuntimeError('DEEP_REQUIRES_EXISTING_UBUNTU_AUTHORITY: no local fallback')
    for port in (8082,18084):
        if occupied(port): raise RuntimeError(f'DEEP_X1_BUSY: port {port}; no automatic shutdown')
    for proc in psutil.process_iter(['pid','name']):
        name = (proc.info['name'] or '').lower()
        if name.startswith(('llama-server','llama-cli','rpc-server')):
            raise RuntimeError('DEEP_X1_BUSY: another inference process exists')
    x = snapshot()
    if (x['ram_free_gib'] < 44 or x['commit_free_gib'] < 40 or x['disk_free_gib'] < 30
            or x['cc_response_s'] is None or x['cc_response_s'] > 1):
        raise RuntimeError('DEEP_RESOURCE_PREFLIGHT: needs 44 GiB RAM, 40 GiB commit, 30 GiB disk and responsive Control Center')
    return x


def arguments(model,exe):
    return [str(exe),'-m',str(model),'--host','127.0.0.1','--port','18084','--alias',profile.ALIAS,
            '--device','none','-ngl','0','--fit','off','--load-mode','mmap','--lazy-mode','on',
            '--no-repack','--no-warmup','-c','512','-np','1','-t','4','-tb','4','-b','8','-ub','8',
            '--cache-ram','0','--offline','--reasoning-budget','0','--prio','-1','-lv','4']


def complete(prompt,on_chunk=lambda text: None,job_id=None):
    if not isinstance(prompt,str) or not 1 <= len(prompt.strip()) <= 256:
        raise ValueError('DEEP_SHORT_PROMPT_ONLY: 1..256 characters, 512-token context')
    if current(profile.NODE) is not None:
        raise ReservationBlocked('Deep requires its own exclusive X1 operation, not a nested workload')
    return _complete(prompt,on_chunk,job_id or uuid.uuid4().hex)


@guarded_endpoint(lambda *args,**kwargs: profile.ENDPOINT)
def _complete(prompt,on_chunk,job_id):
    p = profile.profile()
    if p is None: raise RuntimeError('DEEP_PROFILE_DISABLED')
    limits = profile.limits(p)
    claim = current(profile.NODE,'INFERENCE')
    if claim is None: raise ReservationBlocked('Deep has no X1 inference claim')
    if not re.fullmatch('[a-f0-9]{12,32}',job_id): raise ValueError('invalid Deep job identity')
    out = Path(p['evidence_dir'])/job_id
    out.mkdir(parents=True,exist_ok=False)
    start = time.monotonic(); child=None; threads=[]; done=threading.Event(); faults=[]
    report = dict(ok=False,worker='X1',model=profile.ALIAS,endpoint=profile.ENDPOINT,
                  answer='',finish_reason=None,truncated=False,limits=limits,
                  metrics={},cache_state='uncontrolled OS cache; new backend process')

    def abort(reason):
        if not faults: faults.append(reason)
        if child is not None: child.stop()

    def fast_watch():
        try:
            while not done.wait(.1):
                m=memory()
                if m.available < 16*GIB or m.commit_free < 16*GIB:
                    abort('DEEP_MEMORY_RESERVE: less than 16 GiB RAM or commit');return
                if time.monotonic()-start > MAX_SECONDS:
                    abort('DEEP_HARD_DEADLINE: 300 seconds');return
        except Exception as e:
            abort('DEEP_MEMORY_MONITOR_FAILED: '+str(e))

    def authority_watch():
        try:
            while not done.wait(5): claim.check()
        except Exception:
            abort('DEEP_RESERVATION_LOST: backend stopped; authority uncertainty retained')

    def monitor():
        unresponsive=0; pressure=0; previous=report['before']
        try:
            with (out/'monitor.jsonl').open('w') as f:
                while not done.is_set():
                    x=snapshot(); x['t']=time.monotonic()-start
                    if done.is_set(): break
                    mi=psutil.Process(child.pid).memory_info()
                    x.update(backend_rss_gib=mi.rss/GIB,backend_private_gib=mi.private/GIB)
                    count=x['reads']+x['writes']-previous['reads']-previous['writes']
                    x['io_avg_ms']=(x['read_ms']+x['write_ms']-previous['read_ms']-previous['write_ms'])/max(1,count)
                    f.write(json.dumps(x)+'\n');f.flush();previous=x
                    unresponsive=unresponsive+1 if x['cc_response_s'] is None or x['cc_response_s']>1 else 0
                    pressure=pressure+1 if x['io_avg_ms']>100 else 0
                    if x['disk_free_gib']<20 or unresponsive>=3 or pressure>=5:
                        abort('DEEP_RESPONSIVENESS_OR_DISK_PRESSURE');return
                    if done.wait(2): break
        except Exception as e:
            if not done.is_set(): abort('DEEP_MONITOR_FAILED: '+str(e))

    try:
        model,exe=verify(p)
        report['before']=preflight()
        claim.check()
        if claim.record['expires_at']-time.time()<MAX_SECONDS+15:
            raise ReservationBlocked('DEEP_RESERVATION_TOO_SHORT')
        env={k:v for k,v in os.environ.items() if not k.startswith(('LLAMA_ARG_','GGML_RPC'))}
        env['TMP']=env['TEMP']=str(out);env['GGML_BACKEND_DL_PATH']=str(exe.parent)
        child=Child(arguments(model,exe),out,env,out/'backend.log')
        report.update(pid=child.pid,working_set_limits=child.limits)
        for target in (fast_watch,authority_watch,monitor):
            t=threading.Thread(target=target,daemon=True);threads.append(t);t.start()
        while time.monotonic()-start<180:
            if faults or not child.alive(): raise RuntimeError(faults[0] if faults else 'DEEP_BACKEND_EXITED_BEFORE_READY')
            try:
                with HTTP.open('http://127.0.0.1:18084/health',timeout=.5) as r:
                    if r.status==200: break
            except OSError: pass
            time.sleep(.25)
        else: raise RuntimeError('DEEP_READINESS_DEADLINE: 180 seconds')
        with HTTP.open(profile.ENDPOINT+'/models',timeout=2) as r: models=json.load(r)
        if [m['id'] for m in models.get('data',[])] != [profile.ALIAS]:
            raise RuntimeError('DEEP_READY_MODEL_MISMATCH')
        report['metrics']['ready_s']=time.monotonic()-start
        claim.check()
        body=json.dumps(dict(model=profile.ALIAS,messages=[dict(role='user',content=prompt)],
                             max_tokens=limits['output_tokens'],temperature=0,stream=True,stream_options=dict(include_usage=True))).encode()
        report['request'] = json.loads(body)
        req=urllib.request.Request(profile.ENDPOINT+'/chat/completions',body,{'Content-Type':'application/json'})
        request_start=time.monotonic();terminal=False
        with HTTP.open(req,timeout=min(240,MAX_SECONDS-(time.monotonic()-start))) as r:
            for line in r:
                if faults: raise RuntimeError(faults[0])
                if not line.startswith(b'data: '): continue
                if line.strip()==b'data: [DONE]': terminal=True;break
                v=json.loads(line[6:])
                if v.get('model') != profile.ALIAS: raise RuntimeError('DEEP_RESPONSE_MODEL_MISMATCH')
                if v.get('system_fingerprint') != 'b11985-6f4cc4d72':
                    raise RuntimeError('DEEP_RESPONSE_BUILD_MISMATCH')
                report['returned_model']=v['model']
                report['backend_fingerprint']=v['system_fingerprint']
                if v.get('timings'): report['metrics']['timings']=v['timings']
                if v.get('usage'): report['metrics']['usage']=v['usage']
                for choice in v.get('choices',[]):
                    text=choice.get('delta',{}).get('content') or ''
                    if text:
                        report['metrics'].setdefault('ttft_s',time.monotonic()-request_start)
                        report['answer']+=text;on_chunk(text)
                    if choice.get('finish_reason'): report['finish_reason']=choice['finish_reason']
        report['metrics']['request_s']=time.monotonic()-request_start
        if not terminal or not report['answer'] or not report['finish_reason']:
            raise RuntimeError('DEEP_INCOMPLETE_STREAM')
        if report['finish_reason'] not in ('stop', 'length'):
            raise RuntimeError('DEEP_UNEXPECTED_FINISH_REASON')
        if report['metrics'].get('usage', {}).get('completion_tokens', 0) > limits['output_tokens']:
            raise RuntimeError('DEEP_OUTPUT_LIMIT_EXCEEDED')
        report['truncated'] = report['finish_reason'] == 'length'
        report['ok']=True
    except Exception as e:
        report['error']=faults[0] if faults else f'{type(e).__name__}: {e}'
    finally:
        done.set()
        try:
            if child is not None: child.stop()
            for t in threads: t.join(7)
            if any(t.is_alive() for t in threads): raise RuntimeError('DEEP_MONITOR_NOT_STOPPED')
            if faults: report.update(ok=False,error=faults[0])
            report['backend_stopped']=child is None or not child.alive()
            if child is not None and occupied(18084):
                raise RuntimeError('DEEP_PORT_STILL_OCCUPIED: reservation retained')
        except Exception:
            claim.retain_uncertainty();raise
        finally:
            report['metrics']['total_s']=time.monotonic()-start
            report['after']=snapshot()
            (out/'result.json').write_text(json.dumps(report,indent=2))
    # Error results still mean a verified dead owned child. The guard completes
    # and releases only here; RemoteClaim poisoning cannot be cleared this way.
    return report
