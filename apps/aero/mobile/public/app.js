/* AI NATION — Aero Mobile R0.
 * One-hand companion for the running Aero R4 backends, through the mobile gateway only:
 *   /h/...        Aero R4 harness  (Agent Workspace chats: same sessions as the desktop app)
 *   /svc/<id>/... Agent Link service (rooms, turns, autonomous collaboration, tools, artifacts, approvals)
 * Nothing is stored on the phone except two UI preferences (selected service, last tab). No conversation, approval
 * or artifact is kept in localStorage or the service worker cache. Every state shown is what a backend returned. */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ identity (R4 presentation) */
  const PERSONA = {
    vale:    { name: 'Vale',    machine: 'X1',      hw: 'MINISFORUM AI X1 Pro', art: 'art/vale-192.png',    role: 'Coordinator' },
    atlas:   { name: 'Atlas',   machine: 'DESKTOP', hw: 'Desktop · RTX 3080 Ti', art: 'art/atlas-192.png',  role: 'Large researcher' },
    wren:    { name: 'Wren',    machine: 'MAC',     hw: 'Mac · M1 · Omarchy',   art: 'art/wren-192.png',    role: 'Lab brain' },
    scholar: { name: 'Scholar', machine: 'FAT MAN', hw: 'Fat Man · Dell R720xd', art: 'art/scholar-192.png', role: 'Deep reasoning' },
    msi:     { name: 'Forge',   machine: 'MSI',     hw: 'MSI GP66',             art: 'art/forge-192.png',   role: 'Rapid development, building and execution' },
    asus:    { name: 'Scout',   machine: 'ASUS',    hw: 'ASUS TUF F15',         art: 'art/scout-192.png',   role: 'Exploration, investigation and testing' },
    grok:    { name: 'Grok',    machine: null,      hw: 'external agent',       art: null,                  role: 'External agent' },
    operator:{ name: 'You',     machine: null,      hw: 'operator',             art: null },
    link:    { name: 'Agent Link', machine: null,   hw: 'system',               art: 'icons/favicon-64.png' }
  };
  const BY_MACHINE = { X1: 'vale', DESKTOP: 'atlas', MAC: 'wren', 'FAT MAN': 'scholar', DELL: 'scholar', MSI: 'msi', ASUS: 'asus' };
  const persona = (id, fallbackName) => PERSONA[id] || { name: fallbackName || id || '?', art: null, hw: '' };
  const nameOf = (id, fb) => persona(id, fb).name;
  const machineArt = (host) => (BY_MACHINE[host] ? PERSONA[BY_MACHINE[host]].art : null);

  /* ------------------------------------------------------------------ helpers */
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enc = encodeURIComponent;
  const short = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const bytes = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const ago = (iso) => {
    if (!iso) return '';
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return `${Math.round(s)}s ago`; if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`; return new Date(iso).toLocaleDateString();
  };
  const secs = (ms) => (ms == null ? '' : ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);
  const prefs = {
    get(k, d) { try { const v = localStorage.getItem('aero.m.' + k); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('aero.m.' + k, v); } catch (e) { /* private mode */ } }
  };
  function av(id, cls, fb) {
    const p = persona(id, fb);
    return p.art ? `<img class="av ${cls || ''}" src="${esc(p.art)}" alt="">` : `<span class="av ${cls || ''}">${esc((p.name || '?').slice(0, 2).toUpperCase())}</span>`;
  }
  const ICON = {
    chev: '<svg class="chev" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
    send: '<svg viewBox="0 0 24 24"><path d="M5 12h13M13 6l6 6-6 6"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    file: '<svg viewBox="0 0 24 24"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/></svg>',
    stop: '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>'
  };

  /* ------------------------------------------------------------------ API (gateway only) */
  class ApiError extends Error { constructor(msg, status, body) { super(msg); this.status = status; this.body = body; } }
  async function call(path, opts) {
    let r;
    try { r = await fetch(path, Object.assign({ credentials: 'same-origin', cache: 'no-store', redirect: 'error' }, opts || {})); }
    catch (e) { setLamp(false); throw new ApiError('Network unavailable — the gateway did not answer.', 0); }
    setLamp(r.status !== 502 && r.status !== 403);
    const text = await r.text();
    let body = null; try { body = text ? JSON.parse(text) : null; } catch (e) { body = text; }
    if (!r.ok) throw new ApiError((body && body.error) || `HTTP ${r.status}`, r.status, body);
    return body;
  }
  const get = (p) => call(p);
  const post = (p, body) => call(p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aero-mobile': '1' }, body: JSON.stringify(body || {}) });
  async function getText(p) {
    const r = await fetch(p, { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) { let e = `HTTP ${r.status}`; try { e = (await r.json()).error || e; } catch (x) { /* text */ } throw new ApiError(e, r.status); }
    return { text: await r.text(), type: r.headers.get('content-type') || '', sha: r.headers.get('x-artifact-sha256') };
  }
  const L = (svc, p) => `/svc/${enc(svc)}/api/link${p}`;
  const H = (p) => `/h${p}`;

  /* ------------------------------------------------------------------ app state */
  const S = { services: [], svc: prefs.get('svc', ''), route: { tab: prefs.get('tab', 'link') }, timer: null, gen: 0, busyTurn: null, hState: null, convCache: new Map() };
  const svcInfo = () => S.services.find((s) => s.id === S.svc) || null;

  function setLamp(ok) { const l = $('#lamp'); l.classList.toggle('ok', !!ok); l.classList.toggle('bad', !ok); }
  let toastT = null;
  function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.classList.toggle('bad', !!bad); t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3200); }

  function schedule(fn, ms) {
    clearTimeout(S.timer);
    const gen = S.gen;
    S.timer = setTimeout(async () => { if (gen !== S.gen || document.hidden) { if (gen === S.gen) schedule(fn, ms); return; } try { await fn(); } catch (e) { /* shown by fn */ } }, ms);
  }

  /* ------------------------------------------------------------------ navigation */
  function go(route, replace) {
    S.route = route; S.gen += 1; clearTimeout(S.timer);
    if (['chat', 'fleet', 'link', 'tools', 'approvals'].includes(route.tab) && !route.conv && !route.session) prefs.set('tab', route.tab);
    const h = '#' + new URLSearchParams(Object.entries(route).filter(([, v]) => v != null && v !== '')).toString();
    if (replace) history.replaceState(route, '', h); else history.pushState(route, '', h);
    render();
  }
  window.addEventListener('popstate', (e) => { S.route = e.state || routeFromHash(); S.gen += 1; render(); });
  function routeFromHash() { const q = new URLSearchParams(location.hash.slice(1)); const r = {}; for (const [k, v] of q) r[k] = v; if (!r.tab) r.tab = prefs.get('tab', 'link'); return r; }

  $$('#tabs button').forEach((b) => b.addEventListener('click', () => go({ tab: b.dataset.tab })));
  $('#topBack').addEventListener('click', () => history.back());
  $('#svcChip').addEventListener('click', () => openServicePicker());

  function chrome(title, sub, back) {
    $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.route.tab));
    $('#topBack').hidden = !back; $('#topCrest').hidden = !!back;
    $('#topTitle b').textContent = title; $('#topTitle').classList.toggle('root', !back); $('#topSub').textContent = sub || 'AI NATION';
    const s = svcInfo(); const chip = $('#svcChip');
    const showChip = ['link', 'fleet', 'tools'].includes(S.route.tab);
    chip.hidden = !showChip || !s;
    if (s) { chip.textContent = s.label; chip.classList.toggle('exp', !!s.experimental); }
  }
  function view(html, composer) { const v = $('#view'); v.classList.toggle('has-composer', !!composer); v.innerHTML = html; return v; }

  async function render() {
    const r = S.route; const gen = S.gen;
    try {
      if (r.tab === 'chat') return r.session ? await renderSession(r.session, gen) : await renderChats(gen);
      if (r.tab === 'fleet') return await renderFleet(gen);
      if (r.tab === 'tools') return await renderTools(gen);
      if (r.tab === 'approvals') return await renderApprovals(gen);
      return r.conv ? await renderRoom(r.conv, r.sub || 'chat', gen) : await renderRooms(gen);
    } catch (e) {
      if (gen !== S.gen) return;
      view(`<div class="err">${esc(e.message)}</div><button class="btn block" id="retry">Try again</button>`);
      $('#retry').onclick = () => render();
    }
  }

  /* ------------------------------------------------------------------ sheet */
  function sheet(html, wire) {
    const sh = $('#sheet'); $('#sheetBody').innerHTML = html; sh.hidden = false;
    const close = () => { sh.hidden = true; $('#sheetBody').innerHTML = ''; };
    $$('[data-close]', sh).forEach((x) => (x.onclick = close));
    if (wire) wire($('#sheetBody'), close);
    return close;
  }
  function confirmSheet({ title, body, ok, okClass, cancel }) {
    return new Promise((resolve) => {
      sheet(`<h2>${esc(title)}</h2><div class="lede">${body}</div><div class="btnrow"><button class="btn" data-x="0">${esc(cancel || 'Cancel')}</button><button class="btn ${okClass || 'primary'}" data-x="1">${esc(ok)}</button></div>`,
        (root, close) => { $$('[data-x]', root).forEach((b) => (b.onclick = () => { close(); resolve(b.dataset.x === '1'); })); $('.sheet-scrim').onclick = () => { close(); resolve(false); }; });
    });
  }

  /* ------------------------------------------------------------------ services */
  async function loadServices() {
    const r = await get('/m/services');
    S.services = r.services || [];
    if (!S.services.some((s) => s.id === S.svc && s.ok)) {
      const firstOk = S.services.find((s) => s.ok && !s.experimental) || S.services.find((s) => s.ok) || S.services[0];
      if (firstOk) S.svc = firstOk.id;
    }
    prefs.set('svc', S.svc);
    updateBadge();
    return S.services;
  }
  function openServicePicker() {
    sheet(`<h2>Agent Link service</h2><p class="lede">The same four services the desktop Aero offers. Rooms belong to the service they were created in.</p>
      ${S.services.map((s) => `<button class="opt ${s.id === S.svc ? 'on' : ''}" data-svc="${esc(s.id)}" style="width:100%;text-align:left">
        <div class="grow"><div><b>${esc(s.label)}</b> ${s.experimental ? '<span class="pill await plain">LABS · experimental</span>' : ''}</div>
        <div class="s">${esc(s.detail || '')}</div><div class="s">${s.ok ? `answering${s.version ? ' · ' + esc(s.version) : ''}${s.pendingApprovals ? ` · ${s.pendingApprovals} approval(s) waiting` : ''}` : `not answering — ${esc(s.reason)}`}</div></div>
        <span class="pill ${s.ok ? 'ok' : 'fail'}">${s.ok ? 'up' : 'down'}</span></button>`).join('')}`,
      (root, close) => $$('[data-svc]', root).forEach((b) => (b.onclick = () => { S.svc = b.dataset.svc; prefs.set('svc', S.svc); close(); go({ tab: S.route.tab === 'link' || S.route.tab === 'fleet' || S.route.tab === 'tools' ? S.route.tab : 'link' }, true); })));
  }

  /* ================================================================== AGENT LINK: rooms list */
  async function renderRooms(gen) {
    if (!S.services.length) await loadServices();
    const s = svcInfo();
    chrome('Agent Link', s ? s.label : 'no service');
    if (!s || !s.ok) {
      view(`<div class="h1">Agent Link</div>${serviceSeg()}<div class="err">${esc(s ? `${s.label} is not answering: ${s.reason}` : 'No Agent Link service is configured.')}</div>`);
      wireSeg(); return;
    }
    const [convs, agents] = await Promise.all([get(L(s.id, '/conversations')), get(L(s.id, '/agents')).catch(() => ({ agents: [] }))]);
    if (gen !== S.gen) return;
    const list = (convs.conversations || []).slice().sort((a, b) => String(b.updatedAt || b.updated || b.createdAt || '').localeCompare(String(a.updatedAt || a.updated || a.createdAt || '')));
    S.agents = agents.agents || [];
    view(`<div class="h1">Rooms</div><p class="lede">Conversations between the fleet's agents, shared with the desktop app.</p>${serviceSeg()}
      <div class="list">${list.length ? list.map(roomRow).join('') : '<div class="empty">No rooms in this service yet.</div>'}</div>
      <button class="fab" id="newRoom">${ICON.plus}New room</button>`);
    wireSeg();
    $$('[data-conv]').forEach((b) => (b.onclick = () => go({ tab: 'link', conv: b.dataset.conv })));
    $('#newRoom').onclick = () => newRoomSheet();
    schedule(() => renderRooms(gen), 8000);
  }
  function serviceSeg() {
    return `<div class="seg">${S.services.map((s) => `<button data-seg="${esc(s.id)}" class="${s.id === S.svc ? 'on' : ''} ${s.experimental ? 'exp' : ''}" ${s.ok ? '' : 'disabled'}>${esc(s.label.replace(/ — LABS$/, ''))}</button>`).join('')}</div>`;
  }
  function wireSeg() { $$('[data-seg]').forEach((b) => (b.onclick = () => { S.svc = b.dataset.seg; prefs.set('svc', S.svc); go({ tab: S.route.tab || 'link' }, true); })); }
  function roomRow(c) {
    const parts = (c.participants || []).filter((p) => p !== 'operator');
    const n = c.counters && c.counters.messages;
    return `<button class="row glass" data-conv="${esc(c.id)}"><div class="stack">${parts.slice(0, 4).map((p) => av(p, 'sm')).join('')}</div>
      <div class="grow"><div class="t">${esc(c.topic || 'Untitled')}</div><div class="s">${esc(parts.map((p) => nameOf(p)).join(', '))}${n != null ? ` · ${n} msg` : ''}</div></div>
      ${c.mode === 'labs' ? '<span class="pill await plain">LABS</span>' : ''}${c.state === 'closed' ? '<span class="pill mute plain">closed</span>' : ''}${ICON.chev}</button>`;
  }

  async function newRoomSheet(preselect) {
    const s = svcInfo(); if (!s) return;
    const [agents, fleet] = await Promise.all([get(L(s.id, '/agents')), get(L(s.id, '/fleet')).catch(() => ({ fleet: [] }))]);
    const ready = new Map((fleet.fleet || []).map((f) => [f.agent, f]));
    const ag = (agents.agents || []).filter((a) => a.kind === 'agent');
    const chosen = new Set(preselect ? [preselect] : []);
    sheet(`<h2>New room</h2><p class="lede">${esc(s.label)} · pick at least two agents.</p>
      <label class="f">Topic</label><input class="in" id="nrTopic" maxlength="200" placeholder="What is this room about?">
      <label class="f">Agents</label><div class="fleet" id="nrAgents">${ag.map((a) => {
        const f = ready.get(a.id); const up = f ? f.readiness === 'ready' : a.available !== false;
        return `<button class="mcard glass ${up ? '' : 'off'} ${chosen.has(a.id) ? 'sel' : ''}" data-ag="${esc(a.id)}"><span class="tick">✓</span>${persona(a.id).art ? `<img src="${esc(persona(a.id).art)}" alt="">` : ''}
          <span class="pill ${up ? 'ok' : 'mute'}">${up ? 'ready' : 'unavailable'}</span><div class="cap"><span class="nm">${esc(nameOf(a.id, a.name))}</span><span class="hw">${esc(persona(a.id).hw || a.device || '')}</span></div></button>`;
      }).join('')}</div>
      ${s.labs ? `<label class="switch"><span><b>LABS room</b><br><span class="tag">tools and automatic collaboration</span></span><input type="checkbox" id="nrLabs" ${s.autoCollab && s.autoCollab.enabled ? 'checked' : ''}></label>` : ''}
      <div id="nrErr"></div><div class="btnrow"><button class="btn" data-close>Cancel</button><button class="btn primary" id="nrGo">Create room</button></div>`,
      (root, close) => {
        $$('[data-ag]', root).forEach((b) => (b.onclick = () => { const id = b.dataset.ag; if (chosen.has(id)) chosen.delete(id); else chosen.add(id); b.classList.toggle('sel', chosen.has(id)); }));
        $('#nrGo', root).onclick = async () => {
          const body = { topic: $('#nrTopic', root).value.trim() || 'Mobile room', participants: [...chosen] };
          if ($('#nrLabs', root) && $('#nrLabs', root).checked) body.mode = 'labs';
          if (body.participants.length < 2) { $('#nrErr', root).innerHTML = '<div class="err">Pick at least two agents.</div>'; return; }
          try { const r = await post(L(s.id, '/conversations'), body); close(); go({ tab: 'link', conv: r.conversation.id }); }
          catch (e) { $('#nrErr', root).innerHTML = `<div class="err">${esc(e.message)}</div>`; }
        };
      });
  }

  /* ================================================================== AGENT LINK: room */
  function msgLabel(m, view) {
    if (m.via === 'operator-approved') return '<span class="tag exe">Execution result</span>';
    if (m.type === 'APPROVAL_REQUEST') return '<span class="tag req">Requested action</span>';
    if (m.sender === 'operator' && m.type === 'RESULT' && m.replyTo) {
      const art = (view.artifacts || []).find((a) => a.messageId === m.replyTo);
      const ran = art && (view.approvals || []).some((a) => a.kind === 'artifact-execution' && a.artifactId === art.id && a.decision === 'approved');
      if (ran) return '<span class="tag exe">Execution result</span>';
    }
    if (m.sender !== 'operator' && m.sender !== 'link') return '<span class="tag gen">Generated text</span>';
    return '';
  }
  function renderMessage(m, v) {
    if (m.sender === 'link' || m.interrupted) {
      return `<div class="msg sys"><div class="bub"><div class="body">${esc(m.content)}</div>${artButtons(m)}</div></div>`;
    }
    const me = m.sender === 'operator';
    return `<div class="msg ${me ? 'me' : ''}">${me ? '' : av(m.sender, 'sm')}<div class="bub">
      <div class="who">${me ? 'You' : esc(nameOf(m.sender))}<span class="to">→ ${esc(nameOf(m.recipient))}</span>${m.type && m.type !== 'MESSAGE' ? `<span class="tag">${esc(m.type)}</span>` : ''}${msgLabel(m, v)}</div>
      <div class="body">${esc(m.content)}</div>${artButtons(m)}<div class="tag" style="margin-top:4px">${esc(ago(m.at))}</div></div></div>`;
  }
  function artButtons(m) {
    const arts = m.artifacts || [];
    return arts.length ? `<div class="arts">${arts.map((a) => `<button class="artbtn" data-art="${esc(a.id)}">${ICON.file}<span>${esc(a.name)}</span><small>${esc(bytes(a.bytes))}</small></button>`).join('')}</div>` : '';
  }

  async function loadRoom(svc, id) {
    const [v, collab] = await Promise.all([get(L(svc, `/conversations/${enc(id)}`)), get(L(svc, `/conversations/${enc(id)}/collaborate`)).catch(() => ({ collaboration: null }))]);
    v.collaboration = collab.collaboration || null;
    return v;
  }

  async function renderRoom(id, sub, gen) {
    const s = svcInfo(); if (!s) { await loadServices(); return render(); }
    const v = await loadRoom(s.id, id);
    if (gen !== S.gen) return;
    if (!S.agents) S.agents = (await get(L(s.id, '/agents')).catch(() => ({ agents: [] }))).agents || [];
    const conv = v.conversation; const parts = (conv.participants || []).filter((p) => p !== 'operator' && p !== 'link');
    const co = v.collaboration; const live = co && (co.status === 'running');
    const pending = (v.approvals || []).filter((a) => a.decision === 'pending');
    chrome(short(conv.topic || 'Room', 28), `${s.label}${conv.mode === 'labs' ? ' · LABS' : ''}`, true);

    const prevScroll = $('.scroll') ? { top: $('.scroll').scrollTop, atBottom: $('.scroll').scrollHeight - $('.scroll').scrollTop - $('.scroll').clientHeight < 60, sub: S.lastSub } : null;
    const hasDraft = $('#draft') && $('#draft').value;
    const draft = hasDraft ? $('#draft').value : '';
    const recip = S.recipient && parts.includes(S.recipient) ? S.recipient : parts[0];
    S.recipient = recip; S.lastSub = sub;

    const tabs = [['chat', 'Chat', (v.messages || []).length], ['auto', co && co.mode === 'auto' ? `Auto · ${co.status}` : 'Collaborate', null], ['artifacts', 'Artifacts', (v.artifacts || []).length], ['tools', 'Tools', null], ['approvals', 'Approvals', pending.length || null]];
    let body = '';
    if (sub === 'chat') body = (v.messages || []).map((m) => renderMessage(m, v)).join('') || '<div class="empty">No messages yet. Say something, or let an agent speak.</div>';
    if (sub === 'auto') body = autoPanel(s, conv, co, parts);
    if (sub === 'artifacts') body = artifactList(v);
    if (sub === 'tools') body = await toolsForRoom(s, id, v);
    if (sub === 'approvals') body = pending.length ? pending.map((a) => approvalCard(a, s, conv)).join('') : '<div class="empty">Nothing waiting for you in this room.</div>';
    if (gen !== S.gen) return;

    const budget = v.budget || {};
    const turnsLeft = budget.turns ? budget.turns.max - budget.turns.used : null;
    const turnbar = conv.state === 'closed' ? '' : `<div class="turnbar">${parts.map((p) => {
      const pa = budget.perAgent && budget.perAgent[p];
      const busy = S.busyTurn && S.busyTurn.conv === id && S.busyTurn.agent === p;
      const why = live ? 'Automatic collaboration is running — pause or stop it first' : S.busyTurn && S.busyTurn.conv === id ? 'A turn is already running' : pa && pa.used >= pa.max ? 'turn budget used' : '';
      return `<button class="turn ${busy ? 'busy' : ''}" data-turn="${esc(p)}" ${why ? `disabled title="${esc(why)}"` : ''}>${persona(p).art ? `<img src="${esc(persona(p).art)}" alt="">` : av(p, 'sm')}<span>${busy ? 'Speaking…' : `Let ${esc(nameOf(p))} speak`}<br><small>${pa ? `${pa.used}/${pa.max} turns` : ''}</small></span></button>`;
    }).join('')}${S.busyTurn && S.busyTurn.conv === id ? '<button class="turn" id="cancelTurn">Cancel turn</button>' : ''}</div>`;

    const composer = conv.state === 'closed' ? '<div class="composer"><div class="note">This room is closed.</div></div>' : `<div class="composer">
      <div class="to">${parts.map((p) => `<button data-to="${esc(p)}" class="${p === recip ? 'on' : ''}">${persona(p).art ? `<img src="${esc(persona(p).art)}" alt="">` : ''}${esc(nameOf(p))}</button>`).join('')}</div>
      <div class="line"><textarea id="draft" rows="1" maxlength="20000" placeholder="Message ${esc(nameOf(recip))}…">${esc(draft)}</textarea><button class="send" id="sendMsg" aria-label="Send">${ICON.send}</button></div></div>`;

    view(`<div class="convhead"><div class="s">${parts.map((p) => esc(nameOf(p))).join(' · ')}${budget.messages ? ` · ${budget.messages.used}/${budget.messages.max} msg` : ''}${turnsLeft != null ? ` · ${budget.turns.used}/${budget.turns.max} turns` : ''}${live ? ' · <span class="pill busy">auto running</span>' : ''}</div></div>
      <div class="subtabs">${tabs.map(([k, label, n]) => `<button data-sub="${k}" class="${k === sub ? 'on' : ''}">${esc(label)}${n ? `<span class="cnt">${n}</span>` : ''}</button>`).join('')}<button data-sub="more">⋯</button></div>
      <div class="scroll" id="roomScroll">${body}</div>${sub === 'chat' ? turnbar + composer : ''}`, true);

    const sc = $('#roomScroll');
    if (prevScroll && prevScroll.sub === sub && !prevScroll.atBottom) sc.scrollTop = prevScroll.top; else if (sub === 'chat') sc.scrollTop = sc.scrollHeight;
    if (hasDraft) { const d = $('#draft'); d.focus(); d.setSelectionRange(d.value.length, d.value.length); }

    $$('[data-sub]').forEach((b) => (b.onclick = () => (b.dataset.sub === 'more' ? roomMenu(s, conv) : go({ tab: 'link', conv: id, sub: b.dataset.sub }, true))));
    $$('[data-art]').forEach((b) => (b.onclick = () => openArtifact(s, b.dataset.art, v)));
    $$('[data-to]').forEach((b) => (b.onclick = () => { S.recipient = b.dataset.to; $$('[data-to]').forEach((x) => x.classList.toggle('on', x === b)); $('#draft').placeholder = `Message ${nameOf(S.recipient)}…`; }));
    $$('[data-turn]').forEach((b) => (b.onclick = () => takeTurn(s, id, b.dataset.turn)));
    if ($('#cancelTurn')) $('#cancelTurn').onclick = async () => { try { await post(L(s.id, `/conversations/${enc(id)}/turns/cancel`)); toast('Cancel requested'); } catch (e) { toast(e.message, true); } };
    if ($('#draft')) autoGrow($('#draft'));
    if ($('#sendMsg')) $('#sendMsg').onclick = async () => {
      const text = $('#draft').value.trim(); if (!text) return;
      $('#sendMsg').disabled = true;
      try { await post(L(s.id, `/conversations/${enc(id)}/messages`), { recipient: S.recipient, type: 'MESSAGE', content: text }); $('#draft').value = ''; render(); }
      catch (e) { toast(e.message, true); $('#sendMsg').disabled = false; }
    };
    wireAuto(s, conv, co, parts);
    wireApprovalButtons(s);
    const fast = live || (co && co.status === 'paused') || (S.busyTurn && S.busyTurn.conv === id);
    schedule(() => renderRoom(id, sub, gen), fast ? 2500 : 6000);
  }
  function autoGrow(t) { const f = () => { t.style.height = 'auto'; t.style.height = Math.min(140, t.scrollHeight) + 'px'; }; t.addEventListener('input', f); f(); }

  async function takeTurn(s, conv, agent) {
    S.busyTurn = { conv, agent }; render();
    try {
      const r = await post(L(s.id, `/conversations/${enc(conv)}/turns`), { agent });
      toast(r && r.status === 'awaiting-approval' ? `${nameOf(agent)} is waiting for your approval` : `${nameOf(agent)} finished the turn`);
    } catch (e) {
      toast(e.status === 0 ? `Connection dropped — ${nameOf(agent)}'s turn may still be running. Re-reading the room.` : e.message, true);
    } finally { S.busyTurn = null; if (S.route.conv === conv) render(); updateBadge(); }
  }

  function roomMenu(s, conv) {
    sheet(`<h2>${esc(conv.topic)}</h2><p class="lede">${esc(s.label)} · ${esc(conv.id)}${conv.mode === 'labs' ? ' · LABS' : ''}</p>
      <dl class="kv"><dt>Participants</dt><dd>${esc((conv.participants || []).map((p) => nameOf(p)).join(', '))}</dd><dt>Created</dt><dd>${esc(ago(conv.createdAt || conv.created))}</dd><dt>State</dt><dd>${esc(conv.state || 'open')}</dd></dl>
      <div class="btnrow"><button class="btn" data-close>Done</button>${conv.state === 'closed' ? '' : '<button class="btn deny" id="closeRoom">Close room</button>'}</div>`,
      (root, close) => { if ($('#closeRoom', root)) $('#closeRoom', root).onclick = async () => { close(); if (!(await confirmSheet({ title: 'Close this room?', body: 'Agents stop taking turns here. The history stays.', ok: 'Close room', okClass: 'deny' }))) return; try { await post(L(s.id, `/conversations/${enc(conv.id)}/close`)); render(); } catch (e) { toast(e.message, true); } }; });
  }

  /* ---------- collaborate / autonomous */
  function autoPanel(s, conv, co, parts) {
    const autoOn = s.autoCollab && s.autoCollab.enabled;
    let html = '';
    if (co) {
      const isAuto = co.mode === 'auto';
      const st = co.status;
      const pill = st === 'running' ? 'busy' : st === 'paused' ? 'await' : st === 'done' ? 'ok' : st === 'error' ? 'fail' : 'mute';
      const budgetUsed = isAuto ? co.runTurns : co.turnsUsed; const budgetMax = isAuto ? co.runTurnsBudget : co.turnsBudget;
      html += `<div class="card glass"><h3>${isAuto ? 'Automatic collaboration' : co.mode === 'peer' ? 'Peer discussion' : 'Introductions'} <span class="pill ${pill}">${esc(st === 'done' ? 'run finished' : st)}</span></h3>
        ${isAuto && co.objective ? `<div class="note">${esc(co.objective)}</div>` : ''}
        <dl class="kv">${isAuto ? `<dt>Coordinator</dt><dd>${esc(nameOf(co.coordinator))}</dd><dt>Phase</dt><dd>${esc(co.phase || '—')}</dd>` : ''}<dt>Run turns</dt><dd>${esc(budgetUsed ?? '—')} / ${esc(budgetMax ?? '—')}</dd>${co.note ? `<dt>Note</dt><dd>${esc(co.note)}</dd>` : ''}${co.error ? `<dt>Error</dt><dd>${esc(co.error)}</dd>` : ''}</dl>
        ${budgetMax ? `<div class="bar"><i style="width:${Math.min(100, Math.round((100 * (budgetUsed || 0)) / budgetMax))}%"></i></div>` : ''}
        <div class="btnrow">${st === 'running' ? `${isAuto ? '<button class="btn warn" data-co="pause">Pause</button>' : ''}<button class="btn deny" data-co="stop">Stop</button>` : st === 'paused' ? '<button class="btn primary" data-co="resume">Resume</button><button class="btn deny" data-co="stop">Stop</button>' : ''}</div></div>`;
      if (isAuto) html += autoDetail(co);
      else {
        const done = co.completed || []; const sk = co.skipped || [];
        html += `<div class="card glass"><h3>Order</h3>${(co.order || []).map((a) => `<div class="mini">${av(a, 'sm')}<span class="grow">${esc(nameOf(a))}</span>${co.current === a ? '<span class="pill busy">speaking</span>' : done.includes(a) ? '<span class="pill ok">spoke</span>' : sk.find((x) => x.agent === a) ? `<span class="pill mute" title="${esc((sk.find((x) => x.agent === a) || {}).reason)}">silent</span>` : '<span class="pill mute plain">waiting</span>'}</div>`).join('')}
          ${sk.map((x) => `<div class="mini"><span class="grow">${esc(nameOf(x.agent))} stayed silent: ${esc(x.reason)}</span></div>`).join('')}</div>`;
      }
    }
    const live = co && (co.status === 'running' || co.status === 'paused');
    if (!live) {
      if (conv.state === 'closed') return html + '<div class="note">This room is closed.</div>';
      if (autoOn) {
        html += conv.mode === 'labs'
          ? `<div class="card glass"><h3>Auto collaborate</h3><p class="lede" style="margin:0 0 6px">Give the room an objective in your own words. The coordinator breaks it down, the others contribute, and the coordinator assembles a deliverable. Every gated tool call still waits for you.</p>
              <label class="f">Objective</label><textarea class="in" id="auObj" maxlength="1600" placeholder="What should the room produce?"></textarea>
              <label class="f">Coordinator</label><select class="in" id="auCoord">${parts.map((p) => `<option value="${esc(p)}">${esc(nameOf(p))}</option>`).join('')}</select>
              ${s.autoCollab.maxTurnsPerRun ? `<p class="tag" style="margin-top:8px">Budget from the service: ${esc(s.autoCollab.maxTurnsPerRun)} run turns</p>` : ''}
              <button class="btn primary block" id="auGo" style="margin-top:12px">Start automatic collaboration</button></div>`
          : '<div class="note">Automatic collaboration runs in a LABS room.</div>';
      }
      html += `<div class="card glass"><h3>Rounds</h3><p class="lede" style="margin:0 0 6px">Each agent speaks once, in order. You can stop at any time.</p>
        <div class="btnrow"><button class="btn" data-round="intro">Introductions</button><button class="btn" data-round="peer">Peer discussion</button></div></div>`;
    }
    return html;
  }
  function autoDetail(co) {
    const list = (arr, fn, empty) => (arr && arr.length ? arr.map(fn).join('') : `<div class="mini"><span class="grow tag">${empty}</span></div>`);
    const deliv = co.deliverables || [];
    let h = '';
    if (co.status !== 'running' && co.status !== 'paused') {
      h += deliv.length
        ? `<div class="card glass deliv"><h3>Deliverable <span class="pill ok plain">project output</span></h3>${deliv.map((d) => `<div class="mini">${av(d.agent, 'sm')}<span class="grow">${esc(nameOf(d.agent))}</span></div><div class="arts">${(d.artifacts || []).map((a) => `<button class="artbtn" data-art="${esc(a.id || a)}">${ICON.file}<span>${esc(a.name || a.id || a)}</span><small>${esc(bytes(a.bytes))}</small></button>`).join('')}</div>`).join('')}</div>`
        : `<div class="card glass deliv none"><h3>Finished without a deliverable</h3><div class="lede" style="margin:0">${esc(co.note || 'The run ended and the coordinator assembled no file.')}</div></div>`;
    }
    h += `<div class="card glass"><h3>Now running</h3>${list(co.running, (r) => `<div class="mini">${av(r.agent, 'sm')}<span class="grow">${esc(nameOf(r.agent))} <span class="tag">${esc(r.phase || '')}</span><br><span class="think">${r.progress ? (r.progress.phase === 'reasoning' ? 'thinking' : 'writing') + ' · ' : ''}${esc(secs(r.elapsedMs))}</span><br><span class="tag">${esc(r.reason || '')}</span></span></div>`, 'nobody is speaking')}</div>`;
    h += `<div class="card glass"><h3>Scheduled</h3>${list(co.queued, (q) => `<div class="mini">${av(q.agent, 'sm')}<span class="grow">${esc(nameOf(q.agent))}<br><span class="tag">${esc(q.reason || '')}</span></span></div>`, 'nothing scheduled')}</div>`;
    if (co.approvals && co.approvals.length) h += `<div class="card glass"><h3>Waiting for you <span class="pill await">${co.approvals.length}</span></h3>${co.approvals.map((a) => `<div class="mini">${av(a.agent, 'sm')}<span class="grow">${esc(a.subject || a.approvalId)}</span></div>`).join('')}<p class="tag">Decide them on the Approvals tab. The run never approves anything itself.</p></div>`;
    h += `<div class="card glass"><h3>Contributions</h3>${list(co.contributions, (c) => `<div class="mini">${av(c.agent, 'sm')}<span class="grow">${esc(nameOf(c.agent))} · ${esc(c.type || '')}<br>${esc(short(c.content, 160))}</span></div>${(c.artifacts || []).length ? `<div class="arts">${c.artifacts.map((a) => `<button class="artbtn" data-art="${esc(a.id)}">${ICON.file}<span>${esc(a.name)}</span></button>`).join('')}</div>` : ''}`, 'no contributions yet')}</div>`;
    if ((co.skipped || []).length || (co.malformed || []).length) h += `<div class="card glass"><h3>Silent and refused</h3>${(co.skipped || []).map((x) => `<div class="mini">${av(x.agent, 'sm')}<span class="grow">${esc(nameOf(x.agent))} stayed silent — ${esc(x.reason)}</span></div>`).join('')}${(co.malformed || []).map((x) => `<div class="mini">${av(x.agent, 'sm')}<span class="grow">${esc(nameOf(x.agent))} protocol failure — ${esc(x.reason)}</span></div>`).join('')}</div>`;
    return h;
  }
  function wireAuto(s, conv, co, parts) {
    const base = `/conversations/${enc(conv.id)}/collaborate`;
    $$('[data-co]').forEach((b) => (b.onclick = async () => {
      const act = b.dataset.co;
      if (act === 'stop' && !(await confirmSheet({ title: 'Stop this run?', body: 'Stop closes the run. Starting again needs a new run.', ok: 'Stop run', okClass: 'deny' }))) return;
      try { await post(L(s.id, `${base}/${act}`)); render(); } catch (e) { toast(e.message, true); }
    }));
    $$('[data-round]').forEach((b) => (b.onclick = async () => { try { await post(L(s.id, base), { mode: b.dataset.round, agents: parts }); go({ tab: 'link', conv: conv.id, sub: 'auto' }, true); } catch (e) { toast(e.message, true); } }));
    if ($('#auGo')) $('#auGo').onclick = async () => {
      const objective = $('#auObj').value.trim(); if (!objective) { toast('Write the objective first', true); return; }
      const coordinator = $('#auCoord').value;
      if (!(await confirmSheet({ title: 'Start automatic collaboration?', body: `<b>${esc(nameOf(coordinator))}</b> coordinates. Agents take turns on their own until the run budget is spent or the deliverable is assembled. Gated tool calls still wait for you.`, ok: 'Start' }))) return;
      try { await post(L(s.id, base), { mode: 'auto', objective, coordinator }); render(); } catch (e) { toast(e.message, true); }
    };
  }

  /* ---------- artifacts */
  function originLabel(a, v) {
    const o = String(a.origin || '');
    if (o.startsWith('agent:')) return `generated by ${nameOf(o.slice(6))} · model output`;
    if (o.startsWith('tool:') || a.tool) return `written by ${esc(a.tool || o.slice(5))} · tool execution`;
    if (o === 'operator') return 'added by you';
    if (o.startsWith('work')) return 'work file';
    const m = (v.messages || []).find((x) => x.id === a.messageId);
    return m ? `carried by ${nameOf(m.sender)}'s message` : o || 'origin not recorded';
  }
  function artifactList(v) {
    const arts = (v.artifacts || []).slice().reverse();
    if (!arts.length) return '<div class="empty">No artifacts in this room.</div>';
    return `<div class="list">${arts.map((a) => `<button class="row glass" data-art="${esc(a.id)}">${ICON.file}<div class="grow"><div class="t">${esc(a.name)}</div><div class="s">${esc(bytes(a.bytes))} · ${esc(a.kind || '')} · ${esc(originLabel(a, v))}</div><div class="s mono">sha256 ${esc(String(a.sha256 || '').slice(0, 16))}…</div></div>${ICON.chev}</button>`).join('')}</div>`;
  }
  async function openArtifact(s, artId, v) {
    const meta = (v && (v.artifacts || []).find((a) => a.id === artId)) || { id: artId, name: artId };
    const msg = v && (v.messages || []).find((m) => m.id === meta.messageId);
    const ran = v && (v.approvals || []).find((a) => a.kind === 'artifact-execution' && a.artifactId === artId && a.decision === 'approved');
    const close = sheet(`<h2>${esc(meta.name)}</h2><p class="lede">${esc(bytes(meta.bytes))} · ${esc(meta.kind || '')}</p>
      <dl class="kv"><dt>Origin</dt><dd>${esc(v ? originLabel(meta, v) : '—')}</dd>${msg ? `<dt>Message</dt><dd>#${esc(msg.seq)} ${esc(nameOf(msg.sender))} → ${esc(nameOf(msg.recipient))}</dd>` : ''}<dt>sha256</dt><dd class="mono">${esc(meta.sha256 || '—')}</dd>${meta.at ? `<dt>Created</dt><dd>${esc(new Date(meta.at).toLocaleString())}</dd>` : ''}${ran ? `<dt>Run</dt><dd>Run once after operator approval ${esc(ran.id)}</dd>` : ''}</dl>
      <div id="artBody"><div class="empty">Loading…</div></div>
      <div class="btnrow"><button class="btn" data-close>Close</button>${/python/.test(meta.kind || '') || /\.py$/.test(meta.name || '') ? '<button class="btn warn" id="artRun">Request run…</button>' : ''}</div>`);
    try {
      const r = await getText(L(s.id, `/artifacts/${enc(artId)}`));
      const okSha = meta.sha256 && r.sha ? (meta.sha256 === r.sha ? '<span class="pill ok plain">sha256 matches record</span>' : '<span class="pill fail plain">sha256 differs from record</span>') : '';
      $('#artBody').innerHTML = `${okSha}${r.type.startsWith('application/octet-stream') ? '<div class="note">Binary content — not shown.</div>' : `<pre>${esc(r.text.slice(0, 200000))}</pre>`}`;
    } catch (e) { if ($('#artBody')) $('#artBody').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    if ($('#artRun')) $('#artRun').onclick = async () => {
      close();
      if (!(await confirmSheet({ title: `Request a run of ${meta.name}?`, body: 'This only creates an approval request. Nothing runs until you approve it on the Approvals tab.', ok: 'Request approval', okClass: 'warn' }))) return;
      try { await post(L(s.id, `/conversations/${enc(v.conversation.id)}/execute`), { artifactId: artId }); toast('Approval requested — see Approvals'); updateBadge(); } catch (e) { toast(e.message, true); }
    };
  }

  /* ---------- tools activity */
  const TOOL_KINDS = /^(tool-|collab-turn-timeout)/;
  function toolRow(a) {
    const state = a.kind === 'tool-call' ? (a.exit === 0 ? 'completed' : a.exit != null ? `exit ${a.exit}` : 'called') : a.kind.replace('tool-', '');
    const pill = /completed|result/.test(state) ? 'ok' : /refused|denied|failed|exit/.test(state) ? 'fail' : /await/.test(state) ? 'await' : 'busy';
    const detail = a.kind === 'tool-result' ? [a.stdout, a.stderr].filter(Boolean).join('\n') : a.reason || (a.args ? JSON.stringify(a.args, null, 1) : '');
    return `<div class="toolcard"><div class="hd"><span>${av(a.agent, 'sm')}</span><span class="grow" style="flex:1"><b>${esc(nameOf(a.agent))}</b> · <code>${esc(a.tool || a.kind)}</code><br><span class="tag">${esc(ago(a.at))}${a.authorizedBy ? ' · ' + esc(a.authorizedBy) : ''}${a.durationMs != null ? ' · ' + esc(a.durationMs) + ' ms' : ''}</span></span><span class="pill ${pill}">${esc(state)}</span></div>
      ${detail ? `<pre>${esc(short(detail, 1500))}</pre>` : ''}${(a.artifacts || []).length ? `<div class="tag" style="margin-top:6px">created ${a.artifacts.map((x) => esc(x.name)).join(', ')}</div>` : ''}</div>`;
  }
  async function toolsForRoom(s, id) {
    const act = await get(L(s.id, '/activity?limit=400')).catch(() => ({ activity: [] }));
    const rows = (act.activity || []).filter((a) => a.conversation === id && TOOL_KINDS.test(a.kind) && a.kind !== 'tool-trimmed').reverse();
    return rows.length ? rows.map(toolRow).join('') : '<div class="empty">No tool activity in this room.</div>';
  }

  /* ================================================================== TOOLS tab (Collective Tools activity) */
  async function renderTools(gen) {
    if (!S.services.length) await loadServices();
    const s = svcInfo(); chrome('Tools', s ? s.label : '');
    if (!s || !s.ok) { view(`<div class="h1">Tools</div>${serviceSeg()}<div class="err">${esc(s ? s.reason : 'no service')}</div>`); wireSeg(); return; }
    const filter = S.toolFilter || 'tools';
    const [act, convs] = await Promise.all([get(L(s.id, '/activity?limit=300')), get(L(s.id, '/conversations')).catch(() => ({ conversations: [] }))]);
    if (gen !== S.gen) return;
    const topic = new Map((convs.conversations || []).map((c) => [c.id, c.topic]));
    const all = (act.activity || []).slice().reverse();
    const pick = { tools: (a) => TOOL_KINDS.test(a.kind) && a.kind !== 'tool-trimmed', turns: (a) => /^turn-/.test(a.kind), collab: (a) => /^collab-/.test(a.kind), all: () => true }[filter];
    const rows = all.filter(pick).slice(0, 120);
    view(`<div class="h1">Collective Tools</div><p class="lede">What the agents actually ran, refused or were denied, as the service recorded it.</p>${serviceSeg()}
      <div class="seg">${[['tools', 'Tool calls'], ['turns', 'Turns'], ['collab', 'Collaboration'], ['all', 'Everything']].map(([k, l]) => `<button data-tf="${k}" class="${k === filter ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${rows.length ? rows.map((a) => `<div data-goconv="${esc(a.conversation || '')}">${filter === 'tools' ? toolRow(a) : `<div class="toolcard"><div class="hd"><span>${a.agent ? av(a.agent, 'sm') : ''}</span><span style="flex:1"><b>${esc(a.kind)}</b>${a.agent ? ' · ' + esc(nameOf(a.agent)) : ''}<br><span class="tag">${esc(ago(a.at))}</span></span></div>${a.reason || a.note || a.objective ? `<div class="tag" style="text-transform:none">${esc(short(a.reason || a.note || a.objective, 300))}</div>` : ''}</div>`}
        ${a.conversation ? `<div class="tag" style="margin:-8px 4px 12px">in “${esc(short(topic.get(a.conversation) || a.conversation, 50))}” — tap to open</div>` : ''}</div>`).join('') : '<div class="empty">No activity of this kind yet.</div>'}`);
    wireSeg();
    $$('[data-tf]').forEach((b) => (b.onclick = () => { S.toolFilter = b.dataset.tf; render(); }));
    $$('[data-goconv]').forEach((d) => d.dataset.goconv && (d.onclick = () => go({ tab: 'link', conv: d.dataset.goconv })));
    schedule(() => renderTools(gen), 8000);
  }

  /* ================================================================== FLEET */
  async function renderFleet(gen) {
    if (!S.services.length) await loadServices();
    let s = svcInfo();
    chrome('Fleet', s ? s.label : '');
    let fl = null; let err = null;
    for (const cand of [s, ...S.services.filter((x) => x !== s && x.ok)]) {
      if (!cand || !cand.ok) continue;
      try { fl = await get(L(cand.id, '/fleet')); s = cand; break; } catch (e) { err = e; }
    }
    const engines = await get(H('/api/fleet')).catch(() => null);
    if (gen !== S.gen) return;
    if (!fl) { view(`<div class="h1">Fleet</div><div class="err">${esc(err ? err.message : 'No Agent Link service reports a fleet.')}</div>`); return; }
    const hostState = new Map(((engines && engines.hosts) || []).map((h) => [h.host, h]));
    S.fleet = fl.fleet || [];
    view(`<div class="h1">Fleet</div><p class="lede">Six machines, as ${esc(s.label)} sees them${engines ? ' and as the Aero harness reports their engines' : ''}. Read-only: no Start / Stop from the phone.</p>
      <div class="fleet">${S.fleet.map((f) => {
        const id = f.agent || BY_MACHINE[f.machine]; const p = persona(id, f.agentName);
        const up = f.readiness === 'ready'; const eng = hostState.get(f.machine === 'FAT MAN' ? 'DELL' : f.machine);
        return `<button class="mcard glass ${up ? '' : 'off'}" data-machine="${esc(f.machine)}">${p.art || machineArt(f.machine) ? `<img src="${esc(p.art || machineArt(f.machine))}" alt="">` : ''}
          <span class="pill ${up ? 'ok' : f.readiness === 'unregistered' ? 'mute' : 'fail'}">${esc(f.readiness)}</span>
          <div class="cap"><span class="nm">${esc(p.name)}</span><span class="hw">${esc(p.hw || f.hardware || f.machine)}</span><span class="md">${esc(f.model || f.preferredModel || '—')}${f.ctx ? ` · ${f.ctx} ctx` : ''}</span>${eng ? `<span class="hw">engine · ${esc(eng.availability)}</span>` : ''}</div></button>`;
      }).join('')}</div>`);
    $$('[data-machine]').forEach((b) => (b.onclick = () => machineSheet(s, S.fleet.find((f) => f.machine === b.dataset.machine), hostState)));
    schedule(() => renderFleet(gen), 15000);
  }
  function machineSheet(s, f, hostState) {
    const id = f.agent || BY_MACHINE[f.machine]; const p = persona(id, f.agentName);
    const eng = hostState.get(f.machine === 'FAT MAN' ? 'DELL' : f.machine);
    sheet(`<div style="display:flex;gap:14px;align-items:center">${p.art ? `<img class="av" style="width:72px;height:72px" src="${esc(p.art)}" alt="">` : ''}<div><h2 style="font-family:var(--card);color:var(--copper-2)">${esc(p.name)}</h2><div class="lede" style="margin:0">${esc(p.role || f.role || '')}</div></div></div>
      <dl class="kv" style="margin-top:12px"><dt>Machine</dt><dd>${esc(f.name || f.machine)} · ${esc(p.hw || f.hardware || '')}</dd><dt>Address</dt><dd>${esc(f.addr || '—')}</dd><dt>Model</dt><dd>${esc(f.model || '—')}${f.modelStatus ? ` (${esc(f.modelStatus)})` : ''}</dd>
        <dt>Context</dt><dd>${esc(f.ctx || f.contextLimit || '—')}${f.ctxShort ? ' · short' : ''}</dd><dt>Readiness</dt><dd>${esc(f.readiness)}${f.detail ? ' — ' + esc(f.detail) : ''}</dd><dt>Tools</dt><dd>${esc((f.tools || []).join(', ') || 'none')}</dd><dt>Authority</dt><dd>${esc(f.authority || '—')}</dd>
        ${eng ? `<dt>Engine</dt><dd>${esc(eng.availability)}${eng.limitation ? ' · ' + esc(eng.limitation) : ''}</dd>` : ''}${f.hardwareNote ? `<dt>Note</dt><dd>${esc(f.hardwareNote)}</dd>` : ''}</dl>
      <div class="btnrow"><button class="btn" id="msChat">Chat on this machine</button><button class="btn primary" id="msRoom" ${f.agent ? '' : 'disabled'}>Room with ${esc(p.name)}</button></div>`,
      (root, close) => {
        $('#msRoom', root).onclick = () => { close(); S.route = { tab: 'link' }; history.pushState(S.route, '', '#tab=link'); render().then(() => newRoomSheet(f.agent)); };
        $('#msChat', root).onclick = () => { close(); go({ tab: 'chat' }); setTimeout(() => newChatSheet(f.machine === 'FAT MAN' ? 'DELL' : f.machine), 150); };
      });
  }

  /* ================================================================== CHAT (Agent Workspace sessions on the R4 harness) */
  async function harnessState(sessionId) { const st = await get(H(`/api/state${sessionId ? `?sessionId=${enc(sessionId)}` : ''}`)); S.hState = st; return st; }
  const modelById = (st, id) => ((st && st.registry && st.registry.models) || []).find((m) => m.id === id);
  async function renderChats(gen) {
    chrome('Chat', 'Agent Workspace · shared with desktop');
    const st = await harnessState();
    if (gen !== S.gen) return;
    const running = new Set((st.running || []).map((r) => r.sessionId));
    const list = st.sessions || [];
    view(`<div class="h1">Chats</div><p class="lede">One agent, one model. The same Agent Workspace sessions the desktop Aero shows.</p>
      <div class="list">${list.length ? list.map((m) => {
        const mod = modelById(st, m.modelId); const ag = (st.agents || []).find((a) => a.id === m.agentId);
        const host = mod && mod.host;
        return `<button class="row glass" data-ses="${esc(m.id)}">${machineArt(host) ? `<img class="av" src="${esc(machineArt(host))}" alt="">` : `<span class="av">${esc((ag && ag.glyph) || 'AI')}</span>`}
          <div class="grow"><div class="t">${esc(m.title || 'Chat')}</div><div class="s">${esc(ag ? ag.name : m.agentId || 'agent')} · ${esc(mod ? `${mod.name} on ${host}` : m.modelId || 'no model')} · ${esc(ago(m.updated))}</div></div>
          ${running.has(m.id) ? '<span class="pill busy">running</span>' : ''}${ICON.chev}</button>`;
      }).join('') : '<div class="empty">No chats yet.</div>'}</div>
      <button class="fab" id="newChat">${ICON.plus}New chat</button>`);
    $$('[data-ses]').forEach((b) => (b.onclick = () => go({ tab: 'chat', session: b.dataset.ses })));
    $('#newChat').onclick = () => newChatSheet();
    schedule(() => renderChats(gen), 8000);
  }
  async function newChatSheet(hostFilter) {
    const st = S.hState || (await harnessState());
    const models = ((st.registry && st.registry.models) || []).filter((m) => m.kind === 'chat');
    const agents = st.agents || [];
    let agentId = (agents[0] || {}).id; let modelId = null;
    const runnable = (m) => m.state === 'RESIDENT';
    const pickDefault = () => {
      const a = agents.find((x) => x.id === agentId);
      const pref = a && models.find((m) => m.id === a.modelId && runnable(m) && (!hostFilter || m.host === hostFilter));
      const any = models.find((m) => runnable(m) && (!hostFilter || m.host === hostFilter));
      modelId = (pref || any || {}).id || null;
    };
    pickDefault();
    const draw = (root) => {
      $('#ncAgents', root).innerHTML = agents.map((a) => `<button class="opt ${a.id === agentId ? 'on' : ''}" data-na="${esc(a.id)}" style="width:100%;text-align:left"><div class="grow"><b>${esc(a.name)}</b><div class="s">${esc(a.role || '')}</div></div><span class="pill plain ${a.authority === 'gated' ? 'await' : 'mute'}">${esc(a.authority || '')}</span></button>`).join('');
      $('#ncModels', root).innerHTML = models.filter((m) => !hostFilter || m.host === hostFilter).map((m) => `<button class="opt ${m.id === modelId ? 'on' : ''}" data-nm="${esc(m.id)}" ${runnable(m) ? '' : 'aria-disabled="true"'} style="width:100%;text-align:left">${machineArt(m.host) ? `<img class="av sm" src="${esc(machineArt(m.host))}" alt="">` : ''}<div class="grow"><b>${esc(m.name)}</b> <span class="tag">${esc(nameOf(BY_MACHINE[m.host], m.host))} · ${esc(m.host)}</span><div class="s">${esc(runnable(m) ? m.detail || '' : m.stateNote || m.state)}</div></div><span class="pill ${runnable(m) ? 'ok' : 'mute'}">${esc(m.state)}</span></button>`).join('') || '<div class="note">No conversational model is configured for this machine.</div>';
      $$('[data-na]', root).forEach((b) => (b.onclick = () => { agentId = b.dataset.na; pickDefault(); draw(root); }));
      $$('[data-nm]', root).forEach((b) => (b.onclick = () => { if (b.getAttribute('aria-disabled')) return; modelId = b.dataset.nm; draw(root); }));
      $('#ncGo', root).disabled = !agentId || !modelId;
    };
    sheet(`<h2>New chat</h2><p class="lede">${hostFilter ? `Models on ${esc(nameOf(BY_MACHINE[hostFilter], hostFilter))}. ` : ''}Only models that are loaded right now can answer.</p>
      <label class="f">Agent</label><div id="ncAgents"></div><label class="f">Model</label><div id="ncModels"></div>
      <label class="f">First message</label><textarea class="in" id="ncText" maxlength="20000" placeholder="Ask something…"></textarea><div id="ncErr"></div>
      <div class="btnrow"><button class="btn" data-close>Cancel</button><button class="btn primary" id="ncGo">Start chat</button></div>`,
      (root, close) => {
        draw(root);
        $('#ncGo', root).onclick = async () => {
          const text = $('#ncText', root).value.trim();
          try {
            const r = await post(H('/api/sessions'), { title: text ? short(text, 60) : 'Mobile chat', agentId, modelId, kind: 'chat' });
            if (text) await post(H(`/api/sessions/${enc(r.meta.id)}/tasks`), { text });
            close(); go({ tab: 'chat', session: r.meta.id });
          } catch (e) { $('#ncErr', root).innerHTML = `<div class="err">${esc(e.message)}</div>`; }
        };
      });
  }
  function sessionEvent(ev, meta, st, sid) {
    if (ev.t === 'user') return `<div class="msg me"><div class="bub"><div class="who">You</div><div class="body">${esc(ev.text)}</div></div></div>`;
    if (ev.t === 'assistant') {
      const mod = modelById(st, ev.modelId); const host = mod && mod.host;
      return `<div class="msg">${machineArt(host) ? `<img class="av sm" src="${esc(machineArt(host))}" alt="">` : av(null, 'sm', 'AI')}<div class="bub"><div class="who">${esc(((st.agents || []).find((a) => a.id === ev.agentId) || {}).name || 'Agent')}<span class="to">${esc(mod ? `${mod.name} · ${host}` : ev.modelId || '')}</span><span class="tag gen">Generated text</span></div>
        ${ev.thinkingLive || (ev.streaming && !ev.text) ? '<div class="think">thinking…</div>' : ''}<div class="body">${esc(ev.text || '')}</div>${ev.streaming && ev.text ? '<div class="think">writing…</div>' : ''}</div></div>`;
    }
    if (ev.t === 'tool') {
      const pill = { awaiting: 'await', pending: 'busy', running: 'busy', done: 'ok', completed: 'ok', ok: 'ok', denied: 'fail', failed: 'fail', error: 'fail' }[ev.state] || 'mute';
      const out = [ev.output, ev.result && typeof ev.result === 'string' ? ev.result : ev.result ? JSON.stringify(ev.result) : '', ev.error].filter(Boolean).join('\n');
      return `<div class="toolcard"><div class="hd"><span><code>${esc(ev.tool)}</code> <span class="tag">${ev.state === 'awaiting' ? 'Requested action' : 'tool'}</span></span><span class="pill ${pill}">${esc(ev.state)}</span></div><pre>${esc(short(JSON.stringify(ev.args || {}, null, 1), 1500))}</pre>${out ? `<pre>${esc(short(out, 3000))}</pre>` : ''}
        ${ev.state === 'awaiting' ? `<div class="btnrow"><button class="btn deny" data-auth="${esc(ev.id)}" data-ok="0">Deny</button><button class="btn ok" data-auth="${esc(ev.id)}" data-ok="1">Approve once</button></div>` : ''}</div>`;
    }
    if (ev.t === 'artifact') return `<div class="msg sys"><div class="bub"><div class="tag">${ev.kind ? esc(ev.kind) + ' · ' : ''}file</div><div class="arts"><button class="artbtn" data-sart="${esc(ev.path)}">${ICON.file}<span>${esc(ev.path)}</span><small>${esc(bytes(ev.bytes))}</small></button></div></div></div>`;
    if (ev.t === 'status') return ev.note || ev.state ? `<div class="msg sys"><div class="bub"><div class="body">${ev.state && ev.state !== 'note' ? `<span class="pill ${ev.state === 'failed' || ev.state === 'unavailable' ? 'fail' : 'mute'} plain">${esc(ev.state)}</span> ` : ''}${esc(ev.note || '')}</div></div></div>` : '';
    return '';
  }
  async function renderSession(sid, gen) {
    const [fresh, ses] = await Promise.all([harnessState(), get(H(`/api/sessions/${enc(sid)}`))]);
    if (gen !== S.gen) return;
    const meta = ses.meta; const mod = modelById(fresh, meta.modelId);
    const running = (fresh.running || []).some((r) => r.sessionId === sid);
    chrome(short(meta.title || 'Chat', 28), mod ? `${mod.name} · ${mod.host}` : meta.modelId || '', true);
    const sc0 = $('#sesScroll'); const keep = sc0 && sc0.scrollHeight - sc0.scrollTop - sc0.clientHeight > 60 ? sc0.scrollTop : null;
    const draft = $('#draft') ? $('#draft').value : '';
    view(`<div class="convhead"><div class="s">${esc(((fresh.agents || []).find((a) => a.id === meta.agentId) || {}).name || meta.agentId)} · ${esc(mod ? `${mod.name} on ${mod.host} · ${mod.state}` : 'model not in registry')}${running ? ' · <span class="pill busy">running</span>' : ''}</div></div>
      <div class="scroll" id="sesScroll">${(ses.events || []).map((e) => sessionEvent(e, meta, fresh, sid)).join('') || '<div class="empty">Say something to start.</div>'}</div>
      <div class="composer"><div class="line"><textarea id="draft" rows="1" maxlength="20000" placeholder="${running ? 'Working…' : 'Message'}">${esc(draft)}</textarea>${running ? `<button class="send" id="stopTask" aria-label="Stop" style="background:var(--fail)">${ICON.stop}</button>` : `<button class="send" id="sendTask" aria-label="Send">${ICON.send}</button>`}</div></div>`, true);
    const sc = $('#sesScroll'); sc.scrollTop = keep != null ? keep : sc.scrollHeight;
    autoGrow($('#draft'));
    if ($('#sendTask')) $('#sendTask').onclick = async () => { const text = $('#draft').value.trim(); if (!text) return; $('#sendTask').disabled = true; try { await post(H(`/api/sessions/${enc(sid)}/tasks`), { text }); $('#draft').value = ''; render(); } catch (e) { toast(e.message, true); $('#sendTask').disabled = false; } };
    if ($('#stopTask')) $('#stopTask').onclick = async () => { try { await post(H(`/api/sessions/${enc(sid)}/stop`)); toast('Stop requested'); render(); } catch (e) { toast(e.message, true); } };
    $$('[data-auth]').forEach((b) => (b.onclick = () => decideSessionTool(sid, b.dataset.auth, b.dataset.ok === '1', (ses.events || []).find((e) => e.id === b.dataset.auth))));
    $$('[data-sart]').forEach((b) => (b.onclick = () => openSessionArtifact(sid, b.dataset.sart, (ses.events || []).find((e) => e.path === b.dataset.sart))));
    schedule(() => renderSession(sid, gen), running ? 2000 : 6000);
  }
  async function decideSessionTool(sid, eventId, approve, ev) {
    if (approve && !(await confirmSheet({ title: `Approve ${ev ? ev.tool : 'this tool call'} once?`, body: `<pre>${esc(short(JSON.stringify((ev && ev.args) || {}, null, 1), 1200))}</pre>Runs exactly this call, once, in the session workspace.`, ok: 'Approve once', okClass: 'ok' }))) return;
    try { await post(H(`/api/sessions/${enc(sid)}/authorize`), { eventId, approve }); toast(approve ? 'Approved' : 'Denied'); updateBadge(); render(); } catch (e) { toast(e.message, true); }
  }
  async function openSessionArtifact(sid, p, ev) {
    sheet(`<h2>${esc(String(p).split('/').pop())}</h2><p class="lede">${esc(p)} · ${esc(bytes(ev && ev.bytes))}</p><dl class="kv"><dt>sha256</dt><dd class="mono">${esc((ev && ev.sha) || '—')}</dd></dl><div id="artBody"><div class="empty">Loading…</div></div><div class="btnrow"><button class="btn" data-close>Close</button></div>`);
    try { const r = await getText(H(`/api/sessions/${enc(sid)}/artifacts/${String(p).split('/').map(enc).join('/')}`)); $('#artBody').innerHTML = r.type.startsWith('image/') ? '<div class="note">Image file — open it on the desktop.</div>' : r.type.startsWith('application/octet-stream') ? '<div class="note">Binary content — not shown.</div>' : `<pre>${esc(r.text.slice(0, 200000))}</pre>`; }
    catch (e) { $('#artBody').innerHTML = ev && ev.content ? `<div class="note">Preview recorded in the session:</div><pre>${esc(ev.content)}</pre>` : `<div class="err">${esc(e.message)}</div>`; }
  }

  /* ================================================================== APPROVALS (all services + running chats) */
  function parseDetail(a) { try { return typeof a.detail === 'string' && a.detail.trim().startsWith('{') ? JSON.parse(a.detail) : null; } catch (e) { return null; } }
  function approvalCard(a, s, conv) {
    const d = parseDetail(a);
    const who = a.agentId || a.requestedBy;
    const kind = a.kind === 'tool-call' ? `tool call · ${a.tool}` : a.kind === 'artifact-execution' ? 'run generated code' : a.kind === 'external-agent-turn' ? 'external agent turn' : a.kind;
    return `<div class="card glass"><h3><span style="display:flex;gap:8px;align-items:center">${av(who, 'sm')}${esc(nameOf(who))}</span><span class="pill await">${esc(kind)}</span></h3>
      <div style="font-size:14px;margin-bottom:6px">${esc(a.subject || '')}</div>
      ${a.args ? `<pre>${esc(short(JSON.stringify(a.args, null, 1), 1500))}</pre>` : ''}
      ${d ? `<dl class="kv" style="margin-top:8px">${d.workspace ? `<dt>Workspace</dt><dd class="mono">${esc(d.workspace)}</dd>` : ''}${d.reason ? `<dt>Why asked</dt><dd>${esc(d.reason)}</dd>` : ''}</dl>` : a.detail ? `<div class="lede" style="margin:6px 0 0">${esc(short(a.detail, 600))}</div>` : ''}
      <div class="tag" style="margin-top:8px">${esc(s.label)}${conv ? ' · ' + esc(short(conv.topic, 40)) : ''} · ${esc(ago(a.at))}</div>
      <div class="btnrow"><button class="btn deny" data-decide="${esc(a.id)}" data-svcid="${esc(s.id)}" data-ok="0">Deny</button><button class="btn ok" data-decide="${esc(a.id)}" data-svcid="${esc(s.id)}" data-ok="1">Approve</button></div></div>`;
  }
  function wireApprovalButtons(s0) {
    $$('[data-decide]').forEach((b) => (b.onclick = async () => {
      const svc = b.dataset.svcid || (s0 && s0.id); const approve = b.dataset.ok === '1';
      const card = b.closest('.card'); const subject = card ? $('div', card).textContent : '';
      if (!(await confirmSheet({ title: approve ? 'Approve this once?' : 'Deny this request?', body: `${esc(subject)}<br><span class="tag">${approve ? 'Approval covers exactly this request, once. No standing permission is created.' : 'The agent is told it was denied.'}</span>`, ok: approve ? 'Approve' : 'Deny', okClass: approve ? 'ok' : 'deny' }))) return;
      b.disabled = true;
      try {
        const r = await post(L(svc, `/approvals/${enc(b.dataset.decide)}`), { decision: approve ? 'approve' : 'deny' });
        const ex = r.toolExecution || r.execution;
        toast(approve ? (ex ? `Approved · ${ex.status || (ex.exit != null ? 'exit ' + ex.exit : 'ran')}` : 'Approved') : 'Denied');
      } catch (e) { toast(e.status === 0 ? 'Connection dropped — re-reading to see whether the decision landed.' : e.message, true); }
      updateBadge(); render();
    }));
  }
  async function gatherApprovals() {
    if (!S.services.length) await loadServices();
    const out = [];
    await Promise.all(S.services.filter((s) => s.ok).map(async (s) => {
      const [ap, convs] = await Promise.all([get(L(s.id, '/approvals')).catch(() => ({ approvals: [] })), get(L(s.id, '/conversations')).catch(() => ({ conversations: [] }))]);
      const cm = new Map((convs.conversations || []).map((c) => [c.id, c]));
      for (const a of ap.approvals || []) if (a.decision === 'pending') out.push({ type: 'link', a, s, conv: cm.get(a.conversation) });
    }));
    const st = await get(H('/api/state')).catch(() => null);
    if (st) {
      for (const r of st.running || []) {
        const ses = await get(H(`/api/sessions/${enc(r.sessionId)}`)).catch(() => null);
        if (!ses) continue;
        for (const ev of ses.events || []) if (ev.t === 'tool' && ev.state === 'awaiting') out.push({ type: 'session', ev, meta: ses.meta });
      }
    }
    out.sort((x, y) => String((y.a || y.ev).at || '').localeCompare(String((x.a || x.ev).at || '')));
    return out;
  }
  async function renderApprovals(gen) {
    chrome('Approvals', 'everything waiting for you');
    const items = await gatherApprovals();
    if (gen !== S.gen) return;
    setBadge(items.length);
    view(`<div class="h1">Approvals</div><p class="lede">Every gated action across the four Agent Link services and your running chats. Nothing runs until you decide.${S.login ? ` Deciding as <b>${esc(S.login)}</b>.` : ''}</p>
      ${items.length ? items.map((it) => it.type === 'link' ? approvalCard(it.a, it.s, it.conv) + (it.conv ? `<div class="tag" style="margin:-4px 6px 14px"><a href="#" data-open="${esc(it.s.id)}|${esc(it.conv.id)}" style="color:var(--ice)">Open room</a></div>` : '')
        : `<div class="card glass"><h3><span>Chat · ${esc(short(it.meta.title, 30))}</span><span class="pill await">tool call · ${esc(it.ev.tool)}</span></h3><pre>${esc(short(JSON.stringify(it.ev.args || {}, null, 1), 1500))}</pre><div class="btnrow"><button class="btn deny" data-sauth="${esc(it.meta.id)}|${esc(it.ev.id)}" data-ok="0">Deny</button><button class="btn ok" data-sauth="${esc(it.meta.id)}|${esc(it.ev.id)}" data-ok="1">Approve once</button></div></div>`).join('')
        : '<div class="empty">Nothing is waiting for you.</div>'}`);
    wireApprovalButtons();
    $$('[data-sauth]').forEach((b) => (b.onclick = () => { const [sid, evId] = b.dataset.sauth.split('|'); const it = items.find((x) => x.type === 'session' && x.ev.id === evId); decideSessionTool(sid, evId, b.dataset.ok === '1', it && it.ev); }));
    $$('[data-open]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); const [svc, conv] = a.dataset.open.split('|'); S.svc = svc; prefs.set('svc', svc); go({ tab: 'link', conv, sub: 'approvals' }); }));
    schedule(() => renderApprovals(gen), 6000);
  }
  function setBadge(n) { const b = $('#apBadge'); b.hidden = !n; b.textContent = n > 99 ? '99+' : String(n || ''); }
  async function updateBadge() {
    try {
      const n = S.services.reduce((t, s) => t + (s.ok ? s.pendingApprovals || 0 : 0), 0);
      setBadge(n);
    } catch (e) { /* ignore */ }
  }
  setInterval(() => { if (!document.hidden) loadServices().catch(() => {}); }, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadServices().catch(() => {}); render(); } });

  /* ------------------------------------------------------------------ boot */
  (async function boot() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { scope: '/' }).catch(() => {});
    try { const me = await get('/m/whoami'); S.login = me.login; } catch (e) { /* render shows the error */ }
    try { await loadServices(); } catch (e) { /* shown per view */ }
    S.route = routeFromHash(); history.replaceState(S.route, '', location.hash || `#tab=${S.route.tab}`);
    render();
  })();
})();
