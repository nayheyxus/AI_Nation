/* Presentation metadata only. All selections/callbacks carry canonical IDs.
 * No local session is sent to the registry. Failure never confirms a derived name. */
(function(root){
 'use strict';
 const engine=root.AINationCodenames.engine, cache=new Map(), pending=new Map(), loaded=new Map();
 let scheduled=false, dialog=null, returnFocus=null, noticeTimer=null;
 const esc=x=>String(x==null?'':x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const key=(kind,id)=>kind+'\x1f'+id;
 function get(kind,id){
  const k=key(kind,id);if(cache.has(k))return cache.get(k);
  try{return {...engine.provisional(kind,id),kind,confirmed:false};}catch(e){return {kind,canonical_id:String(id||''),name:'',alias:'',confirmed:false};}
 }
 function name(rec){return rec.confirmed?rec.name:rec.canonical_id;}
 function renderName(rec){return '<span class="cn-name'+(rec.confirmed?'':' cn-unconfirmed')+'" data-cn-kind="'+esc(rec.kind)+'" data-cn-id="'+esc(rec.canonical_id)+'"><span class="cn-primary">'+esc(name(rec))+'</span>'+(!rec.confirmed?'<small> '+esc(rec.name)+' · name unconfirmed</small>':rec.renamed?'<small>was '+esc(rec.generated)+'</small>':'')+'</span>';}
 function reference(rec,format){
  if(!rec.confirmed||format==='id')return rec.canonical_id;
  if(format==='markdown')return '**'+rec.name.replace(/[\\`*_{}\[\]<>]/g,'\\$&')+'** `'+rec.canonical_id+'`';
  return rec.ref;
 }
 function controls(kind,id){return '<span class="cn-controls" data-cn-control-kind="'+esc(kind)+'" data-cn-control-id="'+esc(id)+'"><button class="rc-btn sm" data-cn-act="copy" data-kind="'+esc(kind)+'" data-id="'+esc(id)+'">'+(get(kind,id).confirmed?'Copy reference':'Copy ID')+'</button><details class="cn-copy-menu"><summary aria-label="More reference actions">More</summary>'+['id','markdown'].map(f=>'<button class="rc-btn sm" data-cn-act="copy" data-format="'+f+'" data-kind="'+esc(kind)+'" data-id="'+esc(id)+'">'+(f==='id'?'Copy canonical ID':'Copy Markdown')+'</button>').join('')+'<button class="rc-btn sm" data-cn-act="rename" data-kind="'+esc(kind)+'" data-id="'+esc(id)+'"'+(!get(kind,id).confirmed?' disabled':'')+'>Rename</button><button class="rc-btn sm" data-cn-act="retry" data-kind="'+esc(kind)+'" data-id="'+esc(id)+'">Check name</button></details></span>';}
 function decorate(scope){
  if(!scope||!scope.querySelectorAll)return;
  scope.querySelectorAll('[data-cn-kind]').forEach(el=>{
   const rec=get(el.dataset.cnKind,el.dataset.cnId);
   if(el.tagName==='OPTION'){el.textContent=(el.dataset.cnPrefix||'')+(rec.confirmed?rec.name:'name unconfirmed')+' · '+rec.canonical_id;return;}
   el.innerHTML=renderName(rec).replace(/^<span[^>]*>|<\/span>$/g,'');el.classList.toggle('cn-unconfirmed',!rec.confirmed);
  });
  scope.querySelectorAll('[data-cn-control-kind]').forEach(el=>{
   const rec=get(el.dataset.cnControlKind,el.dataset.cnControlId);const copy=el.querySelector('[data-cn-act="copy"]');if(copy)copy.textContent=rec.confirmed?'Copy reference':'Copy ID';
   const rename=el.querySelector('[data-cn-act="rename"]');if(rename)rename.disabled=!rec.confirmed;
  });
 }
 async function post(action,body){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
  try{const r=await root.fetch('/api/codenames/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});const value=await r.json();if(!r.ok)throw Error(value.error||value.detail||'Name service unavailable');return value;}finally{clearTimeout(timer);}
 }
 function validRecord(rec,kind,id){return rec&&rec.kind===kind&&rec.canonical_id===id&&typeof rec.name==='string'&&typeof rec.generated==='string'&&typeof rec.alias==='string'&&Array.isArray(rec.reserved_aliases)&&rec.ref===rec.alias+' ('+id+')';}
 async function flush(){
  scheduled=false;const batches=Array.from(pending.entries());pending.clear();
  for(const [kind,map] of batches){const all=Array.from(map.values());for(let start=0;start<all.length;start+=500){
   const items=all.slice(start,start+500);
   try{const data=await post('resolve',{kind,items});if(!data.names||!items.every(i=>validRecord(data.names[i.id],kind,i.id)))throw Error('Name identity mismatch');items.forEach(i=>cache.set(key(kind,i.id),{...data.names[i.id],confirmed:true}));}
   catch(e){items.forEach(i=>cache.set(key(kind,i.id),{...get(kind,i.id),confirmed:false,error:String(e.message)}));}
  }}
  decorate(root.document);if(dialog&&dialog.dataset.mode==='selector')renderResults();
 }
 function resolve(kind,items,force){
  items.forEach(item=>{try{engine.derive(kind,item.id);}catch(e){return;}
   const k=key(kind,item.id);if(cache.has(k)&&!force)return;
   cache.set(k,{...get(kind,item.id),loading:true});if(!pending.has(kind))pending.set(kind,new Map());
   pending.get(kind).set(item.id,{id:item.id,...(item.created_at?{created_at:item.created_at}:{})});
  });
  if(pending.size&&!scheduled){scheduled=true;Promise.resolve().then(flush);}
 }
 function track(kind,items,open,scope){
  if(scope)for(const [k,row] of loaded)if(row.scope===scope)loaded.delete(k);
  items.forEach(item=>{if(!item.id)return;loaded.set(key(kind,item.id),{...item,kind,open,scope});});resolve(kind,items.filter(i=>i.id));
 }
 function search(rows,query){
  const q=query.trim().toLowerCase(),qa=q.replace(/[^a-z0-9]/g,'');if(!q)return rows.slice();
  return rows.map(row=>{const r=get(row.kind,row.id),n=r.name.toLowerCase(),a=r.confirmed?r.alias.toLowerCase():'',cid=row.id.toLowerCase(),title=(row.title||'').toLowerCase();
   const score=(r.confirmed&&(qa===a||q===n))?0:(r.confirmed&&((qa&&a.startsWith(qa))||n.startsWith(q)))?1:(r.confirmed&&((qa&&a.includes(qa))||n.includes(q)))?2:(r.confirmed&&((r.reserved_aliases||[]).some(x=>qa&&x.includes(qa))||(qa&&r.generated.toLowerCase().replace(/ /g,'').includes(qa))))?3:cid.includes(q)?4:title.includes(q)?5:null;
   return {row,score,n};}).filter(x=>x.score!==null).sort((a,b)=>a.score-b.score||a.n.localeCompare(b.n)).map(x=>x.row);
 }
 function announce(text){let e=root.document.getElementById('cn-status');if(!e){e=root.document.createElement('div');e.id='cn-status';e.className='cn-status';e.setAttribute('role','status');root.document.body.appendChild(e);}e.textContent=text;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>{e.textContent='';},4500);}
 async function copy(rec,format){const text=reference(rec,format);try{
  if(root.navigator.clipboard&&root.isSecureContext)await root.navigator.clipboard.writeText(text);
  else {const focus=root.document.activeElement;const t=root.document.createElement('textarea');t.value=text;t.className='cn-copy-buffer';root.document.body.appendChild(t);t.select();const ok=root.document.execCommand('copy');t.remove();if(focus&&focus.isConnected)focus.focus();if(!ok)throw Error('Clipboard unavailable');}
  announce('Copied '+text);
 }catch(e){announce('Clipboard unavailable. Select the full canonical ID shown on screen.');}}
 function close(){if(!dialog)return;dialog.close();dialog.remove();dialog=null;if(returnFocus&&returnFocus.isConnected)returnFocus.focus();}
 function makeDialog(mode){if(dialog)close();returnFocus=root.document.activeElement;dialog=root.document.createElement('dialog');dialog.className='cn-dialog';dialog.dataset.mode=mode;root.document.body.appendChild(dialog);dialog.addEventListener('cancel',e=>{e.preventDefault();close();});return dialog;}
 let selected=0,results=[];
 function renderResults(){
  if(!dialog)return;const q=dialog.querySelector('#cn-query').value;results=search(Array.from(loaded.values()),q).slice(0,100);selected=Math.min(selected,Math.max(0,results.length-1));
  const list=dialog.querySelector('#cn-results');list.innerHTML=results.map((r,i)=>'<button type="button" class="cn-result'+(i===selected?' selected':'')+'" data-index="'+i+'" aria-pressed="'+(i===selected)+'">'+renderName(get(r.kind,r.id))+'<span>'+esc(r.title||'')+'</span><code>'+esc(r.kind)+' · '+esc(r.id)+'</code></button>').join('')||'<p>No matching loaded records.</p>';
  list.querySelectorAll('button').forEach(b=>b.onclick=()=>choose(Number(b.dataset.index)));
 }
 function choose(index){const r=results[index];if(!r)return;close();if(r.open)r.open(r.id,r);}
 function selector(){const d=makeDialog('selector');d.innerHTML='<h2 id="cn-heading">Switch loaded case or research record</h2><label for="cn-query">Find by name, previous alias, title or canonical ID</label><input id="cn-query" autocomplete="off"><div id="cn-results" role="group" aria-label="Loaded records"></div><p>↑↓ move · Enter open · Ctrl+C copy reference</p><button class="rc-btn" data-close>Close</button>';d.setAttribute('aria-labelledby','cn-heading');d.querySelector('[data-close]').onclick=close;d.querySelector('input').oninput=()=>{selected=0;renderResults();};
  d.addEventListener('keydown',e=>{if(e.target.id!=='cn-query')return;if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();selected=Math.max(0,Math.min(results.length-1,selected+(e.key==='ArrowDown'?1:-1)));renderResults();d.querySelector('.selected')?.scrollIntoView({block:'nearest'});}if(e.key==='Enter'){e.preventDefault();choose(selected);}if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='c'&&results[selected]){e.preventDefault();copy(get(results[selected].kind,results[selected].id));}});
  selected=0;renderResults();d.showModal();d.querySelector('input').focus();
 }
 function rename(kind,id){const rec=get(kind,id);if(!rec.confirmed)return announce('Name unconfirmed. Check the name service first.');const d=makeDialog('rename');d.innerHTML='<h2 id="cn-heading">Rename display label</h2><p>'+esc(rec.ref)+'</p><label for="cn-label">Name (1–48 characters)</label><input id="cn-label" maxlength="48" value="'+esc(rec.name)+'"><label for="cn-by">Operator attribution</label><input id="cn-by" maxlength="80"><p>Old aliases stay reserved. Canonical identity and evidence stay unchanged.</p><p role="alert" id="cn-error"></p><button class="rc-btn" data-save>Save name</button><button class="rc-btn" data-generated>Use generated</button><button class="rc-btn" data-close>Cancel</button>';d.setAttribute('aria-labelledby','cn-heading');d.querySelector('[data-close]').onclick=close;
  async function save(label){const buttons=Array.from(d.querySelectorAll('button'));buttons.forEach(b=>b.disabled=true);try{const row=await post('rename',{kind,id,label,by:d.querySelector('#cn-by').value});if(!validRecord(row,kind,id))throw Error('Name identity mismatch');cache.set(key(kind,id),{...row,confirmed:true});decorate(root.document);if(dialog===d)close();announce('Display name saved. Canonical ID unchanged.');}catch(e){if(!d.isConnected)return;d.querySelector('#cn-error').textContent=e.message;buttons.forEach(b=>b.disabled=false);}}
  d.querySelector('[data-save]').onclick=()=>save(d.querySelector('#cn-label').value);d.querySelector('[data-generated]').onclick=()=>save(null);d.showModal();d.querySelector('#cn-label').focus();
 }
 function bind(){
  root.document.addEventListener('click',e=>{const b=e.target.closest('[data-cn-act]');if(!b)return;const a=b.dataset.cnAct;if(a==='selector')return selector();if(a==='copy')return copy(get(b.dataset.kind,b.dataset.id),b.dataset.format);if(a==='rename')return rename(b.dataset.kind,b.dataset.id);if(a==='retry')return resolve(b.dataset.kind,[{id:b.dataset.id}],true);});
  root.document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();selector();}});
 }
 const api={get,name,renderName,controls,reference,resolve,track,search,decorate,selector,rename,copy,esc};root.AINationCodenameUI=api;
 if(root.document)bind();
})(typeof window!=='undefined'?window:globalThis);
