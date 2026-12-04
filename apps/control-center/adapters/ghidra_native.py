"""Ghidra native runner in Ask's job registry and coordinator reservation authority.

No independent inference socket, model lifecycle, retries, or fleet routing.
Only trusted application configuration can construct this runner. Browser data
cannot choose a provider, path, schema, system prompt or executable.
"""
import copy, json, re, threading, time
from contextlib import contextmanager
from urllib.parse import urlsplit
from re_lab_ghidra.core import IDENTITY, Refusal, require, closed, text, digest, encoded, atomic
from re_lab_ghidra.integration import identifier
from re_lab_ghidra import native

TERMINAL={'COMPLETE','FAILED','CANCELLED','UNKNOWN'}

class ProtectedProvider:
    model='x1-local'
    def __init__(self,deadline,save):self.deadline=deadline;self.save=save;self.turn=0;self.claim=None
    def refresh(self):
        from adapters import auto_route,warm_selection
        import coordinator
        rows=warm_selection.candidates(auto_route.availability_snapshot(force=True,node_ids=['X1']),
                                       'general',override='X1',required_context=4096)
        require(len(rows)==1 and rows[0]['observed_model']==self.model,'X1_RESIDENT_MODEL_UNAVAILABLE')
        a=rows[0].get('admission') or {}
        require(a.get('owner')=='REINS' and a.get('pid_alive') is True and a.get('backend_control') is True
                and a.get('busy') is False and a.get('reserved') is not True and not a.get('unmanaged_pids'),
                'REINS_WORKER_NOT_AVAILABLE')
        from node_reservation import require_available
        require_available('X1')  # authoritative reservation check, including our own held claim
        worker=copy.deepcopy(auto_route.worker_profile('X1'))
        require(worker and worker.get('id')=='X1' and worker.get('model')==self.model and
                worker.get('base')==coordinator.X1_LOCAL['base']=='http://127.0.0.1:8082/v1',
                'PROVEN_PROVIDER_PROFILE_REQUIRED')
        require(time.monotonic()<self.deadline,'SESSION_DEADLINE')
        worker.update(timeout_s=min(90,max(.1,self.deadline-time.monotonic())),request_deadline=self.deadline,
                      response_limit_bytes=65536,refuse_redirects=True,no_stream_retry=True)
        self.worker=worker
    def utility(self,path,body=None):
        import coordinator
        require(path in ('/props','/slots','/apply-template','/tokenize'),'UTILITY_NOT_ALLOWED')
        require(self.claim is not None,'PROTECTED_SESSION_REQUIRED');self.claim.check()
        status,value,ms=coordinator._http('POST' if body is not None else 'GET',
            'http://127.0.0.1:8082'+path,body=body,timeout=min(10,max(.1,self.deadline-time.monotonic())),
            deadline=self.deadline,response_limit_bytes=1024*1024,refuse_redirects=True)
        require(status==200,'TOKENIZER_OR_MODEL_METADATA_UNAVAILABLE')
        return value
    def identity(self):
        p=self.utility('/props')
        require(p.get('model_alias')==self.model and p.get('build_info')=='b11160-70c4e1582' and
                p.get('model_path','').replace('\\','/').endswith('/Qwen3-8B-Q4_K_M.gguf') and
                p.get('default_generation_settings',{}).get('n_ctx')==4096 and p.get('total_slots')==1 and
                all(p.get('chat_template_caps',{}).get(k) is True for k in ('supports_tools','supports_tool_calls')),
                'PROVEN_MODEL_CONTRACT_CHANGED')
        fingerprint=digest(encoded({k:p.get(k) for k in ('model_alias','build_info','model_path','chat_template','default_generation_settings','chat_template_caps')}))
        if hasattr(self,'fingerprint'):require(fingerprint==self.fingerprint,'MODEL_CHANGED_DURING_SESSION')
        self.fingerprint=fingerprint
        slots=self.utility('/slots')
        require(type(slots) is list and len(slots)==1 and slots[0].get('is_processing') is False and slots[0].get('n_ctx')==4096,'MODEL_SLOT_NOT_IDLE')
    @contextmanager
    def session(self):
        from node_reservation import operation
        from external_execution import scope
        self.refresh()
        with scope(self.worker,capability='general',required_context=4096):
            with operation('X1','INFERENCE',ttl_s=360) as claim:
                self.claim=claim
                # A session has not dispatched inference yet. The same claim is
                # marked uncertain immediately before each provider POST.
                claim.completed()
                try:self.identity();yield self
                finally:self.claim=None
    def count(self,body):
        self.identity()
        args={k:copy.deepcopy(body[k]) for k in ('messages','tools','tool_choice','parallel_tool_calls','chat_template_kwargs') if k in body}
        args['add_generation_prompt']=True
        rendered=self.utility('/apply-template',args)
        require(type(rendered) is dict and type(rendered.get('prompt')) is str,'TEMPLATE_UNAVAILABLE')
        tokenized=self.utility('/tokenize',{'content':rendered['prompt'],'add_special':False,'parse_special':True})
        tokens=tokenized.get('tokens') if type(tokenized) is dict else None
        require(type(tokens) is list and len(tokens)<=32768 and all(type(t) is int for t in tokens),'TOKEN_COUNT_UNAVAILABLE')
        self.save('count-%02d.json'%(self.turn+1),{'template_request':args,'rendered':rendered,'tokenization':tokenized})
        return len(tokens)
    def exchange(self,body):
        import coordinator
        self.refresh();self.identity();self.claim.check()
        require(body['model']==self.model and body['stream'] is False,'NATIVE_REQUEST_REQUIRED')
        self.turn+=1;require(self.turn<=4,'EXCHANGE_LIMIT')
        # build_chat_body's trusted extra_body profile preserves the complete
        # native transcript. chat() applies the existing admission, reservation,
        # transport freshness, response bound and uncertainty contracts.
        worker={**self.worker,'extra_body':copy.deepcopy(body)}
        self.claim.dispatch()
        result=coordinator.chat(worker,'',system='Native Ghidra session')
        self.save('provider-%02d-raw.json'%self.turn,result)
        if not result.get('http_status'):raise TimeoutError('PROVIDER_OUTCOME_UNKNOWN')
        self.claim.completed()
        require(result['http_status']==200,'PROVIDER_HTTP_REFUSED')
        payload=result['payload']
        require(type(payload) is dict and payload.get('model')==self.model and
                payload.get('system_fingerprint')=='b11160-70c4e1582','PROVIDER_IDENTITY_CHANGED')
        return payload

