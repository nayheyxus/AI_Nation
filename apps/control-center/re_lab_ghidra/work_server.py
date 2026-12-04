"""Explicit WORK loopback service; never imported by the production server.

python -m re_lab_ghidra.work_server --root <new WORK root> --case CASE-ID
Default engine unavailable. --mock enables ONLY the deterministic benign fixture.
--runtime-pin selects locally pinned Ghidra. No real model endpoint is provided.
"""
import argparse, base64, json, mimetypes, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from .core import Lab, MockEngine, Refusal, closed, require, encoded, schemas, prepare_question, MAX_INPUT, IDENTITY, work_root
from .fixture import binary
from .headless import HeadlessEngine, make_pin

STATIC=Path(__file__).resolve().parent.parent/'static/future-modules'

def make_server(lab,port=0):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args):pass
        def reply(self,status,value,ctype='application/json'):
            raw=value if isinstance(value,bytes) else encoded(value)
            self.send_response(status);self.send_header('Content-Type',ctype);self.send_header('Content-Length',str(len(raw)));self.send_header('Cache-Control','no-store');self.send_header('X-Content-Type-Options','nosniff');self.end_headers()
            try:self.wfile.write(raw)
            except (BrokenPipeError,ConnectionResetError):pass
        def do_GET(self):self.handle_request(False)
        def do_POST(self):self.handle_request(True)
        def handle_request(self,post):
            try:
                origin='http://127.0.0.1:'+str(self.server.server_port)
                require(self.headers.get('Host')==origin[7:],'HOST_REFUSED')
                u=urlsplit(self.path);params=parse_qs(u.query);path=u.path
                if post:
                    require(self.headers.get('Origin')==origin and self.headers.get('X-Ghidra-Work')=='1','ORIGIN_REFUSED')
                    require(self.headers.get('Content-Type')=='application/json','CONTENT_TYPE_REFUSED')
                    size=int(self.headers.get('Content-Length','0'));require(0<size<=MAX_INPUT*2,'BODY_BOUND')
                    b=json.loads(self.rfile.read(size));require(type(b) is dict,'JSON_OBJECT_REQUIRED')
                else:b={}
                if path=='/api/ghidra/status' and not post:return self.reply(200,{'runtime':lab.engine.available(),'schemas':schemas(),'real_qwen':'PENDING','mode':'WORK_ONLY','cases':sorted(lab.cases)})
                if path=='/api/ghidra/list' and not post:
                    case=params.get('case',[''])[0];lab.case(case)
                    return self.reply(200,{'artifacts':[a for a in lab.artifacts.values() if a['case_id']==case],'jobs':[lab.get(case,k) for k,j in list(lab.jobs.items()) if j['case_id']==case]})
                if path=='/api/ghidra/job' and not post:return self.reply(200,lab.get(params.get('case',[''])[0],params.get('job',[''])[0]))
                if path=='/api/ghidra/fixture' and not post:return self.reply(200,binary(),'application/octet-stream')
                if path=='/api/ghidra/original' and not post:return self.reply(200,lab.original(params.get('case',[''])[0],params.get('artifact',[''])[0]),'application/octet-stream')
                if path=='/api/ghidra/export' and not post:
                    j=lab.get(params.get('case',[''])[0],params.get('job',[''])[0]);return self.reply(200,{'record':j,'analysis':lab.analysis(j)})
                if path=='/api/ghidra/function' and not post:
                    case=params.get('case',[''])[0];j=lab.get(case,params.get('job',[''])[0])
                    return self.reply(200,lab.full_function(case,{k:j[k] for k in IDENTITY},params.get('address',[''])[0]))
                if path=='/api/ghidra/artifacts' and post:
                    closed(b,{'case_id','name','bytes_base64','kind','approved'},{'case_id','name','bytes_base64','kind','approved'})
                    return self.reply(201,lab.register(b['case_id'],b['name'],base64.b64decode(b['bytes_base64'],validate=True),b['kind'],b['approved']))
                if path=='/api/ghidra/start' and post:
                    closed(b,{'case_id','artifact_id','configuration','approved'},{'case_id','artifact_id','configuration','approved'})
                    return self.reply(202,lab.start(b['case_id'],b['artifact_id'],b['configuration'],b['approved']))
                if path=='/api/ghidra/cancel' and post:
                    closed(b,{'case_id','job_id'},{'case_id','job_id'});return self.reply(200,lab.cancel(b['case_id'],b['job_id']))
                if path=='/api/ghidra/query' and post:
                    closed(b,{'case_id','selection','call'},{'case_id','selection','call'});return self.reply(200,lab.broker(b['case_id'],b['selection'],b['call']))
                if path=='/api/ghidra/prepare' and post:
                    closed(b,{'case_id','selection','address','question'},{'case_id','selection','address','question'});return self.reply(200,prepare_question(lab,b['case_id'],b['selection'],b['address'],b['question']))
                if path=='/api/ghidra/notes' and post:
                    closed(b,{'case_id','selection','address','text','kind','reviewer'},{'case_id','selection','address','text','kind','reviewer'})
                    return self.reply(201,lab.note(b['case_id'],b['selection'],b['address'],b['text'],b['kind'],b['reviewer']))
                # Exact public module basenames only. No directories, artwork, or arbitrary path reads.
                name=path.rsplit('/',1)[-1]
                if not post and path=='/static/future-modules/'+name and (name.startswith('re-lab-') or name=='ain-codenames.js') and name.endswith(('.js','.css','.html')):
                    p=STATIC/name
                    if p.is_file():return self.reply(200,p.read_bytes(),mimetypes.guess_type(name)[0] or 'text/plain')
                if not post and path=='/':
                    return self.reply(200,b'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/static/future-modules/re-lab-case.css"><link rel="stylesheet" href="/static/future-modules/re-lab-ghidra.css"><body><div id="app"></div><script src="/static/future-modules/re-lab-ghidra.js"></script><script>const c=new URLSearchParams(location.search).get("case"); AINationGhidra.mount(document.getElementById("app"),{caseId:c,visit:1,isCurrent:()=>true});</script></body>','text/html')
                self.reply(404,{'error':'ROUTE_NOT_FOUND'})
            except Refusal as e:self.reply(422,{'error':e.code})
            except (ValueError,KeyError,TypeError):self.reply(422,{'error':'MALFORMED_REQUEST'})
            except Exception:self.reply(500,{'error':'WORK_SERVICE_FAILURE'})
    server=ThreadingHTTPServer(('127.0.0.1',port),Handler);server.daemon_threads=False;return server

def main():
    p=argparse.ArgumentParser();p.add_argument('--root',required=True);p.add_argument('--case',action='append',required=True);p.add_argument('--port',type=int,default=19341)
    g=p.add_mutually_exclusive_group();g.add_argument('--mock',action='store_true');g.add_argument('--runtime-pin');a=p.parse_args()
    root=work_root(a.root);require(not root.exists() or (root/'GHIDRA_WORK_ONLY').is_file(),'EXISTING_NON_WORK_ROOT_REFUSED');root.mkdir(parents=True,exist_ok=True)
    (root/'GHIDRA_WORK_ONLY').touch()
    engine=MockEngine() if a.mock else HeadlessEngine(json.loads(Path(a.runtime_pin).read_bytes())) if a.runtime_pin else None
    lab=Lab(root,a.case,engine);server=make_server(lab,a.port)
    try:
        print('WORK ONLY http://127.0.0.1:'+str(server.server_port)+'/?case='+a.case[0],flush=True);server.serve_forever()
    finally:server.server_close();lab.close()
if __name__=='__main__':main()
