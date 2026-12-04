// randomUUID is unavailable on some HTTP LAN origins; getRandomValues remains usable.
export function newRequestId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().replaceAll('-', '');
  }
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw Error('Secure request ID generation unavailable.');
  }
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export function escapeText(s) { return String(s ?? 'Unknown').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
// Static node capability. A status-only node does not support switching.
export function nodeSupportsSwitching(doc) {
  return doc?.supported === true;
}
// Dynamic authorization for a switch right now. Proof refusal clears
// switching_allowed and actions.select.allowed. Capability alone does not.
export function switchCurrentlyEligible(doc) {
  return doc?.switching_allowed === true && doc?.actions?.select?.allowed === true
    && doc?.desired_mode === 'NORMAL' && Number.isInteger(doc?.generation);
}
export function selectable(doc, row) {
  return nodeSupportsSwitching(doc) && switchCurrentlyEligible(doc)
    && row.availability === 'SELECTABLE' && row.selectable !== false
    && /^[a-zA-Z0-9_.-]{1,128}$/.test(row.profile_id) && !['.','..'].includes(row.profile_id)
    && /^[a-f0-9]{64}$/.test(row.profile_revision);
}
export function render(doc, busy=false) {
  const e=escapeText, o=doc.observed||{}, t=doc.transition||{}, chosen=doc.selected_profile?.profile_id;
  const rows=[...(doc.profiles||[]),...(doc.unavailable||[])];
  return `<section><h2>${e(doc.node_id)} · ${e(doc.desired_mode)}</h2><div class="facts"><div><small>OBSERVED ENGINE</small><p>${e(o.state)} · ${e(o.backend)}</p><p>${e((o.model_ids||[]).join(', ')|| (o.healthy===false?'No model loaded':'Identity unknown'))}</p><small>PID ${e(o.pid)} · ${o.owned===true?'REINS owned':'Ownership not established'}</small></div><div><small>SELECTED / DESIRED PROFILE</small><p>${e(chosen||'No retained selection reported')}</p><small>Revision ${e(doc.selected_profile?.profile_revision||'not reported')}</small><p>Transition: ${e(t.phase||'UNKNOWN')} ${e(t.reason||'')}</p></div></div></section>
  <section><h2>Profiles on this machine</h2><p class="muted">${e(doc.actions?.select?.reason||'Choose a qualified local profile, then confirm the switch.')}</p><table><thead><tr><th>Model / profile</th><th>Availability</th><th>Backend / context</th><th>Action</th></tr></thead><tbody>${rows.map((r,i)=>`<tr><td>${e(r.display_name)}<small>${e(r.profile_id)}${r.current?' · observed running':''}${r.selected?' · selected':''}</small></td><td><span class="badge ${e(r.availability)}">${e(r.availability)}</span><small>${e(r.reason||'Approved exact profile')}</small></td><td>${e(r.backend)}<small>${e(r.runtime||'Runtime not reported')} · ${e(r.context||'unmeasured')} context</small></td><td>${selectable(doc,r)?`<button data-choose="${i}" ${busy?'disabled':''}>Choose</button>`:'—'}</td></tr>`).join('')}</tbody></table></section>`;
}
// Shared with the Equipment Bay Models drawer (bay-models.js): the one reviewed request path to
// the existing Control Center route. GET reads status; a body makes it the existing switch POST.
// (Plain `export function` only: the existing test harnesses strip that prefix to run this file.)
export function modelSelectionRequest(node,body) {
  const method=body?'POST':'GET';
  return fetch(`/api/nodes/${encodeURIComponent(node)}/reins/model-selection`,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(body?245000:15000)})
    .then(response=>response.json().then(data=>{if(!response.ok)throw Error(JSON.stringify(data.detail||data));return data;}));
}
// Post-switch verification: the re-read document must show the requested exact profile selected,
// READY, healthy, REINS-proven and serving the profile's model identity.
export function verifySwitch(doc,body) {
  return !(doc?.selected_profile?.profile_id!==body.profile_id||doc?.selected_profile?.profile_revision!==body.profile_revision||doc?.observed?.state!=='READY'||doc?.observed?.healthy!==true||doc?.observed?.profile_id!==body.profile_id||!(doc.observed.model_ids||[]).includes((doc.profiles||[]).find(r=>r.profile_id===body.profile_id)?.model_identity));
}

