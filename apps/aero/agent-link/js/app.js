/* AI NATION LABS · AERO AGENT LINK GUI R1 — UI controller. Talks only to the adapter (js/adapter.js).
 * Live by default when served by serve.js (Freebuff's Agent Link R0 API); ?fixture=1 or file:// = simulated demo. */
(function () {
  'use strict';
  const L = window.LINK;
  const params = new URLSearchParams(location.search);
  const fixtureMode = params.has('fixture') || location.protocol === 'file:';
  if (params.has('embedded')) document.documentElement.classList.add('embedded');   /* inside AI NATION Aero: Aero owns the title bar */
  const A = fixtureMode ? L.createFixtureAdapter(L.fixtures) : L.createLiveAdapter('');
  L.app = { adapter: A };

  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
  const fmtDay = (iso) => new Date(iso).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  const fmtBytes = (b) => (b == null ? '' : b < 1024 ? `${b} B` : `${(b / 1024).toFixed(1)} KB`);
  const TASK_COLORS = ['#ff9a5e', '#7fd6ff', '#b190ff', '#e7b84a', '#46c99c'];
  const taskColor = (id) => { if (!id) return null; let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return TASK_COLORS[h % TASK_COLORS.length]; };
  const TYPE_LABEL = { MESSAGE: 'Message', TASK: 'Task', QUESTION: 'Question', RESULT: 'Result', ARTIFACT: 'Artifact', APPROVAL_REQUEST: 'Approval' };
  const STAGE = A.live ? ['DELEGATED', 'ACCEPTED', 'IN_PROGRESS', 'DELIVERED', 'EXECUTED'] : ['DELEGATED', 'ACCEPTED', 'IN_PROGRESS', 'DELIVERED', 'VERIFIED'];
  const STAGE_LABEL = A.live ? ['Delegated', 'Accepted', 'Working', 'Delivered', 'Ran'] : ['Delegated', 'Accepted', 'Working', 'Delivered', 'Verified'];
  const secsSince = (iso) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  const fmtDur = (ms) => (ms == null ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);
  function toast(text, kind) {
    const el = $('#toast');
    el.className = `toast ${kind || ''}`; el.textContent = text; el.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, kind === 'error' ? 9000 : 5000);
  }

  const I = {
    arrow: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5"/></svg>',
    task: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 4.5h10M3 8h6M3 11.5h4"/><path d="m10.5 11 1.5 1.5 2.5-3"/></svg>',
    q: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="8" cy="8" r="6"/><path d="M6.3 6.3a1.8 1.8 0 1 1 2.4 1.7c-.5.2-.7.5-.7 1v.4M8 11.6v.1"/></svg>',
    ok: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m3.5 8.5 3 3 6-7"/></svg>',
    shield: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 1.8 13 3.6v4c0 3.2-2.2 5.4-5 6.6-2.8-1.2-5-3.4-5-6.6v-4z"/></svg>',
    file: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9.5 2H4v12h8V4.5z"/><path d="M9.5 2v2.5H12"/></svg>',
    play: '<svg viewBox="0 0 16 16"><path d="M5 3.5v9l7-4.5z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 16 16"><rect x="4" y="3.5" width="2.6" height="9" rx="1" fill="currentColor"/><rect x="9.4" y="3.5" width="2.6" height="9" rx="1" fill="currentColor"/></svg>',
    step: '<svg viewBox="0 0 16 16"><path d="M4 3.5v9l6-4.5z" fill="currentColor"/><rect x="11" y="3.5" width="2" height="9" rx="1" fill="currentColor"/></svg>',
    reset: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 8a5 5 0 1 0 1.5-3.6M3 2.5V5h2.5"/></svg>',
    panel: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="3" width="13" height="10" rx="2"/><path d="M10.5 3v10"/></svg>',
    menu: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/></svg>',
    search: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>',
    clip: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M10.5 4.5 5.8 9.2a1.6 1.6 0 0 0 2.3 2.3l5-5a3 3 0 0 0-4.3-4.3l-5 5a4.4 4.4 0 0 0 6.2 6.2L13 10.5"/></svg>'
  };

  const ui = {
    conv: null, sel: null, tab: 'handoff', insp: window.innerWidth > 1240, side: false, q: '',
    draft: { recipients: null, type: 'MESSAGE', attach: [], title: '', expects: '' },
    mention: null, pick: false, typing: {}, error: null
  };

  /* ------------------------------------------------------------------ data helpers */
  const agent = (id) => A.agents().find((a) => a.id === id) || { id, name: id, kind: 'agent', color: '#9fb0c4', availability: { state: 'UNVERIFIED', note: 'Unknown' } };
  const conv = (id) => A.conversations().find((c) => c.id === id);
  const msgs = (id) => A.messages(id);
  const allMsgs = () => A.conversations().flatMap((c) => msgs(c.id));
  const find = (id) => allMsgs().find((m) => m.id === id);
  const latestTask = (cid) => msgs(cid).filter((m) => m.type === 'TASK').pop();
  const pendingApprovals = (cid) => msgs(cid).filter((m) => m.type === 'APPROVAL_REQUEST' && m.approval && m.approval.state === 'pending');
  const openQuestions = (cid) => msgs(cid).filter((m) => m.type === 'QUESTION' && m.recipients.includes('operator') && !(m.question && m.question.answer));

  function av(id, cls) {
    const a = agent(id);
    const kind = a.kind === 'human' ? 'human' : a.kind === 'system' ? 'system' : '';
    const inner = a.portrait ? `<img src="${esc(a.portrait)}" alt="">` : esc(a.glyph || a.name.slice(0, 2).toUpperCase());
    return `<span class="av ${kind} ${cls || ''}" style="--c:${esc(a.color)}" title="${esc(a.name)}">${inner}</span>`;
  }
  function md(s) {
    const names = A.agents().map((a) => a.name);
    return esc(s).split(/\n{2,}/).map((p) => `<p>${p
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/@([A-Za-z][\w-]*)/g, (m0, n) => (names.some((x) => x.toLowerCase() === n.toLowerCase()) ? `<span class="mention">@${n}</span>` : m0))
      .replace(/\n/g, '<br>')}</p>`).join('');
  }
  const tag = (m) => (m.simulated ? '<span class="sim" title="Simulated fixture data — no agent produced this">SIMULATED</span>'
    : `<span class="live" title="From the Agent Link service">LIVE</span>${m.via ? `<span class="via" title="Produced by adapter ${esc(m.via)}">${esc(m.via.replace(/:raw$/, ''))}</span>` : ''}${m.raw ? '<span class="rawflag" title="The agent broke the reply protocol; its text was posted verbatim">verbatim</span>' : ''}`);

  /* ------------------------------------------------------------------ title bar */
  function renderBar() {
    $('#source').className = `source ${A.live && !A.error ? 'live' : 'fixture'}`;
    $('#source').innerHTML = `<i></i>${A.live ? (A.error ? 'Agent Link not answering · ' + esc(A.error) : esc(A.label) + ' · real agents')
      : location.protocol === 'file:' ? 'Fixture demo · simulated · run serve.js for live' : 'Fixture demo · simulated · no agents are contacted'}`;
    $('#newConv').hidden = !A.live;
    document.querySelectorAll('[data-live-only]').forEach((b) => { b.hidden = !A.live; });
    document.querySelectorAll('[data-auto-only]').forEach((b) => { b.hidden = !(A.live && A.autoCollab && A.autoCollab()); });
    document.querySelectorAll('[data-doctrine-only]').forEach((b) => { b.hidden = !(A.live && A.doctrine && A.doctrine()); });
    const svcs = A.live && A.services && A.services();
    $('#svc').hidden = !svcs;
    if (svcs) $('#svc').innerHTML = `<span class="lbl">Service</span>${svcs.map((x) => `<button class="svcb ${A.service() && A.service().id === x.id ? 'on' : ''}" data-svc="${esc(x.id)}" ${x.ok ? '' : 'disabled'} title="${esc(`${x.detail || ''} · ${x.url}${x.ok ? ` · ${x.ready}/${x.agents} agents ready` : ' · ' + (x.reason || 'not answering')}`)}"><i class="${x.ok ? 'ok' : 'off'}"></i>${esc(x.label)}${x.experimental ? ' <small class="exp">experimental</small>' : ''}${x.ok ? ` <small>${x.ready}/${x.agents}</small>` : ' <small>off</small>'}</button>`).join('')}`;
    $('#resetBtn').hidden = A.live;
    $('#secRooms').firstChild.textContent = A.live ? 'Conversations ' : 'Rooms ';
    $('#secDirect').hidden = A.live; $('#dms').hidden = A.live;
    $('#inspBtn').classList.toggle('on', ui.insp);
    $('#resetBtn').hidden = !(A.scenario);
  }

  /* ------------------------------------------------------------------ sidebar */
  function convItem(c) {
    const ms = msgs(c.id);
    const last = ms[ms.length - 1];
    const others = c.participants.filter((p) => p !== 'operator' && p !== 'link');
    const ap = pendingApprovals(c.id).length, q = openQuestions(c.id).length;
    const preview = last ? `${agent(last.sender).name}: ${last.type === 'MESSAGE' ? last.content : TYPE_LABEL[last.type] + ' · ' + (last.task ? last.task.title : last.content)}` : c.topic;
    return `<button class="conv ${ui.conv === c.id ? 'sel' : ''}" data-conv="${c.id}">
      <span class="stack">${others.slice(0, 3).map((p) => av(p, 'sm')).join('')}</span>
      <span class="conv-t"><b>${esc(c.kind === 'direct' ? c.title : '# ' + c.title)}</b><span>${esc(preview)}</span></span>
      <span class="conv-m"><time>${last ? fmtTime(last.timestamp) : ''}</time>
        <span>${ap ? `<span class="badge await" title="${ap} approval waiting for you">${ap}</span>` : ''}${q ? ` <span class="badge q" title="${q} question for you">?</span>` : ''}</span></span></button>`;
  }
  function renderSide() {
    const q = ui.q.toLowerCase();
    const list = A.conversations().filter((c) => !q || c.title.toLowerCase().includes(q) || msgs(c.id).some((m) => m.content.toLowerCase().includes(q)));
    $('#rooms').innerHTML = list.filter((c) => c.kind === 'room').map(convItem).join('') || '<div class="honest">No rooms.</div>';
    $('#dms').innerHTML = list.filter((c) => c.kind === 'direct').map(convItem).join('') || '<div class="honest">No direct conversations.</div>';
    $('#roster').innerHTML = A.agents().map((a) => `
      <div class="agent" title="${esc(a.role || '')}">${av(a.id, 'lg')}
        <div><div><b>${esc(a.name)}</b><span class="kind">${esc(a.kind)}</span></div>
          <div class="avail ${esc(a.availability.state)}"><i></i>${esc(a.availability.state === 'IDLE' ? 'Available' : a.availability.state === 'BUSY' ? 'Busy' : a.availability.state === 'ONLINE' ? 'Online' : a.availability.state === 'OFFLINE' ? (A.live ? 'Unavailable' : 'Offline') : 'Unverified')}<span class="meta">· ${esc(a.availability.note || '')}</span></div>
          ${a.model ? `<div class="meta">${esc(a.host)} · ${esc(a.model)}</div>` : ''}</div></div>`).join('');
  }

  /* ------------------------------------------------------------------ conversation */
  function renderHead() {
    const c = conv(ui.conv);
    if (!c) { $('#head').innerHTML = ''; return; }
    const s = A.scenario && A.scenario.conversationId === c.id ? A.scenario.state() : null;
    $('#head').innerHTML = `
      <button class="tb-btn" data-act="side" title="Conversations" style="display:none" id="sideBtn">${I.menu}</button>
      <div class="people">${c.participants.map((p) => av(p)).join('')}</div>
      <div><h1>${esc(c.kind === 'direct' ? c.title : '# ' + c.title)}</h1><p>${esc(c.topic)} · ${c.participants.map((p) => esc(agent(p).name)).join(', ')}</p></div>
      <span class="hfill"></span>
      ${s ? `<div class="scn" title="Scripted, simulated handoff — nothing is sent to real agents">
        <span class="sim">DEMO SCRIPT</span>
        ${s.playing ? `<button data-act="pause">${I.pause}Pause</button>` : `<button class="primary" data-act="play" ${s.done || s.waiting ? 'disabled' : ''}>${I.play}${s.index ? 'Continue' : 'Play handoff'}</button>`}
        <button data-act="step" ${s.done || s.waiting || s.playing ? 'disabled' : ''}>${I.step}Step</button>
        <button data-act="reset">${I.reset}Reset</button>
        <span class="prog">${s.done ? 'complete' : s.waiting ? (s.waiting.gate === 'approval' ? 'waiting for your approval' : 'waiting for your answer') : `${s.index}/${s.total}`}</span></div>` : ''}`;
  }
  /* ---- LIVE: the operator decides when each agent speaks (one bounded turn per click) ---- */
  function suggestedSpeaker(cid) {
    const ms = msgs(cid).filter((m) => !m.ack);
    for (let i = ms.length - 1; i >= 0; i--) {
      const r = ms[i].recipients[0];
      if (agent(r).kind === 'agent') return ms.slice(i + 1).some((m) => m.sender === r) ? null : r;
      if (r === 'operator') return null;
    }
    return null;
  }
  function renderTurnbar() {
    const el = $('#turnbar'); const c = conv(ui.conv);
    el.hidden = !(A.live && c);
    if (el.hidden) return;
    el.innerHTML = turnControls(c) + (A.collaborative ? collabControls(c) : '') + (A.autoCollab && A.autoCollab() ? autoControls(c) : '');
  }
  const COLLAB_MODE = { intro: 'Introductions round', peer: 'Peer discussion round', auto: 'Automatic collaboration' };
  /* ---- LIVE: autonomous collaboration (Agent Link 1.6.0-auto). A run's end is not a project's success. ---- */
  const AUTO_RUN = { running: 'Running', paused: 'Paused', done: 'Run finished', stopped: 'Stopped by the operator', 'budget-exhausted': 'Budget exhausted', interrupted: 'Interrupted', error: 'Error' };
  function autoOutcome(co) {
    const dl = co.deliverables || [];
    const last = dl[dl.length - 1];
    const assembled = last && last.agent === co.coordinator && (co.assemblies || 0) > 0;
    const files = (last && last.artifacts) || [];
    const live = co.status === 'running' || co.status === 'paused';
    let project;
    if (live) project = 'In progress — nothing has been delivered as final yet';
    else if (assembled) project = `Deliverable assembled by ${agent(co.coordinator).name}${files.length ? ` (${files.map((a) => a.name || a.id).join(', ')})` : ' (message only, no file)'} — review it to judge whether the objective is met`;
    else if (dl.length) project = `${dl.length} artifact-bearing message${dl.length === 1 ? '' : 's'} reached you, but no assembled deliverable was produced`;
    else project = 'No deliverable was produced';
    return { run: AUTO_RUN[co.status] || co.status, project, live, assembled };
  }
  function autoControls(c) {
    const co = A.collab(c.id);
    const auto = co && co.mode === 'auto' ? co : null;
    if (c.mode !== 'labs') return `<div class="collab auto"><span class="lbl">Auto</span><span class="honest">Automatic collaboration runs in a LABS room.</span></div>`;
    const live = auto && (auto.status === 'running' || auto.status === 'paused');
    const other = co && co.mode !== 'auto' && co.status === 'running';
    const out = auto ? autoOutcome(auto) : null;
    const now = auto && (auto.running || []).map((r) => `${esc(agent(r.agent).name)} ${r.progress ? (r.progress.phase === 'writing' ? 'writing' : 'thinking') : 'working'} <span data-since="${esc(r.startedAt)}">${secsSince(r.startedAt)} s</span>`).join(', ');
    return `<div class="collab auto" role="group" aria-label="Automatic collaboration"><span class="lbl">Auto</span>
      ${live ? `${auto.status === 'running' ? '<button class="btn" data-act="autopause" title="Finish in-flight turns, start no new ones; the authorization stays open">Pause</button>' : '<button class="btn" data-act="autoresume" title="Continue the same project">Resume</button>'}<button class="btn deny" data-act="autostop" title="End the run and close its authorization">Stop</button>`
        : `<button class="btn" data-act="autoopen" ${c.state === 'closed' || other || A.busy(c.id) ? 'disabled' : ''} title="Start a new bounded run with a new authorization">Auto collaborate…</button>`}
      ${auto ? `<button class="cstat st-${esc(auto.status)} linkish-plain" data-act="autotab" title="Open the run details"><i></i><b>${esc(out.run)}</b>${auto.phase && out.live ? ` · ${esc(auto.phase)}` : ''} · ${auto.runTurns || 0}/${auto.runTurnsBudget || '?'} run turns${now ? ` · ${now}` : ''}${(auto.approvals || []).length ? ` · <span class="silent">${auto.approvals.length} approval${auto.approvals.length === 1 ? '' : 's'} waiting</span>` : ''}${!out.live ? ` · ${out.assembled ? 'deliverable produced' : 'no assembled deliverable'}` : ''}</button>` : ''}
    </div>`;
  }
  function autoDialog() {
    const c = conv(ui.conv); const cfg = A.autoCollab() || {};
    const ags = c.participants.filter((p) => agent(p).kind === 'agent');
    const m = $('#modal'); m.hidden = false;
    m.innerHTML = `<div class="modal-card" role="dialog" aria-label="Automatic collaboration"><div class="modal-h"><b>Automatic collaboration</b> <span class="chip labs">LABS · experimental</span><button class="btn ghost" data-act="close">Close</button></div>
      <div class="modal-b newconv"><label>Project objective<textarea id="auObjective" rows="5" maxlength="${Number(cfg.maxObjectiveChars) || 1600}" placeholder="In your own words: what should the agents produce together?"></textarea></label>
      <label>Coordinator <select id="auCoord">${ags.map((id) => `<option value="${esc(id)}">${esc(agent(id).name)} · ${esc(agent(id).host || '')}${agent(id).availability.state === 'OFFLINE' ? ' (unavailable)' : ''}</option>`).join('')}</select></label>
      <p class="honest">The coordinator breaks the objective into tasks; agents are woken by tasks, questions and results, then the coordinator assembles. The service bounds the run
        (${esc(cfg.maxTurnsPerRun || '?')} turns, ${esc(cfg.maxTurnsPerAgentPerRun || '?')} per agent, ${esc(cfg.concurrency || '?')} at once) and never approves anything: gated calls wait for you. Manual turns are locked while it runs; your messages still work.</p>
      <div class="decide"><button class="btn primary" data-act="autogo">Start automatic collaboration</button></div></div></div>`;
    $('#auObjective').focus();
  }
  async function autoGo() {
    const objective = $('#auObjective').value.trim();
    if (!objective) return toast('Write the project objective first.', 'warn');
    try { await A.startAuto(ui.conv, objective, $('#auCoord').value); $('#modal').hidden = true; ui.tab = 'auto'; ui.insp = true; toast('Automatic collaboration started. Watch the Auto tab; approvals still wait for you.', 'ok'); }
    catch (e) { toast(e.message, 'error'); }
    ui.scrollToEnd = true; renderAll();
  }
  function doctrinePanel() {
    const c = conv(ui.conv); if (!c) return '';
    const ids = c.participants.filter((p) => agent(p).kind === 'agent');
    const acts = A.activity().filter((e) => e.conversation === c.id);
    const comp = acts.filter((e) => e.kind === 'handbook-composed' || e.kind === 'handbook-error').reverse();
    const starts = acts.filter((e) => e.kind === 'turn-start' && e.promptChars != null).reverse().slice(0, 8);
    return `<h3>Doctrine <span class="chip doc doc-${esc(c.handbook)}">${esc(DOC_PROFILE[c.handbook])}</span></h3>
      <div class="sub">Profile fixed at creation for every participant. ${c.skill ? `Skill forced for the room: <b>${esc(c.skill)}</b>.` : 'Skill chosen per turn by the service.'}</div>
      ${doctrineEstimate(c.handbook, ids)}
      <h4 class="ausec">Composed in this room (reported by the service)</h4>
      ${comp.length ? comp.map((e) => `<div class="aurow">${av(e.agent, 'sm')}<span>${e.kind === 'handbook-error' ? `<b>${esc(agent(e.agent).name)}</b> · <span class="silent">handbook not composed — turn used the shipped prompt</span><small>${esc(e.detail || '')}</small>`
        : `<b>${esc(agent(e.agent).name)}</b> · ${esc(DOC_PROFILE[e.profile] || e.profile)} · identity <span class="mono">${esc(e.identity || '?')}</span> · skill ${esc(e.skill || '?')}<small>${esc(e.chars)} characters composed (≈${Math.round((e.chars || 0) / 3)} at chars/3 — an estimate) · ${fmtTime(e.at)}</small>`}</span></div>`).join('')
        : `<div class="honest">${c.handbook === 'standard' ? 'Standard room: no handbook is composed.' : 'No turn has run yet.'}</div>`}
      ${starts.length ? `<h4 class="ausec">Prompt size per turn</h4>${starts.map((e) => `<div class="aurow">${av(e.agent, 'sm')}<span><b>${esc(agent(e.agent).name)}</b> · ${esc(Number(e.promptChars).toLocaleString())} prompt characters<small>a character count, not tokens · ${fmtTime(e.at)}</small></span></div>`).join('')}` : ''}`;
  }
  function autoPanel() {
    const c = conv(ui.conv); const co = A.collab(ui.conv);
    if (!c || c.mode !== 'labs') return '<h3>Automatic collaboration</h3><div class="honest">Automatic collaboration runs in a LABS room. Create one with + New → LABS.</div>';
    if (!co || co.mode !== 'auto') return '<h3>Automatic collaboration</h3><div class="honest">No automatic run in this room yet. Use “Auto collaborate…” in the bar above.</div>';
    const out = autoOutcome(co);
    const pend = new Map(msgs(ui.conv).filter((m) => m.approval).map((m) => [m.approval.id, m.approval]));
    const fileBtns = (arts) => (arts || []).map((a) => `<button class="file" data-art="${esc(a.id)}">${I.file}<span><b>${esc(a.name || a.id)}</b><small>${a.bytes != null ? fmtBytes(a.bytes) : ''}</small></span></button>`).join('');
    const sec = (title, body) => (body ? `<h4 class="ausec">${title}</h4>${body}` : '');
    return `<h3>Automatic collaboration <span class="chip labs">LABS</span></h3>
      <dl class="kv"><dt>Objective</dt><dd class="obj">${esc(co.objective || '')}</dd>
        <dt>Coordinator</dt><dd>${esc(agent(co.coordinator).name)}</dd>
        <dt>Run</dt><dd><span class="cstat st-${esc(co.status)}"><i></i><b>${esc(out.run)}</b></span>${co.phase ? ` · phase ${esc(co.phase)}` : ''} · ${co.runTurns || 0}/${co.runTurnsBudget || '?'} run turns${co.error ? ` · ${esc(co.error)}` : ''}</dd>
        <dt>Project</dt><dd>${esc(out.project)}</dd>
        ${co.note ? `<dt>Note</dt><dd>${esc(co.note)}</dd>` : ''}
        <dt>Started</dt><dd>${fmtTime(co.startedAt)}${co.endedAt ? ` · ended ${fmtTime(co.endedAt)}` : ''}</dd></dl>
      ${sec('Now running', (co.running || []).map((r) => `<div class="aurow">${av(r.agent, 'sm')}<span><b>${esc(agent(r.agent).name)}</b> · ${r.progress ? (r.progress.phase === 'writing' ? `writing (${r.progress.outputChars || 0} chars so far)` : 'thinking') : 'working'} · <span data-since="${esc(r.startedAt)}">${secsSince(r.startedAt)} s</span><small>${esc(r.reason || '')}${r.phase ? ' · ' + esc(r.phase) : ''}</small></span></div>`).join(''))}
      ${sec('Scheduled (not results)', (co.queued || []).map((q) => `<div class="aurow">${av(q.agent, 'sm')}<span><b>${esc(agent(q.agent).name)}</b><small>${esc(q.reason || '')}</small></span></div>`).join(''))}
      ${sec('Waiting for your approval', (co.approvals || []).map((a) => { const ap = pend.get(a.approvalId); const st = ap ? ap.state : 'pending';
        return `<div class="aurow">${av(a.agent, 'sm')}<span><b>${esc(a.subject || 'approval')}</b><small>${esc(agent(a.agent).name)} · ${esc(st)}</small>${st === 'pending' ? `<span class="decide"><button class="btn approve" data-decide="${esc(a.approvalId)}" data-ok="1">${I.ok}Approve</button><button class="btn deny" data-decide="${esc(a.approvalId)}" data-ok="0">Deny</button></span>` : ''}</span></div>`; }).join(''))}
      ${sec('Contributions (generated by the agents)', (co.contributions || []).map((x) => `<div class="aurow">${av(x.agent, 'sm')}<span><b>${esc(agent(x.agent).name)}</b> · ${esc(x.type || '')} #${esc(x.seq)}<small class="excerpt">${esc(String(x.content || '').slice(0, 280))}</small><span class="files">${fileBtns(x.artifacts)}</span></span></div>`).join(''))}
      ${sec('Reached you', (co.deliverables || []).map((d, i, all) => `<div class="aurow">${av(d.agent, 'sm')}<span><b>${esc(agent(d.agent).name)}</b> · ${esc(d.type || '')}${i === all.length - 1 && out.assembled ? ' · <span class="nat nat-exe">assembled deliverable</span>' : ''} <button class="linkish" data-jump="${esc(d.messageId)}">show message</button><span class="files">${fileBtns(d.artifacts)}</span></span></div>`).join(''))}
      ${sec('Stayed silent', (co.skipped || []).map((x) => `<div class="aurow">${av(x.agent, 'sm')}<span><b>${esc(agent(x.agent).name)}</b><small>${esc(x.reason || '')}</small></span></div>`).join(''))}
      ${sec('Protocol failures', (co.malformed || []).map((x) => `<div class="aurow">${av(x.agent, 'sm')}<span><b>${esc(agent(x.agent).name)}</b><small>${esc(x.reason || '')}</small></span></div>`).join(''))}
      ${co.perAgent ? `<div class="sub">Turns this run: ${Object.entries(co.perAgent).map(([k, v]) => `${esc(agent(k).name)} ${esc(v)}`).join(' · ')}</div>` : ''}`;
  }
  function collabControls(c) {
    const co0 = A.collab(c.id);
    const autoLive = A.autoLive && A.autoLive(c.id);
    const co = co0 && co0.mode !== 'auto' ? co0 : null;
    const running = co && co.status === 'running';
    const busy = !!A.busy(c.id) && !running;
    const dis = c.state === 'closed' || busy || autoLive;
    const sk = co ? (co.skipped || []) : [];
    const STATUS = { running: 'Running', done: 'Finished', stopped: 'Stopped', 'budget-exhausted': 'Budget used up', error: 'Error' };
    return `<div class="collab" role="group" aria-label="Collaborative mode"><span class="lbl">Rounds</span>
      ${running ? `<button class="btn deny" data-act="collabstop" title="Abort the in-flight model call and run no further turns">Stop round</button>`
        : `<button class="btn" data-collab="intro" ${dis ? 'disabled' : ''} title="One turn per participant: each introduces itself and asks one peer a question">Introductions</button><button class="btn" data-collab="peer" ${dis ? 'disabled' : ''} title="One turn per participant: answer the newest question addressed to you">Peer discussion</button>`}
      ${co ? `<span class="cstat st-${esc(co.status)}"><i></i><b>${esc(COLLAB_MODE[co.mode] || co.mode)}</b> · ${esc(STATUS[co.status] || co.status)}${co.current ? ` · ${esc(agent(co.current).name)} speaking` : ''} · ${co.turnsUsed}/${co.turnsBudget} turns${(co.completed || []).length ? ` · spoke: ${co.completed.map((x) => esc(agent(x.agent).name)).join(', ')}` : ''}${sk.length ? ` · <span class="silent" title="${esc(sk.map((x) => `${agent(x.agent).name}: ${x.reason}`).join('\n'))}">silent: ${sk.map((x) => esc(agent(x.agent).name)).join(', ')}</span>` : ''}${co.error ? ` · ${esc(co.error)}` : ''}</span>` : ''}
    </div>`;
  }
  function collabDialog(mode) {
    const c = conv(ui.conv); const co = A.collab(c.id);
    const ags = c.participants.filter((p) => agent(p).kind === 'agent');
    const m = $('#modal'); m.hidden = false;
    m.innerHTML = `<div class="modal-card" role="dialog" aria-label="${esc(COLLAB_MODE[mode])}"><div class="modal-h"><b>${esc(COLLAB_MODE[mode])}</b><button class="btn ghost" data-act="close">Close</button></div>
      <div class="modal-b newconv"><p class="honest">${mode === 'intro' ? 'Each selected agent takes one turn, in this order: it introduces itself (machine, served model, one capability), posts an intro artifact and asks one peer a question.' : 'Each selected agent takes one turn, in this order: it answers the newest question addressed to it and may ask one further peer.'}
        The service probes each machine first. An unavailable agent stays silent and is listed with its reason — nobody speaks for it. Bounded by the room budget; Stop is available while it runs.</p>
      <div class="ncags">${ags.map((id) => { const a = agent(id); const off = a.availability.state === 'OFFLINE'; const b = ((A.budget(c.id) || {}).perAgent || {})[id] || {};
        return `<label class="ncag ${off ? 'off' : ''}">${av(id, 'sm')}<input type="checkbox" value="${esc(id)}" ${off ? '' : 'checked'}><span><b>${esc(a.name)}</b> <small class="mach">${esc(a.host || '')}</small><small>${off ? 'Unavailable · ' + esc(a.availability.note) : esc(a.model || '')}${b.max != null ? ` · ${b.used}/${b.max} turns used` : ''}</small></span></label>`; }).join('')}</div>
      <div class="decide"><button class="btn primary" data-act="collabgo" data-mode="${mode}">Start ${esc(COLLAB_MODE[mode].toLowerCase())}</button></div>
      ${co && co.status !== 'running' ? `<p class="honest">Previous round: ${esc(co.mode)} · ${esc(co.status)}.</p>` : ''}</div></div>`;
  }
  async function collabGo(mode) {
    const agents = [...document.querySelectorAll('.ncag input:checked')].map((x) => x.value);
    if (!agents.length) return toast('Choose at least one agent.', 'warn');
    try { await A.collaborate(ui.conv, mode, agents); $('#modal').hidden = true; toast(`${COLLAB_MODE[mode]} started: ${agents.map((x) => agent(x).name).join(' → ')}.`, 'ok'); }
    catch (e) { toast(e.message, 'error'); }
    ui.scrollToEnd = true; renderAll();
  }
  function turnControls(c) {
    const ag = c.participants.filter((p) => agent(p).kind === 'agent');
    const budget = A.budget(c.id) || {};
    const per = budget.perAgent || {};
    const busy = A.busy(c.id);
    const run = busy && A.ops(c.id).find((o) => o.kind === 'turn-start' && o.agent === busy);
    const sugg = suggestedSpeaker(c.id);
    const pendingGate = (id) => msgs(c.id).some((m) => m.type === 'APPROVAL_REQUEST' && m.approval && m.approval.kind === 'external-agent-turn' && m.approval.agentId === id && m.approval.state === 'pending');
    return `<div class="turns" role="group" aria-label="Agent turns"><span class="lbl">Next turn</span>${ag.map((id) => {
      const a = agent(id); const b = per[id] || {};
      const cap = b.max != null && b.used >= b.max;
      const gate = (c.gates || {})[id];
      const needs = a.adapter && a.adapter !== 'local-openai' && a.adapter !== 'local' && !(gate && gate.externalTurn === 'approved');
      const off = a.availability.state === 'OFFLINE' || a.available === false;
      const autoRun = A.autoLive && A.autoLive(c.id) && (A.collab(c.id) || {}).status === 'running';
      const dis = !!busy || autoRun || cap || c.state === 'closed' || off || pendingGate(id);
      const why = autoRun ? 'Automatic collaboration is running — pause or stop it to take a manual turn' : busy ? 'Another turn is running' : cap ? 'Turn budget used up' : c.state === 'closed' ? 'Conversation closed' : off ? a.availability.note : pendingGate(id) ? 'Decide the approval first' : `One bounded ${a.adapter} call`;
      return `<button class="turnbtn ${busy === id ? 'running' : ''} ${off ? 'unavail' : ''} ${sugg === id && !dis ? 'sugg' : ''}" data-turn="${id}" ${dis ? 'disabled' : ''} title="${esc(why)}">${av(id, 'sm')}
        <span><b>${busy === id ? esc(a.name) + ' is speaking' : off ? esc(a.name) + ' · unavailable' : 'Let ' + esc(a.name) + ' speak'}</b><small>${a.machine ? esc(a.machine) + ' · ' : ''}${b.max != null ? `${b.used}/${b.max} turns` : ''}${needs ? ' · needs approval first' : ''}${busy === id && run ? ` · <span data-since="${esc(run.at)}">${secsSince(run.at)} s</span>` : ''}${sugg === id && !dis ? ' · up next' : ''}</small></span></button>`;
    }).join('')}</div>`;
  }
  async function takeTurn(id) {
    const name = agent(id).name;
    toast(`${name} is taking one turn…`);
    try {
      const r = await A.turn(ui.conv, id);
      if (r.status === 'awaiting-approval') toast(`${name} needs your approval first. Nothing was sent to ${name}. Approve the card, then let ${name} speak.`, 'warn');
      else toast(`${name} finished: ${(r.messages || []).length} message${(r.messages || []).length === 1 ? '' : 's'}${(r.refused || []).length ? `, ${r.refused.length} refused` : ''}${r.turn && r.turn.durationMs ? ` · ${fmtDur(r.turn.durationMs)}` : ''}.`, 'ok');
    } catch (e) { toast(e.message, 'error'); }
    ui.scrollToEnd = true; renderAll();
  }

  function renderStrip() {
    const c = conv(ui.conv); if (!c) return;
    const ms = msgs(c.id);
    const tasks = ms.filter((m) => m.type === 'TASK');
    const active = tasks.filter((t) => !['VERIFIED', 'EXECUTED', 'UNVERIFIED', 'FAILED'].includes(t.task && t.task.status));
    const ap = pendingApprovals(c.id), q = openQuestions(c.id);
    const arts = A.artifactsIn(c.id);
    $('#strip').innerHTML = `
      <span class="chip"><b>${active.length}</b> active task${active.length === 1 ? '' : 's'}${tasks.length > active.length ? ` · ${tasks.length - active.length} done` : ''}</span>
      ${ap.length ? `<span class="chip await">${I.shield.replace('<svg', '<svg width="13" height="13"')} <b>${ap.length}</b> approval waiting · <button data-jump="${ap[0].id}">review</button></span>` : ''}
      ${q.length ? `<span class="chip q"><b>${q.length}</b> question for you · <button data-jump="${q[0].id}">answer</button></span>` : ''}
      <span class="chip"><b>${arts.length}</b> artifact${arts.length === 1 ? '' : 's'}</span>
      ${A.live && A.budget(c.id) && A.budget(c.id).turns ? `<span class="chip" title="Room turn budget (enforced by the service)"><b>${A.budget(c.id).turns.used}/${A.budget(c.id).turns.max}</b> turns</span>` : ''}
      ${A.live && A.budget(c.id) && A.budget(c.id).messages ? `<span class="chip" title="Room message budget (enforced by the service)"><b>${A.budget(c.id).messages.used}/${A.budget(c.id).messages.max}</b> messages</span>` : ''}
      ${A.live && c.state === 'closed' ? '<span class="chip">Closed</span>' : ''}
      ${A.live && A.doctrine && A.doctrine() ? `<span class="chip doc doc-${esc(c.handbook)}" title="Doctrine profile, fixed at room creation">Doctrine · ${esc(DOC_PROFILE[c.handbook] || c.handbook)}${c.handbook === 'standard' ? ' (shipped prompt)' : ''}</span>` : ''}
      ${A.live && c.mode === 'labs' ? `<span class="chip labs" title="${esc((A.labs && A.labs() && A.labs().note) || 'LABS room: agents may create new files in their own scratch folder without asking; overwrites and commands still ask.')}">LABS room</span>` : ''}`;
  }

  function stageOf(status) { return status === 'FAILED' ? STAGE.length - 1 : Math.max(0, STAGE.indexOf(status)); }
  function body(m) {
    const tc = taskColor(m.taskId);
    const files = (m.artifacts || []).map((id) => A.artifact(id)).filter(Boolean)
      .map((a) => `<button class="file" data-art="${a.id}">${I.file}<span><b>${esc(a.name)}</b><small>${esc(a.kind)} · ${fmtBytes(a.bytes)} · from ${esc(agent(a.from).name)}</small></span></button>`).join('');
    const filesRow = files ? `<div class="files">${files}</div>` : '';
    switch (m.type) {
      case 'TASK': {
        const t = m.task || {};
        const n = stageOf(t.status);
        return `<div class="card task" style="--tc:${tc}" data-sel="${m.id}">
          <div class="card-h"><span class="ico">${I.task}</span><b>${esc(t.title || 'Task')}</b><span class="status st-${esc(t.status || 'DELEGATED')}"><i></i>${esc((t.status || 'DELEGATED').replace('_', ' '))}</span></div>
          <div class="card-b"><div class="text">${md(m.content)}</div>
            <dl class="kv"><dt>Delegated to</dt><dd>${m.recipients.map((r) => esc(agent(r).name)).join(', ')}</dd>${t.expects ? `<dt>Deliverable</dt><dd class="mono">${esc(t.expects)}</dd>` : ''}</dl>
            ${t.acceptance && t.acceptance.length ? `<ul class="accept">${t.acceptance.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
            <div class="pipe">${STAGE.map((s, i) => `<span class="${t.status === 'FAILED' && i === n ? 'bad' : i < n || (i === n && (t.status === 'VERIFIED' || t.status === 'EXECUTED')) ? 'on' : i === n ? 'now' : ''}"></span>`).join('')}</div>
            <div class="pipe-l">${STAGE_LABEL.map((l) => `<span>${l}</span>`).join('')}</div>${filesRow}</div></div>`;
      }
      case 'QUESTION': {
        const q = m.question || {};
        const forMe = m.recipients.includes('operator');
        return `<div class="card question" data-sel="${m.id}">
          <div class="card-h"><span class="ico">${I.q}</span><b>${forMe ? 'Question for you' : 'Clarification'}${q.forwardedFrom ? ` · relayed from ${esc(agent(q.forwardedFrom).name)}` : ''}</b></div>
          <div class="card-b"><div class="text">${md(m.content)}</div>
            ${q.answer ? `<div class="answered">${I.ok}Answered by ${esc(agent(q.answeredBy).name)}: <b>${esc(q.answer)}</b></div>`
              : forMe ? `<div class="answer-row">${(q.options || []).map((o) => `<button class="opt" data-answer="${m.id}" data-text="${esc(o)}">${esc(o)}</button>`).join('')}
                  <button class="opt" data-answer-custom="${m.id}">Type an answer…</button></div>` : ''}${filesRow}</div></div>`;
      }
      case 'RESULT': {
        const r = m.result || {};
        return `<div class="card result" data-sel="${m.id}">
          <div class="card-h"><span class="ico">${I.ok}</span><b>Result</b><span class="status st-${esc(r.status || 'DELIVERED')}"><i></i>${esc(r.status || 'DELIVERED')}</span></div>
          <div class="card-b"><div class="text">${md(m.content)}</div>${filesRow}</div></div>`;
      }
      case 'ARTIFACT':
        return `<div data-sel="${m.id}"><div class="text">${md(m.content)}</div>${filesRow}</div>`;
      case 'APPROVAL_REQUEST': {
        const a = m.approval || {};
        return `<div class="card approval ${a.state === 'pending' ? 'pending' : ''}" data-sel="${m.id}">
          <div class="card-h"><span class="ico">${I.shield}</span><b>${esc(a.action || 'Approval needed')}</b>${a.risk ? `<span class="risk">${esc(a.risk)}</span>` : ''}<span class="status st-${esc(a.state)}"><i></i>${esc(a.state)}</span></div>
          <div class="card-b"><div class="text">${md(m.content)}</div>${a.detail ? `<div class="kv"><dt>Details</dt><dd>${esc(a.detail)}</dd></div>` : ''}
            ${a.state === 'pending' ? `<div class="decide">${a.artifactId ? `<button class="btn ghost" data-art="${esc(a.artifactId)}">${I.file}Inspect ${esc((A.artifact(a.artifactId) || {}).name || 'artifact')} first</button>` : ''}<button class="btn approve" data-decide="${esc(a.id)}" data-ok="1">${I.ok}Approve</button><button class="btn deny" data-decide="${esc(a.id)}" data-ok="0">Deny</button></div>`
              : `<div class="decided">${a.state === 'approved' ? 'Approved' : 'Denied'} by ${esc(agent(a.decidedBy || 'operator').name)} · ${fmtTime(a.decidedAt)}${a.note ? ` · ${esc(a.note)}` : ''}</div>
                 ${A.live && a.state === 'approved' && a.kind === 'external-agent-turn' && a.agentId ? `<div class="decide"><button class="btn primary" data-turn="${esc(a.agentId)}" ${A.busy(ui.conv) ? 'disabled' : ''}>Let ${esc(agent(a.agentId).name)} speak</button></div>` : ''}`}</div></div>`;
      }
      default:
        { const ref = m.inReplyTo && find(m.inReplyTo);
          return `<div class="bubble" data-sel="${m.id}">${ref ? `<p class="reply-of">↳ replying to ${esc(agent(ref.sender).name)}’s ${esc(TYPE_LABEL[ref.type].toLowerCase())}${ref.seq ? ` #${ref.seq}` : ''}</p>` : ''}<div class="text">${md(m.content)}</div>${filesRow}</div>`; }
    }
  }
  const NATURE = { generated: ['gen', 'Generated text', 'Words a model wrote. Nothing was executed.'], request: ['req', 'Requested action', 'Asks for something to happen. Nothing happens until it is approved.'],
    execution: ['exe', 'Execution result', 'What actually ran, as reported by the Agent Link service.'] };
  const natureTag = (m) => { const n = A.live && NATURE[m.nature]; return n ? `<span class="nat nat-${n[0]}" title="${esc(n[2])}">${n[1]}</span>` : ''; };
  function item(m) {
    const tc = taskColor(m.taskId);
    const s = agent(m.sender);
    const fresh = !SEEN.has(m.id); SEEN.add(m.id);
    return `<div class="item ${fresh ? 'fresh' : ''} ${m.sender === 'operator' ? 'mine' : ''} ${m.notice || m.ack ? 'notice' : ''} ${m.taskId ? 'thread' : ''} ${ui.sel === m.id ? 'sel' : ''}" id="msg-${m.id}" data-sel="${m.id}" style="${tc ? `--tc:${tc}` : ''}">
      ${av(m.sender)}
      <div><div class="ihead"><b style="color:${esc(s.color)}">${esc(s.name)}</b>
        <span class="route">${I.arrow}${m.recipients.map((r) => `<span class="to">${av(r, 'sm')}${esc(agent(r).name)}</span>`).join('')}</span>
        ${m.type !== 'MESSAGE' ? `<span class="type ${m.type}">${TYPE_LABEL[m.type]}</span>` : ''}
        ${m.taskId ? `<span class="taskid">${esc(m.taskId)}</span>` : ''}${natureTag(m)}${tag(m)}<time>${fmtTime(m.timestamp)}</time></div>
        <div class="body-wrap">${body(m)}</div></div></div>`;
  }
  /* LIVE operation rows: running / completed / waiting / failed / refused — from the activity feed */
  function opItem(e) {
    const a = agent(e.agent || 'link');
    let cls = 'done', label = '', detail = '';
    switch (e.kind) {
      case 'turn-start': cls = 'running'; label = `${a.name} is taking a turn`; detail = `${e.adapter || a.adapter || ''} · <span data-since="${esc(e.at)}">${secsSince(e.at)} s</span>`; break;
      case 'turn': cls = 'done'; label = `${a.name} finished a turn`;
        detail = [fmtDur(e.durationMs), e.messages ? `${e.messages.length} message${e.messages.length === 1 ? '' : 's'}` : '', e.costUSD != null ? `$${Number(e.costUSD).toFixed(4)}` : '', e.parse === 'raw' ? 'reply posted verbatim' : ''].filter(Boolean).map(esc).join(' · '); break;
      case 'turn-error': cls = 'failed'; label = `${a.name}’s turn failed`; detail = esc(e.error || e.detail || e.summary || 'adapter error'); break;
      case 'collab-start': cls = 'info'; label = `${COLLAB_MODE[e.mode] || 'Round'} started`; detail = esc(e.mode === 'auto' ? `objective: ${String(e.objective || '').slice(0, 140)}` : (e.order || []).map((x) => agent(x).name).join(' → ')); break;
      case 'collab-skip': cls = 'refused'; label = `${a.name} stayed silent`; detail = esc(e.reason || ''); break;
      case 'collab-end': { cls = 'info'; label = `${COLLAB_MODE[e.mode] || 'Round'} ended`;
        const n = (v) => (Array.isArray(v) ? v.length : v);
        detail = esc(e.mode === 'auto' ? [AUTO_RUN[e.status] || e.status, e.contributions != null ? `${n(e.contributions)} contributions` : '', e.deliverables != null ? `${n(e.deliverables)} reached you` : '', e.note || ''].filter(Boolean).join(' · ')
          : [e.status, (e.completed || []).length ? 'spoke: ' + e.completed.map((x) => agent(x).name).join(', ') : ''].filter(Boolean).join(' · ')); break; }
      case 'collab-stop': cls = 'refused'; label = e.mode === 'auto' ? 'Automatic collaboration stopped by the operator' : 'Round stopped by the operator'; detail = 'No further turns'; break;
      case 'collab-auto-turn': cls = 'info'; label = `${a.name} woken`; detail = esc([e.reason, e.phase, e.runTurns != null ? `run turn ${e.runTurns}/${e.runTurnsBudget || '?'}` : ''].filter(Boolean).join(' · ')); break;
      case 'handbook-composed': cls = 'info'; label = `${a.name}: ${DOC_PROFILE[e.profile] || e.profile} handbook composed`; detail = esc([e.identity ? 'identity ' + e.identity : '', e.skill ? 'skill ' + e.skill : '', e.chars != null ? e.chars + ' chars' : ''].filter(Boolean).join(' · ')); break;
      case 'handbook-error': cls = 'failed'; label = `${a.name}: handbook not composed — shipped prompt used`; detail = esc(e.detail || ''); break;
      case 'collab-pause': cls = 'pending'; label = 'Automatic collaboration paused'; detail = 'In-flight turns finish; no new ones start'; break;
      case 'collab-resume': cls = 'info'; label = 'Automatic collaboration resumed'; detail = ''; break;
      case 'collab-approval-wait': cls = 'pending'; label = `${a.name} is waiting for your approval`; detail = esc(e.subject || e.reason || ''); break;
      case 'collab-turn-timeout': cls = 'failed'; label = `${a.name}’s turn ran out of time`; detail = esc(e.reason || ''); break;
      case 'collab-error': cls = 'failed'; label = 'Round failed'; detail = esc(e.error || ''); break;
      case 'tool-call': cls = 'running'; label = `${a.name} requested ${e.tool || 'a tool'}`; detail = esc(e.args ? JSON.stringify(e.args).slice(0, 120) : ''); break;
      case 'tool-result': cls = e.exit != null && e.exit !== 0 ? 'failed' : 'done'; label = `${e.tool || 'Tool'} ${e.exit != null && e.exit !== 0 ? 'failed' : 'completed'} for ${a.name}`; detail = esc([e.exit != null ? 'exit ' + e.exit : '', fmtDur(e.durationMs)].filter(Boolean).join(' · ')); break;
      case 'tool-refused': cls = 'refused'; label = `${e.tool || 'Tool'} refused for ${a.name}`; detail = esc(e.reason || e.error || ''); break;
      case 'tool-denied': cls = 'refused'; label = `${e.tool || 'Tool'} denied for ${a.name}`; detail = esc(e.reason || e.note || ''); break;
      case 'turn-gated': cls = 'pending'; label = `${a.name} is waiting for your approval`; detail = 'No model call was made'; break;
      case 'message-refused': cls = 'refused'; label = `Message refused${e.agent ? ' from ' + a.name : ''}`; detail = esc(e.reason || e.error || e.summary || ''); break;
      default: label = e.kind;
    }
    const STATE = { running: 'Running', done: 'Completed', pending: 'Pending', refused: e.kind === 'collab-skip' ? 'Skipped' : e.kind === 'tool-denied' ? 'Denied' : 'Refused', info: /^handbook-/.test(e.kind) ? 'Doctrine' : 'Round', failed: /^handbook-/.test(e.kind) ? 'Shipped prompt' : 'Failed' };
    return `<div class="op op-${cls}"><span class="op-dot"></span>${av(e.agent || 'link', 'sm')}<b>${esc(label)}</b><span class="op-state">${STATE[cls]}</span><span class="op-d">${detail}</span><time>${fmtTime(e.at)}</time><span class="live">LIVE</span></div>`;
  }
  const SEEN = new Set();
  function renderTimeline() {
    const el = $('#timeline');
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
    const ms = msgs(ui.conv);
    const rows = ms.map((m) => ({ at: m.timestamp, m })).concat(A.live ? A.ops(ui.conv).map((o) => ({ at: o.at, o })) : [])
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    let day = '';
    const out = [];
    rows.forEach((r) => {
      const d = fmtDay(r.at);
      if (d !== day) { day = d; out.push(`<div class="day">${esc(d)}</div>`); }
      out.push(r.m ? item(r.m) : opItem(r.o));
    });
    const who = !A.live && ui.typing[ui.conv];
    if (who) out.push(`<div class="typing">${av(who, 'sm')}<span>${esc(agent(who).name)} is working</span><span class="dots"><i></i><i></i><i></i></span><span class="sim">SIMULATED</span></div>`);
    if (!ms.length) out.push('<div class="empty">No messages yet.</div>');
    if (A.scenario && A.scenario.conversationId === ui.conv && A.scenario.state().index === 0 && !A.scenario.state().playing)
      out.push(`<div class="empty" style="padding:24px"><button class="btn primary" data-act="play">${I.play} Play the handoff demo</button><div class="honest">A scripted, simulated sequence: delegation, clarification, artifact exchange and two approvals that wait for you.</div></div>`);
    el.innerHTML = out.join('');
    if (near || ui.scrollToEnd) { el.scrollTop = el.scrollHeight; ui.scrollToEnd = false; }
  }

  /* ------------------------------------------------------------------ composer */
  function participants() { const c = conv(ui.conv); return c ? c.participants.filter((p) => p !== 'operator') : []; }
  function defaultRecipients() {
    const c = conv(ui.conv); if (!c) return [];
    if (c.kind === 'direct') return c.participants.filter((p) => p !== 'operator').slice(0, 1);
    const last = [...msgs(c.id)].reverse().find((m) => m.sender !== 'operator' && m.sender !== 'link' && agent(m.sender).kind === 'agent');
    const ags = participants().filter((p) => agent(p).kind === 'agent');
    return last ? [last.sender] : (ags.filter((p) => agent(p).availability.state !== 'OFFLINE').concat(ags)).slice(0, 1);
  }
  function renderComposer() {
    const c = conv(ui.conv);
    if (!c) return;
    if (!ui.draft.recipients) ui.draft.recipients = defaultRecipients();
    const ps = participants();
    const directOnly = !c.participants.includes('operator');
    $('#recips').innerHTML = `<span class="lbl">To</span>${ps.map((p) => {
      const a = agent(p);
      const unreachable = A.live ? a.kind === 'system' || c.state === 'closed' : a.availability.state === 'UNVERIFIED' || a.availability.state === 'OFFLINE' || a.kind === 'system';
      return `<button class="rcp ${ui.draft.recipients.includes(p) ? 'on' : ''}" data-rcp="${p}" ${unreachable ? 'disabled' : ''} title="${esc(unreachable ? a.name + ' cannot receive messages (' + a.availability.note + ')' : 'Send to ' + a.name)}">${av(p, 'sm')}${esc(a.name)}</button>`;
    }).join('')}
      <div class="seg" role="radiogroup" aria-label="Message type">${['MESSAGE', 'TASK', 'QUESTION'].map((t) => `<button role="radio" aria-checked="${ui.draft.type === t}" class="${ui.draft.type === t ? 'on' : ''}" data-dtype="${t}">${TYPE_LABEL[t]}</button>`).join('')}</div>`;
    $('#taskf').hidden = ui.draft.type !== 'TASK';
    $('#attached').innerHTML = ui.draft.attach.map((id) => { const a = A.artifact(id); return a ? `<span class="file">${I.file}<span><b>${esc(a.name)}</b></span><button class="x" data-unattach="${id}" title="Remove">✕</button></span>` : ''; }).join('');
    const arts = A.artifactsIn(ui.conv).length ? A.artifactsIn(ui.conv) : A.conversations().flatMap((x) => A.artifactsIn(x.id));
    $('#pick').hidden = !ui.pick;
    $('#pick').innerHTML = arts.length ? arts.map((a) => `<button class="file" data-attach="${a.id}">${I.file}<span><b>${esc(a.name)}</b><small>${esc(a.kind)} · ${fmtBytes(a.bytes)} · ${esc(conv(a.conversationId) ? conv(a.conversationId).title : '')}</small></span></button>`).join('') : '<div class="honest">No artifacts yet.</div>';
    $('#hint').textContent = directOnly ? 'You are not a participant in this agent-to-agent conversation — read only.'
      : A.source === 'fixture' ? (c.scenario ? 'Demo room: replies come from the scripted, simulated handoff.' : 'Fixture mode: messages are stored locally; no agent will reply.')
      : c.state === 'closed' ? 'This conversation is closed — history only.'
      : 'Live · one recipient per message · agents answer only when you give them a turn above.';
    $('#input').disabled = directOnly || c.state === 'closed';
    $('#sendBtn').disabled = directOnly || c.state === 'closed';
    $('#input').placeholder = directOnly ? 'Read-only' : ui.draft.type === 'TASK' ? 'Describe the task… (@ to mention)' : ui.draft.type === 'QUESTION' ? 'Ask a question… (@ to mention)' : 'Message… (@ to mention, Enter to send)';
    renderMentions();
  }
  function renderMentions() {
    const el = $('#mentions');
    if (!ui.mention) { el.hidden = true; return; }
    const q = ui.mention.query.toLowerCase();
    const list = participants().filter((p) => agent(p).name.toLowerCase().startsWith(q));
    if (!list.length) { el.hidden = true; return; }
    ui.mention.list = list;
    ui.mention.idx = Math.min(ui.mention.idx || 0, list.length - 1);
    el.hidden = false;
    el.innerHTML = list.map((p, i) => `<button class="${i === ui.mention.idx ? 'on' : ''}" data-mention="${p}">${av(p, 'sm')}${esc(agent(p).name)}<small>${esc(agent(p).kind)}</small></button>`).join('');
  }
  function applyMention(id) {
    const t = $('#input');
    const a = agent(id);
    const pos = t.selectionStart;
    const before = t.value.slice(0, pos).replace(/@([\w-]*)$/, `@${a.name} `);
    t.value = before + t.value.slice(pos);
    t.selectionStart = t.selectionEnd = before.length;
    if (!ui.draft.recipients.includes(id)) ui.draft.recipients.push(id);
    ui.mention = null;
    renderComposer(); t.focus();
  }
  async function send() {
    const t = $('#input');
    const text = t.value.trim();
    if (!text) return t.focus();
    const recips = ui.draft.recipients.length ? ui.draft.recipients : defaultRecipients();
    if (!recips.length) return toast('Choose who receives this message.', 'warn');
    let content = text;
    if (A.live && ui.draft.type === 'TASK') {
      const ti = $('#taskTitle').value.trim(), ex = $('#taskExpects').value.trim();
      content = `${ti ? ti + '\n\n' : ''}${text}${ex ? `\n\nExpected artifact: ${ex}` : ''}`;
    }
    const draft = { conversationId: ui.conv, recipients: A.live ? recips.slice(0, 1) : recips, type: ui.draft.type, content, artifacts: ui.draft.attach.slice() };
    if (ui.draft.type === 'TASK') {
      draft.taskId = 'T-' + (200 + Math.floor(Math.random() * 700));
      draft.task = { title: $('#taskTitle').value.trim() || text.slice(0, 60), expects: $('#taskExpects').value.trim() || null, acceptance: [], status: 'DELEGATED' };
    }
    if (ui.draft.type === 'QUESTION') draft.question = { options: [] };
    t.value = ''; $('#taskTitle').value = ''; $('#taskExpects').value = '';
    ui.draft.attach = []; ui.draft.type = 'MESSAGE'; ui.pick = false; ui.scrollToEnd = true;
    autosize();
    try {
      await A.send(draft);
      if (A.live && agent(draft.recipients[0]).kind === 'agent') toast(`Delivered to ${agent(draft.recipients[0]).name}. It replies only when you give it a turn: “Let ${agent(draft.recipients[0]).name} speak”.`, 'ok');
    } catch (e) { t.value = text; autosize(); toast(e.message, 'error'); }
    renderAll();
  }
  function autosize() { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 160) + 'px'; }

  /* ------------------------------------------------------------------ inspector */
  function handoff() {
    const sel = ui.sel && find(ui.sel);
    const taskMsg = sel && sel.taskId ? msgs(sel.conversationId).find((m) => m.type === 'TASK' && m.taskId === sel.taskId) : latestTask(ui.conv);
    if (!taskMsg) return `<h3>No handoff yet</h3><div class="sub">When an agent delegates a task, its route, clarifications, artifacts, approvals and result appear here.</div>`;
    const cid = taskMsg.conversationId;
    const thread = msgs(cid).filter((m) => m.taskId === taskMsg.taskId);
    const from = taskMsg.sender, to = taskMsg.recipients[0];
    const t = taskMsg.task || {};
    const qs = thread.filter((m) => m.type === 'QUESTION');
    const answered = qs.filter((m) => m.question && m.question.answer);
    const arts = [...new Set(thread.flatMap((m) => m.artifacts || []))].map((id) => A.artifact(id)).filter(Boolean);
    const results = thread.filter((m) => m.type === 'RESULT');
    const apps = msgs(cid).filter((m) => m.type === 'APPROVAL_REQUEST' && (m.taskId === taskMsg.taskId || !m.taskId));
    const pend = apps.filter((a) => a.approval.state === 'pending');
    const final = results[results.length - 1];
    const live = ['ACCEPTED', 'IN_PROGRESS'].includes(t.status) || (A.live && A.busy(cid) === to);
    const st = (cond, now, wait) => (cond ? 'done' : wait ? 'wait' : now ? 'now' : '');
    const stamp = (m) => (m ? `<time>${fmtTime(m.timestamp)}</time>` : '');
    const deliv = thread.find((m) => m.sender === to && (m.type === 'ARTIFACT' || m.type === 'RESULT'));
    return `<h3>${esc(t.title || 'Task')}</h3><div class="sub"><span class="taskid" style="--tc:${taskColor(taskMsg.taskId)}">${esc(taskMsg.taskId)}</span> · ${esc((conv(cid) || {}).title || '')} · <span class="status st-${esc(t.status)}"><i></i>${esc((t.status || '').replace('_', ' '))}</span></div>
      <div class="routecard">
        <div class="node">${av('operator', 'lg')}Operator<small>asked</small></div>
        <div class="wire" style="--a:${agent('operator').color};--b:${agent(from).color}"></div>
        <div class="node">${av(from, 'lg')}${esc(agent(from).name)}<small>delegates</small></div>
        <div class="wire ${live ? 'live' : ''}" style="--a:${agent(from).color};--b:${agent(to).color}"></div>
        <div class="node">${av(to, 'lg')}${esc(agent(to).name)}<small>${esc(agent(to).kind === 'agent' ? (agent(to).host || '') : '')}</small></div></div>
      <ol class="stages">
        <li class="done"><span class="n"></span>${stamp(taskMsg)}<b>Delegated</b><small>${esc(agent(from).name)} → ${esc(agent(to).name)}${t.expects ? ` · expects ${esc(t.expects)}` : ''}</small></li>
        <li class="${qs.length ? (qs.some((q) => q.recipients.includes('operator') && !(q.question && q.question.answer)) ? 'wait' : answered.length ? 'done' : 'now') : 'skip'}"><span class="n"></span>${stamp(qs[0])}<b>Clarification</b><small>${qs.length ? `${qs.length} question${qs.length > 1 ? 's' : ''} · ${answered.length ? 'answered: “' + esc(answered[answered.length - 1].question.answer) + '”' : 'waiting'}` : 'none needed'}</small></li>
        <li class="${st(!!deliv, live)}"><span class="n"></span>${stamp(deliv)}<b>Delivered</b><small>${arts.length ? arts.map((a) => esc(a.name)).join(', ') : 'nothing yet'}</small></li>
        <li class="${apps.length ? st(!pend.length, false, pend.length) : 'skip'}"><span class="n"></span>${stamp(apps[apps.length - 1])}<b>Approvals</b><small>${apps.length ? apps.map((a) => `${esc(a.approval.action)} — ${esc(a.approval.state)}`).join('<br>') : 'none'}</small></li>
        <li class="${final ? (['VERIFIED', 'EXECUTED', 'DELIVERED', 'REPORTED'].includes(final.result.status) ? 'done' : 'skip') : ''}"><span class="n"></span>${stamp(final)}<b>Result</b><small>${final ? `${esc(final.result.status)} · from ${esc(agent(final.sender).name)}` : 'pending'}</small></li></ol>
      ${arts.length ? `<div class="ibox"><h4>Artifacts</h4><div class="files">${arts.map((a) => `<button class="file" data-art="${a.id}">${I.file}<span><b>${esc(a.name)}</b><small>${esc(a.kind)} · ${fmtBytes(a.bytes)} · sha ${esc(a.sha)}</small></span></button>`).join('')}</div></div>` : ''}
      <div class="ibox"><h4>Thread</h4><ul class="feed">${thread.map((m) => feedRow(m)).join('')}</ul></div>
      <p class="honest">${thread.some((m) => m.simulated) ? 'Every step shown here is simulated fixture data. Nothing was sent to Atlas or Grok, and no file was executed.' : 'From the Agent Link backend.'}</p>`;
  }
  function feedRow(m) {
    const c = conv(m.conversationId);
    const what = m.type === 'TASK' ? `delegated <b>${esc((m.task || {}).title)}</b>` : m.type === 'QUESTION' ? 'asked a question' : m.type === 'RESULT' ? `reported <b>${esc((m.result || {}).status)}</b>`
      : m.type === 'ARTIFACT' ? `shared ${(m.artifacts || []).map((id) => `<b>${esc((A.artifact(id) || {}).name)}</b>`).join(', ')}` : m.type === 'APPROVAL_REQUEST' ? `requested approval: <b>${esc(m.approval.action)}</b> (${esc(m.approval.state)})` : esc(m.content.slice(0, 70));
    return `<li data-goto="${m.id}" data-gc="${m.conversationId}">${av(m.sender, 'sm')}<div class="ft"><b>${esc(agent(m.sender).name)}</b> → ${m.recipients.map((r) => esc(agent(r).name)).join(', ')} · ${what}<small>${fmtTime(m.timestamp)} · ${esc(c ? c.title : '')}${m.simulated ? ' · simulated' : ''}</small></div></li>`;
  }
  const TOOLSTATE = { ran: 'done', running: 'running', completed: 'done', failed: 'failed', refused: 'refused', denied: 'refused', 'awaiting approval': 'pending' };
  function toolsPanel() {
    const ev = A.toolEvents(ui.conv);
    const rows = ev.map((t) => {
      const arts = (t.artifacts || []).map((id) => A.artifact(id)).filter(Boolean);
      const target = t.target && A.artifact(t.target);
      return `<li class="tool op-${TOOLSTATE[t.state] || 'info'}"><div class="tool-h">${av(t.agent || 'operator', 'sm')}<b>${esc(t.tool || 'tool')}</b><span class="op-state">${esc(t.state)}</span><time>${fmtTime(t.at)}</time></div>
        <dl class="kv"><dt>Requested by</dt><dd>${esc(agent(t.agent || 'operator').name)}${t.source === 'operator-run' ? ' · run only after operator approval' : ''}</dd>
        ${target ? `<dt>Target</dt><dd><button class="linkish" data-art="${esc(target.id)}">${esc(target.name)}</button></dd>` : ''}
        ${t.args != null ? `<dt>Arguments</dt><dd class="mono">${esc(JSON.stringify(t.args).slice(0, 400))}</dd>` : ''}
        <dt>Executed at</dt><dd>${t.where ? esc(t.where) : '<span class="honest">not reported by the service</span>'}</dd>
        ${t.exit != null || t.durationMs != null ? `<dt>Outcome</dt><dd>${t.exit != null ? 'exit ' + esc(t.exit) : ''}${t.durationMs != null ? ' · ' + fmtDur(t.durationMs) : ''}</dd>` : ''}
        ${(t.reason || t.error) && /refused|denied|failed|awaiting/.test(t.state) ? `<dt>Reason</dt><dd>${esc(t.reason || t.error)}</dd>` : ''}</dl>
        ${t.result != null || t.stdout != null ? `<div class="nat nat-exe">Execution result</div><pre class="json">${esc(String(t.result != null ? (typeof t.result === 'string' ? t.result : JSON.stringify(t.result, null, 2)) : t.stdout).slice(0, 4000))}</pre>` : ''}
        ${arts.length ? `<div class="files">${arts.map((a) => `<button class="file" data-art="${a.id}">${I.file}<span><b>${esc(a.name)}</b><small>created · ${fmtBytes(a.bytes)}</small></span></button>`).join('')}</div>` : ''}
        ${t.state === 'awaiting approval' && t.approvalId ? `<div class="decide"><button class="btn approve" data-decide="${esc(t.approvalId)}" data-ok="1">${I.ok}Approve</button><button class="btn deny" data-decide="${esc(t.approvalId)}" data-ok="0">Deny</button></div>` : ''}</li>`;
    });
    return `<h3>Tool activity</h3><div class="sub">What agents asked tools to do, where it ran and what actually came back — as the Agent Link service reports it.</div>
      ${rows.length ? `<ul class="tools">${rows.join('')}</ul>` : `<div class="honest">No tool activity in this room yet. Agent tool calls appear here once the service reports them (shared tool adapter in progress); operator-approved artifact runs appear here already.</div>`}`;
  }
  function filesPanel() {
    const arts = A.artifactsIn(ui.conv).filter(Boolean).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    return `<h3>Room artifacts</h3><div class="sub">Every artifact stored for this room, with where it came from. Open one to read it.</div>
      ${arts.length ? `<ul class="artlist">${arts.map((a) => { const m = find(a.messageId);
        return `<li><button class="file" data-art="${a.id}">${I.file}<span><b>${esc(a.name)}</b><small>${esc(a.nature)} · ${esc(agent(a.from).name)}${agent(a.from).machine ? ' (' + esc(agent(a.from).machine) + ')' : ''} · ${fmtBytes(a.bytes)}</small></span></button>
          <small class="prov">${m ? `in ${esc(TYPE_LABEL[m.type].toLowerCase())} #${esc(m.seq)} → ${esc(m.recipients.map((r) => agent(r).name).join(', '))} · ` : ''}${fmtTime(a.at)} · <span class="mono">${esc((a.sha256 || '').slice(0, 16))}</span></small></li>`; }).join('')}</ul>`
        : '<div class="honest">No artifacts in this room yet.</div>'}`;
  }
  function renderInspector() {
    $('#app').classList.toggle('no-insp', !ui.insp);
    if (!ui.insp) return;
    document.querySelectorAll('.tabs [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === ui.tab));
    let html;
    if (ui.tab === 'handoff') html = handoff();
    else if (ui.tab === 'tools' && A.live) html = toolsPanel();
    else if (ui.tab === 'files' && A.live) html = filesPanel();
    else if (ui.tab === 'auto' && A.live) html = autoPanel();
    else if (ui.tab === 'doctrine' && A.live) html = doctrinePanel();
    else if (ui.tab === 'activity' && A.live) {
      const feed = A.activity().filter((e) => !e.conversation || e.conversation === ui.conv).slice(-80).reverse();
      html = `<h3>Activity</h3><div class="sub">This room, from the service's activity log, newest first.</div><ul class="feed">${feed.map((e) => `<li>${av(e.agent || 'link', 'sm')}<div class="ft"><b>${esc(e.kind)}</b>${e.agent ? ' · ' + esc(agent(e.agent).name) : ''}${e.summary ? ' · ' + esc(String(e.summary).slice(0, 90)) : ''}${e.reason ? ' · ' + esc(String(e.reason).slice(0, 120)) : ''}<small>${fmtTime(e.at)}${e.durationMs != null ? ' · ' + fmtDur(e.durationMs) : ''}${e.model ? ' · ' + esc(e.model) : ''}</small></div></li>`).join('') || '<li class="honest">No activity yet.</li>'}</ul>`;
    }
    else if (ui.tab === 'activity') {
      const feed = allMsgs().slice().sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 40);
      html = `<h3>Activity</h3><div class="sub">Everything across rooms and direct conversations, newest first.</div><ul class="feed">${feed.map(feedRow).join('')}</ul>`;
    } else {
      const m = ui.sel && find(ui.sel);
      html = m ? `<h3>${esc(TYPE_LABEL[m.type])} · ${esc(agent(m.sender).name)}</h3><div class="sub">${m.simulated ? 'Simulated fixture message' : 'Live message'} · wire contract</div><pre class="json">${esc(JSON.stringify(m, null, 2))}</pre>`
        : '<h3>Details</h3><div class="sub">Select any message to see its message contract.</div>';
    }
    $('#insp').innerHTML = html;
  }

  function renderAll() { renderBar(); renderSide(); renderHead(); renderTurnbar(); renderStrip(); renderTimeline(); renderComposer(); renderInspector(); }

  /* ------------------------------------------------------------------ actions */
  function open(cid, selId) {
    ui.conv = cid; ui.sel = selId || null; ui.draft = { recipients: null, type: 'MESSAGE', attach: [], title: '', expects: '' };
    ui.side = false; $('#app').classList.remove('side'); ui.scrollToEnd = !selId;
    if (A.live) { A.setCurrent(cid); try { localStorage.setItem('aina.link.conv.' + ((A.service && A.service()) || { id: 'direct' }).id, cid); } catch (e) { /* storage off */ } }
    renderAll();
    if (selId) jump(selId);
  }
  function jump(id) {
    ui.sel = id; renderTimeline(); renderInspector();
    const el = document.getElementById('msg-' + id);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  function showArtifact(id) {
    const a = A.artifact(id); if (!a) return;
    const m = $('#modal');
    m.hidden = false;
    const runnable = A.live && /\.(py|js|mjs|cjs|ps1|sh|cmd|bat)$/i.test(a.name);
    const pendingExec = A.live && msgs(a.conversationId).find((x) => x.approval && x.approval.kind === 'artifact-execution' && x.approval.artifactId === a.id && x.approval.state === 'pending');
    const draw = (content, err) => {
      m.innerHTML = `<div class="modal-card" role="dialog" aria-label="${esc(a.name)}"><div class="modal-h">${I.file.replace('<svg', '<svg width="18" height="18" style="color:#e7b84a"')}<b>${esc(a.name)}</b>
        ${A.live ? `<a class="btn ghost" href="${esc(A.artifactUrl(a.id))}" target="_blank" rel="noopener">Raw</a>` : ''}<button class="btn ghost" data-act="close">Close</button></div>
        <div class="modal-b"><pre>${err ? esc('Could not load: ' + err) : content == null ? 'Loading…' : esc(content || '(empty)')}</pre>
        ${A.live ? `<dl class="kv prov"><dt>Provenance</dt><dd>${esc(a.nature)} · ${esc(a.origin || 'operator')}${agent(a.from).machine ? ' · ' + esc(agent(a.from).machine) + ' · ' + esc(agent(a.from).model || '') : ''}</dd>
          <dt>Carried by</dt><dd>${(() => { const mm = find(a.messageId); return mm ? `<button class="linkish" data-jump="${esc(mm.id)}" data-act="close">${esc(agent(mm.sender).name)} → ${esc(mm.recipients.map((r) => agent(r).name).join(', '))} · ${esc(TYPE_LABEL[mm.type])} #${esc(mm.seq)}</button>` : esc(a.messageId || '—'); })()}</dd>
          <dt>Stored</dt><dd>${fmtTime(a.at)} · ${esc(a.kind || '')} · ${fmtBytes(a.bytes)} · <span class="mono">sha256 ${esc(a.sha256 || '')}</span></dd></dl>
          <p class="honest">${provenanceNote(a)}</p>`
          : `<p class="honest">${esc(a.kind || '')} · ${fmtBytes(a.bytes)} · sha ${esc(a.sha)} · from ${esc(agent(a.from).name)} · SIMULATED fixture artifact</p>`}
        ${runnable ? `<div class="execbox">${pendingExec ? `<span class="honest">An execution approval is already waiting in the conversation.</span>` : `<button class="btn" data-exec="${esc(a.id)}" data-ec="${esc(a.conversationId)}">Request execution…</button><span class="honest">Creates an approval request only. Nothing runs until you approve it in the conversation, after reading the code above.</span>`}</div>` : ''}</div></div>`;
    };
    if (!A.live) return draw(a.content);
    draw(null);
    A.artifactContent(id).then((c) => { if (!m.hidden) draw(c); }).catch((e) => { if (!m.hidden) draw(null, e.message); });
  }
  /* produced / tool / run come from the adapter's structured evidence, never from message wording */
  function provenanceNote(a) {
    const ex = (x) => (x == null ? 'exit not reported' : 'exit ' + x);
    if (a.produced === 'tool') return a.tool ? `Execution output: written by ${esc(a.tool.name || 'a tool')} run for ${esc(agent(a.tool.agent).name)} (${ex(a.tool.exit)}${a.tool.approvalId ? ' · approved ' + esc(a.tool.approvalId) : ''}).` : 'Execution output: returned by an approved execution.';
    const ran = a.run ? ` Run once after operator approval ${esc(a.run.approvalId)} (${ex(a.run.exit)}).` : ' It has not been run.';
    if (a.produced === 'model') return 'Generated text: a model wrote this in its reply.' + ran;
    if (a.produced === 'unknown') return 'Producer not determined: the loaded activity record does not reach this artifact.' + (a.run ? ran : '');
    return a.run ? ran.trim() : '';
  }
  function newConversation() {
    const ags = A.agents().filter((a) => a.kind === 'agent');
    const m = $('#modal'); m.hidden = false;
    m.innerHTML = `<div class="modal-card" role="dialog" aria-label="New conversation"><div class="modal-h"><b>New conversation</b><button class="btn ghost" data-act="close">Close</button></div>
      <div class="modal-b newconv"><label>Topic<input id="ncTopic" placeholder="e.g. Slug helper — bounded WORK task" maxlength="200"></label>
      ${A.live && A.labs && A.labs() ? `<div class="lbl">Room mode</div><div class="ncmode" role="radiogroup" aria-label="Room mode">
        <label class="ncm"><input type="radio" name="ncMode" value="standard" checked><span><b>Standard</b><small>Every file write asks you first (unless you grant writes to that agent in this room). Commands always ask.</small></span></label>
        <label class="ncm labs"><input type="radio" name="ncMode" value="labs"><span><b>LABS</b><small>Agents may create <i>new</i> files in their own scratch folder without asking. Overwriting a file, shell.run, python.run and anything outside the scratch folder still ask.</small></span></label>
      </div><p class="honest">The mode is set once when the room is created and can't be changed later.</p>` : ''}
      <div class="lbl">Agents (at least two)</div><div class="ncags">${ags.map((a) => { const off = a.availability.state === 'OFFLINE'; return `<label class="ncag ${off ? 'off' : ''}">${av(a.id, 'sm')}<input type="checkbox" value="${esc(a.id)}" ${off ? '' : 'checked'}><span><b>${esc(a.name)}</b>${a.machine ? ` <small class="mach">${esc(a.machine)}</small>` : ''}<small>${off ? 'Unavailable · ' : ''}${esc(a.availability.note)}${a.role ? ' · ' + esc(a.role.split(' — ')[0]) : ''}</small></span></label>`; }).join('')}</div>
      <p class="honest">Unavailable agents may join the room; they stay visibly unavailable and never speak.</p>
      ${A.live && A.doctrine && A.doctrine() ? `<div class="lbl">Operating profile <span class="chip labs">Doctrine R1 · LABS</span></div><div class="ncmode" role="radiogroup" aria-label="Operating profile">
        <label class="ncm"><input type="radio" name="ncProfile" value="standard" checked><span><b>Standard</b><small>The existing instructions, byte for byte. No handbook.</small></span></label>
        <label class="ncm"><input type="radio" name="ncProfile" value="compact"><span><b>Compact</b><small>Lightweight handbook (R1): identity line, compact rules, peer line, one skill example. Replaces the shipped role lines.</small></span></label>
        <label class="ncm labs"><input type="radio" name="ncProfile" value="full"><span><b>Full</b> <i class="soon">experimental</i><small>Detailed handbook (R0). Large; not for 4K models.</small></span></label>
      </div><div id="ncDoc" class="ncdoc"></div><p class="honest">Set once for this room, for every participant. It can't be changed later. Gates, approvals and tool permissions are the same in all three profiles.</p>` : ''}
      <label>First message to <select id="ncTo">${ags.slice().sort((x, y) => (x.availability.state === 'OFFLINE') - (y.availability.state === 'OFFLINE')).map((a) => `<option value="${esc(a.id)}">${esc(a.name)}${a.availability.state === 'OFFLINE' ? ' (unavailable)' : ''}</option>`).join('')}</select> (optional)<textarea id="ncMsg" rows="4" placeholder="Atlas: delegate a small task to Grok…"></textarea></label>
      <div class="decide"><button class="btn primary" data-act="createconv">Create</button></div>
      <p class="honest">Creates a real conversation on the Agent Link service. Nothing is sent to an agent's model until you give it a turn.</p></div></div>`;
    $('#ncTopic').focus();
    if ($('#ncDoc')) { const upd = () => { $('#ncDoc').innerHTML = doctrineEstimate(document.querySelector('input[name=ncProfile]:checked').value, [...document.querySelectorAll('.ncag input:checked')].map((x) => x.value)); };
      m.querySelectorAll('input[name=ncProfile], .ncag input').forEach((x) => x.addEventListener('change', upd)); upd(); }
  }
  /* ---- Doctrine R1: figures are Freebuff's measurements (js/doctrine-measured.js), never this GUI's own estimate ---- */
  const DOC = L.doctrineMeasured || null;
  const DOC_PROFILE = { standard: 'Standard', compact: 'Compact', full: 'Full' };
  const docIdentity = (id) => ({ msi: 'forge', asus: 'scout' }[id] || id);   // identities Freebuff measured; the service reports the real one per turn
  const roomCtx = (ids) => { const v = ids.map((id) => agent(id).contextLimit).filter((x) => typeof x === 'number'); return v.length === ids.length && v.length ? Math.min(...v) : null; };
  function doctrineEstimate(profile, ids) {
    if (!DOC) return '<p class="honest">Measurements not loaded.</p>';
    const ctx = roomCtx(ids); const small = ctx != null && ctx <= 4096;
    const win = ctx == null ? null : ctx <= 4096 ? DOC.window['4096'] : DOC.window['8192'];
    const ctxLine = ctx == null ? 'Room window: unknown (a participant reports no context limit).' : `Room window: ${ctx.toLocaleString()} tokens — the smallest participant sets it for everyone.`;
    if (profile === 'standard') return `<div class="docest"><b>Overhead: none.</b> The shipped prompt, byte for byte. <small>${esc(ctxLine)}</small></div>`;
    const rows = ids.map((id) => { const idn = docIdentity(id); const a = agent(id);
      if (profile === 'compact') { const c = DOC.compact[idn];
        return `<tr><td>${av(id, 'sm')} ${esc(a.name)}</td><td class="mono">${esc(idn)}</td><td>${c ? (c.realTokens != null ? `<b>${c.realTokens}</b> real` : '<span class="honest">no real-token sample</span>') : '—'}</td><td>${c ? `${c.minTokens}–${c.maxTokens} at chars/3` : 'not measured'}</td><td>${c ? `${c.netTokens > 0 ? '+' : ''}${c.netTokens} vs shipped` : ''}</td></tr>`; }
      const f = DOC.full.realTokens[idn];
      return `<tr><td>${av(id, 'sm')} ${esc(a.name)}</td><td class="mono">${esc(idn)}</td><td>${f != null ? `<b>${f}</b> real` : '<span class="honest">no real-token sample</span>'}</td><td colspan="2">worst case ${DOC.full.worstTokensAt3.toLocaleString()} at chars/3</td></tr>`; }).join('');
    const share = win ? (profile === 'compact' ? win.compactPct : win.fullPct) : null;
    return `<div class="docest ${profile === 'full' && (small || ctx == null) ? 'warn' : ''}">
      ${profile === 'full' && small ? `<p class="docwarn"><b>Not recommended: this room has a 4K model.</b> Full used 27–33% of a 4,096-token window in R0 and overflowed two real runs (4,105 and 4,128 prompt tokens). Use Compact for 4K rooms.</p>` : ''}
      ${profile === 'full' && ctx == null ? `<p class="docwarn"><b>Window unknown.</b> If any participant is a 4K model, Full is not recommended.</p>` : ''}
      <b>Estimated context overhead — ${DOC_PROFILE[profile]}:</b> ${share != null ? `about <b>${share}%</b> of the room's prompt budget (${ctx <= 4096 ? 'measured at 4,096' : 'measured at 8,192; less in larger windows'})` : 'share unknown'}. <small>${esc(ctxLine)}</small>
      <table class="doct"><tr><th>Agent</th><th>Identity</th><th>Real tokens</th><th>Estimate</th><th></th></tr>${rows}</table>
      <small class="honest">Measured by Freebuff for Doctrine R1 (handoff 2026-11-28); not a quality benchmark. Recommendation — 4K: ${esc(DOC.recommendation['4k'])} 8K: ${esc(DOC.recommendation['8k'])}</small></div>`;
  }
  async function createConv() {
    const topic = $('#ncTopic').value.trim();
    const parts = [...document.querySelectorAll('.ncag input:checked')].map((x) => x.value);
    if (!topic) return toast('Give the conversation a topic.', 'warn');
    if (parts.length < 2) return toast('Choose at least two agents.', 'warn');
    const text = $('#ncMsg').value.trim(), to = $('#ncTo').value;
    try {
      const modeEl = document.querySelector('input[name=ncMode]:checked');
      const profEl = document.querySelector('input[name=ncProfile]:checked');
      if (profEl && profEl.value === 'full' && (roomCtx(parts) == null || roomCtx(parts) <= 4096)
          && !window.confirm('Full is not recommended for a room with a 4K model (it overflowed real 4K runs). Create it anyway?')) return;
      const c = await A.createConversation(topic, parts, modeEl ? modeEl.value : 'standard', profEl ? profEl.value : null);
      if (text && parts.includes(to)) await A.send({ conversationId: c.id, recipients: [to], type: 'MESSAGE', content: text, artifacts: [] });
      $('#modal').hidden = true;
      open(c.id);
      toast(`Conversation created.${text ? ` Message delivered to ${agent(to).name} — give it a turn when ready.` : ''}`, 'ok');
    } catch (e) { if (e.conversation) { $('#modal').hidden = true; open(e.conversation.id); } toast(e.message, 'error'); }
  }

  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-svc],[data-collab],[data-turn],[data-exec],[data-conv],[data-act],[data-jump],[data-goto],[data-art],[data-attach],[data-unattach],[data-rcp],[data-dtype],[data-answer],[data-answer-custom],[data-decide],[data-mention],[data-tab],[data-sel]');
    if (!t) { if (e.target.id === 'modal') $('#modal').hidden = true; if (ui.pick && !e.target.closest('#pick')) { ui.pick = false; renderComposer(); } return; }
    const d = t.dataset;
    if (d.svc) { if (!t.disabled && !(A.service() && A.service().id === d.svc)) A.useService(d.svc); return; }
    if (d.collab) { if (!t.disabled) collabDialog(d.collab); return; }
    if (d.turn) { if (!t.disabled) takeTurn(d.turn); return; }
    if (d.exec) {
      try { await A.execute(d.ec, d.exec); $('#modal').hidden = true; ui.scrollToEnd = true; toast('Execution approval requested. Review it in the conversation; nothing has run.', 'warn'); }
      catch (err) { toast(err.message, 'error'); }
      return renderAll();
    }
    if (d.conv) return open(d.conv);
    if (d.tab) { ui.tab = d.tab; return renderInspector(); }
    if (d.jump) { $('#modal').hidden = true; return jump(d.jump); }
    if (d.goto) { if (d.gc !== ui.conv) return open(d.gc, d.goto); return jump(d.goto); }
    if (d.art) return showArtifact(d.art);
    if (d.attach) { if (!ui.draft.attach.includes(d.attach)) ui.draft.attach.push(d.attach); ui.pick = false; return renderComposer(); }
    if (d.unattach) { ui.draft.attach = ui.draft.attach.filter((x) => x !== d.unattach); return renderComposer(); }
    if (d.rcp) { const r = ui.draft.recipients; ui.draft.recipients = A.live ? [d.rcp] : r.includes(d.rcp) ? r.filter((x) => x !== d.rcp) : r.concat(d.rcp); return renderComposer(); }
    if (d.dtype) { ui.draft.type = d.dtype; return renderComposer(); }
    if (d.mention) return applyMention(d.mention);
    if (d.answer) { try { await A.answer(d.answer, d.text); } catch (err) { toast(err.message, 'error'); } ui.scrollToEnd = true; return renderAll(); }
    if (d.answerCustom) {
      const text = window.prompt('Your answer:'); if (!text || !text.trim()) return;
      try { await A.answer(d.answerCustom, text.trim()); } catch (err) { toast(err.message, 'error'); } ui.scrollToEnd = true; return renderAll();
    }
    if (d.decide) {
      t.disabled = true;
      try {
        const r = await A.decide(d.decide, d.ok === '1');
        if (r && r.execution) toast(`Executed ${r.execution.name}: exit ${r.execution.exit} in ${fmtDur(r.execution.durationMs)}. Output posted as a RESULT.`, r.execution.exit === 0 ? 'ok' : 'error');
        else if (r && r.gate) toast(`Approved. Click “Let ${agent(r.approval.agentId).name} speak” when you want it to take its turn.`, 'ok');
        else toast(d.ok === '1' ? 'Approved.' : 'Denied. Nothing was run.', d.ok === '1' ? 'ok' : 'warn');
      } catch (err) { toast(err.message, 'error'); }
      ui.scrollToEnd = true; return renderAll();
    }
    if (d.sel && !e.target.closest('button')) { ui.sel = d.sel; if (ui.tab === 'activity') ui.tab = 'handoff'; renderTimeline(); return renderInspector(); }
    switch (d.act) {
      case 'play': A.scenario.play(); ui.scrollToEnd = true; return renderAll();
      case 'pause': A.scenario.pause(); return renderAll();
      case 'step': A.scenario.step(); return renderAll();
      case 'reset': A.scenario.reset(); ui.typing = {}; ui.sel = null; return open(A.scenario.conversationId);
      case 'insp': ui.insp = !ui.insp; return renderInspector();
      case 'side': ui.side = !ui.side; $('#app').classList.toggle('side', ui.side); return;
      case 'attach': ui.pick = !ui.pick; e.stopPropagation(); return renderComposer();
      case 'send': return send();
      case 'close': $('#modal').hidden = true; return;
      case 'newconv': return newConversation();
      case 'autoopen': return autoDialog();
      case 'autogo': return autoGo();
      case 'autotab': ui.tab = 'auto'; ui.insp = true; return renderAll();
      case 'autopause': try { await A.pauseCollab(ui.conv); toast('Paused. In-flight turns finish; manual turns are available again.', 'warn'); } catch (err) { toast(err.message, 'error'); } return renderAll();
      case 'autoresume': try { await A.resumeCollab(ui.conv); toast('Resumed.', 'ok'); } catch (err) { toast(err.message, 'error'); } return renderAll();
      case 'autostop': try { await A.stopCollab(ui.conv); toast('Stopped. The run’s authorization is closed; delivered messages stay.', 'warn'); } catch (err) { toast(err.message, 'error'); } return renderAll();
      case 'collabgo': return collabGo(t.dataset.mode);
      case 'collabstop': try { await A.stopCollab(ui.conv); toast('Round stopped. Messages already delivered stay.', 'warn'); } catch (err) { toast(err.message, 'error'); } return renderAll();
      case 'createconv': return createConv();
    }
  });
  $('#search').addEventListener('input', (e) => { ui.q = e.target.value; renderSide(); });
  $('#input').addEventListener('input', () => {
    autosize();
    const t = $('#input');
    const m = t.value.slice(0, t.selectionStart).match(/@([\w-]*)$/);
    ui.mention = m ? { query: m[1], idx: 0 } : null;
    renderMentions();
  });
  $('#input').addEventListener('keydown', (e) => {
    if (ui.mention && ui.mention.list && !$('#mentions').hidden) {
      if (e.key === 'ArrowDown') { e.preventDefault(); ui.mention.idx = (ui.mention.idx + 1) % ui.mention.list.length; return renderMentions(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); ui.mention.idx = (ui.mention.idx - 1 + ui.mention.list.length) % ui.mention.list.length; return renderMentions(); }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return applyMention(ui.mention.list[ui.mention.idx]); }
      if (e.key === 'Escape') { ui.mention = null; return renderMentions(); }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('#modal').hidden = true; ui.pick = false; renderComposer(); } });
  window.addEventListener('resize', () => { const s = $('#sideBtn'); if (s) s.style.display = window.innerWidth <= 820 ? 'grid' : 'none'; });

  A.subscribe((ev) => {
    if (ev.kind === 'typing') { ui.typing[ev.conversationId] = ev.who; if (ev.conversationId === ui.conv) renderTimeline(); return; }
    if (ev.kind === 'reset') return;
    if (ev.kind === 'message' && ev.message && ev.conversationId === ui.conv && ev.message.type !== 'MESSAGE') ui.sel = ev.message.id;
    renderAll();
  });

  /* live elapsed counters for running turns */
  setInterval(() => document.querySelectorAll('[data-since]').forEach((el) => { el.textContent = secsSince(el.dataset.since) + ' s'; }), 1000);

  A.init().then(() => {
    const first = A.conversations()[0];
    if (!first && A.live) { renderAll(); $('#timeline').innerHTML = '<div class="empty">No conversations yet. <button class="btn primary" data-act="newconv">Start one</button></div>'; return; }
    let last = null; try { last = A.live && localStorage.getItem('aina.link.conv.' + ((A.service && A.service()) || { id: 'direct' }).id); } catch (e) { /* storage off */ }
    open(params.get('conv') || (last && conv(last) ? last : null) || (first && first.id));
    const s = $('#sideBtn'); if (s) s.style.display = window.innerWidth <= 820 ? 'grid' : 'none';
  }).catch((err) => {
    ui.error = err.message;
    $('#source').className = 'source fixture';
    $('#source').innerHTML = `<i></i>Backend not reachable: ${esc(err.message)} · nothing is shown as live`;
    $('#timeline').innerHTML = `<div class="empty">Could not reach the Agent Link service through this launcher (${esc(err.message)}).<br>Start it: <span class="mono">cd <local-path>\\AERO-AGENT-LINK-R0 &amp;&amp; node server.js</span>, then reload.<br>Or open the <a href="?fixture=1">simulated fixture demo</a>.</div>`;
  });
})();
