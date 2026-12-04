"""R1 Cleanroom boundary: bytes + provenance + current server-owned case target.

No provider client. The accepted R0 broker remains the sole model tool authority.
The context reader is injected in tests; the application uses fixed Labs GET.
"""
import base64, copy, json, re
from .core import Lab, require, text, closed, digest, encoded, atomic, MAX_INPUT, IDENTITY, prepare_question

FIELDS=('case_id','target_id','session_id','artifact_id','name','sha256','byte_length','source','acquisition','imported_at','bytes_base64','approved')

def identifier(value):
    text(value,128);require(bool(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,127}',value)),'INVALID_ID');return value

class Integration:
    def __init__(self,lab,context):self.lab=lab;self.context=context
    def authorize(self,case,target=None):
        identifier(case);self.lab.case(case)
        packet=self.context(case).get('packet',{})
        require(packet.get('investigation_id')==case,'CASE_CONTEXT_MISMATCH')
        actual=packet.get('target',{}).get('target_id');identifier(actual)
        require(target is None or actual==target,'TARGET_IDENTITY_REFUSED')
        return actual
    def artifact(self,case,aid):
        a=self.lab.artifacts.get(aid)
        require(a is not None and a['case_id']==case,'ARTIFACT_IDENTITY_REFUSED')
        require('cleanroom' in a,'CLEANROOM_TRANSFER_REQUIRED');self.authorize(case,a['target_id']);return a
    def job(self,case,jid):
        j=self.lab.get(case,jid);self.artifact(case,j['artifact_id']);return j
    def binding(self,case,selection):
        j=self.lab.binding(case,selection);self.artifact(case,j['artifact_id']);return j
    def handoff(self,b):
        closed(b,FIELDS,FIELDS);require(b['approved'] is True,'OPERATOR_APPROVAL_REQUIRED')
        for k in ('case_id','target_id','session_id','artifact_id'):identifier(b[k])
        self.authorize(b['case_id'],b['target_id'])
        require(type(b['byte_length']) is int and 0<b['byte_length']<=MAX_INPUT,'INPUT_BOUND')
        require(type(b['bytes_base64']) is str and len(b['bytes_base64'])<=((MAX_INPUT+2)//3)*4,'INPUT_BOUND')
        data=base64.b64decode(b['bytes_base64'],validate=True)
        require(len(data)==b['byte_length'] and digest(data)==b['sha256'],'CLEANROOM_BYTES_MISMATCH')
        # Descriptor/text input never becomes firmware by choosing a BinaryLoader.
        try:descriptor=json.loads(data.decode('utf8'))
        except (ValueError,UnicodeError):descriptor=None
        require(not isinstance(descriptor,(dict,list)),'DESCRIPTOR_IS_NOT_BINARY')
        for k,cap in (('name',640),('source',160),('imported_at',128)):text(b[k],cap)
        require(type(b['acquisition']) is str and len(b['acquisition'].encode())<=1600,'ACQUISITION_BOUND')
        provenance={k:b[k] for k in FIELDS if k not in ('bytes_base64','approved')}
        provenance['classification']='OPERATOR_REPORTED_ACQUISITION'
        transfer_key=digest(encoded(provenance))
        with self.lab.lock:
            for a in self.lab.artifacts.values():
                if a.get('transfer_key')==transfer_key:
                    require(self.lab.original(b['case_id'],a['artifact_id'])==data,'ARTIFACT_CHANGED')
                    return copy.deepcopy(a)|{'transfer_cache_hit':True}
            # The full source name stays in provenance; R0's bounded label is retained.
            label=b['name'].encode()[:128].decode('utf8',errors='ignore')
            a=self.lab.register(b['case_id'],label,data,'binary',True)
            a.update(cleanroom=provenance,target_id=b['target_id'],transfer_key=transfer_key)
            atomic(self.lab.root/'artifacts'/a['artifact_id']/'record.json',a)
            self.lab.artifacts[a['artifact_id']]=a
            return copy.deepcopy(a)
    def start(self,b):
        closed(b,{'case_id','artifact_id','configuration','approved'},{'case_id','artifact_id','configuration','approved'})
        self.artifact(b['case_id'],b['artifact_id'])
        return self.lab.start(b['case_id'],b['artifact_id'],b['configuration'],b['approved'])
    def query(self,b):
        closed(b,{'case_id','selection','call'},{'case_id','selection','call'})
        self.binding(b['case_id'],b['selection'])
        return self.lab.broker(b['case_id'],b['selection'],b['call'])
    def prepare(self,b):
        closed(b,{'case_id','selection','address','question','mode'},{'case_id','selection','address','question','mode'})
        require(b['mode']=='GHIDRA_ASSISTED_OPERATOR','INVESTIGATION_MODE_REQUIRED')
        self.binding(b['case_id'],b['selection'])
        return prepare_question(self.lab,b['case_id'],b['selection'],b['address'],b['question'])|{'mode':b['mode'],'native_qwen':'PENDING','tool_authority':'R0_READ_ONLY_ALLOWLIST','submission':'Operator reviews then explicitly uses existing case ask; no model call here'}
    def simulate(self,case,selection,question,selector):
        from .core import simulated_investigation
        owner=self
        class BoundBroker:
            def binding(self,c,s):return owner.binding(c,s)
            def analysis(self,j):owner.artifact(j['case_id'],j['artifact_id']);return owner.lab.analysis(j)
            def broker(self,c,s,call,budget):owner.binding(c,s);return owner.lab.broker(c,s,call,budget)
        return simulated_investigation(BoundBroker(),case,selection,question,selector)