// Page logic runs only on the classic page itself (not when the Bay drawer imports this module).
if(typeof document!=='undefined' && document.querySelector('#machine')) {
  const machine=document.querySelector('#machine'), content=document.querySelector('#content'), status=document.querySelector('#status'), dialog=document.querySelector('#confirm');
  let doc=null, pending=null, busy=false, epoch=0, lastRead=0, fixtures=null;
  const demo=new URLSearchParams(location.search).has('demo');
  async function api(method,body) {
    if(demo) {
      fixtures ||= await (await fetch('model-selection-fixtures.json')).json();
      const d=fixtures[machine.value];
      if(method==='POST') {
        const row=d.profiles.find(r=>r.profile_id===body.profile_id && r.profile_revision===body.profile_revision);
        if(!row||!selectable(d,row)||d.generation!==body.expected_generation) throw Error('PROFILE_NOT_SELECTABLE');
        d.transition={phase:'SWITCHING'}; content.innerHTML=render(d,true);
        await new Promise(resolve=>setTimeout(resolve,650));
        d.selected_profile={profile_id:row.profile_id,profile_revision:row.profile_revision};
        d.observed={state:'READY',healthy:true,owned:true,pid:4242,backend:row.backend,profile_id:row.profile_id,model_ids:[row.model_identity]};
        d.profiles.forEach(r=>{r.selected=r.current=r===row;}); d.generation++; d.transition={phase:'IDLE',reason:'VERIFIED'};
      }
      return structuredClone(d);
    }
    return modelSelectionRequest(machine.value,method==='POST'?body:null);
  }
  function note(text,error=false){status.className='notice'+(error?' error':'');status.textContent=text;}
  async function refresh(){if(busy)return;const current=++epoch;const node=machine.value;try{
    const data=await api('GET'); if(current!==epoch||node!==machine.value)return;
    if(data.schema!==1||data.node_id!==node)throw Error('NODE_IDENTITY_MISMATCH');
    doc=data;lastRead=Date.now();content.innerHTML=render(doc);document.querySelector('#checked').textContent='Checked '+new Date().toLocaleTimeString();
    const phase=doc.transition?.phase;note(phase==='FAILED'||phase==='INTERRUPTED'?`REINS reports ${phase}: ${doc.transition.reason||'inspect engine identity and recovery before continuing'}`:'Select a machine and inspect its current state.',phase==='FAILED'||phase==='INTERRUPTED');
  }catch(error){if(current!==epoch)return;doc=null;content.innerHTML='';note('Model selection unavailable. '+error.message,true);}}
  content.addEventListener('click',event=>{const b=event.target.closest('[data-choose]');if(!b||busy||!doc)return;
    const row=[...doc.profiles,...(doc.unavailable||[])][Number(b.dataset.choose)];
    if(Date.now()-lastRead>15000){note('Status expired. Refresh before selecting.',true);return;}
    if(!selectable(doc,row))return;
    let requestId;try{requestId=newRequestId();}catch(error){pending=null;note(error.message,true);return;}
    pending={profile_id:row.profile_id,profile_revision:row.profile_revision,expected_generation:doc.generation,request_id:requestId};
    document.querySelector('#confirmation').textContent=`${machine.value}: ${row.display_name} (${row.profile_id}), context ${row.context}. Observed now: ${(doc.observed?.model_ids||[]).join(', ')||'none reported'}.`;
    dialog.showModal();document.querySelector('#cancel').focus();
  });
  document.querySelector('#cancel').onclick=()=>{pending=null;dialog.close();};
  document.querySelector('#use').onclick=async()=>{if(!pending||busy)return;const body=pending;pending=null;dialog.close();busy=true;machine.disabled=true;content.innerHTML=render(doc,true);note('Switch requested. Waiting for REINS identity verification…');
    let error=null;try{await api('POST',body);}catch(e){error=e;}finally{busy=false;machine.disabled=false;await refresh();}
    if(error)note('Switch could not be confirmed. Nothing was retried. '+error.message,true);
    else if(!verifySwitch(doc,body))note('Requested model is not verified as running. Inspect the current identity and transition.',true);
    else note('REINS verified the selected profile and running identity.');
  };
  machine.onchange=()=>{pending=null;doc=null;content.innerHTML='';dialog.close();refresh();};document.querySelector('#refresh').onclick=refresh;
  document.querySelector('#demo').hidden=!demo; refresh();
}
