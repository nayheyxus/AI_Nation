(function(root){'use strict';
  const esc=x=>String(x==null?'':x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const CN=root.AINationCodenameUI;
  const friendly=(kind,id)=>CN?CN.renderName(CN.get(kind,id)):esc(id);
  const terminal=new Set(['COMPLETE','FAILED','CANCELLED','UNKNOWN']);
  const labels={PREPARING_CONTEXT:'Preparing Ghidra context',WAITING_QWEN:'Waiting for Qwen',TOOL_REQUESTED:'Requested tool',RUNNING_GHIDRA:'Running approved Ghidra query',TOOL_RESULT:'Receiving tool result',PREPARING_FINAL:'Preparing final explanation',COMPLETE:'Confirmed completion',FAILED:'Confirmed failure',CANCELLED:'Cancellation confirmed',UNKNOWN:'Outcome UNKNOWN',RECEIVED:'Request admitted'};
  function mount(host,opts){
    let dead=false,timer=null,epoch=0,observeUntil=0;const controllers=new Set();
    const selection=JSON.parse(JSON.stringify(opts.selection));
    const key='ghidra-native:'+JSON.stringify([opts.caseId,opts.targetId,selection]);
    const s={mode:false,question:'Find the checksum function, obtain its code and callers, and explain what the evidence supports.',pending:false,job:null,request:null,jobId:null,message:'Select this experimental mode and deliberately ask once.',unknown:false};
    try{const old=JSON.parse(root.localStorage.getItem(key)||'null');if(old&&/^[a-f0-9]{32}$/.test(old.request)&&(old.jobId===null||/^[a-zA-Z0-9]{1,32}$/.test(old.jobId))){s.request=old.request;s.jobId=old.jobId;s.question=old.question||s.question;s.unknown=!old.jobId;s.message=old.jobId?'A previous request is available. Check its exact job; nothing was re-sent.':'Admission UNKNOWN for the recorded request. No job ID was confirmed; do not resubmit it.';}}catch(e){}
    const current=()=>!dead&&opts.isCurrent();
    const valid=n=>current()&&n===epoch;
    function persist(){try{root.localStorage.setItem(key,JSON.stringify({request:s.request,jobId:s.jobId,question:s.question}));}catch(e){s.message+=' Recovery storage unavailable; keep the displayed job ID.';}}
    async function api(path,body){
      const ctl=new AbortController();controllers.add(ctl);const t=setTimeout(()=>ctl.abort(),8000);
      try{const r=await (opts.fetch||root.fetch.bind(root))('/api/ghidra/'+path,{method:body?'POST':'GET',credentials:'same-origin',headers:body?{'Content-Type':'application/json','X-Ghidra-Work':'1'}:{},body:body?JSON.stringify(body):undefined,signal:ctl.signal});
        const raw=await r.text();const b=JSON.parse(raw);
        if(!r.ok){const err=Error(b.error||'Request refused');err.confirmed=r.status>=400&&r.status<500;throw err;}return b;
      }finally{clearTimeout(t);controllers.delete(ctl);}
    }
    function render(){if(!current())return;
      const j=s.job,n=j&&j.native,f=n&&n.final,a=f&&f.answer,events=n&&n.events||[],last=events.slice(-1)[0];
      const counts=f&&f.tokens||events.filter(e=>e.state==='WAITING_QWEN').map(e=>e.detail);
      const finished=j&&terminal.has(j.state);
      host.innerHTML='<section class="gh-pane gh-native" data-native-state="'+esc(s.unknown?'UNKNOWN':j?j.state:'IDLE')+'"><h2>NATIVE GHIDRA SESSION · EXPERIMENTAL · SEPARATE FROM CASE CHAT</h2><p>ASK SCRAPPY WITH GHIDRA — EXPERIMENTAL</p>'+
        '<p>One selected program · at most three read-only tools and four model exchanges. Answers remain unverified.</p>'+
        '<p>Case '+friendly('case',opts.caseId)+' <code>'+esc(opts.caseId)+'</code> · target '+esc(opts.targetId)+'<br>Program <code>'+esc(selection.program_id)+'</code><br>SHA-256 <code>'+esc(selection.sha256)+'</code></p>'+
        (!opts.enabled?'<p class="gh-warn">'+esc(opts.reason||'NATIVE_TOOLS_NOT_CONFIGURED')+' — native inference is unavailable.</p>':'')+
        '<label><input type="checkbox" data-native="mode"'+(s.mode?' checked':'')+(s.pending||s.jobId?' disabled':'')+'> Select experimental Ghidra tool mode</label>'+
        '<label>Exact question<textarea data-native="question" maxlength="1024"'+(s.pending||s.jobId?' disabled':'')+'>'+esc(s.question)+'</textarea></label>'+
        '<button class="rc-btn primary" data-native="ask"'+(!opts.enabled||!s.mode||s.pending||s.jobId||s.unknown?' disabled':'')+'>Ask once with Ghidra tools</button> '+
        (s.jobId?'<button class="rc-btn" data-native="check"'+(s.pending?' disabled':'')+'>Check exact job</button> ':'')+
        (s.jobId&&!finished?'<button class="rc-btn" data-native="cancel"'+(s.pending?' disabled':'')+'>Request cancellation</button> ':'')+
        (finished?'<button class="rc-btn" data-native="new">Prepare a new question</button>':'')+
        '<p role="status">'+esc(s.message)+'</p>'+(s.request?'<p>Request <code>'+esc(s.request)+'</code> · job '+(s.jobId?friendly('job',s.jobId):'')+' <code>'+esc(s.jobId||'UNKNOWN — admission response not confirmed')+'</code></p>':'')+
        (j?'<p><b>'+esc(labels[j.state]||j.state)+'</b>'+esc(last&&last.detail&&last.detail.name?' · '+last.detail.name:'')+'</p>':'')+
        (n&&n.cancel_requested?'<p>Cancellation requested. No further exchanges after the current operation settles; the running operation is not yet confirmed stopped.</p>':'')+
        counts.map(c=>'<p>Exchange '+c.exchange+': '+c.input_tokens+' input tokens + '+c.completion_cap+' completion cap; '+c.reserved_headroom+' reserved / '+c.context_limit+' tokens.'+(c.actual_usage?' Actual total: '+c.actual_usage.total_tokens+'.':'')+' '+esc((c.omissions||[]).join(' '))+'</p>').join('')+
        events.filter(e=>e.state==='TOOL_REQUESTED'||e.state==='TOOL_RESULT').map(e=>'<details><summary>'+esc(labels[e.state])+' · '+esc(e.detail.name)+'</summary><pre class="gh-result">'+esc(JSON.stringify(e.detail.result||e.detail,null,2))+'</pre></details>').join('')+
        (a?'<h3>ACTUAL GHIDRA RESULT</h3><p>Inspect the exact broker receipts above. These are derived static analysis, not verified hardware findings.</p><h3>AI INTERPRETATION</h3><p>'+esc(a['AI INTERPRETATION'])+'</p><h3>UNSUPPORTED HYPOTHESIS</h3><p>'+esc(a['UNSUPPORTED HYPOTHESIS'])+'</p><h3>UNKNOWN</h3><p>'+esc(a['UNKNOWN'])+'</p><h3>Checked citation identities</h3><pre>'+esc(JSON.stringify({identity:a.identity,analysis_sha256:a.analysis_sha256,citations:a.citations},null,2))+'</pre><p>'+esc(a.limitation)+' Case Fabric NOT ADMITTED · BadgerBook NOT ADDED. Review useful statements and use the existing reviewed-note controls below.</p>':'')+
        (j&&j.error?'<p class="gh-warn">'+esc(j.error)+'</p>':'')+'</section>';
    }
    const baseRender=render;render=function(){baseRender();if(current()&&CN){if(s.jobId)CN.resolve('job',[{id:s.jobId}]);CN.decorate(host);}};
    async function readJob(n,repeat){
      if(!valid(n))return;
      if(Date.now()>observeUntil){s.pending=false;s.unknown=true;s.message='Observation ended; job outcome UNKNOWN. Check the exact job to recover without resubmitting.';render();return;}
      try{const j=await api('tool-job?case='+encodeURIComponent(opts.caseId)+'&request='+encodeURIComponent(s.request)+'&job='+encodeURIComponent(s.jobId));
        if(!valid(n))return;
        if(!j||j.id!==s.jobId||!j.native||j.native.request_id!==s.request||JSON.stringify(j.native.binding)!==JSON.stringify({...selection,target_id:opts.targetId})){
          // Compare object values independently of JSON key order.
          if(!j||j.id!==s.jobId||!j.native||j.native.request_id!==s.request||!Object.entries({...selection,target_id:opts.targetId}).every(([k,v])=>j.native.binding&&j.native.binding[k]===v))throw Error('Job identity mismatch');
        }
        s.job=j;s.unknown=false;s.message=labels[j.state]||'Last observed state: '+j.state;
        if(repeat&&!terminal.has(j.state))timer=setTimeout(()=>readJob(n,true),750);
      }catch(e){if(valid(n)){s.unknown=true;s.message='Job status UNKNOWN: '+e.message+'. Check the same job; nothing was re-sent.';}}
      finally{if(valid(n)){s.pending=false;render();}}
    }
    async function click(e){const b=e.target.closest('[data-native]');if(!b||!host.contains(b)||!current())return;const act=b.dataset.native;
      if(act==='new'){
        if(!s.job||!terminal.has(s.job.state))return;clearTimeout(timer);epoch++;s.job=null;s.jobId=null;s.request=null;s.mode=false;s.unknown=false;s.message='A new deliberate request is required.';try{root.localStorage.removeItem(key);}catch(e){}render();return;
      }
      if(!['ask','check','cancel'].includes(act)||s.pending)return;
      clearTimeout(timer);observeUntil=Date.now()+300000;const n=++epoch;s.pending=true;render();
      try{
        if(act==='ask'){
          if(!opts.enabled||!s.mode||s.jobId||s.unknown)throw Error('Explicit enabled mode required');
          if(!s.question.trim()||new TextEncoder().encode(s.question).length>2048)throw Error('Question exceeds the 2,048-byte bound');
          s.request=root.crypto.randomUUID().replace(/-/g,'');
          persist(); // retain admission uncertainty even if the response is lost
          const r=await api('tool-start',{mode:'GHIDRA_NATIVE_EXPERIMENTAL',request_id:s.request,visit:String(opts.visit),case_id:opts.caseId,target_id:opts.targetId,selection,question:s.question,approved:true});
          if(!r||r.request_id!==s.request||!/^[A-Za-z0-9]{1,32}$/.test(r.job_id))throw Error('Admission response identity missing');
          // A late ACK still belongs to its original request. Retain it for
          // deliberate recovery without touching an obsolete presentation.
          if(!valid(n)){try{root.localStorage.setItem(key,JSON.stringify({request:s.request,jobId:r.job_id,question:s.question}));}catch(e){}return;}
          s.jobId=r.job_id;persist();
        }else if(act==='cancel'){
          await api('tool-cancel',{case_id:opts.caseId,request_id:s.request,job_id:s.jobId});if(!valid(n))return;
          s.message='Cancellation requested; awaiting confirmed outcome.';
        }
        if(valid(n)&&s.jobId)await readJob(n,true);
      }catch(err){if(valid(n)){s.unknown=!err.confirmed;s.message=(err.confirmed?'Request refused: ':'Outcome UNKNOWN: ')+err.message+'. No automatic resubmission.';if(err.confirmed&&!s.jobId){s.request=null;try{root.localStorage.removeItem(key);}catch(e){}}}}
      finally{if(valid(n)){s.pending=false;render();}}
    }
    function input(e){if(!current())return;if(e.target.dataset.native==='mode'){s.mode=e.target.checked;render();}if(e.target.dataset.native==='question')s.question=e.target.value;}
    function destroy(){dead=true;epoch++;clearTimeout(timer);controllers.forEach(c=>c.abort());controllers.clear();host.removeEventListener('click',click);host.removeEventListener('input',input);host.innerHTML='';}
    host.addEventListener('click',click);host.addEventListener('input',input);render();
    return {destroy,state:s,resources:()=>({controllers:controllers.size,dead})};
  }
  root.AINationGhidraNative={mount};if(typeof module!=='undefined')module.exports={mount};
})(typeof window!=='undefined'?window:globalThis);
