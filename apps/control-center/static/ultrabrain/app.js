/* Native CC research workspace. Only GET /api/ultrabrain/research; imports stay in this tab. */
(function () {
  'use strict';
  const P = UltraBrainPlanner, H = UltraBrainTopology.hardware, E = P.escape;
  const $ = id => document.getElementById(id), $$ = s => [...document.querySelectorAll(s)];
  const state = {exp:'B', mode:'shard', model:'m27', ctx:8, concurrency:1,
    parts:{desktop:true,msi:true,x1:false,mac:false}, sel:'desktop', anim:false, counts:null,
    budgets:{...P.BUDGETS}, reserves:{...P.RESERVES}};
  let snapshot = null, records = [], group = null, readError = '', disabled = false, readBusy = false;
  const modeName = {indep:'INDEPENDENT',shard:'LAYER SHARDING',pipe:'PIPELINE'};
  const scenarioName = {desktop_local:'DESKTOP LOCAL', independent_pair:'DESKTOP + MSI · INDEPENDENT', pipeline:'DESKTOP → MSI · PIPELINE',
    single_large:'LARGER MODEL · DESKTOP', distributed_capacity:'DISTRIBUTED CAPACITY', local_alternative:'LOCAL ALTERNATIVE'};
  const fmt = n => typeof n === 'number' ? n.toFixed(2) : 'UNKNOWN';
  const value = v => typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? 'UNKNOWN');
  const tag = (label, cls='dim') => `<span class="tag ${cls}">${E(label)}</span>`;
  const num = (v, unit='') => v === null || v === undefined ? '<span class="nm">NOT MEASURED</span>' : `${E(v)}${unit}`;

  function log(category, message) {
    const line = document.createElement('div');
    line.innerHTML = `<span class="t">${new Date().toLocaleTimeString()}</span><span class="c-ui">${E(category)}</span><span>${E(message)}</span>`;
    $('log').prepend(line);
    while ($('log').children.length > 40) $('log').lastChild.remove();
  }
  function fact(c, suffix='') {
    if (!c || c.value === null || c.status === 'UNKNOWN') return tag('UNKNOWN');
    const stale = c.freshness === 'STALE' || c.freshness === 'UNKNOWN';
    return `${E(value(c.value))}${E(suffix)} ${tag(c.status,c.status === 'OBSERVED'?'cyan':c.status === 'ILLUSTRATIVE'?'illus':'dim')}`+
      `${stale ? ' '+tag(c.freshness+' · HISTORICAL','exp') : ''}<small class="source">${E(c.source)}${c.observed_at?' · '+E(c.observed_at):''}</small>`;
  }
  function memoryFact(c) {
    return !c || c.value === null ? tag('UNKNOWN') : fact({...c,value:fmt(c.value/P.GIB)},' GiB');
  }
  function renderControls() {
    $$('[data-exp]').forEach(b => { b.classList.toggle('on',b.dataset.exp===state.exp); b.setAttribute('aria-pressed',b.dataset.exp===state.exp); });
    $$('[data-mode]').forEach(b => { b.classList.toggle('on',b.dataset.mode===state.mode); b.setAttribute('aria-pressed',b.dataset.mode===state.mode); });
    for (const key of ['ctx','concurrency']) $$(`[data-${key}]`).forEach(b => { b.classList.toggle('on',+b.dataset[key]===state[key]); b.setAttribute('aria-pressed',+b.dataset[key]===state[key]); });
    $('modelOpts').innerHTML='<p class="lbl">ILLUSTRATIVE MODEL CLASSES</p>'+Object.entries(P.MODELS).map(([k,m])=>
      `<button class="opt ${state.model===k?'on':''}" data-model="${k}" aria-pressed="${state.model===k}"><b>${m.label}</b><small>${m.layers} layers · ~${m.w} GiB weights</small></button>`).join('');
    $('pchips').innerHTML=P.ORDER.map(k=>`<button class="pchip ${state.parts[k]?'on':''}" data-p="${k}" aria-pressed="${!!state.parts[k]}" style="--c:${H[k].color}"><i></i><span>${H[k].name}<small>${H[k].memS}</small></span></button>`).join('');
    $('animSw').classList.toggle('on',state.anim); $('animSw').setAttribute('aria-pressed',state.anim);
    $('modeTag').textContent=modeName[state.mode];
  }
  function renderWarnings(plan, obs) {
    const warnings = [...plan.errors,...plan.warnings];
    for (const k of plan.parts) {
      const n=obs[k];
      if (n.availability !== 'AVAILABLE') warnings.push(`${H[k].name}: ${n.availability} observation. Selection is a proposal only.`);
      if (!n.pool?.free.current) warnings.push(`${H[k].name}: current available memory UNKNOWN.`);
      if (!n.backend.current) warnings.push(`${H[k].name}: current runtime/backend evidence UNKNOWN.`);
    }
    if (state.mode==='pipe') warnings.unshift(`Pipeline overlap UNVERIFIED. ${state.concurrency === 1 ? 'Concurrency 1 cannot overlap separate requests.' : 'Schedule is illustrative, not observed execution.'}`);
    if (readError) warnings.unshift(readError);
    $('planWarnings').innerHTML=`<details ${plan.errors.length?'open':''}><summary>${plan.errors.length?'INVALID PLAN': 'RESEARCH LIMITATIONS'} · ${warnings.length} notices · execution unavailable</summary><ul>${warnings.map(w=>`<li>${E(w)}</li>`).join('')}</ul></details>`;
  }
  function renderAlloc(plan,preserveInputs=false) {
    const m=P.MODELS[state.model];
    $('allocTitle').textContent=`MODEL ALLOCATION · ${m.label} · ${m.layers} LAYERS · ${state.ctx}K CTX · C=${state.concurrency}`;
    let h='';
    if (plan.errors.length) h=`<p class="error">${plan.errors.map(E).join(' ')}</p>`;
    else {
      const rows=state.mode==='indep'?plan.parts:['model'];
      h=rows.map(row=>`<div class="srow"><span class="sl">${row.toUpperCase()}</span><div class="cells">${Array.from({length:m.layers},(_,i)=>{
        const owners=state.mode==='indep'?[row]:plan.stages.filter(k=>i>=plan.per[k].layers[0]&&i<=plan.per[k].layers[1]);
        const k=owners[0]; return `<button data-layer="${i}" data-owner="${k}" title="Layer ${i}: ${H[k].name}; planned residency" aria-label="Layer ${i}, ${H[k].name} planned" style="background:${H[k].color}"></button>`;
      }).join('')}</div></div>`).join('');
      h+=`<p class="note" id="layerDetail">Click a layer to inspect its planned owner. Layer numbers are contiguous; weights include an illustrative proportional embedding/output share.</p><div class="table-scroll"><table class="mtable"><thead><tr><th>Node / layers</th><th>Weights</th><th>KV · C=${state.concurrency}</th><th>Reserve</th><th>Runtime</th><th>Activations</th><th>Known subtotal / plan</th></tr></thead><tbody>`;
      h+=plan.parts.map(k=>{const p=plan.per[k];return `<tr><th style="color:${H[k].color}">${H[k].name}<small>L${p.layers[0]}–${p.layers[1]}</small></th><td>${fmt(p.w)}</td><td>${fmt(p.kv)}</td><td>${fmt(p.reserve)}</td><td>UNKNOWN</td><td>UNKNOWN</td><td class="${p.fits?'':'error'}">${fmt(p.knownSubtotal)} / ${fmt(p.budget)}<small>${p.fits?'TOTAL UNKNOWN': 'EXCEEDS PLAN'}</small></td></tr>`;}).join('');
      h+='</tbody></table></div><p class="note">All numbers above are ILLUSTRATIVE GiB. Each node owns its weights and KV slice. KV assumes all C requests may be retained on each instance/stage. Runtime and activation buffers are not zero. A subtotal below budget does not establish fit.</p>';
    }
    $('alloc').innerHTML=h;
    if (preserveInputs) return;
    const defaults=P.allocation({...state,counts:null});
    $('allocationControls').innerHTML=`<details open><summary>Adjust layer allocation and illustrative budgets</summary><p class="note">Each budget is separate. 12 GiB + 8 GiB is not a unified GPU pool. Reserved headroom is included in the subtotal.</p><div class="allocation-inputs">${plan.parts.map(k=>
      `<fieldset><legend style="color:${H[k].color}">${H[k].name}</legend><label>Layer count<input data-count="${k}" aria-label="${H[k].name} layer count" type="number" min="1" max="${m.layers}" step="1" value="${state.mode==='indep'?m.layers:state.counts?.[k]??defaults.per[k]?.n??1}" ${state.mode==='indep'?'disabled':''}></label><label>Plan budget · GiB<input data-budget="${k}" aria-label="${H[k].name} planning budget" type="number" min="0.1" max="1024" step="0.1" value="${state.budgets[k]}"></label><label>Reserved · GiB<input data-reserve="${k}" aria-label="${H[k].name} reserved headroom" type="number" min="0" max="1024" step="0.1" value="${state.reserves[k]}"></label></fieldset>`).join('')}</div><button class="btn-ghost" id="equalSplit">Reset to equal contiguous split</button></details>`;
  }
  function renderTimeline(plan) {
    $('tlTag').textContent=state.mode==='pipe'?'UNVERIFIED OVERLAP':state.mode==='shard'?'SEQUENTIAL':'INDEPENDENT REQUESTS';
    if (plan.errors.length) { $('timeline').textContent='Correct the plan inputs to see a schedule.'; return; }
    const rows=P.schedule(state,plan);
    $('timeline').innerHTML=rows.map(row=>`<div class="tl-row"><span class="tl-l" style="color:${H[row.id].color}">${H[row.id].name}</span><div class="tl-c">${row.cells.map(c=>`<div class="cell ${c?'busy r'+c[1]:'idle'}">${E(c)}</div>`).join('')}</div></div>`).join('')+
      `<p class="tl-sum">Illustrative equal-duration slots; no measured timings. ${state.mode==='pipe'?'Each request waits for the preceding stage and previous token. Overlap across separate requests requires C > 1 and a qualified runtime.':state.mode==='shard'?'One request traverses stages in order. Idle slots show dependency gaps.':'Each selected node holds a full copy; at most C nodes are illustrated as active.'}</p>`;
  }
  function renderDetail(obs,plan) {
    const opened=[...$('detail').querySelectorAll('details')].map(d=>d.open);
    const k=state.sel,m=H[k],o=obs[k],p=plan.per[k];
    $('detail').innerHTML=`<div class="dhead"><div class="dsw" style="background:${m.color}"></div><div><div class="dname">${m.name}</div><div class="dsub">${m.form.toUpperCase()}</div></div></div>
      <dl class="kv"><dt>HARDWARE</dt><dd>${E(m.gpu)} · ${E(m.mem)} ${tag('DECLARED')}<small class="source">Approved Phase A description; not a new observation.</small></dd>
      <dt>MEMORY TYPE</dt><dd>${E(m.arch)}<small>${E(m.note)}</small></dd>
      <dt>AVAILABILITY</dt><dd>${tag((o.synthetic?'SYNTHETIC · ':'')+o.availability,o.availability==='UNAVAILABLE'?'exp':'dim')}</dd>
      <dt>NODE HEALTH</dt><dd>${fact(o.engine)}</dd><dt>CONTROL PLANE</dt><dd>${fact(o.control)}</dd>
      <dt>RESIDENT MODEL</dt><dd>${o.resident.current?fact(o.resident):tag('CURRENT UNKNOWN')+(o.resident.value?'<small>Last reported: '+E(value(o.resident.value))+'</small>':'')}<small>Reported alias is not exact model readiness.</small></dd>
      <dt>BACKEND</dt><dd>${fact(o.backend)}</dd><dt>RUNTIME BUILD</dt><dd>${tag('OBSERVED UNKNOWN')}<small>Configuration declaration: ${E(value(o.declared.runtime_build?.value))}</small></dd>
      <dt>CONTEXT EVIDENCE</dt><dd>${fact(o.context)}</dd><dt>DEVICE SAMPLE</dt><dd>${E(value(o.device))}</dd>
      <dt>PLANNED LAYERS</dt><dd>${p?`L${p.layers[0]}–${p.layers[1]}`:'Not allocated'} ${tag('ILLUSTRATIVE','illus')}</dd></dl>
      ${o.domains.map(d=>`<details><summary>${E(d.kind)} · ${E(d.pool)} physical pool</summary><dl class="kv"><dt>TOTAL</dt><dd>${memoryFact(d.total)}</dd><dt>AVAILABLE</dt><dd>${memoryFact(d.free)}</dd><dt>USED</dt><dd>${memoryFact(d.used)}</dd></dl></details>`).join('')}
      <button class="btn-ghost" id="detToggle">${state.parts[k]?'REMOVE FROM PLAN':'INCLUDE IN PLAN'}</button>`;
    $('detToggle').onclick=()=>toggle(k);
    $('detail').querySelectorAll('details').forEach((d,i)=>{d.open=!!opened[i];});
  }
  function renderBrief() {
    const briefs={indep:['Complete model copies','Each node has an independent instance and its own KV. Selecting nodes does not load models or route requests.'],shard:['One contiguous partition','One request traverses layer groups in order. Transfer boundaries are conceptual; hand-off cost and runtime compatibility are unverified.'],pipe:['Overlapping requests · UNVERIFIED','A proposed multi-request schedule over the same contiguous layer partition. This page cannot qualify a runtime or prove actual overlap.']};
    $('modeBriefTag').textContent=state.mode==='pipe'?'UNVERIFIED':'RESEARCH';
    $('modeBrief').innerHTML=`<p class="mode-t">${modeName[state.mode]}</p><div class="mode-s">${briefs[state.mode][0]}</div><p class="mode-b">${briefs[state.mode][1]}</p><p class="note">Activation hidden-state payload: ~${(P.MODELS[state.model].d*2/1024).toFixed(1)} KiB per token per boundary, fp16 theoretical. Protocol traffic, prefill transfer and buffer allocation are UNKNOWN.</p>`;
    const requirements=snapshot?.execution?.prerequisites || ['Control Center research contract unavailable','Reviewed inference backend not implemented','Runtime qualification and separate HUMAN GO required'];
    $('readiness').innerHTML=requirements.map(s=>`<li>${E(s)}<span class="st pd">REQUIRED</span></li>`).join('')+`<li>Imported records<span class="st pd">${records.length} · UNACCEPTED</span></li>`;
  }
  function recordDetail(r) {
    return `<details class="record"><summary>${E(r.id)} · ${E(r.scenario)} · ${E(r.measurement_status)} · ${E(r.date)}</summary><dl class="kv">${['source','model_id','model_sha256','quantization','runtime','backend','context','concurrency','machines','workload_id','prompt_sha256','input_tokens','output_tokens','cache_policy','outcome','quality','network_notes'].map(k=>`<dt>${E(k.replaceAll('_',' ').toUpperCase())}</dt><dd>${E(value(r[k]))}</dd>`).join('')}</dl><div class="table-scroll"><table class="xt"><thead><tr><th>Node</th><th>Weights</th><th>KV</th><th>Runtime</th><th>Activations</th><th>Reserve</th></tr></thead><tbody>${r.memory.map(m=>`<tr><th>${E(m.node)}</th>${['weights_gib','kv_gib','runtime_gib','activations_gib','reserved_gib'].map(k=>`<td>${m[k]===null?'UNKNOWN':E(m[k])+' GiB'}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  }
  function renderEvidence() {
    const visible=records.filter(r=>r.experiment===state.exp&&r.concurrency===state.concurrency);
    const groups=[...new Set(visible.map(P.comparisonKey))];
    if (!groups.includes(group)) group=groups[0]||null;
    const matched=visible.filter(r=>P.comparisonKey(r)===group);
    const scenarios=P.SCENARIOS[state.exp];
    const chosen=scenarios.map(s=>matched.filter(r=>r.scenario===s).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date))[0]);
    const metricRows=[['TTFT (ms)','ttft_ms'],['Decode tokens/s','decode_tokens_s'],['Total completion (ms)','total_ms'],['Throughput tokens/s','throughput_tokens_s'],['Network bytes','network_bytes'],['Network time (ms)','network_ms']];
    let h=`<p class="etitle">EXPERIMENT ${state.exp} — ${state.exp==='A'?'THROUGHPUT':'CAPACITY'}</p><p class="edesc">Concurrency ${state.concurrency}. ${state.exp==='A'?'Desktop-local, independent Desktop/MSI, and proposed two-stage pipeline.':'Larger-model local, distributed capacity, and local alternatives.'} No measurements are inferred from the illustration.</p>`;
    if (groups.length) h+=`<label for="comparisonGroup">Exact configuration group</label><select id="comparisonGroup">${groups.map((g,i)=>{const r=visible.find(r=>P.comparisonKey(r)===g);return `<option value="${i}" ${g===group?'selected':''}>${E(r.model_id)} · ${E(r.quantization)} · ${E(r.runtime)} · ${r.context} ctx · ${E(r.measurement_status)} · group ${i+1}</option>`;}).join('')}</select>`;
    h+=`<p class="note">Only identical model hash, quantization, runtime/backend, context, concurrency, workload/prompt, token counts, cache policy and measurement status appear together. Alternative configurations stay in separate groups. Imported records are source-reported, not independently accepted; they never qualify execution. The planner's model class is not an exact identity match.</p><div class="table-scroll"><table class="xt"><thead><tr><th>Metric</th>${scenarios.map(s=>`<th>${scenarioName[s]}</th>`).join('')}</tr></thead><tbody><tr><th>Evidence</th>${chosen.map(r=>`<td>${r?tag(r.measurement_status,r.measurement_status==='SYNTHETIC'?'illus':'cyan')+'<small>'+E(r.id)+' · '+E(r.source)+'<br>'+E(r.date)+'</small>':'NOT MEASURED'}</td>`).join('')}</tr>`;
    h+=metricRows.map(([label,key])=>`<tr><th>${label}</th>${chosen.map(r=>`<td>${num(r?.metrics[key])}</td>`).join('')}</tr>`).join('');
    h+=`<tr><th>Quality / correctness</th>${chosen.map(r=>`<td>${E(r?.quality||'NO OBSERVATIONS')}</td>`).join('')}</tr><tr><th>Outcome</th>${chosen.map(r=>`<td>${E(r?.outcome||'UNKNOWN')}</td>`).join('')}</tr></tbody></table></div>`;
    h+=`<p class="note">Latest record per scenario in the selected exact group is shown; no averaging or speedup claim. All ${records.length} imported records remain below, including other contexts and configurations.</p>${records.map(recordDetail).join('')}`;
    $('exp').innerHTML=h;
    if ($('comparisonGroup')) $('comparisonGroup').onchange=e=>{group=groups[+e.target.value];renderEvidence();};
  }
  function render(preserveInputs=false) {
    const plan=P.allocation(state), obs=P.observations(snapshot,Date.now());
    renderControls(); renderWarnings(plan,obs); renderAlloc(plan,preserveInputs); renderTimeline(plan); renderDetail(obs,plan); renderBrief(); renderEvidence();
    if (!plan.errors.length) UltraBrainTopology.render($('topo'),state,plan,obs);
    else $('topo').innerHTML='<text x="500" y="260" text-anchor="middle" fill="#f0b44c" font-size="20">Correct the plan inputs below</text>';
    if (disabled) $$('main button,main input,main textarea').forEach(e=>e.disabled=true);
  }
  function toggle(k) { state.parts[k]=!state.parts[k];state.counts=null;log('PLAN',`${H[k].name} ${state.parts[k]?'included':'removed'}; no node contacted.`);render(); }
  async function readCached() {
    if(readBusy) return; readBusy=true; $('readCached').disabled=true;
    try {
      const response=await fetch('/api/ultrabrain/research',{method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
      if (!response.ok) { disabled=response.status===404; throw new Error(disabled?'UltraBrain is disabled or not installed.':`Cached observation read failed (${response.status}).`); }
      const body=await response.json();
      if(body.schema_version!=='UltraBrainResearchV1'||body.app!=='AI Nation Control Center'||body.module!=='ultrabrain'||body.collection!=='cached_only_no_network') throw new Error('Control Center research identity/contract mismatch.');
      snapshot=body;disabled=false;readError='';
      $('observationStatus').textContent=body.data_class==='SYNTHETIC'?'SYNTHETIC FIXTURE · NO LIVE NODES':'CACHED OBSERVATIONS · NO NODE CONTACT';
      $('cacheReceipt').textContent=`${body.data_class==='SYNTHETIC'?'SYNTHETIC · ':''}Cache projection ${body.as_of}. Field timestamps determine freshness.`;
      log('CACHE','Read existing Control Center cache; no probe or lifecycle action.');
    } catch(error) {
      snapshot=null;readError=error.message;$('observationStatus').textContent=disabled?'MODULE DISABLED':'OBSERVATIONS UNAVAILABLE';$('cacheReceipt').textContent=readError;log('CACHE',readError);
    } finally {readBusy=false;$('readCached').disabled=false;render();}
  }
  function importEvidence(text) {
    try {
      const incoming=P.parseEvidence(text), existing=new Set(records.map(r=>r.id));
      if(incoming.some(r=>existing.has(r.id))) throw new Error('A record ID is already imported. Existing evidence was retained.');
      if(records.length+incoming.length>50) throw new Error('This tab holds at most 50 records. Export before starting a new session.');
      records=[...records,...incoming]; group=null;
      $('importStatus').textContent=`Imported ${incoming.length} record(s); ${records.length} total. Unaccepted source-reported evidence; retained in this tab only.`;
      log('IMPORT',`${incoming.length} local records imported; execution remains unavailable.`);render();
    } catch(error) { $('importStatus').textContent='Import rejected: '+error.message; }
  }
  function download(name,data) {
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  document.addEventListener('click',event=>{
    const t=event.target.closest('[data-exp],[data-mode],[data-model],[data-ctx],[data-concurrency],[data-p],[data-m],[data-layer],#animSw,#equalSplit');
    if(!t||disabled) return;
    if(t.dataset.layer!==undefined) {state.sel=t.dataset.owner;renderDetail(P.observations(snapshot,Date.now()),P.allocation(state));$('layerDetail').textContent=`Layer ${t.dataset.layer} → ${H[t.dataset.owner].name}. Planned weights and KV ownership only; no observed layer residency.`;return;}
    if(t.dataset.exp) {state.exp=t.dataset.exp;state.model=state.exp==='A'?'m8':'m27';state.mode=state.exp==='A'?'indep':'shard';state.parts={desktop:true,msi:true,x1:false,mac:false};state.counts=null;}
    else if(t.dataset.mode) state.mode=t.dataset.mode;
    else if(t.dataset.model) {state.model=t.dataset.model;state.counts=null;}
    else if(t.dataset.ctx) state.ctx=+t.dataset.ctx;
    else if(t.dataset.concurrency) state.concurrency=+t.dataset.concurrency;
    else if(t.dataset.p) {toggle(t.dataset.p);return;}
    else if(t.dataset.m) state.sel=t.dataset.m;
    else if(t.id==='animSw') state.anim=!state.anim;
    else if(t.id==='equalSplit') state.counts=null;
    render();
  });
  $('topo').addEventListener('keydown',e=>{if(['Enter',' '].includes(e.key)&&e.target.dataset.m){e.preventDefault();e.target.dispatchEvent(new MouseEvent('click',{bubbles:true}));}});
  function applyPlanningInput(e) {
    const t=e.target;
    if(t.dataset.count) {if(!state.counts){const plan=P.allocation({...state,counts:null});state.counts=Object.fromEntries(plan.parts.map(k=>[k,plan.per[k]?.n||1]));}state.counts[t.dataset.count]=t.value===''?NaN:Number(t.value);render(e.type==='input');}
    else if(t.dataset.budget) {state.budgets[t.dataset.budget]=t.value===''?NaN:Number(t.value);render(e.type==='input');}
    else if(t.dataset.reserve) {state.reserves[t.dataset.reserve]=t.value===''?NaN:Number(t.value);render(e.type==='input');}
  }
  document.addEventListener('input',applyPlanningInput);
  document.addEventListener('change',applyPlanningInput);
  $('readCached').onclick=readCached;
  $('importText').onclick=()=>importEvidence($('evidenceText').value);
  $('evidenceFile').onchange=async e=>{const f=e.target.files[0];if(!f)return;if(f.size>262144){$('importStatus').textContent='Import rejected: maximum 256 KiB.';return;}try{importEvidence(await f.text());}catch(_){$('importStatus').textContent='Import rejected: file could not be read.';}};
  $('exportEvidence').onclick=()=>download('ultrabrain-evidence.json',{schema_version:'UltraBrainEvidenceV1',records});
  $('exportPlan').onclick=()=>download('ultrabrain-plan.json',{schema_version:'UltraBrainPlanV1',created_at:new Date().toISOString(),status:'ILLUSTRATIVE_NOT_EXECUTABLE',state,allocation:P.allocation(state),execution_available:false});
  log('SYSTEM','UltraBrain research workspace. Imports and plans carry no execution authority.');
  render();readCached();
  // Reclassify old observations without another server read or node probe.
  setInterval(()=>{const plan=P.allocation(state),obs=P.observations(snapshot,Date.now());renderWarnings(plan,obs);renderDetail(obs,plan);if(!plan.errors.length)UltraBrainTopology.render($('topo'),state,plan,obs);},15000);
})();
