/* Ghidra R0 WORK seam. Exact-case, explicit operator actions; no model or hardware client. */
(function(root){'use strict';
  const esc=x=>String(x==null?'':x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const CN=root.AINationCodenameUI;
  const friendly=(kind,id)=>CN?CN.renderName(CN.get(kind,id)):esc(id);
  const controls=(kind,id)=>CN?CN.controls(kind,id):'';
  const keys=['case_id','artifact_id','job_id','program_id','sha256'];
  const identity=j=>Object.fromEntries(keys.map(k=>[k,j[k]]));
  const bytes=s=>new TextEncoder().encode(s).length;
  function saveBadgerBook(store,n){
    const J=root.AINationRELabScrappyJournal;
    if(!J||!n||n.classification!=='OPERATOR_NOTE_UNVERIFIED')throw Error('Reviewed note required');
    const cid=n.identity.case_id;let j=store.load(cid)||store.create({case_id:cid,case_label:cid});
    if(j.entries.some(e=>e.source_provenance&&e.source_provenance.note_id===n.note_id))throw Error('This note is already in BadgerBook');
    const kind=n.kind==='hypothesis'?'hypothesis':'operator-note';
    const content=n.source_classification+' · UNVERIFIED\n'+n.text+'\nFunction address: '+n.address+'\n'+JSON.stringify(n.identity)+'\nAnalysis: '+n.analysis_sha256;
    const e=J.createEntry(kind==='hypothesis'?'hypotheses':'operator_notes',kind,content);
    e.source_provenance=JSON.parse(JSON.stringify(n));e.note_review={by:n.reviewer,at:new Date().toISOString()};
    j.entries.push(e);const r=store.save(j);if(!r.ok)throw Error(r.error||'BadgerBook save failed');return e;
  }
  function mount(host,opts){
    let dead=false,epoch=0,timer=null;const controllers=new Set();
    let nativeHost=null,nativeView=null,nativeSelection=null;
    function dropNative(){if(nativeView)nativeView.destroy();nativeView=null;nativeHost=null;nativeSelection=null;}
    function syncNative(){
      if(!opts.converged||!s.selection||!root.AINationGhidraNative){dropNative();return;}
      const selected=JSON.stringify(s.selection);
      if(nativeSelection!==selected){dropNative();nativeSelection=selected;nativeHost=document.createElement('div');
        nativeView=root.AINationGhidraNative.mount(nativeHost,{caseId:opts.caseId,targetId:opts.targetId,visit:opts.visit,selection:s.selection,
          enabled:!!(s.nativeTools&&s.nativeTools.enabled),reason:s.nativeTools&&s.nativeTools.reason,
          isCurrent:()=>current()&&JSON.stringify(s.selection)===selected});}
      host.appendChild(nativeHost);
    }
    const s={handoff:opts.handoff||null,runtime:null,artifacts:[],jobs:[],artifact:'',job:null,selection:null,functions:[],next:null,fn:null,result:null,query:'',question:'Explain this function and identify what remains uncertain.',prepared:null,note:'',kind:'analysis-note',reviewer:'',receipt:null,message:'Checking WORK runtime…',busy:false,approved:false,loader:'',language:'',base:''};
    const current=()=>!dead&&opts.isCurrent();
    const valid=e=>current()&&e===epoch;
    async function api(path,body){
      const controller=new AbortController();controllers.add(controller);
      const timeout=setTimeout(()=>controller.abort(),125000);
      try{const r=await fetch('/api/ghidra/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Ghidra-Work':'1'}:{},body:body?JSON.stringify(body):undefined,signal:controller.signal});
        const value=await r.json();if(!r.ok)throw Error(value.error||'Request failed');return value;
      }finally{clearTimeout(timeout);controllers.delete(controller);}
    }
    function render(){if(!current())return;
      const j=s.job,sel=s.selection,r=s.runtime;
      host.innerHTML='<section class="gh-view"><header class="gh-header"><div><span class="gh-eyebrow">ANALYSIS TOOLS / WORK ONLY</span><h1>Ghidra analysis</h1><p>Inspect one binary. Retrieve one function. Keep every conclusion traceable.</p></div><button data-gh="close" class="rc-btn ghost">Close</button></header>'+
      '<div class="gh-banner '+(r&&r.kind==='GHIDRA'?'':'gh-warn')+'"><b>'+esc(r?r.kind==='MOCK'?'SYNTHETIC FIXTURE · NOT GHIDRA OUTPUT':r.kind==='GHIDRA'?'PINNED GHIDRA '+r.version:'GHIDRA UNAVAILABLE':'Checking runtime')+'</b><span>Native tools require explicit experimental mode and approved WORK configuration</span></div>'+
      '<div class="gh-case">Origin case '+friendly('case',opts.caseId)+' <code>'+esc(opts.caseId)+'</code><br>Original bytes → derived analysis → reviewed note. AI explanations remain interpretations.</div><p class="gh-status" role="status">'+esc(s.message)+'</p>'+
      '<ol class="fs-gh-steps" aria-label="Analysis progression">'+[['Artifact',!!(s.artifact||s.handoff)],['Analysis',!!sel],['Function',!!s.fn],['Ask',!!s.prepared],['Note',!!s.receipt]].map(([name,ready],i)=>'<li class="'+(ready?'ready':'')+'">'+(i+1)+' '+name+'<small>'+(['','', '', 'Question review prepared', 'Reviewed note saved'][i]||'Selected')+(ready?'':' — not yet')+'</small></li>').join('')+'</ol>'+
      '<div class="gh-grid"><aside class="gh-pane"><h2>1. Select artifact</h2>'+(opts.converged?'<p>Transfer an explicitly selected binary from Cleanroom.</p>':'')+(s.handoff?'<div class="gh-record"><b>'+esc(s.handoff.name)+'</b><p>'+s.handoff.byte_length+' bytes · target '+esc(s.handoff.target_id)+'</p><code>'+esc(s.handoff.sha256)+'</code><p>Cleanroom '+esc(s.handoff.session_id)+' / '+esc(s.handoff.artifact_id)+'</p></div>':'')+'<label>Registered binary<select data-field="artifact"><option value="">Choose exact artifact…</option>'+s.artifacts.map(a=>'<option value="'+esc(a.artifact_id)+'"'+(a.artifact_id===s.artifact?' selected':'')+'>'+esc(a.name)+' · '+a.artifact_id.slice(-8)+'</option>').join('')+'</select></label>'+
      '<label class="gh-check"><input type="checkbox" data-field="approved"'+(s.approved?' checked':'')+'> I approve importing and analyzing these binary bytes.</label>'+(!opts.converged?'<label>Import binary file<input type="file" data-file="binary"></label>':'')+
      (!opts.converged&&r&&r.kind==='MOCK'?'<button data-gh="fixture" class="rc-btn">Register benign test fixture</button>':'')+
      '<details><summary>Raw firmware loader settings</summary><p>No architecture is guessed. Raw images require all three fields.</p>'+['loader','language','base'].map(k=>'<label>'+k+'<input data-field="'+k+'" value="'+esc(s[k])+'"></label>').join('')+'</details>'+
      '<button data-gh="start" class="rc-btn primary"'+((!s.artifact&&!s.handoff)||!s.approved||s.busy||!r||!r.available?' disabled':'')+'>Start '+(r&&r.kind==='MOCK'?'synthetic':'headless')+' analysis</button>'+
      '<h2>2. Select analysis</h2><select data-field="job"><option value="">Choose exact analysis…</option>'+s.jobs.map(x=>'<option data-cn-kind="job" data-cn-id="'+esc(x.job_id)+'" data-cn-prefix="'+esc(x.state)+' · " value="'+esc(x.job_id)+'"'+(j&&x.job_id===j.job_id?' selected':'')+'>'+esc(x.state)+' · '+esc(CN?CN.name(CN.get('job',x.job_id)):x.job_id)+' · '+esc(x.job_id)+'</option>').join('')+'</select>'+
      (j?'<div class="gh-record">'+friendly('job',j.job_id)+controls('job',j.job_id)+'<b>'+esc(j.state)+'</b><p>'+esc(j.progress)+'</p><code>'+esc(j.job_id)+'</code><p>SHA-256<br><code>'+esc(j.sha256)+'</code></p>'+(['RUNNING','QUEUED','CANCELLING'].includes(j.state)?'<button class="rc-btn" data-gh="cancel">Request cancellation</button>':'')+(j.error?'<p>'+esc(j.error)+'</p>':'')+'</div>':'')+
      (sel?'<a target="_blank" href="/api/ghidra/original?case='+encodeURIComponent(opts.caseId)+'&artifact='+encodeURIComponent(sel.artifact_id)+'">Inspect original bytes</a><br><a target="_blank" href="/api/ghidra/export?case='+encodeURIComponent(opts.caseId)+'&job='+encodeURIComponent(sel.job_id)+'">Export full structured analysis</a>':'')+'</aside>'+
      '<main class="gh-pane"><h2>3. Explore program</h2>'+(sel?'<code class="gh-program">'+esc(sel.program_id)+'</code><div class="gh-actions"><button data-gh="info" class="rc-btn">Program info</button><input data-field="query" placeholder="Function, symbol or string" value="'+esc(s.query)+'"><button data-gh="functions" class="rc-btn">Functions</button><button data-gh="symbols" class="rc-btn">Symbols</button><button data-gh="strings" class="rc-btn">Strings</button></div><div class="gh-functions">'+s.functions.map(f=>'<button data-gh="function" data-address="'+esc(f.address)+'"><code>'+esc(f.address)+'</code> '+esc(f.name)+'</button>').join('')+'</div>'+(s.next!==null?'<button data-gh="next" class="rc-btn">Next functions page</button>':''):'<p>Select a completed analysis to inspect its functions.</p>')+
      (s.fn?'<a target="_blank" href="/api/ghidra/function?case='+encodeURIComponent(opts.caseId)+'&job='+encodeURIComponent(sel.job_id)+'&address='+encodeURIComponent(s.fn.address)+'">Inspect full decompiled function</a><h3>'+esc(s.fn.name)+' <code>'+esc(s.fn.address)+'</code></h3><pre class="gh-code">'+esc(s.fn.code)+'</pre>'+(s.fn.next_offset!==null?'<button data-gh="more-code" class="rc-btn">Next code excerpt</button>':'')+'<div class="gh-actions"><button data-gh="references" class="rc-btn">Cross-references</button><button data-gh="callers" class="rc-btn">Callers</button><button data-gh="callees" class="rc-btn">Callees</button></div>':'')+
      (s.result?'<details open><summary>Underlying result · '+esc(s.result.classification)+(s.result.truncated?' · TRUNCATED':'')+'</summary><pre class="gh-result">'+esc(JSON.stringify(s.result,null,2))+'</pre></details>':'')+'</main></div>'+
      (s.fn?'<section class="gh-pane gh-review"><h2>4. Ask Scrappy about this function</h2><p>Appears in the case conversation. Native Ghidra tool sessions below have separate history.</p><label>Question<textarea data-field="question" maxlength="512">'+esc(s.question)+'</textarea></label><button data-gh="prepare" class="rc-btn">Review Ghidra-assisted question</button>'+(s.prepared?'<p>'+s.prepared.bytes+' / '+s.prepared.limit+' UTF-8 bytes · '+esc(s.prepared.selection)+'</p><pre class="gh-code">'+esc(s.prepared.question)+'</pre><button data-gh="ask" class="rc-btn primary"'+(s.prepared.engine!=='GHIDRA'||!opts.ask?' disabled':'')+'>Approve and ask Scrappy</button><p>'+ (s.prepared.engine==='MOCK'?'Synthetic preview only. No model submission.':'Existing case submission and authority limits apply.')+'</p>':'')+
      '<h2>5. Review and save a note</h2><select data-field="kind">'+['analysis-note','hypothesis','review-proposal'].map(k=>'<option'+(s.kind===k?' selected':'')+'>'+k+'</option>').join('')+'</select><textarea data-field="note" maxlength="4000" placeholder="Your reviewed observation or hypothesis">'+esc(s.note)+'</textarea><label>Reviewer<input data-field="reviewer" value="'+esc(s.reviewer)+'"></label><button data-gh="note" class="rc-btn">Save reviewed analysis note</button>'+(s.receipt?'<p>Saved locally · UNVERIFIED · Case Fabric NOT ADMITTED</p><button data-gh="badgerbook" class="rc-btn">Add this note to BadgerBook</button>':'')+'</section>':'')+'</section>';
    }
    const baseRender=render;render=function(){baseRender();if(current()){syncNative();if(CN)CN.decorate(host);}};
    async function listing(){const e=epoch;const d=await api('list?case='+encodeURIComponent(opts.caseId));if(!valid(e))return;s.artifacts=d.artifacts;s.jobs=d.jobs;if(CN)CN.track('job',s.jobs.map(j=>({id:j.job_id,title:j.state+' · '+j.artifact_id})),id=>{if(!current())return;const j=s.jobs.find(j=>j.job_id===id);if(j){if(opts.reveal)opts.reveal();adopt(j).catch(err=>{if(current()){s.message=err.message;render();}});}},'ghidra-jobs');render();}
    async function query(name,args={}){const e=epoch,selection=s.selection;if(!selection)throw Error('Select an analyzed program');const r=await api('query',{case_id:opts.caseId,selection,call:{name:'ghidra.'+name,arguments:{...selection,...args}}});if(!valid(e)||s.selection!==selection)return null;s.result=r;return r;}
    async function functions(offset=0){const r=await query('list_functions',{query:s.query,offset,limit:12});if(r){s.functions=r.data;s.next=r.next_offset;render();}}
    async function adopt(j){epoch++;clearTimeout(timer);s.job=j;s.artifact=j.artifact_id;s.selection=null;s.functions=[];s.fn=null;s.prepared=null;s.receipt=null;s.result=null;s.next=null;s.busy=['QUEUED','RUNNING','CANCELLING'].includes(j.state);render();
      if(j.state==='SUCCEEDED'){s.selection=identity(j);await functions();}
      else if(s.busy){const e=epoch;let count=0;async function poll(){try{const value=await api('job?case='+encodeURIComponent(opts.caseId)+'&job='+encodeURIComponent(j.job_id));if(!valid(e))return;s.job=value;render();if(['QUEUED','RUNNING','CANCELLING'].includes(value.state)&&++count<150)timer=setTimeout(poll,1000);else if(count>=150){s.message='Polling ended. Job outcome unconfirmed; select its exact record to check again.';render();}else{await listing();if(valid(e))await adopt(value);}}catch(err){if(valid(e)){s.message='Job status unavailable: '+err.message;render();}}}timer=setTimeout(poll,150);}
    }
    async function register(data,name){if(!s.approved)throw Error('Approve the binary bytes first');let encoded='';new Uint8Array(data).forEach(x=>encoded+=String.fromCharCode(x));const e=epoch;const a=await api('artifacts',{case_id:opts.caseId,name,bytes_base64:btoa(encoded),kind:'binary',approved:true});if(!valid(e))return;s.artifact=a.artifact_id;s.message='Original binary recorded: '+a.sha256;await listing();}
    async function action(button){const act=button.dataset.gh;
      if(act==='close'){destroy();if(opts.close)opts.close();return;}
      if(act==='fixture'){const r=await fetch('/api/ghidra/fixture');const data=await r.arrayBuffer();if(current())await register(data,'benign-r0.elf');return;}
      if(act==='start'){const e=epoch;
        if(opts.converged&&s.handoff){
          if(!s.approved)throw Error('Approve the selected Cleanroom binary first');
          const fresh=opts.validateHandoff();
          for(const k of ['case_id','target_id','session_id','artifact_id','sha256','byte_length'])if(fresh[k]!==s.handoff[k])throw Error('Cleanroom selection changed; select it again');
          const a=await api('handoff',{...fresh,approved:true});if(!valid(e))return;
          s.artifact=a.artifact_id;s.handoff=null;s.message='Exact Cleanroom bytes received: '+a.sha256;
        }
        const configuration={};['loader','language','base'].forEach(k=>{if(s[k])configuration[k]=s[k];});const j=await api('start',{case_id:opts.caseId,artifact_id:s.artifact,configuration,approved:s.approved});if(valid(e)){await listing();if(valid(e))await adopt(j);}return;}
      if(act==='cancel'){const e=epoch;const j=await api('cancel',{case_id:opts.caseId,job_id:s.job.job_id});if(valid(e)){s.job=j;render();}return;}
      if(act==='functions'||act==='next'){await functions(act==='next'?s.next:0);return;}
      if(act==='function'||act==='more-code'){
        const addr=act==='function'?button.dataset.address:s.fn.address;const offset=act==='more-code'?s.fn.next_offset:0;
        epoch++;s.prepared=null;s.receipt=null;const r=await query('decompile_function',{address:addr,offset});if(r){s.fn={...r.data,next_offset:r.next_offset};render();}return;
      }
      const ops={info:'get_program_info',symbols:'search_symbols',strings:'search_strings',references:'get_references',callers:'get_callers',callees:'get_callees'};
      if(ops[act]){await query(ops[act],['symbols','strings'].includes(act)?{query:s.query}:act==='info'?{}:{address:s.fn.address});render();return;}
      if(act==='prepare'){const e=epoch;s.prepared=null;const p=await api(opts.converged?'investigation':'prepare',{case_id:opts.caseId,selection:s.selection,address:s.fn.address,question:s.question,...(opts.converged?{mode:'GHIDRA_ASSISTED_OPERATOR'}:{})});if(valid(e)){s.prepared=p;render();}return;}
      if(act==='ask'){if(!s.prepared||s.prepared.engine!=='GHIDRA'||!opts.ask||!current()||bytes(s.prepared.question)>2048)throw Error('Approved real analysis and current case required');if(!keys.every(k=>s.prepared.identity[k]===s.selection[k]))throw Error('Selection changed');opts.ask(s.prepared.question);return;}
      if(act==='note'){const e=epoch;const n=await api('notes',{case_id:opts.caseId,selection:s.selection,address:s.fn.address,text:s.note,kind:s.kind,reviewer:s.reviewer});if(valid(e)){s.receipt=n;render();}return;}
      if(act==='badgerbook'){if(!s.receipt||s.receipt.identity.case_id!==opts.caseId)throw Error('Origin case mismatch');const J=root.AINationRELabScrappyJournal;if(!J)throw Error('BadgerBook unavailable in this view');saveBadgerBook(J.JournalStore(),s.receipt);s.message='Added to BadgerBook as an unverified research note. Existing review controls apply.';s.receipt=null;render();}
    }
    async function onClick(e){const b=e.target.closest('[data-gh]');if(!b||!host.contains(b)||!current())return;let own=epoch;b.disabled=true;try{const pending=action(b);own=epoch;await pending;}catch(err){if(valid(own)){s.message=err.message;render();}}finally{if(current()&&host.contains(b))b.disabled=false;}}
    function onInput(e){const k=e.target.dataset.field;if(k&&k!=='job'){s[k]=e.target.type==='checkbox'?e.target.checked:e.target.value;if(k==='question')s.prepared=null;}}
    async function onChange(e){onInput(e);try{if(e.target.dataset.field==='job'){s.handoff=null;const j=s.jobs.find(j=>j.job_id===e.target.value);if(j)await adopt(j);else{epoch++;s.job=null;s.selection=null;s.fn=null;s.functions=[];s.prepared=null;s.receipt=null;render();}}else if(e.target.dataset.file){const f=e.target.files[0];if(f){if(f.size>8*1024*1024)throw Error('Binary exceeds 8 MiB');const own=epoch;const data=await f.arrayBuffer();if(valid(own))await register(data,f.name);}}else if(e.target.dataset.field==='artifact'){epoch++;clearTimeout(timer);s.handoff=null;s.job=null;s.selection=null;s.fn=null;s.functions=[];s.prepared=null;s.receipt=null;s.result=null;s.busy=false;s.approved=false;render();}else if(e.target.dataset.field==='approved')render();}catch(err){if(current()){s.message=err.message;render();}}}
    function destroy(){if(CN)CN.track('job',[],null,'ghidra-jobs');dropNative();dead=true;epoch++;clearTimeout(timer);controllers.forEach(c=>c.abort());host.removeEventListener('click',onClick);host.removeEventListener('input',onInput);host.removeEventListener('change',onChange);host.innerHTML='';}
    host.addEventListener('click',onClick);host.addEventListener('input',onInput);host.addEventListener('change',onChange);render();
    (async()=>{try{const r=await api('status');if(!current())return;s.runtime=r.runtime;s.nativeTools=r.native_tools;s.message=opts.converged?'Cleanroom transfer requires exact bytes, current case and target. Native tools require the separately selected experimental mode and approved WORK configuration.':'Choose an explicit binary and analysis. Hardware descriptors are not firmware.';await listing();}catch(err){if(current()){s.message='WORK adapter unavailable: '+err.message;render();}}})();
    return {destroy,state:s};
  }
  const api={mount,identity,saveBadgerBook};root.AINationGhidra=api;if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
