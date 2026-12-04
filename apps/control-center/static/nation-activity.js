/* CONTROL CENTER DOCTOR / ENGINEER ACTIVITY R0 — read-only panel.
   Two GET reads, nothing else: no POST, no apply/deploy/restart/fix controls,
   no probes, no inference, no app refresh. HUMAN GO is shown, never offered.
   Prompt and completion bodies are not part of either projection and are
   never rendered. */
(function (root) {
  'use strict';
  const D = typeof module !== 'undefined' && module.exports
    ? require('./nation-activity-derive.js') : root.AINationActivityDerive;
  const URLS = {activity: '/api/nation/activity', provenance: '/api/nation/model-provenance'};
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const time = v => v ? `<time datetime="${esc(v)}">${esc(v)}</time>` : '<span class="na-dim">time unknown</span>';
  const SOURCE = {LIVE: 'LIVE', RECORDED: 'RECORDED PACKET', FIXTURE: 'FIXTURE DATA'};
  const DOCTOR_TONE = {ok: '✓ NO FAULTS', warn: '△ FAULT', bad: '! FAULT · HIGH', gap: '? EVIDENCE GAPS ONLY', unknown: '? UNKNOWN'};
  const ENGINEER_TONE = {ok: '✓ SEALED', bad: '! STOPPED', active: '◐ WORKING', recent: '◐ RECENT'};

  function finding(f) {
    const c = D.CLASS[f.cls];
    return `<li class="na-finding na-${f.cls}">
      <div class="na-finding-top"><span class="na-cls">${c.glyph} ${c.word}</span><span class="na-mono">${esc(f.owner)}</span><span class="na-mono na-dim">${esc(f.severity)}</span></div>
      <div class="na-finding-title">${esc(f.inferred_diagnosis || f.observed_fact)}</div>
      <details><summary>Evidence</summary>
        <p><span class="na-dim">Observed</span> ${esc(f.observed_fact)}</p>
        ${f.missing_unverified && f.missing_unverified.length ? `<p><span class="na-dim">Not verified</span> ${f.missing_unverified.map(esc).join(' · ')}</p>` : ''}
        <p><span class="na-dim">Next check</span> ${esc(f.suggested_operator_action)}</p>
        <code>${esc(f.code)}</code>
      </details></li>`;
  }

  function doctorCard(d) {
    const checkup = d && d.checkup;
    const running = checkup && (checkup.state === 'RUNNING' || checkup.state === 'QUEUED');
    const failed = checkup && checkup.state === 'ERROR';
    if (!d.available) {
      if (running) {
        return `<section class="na-card" aria-labelledby="na-doctor-h"><header class="na-card-head"><h3 id="na-doctor-h">DOCTOR</h3></header>
          <p class="na-headline">Doctor checkup running</p>
          <p class="na-meta">run_id=${esc(checkup.run_id || '')} · does not repair anything</p></section>`;
      }
      if (failed) {
        return `<section class="na-card" aria-labelledby="na-doctor-h"><header class="na-card-head"><h3 id="na-doctor-h">DOCTOR</h3></header>
          <p class="na-headline">Checkup error</p>
          <p class="na-meta">${esc(checkup.error_code || 'DOCTOR_RUN_FAILED')}. Last successful report retained if one exists.</p></section>`;
      }
      return `<section class="na-card" aria-labelledby="na-doctor-h"><header class="na-card-head"><h3 id="na-doctor-h">DOCTOR</h3></header>
        <p class="na-empty">No Doctor report yet. RUN CHECKUP performs fresh read-only observations. It does not repair anything.</p></section>`;
    }
    const counts = ['fault', 'gap', 'expected'].map(k => `<div class="na-count na-${k}"><span class="na-count-v">${d.groups[k].length}</span>
      <span class="na-count-k">${D.CLASS[k].glyph} ${esc(D.CLASS[k].plural)}</span></div>`).join('');
    const lead = d.lead ? `<div class="na-lead na-${d.lead.cls}"><p class="na-eyebrow">CURRENT DIAGNOSIS · <span class="na-mono">${esc(d.lead.owner)}</span></p>
        <p class="na-lead-text">${esc(d.lead.text)}</p>
        ${d.lead.next ? `<p class="na-next"><span class="na-dim">Next check</span> ${esc(d.lead.next)}</p>` : ''}</div>`
      : `<div class="na-lead"><p class="na-eyebrow">CURRENT DIAGNOSIS</p><p class="na-lead-text">No active incident in the available evidence.</p></div>`;
    const r = d.rehearsal;
    const rehearsal = `<dl class="na-facts">
        <div><dt>Repair rehearsal</dt><dd class="na-${r.state === 'passed' ? 'ok' : r.state === 'failed' ? 'bad' : 'dim'}">${esc(r.text)}</dd></div>
        <div><dt>Recovery candidate</dt><dd>${esc(r.candidate)}${r.synthetic ? ' <span class="na-tag">synthetic known-good</span>' : ''}${r.state !== 'none' ? ` <span class="na-tag">${r.live ? 'live repair recorded' : 'no live repair'}</span>` : ''}</dd></div>
        <div><dt>Reasoning</dt><dd>${d.depth ? `${esc(d.depth)} requested` : 'Deterministic rules · no model reasoning in this report'}</dd></div>
      </dl>`;
    const groups = ['fault', 'gap', 'expected'].filter(k => d.groups[k].length).map(k =>
      `<details class="na-group"><summary>${D.CLASS[k].glyph} ${esc(D.CLASS[k].plural)} · ${d.groups[k].length} <span class="na-dim">— ${esc(D.CLASS[k].hint)}</span></summary>
        <ul class="na-findings">${d.groups[k].map(finding).join('')}</ul></details>`).join('');
    const banner = running
      ? `<p class="na-headline">Doctor checkup running</p><p class="na-meta">run_id=${esc(checkup.run_id || '')} · last successful report retained</p>`
      : (failed ? `<p class="na-meta">Last checkup error: ${esc(checkup.error_code || 'DOCTOR_RUN_FAILED')}. Last successful report is from run ${esc(checkup.latest_report_run_id || 'none')}.</p>` : '');
    return `<section class="na-card na-doctor" aria-labelledby="na-doctor-h">
      <header class="na-card-head"><h3 id="na-doctor-h">DOCTOR</h3><span class="na-tone na-${d.status}">${DOCTOR_TONE[d.status]}</span></header>
      <p class="na-sub">Keeps AI NATION healthy · observation only</p>
      ${banner}
      <p class="na-headline">${esc(d.overall)}</p>
      <p class="na-meta">${d.healthy}/${d.nodes} workers proven healthy · confidence ${esc(d.confidence)} · observed ${time(d.observed_at)}</p>
      <div class="na-counts">${counts}</div>
      ${lead}${rehearsal}${groups}
    </section>`;
  }

  function engineerCard(e) {
    if (!e.available) {
      return `<section class="na-card na-engineer" aria-labelledby="na-engineer-h"><header class="na-card-head"><h3 id="na-engineer-h">ENGINEER</h3><span class="na-tone na-unknown">– IDLE</span></header>
        <p class="na-sub">Makes AI NATION better · proposal only</p>
        <p class="na-empty">No engineering goal in progress.</p></section>`;
    }
    if (e.presentation === 'recent' || e.status === 'recent') {
      const calls = e.call_count == null ? '' :
        `<div><dt>Calls</dt><dd>${esc(String(e.call_count))} call${e.call_count === 1 ? '' : 's'}</dd></div>`;
      const elapsed = e.elapsed == null ? '' :
        `<div><dt>Elapsed</dt><dd>${esc(D.duration(e.elapsed))}</dd></div>`;
      const lastStatus = e.last_call_status
        ? `<div><dt>Last call</dt><dd>${esc(e.last_call_status)}</dd></div>` : '';
      const lastAt = e.last_activity_at
        ? `<div><dt>Last activity</dt><dd>${time(e.last_activity_at)}</dd></div>` : '';
      const provider = e.provider ? ` <span class="na-dim">· ${esc(e.provider)}</span>` : '';
      const candidate = e.candidate_id
        ? `<div><dt>Candidate</dt><dd><span class="na-mono">${esc(e.candidate_id)}</span></dd></div>`
        : `<div><dt>Candidate</dt><dd class="na-dim">Candidate status unknown</dd></div>`;
      return `<section class="na-card na-engineer" aria-labelledby="na-engineer-h">
      <header class="na-card-head"><h3 id="na-engineer-h">ENGINEER</h3><span class="na-tone na-recent">${ENGINEER_TONE.recent}</span></header>
        <p class="na-sub">Makes AI NATION better · proposal only</p>
        <p class="na-headline">${esc(e.statusText)}</p>
        <dl class="na-facts">
          <div><dt>Case</dt><dd><span class="na-mono">${esc(e.case_id)}</span></dd></div>
          <div><dt>Reasoning</dt><dd><span class="na-depth">${esc(e.depth || '—')}</span> → <span class="na-mono">${esc(e.model || 'model unknown')}</span>${provider}</dd></div>
          ${calls}${elapsed}${lastStatus}${lastAt}${candidate}
        </dl>
      </section>`;
    }
    const track = `<ol class="na-track" aria-label="Engineering stage">${e.track.map(s =>
      `<li class="na-step na-step-${s.state}"${s.state === 'current' || s.state === 'stopped' ? ' aria-current="step"' : ''}><span class="na-dot" aria-hidden="true"></span><span>${esc(s.label)}</span></li>`).join('')}</ol>`;
    return `<section class="na-card na-engineer" aria-labelledby="na-engineer-h">
      <header class="na-card-head"><h3 id="na-engineer-h">ENGINEER</h3><span class="na-tone na-${e.status}">${ENGINEER_TONE[e.status]}</span></header>
      <p class="na-sub">Makes AI NATION better · proposal only</p>
      <p class="na-eyebrow">ENGINEERING GOAL · <span class="na-mono">${esc(e.case_id)}</span></p>
      <p class="na-goal">${esc(e.goal) || '<span class="na-dim">Goal text not provided</span>'}</p>
      <p class="na-headline">${esc(e.statusText)}</p>
      ${track}
      <dl class="na-facts">
        <div><dt>Reasoning</dt><dd><span class="na-depth">${esc(e.depth || '—')}</span> → <span class="na-mono">${esc(e.model || 'model unknown')}</span></dd></div>
        <div><dt>Iteration</dt><dd>${esc(e.iteration)}${e.lastFailure ? ` <span class="na-dim">· last: ${esc(e.lastFailure)}</span>` : ''}</dd></div>
        <div><dt>Targeted tests</dt><dd class="na-${e.tests.state === 'pass' ? 'ok' : e.tests.state === 'fail' ? 'bad' : 'dim'}">${esc(e.tests.text)} <span class="na-dim">· acceptance ${esc(e.acceptance)}</span></dd></div>
        <div><dt>Candidate</dt><dd class="na-${e.candidate.state === 'pass' ? 'ok' : e.candidate.state === 'fail' ? 'bad' : 'dim'}">${esc(e.candidate.text)}${e.candidate.sha ? ` <code title="patch SHA-256">${esc(e.candidate.sha.slice(0, 12))}…</code>` : ''}</dd></div>
        <div><dt>Review</dt><dd>${esc(e.review)}</dd></div>
        <div><dt>HUMAN GO</dt><dd class="na-go na-go-${e.go.replace(' ', '-')}">${e.go === 'complete' ? '✓ complete' : e.go === 'pending' ? '◐ pending · outside this panel' : '– not reached'}</dd></div>
      </dl>
    </section>`;
  }

  function routing(rows) {
    return `<section class="na-routing" aria-labelledby="na-routing-h"><h3 id="na-routing-h" class="na-eyebrow">REASONING DEPTH → MODEL · MEASURED POLICY</h3>
      <ul>${rows.map(r => `<li class="${r.manual ? 'na-manual' : ''}"><span class="na-depth">${esc(r.depth)}</span><span class="na-mono">${esc(r.model)}</span><span class="na-dim">${esc(r.note)}</span></li>`).join('')}</ul></section>`;
  }

  function callRow(r) {
    const tokens = r.prompt != null || r.completion != null ? `${r.prompt ?? '?'} → ${r.completion ?? '?'} tok` : 'tokens not reported';
    return `<li class="na-call ${r.ok ? '' : 'na-call-error'}">
      <span class="na-mono">${esc(r.started ? r.started.slice(11, 19) : '--:--:--')}</span>
      <span><span class="na-depth">${esc(r.depth || '—')}</span> → <span class="na-mono">${esc(r.model)}</span>${r.notes.length ? ` <span class="na-note">${esc(r.notes.join(' · '))}</span>` : ''}</span>
      <span class="na-mono">${r.elapsed != null ? esc(r.elapsed.toFixed(1)) + ' s' : '—'}</span>
      <span class="na-dim">${esc(tokens)}</span>
      <span class="${r.ok ? 'na-ok' : 'na-bad'}">${r.ok ? '✓ ' + esc(r.finish || 'done') : '! ' + esc(r.error || 'error')}</span>
      ${r.isolate || r.candidate || r.endpoint ? `<span class="na-ids na-dim">${r.isolate ? 'isolate ' + esc(r.isolate) : ''}${r.candidate ? ' · candidate ' + esc(r.candidate) : ''}${r.endpoint ? ' · ' + esc(r.endpoint) : ''}</span>` : ''}
    </li>`;
  }

  function calls(v) {
    let body;
    if (v.callsError === 'unavailable') body = '<p class="na-empty">Model call history is not available from this server yet.</p>';
    else if (v.callsError) body = '<p class="na-empty na-warn">Model call history was malformed and is not shown.</p>';
    else if (!v.calls.length) body = '<p class="na-empty">No recent model calls.</p>';
    else {
      body = `<ul class="na-groups">${v.calls.map(g => `<li class="na-callgroup">
        <details><summary><span class="na-actor">${esc(g.actor.toUpperCase())}</span> <span>${esc(g.sentence)}</span></summary>
          <p class="na-dim na-case">case <span class="na-mono">${esc(g.case_id || 'unknown')}</span></p>
          <ul class="na-calls">${g.rows.map(callRow).join('')}</ul>
        </details></li>`).join('')}</ul>`;
    }
    return `<section class="na-recent" aria-labelledby="na-recent-h"><h3 id="na-recent-h" class="na-eyebrow">RECENT MODEL CALLS · METADATA ONLY</h3>${body}</section>`;
  }

  function render(activity, provenance) {
    const v = D.view(activity, provenance);
    return `<p class="na-source na-source-${esc(v.source.toLowerCase())}"><span>${esc(SOURCE[v.source])}</span> · as of ${time(v.as_of)} · read-only · nothing is applied from here</p>
      <div class="na-cards">${doctorCard(v.doctor)}${engineerCard(v.engineer)}</div>
      ${routing(v.routing)}
      ${calls(v)}
      <p class="na-foot">Superbrain is engaged only by an operator. Prompts and completions are never shown here. HUMAN GO happens outside this panel.</p>`;
  }

  async function getJson(fetcher, url) {
    const response = await fetcher(url, {method: 'GET', cache: 'no-store'});
    if (response.status === 404) { const e = new Error('not connected'); e.notConnected = true; throw e; }
    if (!response.ok) throw new Error('read unavailable');
    return response.json();
  }

  async function read(fetcher) {
    const [activity, provenance] = await Promise.allSettled([getJson(fetcher, URLS.activity), getJson(fetcher, URLS.provenance)]);
    if (activity.status !== 'fulfilled') throw activity.reason;
    return {activity: activity.value, provenance: provenance.status === 'fulfilled' ? provenance.value : null};
  }

  function activityOpenButton(doc) {
    const engineer = doc.getElementById('btn-engineer');
    if (engineer) {
      const controls = typeof engineer.getAttribute === 'function' ? engineer.getAttribute('aria-controls') : 'nation-activity-dialog';
      if (!controls || controls === 'nation-activity-dialog') return engineer;
    }
    const legacy = doc.getElementById('btn-nation-activity');
    if (legacy) {
      const controls = typeof legacy.getAttribute === 'function' ? legacy.getAttribute('aria-controls') : 'nation-activity-dialog';
      if (!controls || controls === 'nation-activity-dialog') return legacy;
    }
    return null;
  }

  function setWorkspaceOpen(doc, open) {
    if (!doc.body || !doc.body.classList) return;
    doc.body.classList.toggle('nation-activity-open', !!open);
  }

  async function fillCachedCheckup(doc, fetcher) {
    const Doctor = root.AINationDoctor;
    const panel = doc.getElementById('nation-activity-lab-body');
    const note = doc.getElementById('nation-activity-lab-status');
    if (!panel) return;
    if (!Doctor || typeof Doctor.read !== 'function' || typeof Doctor.render !== 'function') {
      if (note) note.textContent = 'Cached lab checkup is not available in this page.';
      return;
    }
    if (note) note.textContent = 'Reading cached lab evidence…';
    try {
      const report = await Doctor.read(fetcher);
      panel.innerHTML = Doctor.render(report);
      if (note) note.textContent = 'Cached lab checkup ready.';
    } catch (_) {
      panel.innerHTML = '<p class="na-empty na-warn">Cached lab checkup could not be read. Activity above is unchanged.</p>';
      if (note) note.textContent = 'Cached lab checkup unavailable.';
    }
  }

  function mount(doc, fetcher) {
    const dialog = doc.getElementById('nation-activity-dialog');
    const open = activityOpenButton(doc);
    const again = doc.getElementById('nation-activity-read');
    const close = doc.getElementById('nation-activity-close');
    const body = doc.getElementById('nation-activity-body');
    const status = doc.getElementById('nation-activity-status');
    if (!dialog || !open || !again || !close || !body || !status) return;
    if (open.dataset && open.dataset.nationBound === 'engineer') return;
    if (open.dataset) open.dataset.nationBound = 'engineer';
    let busy = false;
    async function refresh() {
      if (busy) return;
      busy = true;
      again.disabled = true;
      body.setAttribute('aria-busy', 'true');
      status.textContent = 'Reading Doctor and Engineer activity…';
      try {
        const data = await read(fetcher);
        body.innerHTML = render(data.activity, data.provenance);
        status.textContent = 'Activity ready.';
      } catch (err) {
        body.innerHTML = err && err.notConnected
          ? '<p class="na-empty">The Doctor / Engineer activity feed is not connected on this server yet. Nothing is running from this panel.</p>'
          : '<p class="na-empty na-warn">Activity could not be read. Doctor and Engineer state is unknown.</p>';
        status.textContent = 'Activity unavailable. State is unknown.';
      } finally {
        body.setAttribute('aria-busy', 'false');
        again.disabled = false;
        busy = false;
      }
    }
    open.addEventListener('click', () => {
      const other = doc.getElementById('doctor-dialog');
      if (other && other.open && typeof other.close === 'function') other.close();
      if (!dialog.open) dialog.showModal();
      setWorkspaceOpen(doc, true);
      refresh();
    });
    again.addEventListener('click', refresh);
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      setWorkspaceOpen(doc, false);
      open.focus();
    });
    const checkup = doc.getElementById('nation-activity-lab-checkup');
    if (checkup) {
      checkup.addEventListener('toggle', () => {
        if (checkup.open) fillCachedCheckup(doc, fetcher);
      });
    }
  }

  const api = {URLS, render, read, mount};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.AINationActivity = api; mount(document, (...args) => fetch(...args)); }
})(globalThis);
