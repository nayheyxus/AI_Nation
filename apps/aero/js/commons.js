/* AI NATION · THE COMMONS R0 — room client.
 *
 * One page, one SSE feed, no framework. It renders whatever the harness persisted and sends five
 * operations: send, stop, pause, continue and select participants. It never calls a model directly
 * and it has no code path that can read or write a file.
 */
(function () {
  'use strict';
  const A = window.AINA || {};
  const ART = A.art || { crest: '', machine: () => ({ src: '', theme: 'steel' }), agent: () => '' };
  const $ = (s) => document.querySelector(s);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (iso) => { if (!iso) return ''; try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
  const fmtDur = (ms) => (ms == null ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

  const state = {
    rooms: [],
    roomId: null,
    payload: null,
    presence: null,
    participants: [],
    defaults: { rounds: 2, budget: 6 },
    selected: new Set(),
    settings: { rounds: null, budget: null },
    booted: false,
    refreshTimer: 0
  };

  async function api(path, opts) {
    const res = await fetch(path, Object.assign({ headers: { 'content-type': 'application/json' } }, opts || {}));
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch (e) { body = { error: text }; }
    if (!res.ok) throw Object.assign(new Error((body && body.error) || `HTTP ${res.status}`), { status: res.status });
    return body;
  }

  function toast(message) {
    const el = $('#toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { el.hidden = true; }, 6000);
  }

  const machine = (host) => ART.machine(host || '');
  const portrait = (host, cls) => {
    const m = machine(host);
    return `<span class="portrait theme-${esc(m.theme)} ${cls || ''}"><img src="${esc(m.src)}" alt="" loading="lazy"></span>`;
  };
  const running = () => !!(state.payload && state.payload.running);
  const room = () => (state.payload ? state.payload.room : null);
  const participantsOf = () => (state.payload && state.payload.participants ? state.payload.participants : state.participants);

  /* ---------------------------------------------------------------- render: rail */
  function renderRail() {
    const el = $('#roomList');
    if (!state.rooms.length) {
      el.innerHTML = '<div class="pc-note">No rooms yet. The first message opens one.</div>';
      return;
    }
    el.innerHTML = state.rooms.map((r) => `
      <button class="rail-item ${r.id === state.roomId ? 'on' : ''}" data-room="${esc(r.id)}" role="listitem">
        <span class="rt">${esc(r.title || 'The Commons')}</span>
        <span class="rp">${esc(r.preview || 'empty room')}</span>
        <span class="rm"><span>${esc(r.state)}</span><span>${r.replies || 0} replies</span><span>${fmtTime(r.updated)}</span></span>
      </button>`).join('');
  }

  /* ---------------------------------------------------------------- render: participants */
  function renderParticipants() {
    const list = participantsOf().slice().sort((a, b) => (a.presence === 'reachable' ? 0 : 1) - (b.presence === 'reachable' ? 0 : 1));
    if (!list.length) { $('#participants').innerHTML = ''; return; }
    $('#participants').innerHTML = list.map((p) => {
      const live = p.busy ? 'busy' : p.participating ? 'participating' : p.presence;
      const label = live === 'reachable' ? 'present' : live;
      const sel = state.selected.has(p.id) ? 'sel' : '';
      const note = live === 'reachable' ? `probed ${fmtTime(p.probedAt)}` : live;
      const tip = [p.name, p.host, p.modelName, p.presenceNote, p.probedAt ? `probed ${fmtTime(p.probedAt)}` : null]
        .filter(Boolean).join(' · ');
      return `<div class="pc ${sel} ${p.excluded ? 'excl' : ''}" role="button" tabindex="0" data-presence="${esc(p.presence)}" data-pick="${esc(p.id)}"
          title="${esc(tip)}">
        ${portrait(p.host)}
        <span class="pc-info">
          <span class="pc-name"><i class="dot ${esc(live)}"></i>${esc(p.name)}</span>
          <span class="pc-model">${esc(p.host)} · ${esc(p.modelName)}</span>
          <span class="pc-role">${esc(note)} · ${esc(p.role || 'no role set')}</span>
        </span>
        <span class="pc-incl ${p.excluded ? 'off' : ''}" data-exclude="${esc(p.id)}" role="switch" aria-checked="${!p.excluded}" title="${p.excluded ? 'Excluded from this app\'s Commons — click to include. Its engine is not affected.' : 'Included — click to exclude from Commons. Its engine keeps running.'}">${p.excluded ? 'Excluded' : 'Included'}</span>
      </div>`;
    }).join('');
    const note = $('#participants').nextElementSibling;
    if (note && note.classList.contains('pc-note')) note.remove();
    const unavailable = list.filter((p) => p.presence === 'unavailable');
    const configured = list.filter((p) => p.presence === 'configured');
    const bits = [];
    if (unavailable.length) bits.push(unavailable.map((p) => `${p.name} unavailable`).join(' · '));
    if (configured.length) bits.push(`${configured.length} configured endpoint${configured.length === 1 ? '' : 's'} with no model served — not contacted`);
    if (bits.length) {
      const div = document.createElement('div');
      div.className = 'pc-note';
      div.textContent = bits.join('  ·  ');
      div.title = list.filter((p) => p.presence !== 'reachable').map((p) => `${p.name}: ${p.presenceNote}`).join(String.fromCharCode(10));
      $('#participants').insertAdjacentElement('afterend', div);
    }
  }

  /* ---------------------------------------------------------------- render: thread */
  function textBlock(text) {
    return String(text || '').split(/\n{2,}/).map((para) => `<p>${esc(para).replace(/\n/g, '<br>')}</p>`).join('');
  }

  function details(e) {
    const bits = [
      ['host', e.host],
      ['wire', e.wire],
      ['served', e.servedModel || '—'],
      ['round', e.round],
      ['attempt', e.attempt],
      ['ctx', e.ctx ? `${e.ctx} tok` : '—'],
      ['duration', fmtDur(e.durationMs) || '—'],
      ['finish', e.finishReason || '—'],
      ['prompt trimmed', e.dropped ? `${e.dropped} older message(s)` : 'no'],
      ['usage', e.usage ? JSON.stringify(e.usage) : '—']
    ];
    const grid = bits.map(([k, v]) => `<span><b>${esc(k)}</b> ${esc(v == null || v === '' ? '—' : v)}</span>`).join('');
    const think = e.thinking ? `<div class="think">${esc(e.thinking)}</div>` : '';
    return `<details class="cc-details"><summary>details</summary><div class="grid">${grid}</div>${think}</details>`;
  }

  function renderEvent(e) {
    if (e.t === 'operator') {
      const names = (e.mentionedNames || []).map((n) => `@${esc(n)}`).join(' ');
      return `<div class="msg-op" id="ev-${esc(e.id)}"><div><div class="bubble">${textBlock(e.text)}${names ? `<p class="pc-model" style="margin-top:6px">to ${names}</p>` : ''}</div>
        <div class="msg-meta">Operator · ${fmtTime(e.at)}</div></div></div>`;
    }
    if (e.t === 'model') {
      const live = e.state === 'thinking' || e.state === 'streaming';
      const partial = e.state === 'interrupted';
      const passed = e.state === 'passed';
      if (passed) return `<div class="notice pass" id="ev-${esc(e.id)}"><span class="ic">—</span><span><b>${esc(e.name)}</b> passed. ${esc(e.note || '')}</span></div>`;
      if (e.state === 'failed' || e.state === 'busy' || e.state === 'cancelled') {
        return `<div class="notice ${esc(e.state)}" id="ev-${esc(e.id)}"><span class="ic">!</span><span><b>${esc(e.name)}</b> ${esc(e.state)} — ${esc(e.error || e.note || 'no reply')}</span></div>`;
      }
      const reply = e.replyTo
        ? `<button class="reply" data-jump="${esc(e.replyTo)}">↳ replying to ${esc(e.replyToName || 'an earlier message')}</button>`
        : '';
      return `<div class="msg ${live ? 'live' : ''}" id="ev-${esc(e.id)}">
        ${portrait(e.host)}
        <div class="body">
          <div class="who"><b>${esc(e.name)}</b><span class="chip"><span class="h">${esc(e.host)}</span> · ${esc(e.modelName || e.modelId)}</span><span class="when">${fmtTime(e.at)}</span></div>
          ${reply}
          ${partial ? '<div class="status-line s-interrupted">interrupted — the harness stopped mid-reply; the partial text is kept and nothing was resumed</div>' : ''}
          ${live
            ? `<div class="typing"><span>${esc(e.name)} is composing</span><i></i><i></i><i></i></div>${e.text ? `<div class="msg-text">${textBlock(e.text)}</div>` : ''}`
            : `<div class="msg-text">${e.text ? textBlock(e.text) : '(no partial text was received)'}</div>`}
          ${live ? '' : details(e)}
        </div></div>`;
    }
    if (e.t === 'presence') {
      return `<div class="notice unavailable" id="ev-${esc(e.id)}"><span class="ic">·</span><span><b>${esc(e.name)}</b> was skipped (${esc(e.state)}). ${esc(e.note || '')}</span></div>`;
    }
    if (e.t === 'status') {
      return `<div class="status-line s-${esc(e.state)}" id="ev-${esc(e.id)}">${esc(e.note || e.state)} · ${fmtTime(e.at)}</div>`;
    }
    return '';
  }

  function renderThread() {
    const el = $('#thread');
    const payload = state.payload;
    if (!payload) { el.innerHTML = '<div class="empty-room">Loading the room…</div>'; return; }
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    const events = payload.events || [];
    if (!events.length) {
      const roster = participantsOf().filter((p) => p.presence === 'reachable');
      el.innerHTML = `<div class="empty-room">
        <h2>The room is open.</h2>
        <p>Every participant below is a separately served local model. Ask the room one question; each present model receives the shared transcript, may answer the operator or another model, and may pass.</p>
        <p>Conversation only: nothing said here can run a command or touch a file.</p>
        <div class="roster">${roster.map((p) => `<span title="${esc(`${p.name} — ${p.host} · ${p.modelName}`)}">${portrait(p.host)}</span>`).join('')}</div>
      </div>`;
      return;
    }
    el.innerHTML = events.map(renderEvent).join('');
    if (near) { el.style.scrollBehavior = 'auto'; el.scrollTop = el.scrollHeight; el.style.scrollBehavior = ''; }
  }

  /* ---------------------------------------------------------------- render: header + composer */
  function renderHeader() {
    const r = room();
    $('#roomTitle').textContent = r ? r.title || 'The Commons' : 'The Commons';
    const st = r ? r.state : 'idle';
    const el = $('#roomState');
    el.textContent = st === 'discussing' ? 'models speaking' : st;
    el.className = `cc-state s-${st}`;
    $('#stopBtn').disabled = !running();
    $('#pauseBtn').disabled = !running() || st === 'paused';
    $('#continueBtn').disabled = running() || !state.roomId;
    $('#pauseBtn').textContent = st === 'paused' ? 'Paused' : 'Pause';
  }

  function renderComposer() {
    const busy = running();
    const reachable = participantsOf().filter((p) => p.presence === 'reachable' && !p.excluded);
    const selected = reachable.filter((p) => state.selected.has(p.id));
    const rounds = (state.settings.rounds || (room() && room().settings && room().settings.rounds) || state.defaults.rounds);
    const budget = (state.settings.budget || (room() && room().settings && room().settings.budget) || state.defaults.budget);
    $('#sendBtn').disabled = busy || !reachable.length;
    $('#input').disabled = busy || !reachable.length;
    $('#input').placeholder = busy
      ? 'Discussion running — Stop to interrupt, or wait for the round to finish…'
      : reachable.length
        ? 'Speak to the room…   @ to mention a participant'
        : 'No participant is reachable — check the strip above for each probe result';
    const who = !reachable.length ? 'no participant reachable' : selected.length ? `to ${selected.map((p) => p.name).join(', ')}` : `to all ${reachable.length} present`;
    $('#meta').textContent = `${who} · ${rounds} round${rounds === 1 ? '' : 's'} · ${budget} attempt budget`;
    $('#hint').textContent = busy
      ? 'The budget counts every inference attempt, including passes and failures. Stop aborts the in-flight request.'
      : 'Enter sends · Shift+Enter newline. Conversation only: no tools, no commands, no files.';
    $('#settings').hidden = !state.settingsOpen;
    $('#settingsBtn').setAttribute('aria-expanded', state.settingsOpen ? 'true' : 'false');
    $('#settingsBtn').classList.toggle('on', !!state.settingsOpen);
    $('#roundsSel').value = String(rounds);
    $('#budgetSel').value = String(budget);
  }

  function render() {
    renderRail();
    renderParticipants();
    renderHeader();
    renderThread();
    renderComposer();
  }

  /* ---------------------------------------------------------------- data */
  async function refreshParticipants() {
    const body = await api('/api/commons/participants');
    state.participants = body.participants || [];
    state.presence = body.presence || null;
    if (body.defaults) state.defaults = body.defaults;
  }

  async function refreshRooms() {
    const body = await api('/api/commons/rooms');
    state.rooms = body.rooms || [];
  }

  async function refreshRoom() {
    if (!state.roomId) return;
    state.payload = await api(`/api/commons/rooms/${encodeURIComponent(state.roomId)}`);
    const p = state.payload;
    const ids = new Set(p.participants.map((x) => x.id));
    for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);
    render();
  }

  function scheduleRoom() {
    if (state.refreshTimer) return;
    state.refreshTimer = setTimeout(() => {
      state.refreshTimer = 0;
      refreshRoom().catch((err) => toast(err.message));
    }, 160);
  }

  async function openRoom(id) {
    state.roomId = id;
    state.selected = new Set();
    state.settings = { rounds: null, budget: null };
    await refreshRoom();
    const url = new URL(location.href);
    url.searchParams.set('room', id);
    history.replaceState(null, '', url);
  }

  async function newRoom() {
    const body = await api('/api/commons/rooms', { method: 'POST', body: JSON.stringify({ title: 'The Commons' }) });
    await refreshRooms();
    await openRoom(body.room.id);
  }

  /* ---------------------------------------------------------------- actions */
  async function send() {
    const input = $('#input');
    const text = input.value.trim();
    if (!text || running()) return;
    if (!state.roomId) await newRoom();
    input.value = '';
    autosize();
    const body = { text };
    if (state.selected.size) body.participantIds = [...state.selected];
    if (state.settings.rounds) body.rounds = state.settings.rounds;
    if (state.settings.budget) body.budget = state.settings.budget;
    try {
      await api(`/api/commons/rooms/${encodeURIComponent(state.roomId)}/messages`, { method: 'POST', body: JSON.stringify(body) });
      await refreshRooms();
      await refreshRoom();
    } catch (err) {
      toast(err.message);
      await refreshRoom();
    }
  }

  async function control(action) {
    if (!state.roomId) return;
    try {
      await api(`/api/commons/rooms/${encodeURIComponent(state.roomId)}/${action}`, { method: 'POST' });
      await refreshRoom();
    } catch (err) {
      toast(err.message);
    }
  }

  function autosize() {
    const t = $('#input');
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight, 160)}px`;
  }

  function jump(id) {
    const el = document.getElementById(`ev-${id}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1200);
  }

  function mentionPop() {
    const input = $('#input');
    const pop = $('#mentionPop');
    const before = input.value.slice(0, input.selectionStart);
    const m = before.match(/@([A-Za-z0-9._-]*)$/);
    if (!m) { pop.hidden = true; return; }
    const token = m[1].toLowerCase();
    const picks = participantsOf()
      .filter((p) => p.presence === 'reachable')
      .filter((p) => !token || p.name.toLowerCase().startsWith(token) || p.host.toLowerCase().startsWith(token))
      .slice(0, 6);
    if (!picks.length) { pop.hidden = true; return; }
    pop.innerHTML = picks.map((p) => `<button data-mention="${esc(p.name)}" data-token="${esc(m[1])}">
      ${portrait(p.host)}<span>${esc(p.name)}</span><span class="mm">${esc(p.host)} · ${esc(p.modelName)}</span></button>`).join('');
    pop.hidden = false;
  }

  function insertMention(name, token) {
    const input = $('#input');
    const pos = input.selectionStart;
    const head = input.value.slice(0, pos);
    const start = head.lastIndexOf('@' + (token || ''));
    const next = `${input.value.slice(0, start)}@${name.replace(/\s+/g, '')} ${input.value.slice(pos)}`;
    input.value = next;
    input.focus();
    input.selectionStart = input.selectionEnd = start + name.replace(/\s+/g, '').length + 2;
    $('#mentionPop').hidden = true;
    autosize();
  }

  /* ---------------------------------------------------------------- events */
  function connect() {
    const es = new EventSource('/api/stream');
    es.addEventListener('changed', (ev) => {
      let payload = null;
      try { payload = JSON.parse(ev.data); } catch (e) { payload = null; }
      if (payload && payload.roomId) {
        if (payload.roomId === state.roomId) scheduleRoom();
        refreshRooms().then(renderRail).catch(() => {});
      }
    });
    es.onerror = () => { es.close(); setTimeout(connect, 2500); };
  }

  function bind() {
    document.addEventListener('click', (e) => {
      const ex = e.target.closest('[data-exclude]');
      if (ex) {
        const id = ex.dataset.exclude;
        const p = participantsOf().find((x) => x.id === id);
        state.selected.delete(id);
        return api(`/api/commons/participants/${encodeURIComponent(id)}/exclude`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aero-operator': '1' }, body: JSON.stringify({ excluded: !(p && p.excluded) }) })
          .then(() => refreshParticipants()).then(() => refreshRoom ? refreshRoom() : null).then(render).catch((err) => toast(err.message));
      }
      const pick = e.target.closest('[data-pick]');
      if (pick) {
        const id = pick.dataset.pick;
        if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
        return render();
      }
      const roomBtn = e.target.closest('[data-room]');
      if (roomBtn) return openRoom(roomBtn.dataset.room).catch((err) => toast(err.message));
      const jumpBtn = e.target.closest('[data-jump]');
      if (jumpBtn) return jump(jumpBtn.dataset.jump);
      const mention = e.target.closest('[data-mention]');
      if (mention) return insertMention(mention.dataset.mention, mention.dataset.token);
      if (!e.target.closest('.mention-pop')) $('#mentionPop').hidden = true;
    });

    $('#sendBtn').addEventListener('click', send);
    $('#newRoom').addEventListener('click', () => newRoom().catch((err) => toast(err.message)));
    $('#stopBtn').addEventListener('click', () => control('stop'));
    $('#pauseBtn').addEventListener('click', () => control('pause'));
    $('#continueBtn').addEventListener('click', () => control('continue'));
    $('#settingsBtn').addEventListener('click', () => {
      state.settingsOpen = !state.settingsOpen;
      renderComposer();
    });
    $('#roundsSel').addEventListener('change', (e) => { state.settings.rounds = Number(e.target.value); renderComposer(); });
    $('#budgetSel').addEventListener('change', (e) => { state.settings.budget = Number(e.target.value); renderComposer(); });
    const input = $('#input');
    input.addEventListener('input', () => { autosize(); mentionPop(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
      if (e.key === 'Escape') $('#mentionPop').hidden = true;
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') $('#mentionPop').hidden = true;
    });
  }

  function fillSelects() {
    $('#roundsSel').innerHTML = [1, 2, 3, 4].map((n) => `<option value="${n}">${n}</option>`).join('');
    $('#budgetSel').innerHTML = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => `<option value="${n}">${n} attempts</option>`).join('');
    $('#roundsSel').value = String(state.defaults.rounds);
    $('#budgetSel').value = String(state.defaults.budget);
  }

  async function boot() {
    bind();
    fillSelects();
    try {
      await refreshParticipants();
    } catch (err) {
      toast(`Participant probe failed: ${err.message}`);
    }
    await refreshRooms();
    const wanted = new URLSearchParams(location.search).get('room');
    const target = (wanted && state.rooms.some((r) => r.id === wanted) ? wanted : state.rooms.length ? state.rooms[0].id : null);
    if (target) await openRoom(target);
    else { render(); }
    connect();
    state.booted = true;
  }

  document.addEventListener('DOMContentLoaded', () => {
    boot().catch((err) => toast(err.message));
  });
})();
