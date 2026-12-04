/* AI NATION Aero — Native R4 (Collective; R1 look unchanged) · title bar, navigation, glass, Commons and Agent Link views.
 * R4: Agent Link (Freebuff's service, Claude's GUI) is a kept-alive in-app view exactly like Commons.
 *
 * R2: Commons is an in-app view. Its page (Freebuff's commons.html, unmodified) lives in one iframe that is
 * created once and only hidden when you leave, so a running discussion keeps streaming and the same room is
 * there when you return. The discussion itself runs in the harness (lib/commons.js), never in this page.
 *
 * One title bar for both shells: brand · section menu · (drag) · glass · mode · pin · window buttons.
 * Inside AINation.exe (WebView2, ?native=1) it talks to the host with chrome.webview.postMessage; in a
 * browser the same bar renders without window buttons. Sessions, models, tools and authorization stay
 * in app.js and the harness — nothing here changes them.
 *
 * Glass is labelled honestly:
 *   Frosted glass (Simulated) — drawn by AI NATION over its own aurora. Always works. Desktop NOT visible.
 *   Desktop acrylic           — real Windows backdrop (supported API). Offered only where Windows allows it.
 *   Desktop clear             — real, unblurred desktop (undocumented API, experimental).
 *   Solid                     — no glass.
 */
