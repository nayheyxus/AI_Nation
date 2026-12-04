/* Dasher: explicit operator controls. Model output is rendered as text only. */
(function (root) {
  'use strict';
  const API = '/api/model-molding';
  function summary(status) {
    return `${status.counts.candidates} candidate${status.counts.candidates === 1 ? '' : 's'} · ${status.ready} ready for Gauntlet · ${status.evaluating} evaluating`;
  }
  function describeApex(value) {
    return `${value.capability}: ${value.exact_profile.model_id} / ${value.exact_profile.node}${value.effective ? '' : ' · unavailable'}`;
  }
  function describeMold(mold) {
    return `${mold.status} · ${mold.eligibility?.state || 'Eligibility unknown'} · ${mold.eligibility?.reason || 'Reload required'}`;
  }
  async function request(path, body, method = 'POST') {
    const options = {method:body === undefined ? 'GET' : method};
    if (body !== undefined) {
      options.headers = {'Content-Type':'application/json'};
      options.body = JSON.stringify(body);
    }
    const response = await fetch(API + path, options);
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'The request was refused. Check the selected record and required fields.');
    return result;
  }
  function element(tag, content, className) {
    const node = document.createElement(tag);
    if (content !== undefined) node.textContent = String(content);
    if (className) node.className = className;
    return node;
  }
  function details(title, data) {
    const node = element('details');
    node.append(element('summary', title),element('pre',JSON.stringify(data,null,2)));
    return node;
  }
  function option(select, value, label) {
    const node = element('option',label); node.value = value; select.append(node);
  }
  function start() {
    if (!document.getElementById('model-molding')) return;
    const $ = id => document.getElementById(id);
    let candidates = [], runs = [], molds = [], definitions = [], apex = {};
    function selected() { return candidates.find(c => c.candidate_id === $('mm-candidate').value); }
    function drawCandidate() {
      const box = $('mm-candidate-detail'); box.replaceChildren();
      const c = selected(); if (!c) return;
      box.append(element('p',`${c.model.display_name || c.model.model_id || 'Incomplete identity'} · ${c.deployment.node || 'Node unverified'} · ${c.state}`));
      if(c.historical_acceptances?.length)box.append(element('p','Historical acceptance retained. Current eligibility is shown on each Mold.'));
      if(c.pending_decision)box.append(element('p',`${c.pending_decision.state} · operator decision required`));
      box.append(details('Identity, compatibility and history',c));
      const available = runs.filter(r => r.candidate_id===c.candidate_id);
      const choices = $('mm-run-choices'); choices.replaceChildren();
      for (const run of available) {
        const line = element('label'); const input = element('input'); input.type='checkbox';input.value=run.run_id;
        input.disabled=run.state!=='COMPLETE';
        line.append(input,element('span',`${run.pack.capability} · ${run.state} · ${run.run_id}`));
        choices.append(line, details('Run evidence',run));
      }
      if (!available.length) choices.append(element('p','No controlled runs for this candidate.'));
      const select = $('mm-mold'); select.replaceChildren();
      option(select,'','Select a Mold');
      for (const mold of molds.filter(m=>m.candidate_id===c.candidate_id)) option(select,mold.mold_id,`${mold.status} · ${mold.mold_id}`);
      drawMold();
    }
    function drawMold() {
      const box=$('mm-mold-detail');box.replaceChildren();$('mm-capabilities').replaceChildren();
      const mold=molds.find(m=>m.mold_id===$('mm-mold').value); if (!mold)return;
      box.append(element('p',describeMold(mold)));
      box.append(details('Mold recommendation and decision lineage',mold));
      for (const [dim,profile] of Object.entries(mold.capability_profile)) {
        const label=element('label'),input=element('input');input.type='checkbox';input.value=dim;input.disabled=!profile.supported;
        label.append(input,element('span',dim+(profile.supported?'':' · insufficient support')));$('mm-capabilities').append(label);
      }
    }
    async function refresh() {
      const [status,cs,rs,ms,ps,as] = await Promise.all(['/status','/candidates','/runs','/molds','/packs','/apex'].map(p=>request(p)));
      candidates=cs.candidates;runs=rs.runs;molds=ms.molds;definitions=ps.packs;apex=as.apex;
      $('mm-summary').textContent=summary(status);
      $('mm-execution-note').textContent=status.execution_reason || 'Each Gauntlet is an explicit operator action on an already resident deployment.';
      $('mm-run').disabled=!status.execution_enabled;
      const previous=$('mm-candidate').value;$('mm-candidate').replaceChildren();option($('mm-candidate'),'','Select a candidate');
      for(const c of candidates) option($('mm-candidate'),c.candidate_id,`${c.model.display_name || c.model.model_id || 'Incomplete identity'} / ${c.deployment.node || 'unverified'} · ${c.state}`);
      $('mm-candidate').value=candidates.some(c=>c.candidate_id===previous)?previous:(candidates[0]?.candidate_id || '');
      $('mm-pack').replaceChildren();for(const p of definitions)option($('mm-pack'),p.pack_id,`${p.capability} · ${p.version}`);
      $('mm-pack-definitions').replaceChildren(element('summary','Pack definitions'),...definitions.map(p=>details(`${p.capability} · pack definition`,p)));
      $('mm-apex').replaceChildren();
      for(const value of Object.values(apex))$('mm-apex').append(element('p',describeApex(value)),details('Apex lineage',value));
      if(!Object.keys(apex).length)$('mm-apex').append(element('p','No Apex has been designated.'));
      $('mm-list-note').textContent=(cs.total>candidates.length || rs.total>runs.length || ms.total>molds.length)?'Showing the first 50 records in each collection. Full paginated history is available through the API.':'';
      drawCandidate();
    }
    function handle(button, action) {
      $(button).addEventListener('click',async()=>{
        $(button).disabled=true;$('mm-message').textContent='';
        try{await action();await refresh();$('mm-message').textContent='Completed. The current records are shown below.';}
        catch(error){$('mm-message').textContent=error.message;}
        finally{if(button!=='mm-run')$(button).disabled=false;}
      });
    }
    function candidateRequired(){const c=selected();if(!c)throw new Error('Select a candidate.');return c;}
    function moldRequired(){const m=molds.find(m=>m.mold_id===$('mm-mold').value);if(!m)throw new Error('Select a Mold.');return m;}
    async function readFile(id){const file=$(id).files[0];if(!file || file.size>65536)throw new Error('Choose a reviewed JSON manifest smaller than 64 KiB.');return JSON.parse(await file.text());}
    function reason(){const text=$('mm-reason').value.trim();if(!text)throw new Error('Add the reason for this operator action.');return text;}
    handle('mm-refresh',refresh);
    handle('mm-inventory',async()=>{const data=await readFile('mm-identity-file');await request('/candidates',{model:data.model,deployment:data.deployment,reason:reason()});});
    handle('mm-preflight',async()=>{const c=candidateRequired();await request(`/candidates/${c.candidate_id}/preflight`,{facts:await readFile('mm-preflight-file'),expected_revision:c.revision});});
    handle('mm-run',async()=>{const c=candidateRequired(),p=definitions.find(p=>p.pack_id===$('mm-pack').value);await request(`/candidates/${c.candidate_id}/gauntlet`,{pack_id:p.pack_id,version:p.version,expected_hash:p.definition_hash,expected_revision:c.revision});});
    handle('mm-recommend',async()=>{const c=candidateRequired();const run_ids=Array.from($('mm-run-choices').querySelectorAll('input:checked')).map(n=>n.value);
      const current=molds.find(m=>m.candidate_id===c.candidate_id&&m.status==='ACCEPTED'&&!m.superseded_by);
      await request(`/candidates/${c.candidate_id}/mold-recommendations`,{run_ids,expected_revision:c.revision,reason:reason(),supersedes:current?.mold_id || null});});
    for(const decision of ['ADMIT','HOLD','REJECT'])handle('mm-'+decision.toLowerCase(),async()=>{const c=candidateRequired(),m=moldRequired();
      const allowed_capabilities=decision==='ADMIT'?Array.from($('mm-capabilities').querySelectorAll('input:checked')).map(n=>n.value):[];
      await request(`/molds/${m.mold_id}/decisions`,{decision,allowed_capabilities,expected_revision:c.revision,reason:reason()});});
    handle('mm-set-apex',async()=>{const m=moldRequired(),capability=$('mm-apex-capability').value;
      await request(`/apex/${capability}`,{mold_id:m.mold_id,expected_revision:apex[capability]?.revision || 0,reason:reason()},'PUT');});
    $('mm-candidate').addEventListener('change',drawCandidate);$('mm-mold').addEventListener('change',drawMold);
    refresh().catch(error=>{$('mm-summary').textContent='Model Molding is unavailable.';$('mm-message').textContent=error.message;});
  }
  root.ModelMolding={summary,describeApex,describeMold,start};
  if(typeof document!=='undefined')start();
})(typeof globalThis!=='undefined'?globalThis:this);
