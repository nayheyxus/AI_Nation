/* AI NATION · Collective R2 — unified workspace, LIVE integration (WORK candidate).
 * Same layout and visual language as the accepted design prototype (COLLECTIVE-R2-DESIGN), but every
 * value on screen comes from Freebuff's backend through window.COLLECTIVE_LIVE. There is no mock data
 * and no local scheduler or store: the page polls, renders, and sends one documented request per
 * operator action. Nothing is approved, retried or started automatically. */
(function () {
  'use strict';
  /* Backends this interface may talk to. The label is the operator's name for each instance; the
     context policy shown beside it is read live from that backend's /health. */
  const BACKENDS = [{ port: 8826, label: 'R2.1', path: '<local-path>\\COLLECTIVE-R2-BACKEND\\src\\agent-link' }, { port: 8827, label: 'R3', path: '<local-path>\\COLLECTIVE-R3-DEMO\\src\\agent-link' },
    /* R4 adds operator assignments and assembly styles to POST …/collaborate (Freebuff's handoff). The
       older backends would silently ignore those fields, so the controls are offered for R4 only. */
    { port: 8828, label: 'R4 — Liberation', path: '<local-path>\\COLLECTIVE-R4-COLLAB\\src\\agent-link', plan: true }];
  const ASSEMBLY = [['creative', 'Creative', 'Combine the contributions into one coherent original work.'], ['summary', 'Summary', 'Synthesize the important information.'], ['verbatim', 'Verbatim', 'Preserve each contribution exactly as written.']];
  const planOk = () => !!(BACKENDS.find((b) => b.port === BE) || {}).plan;
  const P0 = new URLSearchParams(location.search);
  const savedBe = (() => { try { return Number(localStorage.getItem('collective.backend')); } catch (_) { return 0; } })();
  const pickBe = (n) => (BACKENDS.some((b) => b.port === n) ? n : BACKENDS[0].port);
  let BE = pickBe(Number(P0.get('be')) || savedBe);
  let L = window.COLLECTIVE_LIVE.at(BE);
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const P = new URLSearchParams(location.search);
  const st = { view: P.get('view') || 'home', room: P.get('room') || null, tab: P.get('tab') || 'outcome',
    health: null, caps: null, agents: [], fleet: [], convs: [], views: {}, collab: {}, activity: [], pending: [], approvalsAll: [],
    online: null, err: null, inflight: {}, lastTurn: {}, preview: null, draft: null, sheetStep: 0, confirm: null, busy: false, startedAt: Date.now(), seen: new Set(), seenInit: false, lastHtml: '', gen: 0 };

  /* ---------------------------------------------------------------- identity & documented facts */
  const ART = { DESKTOP: 'deer1-96.png', X1: 'orchestrator-96.png', MAC: 'deer3-96.png', 'FAT MAN': 'deer4-96.png', DELL: 'deer4-96.png', MSI: 'forge-96.png', ASUS: 'scout-96.png' };
  const BIG = { MSI: 'forge-192.png', ASUS: 'scout-192.png' };
  const HUE = { DESKTOP: '#e7b84a', X1: '#7fd6ff', MAC: '#b190ff', 'FAT MAN': '#9fb7c9', MSI: '#d9895a', ASUS: '#46c99c' };
  /* Ascension profile capability notes — from the backend handoff (README "Known limitations" and the
     catalog's activation note), not from the API. Shown as documentation, labelled as such. */
  const PROFILE_NOTE = {
    'x1-8b': ['verified', 'Physically verified; emits structured tool calls.'],
    'x1-vale-rapid': ['limited', 'Runs, but its tool calls come back as text, which the backend does not execute: Vale uses no tools on Rapid. Instruction following is weaker (malformed replies recorded).'],
  };
  const profileNote = (id) => PROFILE_NOTE[id] || (id ? ['declared', 'Declared in the catalog and selectable; not yet physically verified.'] : null);
  /* measured from this backend's own activity (handbook-composed chars; first-turn prompt sizes) */
  const DOCTRINE_CHARS = { standard: 0, compact: 770, full: 3250 }, FIRST_TURN_BASE = 3500;

  const agentIds = () => st.agents.filter((a) => a.kind === 'agent').map((a) => a.id);
  const A = (id) => st.agents.find((a) => a.id === id) || null;
  const F = (id) => st.fleet.find((f) => f.agent === id) || null;
  const nm = (id) => (id === 'operator' ? 'You' : id === 'link' ? 'Agent Link' : (A(id) || {}).name || id);
  const role = (a) => String((a && a.role) || '').split(/\s[—-]\s/)[0];
  const ctxK = (n) => (n ? (n >= 1024 ? Math.round(n / 1024) + 'K' : n) : '—');
  const ago = (t) => { const s = Math.round((Date.now() - Date.parse(t)) / 1000); return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago'; };
  const fmtT = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
  function av(id, cls) {
    if (id === 'operator') return `<span class="av op ${cls || ''}">OP</span>`;
    if (id === 'link') return `<span class="av sys ${cls || ''}">LINK</span>`;
    const a = A(id); const f = a && ART[a.machine]; return f ? `<img class="av ${cls || ''}" src="assets/art/${f}" alt="${esc(a.name)}">` : `<span class="av sys ${cls || ''}">${esc((id || '?').slice(0, 2).toUpperCase())}</span>`;
  }
  const ready = (id) => { const f = F(id); const a = A(id); if (f) return { ok: f.readiness === 'ready', detail: f.detail || f.readiness }; return { ok: !!(a && a.available), detail: a ? a.unavailableReason || 'readiness not reported' : 'unknown' }; };
  function profile(id) {
    const a = A(id) || {}; const ap = a.activeProfile || (F(id) || {}).activeProfile || null;
    return { label: ap && ap.displayName ? ap.displayName : a.model || '—', wire: a.wire || a.model, ctx: Number(a.contextLimit) || null, maxTokens: Number(a.maxTokens) || null, profileId: ap ? ap.profileId : null, discovered: !!ap, checkedAt: ap && ap.checkedAt };
  }
  function roomWindow(ids) { const c = ids.map((i) => profile(i).ctx).filter(Boolean); return c.length ? Math.min(...c) : null; }
  /* Context policy: R3 reports it (health.limits.contextPolicy, room settings/context); a backend that
     reports none (R2.1) builds every turn for the room's shared window, as it always has. */
  const backendPolicy = () => ((st.health && st.health.limits && st.health.limits.contextPolicy) === 'per-agent' ? 'per-agent' : 'shared');
  const roomPolicy = (v) => (v && v.context && v.context.policy) || (v && v.settings && v.settings.contextPolicy) || backendPolicy();
  /* Effective budget of one speaker: the backend's own report when the room has one, otherwise the
     backend's promptBudget() formula for the window the policy says that turn is built for. */
  function effective(id, ids, v) {
    const row = v && v.context && (v.context.participants || []).find((x) => x.agent === id);
    if (row) return { ctx: row.contextLimit, chars: row.promptChars, out: row.outputTokens, source: row.contextSource, reported: true };
    const policy = v ? roomPolicy(v) : backendPolicy();
    const own = profile(id).ctx; const ctx = policy === 'per-agent' ? own || (st.health && st.health.limits.sharedContextTokens) || 4096 : roomWindow(ids) || 4096;
    const pb = promptBudget(id, ctx); return { ctx, chars: pb.chars, out: pb.out, source: policy === 'per-agent' ? (own ? 'agent-context' : 'shared-fallback') : 'shared', reported: false };
  }
  function promptBudget(id, ctx) {   // the backend's promptBudget() formula (lib/turn.js), for display only
    const lim = (st.caps && st.caps.limits) || (st.health && st.health.limits) || {}; const p = profile(id);
    const over = lim.promptOverheadTokens || 128, cpt = lim.charsPerToken || 3, req = p.maxTokens || 600;
    const out = Math.min(req, Math.max(128, ctx - 256 - over)); const tok = Math.max(256, ctx - out - over);
    return { chars: Math.min(lim.maxPromptChars || 26000, tok * cpt), out };
  }

  /* ---------------------------------------------------------------- room interpretation (structured fields only) */
  function interpret(conv, view, collab) {
    const msgs = (view && view.messages) || []; const ids = new Set(agentIds());
    const act = st.activity.filter((x) => x.conversation === conv.id);
    const turnByMsg = {}; act.filter((x) => x.kind === 'turn').forEach((t) => (t.messages || []).forEach((m) => { turnByMsg[m.id] = t; }));
    const run = collab || (conv.autoCollab ? { mode: 'auto', status: conv.autoCollab.closedAt ? conv.autoCollab.status : 'unknown', coordinator: conv.autoCollab.coordinator, endedAt: conv.autoCollab.closedAt, fromMeta: true } : null);
    const ends = act.filter((x) => x.kind === 'collab-end'); const lastEnd = ends[ends.length - 1] || null;
    const runStart = act.filter((x) => x.kind === 'collab-start').map((x) => x.at).pop() || (conv.autoCollab && conv.autoCollab.at) || null;
    const coordId = (collab && collab.coordinator) || (conv.autoCollab && conv.autoCollab.coordinator) || null;
    const allToOp = msgs.filter((m) => m.recipient === 'operator' && ids.has(m.sender) && (m.artifacts || []).length);
    /* In an autonomous run only the coordinator's own message or an explicit ARTIFACT is a final deliverable;
       a worker section sent to the operator (R4 assignment path) is material for the assembly. */
    const toOp = conv.autoCollab || collab ? allToOp.filter((m) => m.sender === coordId || m.type === 'ARTIFACT') : allToOp;
    const ended = run && ['done', 'stopped', 'budget-exhausted', 'interrupted', 'error', 'failed'].includes(run.status);
    const endAt = run && (run.endedAt || (lastEnd && lastEnd.at));
    const runDeliverables = (collab && collab.deliverables) || (lastEnd && lastEnd.deliverables) || [];
    const lastDel = toOp[toOp.length - 1] || null;
    /* Is the published file the run's own deliverable? Match against the run record, which lists message ids
       (live state) or artifact ids (collab-end activity, e.g. after a backend restart). */
    const delKeys = new Set(runDeliverables.flatMap((d) => (typeof d === 'string' ? [d] : [d.messageId, ...((d.artifacts || []).map((a) => a.id || a))]).filter(Boolean)));
    const inRun = (m) => delKeys.has(m.id) || (m.artifacts || []).some((a) => delKeys.has(a.id));
    const runDel = [...toOp].reverse().find(inRun) || null;          // the run's own (latest) deliverable message
    const byRun = !!(lastDel && runDel && lastDel.id === runDel.id);
    /* The run's plan: operator assignments (R4) from the live state, else the collab-assignments record plus the
       operator TASKs it posted to those workers right after the objective. */
    const opTasks = msgs.filter((m) => m.sender === 'operator' && m.type === 'TASK' && runStart && m.at >= runStart.slice(0, 19));
    const asgRec = act.filter((x) => x.kind === 'collab-assignments').pop() || null;
    const asgAgents = (collab && collab.assignments && collab.assignments.length ? collab.assignments.map((a) => a.agent) : asgRec ? asgRec.assignments || [] : []);
    const asgMsgs = []; if (asgAgents.length && opTasks.length) { for (const m of opTasks.slice(1)) { if (asgAgents.includes(m.recipient) && !asgMsgs.some((x) => x.recipient === m.recipient) && Date.parse(m.at) - Date.parse(opTasks[0].at) < 10000) asgMsgs.push(m); } }
    const assignments = asgAgents.map((agent) => { const live = collab && (collab.assignments || []).find((a) => a.agent === agent); const msg = asgMsgs.find((m) => m.recipient === agent); return { agent, task: live ? live.task : msg ? msg.content : '', seq: msg ? msg.seq : null }; });
    const assemblyStyle = (collab && collab.assemblyStyle) || (asgRec && asgRec.assemblyStyle) || null;
    /* operator help = an operator TASK after the objective that is not one of the run's own assignments */
    const helped = lastDel && opTasks.slice(1).filter((m) => !asgMsgs.includes(m)).some((m) => m.seq < lastDel.seq);
    /* contributions: the run's own list, else worker messages carrying files during the run */
    const runEndSeq = endAt ? Math.max(0, ...msgs.filter((m) => m.at <= endAt).map((m) => m.seq)) : Infinity;
    const contributions = collab && collab.contributions ? collab.contributions.map((c) => ({ agent: c.agent, seq: c.seq, artifacts: c.artifacts || [] }))
      : run && run.mode === 'auto' ? msgs.filter((m) => runStart && m.at >= runStart.slice(0, 19) && m.seq <= runEndSeq && ids.has(m.sender) && m.sender !== coordId && (m.artifacts || []).length).map((m) => ({ agent: m.sender, seq: m.seq, artifacts: m.artifacts })) : [];
    const contributedBy = new Set(contributions.map((c) => c.agent));
    const outstanding = assignments.filter((a) => !contributedBy.has(a.agent)).map((a) => a.agent);
    const assemblyTurns = act.filter((x) => (x.kind === 'collab-turn-start' || x.kind === 'collab-turn') && x.phase === 'assemble');
    const retries = act.filter((x) => x.kind === 'collab-retry' || x.kind === 'collab-claim-unverified');
    const assisted = !!(lastDel && run && run.mode === 'auto' && !byRun && ((endAt && lastDel.at > endAt) || helped));
    const pending = st.pending.filter((p) => p.conversation === conv.id);
    const errors = act.filter((x) => ['collab-turn-error', 'turn-error', 'turn-refused', 'collab-turn-timeout', 'turn-interrupted'].includes(x.kind));
    const malformed = act.filter((x) => x.kind === 'turn' && x.malformed);
    const markers = Object.values(conv.turns || {});
    const inflight = st.inflight[conv.id] || null;
    let operation = run ? (run.mode === 'auto' ? 'autonomous' : 'collaborative') : 'manual';
    /* sentences: run · project · operator */
    let runLine, projLine, youLine;
    if (!run) runLine = ['neutral', inflight ? `Manual room · ${nm(inflight.agent)} is taking a turn` : markers.length ? `Manual room · a turn is running (${markers.map((m) => nm(m.agent)).join(', ')})` : 'Manual room · you choose who speaks next'];
    else if (run.status === 'running') runLine = ['good', run.mode === 'auto' ? `Autonomous run · phase ${run.phase || '—'} · ${run.runTurns != null ? run.runTurns : '?'}/${run.runTurnsBudget || '?'} run turns` : `${run.mode} round running`];
    else if (run.status === 'paused') runLine = ['warn', 'Run paused · no new turn starts until you resume'];
    else if (run.status === 'unknown') runLine = ['neutral', 'Autonomous run authorized; its state is not reported by the backend'];
    else runLine = ['neutral', `Run ended · ${run.status}${endAt ? ' at ' + fmtT(endAt) : ''}${(collab && collab.note) || (lastEnd && lastEnd.note) ? ' · ' + ((collab && collab.note) || lastEnd.note) : ''}`];
    if (run && run.mode === 'auto') {
      if (run.status === 'running' || run.status === 'paused') projLine = ['neutral', lastDel ? `Deliverable published: ${lastDel.artifacts[0].name} — run still open` : 'In progress — no deliverable yet'];
      else if (lastDel && byRun) projLine = ['good', `Deliverable published by the run: ${lastDel.artifacts.map((a) => a.name).join(', ')} — review it to judge whether the task succeeded`];
      else if (runDel && assisted) projLine = ['warn', `The run published ${runDel.artifacts.map((a) => a.name).join(', ')} (#${runDel.seq}); a later ${lastDel.artifacts.map((a) => a.name).join(', ')} (#${lastDel.seq}) was produced with operator assistance`];
      else if (lastDel && assisted) projLine = ['warn', `Deliverable produced with operator assistance: ${lastDel.artifacts.map((a) => a.name).join(', ')} — the run itself ended without one`];
      else if (lastDel) projLine = ['neutral', `File delivered to you: ${lastDel.artifacts.map((a) => a.name).join(', ')} — not recorded as the run's deliverable`];
      else if (run.status === 'failed' || run.status === 'error') projLine = ['bad', `Failed: ${(collab && collab.error) || 'see diagnostics'}`];
      else projLine = ['bad', `Incomplete — the run ended without a deliverable${(lastEnd && lastEnd.skipped && lastEnd.skipped.length) ? ': ' + lastEnd.skipped[0].reason : ''}`];
    } else projLine = ['neutral', toOp.length ? `${toOp.reduce((n, m) => n + m.artifacts.length, 0)} file(s) delivered to you · no project deliverable expected` : 'No deliverable expected in this room'];
    if (pending.length) youLine = ['warn', `${pending.length} approval${pending.length > 1 ? 's' : ''} waiting for you — nothing runs until you decide`];
    else if (run && run.mode === 'auto' && ended && !lastDel) youLine = ['warn', 'Operator assistance required — review the room and decide the next step'];
    else if (conv.state !== 'open') youLine = ['neutral', 'Room closed'];
    else youLine = ['neutral', 'Nothing needs you'];
    return { msgs, act, turnByMsg, run, collab, lastEnd, toOp, lastDel, runDel, assisted, byRun, coordId, assignments, assemblyStyle, contributions, outstanding, assemblyTurns, retries, pending, errors, malformed, markers, inflight, operation, runLine, projLine, youLine, ended };
  }
  const attentionCount = () => st.pending.length + st.convs.filter((c) => { const v = st.views[c.id]; if (!v) return false; const r = interpret(c, v, st.collab[c.id]); return !r.pending.length && r.youLine[1].startsWith('Operator assistance'); }).length;

  /* ---------------------------------------------------------------- polling */
  async function refreshGlobal() {
    const C = L, gen = st.gen;
    try {
      const [h, convs, ap] = await Promise.all([C.health(), C.conversations(), C.approvals()]);
      if (gen !== st.gen) return;
      st.health = h; st.convs = (convs.conversations || []).sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
      st.approvalsAll = ap.approvals || []; st.pending = st.approvalsAll.filter((a) => a.decision === 'pending');
      st.online = true; st.err = null;
    } catch (e) { if (gen === st.gen) { st.online = false; st.err = e.message; } }
  }
  async function refreshFleet() { const C = L, gen = st.gen; try { const [ag, fl] = await Promise.all([C.agents(), C.fleet()]); if (gen !== st.gen) return; st.agents = ag.agents || []; st.fleet = fl.fleet || []; } catch (e) { if (gen === st.gen) st.err = e.message; } }
  async function refreshRooms(ids) {
    const C = L, gen = st.gen;
    await Promise.all(ids.map(async (id) => {
      try { const v = await C.conversation(id); if (gen === st.gen) st.views[id] = v; } catch (e) { /* shown as missing */ }
      try { const c = await C.collaboration(id); if (gen === st.gen) st.collab[id] = c.collaboration || null; } catch (e) { if (gen === st.gen) st.collab[id] = null; }
    }));
  }
  async function refreshActivity() { const C = L, gen = st.gen; try { const a = (await C.activity(2000)).activity || []; if (gen === st.gen) st.activity = a; } catch (e) { /* keep last */ } }
  function switchBackend(port) {
    port = pickBe(port); if (port === BE) return;
    BE = port; L = window.COLLECTIVE_LIVE.at(BE); st.gen += 1;
    Object.assign(st, { health: null, caps: null, agents: [], fleet: [], convs: [], views: {}, collab: {}, activity: [], pending: [], approvalsAll: [], online: null, err: null,
      view: st.view === 'fleet' ? 'fleet' : 'home', room: null, preview: null, draft: null, confirm: null, autoForm: null, autoObj: '', lastHtml: '', seen: new Set(), seenInit: false });
    $('#sheet').classList.remove('on');
    try { localStorage.setItem('collective.backend', String(BE)); } catch (_) {}
    const u = new URL(location.href); u.searchParams.set('be', String(BE)); u.searchParams.delete('room'); u.searchParams.delete('view'); history.replaceState(null, '', u);
    render(); tick(true);
  }
  /* An action may only target a room the current backend listed. Rooms of another backend are never
     in st.convs (it is cleared on every switch), so a stale id cannot be sent to the wrong store. */
  const owned = (convId) => st.convs.some((c) => c.id === convId);
  let ticking = false;
  async function tick(full) {
    if (ticking) return; ticking = true; const gen = st.gen;
    try {
      await refreshGlobal();
      if (full || !st.agents.length) await refreshFleet();
      if (st.online) {
        const ids = st.view === 'room' && st.room ? [st.room] : st.convs.slice(0, 12).map((c) => c.id);
        await Promise.all([refreshRooms(ids), refreshActivity()]);
        if (!st.caps) try { const c = (await L.capabilities()).capabilities; if (gen === st.gen) st.caps = c; } catch (_) {}
      }
    } finally { ticking = false; render(); if (gen !== st.gen) tick(true); }
  }
  setInterval(() => tick(false), 4000);
  setInterval(() => refreshFleet().then(render), 20000);
  setInterval(() => { document.querySelectorAll('[data-since]').forEach((e) => { e.textContent = Math.round((Date.now() - Number(e.dataset.since)) / 1000) + ' s'; }); }, 1000);
  function toast(t, kind) { const e = $('#toast'); e.innerHTML = t; e.className = 'toast on ' + (kind || ''); clearTimeout(toast.t); toast.t = setTimeout(() => (e.className = 'toast'), 6500); }

  /* ---------------------------------------------------------------- top bar */
  function top() {
    const n = attentionCount(); const h = st.health;
    $('#top').innerHTML = `<div class="brand"><img src="assets/brand/app-128.png" alt=""><b>AI NATION</b><span>Collective</span></div>
      <div class="nav">${[['home', 'Projects'], ['fleet', 'Intelligences']].map(([v, l]) => `<button data-view="${v}" class="${st.view === v || (v === 'home' && st.view === 'room') ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="nav besel" title="Each backend has its own rooms, approvals and artifacts">${BACKENDS.map((b) => `<button data-be="${b.port}" class="${b.port === BE ? 'on' : ''}">${b.label} · ${b.port}</button>`).join('')}</div>
      <div class="spacer"></div>
      <button class="attn ${n ? '' : 'none'}" data-act="attn"><i></i>${n ? `${n} need${n === 1 ? 's' : ''} you` : 'Nothing needs you'}</button>
      ${st.online ? `<span class="live" title="${esc(h.instance && h.instance.dataDir)}"><i></i>LIVE · 127.0.0.1:${BE} · ${esc(h.version)} · pid ${esc(h.pid)} · ${backendPolicy() === 'per-agent' ? 'PER-AGENT CONTEXT' : 'SHARED CONTEXT'}</span>` : `<span class="live off"><i></i>${st.online === false ? 'BACKEND NOT ANSWERING' : 'CONNECTING…'}</span>`}`;
  }

  /* ---------------------------------------------------------------- home */
  function crewMini(id) {
    const a = A(id); const p = profile(id); const r = ready(id); const n = profileNote(p.profileId);
    return `<div class="mini ${r.ok ? '' : 'off'}" style="--glow:${HUE[a.machine] || '#fff'}55"><img src="assets/art/${ART[a.machine] || 'deer4-96.png'}" alt=""><div class="n">${esc(a.name)}</div><div class="r">${esc(role(a))} · ${esc(a.machine)}</div>
      <div class="m" title="${esc(p.wire)}">${esc(p.label)} · ${ctxK(p.ctx)}</div>${n && n[0] === 'limited' ? '<div class="m" style="color:var(--amber)">limited profile</div>' : ''}
      <div class="st"><span class="dot ${r.ok ? 'ready' : 'unavailable'}"></span>${r.ok ? 'ready' : esc(String(r.detail).slice(0, 60))}</div></div>`;
  }
  function home() {
    if (st.online === false) return offline();
    const rooms = st.convs;
    const needs = st.pending.map((p) => ({ p, conv: st.convs.find((c) => c.id === p.conversation) }));
    const assist = rooms.map((c) => ({ c, r: st.views[c.id] && interpret(c, st.views[c.id], st.collab[c.id]) })).filter((x) => x.r && !x.r.pending.length && x.r.youLine[1].startsWith('Operator assistance'));
    return `<div class="home"><div class="glass"><div class="pad">
      <div class="hero"><h1>The Collective</h1><p>Six local intelligences on six machines, live from the selected Collective backend. Open a project, choose who works on it and how, and follow who is doing what until something usable is delivered.</p>
        <div class="row"><button class="btn cu" data-act="new">+ New project</button><span class="muted small">Readiness and models are probed by the backend · ${st.fleet.length ? 'updated every 20 s' : 'loading…'}</span></div></div>
      <div class="constellation">${agentIds().map(crewMini).join('') || '<div class="muted">Loading intelligences…</div>'}</div>
      <h2 class="sec">Projects <span class="muted small" style="letter-spacing:0;text-transform:none">${rooms.length} room${rooms.length === 1 ? '' : 's'} in this backend's store</span></h2>
      <div class="rooms">${rooms.map((c) => { const v = st.views[c.id]; const r = v ? interpret(c, v, st.collab[c.id]) : null;
        return `<button class="roomcard" data-open="${c.id}"><div class="stack">${c.participants.map((p) => av(p)).join('')}</div>
          <div><div class="t">${esc(c.topic)}</div><div class="s">${r ? `<span class="${r.runLine[0]}">${esc(r.runLine[1])}</span> · <span class="${r.projLine[0]}">${esc(r.projLine[1])}</span>` : 'loading…'}</div>
            <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">${opChip(r ? r.operation : 'manual', r && r.run)}${c.mode === 'labs' ? '<span class="chip labs">LABS</span>' : '<span class="chip">STANDARD</span>'}<span class="chip">DOCTRINE ${esc(doctrineOf(c).toUpperCase())}</span><span class="chip">${c.counters.messages} MSG · ${c.counters.turns} TURNS</span>${c.state !== 'open' ? '<span class="chip">CLOSED</span>' : ''}<span class="chip mono" style="text-transform:none">${esc(c.id)}</span></div></div>
          <div class="right">${r && r.pending.length ? `<span class="need"><i></i>${r.pending.length} approval${r.pending.length > 1 ? 's' : ''}</span>` : ''}${r && r.lastDel && r.operation === 'autonomous' ? `<span class="chip ${r.byRun ? 'mint' : 'cu'}">${r.byRun ? 'DELIVERABLE · BY RUN' : r.assisted ? 'DELIVERABLE · ASSISTED' : 'FILE TO YOU'}</span>` : ''}${r && r.projLine[0] === 'bad' ? '<span class="chip rose">INCOMPLETE</span>' : ''}<span class="muted small">${esc(ago(c.updated))}</span></div></button>`; }).join('') || '<div class="muted">No rooms yet.</div>'}</div>
    </div></div>
    <div class="glass side"><div class="pad">
      <h2 class="sec">Needs you</h2>
      ${needs.map(({ p, conv }) => `<div class="item"><div style="display:flex;gap:8px;align-items:center">${av(p.agentId, 's')}<b>${esc(nm(p.agentId))}</b><span class="chip">${esc(p.kind)}</span></div><div class="small" style="margin:4px 0 6px;color:var(--text-2)">${esc(p.subject)} · <span class="muted">${esc(conv ? conv.topic : p.conversation)}</span></div><button class="btn sm" data-open="${p.conversation}" data-tab="approvals">Review exact request</button></div>`).join('')}
      ${assist.map(({ c, r }) => `<div class="item"><div class="small" style="color:#ffe2a6">Operator assistance required</div><div class="small" style="margin:4px 0 6px;color:var(--text-2)">${esc(c.topic)} · ${esc(r.projLine[1])}</div><button class="btn sm" data-open="${c.id}">Open room</button></div>`).join('')}
      ${!needs.length && !assist.length ? '<div class="muted small">Nothing is waiting for you.</div>' : ''}
      <h2 class="sec" style="margin-top:22px">This backend</h2>
      ${st.health ? `<div class="svc"><b>${BE}</b><div><div>${esc((BACKENDS.find((b) => b.port === BE) || {}).label)} · ${esc(st.health.version)} · ${backendPolicy()} context</div><div class="muted small">${esc(st.health.conversations)} rooms · ${esc(st.health.messages)} messages · ${esc(st.health.pendingApprovals)} pending approvals · started ${esc(fmtT(st.health.startedAt))}</div></div></div>` : ''}
      ${st.caps ? `<div class="svc"><b>caps</b><div class="muted small">operation: ${esc((st.caps.autonomy.modes || []).join(' · '))} · doctrine: ${esc((st.caps.doctrine.profiles || []).join(' · '))} · tools: ${esc((st.caps.tools.available || []).join(' · '))} · discovery: ${esc((st.caps.discovery.enabledFor || []).join(', ') || 'none')}</div></div>` : ''}
      <p class="muted small" style="margin-top:10px">Everything shown is read from the backend on 127.0.0.1:${BE} through this page's own origin; the other backend's rooms and approvals are not mixed in. This interface has no store and no scheduler of its own.</p>
    </div></div></div>`;
  }
  const doctrineOf = (c) => (c.handbook === 'compact' ? 'compact' : c.handbook === true ? 'full' : 'standard');
  const opChip = (op, run) => op === 'autonomous' ? '<span class="chip ice">AUTONOMOUS</span>' : op === 'collaborative' ? `<span class="chip ice">${esc(((run && run.mode) || 'round').toUpperCase())} ROUND</span>` : '<span class="chip">MANUAL</span>';
  function offline() {
    return `<div class="glass" style="height:100%;display:grid;place-items:center"><div style="max-width:620px;text-align:center"><h1 style="font:600 26px var(--ui)">The ${esc((BACKENDS.find((b) => b.port === BE) || {}).label)} backend on ${BE} is not answering</h1>
      <p class="muted">This page shows only live data, so there is nothing to display. Start the backend with <span class="mono">node server.js</span> in <span class="mono">${esc((BACKENDS.find((b) => b.port === BE) || {}).path || '')}</span> — this interface does not start or restart it.</p><p class="small" style="color:#ffd0d6">${esc(st.err || '')}</p></div></div>`;
  }

  /* ---------------------------------------------------------------- project room */
  function room() {
    const c = st.convs.find((x) => x.id === st.room); const v = st.views[st.room];
    if (!c) return `<div class="glass" style="height:100%;display:grid;place-items:center"><div class="muted">${st.online ? 'Room not found in the backend store.' : 'Waiting for the backend…'}</div></div>`;
    if (!v) return `<div class="glass" style="height:100%;display:grid;place-items:center"><div class="muted">Loading ${esc(c.topic)}…</div></div>`;
    const r = interpret(v.conversation || c, v, st.collab[c.id]); const conv = v.conversation || c;
    return `<div class="room">
      <div class="glass"><div class="rhead"><div class="back"><button data-view="home">‹ Projects</button></div><h1 style="font-size:16px">Crew</h1><div class="obj">Who is doing what · ${roomPolicy(v) === 'per-agent' ? '<span title="Each turn is built for the speaking agent’s own verified window; one shared transcript and artifact store">per-agent context</span>' : `shared window ${ctxK((v.context && v.context.sharedContextTokens) || roomWindow(conv.participants))}`}</div></div>
        <div class="crew">${conv.participants.map((id) => member(conv, v, r, id)).join('')}</div></div>
      <div class="glass">
        <div class="rhead"><h1>${esc(conv.topic)} ${opChip(r.operation, r.run)}${conv.mode === 'labs' ? '<span class="chip labs">LABS</span>' : '<span class="chip">STANDARD</span>'}<span class="chip">DOCTRINE ${esc(doctrineOf(conv).toUpperCase())}</span>${r.assemblyStyle ? `<span class="chip cu" title="assembly style recorded by the run">ASSEMBLY ${esc(r.assemblyStyle.toUpperCase())}</span>` : ''}<span class="chip mono" style="text-transform:none">${esc(conv.id)}</span></h1>
          ${r.run && r.run.objective ? `<div class="obj">${esc(r.run.objective)}</div>` : ''}
          <div class="statusline"><span class="k">Run</span><span class="${r.runLine[0]}">${esc(r.runLine[1])}</span><span class="k">Project</span><span class="${r.projLine[0]}">${esc(r.projLine[1])}</span><span class="k">You</span><span class="${r.youLine[0]}">${esc(r.youLine[1])}${r.pending.length ? ` · <button class="btn sm ok" data-tab="approvals">Review</button>` : ''}</span></div></div>
        <div class="controls">${controls(conv, v, r)}</div>
        ${st.lastTurn[conv.id] ? turnBanner(st.lastTurn[conv.id]) : ''}
        <div class="mapbar">${map(conv, r)}</div>
        <div class="story" id="story">${story(conv, v, r)}</div>
        ${composer(conv, r)}
      </div>
      <div class="glass">
        <div class="tabs">${[['outcome', 'Outcome'], ['files', 'Files', (v.artifacts || []).length], ['approvals', 'Approvals', r.pending.length], ['diag', 'Diagnostics']].map(([k, l, n]) => `<button data-tab="${k}" class="${st.tab === k ? 'on' : ''}">${l}${n ? `<span class="n" ${k === 'files' ? 'style="background:rgba(255,255,255,.1);color:var(--text-2)"' : ''}>${n}</span>` : ''}</button>`).join('')}</div>
        <div class="tabbody">${tab(conv, v, r)}</div></div></div>`;
  }
  function member(conv, v, r, id) {
    const a = A(id); if (!a) return '';
    const p = profile(id); const rd = ready(id); const note = profileNote(p.profileId); const coord = r.run && r.run.coordinator === id;
    const runLive = r.collab && (r.collab.status === 'running' || r.collab.status === 'paused');   // a finished run's leftover queue is not scheduled work
    const running = runLive && (r.collab.running || []).find((x) => x.agent === id);
    const queued = runLive && (r.collab.queued || []).filter((x) => x.agent === id);
    const pend = r.pending.find((x) => x.agentId === id);
    const mine = r.inflight && r.inflight.agent === id; const marker = r.markers.find((m) => m.agent === id);
    const lastTurn = r.act.filter((x) => x.kind === 'turn' && x.agent === id).pop();
    const used = v.budget && v.budget.perAgent && v.budget.perAgent[id];
    let now;
    if (pend) now = `<span class="dot" style="background:var(--amber)"></span><span><b>Waiting for you</b> · ${esc(pend.subject)}</span>`;
    else if (running) now = `<span class="dot busy"></span><span><b>Taking a turn</b> · ${esc(running.reason || '')}${running.progress ? ' · ' + esc(running.progress.phase === 'reasoning' ? 'thinking' : 'writing') : ''} · <span class="mono" data-since="${Date.parse(running.startedAt) || Date.now()}">…</span></span>`;
    else if (mine || marker) now = `<span class="dot busy"></span><span><b>Taking a turn</b> · <span class="mono" data-since="${mine ? mine.startedAt : Date.parse(marker.startedAt || marker.at) || Date.now()}">0 s</span></span>`;
    else if (queued && queued.length) now = `<span class="dot" style="background:var(--ice)"></span><span><b>Scheduled</b> · ${esc(queued[0].reason)}</span>`;
    else if (!rd.ok) now = `<span class="dot unavailable"></span><span>Unavailable · ${esc(String(rd.detail).slice(0, 120))}</span>`;
    else if (lastTurn) now = `<span class="dot ${lastTurn.malformed ? '' : 'ready'}" ${lastTurn.malformed ? 'style="background:var(--rose)"' : ''}></span><span>${lastTurn.malformed ? '<b>Last reply malformed</b> · ' + esc(lastTurn.malformedReason || '') : '<b>Last turn</b> · ' + esc(lastTurn.parse) + (lastTurn.toolSteps ? ` · ${lastTurn.toolSteps} tool step(s)` : '')} · ${esc(ago(lastTurn.at))}</span>`;
    else now = `<span class="dot" style="background:var(--text-3)"></span><span class="muted">${coord ? 'Coordinator · no turn yet' : 'No turn yet in this room'}</span>`;
    return `<div class="member ${running || mine || marker ? 'active' : ''} ${pend ? 'waiting' : ''}"><div class="hd">${av(id, 'l')}<div><div class="nm">${esc(a.name)}</div><div class="rl">${esc(role(a))}${coord ? ' · coordinator' : ''}</div></div></div>
      <div class="prof"><span class="chip ${p.discovered ? 'ice' : ''}" title="wire ${esc(p.wire)}">${esc(p.label)}</span><span class="chip">${esc(a.machine)}</span>${(() => { const e = effective(id, conv.participants, v); const pol = roomPolicy(v);
        return pol === 'per-agent' ? `<span class="chip ice" title="${esc(e.source)} · prompt budget ${e.chars.toLocaleString()} chars${e.reported ? ' (reported by the backend)' : ''}">${ctxK(e.ctx)} own ctx</span><span class="chip" title="reply reserve">reply ${e.out}</span>`
          : `<span class="chip" title="${esc(e.source)} · prompt budget ${e.chars.toLocaleString()} chars">${ctxK(e.ctx)} shared${p.ctx && p.ctx !== e.ctx ? ` · own ${ctxK(p.ctx)}` : ''}</span><span class="chip" title="reply reserve">reply ${e.out}</span>`; })()}${p.discovered ? '<span class="chip ice" title="Active profile read from the engine by the backend">DISCOVERED</span>' : ''}${note && note[0] === 'limited' ? `<span class="chip rose" title="${esc(note[1])}">LIMITED: NO TOOLS</span>` : ''}</div>
      <div class="now">${now}</div><div class="turns">${used ? `${used.used}/${used.max} turns used` : ''}${lastTurn ? ` · last on ${esc((lastTurn.modelProfile && lastTurn.modelProfile.displayName) || lastTurn.model)} · ${esc(lastTurn.doctrine || 'standard')} doctrine` : ''}</div></div>`;
  }
  function controls(conv, v, r) {
    if (conv.state !== 'open') return '<span class="muted small">Room closed — turns are refused (409).</span>';
    const live = r.collab && (r.collab.status === 'running' || r.collab.status === 'paused');
    if (live) {
      const auto = r.collab.mode === 'auto';
      return `${auto ? `<button class="btn" data-act="pause" ${r.collab.status === 'running' ? '' : 'disabled'}>Pause</button><button class="btn" data-act="resume" ${r.collab.status === 'paused' ? '' : 'disabled'}>Resume</button>` : ''}<button class="btn" data-act="stop">Stop</button>
        <span class="why">${auto ? 'Pause keeps the run’s authorization; Stop ends it. Manual turns are refused while a run is active.' : 'A collaborative round offers Stop only.'}</span>`;
    }
    const busy = !!(r.inflight || r.markers.length);
    const autoOk = st.caps && st.caps.autonomy && st.caps.autonomy.configured && st.caps.autonomy.configured.enabled;
    return `<span class="muted small">Next turn</span>${conv.participants.map((id) => { const rd = ready(id); const a = A(id); return `<button class="btn sm" data-act="turn" data-agent="${id}" ${busy || !rd.ok ? `disabled title="${esc(busy ? 'a turn is already running in this room' : rd.detail)}"` : ''}>${esc(a ? a.name : id)} speaks</button>`; }).join('')}
      ${busy && r.inflight ? '<button class="btn sm" data-act="cancelturn">Cancel turn</button>' : ''}
      <span class="why">One turn per request · up to ${esc(((st.health && st.health.limits) || {}).turnTimeoutMs / 1000 || 300)} s · budgets enforced by the backend</span>
      <span style="flex:1"></span>
      <button class="btn sm" data-act="round" data-mode="intro" ${busy ? 'disabled' : ''}>Start introductions</button><button class="btn sm" data-act="round" data-mode="peer" ${busy ? 'disabled' : ''}>Start peer round</button>
      ${conv.mode === 'labs' && autoOk ? `<button class="btn sm cu" data-act="autoform" ${busy ? 'disabled' : ''}>${r.run && r.run.mode === 'auto' ? 'New autonomous run…' : 'Autonomous run…'}</button>` : ''}
      ${st.autoForm === conv.id ? `<div class="autoform"><div class="muted small">A new run is a new authorization. The objective is sent exactly as written (12–1600 characters).</div><textarea class="field" data-f2="obj" maxlength="1600" placeholder="Objective">${esc(st.autoObj || '')}</textarea>${st.autoObj ? '<div class="muted small">Prefilled from this room’s existing objective — edit it if needed. Nothing starts until you press Start run.</div>' : ''}
        <div style="display:flex;gap:8px;align-items:center"><span class="muted small">Coordinator</span><select class="field sel" data-f2="coord">${conv.participants.map((p) => `<option value="${p}" ${p === st.autoCoord ? 'selected' : ''}>${esc(nm(p))}</option>`).join('')}</select></div>${planEditor('auto', conv.participants, st.autoCoord || conv.participants[0], st.autoPlan || newPlan())}
        ${(() => { const pr = planProblems(st.autoPlan, conv.participants, st.autoCoord || conv.participants[0]); return pr.length ? `<div class="problems small" style="color:#ffd0d6">${pr.map((x) => '• ' + esc(x)).join('<br>')}</div>` : ''; })()}
        <div style="display:flex;gap:8px;align-items:center"><button class="btn sm cu" data-act="autostart">Start run</button><button class="btn sm" data-act="autocancel">Cancel</button><span class="muted small">Start run is the authorization; nothing is sent before it.</span></div></div>` : ''}`;
  }
  function turnBanner(t) {
    const cls = t.status === 'ok' ? 'mint' : t.status === 'awaiting-approval' ? 'labs' : t.status === 'running' ? 'ice' : 'rose';
    return `<div class="turnres"><span class="chip ${cls}">${esc(t.http ? 'HTTP ' + t.http : '')} ${esc(t.status.toUpperCase())}</span><span>${esc(nm(t.agent))} · ${esc(t.text)}</span>${t.status === 'running' ? `<span class="mono" data-since="${t.startedAt}">0 s</span>` : `<button class="btn sm" data-act="dismiss">Dismiss</button>`}</div>`;
  }
  function map(conv, r) {
    const crew = conv.participants; const coord = r.run && r.run.coordinator;
    const pos = { operator: [7, 50] };
    if (coord) { pos[coord] = [34, 50]; const w = crew.filter((c) => c !== coord); w.forEach((c, i) => { pos[c] = w.length > 3 ? [56 + i * (38 / (w.length - 1)), i % 2 ? 74 : 26] : [80, w.length === 1 ? 50 : 14 + i * (72 / Math.max(1, w.length - 1))]; }); }
    else crew.forEach((c, i) => { pos[c] = [40 + i * (48 / Math.max(1, crew.length - 1))]; pos[c][1] = crew.length > 3 ? (i % 2 ? 26 : 74) : 50; });
    const used = new Map(); r.msgs.forEach((m) => { if (pos[m.sender] && pos[m.recipient] && m.sender !== 'link') used.set(m.sender + '>' + m.recipient, m.type); });
    const last = [...r.msgs].reverse().find((m) => pos[m.sender] && pos[m.recipient] && m.sender !== 'link');
    const col = (ty) => (ty === 'TASK' ? '#6fd8ff' : ty === 'RESULT' || ty === 'ARTIFACT' ? '#38dcaa' : '#8592a6');
    const lines = [...used.entries()].map(([k, ty]) => { const [f, t] = k.split('>'); const a = pos[f], b = pos[t]; const hot = last && last.sender === f && last.recipient === t;
      return `<line x1="${a[0]}%" y1="${a[1]}%" x2="${b[0]}%" y2="${b[1]}%" stroke="${col(ty)}" stroke-opacity="${hot ? .95 : .35}" stroke-width="${hot ? 2.4 : 1.4}" ${hot ? 'stroke-dasharray="6 5"><animate attributeName="stroke-dashoffset" from="22" to="0" dur=".8s" repeatCount="indefinite"/></line' : '/'}>`; }).join('');
    const busy = (id) => (r.collab && r.collab.status === 'running' && (r.collab.running || []).some((x) => x.agent === id)) || (r.inflight && r.inflight.agent === id) || r.markers.some((m) => m.agent === id);
    const node = (id) => { const p = pos[id]; const a = A(id); const cls = busy(id) ? 'hot' : r.pending.find((x) => x.agentId === id) ? 'wait' : '';
      return `<div class="node ${cls}" style="left:${p[0]}%;top:${p[1]}%">${id === 'operator' ? '<span class="av op">OP</span>' : `<img src="assets/art/${ART[a && a.machine] || 'deer4-96.png'}" alt="">`}${esc(nm(id))}${id === coord ? ' · lead' : ''}</div>`; };
    return `<div class="map"><svg preserveAspectRatio="none">${lines}</svg>${node('operator')}${crew.map(node).join('')}</div>`;
  }
  function nature(m) {
    if (m.sender === 'link' && m.type === 'APPROVAL_REQUEST') return ['req', 'Requested action'];
    if (m.via === 'operator-approved' || /:tools$/.test(m.via || '') || (m.sender === 'link' && m.type === 'RESULT')) return ['exe', 'Execution result'];
    if (m.type === 'TASK') return ['del', m.sender === 'operator' ? 'Your request' : 'Delegation'];
    if (/:raw$/.test(m.via || '')) return ['bad', 'Malformed reply · raw text'];
    if (m.sender === 'operator') return ['gen', 'Your message'];
    if (m.sender === 'link') return ['gen', 'Harness notice'];
    return ['gen', 'Generated text'];
  }
  function story(conv, v, r) {
    if (!r.msgs.length) return `<div class="empty">No messages yet.<br><span class="small">Send a message to the crew below, then give a turn to one intelligence.</span></div>`;
    const apprById = Object.fromEntries(st.approvalsAll.map((a) => [a.id, a]));
    const show = r.msgs.slice(-160);
    return (r.msgs.length > show.length ? `<div class="sysline"><span>${r.msgs.length - show.length} earlier messages not shown</span><span class="ln"></span></div>` : '') + show.map((m) => {
      const [nk, nl] = nature(m); const t = r.turnByMsg[m.id];
      const aid = (String(m.content).match(/apr_[a-z0-9]+/) || [])[0]; const ap = m.type === 'APPROVAL_REQUEST' && aid ? apprById[aid] : null;
      const files = (m.artifacts || []).map((f) => `<button class="file" data-file="${esc(f.id)}">▤ ${esc(f.name)} <small>${f.bytes} B · ${esc(f.kind || '')}</small></button>`).join('');
      const cls = nk === 'del' ? 'task' : m.type === 'ARTIFACT' && m.recipient === 'operator' ? 'deliver' : m.type === 'RESULT' ? 'result' : nk === 'bad' ? 'raw' : nk === 'req' ? 'reqb' : '';
      const isDel = r.operation === 'autonomous' && ((r.lastDel && m.id === r.lastDel.id) || (r.runDel && m.id === r.runDel.id));
      const delByRun = r.runDel && m.id === r.runDel.id;
      const long = String(m.content).length > 900;
      const fresh = !st.seen.has(m.id); st.seen.add(m.id);
      return `<div class="ev ${fresh && st.seenInit ? 'fresh' : ''}">${av(m.sender)}<div><div class="who"><b>${esc(nm(m.sender))}</b><span class="arrow">→</span>${av(m.recipient, 's')}<b>${esc(nm(m.recipient))}</b><span class="chip">${esc(m.type)}</span><span class="nature ${nk}">${esc(nl)}</span>${isDel ? `<span class="chip ${delByRun ? 'mint' : 'cu'}">${delByRun ? 'DELIVERABLE · BY RUN' : r.assisted ? 'DELIVERABLE · OPERATOR-ASSISTED' : 'FILE TO YOU'}</span>` : ''}<span class="muted small">#${m.seq} · ${esc(fmtT(m.at))}${t ? ` · ${esc((t.modelProfile && t.modelProfile.displayName) || t.model)} · ${esc(t.doctrine || 'standard')} doctrine${t.contextTokens ? ` · ${ctxK(t.contextTokens)} ${t.contextPolicy === 'per-agent' ? 'own' : 'shared'} ctx` : ''}` : ''}</span></div>
        <div class="bubble ${cls}">${long ? `<details><summary>${esc(String(m.content).slice(0, 420))}…</summary>${esc(m.content)}</details>` : esc(m.content)}${ap ? `<div class="args">${esc(ap.tool || ap.kind)} ${esc(JSON.stringify(ap.args || {}))}</div><div class="small" style="margin-top:6px">${ap.decision === 'pending' ? '<button class="btn sm ok" data-tab="approvals">Review</button> <span class="muted">pending — nothing has run</span>' : `<span class="muted">Decision: <b>${esc(ap.decision)}</b>${ap.note ? ' · ' + esc(ap.note) : ''}</span>`}</div>` : ''}${files}</div></div></div>`;
    }).join('');
  }
  function composer(conv, r) {
    if (conv.state !== 'open') return '';
    const to = st.composeTo && conv.participants.includes(st.composeTo) ? st.composeTo : conv.participants[0];
    return `<div class="composer"><span class="muted small">To</span><select class="field sel" data-f2="to">${conv.participants.map((p) => `<option value="${p}" ${p === to ? 'selected' : ''}>${esc(nm(p))}</option>`).join('')}</select>
      <select class="field sel" data-f2="type"><option value="TASK" ${st.composeType !== 'MESSAGE' ? 'selected' : ''}>TASK</option><option value="MESSAGE" ${st.composeType === 'MESSAGE' ? 'selected' : ''}>MESSAGE</option></select>
      <input class="box field" data-f2="text" placeholder="Message the crew — it is posted to the room; the agent answers when it takes a turn" value="${esc(st.composeText || '')}"><button class="btn cu" data-act="send">Send</button></div>`;
  }
  function tab(conv, v, r) {
    if (st.tab === 'files') {
      const arts = v.artifacts || []; const pv = st.preview;
      const toolWritten = (a) => r.act.some((x) => x.kind === 'tool-call' && x.tool === 'fs.write' && x.args && x.args.path === a.name && (x.agent && ('agent:' + x.agent) === a.origin));
      return `<h2 class="sec">Shared files</h2>${arts.map((f) => `<button class="art" data-file="${esc(f.id)}"><span class="ic">${esc(String(f.name).split('.').pop().toUpperCase().slice(0, 4))}</span><div><div class="mono">${esc(f.name)}</div><div class="muted small">${f.bytes} B · ${esc(f.origin)} · ${toolWritten(f) ? 'written by fs.write' : 'published with a message'} · ${esc(fmtT(f.at))}</div></div>${av(String(f.origin).replace('agent:', ''), 's')}</button>`).join('') || '<div class="muted small">No files in this room.</div>'}
        ${pv && pv.conv === conv.id ? `<div class="artview"><h2 class="sec" style="margin-top:14px">${esc(pv.name)}</h2><div class="muted small mono">${esc(pv.id)} · sha256 ${esc((pv.sha256 || '').slice(0, 16))}… · ${esc(pv.type || '')}</div>${pv.error ? `<div class="note">${esc(pv.error)}</div>` : pv.text == null ? '<div class="muted small">Loading…</div>' : `<pre>${esc(pv.text.slice(0, 16384))}</pre>`}<div style="margin-top:8px"><a class="btn sm cu" href="${L.artifactUrl(pv.id)}" download="${esc(pv.name)}">Download</a></div></div>` : ''}`;
    }
    if (st.tab === 'approvals') {
      const list = st.approvalsAll.filter((a) => a.conversation === conv.id).slice().reverse();
      return `<h2 class="sec">Approvals in this room</h2><p class="muted small" style="margin-top:-4px">Each approval covers exactly the call shown, once. Nothing is approved automatically.</p>${list.map((a) => { let d = {}; try { d = JSON.parse(a.detail || '{}'); } catch (_) {}
        const conf = st.confirm && st.confirm.id === a.id;
        return `<div class="appr ${a.decision !== 'pending' ? 'done' : ''}"><div style="display:flex;gap:8px;align-items:center">${av(a.agentId, 's')}<b>${esc(nm(a.agentId))}</b><span class="chip">${esc(a.kind)}</span>${a.tool ? `<span class="chip">${esc(a.tool)}</span>` : ''}<span class="muted small">${esc(fmtT(a.at))}</span></div>
          <div class="small" style="margin-top:6px">${esc(a.subject)}</div>
          <div class="args">${a.tool ? esc(a.tool) + ' ' : ''}${esc(JSON.stringify(a.args || {}, null, 1))}${d.workspace ? '<br>workspace ' + esc(d.workspace) : ''}${a.argsHash ? '<br>argsHash ' + esc(a.argsHash.slice(0, 16)) + '…' : ''}${d.reason ? '<br>' + esc(d.reason) : ''}</div>
          <div class="acts">${a.decision !== 'pending' ? `<span class="muted small">Decision: <b>${esc(a.decision)}</b>${a.decidedAt ? ' at ' + esc(fmtT(a.decidedAt)) : ''}${a.note ? ' · ' + esc(a.note) : ''}</span>`
            : conf ? `<span class="small" style="color:#ffe2a6">${st.confirm.decision === 'approve' ? 'Run exactly this call once?' : 'Deny this call?'}</span><button class="btn sm ${st.confirm.decision === 'approve' ? 'ok' : ''}" data-confirm="${a.id}">Confirm ${esc(st.confirm.decision)}</button><button class="btn sm" data-act="unconfirm">Back</button>`
            : `<button class="btn ok sm" data-ask="approve" data-id="${a.id}">Approve…</button><button class="btn sm" data-ask="deny" data-id="${a.id}">Deny…</button><span class="muted small">Write grants are never added from here</span>`}</div></div>`; }).join('') || '<div class="muted small">No approval requests in this room.</div>'}`;
    }
    if (st.tab === 'diag') {
      const b = v.budget || {}; const win = roomWindow(conv.participants);
      return `<h2 class="sec">Diagnostics <span class="muted small" style="text-transform:none;letter-spacing:0">secondary</span></h2>
        ${b.turns ? meter('Conversation turns', b.turns.used, b.turns.max) : ''}${b.messages ? meter('Messages', b.messages.used, b.messages.max) : ''}
        ${r.collab && r.collab.mode === 'auto' ? meter('Run turns', r.collab.runTurns || 0, r.collab.runTurnsBudget || 10) : ''}
        <h2 class="sec">Context per speaker · ${roomPolicy(v) === 'per-agent' ? 'per-agent policy' : 'shared policy'}</h2><table class="auth"><tr><th>Agent</th><th>Window</th><th>Source</th><th>Reply</th><th>Prompt budget</th></tr>${conv.participants.map((id) => { const e = effective(id, conv.participants, v); return `<tr><td>${esc(nm(id))}</td><td class="mono">${ctxK(e.ctx)}</td><td class="mono small">${esc(e.source)}</td><td class="mono">${e.out}</td><td class="mono">${e.chars.toLocaleString()}</td></tr>`; }).join('')}</table>
        <div class="muted small" style="margin:6px 0 12px">${v.context ? `Reported by the backend (room <span class="mono">context</span>). ${esc(v.context.transcript || '')}. Smallest participant ${esc(nm(v.context.smallest && v.context.smallest.agent))} ${ctxK(v.context.smallest && v.context.smallest.contextLimit)}${roomPolicy(v) === 'per-agent' ? ' — it no longer limits the others' : ' — it sets everyone’s window'}.` : `This backend reports no per-agent context: every turn uses the room window ${ctxK(win)}, the smallest participant. Computed with the backend's promptBudget() formula.`}</div>
        ${(() => { const pg = r.act.filter((x) => x.kind === 'artifact-read-continued'); const names = Object.fromEntries((v.artifacts || []).map((a) => [a.id, a.name]));
          return pg.length ? `<h2 class="sec">Artifact paging</h2>${pg.slice(-10).map((x) => `<div class="small" style="margin-bottom:4px">${esc(fmtT(x.at))} · ${esc(nm(x.agent))} continued <span class="mono">${esc(names[x.artifact] || x.artifact)}</span> from offset ${esc(x.offset)}${x.step != null ? ` (step ${esc(x.step)})` : ''}</div>`).join('')}` : (v.context ? '<div class="muted small" style="margin-bottom:10px">Artifact paging: no continued reads in this room.</div>' : ''); })()}
        ${r.errors.length ? `<h2 class="sec">Refused or failed turns</h2>${r.errors.slice(-6).map((e) => `<div class="small" style="color:#ffd0d6;margin-bottom:6px">${esc(fmtT(e.at))} · ${esc(nm(e.agent))} · ${esc(e.reason || e.error || e.kind)}</div>`).join('')}` : ''}
        ${r.malformed.length ? `<h2 class="sec">Malformed replies</h2><div class="small muted">${r.malformed.length} turn(s): ${esc([...new Set(r.malformed.map((x) => nm(x.agent)))].join(', '))} — reply was not the protocol envelope; recorded, never counted as a result.</div>` : ''}
        <h2 class="sec" style="margin-top:12px">Activity <span class="muted small" style="text-transform:none;letter-spacing:0">latest 40</span></h2><div class="log">${r.act.slice(-40).reverse().map((x) => `<div>${esc(fmtT(x.at))} ${esc(x.kind)} ${esc(x.agent || '')} ${esc(x.tool || x.status || x.phase || '')}</div>`).join('')}</div>
        ${conv.state === 'open' ? `<div style="margin-top:14px">${st.confirm && st.confirm.id === 'close:' + conv.id ? `<span class="small" style="color:#ffe2a6">Close this room? Turns will then be refused.</span> <button class="btn sm" data-act="closeconfirm">Close room</button> <button class="btn sm" data-act="unconfirm">Back</button>` : '<button class="btn sm" data-act="closeask">Close room…</button>'}</div>` : ''}`;
    }
    /* outcome */
    const d = r.lastDel; const co = r.collab;
    return `${d ? `<div class="deliv ${r.assisted ? 'assist' : ''} ${r.operation !== 'autonomous' ? 'none' : ''}"><h2 class="sec" style="color:${r.assisted ? 'var(--copper-2)' : r.operation === 'autonomous' ? 'var(--mint)' : 'var(--text-2)'}">${r.operation === 'autonomous' ? (r.byRun ? 'Deliverable · published by the run' : r.assisted ? 'Deliverable · produced with operator assistance' : 'File delivered to you') : 'Latest file delivered to you'}</h2>
        ${d.artifacts.map((f) => `<div class="mono">${esc(f.name)} <span class="muted">${f.bytes} B · ${esc(f.id)}</span></div>`).join('')}<div class="small" style="margin-top:6px;color:var(--text-2)">${esc(String(d.content).slice(0, 400))}</div>
        <div class="muted small" style="margin-top:6px">from ${esc(nm(d.sender))} · message #${d.seq} · ${esc(fmtT(d.at))}${r.assisted ? (r.runDel ? ` · after the run’s own deliverable (#${r.runDel.seq})` : ' · after the autonomous run had ended without a deliverable') : ''}</div>
        <div style="margin-top:10px;display:flex;gap:8px"><a class="btn sm cu" href="${L.artifactUrl(d.artifacts[0].id)}" download="${esc(d.artifacts[0].name)}">Download</a><button class="btn sm" data-file="${esc(d.artifacts[0].id)}">Open in Files</button></div></div>`
      : `<div class="deliv none"><h2 class="sec">Project</h2><div class="small ${r.projLine[0]}">${esc(r.projLine[1])}</div></div>`}
      ${planPanel(conv, v, r)}
      <h2 class="sec">Status</h2><ul class="checklist">
        <li><span class="cb ${r.ended ? 'on' : ''}">${r.ended ? '✓' : ''}</span><span>Run ended${r.run ? ` · ${esc(r.run.status)}` : ' · no automatic run in this room'}</span></li>
        <li><span class="cb ${d ? 'on' : ''}">${d ? '✓' : ''}</span><span>Deliverable produced${d ? (r.byRun ? ' · published by the run' : r.runDel && r.assisted ? ` · run published #${r.runDel.seq}; latest #${d.seq} with operator assistance` : r.assisted ? ' · with operator assistance' : ' · not the run’s recorded deliverable') : ''}</span></li>
        <li><span class="cb"></span><span>Task success · <span class="muted">not judged by the backend — read the deliverable against the objective</span></span></li>
        <li><span class="cb ${r.youLine[1].startsWith('Operator assistance') ? 'warn' : ''}">${r.youLine[1].startsWith('Operator assistance') ? '!' : ''}</span><span>Operator assistance required</span></li>
        <li><span class="cb ${r.pending.length ? 'warn' : ''}">${r.pending.length ? '!' : ''}</span><span>Awaiting approval${r.pending.length ? ` · ${r.pending.length}` : ''}</span></li>
        <li><span class="cb ${r.projLine[0] === 'bad' || r.errors.length ? 'bad' : ''}">${r.projLine[0] === 'bad' || r.errors.length ? '×' : ''}</span><span>Failed or incomplete${r.errors.length ? ` · ${r.errors.length} refused/failed turn(s)` : ''}</span></li></ul>
      ${co && co.mode === 'auto' && (co.contributions || []).length ? `<h2 class="sec" style="margin-top:16px">Contributions in this run</h2>${co.contributions.map((x) => `<div class="art">${av(x.agent, 's')}<div><b>${esc(nm(x.agent))}</b> <span class="muted small">${esc(x.type || '')}</span><div class="muted small">${esc((x.artifacts || []).map((a) => a.name).join(', ') || 'no file')}</div></div><span></span></div>`).join('')}` : ''}
      ${r.lastEnd && r.lastEnd.skipped && r.lastEnd.skipped.length ? `<h2 class="sec" style="margin-top:16px">Skipped in the last run</h2>${r.lastEnd.skipped.map((s) => `<div class="small" style="color:#ffd0d6;margin-bottom:6px">${esc(nm(s.agent))} · ${esc(s.reason)}</div>`).join('')}` : ''}`;
  }
  /* Assigned responsibilities, contributions, outstanding workers and the coordinator's assembly — only
     from what the run recorded (live state, collab-* activity, messages). */
  function planPanel(conv, v, r) {
    if (!r.run || r.run.mode !== 'auto') return '';
    const lastSkip = (agent) => ((r.collab && r.collab.skipped) || (r.lastEnd && r.lastEnd.skipped) || []).filter((x) => x.agent === agent).pop();
    const retried = (agent) => r.retries.filter((x) => x.agent === agent).length;
    const pend = (agent) => r.pending.find((x) => x.agentId === agent);
    const running = (agent) => r.collab && r.collab.status === 'running' && (r.collab.running || []).some((x) => x.agent === agent);
    const live = r.collab && (r.collab.status === 'running' || r.collab.status === 'paused');
    const row = (a) => { const cs = r.contributions.filter((c) => c.agent === a.agent); const files = [...new Map(cs.flatMap((c) => c.artifacts).map((f) => [f.id || f.name, f])).values()];
      const sk = lastSkip(a.agent); const pa = pend(a.agent);
      const state = files.length ? `<span class="dec run">CONTRIBUTED</span> ${files.map((f) => `<button class="file" data-file="${esc(f.id)}" style="margin:4px 4px 0 0">▤ ${esc(f.name)}</button>`).join('')}`
        : running(a.agent) ? '<span class="dec ask">WORKING</span>' : `<span class="dec ${live ? 'ask' : 'deny'}">${live ? 'OUTSTANDING' : 'NOT RECEIVED'}</span>`;
      const extra = [retried(a.agent) ? `${retried(a.agent)} bounded retr${retried(a.agent) > 1 ? 'ies' : 'y'}` : '', pa ? `waiting for your approval: ${esc(pa.subject)}` : sk && !files.length ? esc(sk.reason) : sk ? `also: ${esc(sk.reason)}` : ''].filter(Boolean).join(' · ');
      return `<div class="art" style="align-items:start">${av(a.agent, 's')}<div><b>${esc(nm(a.agent))}</b>${a.seq ? ` <span class="muted small">TASK #${a.seq}</span>` : ''}<div class="small" style="color:var(--text-2);margin:2px 0 4px">${esc(String(a.task || '(task text not available)').slice(0, 240))}${String(a.task || '').length > 240 ? '…' : ''}</div>${state}${extra ? `<div class="muted small" style="margin-top:4px">${extra}</div>` : ''}</div><span></span></div>`; };
    const asm = r.assemblyTurns; const asmStart = asm.filter((x) => x.kind === 'collab-turn-start'); const asmDone = asm.filter((x) => x.kind === 'collab-turn');
    const asmLine = r.runDel ? `<span class="dec run">ASSEMBLED</span> ${esc(r.runDel.artifacts.map((f) => f.name).join(', '))} · message #${r.runDel.seq}`
      : live && r.collab.phase === 'assemble' ? '<span class="dec ask">ASSEMBLING</span>' : live ? '<span class="muted small">waits until the assigned work has drained, then assembles once</span>'
      : asmStart.length ? `<span class="dec deny">NO DELIVERABLE</span> ${esc((r.collab && r.collab.note) || (r.lastEnd && r.lastEnd.note) || 'the assembly turn produced no deliverable artifact')}` : '<span class="dec deny">NOT REACHED</span>';
    return `<h2 class="sec" style="margin-top:4px">Plan ${r.assignments.length ? `· ${r.assignments.length} assignment${r.assignments.length > 1 ? 's' : ''}` : ''}${r.assemblyStyle ? ` · ${esc(r.assemblyStyle)} assembly` : ''}</h2>
      ${r.assignments.length ? `<div class="muted small" style="margin:-4px 0 8px">${r.contributions.length ? `${new Set(r.contributions.map((c) => c.agent)).size} of ${r.assignments.length} assigned workers contributed` : 'No contribution yet'}${r.outstanding.length ? ` · outstanding: ${r.outstanding.map((x) => esc(nm(x))).join(', ')}` : ''}</div>${r.assignments.map(row).join('')}`
        : `<div class="muted small" style="margin-bottom:8px">${r.coordId ? `${esc(nm(r.coordId))} decided the assignments` : 'The coordinator decided the assignments'} (no operator plan recorded).${r.contributions.length ? ` ${new Set(r.contributions.map((c) => c.agent)).size} worker(s) contributed: ${[...new Set(r.contributions.map((c) => nm(c.agent)))].map(esc).join(', ')}.` : ''}</div>`}
      <div class="art" style="align-items:start">${av(r.coordId, 's')}<div><b>${esc(nm(r.coordId))}</b> <span class="muted small">coordinator · assembly${asmStart.length ? ` · ${asmStart.length} assembly turn${asmStart.length > 1 ? 's' : ''}` : ''}</span><div style="margin-top:4px">${asmLine}</div></div><span></span></div>`;
  }
  const meter = (l, v, n) => `<div class="meter"><div class="lab"><span>${l}</span><span class="mono">${v}/${n}</span></div><div class="tr"><i style="width:${Math.min(100, 100 * v / (n || 1))}%"></i></div></div>`;

  /* ---------------------------------------------------------------- fleet */
  function fleet() {
    if (st.online === false) return offline();
    return `<div class="glass fleet"><div class="hero" style="margin-bottom:16px"><h1>Intelligences</h1><p>Live from the backend: identity, machine, the model each engine reports serving, its context, readiness and tool authority.</p></div>
      <div class="fgrid">${agentIds().map((id) => { const a = A(id); const f = F(id) || {}; const p = profile(id); const rd = ready(id); const note = profileNote(p.profileId);
        return `<div class="fcard" style="--glow:${HUE[a.machine] || '#fff'}55"><img src="assets/art/${BIG[a.machine] || ART[a.machine] || 'deer4-96.png'}" alt=""><div><div class="n">${esc(a.name)}</div><div class="muted small" style="text-transform:uppercase;letter-spacing:.1em">${esc(role(a))}</div>
          <dl><dt>Machine</dt><dd>${esc(a.machine)}${f.hardware ? ` <span class="muted small">· ${esc(String(f.hardware).slice(0, 90))}</span>` : ''}</dd><dt>Model</dt><dd>${esc(p.label)} <span class="muted mono small">${esc(p.wire)}</span></dd><dt>Context</dt><dd>${ctxK(p.ctx)}${f.ctx && f.ctx !== p.ctx ? ` <span class="muted small">(engine n_ctx ${esc(f.ctx)})</span>` : ''} · reply reserve ${esc(p.maxTokens || '—')}<br><span class="muted small">${backendPolicy() === 'per-agent' ? 'Per-agent policy: its turns use this full window in every room.' : 'Shared policy: in a room, its turns use the smallest participant’s window.'}</span></dd>
            <dt>Readiness</dt><dd><span class="dot ${rd.ok ? 'ready' : 'unavailable'}"></span> ${esc(String(rd.detail).slice(0, 160))}</dd><dt>Tools</dt><dd class="mono small">${(a.tools || []).map(esc).join(' · ')} <span class="muted">(${esc(a.authority || '')})</span></dd></dl>
          ${p.discovered ? `<div class="small" style="margin-top:8px"><span class="chip ice">ASCENSION · DISCOVERED</span> <span class="muted">${esc(p.profileId)} · checked ${esc(fmtT(p.checkedAt))}</span></div>` : ''}
          ${note ? `<div class="small" style="margin-top:6px;color:${note[0] === 'limited' ? '#ffd0d6' : note[0] === 'verified' ? 'var(--mint)' : 'var(--text-3)'}">${esc(note[1])} <span class="muted">(backend handoff notes)</span></div>` : ''}
          ${f.stateNote ? `<details class="small muted" style="margin-top:6px"><summary>Operator note</summary>${esc(f.stateNote)}</details>` : ''}</div></div>`; }).join('')}</div></div>`;
  }

  /* ---------------------------------------------------------------- new project */
  const STEPS = ['Project', 'Intelligences', 'Operation', 'Room access', 'Doctrine', 'Authority', 'Review'];
  const newPlan = () => ({ mode: 'assign', tasks: {}, style: 'creative', instructions: '' });
  const newDraft = () => ({ title: '', objective: '', crew: [], operation: 'manual', round: 'intro', coordinator: '', labs: false, doctrine: 'compact', fullOk: false, firstTo: '', plan: newPlan() });
  /* ---- the run plan (R4): explicit worker assignments or coordinator-decided, plus assembly style */
  const workersOf = (crew, coord) => crew.filter((c) => c !== coord);
  function planProblems(plan, crew, coord) {
    if (!planOk() || !plan) return [];
    const p = []; const w = workersOf(crew, coord); const filled = w.filter((a) => (plan.tasks[a] || '').trim());
    if (plan.mode === 'assign') {
      if (!filled.length) p.push('Assign at least one worker, or let the coordinator decide');
      filled.forEach((a) => { const n = plan.tasks[a].replace(/\s+/g, ' ').trim().length; if (n < 8) p.push(`${nm(a)}'s assignment needs at least 8 characters`); if (n > 600) p.push(`${nm(a)}'s assignment is ${n} characters (limit 600)`); });
    }
    if ((plan.instructions || '').length > 300) p.push('Assembly instructions are limited to 300 characters');
    return p;
  }
  /* exactly the documented request fields: assignments [{agent, task}] and assembly style | {style, instructions} */
  function planBody(plan, crew, coord) {
    if (!planOk() || !plan) return {};
    const body = {}; const ins = (plan.instructions || '').trim();
    if (plan.mode === 'assign') body.assignments = workersOf(crew, coord).filter((a) => (plan.tasks[a] || '').trim()).map((a) => ({ agent: a, task: plan.tasks[a].trim() }));
    body.assembly = ins ? { style: plan.style, instructions: ins } : plan.style;
    return body;
  }
  function planEditor(scope, crew, coord, plan) {
    if (!planOk()) return `<div class="note" style="border-color:var(--line-2);background:rgba(255,255,255,.04);color:var(--text-2)">On this backend the coordinator decides the assignments. Explicit worker assignments and assembly styles are available on <b>R4 — Liberation · 8828</b>.</div>`;
    const f = (name) => (scope === 'auto' ? `data-f2="${name}"` : `data-pf="${name}"`);
    const w = workersOf(crew, coord);
    return `<div class="plan"><div class="muted small" style="margin:12px 0 6px">Work plan</div>
      <div class="opts" style="grid-template-columns:1fr 1fr">${[['assign', 'I assign responsibilities', 'Each assignment is posted as your own TASK and scheduled at once; no decompose turn.'], ['coordinator', 'Coordinator decides', `${esc(nm(coord) || 'The coordinator')} splits the objective among the workers.`]].map(([k, l, t]) => `<button class="opt ${plan.mode === k ? 'on' : ''}" data-pmode="${k}" data-scope="${scope}"><b>${l}</b><span>${t}</span></button>`).join('')}</div>
      ${plan.mode === 'assign' ? (w.length ? `<div class="assign">${w.map((a) => { const t = plan.tasks[a] || ''; return `<div class="arow">${av(a, 's')}<div style="flex:1"><div class="small"><b>${esc(nm(a))}</b> <span class="muted">${esc(role(A(a)))} · ${esc((A(a) || {}).machine || '')}</span></div><textarea class="field" ${f('pt:' + a)} maxlength="600" placeholder="Responsibility for ${esc(nm(a))} (8–600 characters). Leave empty for no job.">${esc(t)}</textarea></div><span class="muted small mono" data-count="${scope}:${a}">${t.trim().length}/600</span></div>`; }).join('')}</div>` : '<div class="muted small">Choose workers besides the coordinator.</div>') : ''}
      <div class="muted small" style="margin:12px 0 6px">Assembly style · the coordinator assembles once, after the work has drained</div>
      <div class="opts">${ASSEMBLY.map(([k, l, t]) => `<button class="opt ${plan.style === k ? 'on' : ''}" data-pstyle="${k}" data-scope="${scope}"><b>${l}</b><span>${t}</span></button>`).join('')}</div>
      <input class="field" style="margin-top:8px" ${f('pi')} maxlength="300" placeholder="Optional assembly instructions (max 300 characters), e.g. One document under 900 words." value="${esc(plan.instructions || '')}"></div>`;
  }
  function fitOf(dr, id, doc) {
    const e = effective(id, dr.crew, null); const need = FIRST_TURN_BASE + DOCTRINE_CHARS[doc];
    return { need, budget: e.chars, ctx: e.ctx, out: e.out, state: need > e.chars ? 'no' : need + 1500 > e.chars ? 'tight' : 'ok' };
  }
  const fullBad = (dr) => dr.crew.filter((id) => fitOf(dr, id, 'full').state === 'no');
  function problems(dr) {
    const p = []; const auto = st.caps && st.caps.autonomy && st.caps.autonomy.configured;
    if (!dr.title.trim()) p.push('Name the project');
    if (dr.crew.length < 2) p.push('Choose at least two intelligences (backend minimum)');
    if (dr.operation === 'autonomous') { planProblems(dr.plan, dr.crew, dr.coordinator).forEach((x) => p.push(x)); if (!auto || !auto.enabled) p.push('Autonomous runs are disabled on this backend'); if (!dr.labs) p.push('Autonomous runs need a LABS room'); if (dr.objective.trim().length < 12) p.push('Autonomous objective must be 12–1600 characters'); if (!dr.crew.includes(dr.coordinator)) p.push('Choose a coordinator from the crew'); }
    if (dr.doctrine === 'full' && fullBad(dr).length && !dr.fullOk) p.push('Full doctrine will be refused for ' + fullBad(dr).map(nm).join(', ') + ' — choose Compact or confirm');
    return p;
  }
  function sheet() {
    const dr = st.draft; const pr = problems(dr); const win = dr.crew.length ? roomWindow(dr.crew) : null;
    const sec = (i, inner) => `<section id="s${i}"><h4>${i + 1} · ${STEPS[i]}</h4>${inner}</section>`;
    const modes = (st.caps && st.caps.autonomy && st.caps.autonomy.modes) || [];
    const fitCell = (id, doc) => { const f = fitOf(dr, id, doc); return `<span class="dec ${f.state === 'ok' ? 'run' : f.state === 'tight' ? 'ask' : 'deny'}">${f.state === 'ok' ? 'FITS' : f.state === 'tight' ? 'TIGHT' : 'REFUSED'}</span> <span class="muted small">~${(f.need / 1000).toFixed(1)}k / ${(f.budget / 1000).toFixed(1)}k</span>`; };
    const gate = [['read tools (fs.list, fs.read, artifact.*)', 'run', 'always'], ['fs.write, new file', dr.labs ? 'run' : 'ask', dr.labs ? 'LABS room · own scratch only' : 'Standard room · asks you'], ['fs.write over an existing file', 'ask', 'always'], ['shell.run / python.run', 'ask', 'every call · Atlas only'], ['path outside the agent’s workspace', 'deny', 'always'], ['run a published artifact', 'ask', 'artifact-execution approval']];
    return `<div class="win glass">
      <div class="steps"><h3>New project</h3>${STEPS.map((s, i) => `<button data-sstep="${i}" class="${st.sheetStep === i ? 'on' : ''}"><span class="k">${i + 1}</span>${s}</button>`).join('')}<p class="muted small" style="margin-top:18px">Creates a real room on the backend selected above: <b>${esc((BACKENDS.find((b) => b.port === BE) || {}).label)} · ${BE}</b>.</p></div>
      <div class="form" id="form">
        ${sec(0, `<p class="hint">The objective is sent exactly as you write it.</p><input class="field" data-f="title" placeholder="Project name (room topic)" value="${esc(dr.title)}"><textarea class="field" data-f="objective" maxlength="1600" placeholder="Objective — for an autonomous run this goes to the coordinator; for other rooms it is posted as your first message">${esc(dr.objective)}</textarea><div class="muted small">${dr.objective.length}/1600</div>`)}
        ${sec(1, `<p class="hint">Readiness is probed by the backend now. Unavailable intelligences cannot be chosen.</p><div class="pick">${agentIds().map((id) => { const a = A(id); const p = profile(id); const rd = ready(id); const on = dr.crew.includes(id); const note = profileNote(p.profileId);
          return `<button class="pcard ${on ? 'on' : ''} ${rd.ok ? '' : 'off'}" data-crew="${id}" ${rd.ok ? '' : 'disabled'}>${av(id, 'l')}<div><div style="font:600 15px var(--card)">${esc(a.name)}</div><div class="muted small">${esc(a.machine)} · ${esc(p.label)} · ${ctxK(p.ctx)}</div>${note && note[0] === 'limited' ? '<div class="small" style="color:#ffd0d6">limited: no tool execution</div>' : ''}<div class="small"><span class="dot ${rd.ok ? 'ready' : 'unavailable'}"></span> ${rd.ok ? 'ready' : esc(String(rd.detail).slice(0, 70))}</div></div><span class="tick">${on ? '✓' : ''}</span></button>`; }).join('')}</div>
          ${win ? `<div class="note" style="border-color:var(--line-2);background:rgba(255,255,255,.04);color:var(--text-2)">${backendPolicy() === 'per-agent' ? `<b>Per-agent context</b> on this backend: each intelligence's turns use its own verified window (${dr.crew.map((id) => `${esc(nm(id))} ${ctxK(profile(id).ctx)}`).join(' · ')}). One shared transcript and artifact store; the smallest model no longer limits the others.` : `Room window: <b class="mono">${ctxK(win)}</b> — set by the smallest model in the crew (shared context on this backend).`}</div>` : ''}`)}
        ${sec(2, `<div class="opts">${[['manual', 'Manual', 'You choose who speaks, one turn at a time.', true], ['collaborative', 'Collaborative', 'Introductions or one peer round, with Stop.', modes.includes('intro') || modes.includes('peer')], ['autonomous', 'Autonomous', 'A coordinator delegates and assembles one deliverable. LABS only.', modes.includes('auto')]].map(([k, l, t, ok]) => `<button class="opt ${dr.operation === k ? 'on' : ''}" data-op="${k}" ${ok ? '' : 'disabled'}><b>${l}</b><span>${t}</span><em>${ok ? 'supported by this backend' : 'not offered by this backend'}</em></button>`).join('')}</div>
          ${dr.operation === 'collaborative' ? `<div class="opts" style="margin-top:10px">${[['intro', 'Introductions', 'One turn each, in order, no tasks.'], ['peer', 'Peer round', 'Each agent may answer the previous one.']].map(([k, l, t]) => `<button class="opt ${dr.round === k ? 'on' : ''}" data-round="${k}"><b>${l}</b><span>${t}</span></button>`).join('')}</div>` : ''}
          ${dr.operation === 'autonomous' ? `<div style="margin-top:12px"><div class="muted small" style="margin-bottom:6px">Coordinator</div><div style="display:flex;gap:8px;flex-wrap:wrap">${dr.crew.map((c) => `<button class="btn sm ${dr.coordinator === c ? 'cu' : ''}" data-coord="${c}">${esc(nm(c))}</button>`).join('') || '<span class="muted small">Choose intelligences first.</span>'}</div><div class="note">Backend bounds: ${esc((st.caps && st.caps.autonomy.configured && st.caps.autonomy.configured.note || '').split('.').slice(0, 2).join('.'))}. The run never approves anything; a finished run is not restarted.</div>${dr.crew.includes(dr.coordinator) ? planEditor('draft', dr.crew, dr.coordinator, dr.plan) : ''}</div>` : ''}
          ${dr.operation === 'manual' && dr.objective.trim() ? `<div style="margin-top:10px"><span class="muted small">Post the objective as a TASK to</span> ${dr.crew.map((c) => `<button class="btn sm ${dr.firstTo === c ? 'cu' : ''}" data-first="${c}">${esc(nm(c))}</button>`).join('')}</div>` : ''}`)}
        ${sec(3, `<div class="opts" style="grid-template-columns:1fr 1fr">${[[false, 'Standard', 'Every file write asks you.'], [true, 'LABS', 'Agents may create NEW files in their own scratch without asking. Overwrites and commands still ask.']].map(([k, l, t]) => `<button class="opt ${dr.labs === k ? 'on' : ''}" data-labs="${k}"><b>${l}</b><span>${t}</span></button>`).join('')}</div><p class="hint" style="margin-top:8px">Fixed at creation.</p>`)}
        ${sec(4, `<div class="opts">${[['standard', 'Standard', 'Shipped prompt, no handbook.'], ['compact', 'Compact', 'Short identity handbook (~770 chars measured).'], ['full', 'Full', 'Full handbook (~3,000–3,250 chars measured).']].map(([k, l, t]) => `<button class="opt ${dr.doctrine === k ? 'on' : ''} ${k === 'full' && fullBad(dr).length ? 'warn' : ''}" data-doc="${k}"><b>${l}</b><span>${t}</span></button>`).join('')}</div>
          ${dr.crew.length ? `<table class="auth" style="margin-top:12px"><tr><th>Speaker</th><th>Window</th><th>Reply reserve</th><th>Standard</th><th>Compact</th><th>Full</th></tr>${dr.crew.map((id) => `<tr><td>${av(id, 's')} ${esc(nm(id))}</td><td class="mono">${ctxK(fitOf(dr, id, 'standard').ctx)}${backendPolicy() === 'per-agent' ? ' own' : ''}</td><td class="mono">${fitOf(dr, id, 'standard').out} tok</td><td>${fitCell(id, 'standard')}</td><td>${fitCell(id, 'compact')}</td><td>${fitCell(id, 'full')}</td></tr>`).join('')}</table>
          <p class="muted small">Estimate for a first turn (~${(FIRST_TURN_BASE / 1000).toFixed(1)}k chars measured on this backend, plus doctrine) against each speaker's prompt budget ${backendPolicy() === 'per-agent' ? 'in its own window' : `in a ${ctxK(win)} shared room`}. Prompts grow with the transcript. The backend refuses an over-budget turn (413) — it never trims doctrine for you.</p>` : ''}
          ${dr.doctrine === 'full' && fullBad(dr).length ? `<div class="warnbox"><b>Full doctrine does not fit for ${fullBad(dr).map(nm).join(', ')}.</b> ${(() => { const f = fitOf(dr, fullBad(dr)[0], 'full'); return `${esc(nm(fullBad(dr)[0]))}'s turns use ${backendPolicy() === 'per-agent' ? 'its own' : "the room's shared"} ${ctxK(f.ctx)} window; with a ${f.out}-token reply reserve the prompt budget is ${f.budget.toLocaleString()} characters`; })()}. The backend refused exactly this case on 2026-11-28 (6,701 > 5,760). <b>Compact is recommended.</b><label style="display:flex;gap:8px;margin-top:8px;align-items:center"><input type="checkbox" data-fullok ${dr.fullOk ? 'checked' : ''}> Create with Full anyway (turns by those agents will be refused)</label></div>` : ''}`)}
        ${sec(5, `<p class="hint">Gate rules as the backend documents them, for the room access chosen above.</p><table class="auth"><tr><th>Action</th><th>Decision</th><th></th></tr>${gate.map(([w, d, n]) => `<tr><td>${esc(w)}</td><td><span class="dec ${d}">${d.toUpperCase()}</span></td><td class="muted">${esc(n)}</td></tr>`).join('')}</table>
          ${dr.crew.length ? `<table class="auth" style="margin-top:12px"><tr><th>Intelligence</th><th>Tools</th></tr>${dr.crew.map((id) => `<tr><td>${esc(nm(id))}</td><td class="mono small">${(A(id).tools || []).map(esc).join(' · ')}</td></tr>`).join('')}</table>` : ''}`)}
        ${sec(6, `<p class="hint">Creating sends <span class="mono">POST /conversations</span>${dr.operation !== 'manual' ? ' and then <span class="mono">POST /conversations/:id/collaborate</span>' : dr.objective.trim() && dr.firstTo ? ' and posts your objective as a TASK' : ''}. No turn runs until you start one.</p>`)}
      </div>
      <div class="summary"><h2 class="sec">Summary</h2>
        <div class="row"><span>Project</span><span>${esc(dr.title || '—')}</span></div><div class="row"><span>Crew</span><span class="stack">${dr.crew.map((c) => av(c, 's')).join('') || '—'}</span></div>
        <div class="row"><span>Operation</span><span>${dr.operation === 'collaborative' ? 'Collaborative · ' + (dr.round === 'intro' ? 'introductions' : 'peer round') : dr.operation === 'autonomous' ? 'Autonomous · lead ' + esc(nm(dr.coordinator) || '—') : 'Manual'}</span></div>
        ${dr.operation === 'autonomous' && planOk() ? `<div class="row"><span>Plan</span><span>${dr.plan.mode === 'assign' ? `${workersOf(dr.crew, dr.coordinator).filter((a) => (dr.plan.tasks[a] || '').trim()).length} assigned` : 'coordinator decides'} · ${esc(dr.plan.style)}</span></div>` : ''}<div class="row"><span>Room</span><span>${dr.labs ? 'LABS' : 'Standard'}</span></div><div class="row"><span>Doctrine</span><span>${dr.doctrine}</span></div><div class="row"><span>Context</span><span class="mono">${backendPolicy() === 'per-agent' ? 'per agent' : ctxK(win) + ' shared'}</span></div>
        ${pr.length ? `<div class="problems">${pr.map((x) => '• ' + esc(x)).join('<br>')}</div>` : '<div class="ok">Ready to create.</div>'}
        <div style="flex:1"></div><button class="btn cu" data-act="create" ${pr.length || st.busy ? 'disabled' : ''}>${st.busy ? 'Creating…' : dr.operation === 'autonomous' ? 'Create room and start run' : 'Create room'}</button><button class="btn" data-act="cancel">Cancel</button></div></div>`;
  }

  /* The room's existing objective: the live run's objective, else the latest collab-start activity, else
     the first operator TASK in the room. Used only to prefill the form; the operator still presses Start. */
  function previousObjective(id) {
    const co = st.collab[id]; if (co && co.objective) return co.objective;
    const cs = st.activity.filter((x) => x.conversation === id && x.kind === 'collab-start' && x.objective).pop(); if (cs) return cs.objective;
    const v = st.views[id]; const t = v && (v.messages || []).find((m) => m.sender === 'operator' && m.type === 'TASK'); return t ? t.content : '';
  }
  function previousCoordinator(id) { const co = st.collab[id]; const v = st.views[id]; return (co && co.coordinator) || (v && v.conversation && v.conversation.autoCollab && v.conversation.autoCollab.coordinator) || ''; }

  /* ---------------------------------------------------------------- render + actions */
  function render() {
    top();
    const so = $('#story'); const keep = so && so.scrollHeight - so.scrollTop - so.clientHeight < 40; const prev = so ? so.scrollTop : 0;
    const focus = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.f2;
    if (focus) return;    // never re-render under the operator's cursor while typing a message
    const html = st.online === false ? offline() : st.view === 'fleet' ? fleet() : st.view === 'room' ? room() : home();
    if (st.view === 'room' && st.views[st.room]) st.seenInit = true;
    if (html === st.lastHtml) return;        // nothing changed: leave the DOM (and any selection or hover) alone
    st.lastHtml = html; $('#view').innerHTML = html;
    const s2 = $('#story'); if (s2) s2.scrollTop = keep || !so ? s2.scrollHeight : prev;
  }
  function renderSheet() { const f = $('#form'); const y = f ? f.scrollTop : 0; $('#sheet').innerHTML = sheet(); const f2 = $('#form'); if (f2) f2.scrollTop = y; }
  function openSheet() { st.draft = st.draft || newDraft(); $('#sheet').classList.add('on'); renderSheet(); }
  const errText = (e) => (e && e.body && e.body.error) || (e && e.message) || String(e);

  async function doTurn(convId, agent) {
    if (!owned(convId)) return toast('That room is not on the selected backend — nothing was sent', 'bad');
    const L0 = L;
    st.inflight[convId] = { agent, startedAt: Date.now() }; st.lastTurn[convId] = { status: 'running', agent, text: 'turn requested — waiting for the model', startedAt: Date.now() }; render();
    try {
      const { status, data } = await L0.turn(convId, agent);
      if (status === 202) st.lastTurn[convId] = { http: 202, status: 'awaiting-approval', agent, text: `stopped to ask you: ${data.approval ? data.approval.subject : 'approval required'} — nothing has run` };
      else { const t = data.turn || {}; st.lastTurn[convId] = { http: status, status: data.status || 'ok', agent, text: `${(data.messages || []).length} message(s) posted · ${(t.modelProfile && t.modelProfile.displayName) || t.model || ''} · ${t.doctrine || 'standard'} doctrine · parse ${t.parse}${t.malformed ? ' (malformed)' : ''}${t.toolSteps ? ` · ${t.toolSteps} tool step(s)` : ''}${t.usage ? ` · ${t.usage.prompt_tokens}+${t.usage.completion_tokens} tok` : ''}` }; }
    } catch (e) { st.lastTurn[convId] = { http: e.status, status: e.status === 413 ? 'prompt-over-budget' : e.status === 429 ? 'budget-exhausted' : e.status === 503 ? 'unavailable' : e.status === 409 ? 'refused' : 'failed', agent, text: errText(e) }; }
    delete st.inflight[convId]; await tick(false);
  }
  /* The backend's own echo of the plan, so the operator can see it was taken as sent. */
  function planEcho(pb, co) {
    if (!pb.assembly && !pb.assignments) return '';
    const sentN = (pb.assignments || []).length, gotN = co && Array.isArray(co.assignments) ? co.assignments.length : null;
    const sty = typeof pb.assembly === 'string' ? pb.assembly : pb.assembly && pb.assembly.style;
    if (gotN == null || (co && co.assemblyStyle !== sty) || gotN !== sentN) return ` · <b style="color:#ffd0d6">the backend did not echo the plan as sent (${gotN == null ? 'no assignments field' : gotN + ' of ' + sentN + ' assignments'}, style ${esc(co && co.assemblyStyle)})</b>`;
    return ` · ${sentN ? sentN + ' assignment' + (sentN > 1 ? 's' : '') : 'coordinator assigns'} · ${esc(co.assemblyStyle)} assembly (confirmed by the backend)`;
  }
  async function create() {
    const dr = st.draft; st.busy = true; renderSheet(); const L0 = L, be0 = BE;
    try {
      const body = { topic: dr.title.trim(), participants: dr.crew, handbook: dr.doctrine };
      if (dr.labs) body.mode = 'labs';
      if (dr.doctrine === 'standard') delete body.handbook;
      const { data } = await L0.createConversation(body); const id = data.conversation.id;
      const stored = data.settings && data.settings.doctrine;
      let note = `Room <span class="mono">${esc(id)}</span> created · doctrine stored as <b>${esc(stored)}</b>`;
      if (dr.operation === 'autonomous') { const pb = planBody(dr.plan, dr.crew, dr.coordinator); const { data: cd } = await L0.collaborate(id, { mode: 'auto', coordinator: dr.coordinator, objective: dr.objective.trim(), ...pb }); note += ' · autonomous run started' + planEcho(pb, cd && cd.collaboration); }
      else if (dr.operation === 'collaborative') { await L0.collaborate(id, { mode: dr.round }); note += ` · ${dr.round} round started`; }
      else if (dr.objective.trim() && dr.firstTo) { await L0.sendMessage(id, { sender: 'operator', recipient: dr.firstTo, type: 'TASK', content: dr.objective.trim() }); note += ` · objective posted to ${esc(nm(dr.firstTo))}`; }
      st.draft = null; $('#sheet').classList.remove('on'); if (be0 !== BE) { toast(note + ` (on ${be0}; you have since switched backend)`); st.busy = false; return; } st.view = 'room'; st.room = id; st.tab = 'outcome'; toast(note); await tick(false);
    } catch (e) { toast('Not created: ' + esc(errText(e)), 'bad'); }
    st.busy = false; if (st.draft) renderSheet();
  }

  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button'); if (!b || b.disabled) return; const ds = b.dataset;
    if (ds.view) { st.view = ds.view; st.confirm = null; render(); return tick(ds.view === 'fleet'); }
    if (ds.open) { st.view = 'room'; st.room = ds.open; st.tab = ds.tab || 'outcome'; st.preview = null; st.confirm = null; render(); return tick(false); }
    if (ds.tab) { st.tab = ds.tab; return render(); }
    if (ds.file) {
      const v = st.views[st.room]; const a = v && (v.artifacts || []).find((x) => x.id === ds.file) || { id: ds.file, name: ds.file };
      st.tab = 'files'; st.preview = { conv: st.room, id: a.id, name: a.name, text: null }; render();
      try { const r = await L.artifactText(a.id); Object.assign(st.preview, r); } catch (e) { st.preview.error = 'Could not read the artifact: ' + errText(e); }
      return render();
    }
    if (ds.ask) { st.confirm = { id: ds.id, decision: ds.ask }; return render(); }
    if (ds.be) { switchBackend(Number(ds.be)); return; }
    if (ds.pmode || ds.pstyle) { const plan = ds.scope === 'auto' ? (st.autoPlan = st.autoPlan || newPlan()) : st.draft.plan; if (ds.pmode) plan.mode = ds.pmode; if (ds.pstyle) plan.style = ds.pstyle; if (ds.scope === 'auto') { st.lastHtml = ''; return render(); } return renderSheet(); }
    if (ds.confirm) { const c = st.confirm; st.confirm = null; if (!st.approvalsAll.some((x) => x.id === c.id)) return toast('That approval does not belong to the selected backend — nothing was sent', 'bad'); try { const { data } = await L.decide(c.id, c.decision, 'decided in Collective R2 interface'); toast(`Approval <b>${esc(c.decision)}d</b>${data.toolExecution ? ' · ' + esc(data.toolExecution.status || '') : ''}`); } catch (e) { toast('Decision not recorded: ' + esc(errText(e)), 'bad'); } return tick(false); }
    if (ds.sstep != null) { st.sheetStep = +ds.sstep; renderSheet(); const s = $('#s' + ds.sstep); if (s) $('#form').scrollTop = s.offsetTop - 12; return; }
    const dr = st.draft;
    if (ds.crew) { dr.crew = dr.crew.includes(ds.crew) ? dr.crew.filter((c) => c !== ds.crew) : dr.crew.concat(ds.crew); if (!dr.crew.includes(dr.coordinator)) dr.coordinator = dr.crew[0] || ''; if (!dr.crew.includes(dr.firstTo)) dr.firstTo = dr.crew[0] || ''; return renderSheet(); }
    if (ds.op) { dr.operation = ds.op; if (ds.op === 'autonomous') { dr.labs = true; dr.coordinator = dr.coordinator || dr.crew[0] || ''; } return renderSheet(); }
    if (ds.round) { dr.round = ds.round; return renderSheet(); }
    if (ds.coord) { dr.coordinator = ds.coord; return renderSheet(); }
    if (ds.first) { dr.firstTo = ds.first; return renderSheet(); }
    if (ds.labs) { dr.labs = ds.labs === 'true'; return renderSheet(); }
    if (ds.doc) { dr.doctrine = ds.doc; return renderSheet(); }
    const a = ds.act;
    if (['send', 'pause', 'resume', 'stop', 'round', 'autostart', 'closeconfirm', 'cancelturn'].includes(a) && !owned(st.room)) return toast('That room is not on the selected backend — nothing was sent', 'bad');
    if (a === 'new') return openSheet();
    if (a === 'cancel') { $('#sheet').classList.remove('on'); return; }
    if (a === 'create') return create();
    if (a === 'attn') { const p = st.pending[0]; if (p) { st.view = 'room'; st.room = p.conversation; st.tab = 'approvals'; } render(); return tick(false); }
    if (a === 'unconfirm') { st.confirm = null; return render(); }
    if (a === 'dismiss') { delete st.lastTurn[st.room]; return render(); }
    if (a === 'turn') return doTurn(st.room, ds.agent);
    if (a === 'cancelturn') { try { await L.cancelTurn(st.room); toast('Cancel requested'); } catch (e) { toast(esc(errText(e)), 'bad'); } return tick(false); }
    if (a === 'send') {
      const c = st.views[st.room] && st.views[st.room].conversation; const to = $('[data-f2="to"]').value, type = $('[data-f2="type"]').value, text = $('[data-f2="text"]').value.trim();
      if (!text) return toast('Write a message first', 'bad');
      try { await L.sendMessage(st.room, { sender: 'operator', recipient: to, type, content: text }); st.composeText = ''; $('[data-f2="text"]').value = ''; document.activeElement.blur(); toast(`Posted to ${esc(nm(to))} — give ${esc(nm(to))} a turn to get an answer`); } catch (e) { toast('Not sent: ' + esc(errText(e)), 'bad'); }
      return tick(false);
    }
    if (a === 'pause' || a === 'resume' || a === 'stop') { try { await L.collabAction(st.room, a); toast(`${a} sent`); } catch (e) { toast(esc(errText(e)), 'bad'); } return tick(false); }
    if (a === 'round') { try { await L.collaborate(st.room, { mode: ds.mode }); toast(`${ds.mode} round started`); } catch (e) { toast('Not started: ' + esc(errText(e)), 'bad'); } return tick(false); }
    if (a === 'autoform') { st.autoForm = st.room; st.autoObj = previousObjective(st.room); st.autoCoord = previousCoordinator(st.room) || (st.views[st.room] && st.views[st.room].conversation.participants[0]);
      /* prefill the plan from the previous run's recorded assignments and assembly style, when there are any */
      const c0 = st.convs.find((x) => x.id === st.room); const r0 = c0 && st.views[st.room] ? interpret(c0, st.views[st.room], st.collab[st.room]) : null;
      st.autoPlan = newPlan(); if (r0 && r0.assignments.length) r0.assignments.forEach((x) => { st.autoPlan.tasks[x.agent] = x.task; }); else if (r0 && r0.run) st.autoPlan.mode = r0.assignments.length ? 'assign' : 'coordinator';
      if (r0 && r0.assemblyStyle) st.autoPlan.style = r0.assemblyStyle; return render(); }
    if (a === 'autocancel') { st.autoForm = null; return render(); }
    if (a === 'autostart') { const obj = ($('[data-f2="obj"]').value || '').trim(), coord = $('[data-f2="coord"]').value; const conv0 = st.views[st.room].conversation; const L0 = L;
      const pr = planProblems(st.autoPlan, conv0.participants, coord); if (pr.length) return toast('Not started: ' + esc(pr[0]), 'bad');
      const pb = planBody(st.autoPlan, conv0.participants, coord);
      try { const { data } = await L0.collaborate(st.room, { mode: 'auto', coordinator: coord, objective: obj, ...pb }); st.autoForm = null; st.autoObj = ''; st.autoPlan = null; toast('Autonomous run started · coordinator ' + esc(nm(coord)) + planEcho(pb, data && data.collaboration)); } catch (e) { toast('Not started: ' + esc(errText(e)), 'bad'); } return tick(false); }
    if (a === 'closeask') { st.confirm = { id: 'close:' + st.room }; return render(); }
    if (a === 'closeconfirm') { st.confirm = null; try { await L.close(st.room); toast('Room closed'); } catch (e) { toast(esc(errText(e)), 'bad'); } return tick(false); }
  });
  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (t.dataset.f) { st.draft[t.dataset.f] = t.value; if (t.dataset.f === 'objective' && !st.draft.firstTo) st.draft.firstTo = st.draft.crew[0] || ''; const sel = [t.selectionStart, t.selectionEnd]; const k = t.dataset.f; renderSheet(); const n = $(`[data-f="${k}"]`); if (n) { n.focus(); n.setSelectionRange(sel[0], sel[1]); } }
    if (t.dataset.f2 === 'text') st.composeText = t.value; if (t.dataset.f2 === 'obj') st.autoObj = t.value;
    const pf = t.dataset.pf || (t.dataset.f2 && /^(pt:|pi$)/.test(t.dataset.f2) ? t.dataset.f2 : null);
    if (pf) {   // plan fields: update the plan in place and the counter, without re-rendering under the cursor
      const auto = !!t.dataset.f2; const plan = auto ? (st.autoPlan = st.autoPlan || newPlan()) : st.draft.plan;
      if (pf === 'pi') plan.instructions = t.value; else { const ag = pf.slice(3); plan.tasks[ag] = t.value; const c = document.querySelector(`[data-count="${auto ? 'auto' : 'draft'}:${ag}"]`); if (c) c.textContent = t.value.trim().length + '/600'; }
      if (!auto) { const sum = $('.summary'); if (sum) { const tmp = document.createElement('div'); tmp.innerHTML = sheet(); const ns = tmp.querySelector('.summary'); if (ns) sum.innerHTML = ns.innerHTML; } }
    }
    if (t.hasAttribute('data-fullok')) { st.draft.fullOk = t.checked; renderSheet(); }
  });
  document.addEventListener('change', (ev) => { const t = ev.target; if (t.dataset.f2 === 'coord') { st.autoCoord = t.value; st.lastHtml = ''; setTimeout(render, 0); } if (t.dataset.f2 === 'to') st.composeTo = t.value; if (t.dataset.f2 === 'type') st.composeType = t.value; });
  document.addEventListener('focusout', () => setTimeout(render, 0));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#sheet').classList.remove('on'); if (e.key === 'Enter' && e.target.dataset && e.target.dataset.f2 === 'text') { e.preventDefault(); $('[data-act="send"]').click(); } });

  render(); tick(true);
  window.__collective = { st, interpret, tick, fitOf, problems, effective, switchBackend, backend: () => BE, planBody };
})();