(function () {
  'use strict';
  const A = (window.AINA = window.AINA || {});
  const wv = window.chrome && window.chrome.webview;
  const native = !!wv && /(^|[?&])native=1/.test(location.search);
  const root = document.documentElement;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const KEY = 'aina.r1.';
  const saved = (k, d) => { try { const v = localStorage.getItem(KEY + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const save = (k, v) => { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch (e) { /* ignore */ } };

  const GLASS = {
    sim:     { label: 'Frosted glass',   kind: 'Simulated',              backdrop: 'none',    t: 55, note: 'Drawn by AI NATION over its own aurora. Your desktop is not visible.' },
    acrylic: { label: 'Desktop acrylic', kind: 'Desktop',                backdrop: 'acrylic', t: 70, note: 'Windows 11 Acrylic: your desktop and windows, blurred.' },
    clear:   { label: 'Desktop clear',   kind: 'Desktop · experimental', backdrop: 'clear',   t: 72, note: 'Your desktop, unblurred. Uses an undocumented Windows API.' },
    solid:   { label: 'Solid',           kind: 'No glass',               backdrop: 'none',    t: 0,  note: 'Opaque dark surfaces.' }
  };
  const isDesktop = (k) => k === 'acrylic' || k === 'clear';
  const st = {
    glass: saved('glass', 'sim'), t: saved('t', null), aurora: saved('aurora', true), tech: saved('tech', false),
    maximized: false, topmost: false, backdrop: null, env: null, links: null, harness: null, build: null, panel: null, xray: false, section: null
  };
  if (!GLASS[st.glass]) st.glass = 'sim';
  if (st.t == null) st.t = GLASS[st.glass].t;

  const post = (o) => { if (native) wv.postMessage(JSON.stringify(o)); };
  let modeNow = null;   // set by app.js through modeChanged(); the body class repaints a frame later
  const mode = () => modeNow || (document.body.classList.contains('mode-compact') ? 'compact' : 'workspace');

  const I = {
    chev: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m4.5 6.5 3.5 3.5 3.5-3.5"/></svg>',
    glass: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="5.6"/><path d="M8 2.4a5.6 5.6 0 0 1 0 11.2z" fill="currentColor" fill-opacity=".35" stroke="none"/></svg>',
    expand: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/></svg>',
    compact: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M13.5 2.5 9.5 6.5M9.5 3v3.5H13M2.5 13.5l4-4M6.5 13V9.5H3"/></svg>',
    pin: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 2h4l-.5 4 2.5 2v1.5H4V8l2.5-2z"/><path d="M8 9.5V14"/></svg>',
    min: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M3.5 8h9"/></svg>',
    max: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="3.5" y="3.5" width="9" height="9" rx="1.6"/></svg>',
    restore: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="3" y="5.5" width="7.5" height="7.5" rx="1.4"/><path d="M5.5 5.5V4.4A1.4 1.4 0 0 1 6.9 3h4.7A1.4 1.4 0 0 1 13 4.4v4.7a1.4 1.4 0 0 1-1.4 1.4h-1.1"/></svg>',
    close: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
    ext: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9 3h4v4M13 3 7.5 8.5M12 9.5V13H3V4h3.5"/></svg>',
    qs: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="4" y="2" width="8" height="12" rx="2"/><path d="M6.5 11.5h3"/></svg>',
    ws: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="3" width="13" height="10" rx="2"/><path d="M5.5 3v10"/></svg>',
    link: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="3.5" cy="8" r="2"/><circle cx="12.5" cy="3.5" r="2"/><circle cx="12.5" cy="12.5" r="2"/><path d="M5.3 7.1 10.7 4.4M5.3 8.9l5.4 2.7"/></svg>',
    commons: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="5" cy="6" r="2"/><circle cx="11" cy="6" r="2"/><path d="M1.5 13c.6-2 2-3 3.5-3s2.9 1 3.5 3M7.5 13c.6-2 2-3 3.5-3s2.9 1 3.5 3"/></svg>',
    studio: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="3" width="12" height="10" rx="2"/><path d="m2.5 11 3.5-3.5 3 3 2-2 2.5 2.5"/></svg>',
    labs: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/></svg>',
    cc: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/><circle cx="5.5" cy="4" r="1.3" fill="currentColor"/><circle cx="10.5" cy="8" r="1.3" fill="currentColor"/><circle cx="7" cy="12" r="1.3" fill="currentColor"/></svg>'
  };

  /* ------------------------------------------------------------------ desktop glass availability */
  function desktopBlock(k) {
    if (!native) return 'Only in the AINation.exe desktop app.';
    const e = st.env;
    if (!e) return 'Checking Windows…';
    if (!e.transparencyEffects) return 'Windows “Transparency effects” is off (Settings › Personalization › Colors).';
    if (k === 'acrylic' && !e.acrylicSupported) return `Needs Windows 11 22H2 or later (this PC: build ${st.build}).`;
    return null;
  }
  function desktopWarn() {
    const e = st.env || {};
    const w = [];
    if (e.remote) w.push('This is a Remote Desktop session: Windows usually draws glass as solid here.');
    if (st.glass === 'acrylic') w.push('Windows shows Acrylic only while AI NATION is the active window.');
    return w;
  }

  function apply() {
    root.classList.toggle('native', native);
    root.classList.add('has-titlebar');
    Object.keys(GLASS).forEach((k) => root.classList.toggle('glass-' + k, st.glass === k));
    const desktopLive = isDesktop(st.glass) && native && st.backdrop && st.backdrop.ok && st.backdrop.applied === GLASS[st.glass].backdrop;
    root.classList.toggle('glass-desktop', !!desktopLive);
    root.classList.toggle('tech', !!st.tech);
    root.classList.toggle('aurora-off', !st.aurora);
    root.classList.toggle('maximized', !!st.maximized);
    root.classList.toggle('xray', !!st.xray);
    tint();
    renderBar();
    renderPanel();
  }
  function tint() {
    const solid = st.glass === 'solid';
    const a = solid ? 0.96 : 0.86 - st.t * 0.0078;                  // frames: 0 % → .86 … 100 % → .08
    root.style.setProperty('--frame-a', a.toFixed(3));
    root.style.setProperty('--read-a', solid ? '0.97' : Math.max(0.58, Math.min(0.94, a + 0.32)).toFixed(3));  // reading stays dense
  }

  const sectionName = () => (st.section === 'commons' ? 'Commons' : st.section === 'agentlink' ? 'Agent Link' : mode() === 'compact' ? 'Quick Start' : 'Agent Workspace');

  function renderBar() {
    let bar = $('#titlebar');
    if (!bar) {
      bar = document.createElement('header');
      bar.id = 'titlebar'; bar.className = 'titlebar-r1';
      document.body.insertBefore(bar, document.body.firstChild);
    }
    const c = mode() === 'compact';
    const crest = (A.art && A.art.crest) || 'assets/qs/brand/app-128.png';
    bar.innerHTML = `
      <div class="tb1-brand"><img src="${crest}" alt=""><span class="tb1-word">AI NATION</span></div>
      <button type="button" class="tb1-nav ${st.panel === 'nav' ? 'on' : ''}" data-r1="nav" aria-haspopup="menu" aria-expanded="${st.panel === 'nav'}"><span>${sectionName()}</span>${I.chev}</button>
      <div class="tb1-drag" aria-hidden="true"></div>
      <div class="tb1-tools">
        <button type="button" class="tb1-btn ${st.panel === 'glass' ? 'on' : ''}" data-r1="glass" title="Glass & display" aria-label="Glass and display">${I.glass}</button>
        ${st.section ? `<button type="button" class="tb1-btn" data-r1="leaveCommons" title="Back to Agent Workspace" aria-label="Back to Agent Workspace">${I.ws}</button>` : ''}<button type="button" class="tb1-btn" ${st.section ? 'hidden ' : ''}data-action="${c ? 'expand' : 'compact'}" title="${c ? 'Open Agent Workspace (same conversation)' : 'Switch to Quick Start (same conversation)'}" aria-label="${c ? 'Agent Workspace' : 'Quick Start'}">${c ? I.expand : I.compact}</button>
        ${native && c ? `<button type="button" class="tb1-btn ${st.topmost ? 'on' : ''}" data-r1="pin" aria-pressed="${st.topmost}" title="${st.topmost ? 'Always on top — on' : 'Keep on top'}" aria-label="Keep on top">${I.pin}</button>` : ''}
      </div>
      ${native ? `<div class="tb1-win">
        <button type="button" class="tb1-wbtn" data-r1="minimize" title="Minimize" aria-label="Minimize">${I.min}</button>
        ${c ? '' : `<button type="button" class="tb1-wbtn" data-r1="maximize" title="${st.maximized ? 'Restore' : 'Maximize'}" aria-label="${st.maximized ? 'Restore' : 'Maximize'}">${st.maximized ? I.restore : I.max}</button>`}
        <button type="button" class="tb1-wbtn close" data-r1="close" title="Close" aria-label="Close">${I.close}</button></div>` : ''}`;
  }

  function linkInfo(which) {
    const l = st.links && st.links[which];
    const meta = (A.app && A.app.registry && A.app.registry.meta) || {};
    const base = ((meta.controlCenter || {}).url || 'http://127.0.0.1:8787').replace(/\/+$/, '');
    const url = l ? l.url : (which === 'labs' ? base + '/future-modules/index.html' : base + '/');
    const ok = l ? !!l.ok : null;
    return { url, ok };
  }

  const navItem = (icon, title, sub, attrs, cls) =>
    `<button type="button" role="menuitem" class="nav1 ${cls || ''}" ${attrs}>${icon}<span><b>${title}</b><small>${sub}</small></span></button>`;

  function renderPanel() {
    let el = $('#r1Panel');
    if (!st.panel) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'r1Panel'; el.className = 'r1-panel'; document.body.appendChild(el); }
    el.dataset.kind = st.panel;
    const m = mode();
    if (st.panel === 'nav') {
      const labs = linkInfo('labs'), cc = linkInfo('controlCenter');
      const tag = (ok) => (ok === true ? '' : ok === false ? ' <em class="off">· not answering</em>' : native ? ' <em>· checking…</em>' : '');
      el.setAttribute('role', 'menu');
      el.innerHTML = `
        ${navItem(I.qs, 'Quick Start', 'Compact conversation', 'data-action="compact"', !st.section && m === 'compact' ? 'cur' : '')}
        ${navItem(I.ws, 'Agent Workspace', 'Agents, tools, approvals, artifacts', 'data-action="expand"', !st.section && m === 'workspace' ? 'cur' : '')}
        ${navItem(I.link, 'Agent Link', 'Agent rooms · manual turns, rounds, approvals, artifacts', 'data-r1="agentlink"', st.section === 'agentlink' ? 'cur' : '')}
        ${navItem(I.commons, 'Commons', 'One room, several local AIs · conversation only', 'data-r1="commons"', st.section === 'commons' ? 'cur' : '')}
        ${navItem(I.studio, 'Studio <i class="soon">Planned</i>', 'Creative and media tools · future integration', 'disabled')}
        <div class="nav1-sep"></div>
        ${navItem(I.labs, `LABS ${I.ext}`, `AI Nation Labs, in Control Center${tag(labs.ok)}`, `data-r1="open" data-which="labs" ${labs.ok === false ? 'disabled' : ''}`)}
        ${navItem(I.cc, `Advanced Control Center ${I.ext}`, `Engineering console${tag(cc.ok)}`, `data-r1="open" data-which="controlCenter" ${cc.ok === false ? 'disabled' : ''}`)}
        ${st.tech ? `<p class="nav1-tech mono">${esc(labs.url)}<br>${esc(cc.url)}</p>` : ''}`;
      return;
    }
    const b = st.backdrop;
    const want = GLASS[st.glass];
    const failed = native && isDesktop(st.glass) && b && b.requested === want.backdrop && !b.ok;
    const warn = isDesktop(st.glass) ? desktopWarn() : [];
    el.setAttribute('role', 'dialog');
    el.innerHTML = `
      <div class="p1-head">Glass</div>
      <div class="p1-glass" role="radiogroup" aria-label="Glass">
        ${Object.entries(GLASS).map(([k, g]) => {
          const block = isDesktop(k) ? desktopBlock(k) : null;
          return `<button type="button" role="radio" aria-checked="${st.glass === k}" data-glass="${k}" ${block ? 'disabled' : ''} title="${esc(block || g.note)}">
            <b>${g.label}</b><span class="kind ${g.kind.startsWith('Desktop') ? 'real' : ''}">${g.kind}</span>${block ? `<small>${esc(block)}</small>` : ''}</button>`;
        }).join('')}
      </div>
      <p class="p1-note">${failed ? `<b class="warn">Windows refused it:</b> ${esc(b.detail)} Showing solid instead.` : esc(want.note)}${warn.map((w) => `<br><b class="warn">Note:</b> ${esc(w)}`).join('')}</p>
      ${isDesktop(st.glass) && native ? '<button type="button" class="p1-test" data-r1="xray">Transparency test · clear the window for 5 s</button>' : ''}
      <label class="p1-row"><span>${st.glass === 'sim' ? 'Glass' : 'Transparency'}</span><input type="range" id="r1T" min="0" max="100" value="${st.t}" ${st.glass === 'solid' ? 'disabled' : ''}><output>${st.glass === 'solid' ? '—' : st.t + '%'}</output></label>
      <div class="p1-head">Display</div>
      <label class="p1-sw"><input type="checkbox" id="r1Aurora" ${st.aurora ? 'checked' : ''}><span class="trk"></span><span>Aurora lighting</span></label>
      <label class="p1-sw"><input type="checkbox" id="r1Tech" ${st.tech ? 'checked' : ''}><span class="trk"></span><span>Technical details<small>Endpoints, context, dialects, execution metadata, harness status</small></span></label>
      ${st.tech ? `<p class="p1-note mono">${st.harness ? `harness ${esc(st.harness.url)} · pid ${st.harness.pid} · ${st.harness.owned ? 'started by this app' : 'attached'}` : 'browser preview'}${st.build ? ` · Windows build ${st.build}` : ''}${st.env ? ` · transparency effects ${st.env.transparencyEffects ? 'on' : 'off'}${st.env.remote ? ' · remote session' : ''}` : ''}${b ? ` · backdrop ${esc(b.applied)} (${esc(b.detail)})` : ''}</p>` : ''}`;
  }

  function setGlass(k) {
    if (!GLASS[k] || (isDesktop(k) && desktopBlock(k))) return;
    st.glass = k; st.t = GLASS[k].t;
    save('glass', k); save('t', st.t);
    post({ cmd: 'backdrop', kind: GLASS[k].backdrop });
    apply();
  }

  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-glass]');
    if (g) return setGlass(g.dataset.glass);
    const r = e.target.closest('[data-r1]');
    if (r) {
      const k = r.dataset.r1;
      if (k === 'nav' || k === 'glass') { st.panel = st.panel === k ? null : k; if (k === 'nav') post({ cmd: 'probeLinks' }); return apply(); }
      if (k === 'pin') { st.topmost = !st.topmost; post({ cmd: 'pin', on: st.topmost }); return apply(); }
      if (k === 'xray') { st.panel = null; st.xray = true; apply(); setTimeout(() => { st.xray = false; apply(); }, 5000); return; }
      if (k === 'commons') { st.panel = null; showAgentLink(false, true); return showCommons(true); }
      if (k === 'agentlink') { st.panel = null; showCommons(false, true); return showAgentLink(true); }
      if (k === 'leaveCommons') { st.panel = null; showAgentLink(false, true); return showCommons(false); }
      if (k === 'open') {
        const { url } = linkInfo(r.dataset.which);
        st.panel = null; apply();
        if (native) post({ cmd: 'openExternal', url }); else window.open(url, '_blank', 'noopener');
        return;
      }
      return post({ cmd: k });                       // minimize / maximize / close
    }
    /* R2: Quick Start / Agent Workspace (menu or title bar) leave Commons; app.js still switches the shell */
    if (st.section && e.target.closest('[data-action="compact"],[data-action="expand"]')) { showAgentLink(false, true); showCommons(false); }
    if (st.panel && !e.target.closest('#r1Panel')) { st.panel = null; apply(); return; }
    if (st.panel === 'nav' && e.target.closest('.nav1[data-action]')) { st.panel = null; setTimeout(apply, 0); }
  });
  document.addEventListener('dblclick', (e) => { if (native && e.target.closest('.tb1-drag, .tb1-brand') && mode() === 'workspace') post({ cmd: 'maximize' }); });
  document.addEventListener('input', (e) => {
    if (e.target.id !== 'r1T') return;
    st.t = +e.target.value; save('t', st.t); tint();
    const o = e.target.parentElement.querySelector('output'); if (o) o.textContent = st.t + '%';
  });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'r1Aurora') { st.aurora = e.target.checked; save('aurora', st.aurora); apply(); }
    if (e.target.id === 'r1Tech') { st.tech = e.target.checked; save('tech', st.tech); apply(); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (st.panel || st.xray)) { st.panel = null; st.xray = false; apply(); } });

  if (native) {
    wv.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || d.type !== 'native-state') return;
      Object.assign(st, { maximized: !!d.maximized, topmost: !!d.topmost, backdrop: d.backdrop, env: d.env, links: d.links || st.links, harness: d.harness, build: d.build });
      /* a desktop mode Windows cannot show (e.g. transparency effects turned off) falls back to simulated glass */
      if (isDesktop(st.glass) && st.env && desktopBlock(st.glass)) { st.glass = 'sim'; save('glass', 'sim'); post({ cmd: 'backdrop', kind: 'none' }); }
      apply();
    });
  }

  /* ------------------------------------------------ R2: Commons as an in-app view (kept alive) */
  let cv = null;
  const frame = () => cv && cv.querySelector('iframe');
  function commonsRoom() {
    try { return new URLSearchParams(frame().contentWindow.location.search).get('room'); } catch (e) { return null; }
  }
  function rememberRoom() { const r = commonsRoom(); if (r) save('commonsRoom', r); }
  function embedCommons() {
    try {
      const d = frame().contentDocument;
      d.documentElement.classList.add('in-aero-native');
      const s = d.createElement('style');
      /* the page's own "Workspace" link would nest the whole app inside the frame; the title bar has Back */
      s.textContent = '.rail-link{display:none!important}';
      d.head.appendChild(s);
      d.addEventListener('click', () => setTimeout(rememberRoom, 400));
    } catch (e) { /* same origin; nothing to do if it is not */ }
  }
  function showCommons(on, quiet) {
    if (!on && st.section !== 'commons') { if (cv) cv.hidden = true; if (!quiet) apply(); return; }
    if (on) {
      /* a room needs the workspace window size; app.js switches shells on this hash */
      if (mode() === 'compact') location.hash = '#workspace';
      if (!cv) {
        cv = document.createElement('section');
        cv.id = 'commonsView'; cv.className = 'commons-view'; cv.setAttribute('aria-label', 'The Commons');
        const room = saved('commonsRoom', null);
        const f = document.createElement('iframe');
        f.title = 'The Commons';
        f.src = 'commons.html?embedded=1' + (room ? '&room=' + encodeURIComponent(room) : '');
        f.addEventListener('load', embedCommons);
        cv.appendChild(f);
        document.body.appendChild(cv);
      }
      cv.hidden = false; st.section = 'commons';
    } else {
      rememberRoom();
      if (cv) cv.hidden = true;   // hidden, never removed: the room keeps its live feed
      st.section = null;
    }
    root.classList.toggle('in-commons', !!st.section);
    apply();
  }
  window.addEventListener('beforeunload', rememberRoom);

  /* ------------------------------------------------ R4: Agent Link as an in-app view (kept alive) */
  let lv = null;
  function showAgentLink(on, quiet) {
    if (on) {
      if (mode() === 'compact') location.hash = '#workspace';
      if (cv) cv.hidden = true;
      if (!lv) {
        lv = document.createElement('section');
        lv.id = 'agentLinkView'; lv.className = 'commons-view agentlink-view'; lv.setAttribute('aria-label', 'Agent Link');
        const f = document.createElement('iframe');
        f.title = 'Agent Link';
        f.src = 'agent-link/?embedded=1';       // same harness origin; the API is passed through to Freebuff's service
        lv.appendChild(f);
        document.body.appendChild(lv);
      }
      lv.hidden = false; st.section = 'agentlink';
    } else {
      if (lv) lv.hidden = true;               // hidden, never removed: rooms, polling and drafts stay live
      if (st.section !== 'agentlink') { if (!quiet) apply(); return; }
      st.section = null;
    }
    root.classList.toggle('in-commons', !!st.section);
    if (!quiet || on) apply();
  }

  A.native = {
    active: native,
    modeChanged(m) { modeNow = m === 'compact' ? 'compact' : 'workspace'; post({ cmd: 'mode', mode: modeNow }); if (modeNow === 'compact' && st.section) { showAgentLink(false, true); return showCommons(false); } apply(); },
    agentLink: { show: () => showAgentLink(true), hide: () => showAgentLink(false), visible: () => st.section === 'agentlink' },
    commons: { show: () => showCommons(true), hide: () => showCommons(false), room: commonsRoom, visible: () => st.section === 'commons' },
    refresh: apply
  };

  apply();
  post({ cmd: 'hello' });
  post({ cmd: 'backdrop', kind: GLASS[st.glass].backdrop });
  setTimeout(() => { modeNow = document.body.classList.contains('mode-compact') ? 'compact' : 'workspace'; post({ cmd: 'mode', mode: modeNow }); apply(); }, 200);
})();
