/* Studio R0 — IMAGE + VIDEO. GET status/jobs, one POST per GENERATE.
   The browser only talks to /api/studio/r0/*; the node and its token stay on X1. */
(function (root) {
  'use strict';
  const D = root.AINationStudioDerive || (typeof require === 'function' ? require('./studio-derive.js') : null);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const LAST_JOB_KEY = 'aination.studio.r0.lastJob';
  const POLL_MS = 2000;

  function chip(state, tone) { return `<span class="studio-chip studio-${esc(tone)}">${esc(state)}</span>`; }

  function renderRuntime(view) {
    const gpu = view.gpu;
    const nodeSel = view.compatible.length > 1
      ? `<label class="studio-inline">Node <select id="studio-node">${view.compatible.map(n => `<option value="${esc(n)}"${n === view.node ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`
      : '';
    const blocking = view.blockingCode ? `<p class="studio-warn">${esc(D.codeText(view.blockingCode, view.production && view.production.detail))}</p>` : '';
    const why = (view.state === 'UNAVAILABLE' || view.state === 'UNKNOWN') && (view.code || view.detail)
      ? `<p class="studio-why">${esc(D.codeText(view.code, view.detail))}</p>` : '';
    return `<div class="studio-runtime-top">${chip(view.state, view.tone)}<span class="studio-node">${esc(view.node || 'no node')}</span>${nodeSel}</div>
      <p class="studio-sentence">${esc(view.sentence)}</p>
      <dl class="studio-facts">
        <dt>Model</dt><dd>${esc(view.model || '—')}</dd>
        <dt>Runtime</dt><dd>${esc(view.runtime || '—')}</dd>
        <dt>GPU</dt><dd>${gpu ? `${esc(gpu.name || 'unknown')} · ${gpu.free != null ? Math.round(gpu.free) + ' MiB free' : 'free unknown'}${gpu.total != null ? ' of ' + gpu.total + ' MiB' : ''}` : '—'}</dd>
        <dt>Production LLM</dt><dd>${view.production ? esc(view.production.ready ? `${view.production.model_id || 'unknown'} · READY` : (view.production.state || 'UNKNOWN')) : '—'}</dd>
      </dl>${why}${blocking}`;
  }

  function renderJob(jv) {
    if (!jv) return '';
    const fail = jv.code ? `<p class="studio-error">${esc(jv.failureText)}</p>${jv.failureDetail ? `<details><summary>Back-end detail</summary><pre>${esc(jv.failureDetail)}</pre></details>` : ''}` : '';
    const preserved = jv.mediaPreserved ? '<p class="studio-warn">The media was kept even though the job ended in a degraded state.</p>' : '';
    return `<div class="studio-job-top">${chip(jv.state, jv.tone)}<span class="studio-mono">${esc(jv.jobId)}</span><span class="studio-node">${esc(jv.node)}</span></div>
      ${jv.terminal ? '' : `<p class="studio-sentence">${esc(jv.progress || 'Working…')}</p>`}${fail}${preserved}`;
  }

  function renderResult(jv) {
    if (!jv || !jv.mediaUrl) return '';
    const media = jv.mediaKind === 'video'
      ? `<video class="studio-media" src="${esc(jv.mediaUrl)}" controls loop playsinline></video>`
      : `<img class="studio-media" src="${esc(jv.mediaUrl)}" alt="Generated image for job ${esc(jv.jobId)}">`;
    return `${media}<p class="studio-open"><a href="${esc(jv.mediaUrl)}" target="_blank" rel="noopener">Open file</a></p>
      <details class="studio-prov" open><summary>Details &amp; provenance</summary>
        <dl class="studio-facts">${jv.provenance.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></details>`;
  }

  function renderProvenanceOnly(jv) {
    if (!jv || jv.mediaUrl || !jv.terminal) return '';
    return `<details class="studio-prov"><summary>Details &amp; provenance</summary>
      <dl class="studio-facts">${jv.provenance.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></details>`;
  }

  function mount(doc, fetchFn, storage) {
    const $ = id => doc.getElementById(id);
    const dialog = $('studio-dialog'), open = $('btn-studio');
    if (!dialog || !open) return null;
    const st = {mode: 'image', status: null, node: null, job: null, timer: null};

    const store = {
      get() { try { return JSON.parse((storage || root.localStorage).getItem(LAST_JOB_KEY) || 'null'); } catch (_) { return null; } },
      set(v) { try { (storage || root.localStorage).setItem(LAST_JOB_KEY, JSON.stringify(v)); } catch (_) { /* per-viewer convenience only */ } },
    };

    async function getJson(url, init) {
      const r = await fetchFn(url, Object.assign({cache: 'no-store'}, init || {}));
      let body = null;
      try { body = await r.json(); } catch (_) { body = null; }
      return {ok: r.ok, status: r.status, body};
    }

    function view() { return st.status ? D.modeView(st.status, st.mode, st.node) : D.modeView(null, st.mode); }

    function renderForm() {
      const v = view();
      for (const m of D.MODES) {
        const tab = $('studio-tab-' + m);
        if (tab) tab.setAttribute('aria-selected', String(m === st.mode));
      }
      const aspect = $('studio-aspect');
      const prev = aspect.value;
      aspect.innerHTML = D.ASPECTS[st.mode].map(a => `<option value="${a}">${a}</option>`).join('');
      if (D.ASPECTS[st.mode].includes(prev)) aspect.value = prev;
      const durOpts = v.options && v.options.video_durations ? v.options.video_durations : null;
      const dur = $('studio-duration');
      const prevDur = dur.value;
      dur.innerHTML = D.DURATIONS.map(d => {
        const meta = durOpts && durOpts[d];
        const note = meta ? ` · ${meta.frames} frames${meta.proven ? '' : ' · not yet proven'}` : '';
        return `<option value="${d}">${d}${note}</option>`;
      }).join('');
      if (D.DURATIONS.includes(prevDur)) dur.value = prevDur;
      $('studio-duration-wrap').classList.toggle('hidden', st.mode !== 'video');
      $('studio-runtime').innerHTML = renderRuntime(v);
      const nodeSel = $('studio-node');
      if (nodeSel) nodeSel.addEventListener('change', () => { st.node = nodeSel.value; renderForm(); });
      const wrap = $('studio-displace-wrap');
      if (v.displacement) {
        wrap.classList.remove('hidden');
        $('studio-displace-text').textContent =
          `GENERATE will stop the production LLM ${v.displacement.model_id || '(unknown model)'} on ${v.displacement.node} for this job and restore it afterwards. Approve for this job.`;
      } else {
        wrap.classList.add('hidden');
        $('studio-displace').checked = false;
      }
      const running = st.job && !st.job.terminal;
      $('studio-generate').disabled = !v.canGenerate || !!running;
    }

    async function readStatus() {
      $('studio-live').textContent = 'Reading Studio status…';
      try {
        const r = await getJson('/api/studio/r0/status');
        st.status = r.ok ? r.body : null;
        $('studio-live').textContent = r.ok ? 'Studio status read.' : `Studio status unavailable (HTTP ${r.status}).`;
        if (!r.ok) $('studio-form-error').textContent = 'Studio status could not be read. Mode state is UNKNOWN.';
      } catch (e) {
        st.status = null;
        $('studio-form-error').textContent = 'Studio status could not be read. Mode state is UNKNOWN.';
      }
      renderForm();
    }

    function renderCurrent() {
      $('studio-job').innerHTML = renderJob(st.job);
      $('studio-result').innerHTML = renderResult(st.job) + renderProvenanceOnly(st.job);
    }

    async function poll(node, jobId) {
      clearTimeout(st.timer);
      try {
        const r = await getJson(`/api/studio/r0/nodes/${encodeURIComponent(node)}/jobs/${encodeURIComponent(jobId)}`);
        if (r.ok) {
          st.job = D.jobView(r.body);
        } else {
          const f = D.refusal(r.body, r.status);
          st.job = st.job || {jobId, node, state: 'UNKNOWN', tone: 'dim', terminal: false, provenance: []};
          $('studio-live').textContent = f.text;
        }
      } catch (_) {
        $('studio-live').textContent = 'Could not read the job. Retrying.';
      }
      renderCurrent();
      if (st.job && !st.job.terminal && dialog.open) {
        st.timer = setTimeout(() => poll(node, jobId), POLL_MS);
      } else if (st.job && st.job.terminal) {
        readStatus();
        readRecent();
      }
      renderForm();
    }

    async function readRecent() {
      try {
        const r = await getJson('/api/studio/r0/jobs?limit=8');
        if (!r.ok || !r.body) return;
        const rows = (r.body.jobs || []).map(D.jobView).filter(Boolean);
        $('studio-recent-body').innerHTML = rows.length ? `<ul class="studio-recent">${rows.map(j =>
          `<li><button type="button" class="studio-link" data-node="${esc(j.node)}" data-job="${esc(j.jobId)}">${chip(j.state, j.tone)} ${esc(j.mode.toUpperCase())} · ${esc(j.node)} · <span class="studio-mono">${esc(j.jobId)}</span></button></li>`).join('')}</ul>`
          : '<p class="studio-sentence">No Studio jobs yet.</p>';
        for (const b of $('studio-recent-body').querySelectorAll('button[data-job]')) {
          b.addEventListener('click', () => { store.set({node: b.dataset.node, job_id: b.dataset.job}); poll(b.dataset.node, b.dataset.job); });
        }
      } catch (_) { /* recent list is optional */ }
    }

    async function generate(ev) {
      ev.preventDefault();
      $('studio-form-error').textContent = '';
      const v = view();
      const built = D.buildRequest({
        prompt: $('studio-prompt').value,
        negative_prompt: $('studio-negative').value,
        aspect: $('studio-aspect').value,
        duration: $('studio-duration').value,
        seed: $('studio-seed').value,
        confirmDisplacement: $('studio-displace').checked,
      }, st.mode, v);
      if (built.error) { $('studio-form-error').textContent = built.error; return; }
      $('studio-generate').disabled = true;
      $('studio-live').textContent = 'Submitting job…';
      try {
        const r = await getJson('/api/studio/r0/jobs', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(built.body)});
        if (r.status === 202 && r.body && r.body.job_id) {
          store.set({node: r.body.node_id, job_id: r.body.job_id});
          st.job = {jobId: r.body.job_id, node: r.body.node_id, mode: st.mode, state: 'STARTING', tone: 'busy', terminal: false, progress: 'Accepted by the node.', provenance: []};
          renderCurrent();
          poll(r.body.node_id, r.body.job_id);
        } else {
          const f = D.refusal(r.body, r.status);
          $('studio-form-error').textContent = f.text + (D.CODE_TEXT[f.code] && f.detail ? ` (${f.detail})` : '');
          await readStatus();
        }
      } catch (_) {
        $('studio-form-error').textContent = 'The Control Center did not answer the job request.';
        renderForm();
      }
    }

    for (const m of D.MODES) {
      const tab = $('studio-tab-' + m);
      if (tab) tab.addEventListener('click', () => { st.mode = m; st.node = null; renderForm(); });
    }
    $('studio-form').addEventListener('submit', generate);
    $('studio-refresh').addEventListener('click', () => { readStatus(); readRecent(); });
    $('studio-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { clearTimeout(st.timer); open.focus(); });
    open.addEventListener('click', () => {
      if (!dialog.open) dialog.showModal();
      readStatus();
      readRecent();
      const last = store.get();
      if (last && last.node && last.job_id) poll(last.node, last.job_id);
    });
    return {state: st, readStatus, poll, generate};
  }

  const api = {mount, renderRuntime, renderJob, renderResult};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.AINationStudio = api;
    if (root.document && root.document.getElementById('btn-studio')) mount(root.document, (...a) => fetch(...a));
  }
})(globalThis);
