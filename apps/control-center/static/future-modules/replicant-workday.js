/* R3 same-origin workbench. All decisions come from saved deterministic reads. */
(function (root) {
  'use strict';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const expected = r => Object.entries(r.expected).map(([k,v]) => k === 'work_order' ? `${v.work_type}: ${v.status}` : `${k}: ${v}`).join(' · ');
  const pretty = s => String(s).replaceAll('_', ' ');
  const visible = (i, filter) => filter === 'all' || (filter === 'attention' ? i.status !== 'VERIFIED' && i.disposition !== 'ACKNOWLEDGED' : filter === 'follow_up' ? i.disposition === 'FOLLOW_UP' : i.status === filter);
  const workdaySearch = dayValue => '?day=' + encodeURIComponent(dayValue || '');
  const nextWorkday = (currentDay, importedDay, running) => running ? currentDay : importedDay;
  const runPath = batchDay => '/workdays/' + encodeURIComponent(batchDay) + '/run';
  function navigationChange(currentSearch, nextDay, running) {
    if (running) return {search: currentSearch, mode: 'keep'};
    const search = workdaySearch(nextDay);
    return {search, mode: currentSearch === search ? 'same' : 'push'};
  }
  function rows(doc, filter, selected) {
    return doc.items.filter(i => visible(i, filter)).map(i => {
      const result = i.result;
      const observed = result ? result.comparisons.map(c => `${c.field}: ${c.observed == null ? 'Unknown' : c.observed}`).join(' · ') : 'Awaiting read';
      return `<tr class="${i.id === selected ? 'selected' : ''}"><td><button class="rw-select" data-select="${esc(i.id)}"><strong>${esc(i.request.request_id)}</strong><span>Account ${esc(i.request.account)}</span></button></td>
        <td>${esc(expected(i.request))}<small>${i.request.scope === 'completed_change' ? 'Completion + linkage required' : 'Current state only'}</small></td>
        <td><span class="rw-badge ${esc(i.status)}">${esc(pretty(i.status))}</span><small>${esc(observed)}</small></td>
        <td>${esc(result ? result.reasons[0] : 'Ready for a read-only check.')}<small>${esc(result ? result.reason_codes.join(' · ') : '')}</small></td>
        <td>${esc(pretty(i.disposition))}<small>${i.attempt_count} read${i.attempt_count === 1 ? '' : 's'}</small></td></tr>`;
    }).join('') || '<tr><td colspan="5" class="rw-empty">No requests in this view.</td></tr>';
  }
  function detail(i) {
    if (!i) return '';
    const result = i.result;
    return `<section class="rw-detail"><div class="rw-section-head"><div><span class="rw-eyebrow">REQUEST DETAIL</span><h2>${esc(i.request.request_id)} <span class="rw-muted">· ${esc(i.request.account)}</span></h2></div><button data-close>Close detail</button></div>
      <div class="rw-detail-grid"><div><h3>Original request</h3><blockquote>${esc(i.request.source_request)}</blockquote><p class="rw-muted">Source: ${esc(i.request.source)} · Preserved ${esc(i.created_at)}</p><h3>Structured expectation</h3><pre>${esc(JSON.stringify(i.request.expected,null,2))}</pre><p>${i.request.scope === 'completed_change' ? 'Completion requires request-to-order linkage.' : 'Check only the current state at observation time.'}</p></div>
      <div><h3>Evidence and decision</h3>${result ? `<span class="rw-badge ${esc(i.status)}">${esc(pretty(i.status))}</span><ul>${result.reason_codes.map((c,n) => `<li><strong>${esc(c)}</strong><br>${esc(result.reasons[n])}</li>`).join('')}</ul>
      <table class="rw-compare"><thead><tr><th>Field</th><th>Expected</th><th>Observed</th></tr></thead><tbody>${result.comparisons.map(c => `<tr><td>${esc(c.field)}</td><td>${esc(c.expected)}</td><td>${esc(c.observed ?? 'Unknown')} <small>${esc(c.comparison)}</small></td></tr>`).join('')}</tbody></table>
      <p class="rw-muted">Observed: ${esc(result.evidence_at || 'Unavailable')}<br>Underlying fact/change time: unavailable.</p><p>${esc(result.scope_note || '')}</p>
      <details><summary>Bounded provider evidence</summary><pre>${esc(JSON.stringify(result.observation,null,2))}</pre></details>` : '<p>No observation saved yet.</p>'}</div></div>
      <div class="rw-actions"><label>Review note<textarea id="rw-note" maxlength="2000" placeholder="What needs follow-up?">${esc(i.actions.length ? i.actions[i.actions.length-1].note : '')}</textarea></label><div>
      <button data-action="ACKNOWLEDGED" ${!result || i.status === 'READING' ? 'disabled' : ''}>Acknowledge result</button>
      <button data-action="FOLLOW_UP" ${!result || i.status === 'READING' ? 'disabled' : ''}>Mark for follow-up</button>
      <button data-action="OPEN" ${!result || i.status === 'READING' ? 'disabled' : ''}>Reopen</button>
      <button data-recheck ${i.status === 'READING' ? 'disabled' : ''}>Recheck current evidence</button>
      <button data-explain ${!result ? 'disabled' : ''}>Explain with local AI</button></div><p class="rw-muted">Acknowledgment records your review; it never changes the evidence verdict. A new read requires a new acknowledgment.</p><p id="rw-explanation" role="status"></p></div>
      <details><summary>Durable history · ${i.history.length} attempts · ${i.actions.length} operator actions</summary>${i.history.map(h => `<p><b>${esc(h.result.decision)}</b> · ${esc(h.finished_at)}<br>${esc(h.result.reason_codes.join(' · '))}</p>`).join('')}${i.actions.map(a => `<p><b>${esc(pretty(a.action))}</b> · ${esc(a.at)} · attempt ${a.attempt_id}<br>${esc(a.note)}</p>`).join('')}</details></section>`;
  }
  async function boot() {
    root.document.body.classList.add('rw-body');
    root.document.getElementById('rp-local').hidden = true;
    const mount = root.document.getElementById('rp-root');
    root.document.getElementById('lbar').innerHTML = '<a href="/">AI NATION</a><span> / </span><strong>REPLICANT</strong><nav><a href="replicant.html?view=legacy">R2 audit & snapshots</a><a href="/">Control Center</a></nav>';
    let doc = null, days = [], selected = null, filter = 'attention', running = false, stop = false, message = '', failed = false;
    let day = new URL(root.location.href).searchParams.get('day');
    let synthetic = false;
    function publishDay(next) {
      const change = navigationChange(root.location.search, next, running);
      if (change.mode === 'push') root.history.pushState({day: next}, '', change.search);
    }
    if (root.addEventListener) root.addEventListener('popstate', () => {
      if (running) {
        const search = workdaySearch(day);
        if (root.location.search !== search) root.history.replaceState({day: day}, '', search);
        return;
      }
      const next = new URL(root.location.href).searchParams.get('day');
      task(async () => {
        day = next;
        doc = day ? await api('/workdays/' + encodeURIComponent(day)) : null;
        selected = null;
      });
    });
    const today = new Date().toLocaleDateString('en-CA');
    async function api(path, method='GET', body) {
      const response = await fetch('/api/replicant/r0' + path, {method, credentials:'same-origin',cache:'no-store', headers:body === undefined ? {} : {'Content-Type':'application/json'},body: body === undefined ? undefined : JSON.stringify(body)});
      synthetic = synthetic || response.headers.get('X-Replicant-Synthetic') === 'true';
      const value = await response.json();
      if (!response.ok) throw new Error(value.detail?.message || value.detail?.code || (typeof value.detail === 'string' ? value.detail : `Request failed (${response.status})`));
      return value;
    }
    async function refresh() {
      days = await api('/workdays');
      if (!day && days.length) day = days[0].day;
      if (day) doc = await api('/workdays/' + encodeURIComponent(day));
    }
    function render() {
      const s = doc?.summary || {total:0,VERIFIED:0,MISMATCH:0,NEEDS_REVIEW:0,attention:0,QUEUED:0};
      const current = doc?.items.find(i => i.id === selected);
      mount.innerHTML = `<div class="rw-shell"><div class="rw-heading"><div><span class="rw-eyebrow">SERVICE-CHANGE WORKBENCH · R3</span><h1>Your workday, checked.</h1><p>Review the exceptions. Keep the request, evidence, and next step together.</p></div><span class="rw-local">${synthetic ? 'SYNTHETIC ACCEPTANCE · NO LIVE GAIIA' : 'LOCAL HISTORY · READ-ONLY GAIIA'}</span></div>
      <div class="rw-toolbar"><label>Workday<select id="rw-day" ${running ? 'disabled' : ''}><option value="">Choose a saved day</option>${days.map(d => `<option value="${esc(d.day)}" ${day === d.day ? 'selected' : ''}>${esc(d.day)} · ${esc(d.label)}</option>`).join('')}</select></label><button id="rw-refresh" ${running ? 'disabled' : ''}>Refresh history</button><button id="rw-export" ${!doc ? 'disabled' : ''}>Export review</button><div class="rw-spacer"></div><button class="rw-primary" id="rw-run" ${running || !doc || !s.QUEUED ? 'disabled' : ''}>${running ? 'Checking queue…' : `Check queued (${s.QUEUED})`}</button>${running ? '<button id="rw-stop">Stop after this read</button>' : ''}</div>
      <p class="rw-message ${failed ? 'error' : ''}" role="status" aria-live="polite">${esc(message || 'Requests stay saved if Gaiia or local AI is unavailable.')}</p>
      <div class="rw-metrics">${[['total','Requests'],['VERIFIED','Verified'],['MISMATCH','Mismatch'],['NEEDS_REVIEW','Needs review'],['attention','Need attention']].map(([k,label]) => `<div><strong>${s[k]}</strong><span>${label}</span></div>`).join('')}</div>
      <section class="rw-panel"><div class="rw-section-head"><div><span class="rw-eyebrow">${esc(doc?.label || 'START A WORKDAY')}</span><h2>Review queue</h2></div><div class="rw-filters">${[['attention','Attention'],['all','All'],['VERIFIED','Verified'],['follow_up','Follow-up']].map(([k,l]) => `<button data-filter="${k}" aria-pressed="${filter===k}">${l}</button>`).join('')}</div></div>
      <div class="rw-table-wrap"><table class="rw-table"><thead><tr><th>Request / account</th><th>Expected outcome</th><th>Review result / observed</th><th>Reason</th><th>Operator</th></tr></thead><tbody>${doc ? rows(doc,filter,selected) : '<tr><td colspan="5" class="rw-empty">Add a request or import a worklist below to begin.</td></tr>'}</tbody></table></div>
      <p class="rw-footnote">VERIFIED applies only to the stated current-state checks at the saved observation time. Completed work orders alone do not prove a service change.</p></section>
      ${detail(current)}
      <section class="rw-panel"><details id="rw-intake" ${!doc ? 'open' : ''}><summary>Add requests to a workday</summary><div class="rw-intake"><form id="rw-manual"><h3>Manual entry</h3><div class="rw-form-grid"><label>Workday<input name="day" type="date" value="${esc(day || today)}" required></label><label>Source request ID<input name="request_id" maxlength="120" placeholder="e.g. Teams message ID / manual-001" required></label><label>Exact account number<input name="account" pattern="[0-9]{1,20}" required></label><label>Verification scope<select name="scope"><option value="completed_change">Completed change (requires linkage)</option value="current_state">Current state only</option></select></label></div><label>Original request<textarea name="source_request" required maxlength="4000" placeholder="Paste the full request; it is preserved verbatim."></textarea></label><div class="rw-form-grid"><label>Proven field<select name="field"><option value="autopay">Account autopay</option><option value="recovery">Recovery label</option><option value="work_order">Visible work-order status</option><option value="unsupported">Other service change (needs review)</option></select></label><label>Expected value<input name="value" placeholder="ON / OFF; or explicit status" required maxlength="500"></label><label>Exact work type (for order status)<input name="work_type" maxlength="120"></label></div><button class="rw-primary">Save request</button><p class="rw-muted">Use a new request ID for a revised request. No meaning is inferred from prose.</p></form>
      <div><h3>Import a worklist</h3><p>Upload structured JSON with stable source request IDs. Exact repeated imports reuse the saved requests and reviews; conflicting revisions are rejected.</p><label>Worklist file<input id="rw-file" type="file" accept=".json,application/json"></label><p><a href="replicant-workday-synthetic.json" download>Download synthetic workday example</a></p><p class="rw-muted">The Teams export adapter accepts the same envelope. Live Teams access is not enabled.</p><details><summary>Paste worklist JSON</summary><textarea id="rw-json" rows="8" aria-label="Worklist JSON"></textarea><button id="rw-import">Import JSON</button></details></div></div></details></section>
      ${doc ? `<section class="rw-panel"><details><summary>Gaiia account bindings · explicit local confirmation</summary><p>Before real reads, confirm every listed account belongs to the intended tenant. Existing approved integration and private account allowlist apply.</p><p>${doc.items.map(i => esc(i.request.account)).join(', ')}</p><label>Tenant slug<input id="rw-tenant" pattern="[a-z0-9-]+" maxlength="120"></label><label class="rw-check"><input id="rw-confirm" type="checkbox">I confirm these exact accounts and this tenant for read-only review.</label><button id="rw-bind" ${running ? 'disabled' : ''}>Bind listed requests</button></details></section>` : ''}</div>`;
      mount.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => {filter=b.dataset.filter;render();});
      mount.querySelectorAll('[data-select]').forEach(b => b.onclick = () => {selected=b.dataset.select;render();mount.querySelector('.rw-detail')?.scrollIntoView({block:'nearest',behavior:'smooth'});});
      mount.querySelector('[data-close]')?.addEventListener('click',()=>{selected=null;render();});
      mount.querySelector('#rw-day').onchange = e => task(async()=>{if(running)return;day=e.target.value;doc=day ? await api('/workdays/'+encodeURIComponent(day)):null;selected=null;publishDay(day);});
      mount.querySelector('#rw-refresh').onclick = ()=>task(refresh);
      mount.querySelector('#rw-export').onclick = ()=>{const blob=new Blob([JSON.stringify(doc,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`replicant-${day}-review.json`;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};
      mount.querySelector('#rw-run').onclick = async()=>{const batchDay=day;if(!batchDay)return;running=true;stop=false;failed=false;render();try{do {doc=await api(runPath(batchDay),'POST',{});day=batchDay;message=`Saved ${doc.summary.total-doc.summary.QUEUED} of ${doc.summary.total} results.`;render();} while(doc.summary.QUEUED && !stop);message=stop?`Stopped between reads for ${batchDay}. Remaining requests are saved.`:`Workday checks saved for ${batchDay}. Review the exceptions.`;}catch(e){failed=true;message=e.message;}finally{running=false;day=batchDay;render();}};
      mount.querySelector('#rw-stop')?.addEventListener('click',()=>{stop=true;message='Stopping after the active read; its result will be saved.';render();});
      async function importData(value) {const r=await api('/workdays/import','POST',value);days=await api('/workdays');const adopted=nextWorkday(day,r.workday.day,running);if(running){message=`${r.added} added · ${r.reused} reused. Existing reviews retained.`;return;}day=adopted;doc=r.workday;selected=null;publishDay(day);message=`${r.added} added · ${r.reused} reused. Existing reviews retained.`;}
      mount.querySelector('#rw-manual').onsubmit=e=>{e.preventDefault();const f=new FormData(e.target);let exp={};const field=f.get('field');let value=f.get('value').trim();if(field==='work_order')exp.work_order={work_type:f.get('work_type').trim(),status:value};else exp[field]=field==='unsupported'?value:value.toUpperCase().replaceAll(' ','_');task(()=>importData({schema_version:'REPLICANT WORKLIST v3',day:f.get('day'),label:'Service-change review',source:'manual',requests:[{request_id:f.get('request_id'),account:f.get('account'),source_request:f.get('source_request'),scope:f.get('scope'),expected:exp}]}));};
      mount.querySelector('#rw-file').onchange=e=>task(async()=>{const file=e.target.files[0];if(!file)return;if(file.size>1024*1024)throw Error('Import is limited to 1 MiB.');await importData(JSON.parse(await file.text()));});
      mount.querySelector('#rw-import').onclick=()=>task(()=>importData(JSON.parse(mount.querySelector('#rw-json').value)));
      mount.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>{const note=mount.querySelector('#rw-note').value;task(async()=>{await api('/workdays/requests/'+current.id+'/action','POST',{action:b.dataset.action,note,attempt_id:current.attempt_id});await refresh();message='Operator review saved.';});});
      mount.querySelector('[data-recheck]')?.addEventListener('click',()=>task(async()=>{doc=await api('/workdays/'+day+'/requests/'+current.id+'/recheck','POST',{});message='New observation saved; previous evidence remains in history.';}));
      mount.querySelector('[data-explain]')?.addEventListener('click',async()=>{const node=mount.querySelector('#rw-explanation');node.textContent='Asking the local X1 model…';try{const r=await api('/workdays/requests/'+current.id+'/explanation','POST',{});if(r.state==='UNAVAILABLE'){node.textContent='Local AI unavailable. Deterministic result is unchanged.';return;}for(let n=0;n<90;n++){const v=await api('/workdays/requests/'+current.id+'/explanation');if(v.state!=='RUNNING'){node.textContent=`Advisory only · attempt ${v.attempt_id}: ${v.text}`;return;}await new Promise(resolve=>setTimeout(resolve,2000));}node.textContent='Explanation is still pending; review results are saved.';}catch(e){node.textContent=e.message;}});
      mount.querySelector('#rw-bind')?.addEventListener('click',()=>{const confirmed=mount.querySelector('#rw-confirm').checked;const tenant=mount.querySelector('#rw-tenant').value;task(async()=>{if(!confirmed||!/^[a-z0-9-]{1,120}$/.test(tenant))throw Error('Confirm the exact accounts and enter the tenant slug.');let bound=0;for(const i of doc.items){const r=await api('/batches/'+i.batch_id+'/items/'+i.id+'/gaiia/binding','POST',{account:i.request.account,tenant,confirmed:true});if(r.state==='BOUND')bound++;}message=`${bound} of ${doc.items.length} bindings confirmed. Unbound reads remain needs review.`;});});
    }
    async function task(fn) {
      failed=false;
      const controls=[...mount.querySelectorAll('button,select')].map(el=>[el,el.disabled]);
      controls.forEach(([el])=>{el.disabled=true;});
      const status=mount.querySelector('.rw-message');
      if(status){status.textContent='Working…';status.classList.remove('error');}
      try { await fn(); render(); }
      catch(e) { failed=true;message=e.message;controls.forEach(([el,disabled])=>{el.disabled=disabled;});
        if(status){status.textContent=message;status.classList.add('error');} }
    }
    render();await task(refresh);
  }
  root.ReplicantWorkday={boot,rows,detail,visible,expected,esc,workdaySearch,nextWorkday,runPath,navigationChange};
  if (typeof module !== 'undefined') module.exports=root.ReplicantWorkday;
})(typeof window !== 'undefined' ? window : globalThis);