class Sessions:
    def __init__(self,service,*,provider_factory=ProtectedProvider):
        self.service=service;self.factory=provider_factory;self.lock=threading.RLock();self.flags={};self.dead=False
        self.root=service.lab.root/'native-sessions';self.root.mkdir(exist_ok=True)
        self.records={}
        for p in self.root.glob('*/job.json'):
            row=json.loads(p.read_bytes());identifier(row['native']['request_id'])
            if row['state'] not in TERMINAL:
                row['state']='UNKNOWN';row['error']='PROCESS_RESTART_OUTCOME_UNKNOWN';atomic(p,row)
            self.records[row['native']['request_id']]=row
    def save(self,job,name,value):
        d=self.root/job['native']['request_id'];d.mkdir(exist_ok=True)
        atomic(d/name,value)
    def checkpoint(self,job):self.save(job,'job.json',job)
    def validate(self,b):
        fields={'mode','request_id','visit','case_id','target_id','selection','question','approved'}
        closed(b,fields,fields);require(b['mode']==native.MODE and b['approved'] is True,'EXPLICIT_NATIVE_MODE_REQUIRED')
        identifier(b['request_id']);text(b['visit'],128);text(b['question'],2048)
        require(len(b['request_id'])==32 and re.fullmatch('[a-f0-9]{32}',b['request_id']),'REQUEST_ID_REQUIRED')
        self.service.authorize(b['case_id'],b['target_id']);j=self.service.binding(b['case_id'],b['selection'])
        require(j['state']=='SUCCEEDED' and j['engine']=='GHIDRA','GENUINE_ANALYSIS_REQUIRED')
        require(self.service.lab.engine.available().get('available') is True and self.service.lab.engine.kind=='GHIDRA','RUNTIME_UNAVAILABLE')
        self.service.lab.analysis(j)
        return j
    def start(self,b):
        from adapters import ask
        j=self.validate(b);key=b['request_id'];fingerprint=digest(encoded(b))
        with self.lock:
            require(not self.dead,'SHUTTING_DOWN')
            prior=self.records.get(key)
            if prior:
                require(prior['native']['request_fingerprint']==fingerprint,'REQUEST_ID_REUSE_REFUSED')
                return {'job_id':prior['id'],'request_id':key,'state':prior['state'],'reused':True}
            require(len(self.records)<50,'NATIVE_SESSION_QUOTA')
            require(not any(x['state'] not in TERMINAL for x in self.records.values()),'NATIVE_SESSION_BUSY')
            # Ask owns creation, execution thread and the existing /api/jobs view.
            try:job=ask._new_job(native.MODE,b['question'],preserve_existing=True)
            except ValueError:raise Refusal('ASK_JOB_CAPACITY_REACHED')
            job.update(tools_requested=True,probe_scope=['X1'],auto_wake_enabled=False,
                native={'request_id':key,'request_fingerprint':fingerprint,'visit':b['visit'],
                        'binding':dict(b['selection'],target_id=b['target_id']),
                        'analysis_sha256':j['analysis_sha256'],'events':[],'tool_calls':0,'exchanges':0,
                        'cancel_requested':False,'case_fabric_status':'NOT_ADMITTED','badgerbook_status':'NOT_ADDED'})
            self.records[key]=job;self.flags[key]=threading.Event();self.checkpoint(job)
            ask.launch_ghidra(job,self.run)
            return {'job_id':job['id'],'request_id':key,'state':job['state'],'reused':False}
    def lookup(self,case,request,job_id):
        identifier(request);identifier(job_id)
        with self.lock:
            j=self.records.get(request);require(j is not None and j['id']==job_id,'UNKNOWN_NATIVE_JOB')
            binding=j['native']['binding'];require(binding['case_id']==case,'CASE_IDENTITY_REFUSED')
            self.service.authorize(case,binding['target_id']);self.service.binding(case,{k:binding[k] for k in IDENTITY})
            return j
    def get(self,case,request,job_id):
        with self.lock:return copy.deepcopy(self.lookup(case,request,job_id))
    def cancel(self,b):
        closed(b,{'case_id','request_id','job_id'},{'case_id','request_id','job_id'})
        with self.lock:
            job=self.lookup(b['case_id'],b['request_id'],b['job_id'])
            if job['state'] not in TERMINAL:
                job['native']['cancel_requested']=True;self.flags[b['request_id']].set();self.checkpoint(job)
            return {'job_id':job['id'],'request_id':b['request_id'],'state':job['state'],
                    'cancel_requested':job['native']['cancel_requested'],
                    'detail':'No further exchange after cancellation is observed. An in-flight provider outcome is still unconfirmed.'}
    def run(self,job):
        from adapters import ask
        key=job['native']['request_id'];flag=self.flags[key];deadline=time.monotonic()+300
        def emit(state,detail):
            with self.lock:
                ask._advance(job,state,detail.get('name') if type(detail) is dict else None)
                event={'state':state,'at':ask._now(),'detail':copy.deepcopy(detail)}
                job['native']['events'].append(event)
                if state=='WAITING_QWEN':job['native']['exchanges']=detail['exchange']
                if state=='TOOL_RESULT':job['native']['tool_calls']+=1
                self.checkpoint(job)
        save=lambda name,value:self.save(job,name,value)
        try:
            emit('PREPARING_CONTEXT',None)
            verify=getattr(self.service.lab.engine,'verify',None)
            require(callable(verify),'RUNTIME_PIN_REQUIRED');verify()
            provider=self.factory(deadline,save)
            with provider.session():
                result=native.run(self.service,job['native']['binding'],job['prompt'],provider,emit,save,flag.is_set,deadline)
            require(not flag.is_set(),'CANCEL_REQUESTED')
            with self.lock:
                job['native']['final']=result
                a=result['answer'];job['result']={'answer':'AI INTERPRETATION\n'+a['AI INTERPRETATION']+'\n\nUNSUPPORTED HYPOTHESIS\n'+a['UNSUPPORTED HYPOTHESIS']+'\n\nUNKNOWN\n'+a['UNKNOWN'],
                    'worker':'X1','model':'x1-local','returned_model':'x1-local','finish_reason':'stop',
                    'warnings':['Experimental interpretation; not verified evidence.']}
                ask._advance(job,'COMPLETE')
        except TimeoutError:
            job['error']='PROVIDER_OUTCOME_UNKNOWN';ask._advance(job,'UNKNOWN',job['error'])
        except Refusal as exc:
            job['error']=exc.code;ask._advance(job,'CANCELLED' if exc.code=='CANCEL_REQUESTED' else 'FAILED',exc.code)
        except Exception as exc:
            # A connection/authority/persistence fault is not proof that inference
            # never ran or stopped. Retain exact identifiers; never restart it.
            job['error']='NATIVE_SESSION_OUTCOME_UNKNOWN:'+type(exc).__name__;ask._advance(job,'UNKNOWN',job['error'])
        finally:
            with self.lock:
                self.save(job,'terminal.json',{'state':job['state'],'error':job['error'],'inference_retry':False})
                self.checkpoint(job)
    def close(self):
        with self.lock:
            self.dead=True
            for flag in self.flags.values():flag.set()
            for j in self.records.values():
                if j['state'] not in TERMINAL:
                    j['native']['cancel_requested']=True;self.checkpoint(j)
