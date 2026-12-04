/* AI NATION AGENTS — AERO R2 · UI controller (functional convergence).
 * R1's controller with Claude's Aero changes marked "AERO:". Talks only to registry / agents / store /
 * runner from AINA.createRuntime() — now backed by AGENTS-R1-HARNESS's live adapters, not a simulation.
 * One shared UI state drives two shells: the expanded Workspace and the compact Quick Start.
 * R2: the compact shell can inspect the real proposed action, and elapsed time is real task time. */
(function () {
  'use strict';
  const A = window.AINA;
  const F = A.fixtures;
  const runtime = A.createRuntime(F);
  const { registry, agents, store, runner } = runtime;
  A.app = { registry, agents, store, runner, ready: runtime.ready, refresh: runtime.refresh }; // console handle
  const ART = A.art; // AERO: Quick Start portraits + foil themes

  const MARK = `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <g stroke="#ff7a3d" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M25 22 21 15V6M21 15l-8-4V5M21 10l6-4M13 11l-6 1"/><path d="M39 22l4-7V6M43 15l8-4V5M43 10l-6-4M51 11l6 1"/></g>
    <g fill="#ff7a3d"><circle cx="21" cy="6" r="1.9"/><circle cx="13" cy="5" r="1.9"/><circle cx="27" cy="6" r="1.9"/><circle cx="7" cy="12" r="1.9"/>
      <circle cx="43" cy="6" r="1.9"/><circle cx="51" cy="5" r="1.9"/><circle cx="37" cy="6" r="1.9"/><circle cx="57" cy="12" r="1.9"/></g>
    <g stroke="#e8ebf1" stroke-width="2" stroke-linejoin="round" fill="#12151c">
      <path d="M22 26l-8-3 6 8"/><path d="M42 26l8-3-6 8"/><path d="M24 22h16l3 10-6 17-5 5-5-5-6-17z"/></g>
    <path d="M32 23h7.3l2.6 9-5.5 16.2L32 52.6z" fill="#7cd8ff" fill-opacity=".12"/>
    <path d="M32 23v30" stroke="#7cd8ff" stroke-opacity=".35" stroke-width="1"/>
    <circle cx="27" cy="33" r="2" fill="#e8ebf1"/>
    <circle cx="37" cy="33" r="3.2" stroke="#7cd8ff" stroke-width="1.6"/><circle cx="37" cy="33" r="1.2" fill="#7cd8ff"/>
    <path d="M40.3 33H47" stroke="#7cd8ff" stroke-width="1.2"/>
    <circle cx="32" cy="49" r="2.6" fill="#ff7a3d"/></svg>`;

  const ICON = {
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
    panel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>',
    menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    compact: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="12" y="10" width="9" height="11" rx="2"/><path d="M3 3h11v4M3 3v11h6"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/></svg>',
    'fs.read': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    'fs.write': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
    'shell.run': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m5 7 5 5-5 5M12 18h7"/></svg>',
    'python.run': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 4h5a3 3 0 0 1 3 3v4H8a3 3 0 0 0-3 3v2a3 3 0 0 0 3 3"/><path d="M16 20h-5a3 3 0 0 1-3-3v-4h8a3 3 0 0 0 3-3V8a3 3 0 0 0-3-3"/></svg>'
  };

  const STATE_LABEL = { idle: 'Idle', running: 'Running', completed: 'Completed', interrupted: 'Interrupted', stopped: 'Stopped', failed: 'Failed', unavailable: 'Unavailable', note: 'Note' };
  const TOOL_LABEL = { ok: 'Success', running: 'Running', awaiting: 'Awaiting authorization', failed: 'Failed', denied: 'Denied', cancelled: 'Cancelled' };
  const AUTH_LABEL = { 'read-only': 'read-only', gated: 'write · ask each time', write: 'write · pre-authorized' };

  const ui = {
    view: (() => { try { return localStorage.getItem('aina.r2.view') || 'models'; } catch (e) { return 'models'; } })(),
    /* AERO: one UI state shared by both shells — same session (agent, model, conversation) in either mode */
    mode: (() => { if (/compact/.test(location.hash)) return 'compact'; if (/workspace/.test(location.hash)) return 'expanded';
      try { return localStorage.getItem('aina.r2.mode') || 'expanded'; } catch (e) { return 'expanded'; } })(),
    sessionId: null, collapsedHosts: new Set(), openThink: new Set(), toolOpen: new Map(),
    /* NATIVE R0: the task panel (execution trace) starts closed in the desktop app — one click opens it */
    inspector: !/(^|[?&])native=1/.test(location.search) && window.innerWidth > 1220, lastRenderedSession: null
  };

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (iso) => { if (!iso) return ''; const d = new Date(iso); return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
  const fmtDur = (ms) => ms == null ? '' : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
  const fmtBytes = (b) => b == null ? '' : b < 1024 ? `${b} B` : `${(b / 1024).toFixed(1)} KB`;
  const pill = (st) => `<span class="pill st-${st}"><i></i>${st}</span>`;
  /* AERO: collectible portrait avatars (Quick Start art) instead of letter glyphs */
  const portrait = (agent, cls) => `<span class="avatar portrait ${cls || ''}" style="--c:${agent ? agent.color : '#6b7486'}"><img src="${ART.agent(agent)}" alt="" loading="lazy"></span>`;
  const spill = (st) => `<span class="spill s-${st}"><span class="sdot"></span>${STATE_LABEL[st] || st}</span>`;

  function inline(s) {
    return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])_([^_]+)_(?=[\s.,)]|$)/g, '$1<em>$2</em>');
  }
  function md(src) {
    return String(src || '').split('```').map((b, i) => {
      if (i % 2) { const nl = b.indexOf('\n'); return `<pre class="code">${esc((nl >= 0 ? b.slice(nl + 1) : b).replace(/\n$/, ''))}</pre>`; }
      return b.split(/\n{2,}/).map((p) => {
        p = p.trim(); if (!p) return '';
        const lines = p.split('\n');
        if (lines.every((l) => /^\s*[-*] /.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*] /, ''))}</li>`).join('')}</ul>`;
        if (lines.every((l) => /^\s*\d+\. /.test(l))) return `<ol>${lines.map((l) => `<li>${inline(l.replace(/^\s*\d+\. /, ''))}</li>`).join('')}</ol>`;
        return `<p>${lines.map(inline).join('<br>')}</p>`;
      }).join('');
    }).join('');
  }

  /* ---------- derived state ---------- */
  function cur() {
    const s = store.get(ui.sessionId);
    const model = s && registry.getModel(s.modelId);
    const agent = s && s.agentId ? agents.get(s.agentId) : null;
    return { s, model, agent };
  }
  /* R2: the tool dialect is an observation, not a guess. Only a real capability probe or a real tool
     turn justifies naming native tools or the JSON fallback. */
  function dialectLabel(model) {
    if (!model) return '—';
    if (model.tools === 'verified') return 'native tools';
    if (model.tools === 'unsupported') return 'JSON actions (fallback)';
    return 'dialect unprobed';
  }
  /* Once a session has really run a tool, its own event says which dialect produced the call; that
     observation outranks the model-level probe, which can be stale or simply wrong mid-task. */
  function runDialect(s, model) {
    const last = s && s.events ? [...s.events].reverse().find((e) => e.t === 'tool' && e.dialect) : null;
    return last ? last.dialect : dialectLabel(model);
  }

  function displayState(s) {
    if (!s) return 'idle';
    if (s.state === 'idle' && s.kind === 'chat' && !registry.isRunnable(registry.getModel(s.modelId))) return 'unavailable';
    return s.state;
  }
  function hostSummary(ms) {
    for (const st of ['RESIDENT', 'LOADABLE', 'OFFLINE', 'UNVERIFIED']) if (ms.some((m) => m.state === st)) return st;
    return 'UNVERIFIED';
  }
  function toolSummary(ev) {
    const a = ev.args || {};
    if (a.path) return a.path + (a.bytes ? ` · ${fmtBytes(a.bytes)}` : '');
    if (a.argv) return a.argv.join(' ');
    if (a.code) return a.code.split('\n')[0].slice(0, 70);
    return '';
  }

  /* ---------- sidebar ---------- */
  function renderSidebar() {
    document.querySelectorAll('.seg [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === ui.view));
    $('#sideList').innerHTML = ui.view === 'models' ? renderModels() : renderAgents();
  }
  function renderModels() {
    const { s } = cur();
    const models = registry.listModels();
    return registry.listHosts().map((h) => {
      const ms = models.filter((m) => m.host === h.id);
      const sum = ms.length ? hostSummary(ms) : 'UNVERIFIED';
      const live = ms.filter((m) => m.state === 'RESIDENT').length;
      const art = ART.machine(h.id);
      const bound = s && ms.some((m) => m.id === s.modelId);
      /* AERO: each machine is a collectible foil card (Quick Start .mcard lineage) */
      return `<div class="host hcard theme-${art.theme} hs-${sum} ${bound ? 'bound' : ''} ${ui.collapsedHosts.has(h.id) ? 'collapsed' : ''}">
        <span class="foil" aria-hidden="true"></span>
        <div class="hface">
        <button class="host-head" data-host="${h.id}" aria-expanded="${!ui.collapsedHosts.has(h.id)}">
          <span class="hart"><img src="${art.src}" alt="" loading="lazy"></span>
          <span class="hid"><span class="host-name">${esc(h.name)}</span><span class="host-role">${esc(h.role)}</span>
            <span class="hkind">${esc(art.kind)} · ${ms.length} model${ms.length === 1 ? '' : 's'}</span></span>
          <span class="gem st-${sum}" title="${live} resident">${live}</span><span class="chev"></span></button>
        <div class="host-body">
          <div class="fleet-ctl" data-fleet-host="${h.id}"></div>
          <div class="host-meta"><span class="mono">${esc(h.addr)}</span>${h.note ? `<br>${esc(h.note)}` : ''}</div>
          ${ms.length ? ms.map((m) => modelRow(m, s && s.modelId === m.id)).join('') : '<div class="empty-row">No models discovered · awaiting enrollment</div>'}
        </div></div></div>`;
    }).join('');
  }
  function modelRow(m, sel) {
    const dim = m.state === 'OFFLINE' || m.state === 'UNVERIFIED';
    return `<button class="model-row k-${m.kind} ${sel ? 'sel' : ''} ${dim ? 'st-dim' : ''}" data-model="${m.id}" title="${esc(m.stateNote || '')}">
      <div class="mr-top"><span class="mr-name">${esc(m.name)}</span>${pill(m.state)}</div>
      <div class="mr-sub mono">${esc(m.detail || '')}</div>
      <div class="chips">${m.caps.map((c) => `<span class="chip c-${c}">${c}</span>`).join('')}${m.ctx ? `<span class="chip ghost">${m.ctx >= 1024 ? m.ctx / 1024 + 'k' : m.ctx} ctx</span>` : ''}${m.kind === 'chat' ? `<span class="chip ghost">tools ${m.tools}</span>` : ''}</div>
    </button>`;
  }
  function authChip(a) {
    const cls = a === 'read-only' ? 'auth-ro' : a === 'gated' ? 'auth-gated' : 'auth-write';
    return `<span class="chip ${cls}">${AUTH_LABEL[a] || a}</span>`;
  }
  function renderAgents() {
    const { s } = cur();
    const list = store.list();
    return agents.list().map((a) => {
      const m = registry.getModel(a.modelId);
      const busy = list.some((x) => x.agentId === a.id && x.state === 'running');
      return `<div class="model-row acard ${s && s.agentId === a.id ? 'sel' : ''}" style="cursor:pointer;--c:${a.color}" data-agent="${a.id}" role="button" tabindex="0">
        <div class="mr-top" style="gap:10px">${portrait(a, 'lg')}
          <div style="flex:1;min-width:0"><div class="mr-name">${esc(a.name)}</div><div class="mr-sub" style="font-family:var(--font-body);font-size:11.5px">${esc(a.role)}</div></div>
          <button class="icon-btn" data-config="${a.id}" title="Configure ${esc(a.name)}">${ICON.gear}</button></div>
        <div class="chips" style="align-items:center;margin-top:8px"><span class="mono" style="font-size:10.5px;color:var(--text-2)">${esc(m ? `${m.name} @ ${m.host}` : 'no model')}</span>${m ? pill(m.state) : ''}</div>
        <div class="chips">${authChip(a.authority)}${a.tools.length ? a.tools.map((t) => `<span class="chip tool">${t}</span>`).join('') : '<span class="chip ghost">no tools</span>'}
          <span class="chip ${busy ? 'run' : 'ghost'}">${busy ? 'RUNNING' : 'IDLE'}</span></div>
      </div>`;
    }).join('') + `<div class="empty-row" style="margin-top:10px">Inkling 2 Mini (DESKTOP) is a <b>conversational reasoning model</b>. Pick it in the model menu when DESKTOP serves it; tool use is shown per model and is not assumed.</div>`;
  }

  function renderSessions() {
    $('#sessionList').innerHTML = store.list().map((s) => {
      const a = s.agentId ? agents.get(s.agentId) : null;
      const m = registry.getModel(s.modelId);
      const st = displayState(s);
      return `<button class="ses s-${st} ${s.id === ui.sessionId ? 'sel' : ''}" data-session="${s.id}" title="${esc(STATE_LABEL[st])}">
        <span class="sdot"></span><span class="ses-title">${esc(s.title)}</span><span class="ses-time">${fmtTime(s.updated)}</span>
        <span class="ses-sub">${esc(a ? a.name : 'Media')} · ${esc(m ? m.name : '—')} · ${STATE_LABEL[st]}</span></button>`;
    }).join('');
  }

  function renderPlumbing() {
    const meta = registry.meta || {};
    if (registry.source !== 'live') {
      /* AERO prototype: simulated runtime — say so */
      $('#plumbing').innerHTML = `
        <div class="plumb-row"><span class="dot st-UNVERIFIED"></span><b>Harness</b><span class="mono">not connected · simulated</span></div>
        <div class="plumb-row"><span class="dot st-NONE"></span><b>Fleet data</b><span class="mono">fixture · ${esc(meta.observed || '')}</span></div>
        <div class="seg sm" role="tablist" title="Fixture scenario">
          <button data-scn="observed" class="${registry.scenario === 'observed' ? 'on' : ''}">Observed</button>
          <button data-scn="demo" class="${registry.scenario === 'demo' ? 'on' : ''}">Demo states</button></div>
        <div class="plumb-foot"><span>Runner: simulated · R1 gate rules</span><button class="link" data-action="reset">Reset</button></div>`;
      return;
    }
    const cc = meta.controlCenter || {};
    const providers = (meta.providers || []).map((p) => `<div class="plumb-row"><span class="dot st-${esc(p.dot)}"></span><b>${esc(p.host)}</b><span class="mono">${esc(p.note)}</span></div>`).join('');
    $('#plumbing').innerHTML = `
      <div class="plumb-row"><span class="dot st-${cc.ok ? 'RESIDENT' : 'UNVERIFIED'}"></span><b>Control Center</b><span class="mono">${cc.ok ? 'read-only discovery' : esc(cc.error || 'unreachable')}</span></div>
      ${providers}
      <div class="plumb-row"><span class="dot st-${meta.connected ? 'RESIDENT' : 'UNVERIFIED'}"></span><b>Harness</b><span class="mono">${meta.connected ? `live · ${location.host}` : 'reconnecting…'}</span></div>
      <div class="plumb-foot"><span>Runner: live · observed ${esc(meta.observedLabel || '—')}</span><button class="link" data-action="reset">Refresh state</button></div>`;
  }

  /* ---------- top bar ---------- */
  function modelOptions(selectedId, kindFilter) {
    const models = registry.listModels();
    return registry.listHosts().map((h) => {
      const ms = models.filter((m) => m.host === h.id && (!kindFilter || m.kind === kindFilter));
      if (!ms.length) return '';
      return `<optgroup label="${esc(h.name)}">${ms.map((m) => `<option value="${m.id}" ${m.id === selectedId ? 'selected' : ''}>${esc(m.name)} — ${m.state}</option>`).join('')}</optgroup>`;
    }).join('');
  }
  function renderTopbar() {
    const { s, model, agent } = cur();
    const st = displayState(s);
    const tools = s ? s.events.filter((e) => e.t === 'tool') : [];
    const host = model && registry.listHosts().find((h) => h.id === model.host);
    const running = s && runner.isRunning(s.id);
    const who = s && s.kind === 'media'
      ? `<span class="avatar portrait" style="--c:#ffae7a"><img src="${ART.media}" alt=""></span><div style="min-width:0"><div class="tb-name">Media Studio</div><div class="tb-role">Generation jobs, not chat</div></div>`
      : `${portrait(agent)}
         <div style="min-width:0"><div class="tb-label">Agent</div><select class="select" id="agentSelect" ${running ? 'disabled' : ''} style="max-width:150px">
         ${agents.list().map((a) => `<option value="${a.id}" ${agent && a.id === agent.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></div>`;
    $('#topbar').innerHTML = `
      <button class="icon-btn only-narrow" data-action="side" title="Menu">${ICON.menu}</button>
      <div class="tb-agent">${who}</div>
      <span class="tb-sep"></span>
      <div class="tb-model"><span class="tb-label">Model</span>
        <select class="select" id="modelSelect" ${running ? 'disabled' : ''}>${modelOptions(s && s.modelId)}</select></div>
      <div class="tb-host"><span class="tb-label">Inference host</span>
        <div class="row"><span class="mono">${esc(model ? `${model.host} · ${host ? host.addr : ''}` : '—')}</span>${model ? pill(model.state) : ''}</div></div>
      <span class="tb-spacer"></span>
      <div class="tb-state">${s && s.kind !== 'media' ? `<span class="counter"><b>${tools.length}</b> tools · <b>${tools.filter((t) => t.state === 'ok').length}</b> ok</span>` : ''}${spill(st)}</div>
      ${agent ? `<button class="icon-btn" data-config="${agent.id}" title="Configure agent">${ICON.gear}</button>` : ''}
      <button class="icon-btn ${ui.inspector ? 'on' : ''}" data-action="inspector" title="Task panel">${ICON.panel}</button>
      <button class="gbtn mode-btn" data-action="compact" title="Switch to compact Quick Start (same session)">${ICON.compact}<span>Quick Start</span></button>`;
  }

  /* ---------- banner ---------- */
  function renderBanner() {
    const { s, model } = cur();
    const st = displayState(s);
    let html = '';
    if (s && s.kind === 'chat') {
      if (model && !registry.isRunnable(model) && !runner.isRunning(s.id)) {
        const how = model.state === 'LOADABLE' ? 'Loading a model is an explicit operator action through REINS; this harness never starts or stops engines.'
          : model.state === 'OFFLINE' ? 'The host or engine is down. Restarting it is an operator REINS decision.'
          : 'No verified inference endpoint. Installed files are not an endpoint.';
        html = `<div class="banner s-unavailable"><span class="sdot"></span><span class="grow"><b>Unavailable</b>${esc(model.name)} @ ${esc(model.host)} is ${model.state}. ${how}</span>${model.state === 'LOADABLE' ? '<button class="btn-ghost sm" disabled title="Engine lifecycle stays with REINS">Load via REINS</button>' : ''}</div>`;
      } else if (s.state === 'interrupted') {
        html = `<div class="banner s-interrupted"><span class="sdot"></span><span class="grow"><b>Interrupted</b>No terminal status was recorded. Sending a message continues the <i>session</i>; the dead process is not resumed.</span></div>`;
      } else if (s.state === 'stopped') {
        html = `<div class="banner s-stopped"><span class="sdot"></span><span class="grow"><b>Stopped</b>Stopped by operator. Partial transcript and completed steps are kept.</span></div>`;
      } else if (s.state === 'failed') {
        html = `<div class="banner s-failed"><span class="sdot"></span><span class="grow"><b>Failed</b>A step failed and was reported as a failure. Inspect the red tool card, then send a follow-up to try again.</span></div>`;
      }
    }
    $('#bannerSlot').innerHTML = html;
  }

  /* ---------- transcript ---------- */
  function renderEvent(ev, s) {
    if (ev.t === 'user') return `<div class="msg user" id="ev-${ev.id}"><div class="bubble">${md(ev.text)}</div><div class="msg-meta">operator · ${fmtTime(ev.at)}</div></div>`;
    if (ev.t === 'assistant') {
      const a = agents.get(ev.agentId || s.agentId);
      const m = registry.getModel(ev.modelId || s.modelId);
      const open = ui.openThink.has(ev.id);
      const think = ev.thinking ? `<details class="think ${ev.thinkingLive ? 'live' : ''}" data-think="${ev.id}" ${open ? 'open' : ''}>
          <summary><span>${ev.thinkingLive ? 'Reasoning…' : 'Reasoning'}</span><span class="dim">${ev.thinkMs ? fmtDur(ev.thinkMs) : ''}</span></summary>
          <div class="think-body">${md(ev.thinking)}</div></details>` : '';
      return `<div class="msg asst" id="ev-${ev.id}"><div class="asst-head">${portrait(a, 'sm')}
          <b>${esc(a ? a.name : 'Assistant')}</b><span class="mono">${esc(m ? `${m.name} @ ${m.host}` : '')} · ${fmtTime(ev.at)}</span>
          ${ev.sim ? '<span class="sim-tag">SIMULATED</span>' : ''}${ev.partial ? '<span class="tag-partial">PARTIAL</span>' : ''}</div>
        ${think}${ev.thinkingLive ? '' : `<div class="md">${md(ev.text)}${ev.streaming ? '<span class="caret"></span>' : ''}</div>`}</div>`;
    }
    if (ev.t === 'tool') return renderTool(ev, s);
    if (ev.t === 'status') return `<div class="status-line" id="ev-${ev.id}">${spill(ev.state)}<span class="note">${esc(ev.note || '')} · ${fmtTime(ev.at)}</span></div>`;
    if (ev.t === 'artifact') return `<button class="artifact-inline" id="ev-${ev.id}" data-artifact="${ev.id}">${ICON.file}<span class="path">${esc(ev.path)}</span>
        <span class="meta">${fmtBytes(ev.bytes)} · sha256 ${esc((ev.sha || '').slice(0, 12))}…</span>${ev.sim ? '<span class="sim-tag">SIMULATED</span>' : ''}</button>`;
    return '';
  }
  function renderTool(ev, s) {
    const def = ev.state === 'awaiting' || ev.state === 'failed' || ev.state === 'denied';
    const open = ui.toolOpen.has(ev.id) ? ui.toolOpen.get(ev.id) : def;
    const live = runner.isAwaiting(s.id, ev.id);
    const a = ev.args || {};
    const target = a.path || (a.argv && a.argv.join(' ')) || (a.code ? 'Python snippet' : '');
    const verb = (F.tools[ev.tool] || {}).verb || 'run';
    let argsShown = Object.assign({}, a); delete argsShown.preview; delete argsShown.code;
    return `<div class="tool t-${ev.state} ${open ? 'open' : ''}" id="ev-${ev.id}">
      <button class="tool-head" data-tool="${ev.id}" aria-expanded="${open}">
        <span class="tool-icon">${ICON[ev.tool] || ICON['shell.run']}</span><span class="tool-name">${esc(ev.tool)}</span>
        <span class="tool-sum">${esc(toolSummary(ev))}</span><span class="tool-state">${TOOL_LABEL[ev.state] || ev.state}</span>
        <span class="tool-dur">${ev.state === 'running' ? '…' : fmtDur(ev.durationMs)}</span><span class="chev"></span></button>
      ${ev.state === 'awaiting' ? `<div class="auth-bar"><span class="grow"><b>Authorization required</b> ${esc(ev.tool)} wants to ${verb} <code>${esc(target)}</code></span>
        ${live ? `<span class="auth-actions"><button class="btn-deny" data-deny="${ev.id}">Deny</button><button class="btn-approve" data-approve="${ev.id}">Approve once</button></span>`
          : '<span class="auth-note">No live run is waiting on this step.</span>'}</div>` : ''}
      ${ev.state === 'running' ? '<div class="tool-progress"><i></i></div>' : ''}
      <div class="tool-body" ${open ? '' : 'hidden'}>
        <div class="tool-label">Arguments</div><pre>${esc(JSON.stringify(argsShown, null, 2))}</pre>
        ${a.code ? `<div class="tool-label">Code</div><pre>${esc(a.code)}</pre>` : ''}
        ${a.preview ? `<div class="tool-label">Proposed content (preview)</div><pre>${esc(a.preview)}</pre>` : ''}
        ${ev.output ? `<div class="tool-label">Output</div><pre>${esc(ev.output)}</pre>` : ''}
        ${ev.error ? `<div class="tool-label">${ev.state === 'failed' ? 'Error' : 'Reason'}</div><pre class="err">${esc(ev.error)}</pre>` : ''}
        <div class="tool-foot"><span>dialect <b>${esc(ev.dialect || '—')}</b></span>${ev.exit != null ? `<span>exit <b>${ev.exit}</b></span>` : ''}
          <span>duration <b>${ev.state === 'running' ? 'running' : fmtDur(ev.durationMs) || '—'}</b></span>
          <span>${ev.authorizedAt ? `authorized by <b>${esc(ev.authorizedBy)}</b> · ${fmtTime(ev.authorizedAt)}` : (F.tools[ev.tool] || {}).authority === 'read' ? 'read tool · no authorization needed' : 'not authorized'}</span>
          ${ev.sim ? '<span class="sim-tag">SIMULATED</span>' : ''}</div>
      </div></div>`;
  }
  function renderEmpty(s, model, agent) {
    const ready = registry.isRunnable(model);
    const sug = !agent ? [] : agent.tools.length === 0
      ? [['Ask', 'Which nodes can take work tonight?'], ['Plan', 'Outline a test plan for the Dell enrollment']]
      : agent.tools.some((t) => t !== 'fs.read')
        ? [['Build', 'Write a script that parses REINS logs'], ['Failure path', 'Run the benchmark and make it fail']]
        : [['Inspect', 'Check the workspace for stale endpoints'], ['Failure path', 'Read a missing config and fail']];
    return `<div class="empty"><span class="hero-card theme-${model ? ART.machine(model.host).theme : 'steel'}"><span class="foil"></span><img src="${ART.agent(agent)}" alt=""></span><h2>${esc(agent ? agent.name : 'Agent')} ${ready ? 'is ready' : 'is waiting on a model'}</h2>
      <p>${esc(model ? `${model.name} @ ${model.host} · ${model.state}` : 'No model bound')}. ${ready ? 'Tasks run in the harness against the bound local endpoint; tool calls execute only after the authority gate.' : 'Pick a RESIDENT model from the sidebar or the Model menu.'}</p>
      ${ready ? `<div class="suggest">${sug.map(([k, t]) => `<button data-suggest="${esc(t)}"><small>${k}</small>${esc(t)}</button>`).join('')}</div>` : ''}</div>`;
  }
  function renderTranscript() {
    const { s, model, agent } = cur();
    const el = $('#transcript');
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    el.innerHTML = !s ? '' : s.events.length ? s.events.map((e) => renderEvent(e, s)).join('') : renderEmpty(s, model, agent);
    if (ui.lastRenderedSession !== ui.sessionId || near) { el.style.scrollBehavior = 'auto'; el.scrollTop = el.scrollHeight; el.style.scrollBehavior = ''; }
    ui.lastRenderedSession = ui.sessionId;
  }

  /* ---------- composer ---------- */
  function renderComposer() {
    const { s, model, agent } = cur();
    const running = s && runner.isRunning(s.id);
    const ok = s && registry.isRunnable(model);
    const box = $('.composer-box');
    box.classList.toggle('disabled', !ok && !running);
    $('#input').disabled = !ok || running;
    $('#input').placeholder = running ? 'Task running — Stop to interrupt…' : ok ? `Message ${agent ? agent.name : 'agent'}…  (Enter to start · Shift+Enter newline)` : 'Model unavailable — choose a RESIDENT model';
    const btn = $('#runBtn');
    btn.textContent = running ? 'Stop' : 'Start';
    btn.classList.toggle('stop', !!running);
    btn.disabled = !running && !ok;
    const t = $('#authToggle');
    t.checked = !!(s && s.authorizeWrites);
    const writeTools = agent && agent.tools.some((x) => (F.tools[x] || {}).authority === 'write');
    t.disabled = !agent || !writeTools || agent.authority === 'read-only';
    t.title = 'Off by default. Enabling is logged by the harness. fs.write may then run without asking; shell.run and python.run still need per-call approval.';
    $('#authLabel').textContent = !agent || !writeTools ? 'No write tools' : agent.authority === 'read-only' ? 'Read-only agent' : agent.authority === 'write' ? 'Pre-authorize writes (this session)' : 'Authorize writes (commands still ask)';
          $('#composerMeta').innerHTML = model ? `<span class="mono">${esc(model.name)} @ ${esc(model.host)}</span>${pill(model.state)}<span class="dim">· ${runDialect(s, model)}</span>` : '';
  }

  /* ---------- inspector ---------- */
  function renderInspector() {
    document.getElementById('app').classList.toggle('no-insp', !ui.inspector);
    if (!ui.inspector) return;
    const { s, model, agent } = cur();
    if (!s) { $('#inspector').innerHTML = ''; return; }
    const st = displayState(s);
    const steps = s.events.filter((e) => e.t === 'tool');
    const arts = s.events.filter((e) => e.t === 'artifact');
    const done = steps.filter((e) => ['ok', 'failed', 'denied', 'cancelled'].includes(e.state)).length;
    const t0 = s.events[0] ? new Date(s.events[0].at) : null;
    const t1 = s.events.length ? new Date(s.events[s.events.length - 1].at) : null;
    const elapsed = runner.isRunning(s.id) && t0 ? Date.now() - t0 : t0 && t1 ? t1 - t0 : null;
    const pct = steps.length ? Math.round((done / steps.length) * 100) : st === 'completed' ? 100 : 0;
    const host = model && registry.listHosts().find((h) => h.id === model.host);
    const note = { idle: 'Waiting for a task.', running: steps.some((x) => x.state === 'awaiting') ? 'Paused — a step is awaiting your authorization.' : 'Steps in progress on the bound endpoint.',
      completed: 'Task finished.', interrupted: 'No terminal status recorded.', stopped: 'Stopped by operator.', failed: 'A step failed.',
      unavailable: 'Bound model cannot take work.' }[st] || '';
    $('#inspector').innerHTML = `
      <div class="insp-head"><span>Task</span><button class="icon-btn" data-action="inspector" title="Close">${ICON.close}</button></div>
      <div class="insp-sec s-${st}"><div class="big-state"><span class="sdot"></span>${STATE_LABEL[st]}</div><div class="big-note">${note}</div>
        <div class="progressbar"><i style="width:${pct}%"></i></div>
        <div class="counters"><div><b>${done}/${steps.length}</b><span>steps</span></div><div><b>${arts.length}</b><span>artifacts</span></div><div><b>${elapsed != null ? fmtDur(elapsed) : '—'}</b><span>elapsed</span></div></div></div>
      ${s.kind === 'chat' ? `<div class="insp-sec"><h4>Execution steps</h4>${steps.length ? `<ol class="steps">${steps.map((e) => `<li class="t-${e.state}"><span class="node"></span>
          <button data-jump="${e.id}"><span class="s-title">${esc(e.tool)}</span> <span class="dim" style="font-size:10.5px">${TOOL_LABEL[e.state]}${e.durationMs != null ? ' · ' + fmtDur(e.durationMs) : ''}</span>
          <span class="s-sub">${esc(toolSummary(e))}</span></button></li>`).join('')}</ol>` : '<div class="none">No tool steps yet.</div>'}</div>
      <div class="insp-sec"><h4><span>Artifacts</span><span>${arts.length}</span></h4>${arts.length ? arts.map((e) => `<button class="art" data-artifact="${e.id}">${ICON.file}<span class="p">${esc(e.path)}</span><span class="m">${fmtBytes(e.bytes)}</span></button>`).join('') : '<div class="none">Nothing produced yet.</div>'}</div>` : ''}
      <div class="insp-sec"><h4>Run context</h4><dl class="kv">
        <dt>Agent</dt><dd>${esc(agent ? agent.name : s.kind === 'media' ? 'Media Studio' : '—')}</dd>
        <dt>Model</dt><dd>${esc(model ? model.name : '—')} ${model ? pill(model.state) : ''}</dd>
        <dt>Host</dt><dd class="mono">${esc(model ? model.host : '')} ${esc(host ? host.addr : '')}</dd>
        ${s.kind === 'chat' ? `<dt>Dialect</dt><dd>${runDialect(s, model)}</dd>
        <dt>Authority</dt><dd>${esc(agent ? AUTH_LABEL[agent.authority] : '—')}${s.authorizeWrites ? ' · session toggle ON' : ''}</dd>
        <dt>Workspace</dt><dd class="mono">${esc(agent ? agent.workspace : '')}</dd>` : ''}
        <dt>Session</dt><dd class="mono">${esc(s.id)}</dd>
        <dt>Data</dt><dd>${registry.source === 'live' ? 'live · events.jsonl' : '<span class="sim-tag">SIMULATED</span>'}</dd></dl></div>`;
  }

  /* ---------- media studio ---------- */
  function renderMedia() {
    const { model } = cur();
    const frames = (q) => `<div class="frames ${q ? 'queued' : ''}">${[0, 1, 2, 3, 4, 5].map((i) => `<span style="--i:${i}"></span>`).join('')}</div>`;
    $('#media').innerHTML = `<div class="media-wrap">
      <div class="media-hero"><span class="hero-card sm theme-gold"><span class="foil"></span><img src="${ART.media}" alt=""></span><div>
        <h2>INKLING 2 MINI · MEDIA STUDIO</h2>
        <p>${esc(model ? `${model.host} · ${model.state}` : '')} — a media-generation capability, not a chat agent. This view shows how the interface would differ. <b>Generation is not implemented</b>; Inkling's API is not yet characterised.</p></div></div>
      <div class="media-grid">
        <div class="card"><h4>New generation job</h4>
          <label class="field"><span>Prompt</span><textarea class="input">A cyborg reindeer walking between server racks, aurora light spilling through the vents, slow dolly shot</textarea></label>
          <label class="field"><span>Negative prompt</span><input class="input" value="text, watermark, blur"></label>
          <div class="row3">
            <label class="field"><span>Mode</span><select class="select"><option>Text → video</option><option>Image → video</option><option>Text → image</option></select></label>
            <label class="field"><span>Duration</span><select class="select"><option>4 s</option><option selected>8 s</option></select></label>
            <label class="field"><span>Aspect</span><select class="select"><option>16:9</option><option>9:16</option><option>1:1</option></select></label></div>
          <div class="row3">
            <label class="field"><span>Resolution</span><select class="select"><option>480p</option><option selected>720p</option></select></label>
            <label class="field"><span>Seed</span><input class="input mono" value="4217"></label>
            <label class="field"><span>Steps</span><input class="input mono" value="30"></label></div>
          <div class="dropzone">Reference image (optional) — drop zone shown for layout only</div>
          <button class="btn-run" disabled title="Inkling endpoint unverified — generation not wired in R0">Queue generation</button>
        </div>
        <div>
          <div class="card" style="margin-bottom:18px"><h4>Job queue <span class="sim-tag" style="margin-left:8px">FIXTURE</span></h4>
            <div class="job">${frames(false)}<div class="job-meta"><span>Aurora over the rack room · 8 s · 16:9</span><span class="mono">job fx-001 · rendering 62%</span></div>
              <div class="progressbar s-running"><i style="width:62%"></i></div></div>
            <div class="job">${frames(true)}<div class="job-meta"><span>Antler close-up loop · 4 s · 1:1</span><span class="mono">job fx-002 · queued</span></div></div>
          </div>
          <div class="card"><h4>How media differs from chat</h4><ul class="diff-list">
            <li><b>Jobs, not turns</b> — each request becomes a queued job with progress, not a streamed reply.</li>
            <li><b>Parameters over instructions</b> — duration, aspect, seed and steps replace a system prompt.</li>
            <li><b>Outputs are media artifacts</b> — frames and files with previews, not text.</li>
            <li><b>No tool loop</b> — no fs/shell/python; nothing to authorize except GPU time.</li>
            <li><b>Long-running</b> — minutes per job; the queue must survive reloads.</li></ul></div>
        </div></div></div>`;
  }

  /* ---------- render all ---------- */
  let raf = 0;
  let compactView = null; // R2: assigned at boot, after the compact view factory is available
  function render() {
    if (raf) return;
    /* setTimeout rather than requestAnimationFrame: the harness must repaint even
       when the operator leaves the tab in the background (rAF is paused when hidden). */
    raf = setTimeout(() => {
      raf = 0;
      /* AERO: two shells, one state. R2 guards against rendering the compact view before it exists. */
      const compact = ui.mode === 'compact';
      document.body.classList.toggle('mode-compact', compact);
      document.body.classList.toggle('mode-expanded', !compact);
      if (compact && compactView) { compactView.render(); return; }
      const { s } = cur();
      const media = s && s.kind === 'media';
      $('#transcript').hidden = media; $('#composer').hidden = media; $('#media').hidden = !media;
      renderSidebar(); renderSessions(); renderPlumbing(); renderTopbar(); renderBanner();
      if (media) { if (ui.lastRenderedSession !== ui.sessionId) { renderMedia(); ui.lastRenderedSession = ui.sessionId; } }
      else { renderTranscript(); renderComposer(); }
      renderInspector();
    }, 16);
  }

  /* ---------- actions ---------- */
  function openSession(id) { ui.sessionId = id; document.getElementById('app').classList.remove('side-open'); render(); }
  /* NATIVE R1: a new chat goes to the agent's model if it can answer now, otherwise to the first
     RESIDENT chat model — so the first screen is always ready to talk. Never invents availability. */
  function pickModel(a) {
    const bound = a && registry.getModel(a.modelId);
    if (bound && registry.isRunnable(bound)) return bound.id;
    const live = registry.listModels().find((m) => registry.isRunnable(m));
    return live ? live.id : (a ? a.modelId : null);
  }
  function ensureUsableSession() {
    const s = store.get(ui.sessionId);
    const runnable = (id) => registry.isRunnable(registry.getModel(id));
    if (!s) return newSession('operator');
    /* An untouched chat aimed at a model that cannot answer is rebound instead of greeting the
       operator with "Model unavailable" next to a RESIDENT card. Sessions with history are left alone. */
    if (s.kind === 'chat' && !s.events.length && s.state === 'idle' && !runnable(s.modelId)) {
      const want = pickModel(agents.get(s.agentId));
      if (want && want !== s.modelId && runnable(want)) store.update(s.id, { modelId: want });
    }
  }
  function newSession(agentId, modelId) {
    const a = agents.get(agentId) || agents.list()[0];
    const existing = store.list().find((x) => x.kind === 'chat' && x.agentId === a.id && x.events.length === 0 && x.state === 'idle');
    if (existing) {
      /* A new chat is bound to the agent's current model: reusing an empty session must not leave the
         composer aimed at a card the operator has since changed or that has gone offline. */
      const want = modelId || pickModel(a);
      if (want && existing.modelId !== want) store.update(existing.id, { modelId: want });
      return openSession(existing.id);
    }
    const s = store.create({ agentId: a.id, modelId: modelId || pickModel(a), kind: 'chat' });
    openSession(s.id);
  }
  function selectModel(modelId) {
    const m = registry.getModel(modelId);
    const { s } = cur();
    if (!m) return;
    if (m.kind === 'media') {
      const ex = store.list().find((x) => x.kind === 'media' && x.modelId === m.id);
      return openSession(ex ? ex.id : store.create({ kind: 'media', modelId: m.id, title: `${m.name} — studio` }).id);
    }
    if (!s || s.kind === 'media') return newSession('operator', modelId);
    if (runner.isRunning(s.id) || s.modelId === modelId) return render();
    store.update(s.id, { modelId });
    if (s.events.length) store.append(s.id, { t: 'status', state: 'note', note: `Model switched to ${m.name} @ ${m.host} (${m.state}).` });
    if (s.state === 'unavailable') store.update(s.id, { state: 'idle' });
  }
  /* AERO: Quick Start card click → that machine's best chat model */
  function selectHost(hostId) {
    const ms = registry.listModels().filter((m) => m.host === hostId && m.kind === 'chat');
    const pick = ms.find((m) => m.state === 'RESIDENT') || ms[0];
    if (pick) selectModel(pick.id);
  }
  function selectAgent(agentId) {
    const { s } = cur();
    if (s && s.kind === 'chat' && !s.events.length && !runner.isRunning(s.id)) {
      const a = agents.get(agentId);
      store.update(s.id, { agentId, modelId: a.modelId });
    } else newSession(agentId);
  }
  function send(inputSel) {
    const { s } = cur();
    if (!s) return;
    if (runner.isRunning(s.id)) { runner.stop(s.id); return; }
    const input = $(inputSel || '#input');
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    input.value = ''; autosize(); input.dispatchEvent(new Event('input'));
    runner.start(s.id, text);
  }
  /* AERO: switch shells; the draft travels with you, nothing else needs to (state is shared) */
  function setMode(mode, jumpTo) {
    if (mode === ui.mode) { if (jumpTo) jump(jumpTo); return; }
    const from = $(ui.mode === 'compact' ? '#qsInput' : '#input');
    const to = $(mode === 'compact' ? '#qsInput' : '#input');
    /* The unsent draft travels with the operator; the shell just changed. */
    if (from && to && from.value && from.value !== to.value) { to.value = from.value; from.value = ''; to.dispatchEvent(new Event('input')); }
    ui.mode = mode;
    try { localStorage.setItem('aina.r2.mode', mode); } catch (e) { /* ignore */ }
    if (A.native) A.native.modeChanged(mode);   // NATIVE R0: the window takes this shell's size
    history.replaceState(null, '', mode === 'compact' ? '#compact' : '#workspace');
    ui.lastRenderedSession = null;
    document.body.classList.add('mode-switching');
    setTimeout(() => document.body.classList.remove('mode-switching'), 380);
    render();
    if (jumpTo) setTimeout(() => jump(jumpTo), 60);
  }
  function jump(id) {
    ui.toolOpen.set(id, true); render();
    setTimeout(() => {
      const el = document.getElementById('ev-' + id);
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1300); }
    }, 60);
  }
  function autosize() { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 200) + 'px'; }

  function modal(html) { const m = $('#modal'); m.innerHTML = html; m.hidden = false; const f = m.querySelector('input,textarea,button'); if (f) f.focus(); }
  function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; }

  function openArtifact(evId) {
    const { s } = cur();
    const e = s && s.events.find((x) => x.id === evId);
    if (!e) return;
    modal(`<div class="modal-card"><div class="modal-head">${ICON.file.replace('<svg', '<svg style="width:18px;height:18px;color:var(--accent)"')}<h3 class="mono" style="font-family:var(--mono);font-size:13px;letter-spacing:0">${esc(e.path)}</h3><button class="icon-btn" data-action="close">${ICON.close}</button></div>
      <div class="modal-body"><pre class="preview-pre">${esc(e.content || '(no preview)')}</pre></div>
      <div class="modal-foot"><span class="grow">${fmtBytes(e.bytes)} · sha256 ${esc(e.sha || '')}… · ${esc(e.kind || '')} · ${e.sim ? '<span class="sim-tag">SIMULATED</span>' : 'live artifact'}</span><button class="btn-ghost" data-action="close">Close</button></div></div>`);
  }
  function openConfig(agentId) {
    const a = agents.get(agentId);
    if (!a) return;
    modal(`<form class="modal-card" id="cfgForm" data-cfg-agent="${a.id}"><div class="modal-head">${portrait(a)}<h3>Configure agent</h3><button type="button" class="icon-btn" data-action="close">${ICON.close}</button></div>
      <div class="modal-body">
        <div class="row3" style="grid-template-columns:1fr 1.4fr">
          <label class="field"><span>Name</span><input class="input" name="name" value="${esc(a.name)}" required maxlength="24"></label>
          <label class="field"><span>Bound model</span><select class="select" name="modelId">${modelOptions(a.modelId, 'chat')}</select></label></div>
        <label class="field"><span>Role</span><input class="input" name="role" value="${esc(a.role)}"></label>
        <label class="field"><span>System instructions</span><textarea class="input" name="instructions" rows="4">${esc(a.instructions)}</textarea></label>
        <div class="field"><span>Available tools</span><div class="check-grid">${Object.entries(F.tools).map(([k, t]) => `<label class="check"><input type="checkbox" name="tools" value="${k}" ${a.tools.includes(k) ? 'checked' : ''}><span><span class="mono">${k}</span><small>${esc(t.desc)} · ${t.authority}</small></span></label>`).join('')}</div></div>
        <label class="field"><span>Workspace root</span><input class="input mono" name="workspace" value="${esc(a.workspace)}"></label>
        <div class="field"><span>Read / write authority</span><div class="check-grid" style="grid-template-columns:repeat(3,1fr)">
          ${[['read-only', 'Read-only', 'Write tools are refused by policy'], ['gated', 'Ask each time', 'Writes and commands need approval'], ['write', 'Pre-authorized', 'Writes run without asking']].map(([v, l, d]) =>
            `<label class="check"><input type="radio" name="authority" value="${v}" ${a.authority === v ? 'checked' : ''}><span>${l}<small>${d}</small></span></label>`).join('')}</div></div>
      </div>
      <div class="modal-foot"><span class="grow">Saved to the harness (data/agents.json). Rebinding the model does not change the agent's identity.</span>
        <button type="button" class="btn-ghost" data-action="close">Cancel</button><button type="submit" class="btn-run">Save</button></div></form>`);
  }

  /* ---------- events ---------- */
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-config],[data-view],[data-host],[data-model],[data-agent],[data-session],[data-scn],[data-action],[data-tool],[data-approve],[data-deny],[data-artifact],[data-jump],[data-suggest],[data-qs-host],[data-expand-jump]');
    if (!t) { if (e.target.id === 'modal') closeModal(); return; }
    const d = t.dataset;
    if (d.config) { e.stopPropagation(); return openConfig(d.config); }
    if (d.qsHost) return selectHost(d.qsHost);
    if (d.expandJump) return setMode('expanded', d.expandJump);
    if (d.action === 'compact') return setMode('compact');
    if (d.action === 'expand') return setMode('expanded');
    if (d.action === 'new') return newSession((cur().agent || {}).id || 'operator');
    if (d.view) { ui.view = d.view; try { localStorage.setItem('aina.r2.view', d.view); } catch (err) { /* ignore */ } return render(); }
    if (d.host) { ui.collapsedHosts.has(d.host) ? ui.collapsedHosts.delete(d.host) : ui.collapsedHosts.add(d.host); return render(); }
    if (d.model && t.classList.contains('model-row')) return selectModel(d.model);
    if (d.agent && !d.config) return selectAgent(d.agent);
    if (d.session) return openSession(d.session);
    if (d.scn) return registry.setScenario(d.scn);
    if (d.tool) { const ev = cur().s.events.find((x) => x.id === d.tool); const def = ['awaiting', 'failed', 'denied'].includes(ev.state);
      ui.toolOpen.set(d.tool, !(ui.toolOpen.has(d.tool) ? ui.toolOpen.get(d.tool) : def)); return render(); }
    if (d.approve) return runner.authorize(ui.sessionId, d.approve, true);
    if (d.deny) return runner.authorize(ui.sessionId, d.deny, false);
    if (d.artifact) return openArtifact(d.artifact);
    if (d.jump) return jump(d.jump);
    if (d.suggest) { const sel = ui.mode === 'compact' ? '#qsInput' : '#input'; $(sel).value = d.suggest; return send(sel); }
    if (d.action === 'inspector') { ui.inspector = !ui.inspector; return render(); }
    if (d.action === 'side') { document.getElementById('app').classList.toggle('side-open'); return; }
    if (d.action === 'close') return closeModal();
    if (d.action === 'reset') {
      ui.lastRenderedSession = null;
      A.app.refresh();
      return;
    }
  });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'modelSelect' || e.target.id === 'qsModel') selectModel(e.target.value);
    if (e.target.id === 'agentSelect') selectAgent(e.target.value);
    if (e.target.id === 'authToggle') {
      const { s } = cur(); if (!s) return;
      store.update(s.id, { authorizeWrites: e.target.checked }); /* the harness records the decision */
    }
  });
  document.addEventListener('submit', (e) => {
    if (e.target.id !== 'cfgForm') return;
    e.preventDefault();
    const fd = new FormData(e.target);
    agents.update(e.target.dataset.cfgAgent, { name: fd.get('name').trim() || 'Agent', role: fd.get('role'), modelId: fd.get('modelId'),
      instructions: fd.get('instructions'), tools: fd.getAll('tools'), workspace: fd.get('workspace'), authority: fd.get('authority') });
    closeModal();
  });
  document.addEventListener('toggle', (e) => {
    const d = e.target; if (!d.dataset || !d.dataset.think) return;
    d.open ? ui.openThink.add(d.dataset.think) : ui.openThink.delete(d.dataset.think);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#modal').hidden) return closeModal();
    if ((e.target.id === 'input' || e.target.id === 'qsInput') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send('#' + e.target.id); }
    if (e.key === '.' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setMode(ui.mode === 'compact' ? 'expanded' : 'compact'); }
    if (e.key === 'Enter' && e.target.dataset && e.target.dataset.agent && e.target.classList.contains('model-row')) selectAgent(e.target.dataset.agent);
  });
  $('#input').addEventListener('input', autosize);
  $('#runBtn').addEventListener('click', () => send('#input'));
  $('#qsSend').addEventListener('click', () => send('#qsInput'));
  $('#scrim').addEventListener('click', () => document.getElementById('app').classList.remove('side-open'));
  let wide = window.innerWidth > 1220;
  window.addEventListener('resize', () => {
    const w = window.innerWidth > 1220;
    if (w !== wide) { wide = w; if (!(A.native && A.native.active)) ui.inspector = w; render(); }
  });
  /* R2: real elapsed time. While a run is live the compact status line repaints each second;
     once it ends the value is frozen to the last recorded event. Nothing ticks on a finished task. */
  setInterval(() => {
    const { s } = cur();
    if (!s || !runner.isRunning(s.id)) return;
    if (ui.mode === 'compact') render();
    else if (ui.inspector) renderInspector();
  }, 1000);
  window.addEventListener('hashchange', () => { if (/compact/.test(location.hash)) setMode('compact'); else if (/workspace/.test(location.hash)) setMode('expanded'); });

  /* ---------- boot ---------- */
  document.querySelector('.brand').insertAdjacentHTML('afterbegin', `<span class="crest"><img src="${ART.crest}" alt="AI NATION"></span>`);
  compactView = A.createCompactView({
    runtime, ui, cur, displayState, esc, md, fmtTime, fmtDur, fmtBytes, pill, spill, portrait, modelOptions,
    toolSummary, ICON, STATE_LABEL, TOOL_LABEL, tools: F.tools
  });
  [store, agents, registry, runner].forEach((x) => x.subscribe(render));
  (A.app.ready || Promise.resolve()).then(() => {
    ui.sessionId = ui.sessionId || (store.list()[0] || {}).id;
    ensureUsableSession();   // NATIVE R1: open ready to talk
    /* AERO: start with idle-able machines face up; offline / unverified cards stacked closed */
    const bound = (registry.getModel((store.get(ui.sessionId) || {}).modelId) || {}).host;
    registry.listHosts().forEach((h) => {
      const ms = registry.listModels().filter((m) => m.host === h.id);
      if (h.id !== bound && !ms.some((m) => m.state === 'RESIDENT' || m.state === 'LOADABLE')) ui.collapsedHosts.add(h.id);
    });
    ui.lastRenderedSession = null;
    runner.adoptLive();
    render();
  }).catch((err) => { console.error(err); render(); });
})();
