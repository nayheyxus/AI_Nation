/* AI NATION LABS — shared shell helpers (R0 final).
 *
 * Presentation only. This file has no network code: no fetch, no XMLHttpRequest, no WebSocket,
 * no EventSource, no beacons. Pages read modules through FutureModuleFacade; MODULE API adapters
 * (labs-live-adapters.js) reach modules only through labs-bridge.js (same-origin /api/labs/r0).
 * Exposed as window.AINationLabs.
 */
(function (root) {
  'use strict';

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (v) => (v == null ? '' : String(v)).replace(/[&<>"']/g, (c) => ESC[c]);

  /* One state vocabulary for all four pages. Every state = glyph + word + tone (+ shape via CSS). */
  const STATES = {
    DONE: { g: '✓', w: 'DONE', t: 'ok' },
    COMPLETE: { g: '✓', w: 'COMPLETE', t: 'ok' },
    PASS: { g: '✓', w: 'PASS', t: 'ok' },
    QUALIFIED: { g: '✓', w: 'QUALIFIED', t: 'ok' },
    ACTIVE: { g: '▶', w: 'ACTIVE', t: 'active' },
    TRAINING: { g: '▶', w: 'TRAINING', t: 'active' },
    CONVERTING: { g: '▶', w: 'CONVERTING', t: 'active' },
    QUALIFYING: { g: '▶', w: 'QUALIFYING', t: 'active' },
    WAITING: { g: '○', w: 'WAITING', t: 'wait' },
    PENDING: { g: '○', w: 'PENDING', t: 'wait' },
    NOT_STARTED: { g: '○', w: 'NOT STARTED', t: 'wait' },
    FAILED: { g: '✕', w: 'FAILED', t: 'fail' },
    FAIL: { g: '✕', w: 'FAIL', t: 'fail' },
    BLOCKED: { g: '✕', w: 'BLOCKED', t: 'fail' },
    UNKNOWN: { g: '?', w: 'UNKNOWN', t: 'unknown' },
    OBSERVED: { g: '●', w: 'OBSERVED', t: 'ok' },
    CORRELATED: { g: '⧉', w: 'CORRELATED', t: 'info' },
    INFERRED: { g: '◇', w: 'INFERRED', t: 'active' },
    IN_MODULE: { g: '■', w: 'IN MODULE', t: 'ok' },
    ENABLED: { g: '■', w: 'ENABLED', t: 'ok' },
    PREPARED: { g: '□', w: 'PREPARED · NOT ENABLED', t: 'wait' },
    NOT_ENABLED: { g: '⊘', w: 'NOT ENABLED IN R0', t: 'off' },
    EXCLUDED: { g: '⊗', w: 'EXCLUDED', t: 'excl' },
    FUTURE: { g: '◌', w: 'FUTURE', t: 'wait' },
    NOT_INTEGRATED: { g: '◌', w: 'NOT INTEGRATED', t: 'wait' },
    NOT_CONNECTED: { g: '◌', w: 'MODULE EXISTS · NOT CONNECTED', t: 'wait' },
    DERIVED: { g: '△', w: 'DERIVED', t: 'info' },
    UNAVAILABLE: { g: '⊘', w: 'UNAVAILABLE', t: 'unavail' },
    DATA_FLOW: { g: '▶', w: 'DATA FLOW', t: 'active' },
    REQUIRES_HUMAN_GO: { g: '⊘', w: 'REQUIRES HUMAN GO · NOT ENABLED IN R0', t: 'off' },
    ENDED: { g: '■', w: 'ENDED', t: 'ok' },
    /* module health through the bridge — never ONLINE / LIVE / HEALTHY */
    READY: { g: '✓', w: 'READY', t: 'ok' },
    OK: { g: '✓', w: 'OK', t: 'ok' },
    DEGRADED: { g: '◐', w: 'DEGRADED', t: 'active' },
    STARTING: { g: '◌', w: 'STARTING', t: 'wait' },
    STOPPED: { g: '■', w: 'STOPPED', t: 'off' },
    NOT_INSTALLED: { g: '⊘', w: 'NOT INSTALLED', t: 'off' },
    INCOMPATIBLE: { g: '✕', w: 'INCOMPATIBLE', t: 'fail' },
    REQUIRES_APPROVAL: { g: '⊘', w: 'REQUIRES APPROVAL', t: 'off' },
    QUEUED: { g: '○', w: 'QUEUED', t: 'wait' },
    RUNNING: { g: '▶', w: 'RUNNING', t: 'active' },
    CANCELLED: { g: '✕', w: 'CANCELLED', t: 'fail' },
    CREATED: { g: '○', w: 'CREATED', t: 'wait' },
    EPHEMERAL: { g: '◌', w: 'EPHEMERAL_R0', t: 'wait' },
    ILLUSTRATIVE: { g: '✎', w: 'ILLUSTRATIVE', t: 'sim' },
    /* R0.3 truthful worker/provider/runtime vocabulary (shape + word, never colour alone) */
    REAL: { g: '■', w: 'REAL', t: 'ok' },
    FIXTURE_SIM: { g: '◫', w: 'FIXTURE · SIM', t: 'sim' },
    REAL_ENABLED: { g: '■', w: 'REAL_ENABLED', t: 'ok' },
    WORKER_UNAVAILABLE: { g: '⊘', w: 'WORKER UNAVAILABLE', t: 'unavail' },
    NOT_EVALUATED: { g: '◌', w: 'NOT EVALUATED', t: 'unknown' },
    FINISHED: { g: '■', w: 'FINISHED', t: 'info' },
    INSPECTED: { g: '◇', w: 'INSPECTED', t: 'info' },
    PRODUCED: { g: '■', w: 'PRODUCED', t: 'ok' },
    NOT_PRODUCED: { g: '□', w: 'NOT PRODUCED', t: 'wait' },
    SEEN_IN_SOURCE: { g: '◈', w: 'SEEN IN SOURCE', t: 'sage' },
    NO_IN_SCOPE_RESULT: { g: '?', w: 'NO IN-SCOPE RESULT', t: 'unknown' },
    DECLARED_BY_OPERATOR: { g: '◧', w: 'DECLARED BY OPERATOR', t: 'info' },
    REQUIRES_TOOL: { g: '⊘', w: 'REQUIRES TOOL', t: 'off' },
    UNSUPPORTED: { g: '⊗', w: 'UNSUPPORTED', t: 'off' }
  };
  function state(code) {
    const s = STATES[code];
    return s ? { code, glyph: s.g, word: s.w, tone: s.t } : { code: 'UNKNOWN', glyph: '?', word: 'UNKNOWN', tone: 'unknown' };
  }
  function chip(code, word, extraClass) {
    const s = state(code);
    return `<span class="st t-${s.tone}${extraClass ? ' ' + extraClass : ''}" data-state="${esc(s.code)}"><i aria-hidden="true">${s.glyph}</i>${esc(word || s.word)}</span>`;
  }
  function screws() { return '<span class="scr a" aria-hidden="true"></span><span class="scr b" aria-hidden="true"></span><span class="scr c" aria-hidden="true"></span><span class="scr d" aria-hidden="true"></span>'; }
  function panel(opts, body) {
    const id = opts.id ? ` id="${esc(opts.id)}"` : '';
    const lab = opts.title ? ` aria-labelledby="${esc((opts.id || opts.title).replace(/\W+/g, '-'))}-h"` : '';
    const hid = esc((opts.id || opts.title || '').replace(/\W+/g, '-')) + '-h';
    return `<section class="fp ${esc(opts.cls || '')}"${id}${lab}>${screws()}` +
      (opts.title ? `<div class="fp-h"><h2 id="${hid}">${esc(opts.title)}</h2>${opts.aside ? `<span class="silk">${opts.aside}</span>` : ''}</div>` : '') + body + '</section>';
  }
  /* Buttons. Preview actions only navigate inside the page. Consequential actions are rendered
   * disabled with the reason in the label's description — they have no handler at all. */
  let btnSeq = 0;
  function btn(o) {
    const data = o.act ? ` data-act="${esc(o.act)}"` : '';
    const arg = o.arg != null ? ` data-arg="${esc(o.arg)}"` : '';
    if (o.disabled) {
      const did = 'why-' + (++btnSeq);
      /* o.lock: a real action that is unavailable right now (MODULE API) — not a demo placeholder. */
      return `<button type="button" class="btn"${o.act ? ` data-act="${esc(o.act)}"` : ''} disabled${o.lock ? ' data-unavailable="true"' : ' data-demo-only="true"'} aria-describedby="${did}">${esc(o.label)} <span class="lock" aria-hidden="true">${esc(o.lock || '⊘ demo')}</span></button>` +
        `<span class="sr" id="${did}">${esc(o.why || 'Demo only. Not connected in this preview.')}</span>`;
    }
    return `<button type="button" class="btn${o.on ? ' on' : ''}${o.primary ? ' primary' : ''}"${data}${arg}${o.id ? ` id="${esc(o.id)}"` : ''}${o.controls ? ` aria-controls="${esc(o.controls)}"` : ''}${o.pressed != null ? ` aria-pressed="${o.pressed}"` : ''}>${esc(o.label)}</button>`;
  }

  /* Antler glyph: the REINS strip family (polygons equal reins-companion/assets/generated/Serving.svg). */
  const ANTLER = '<svg class="antler" viewBox="0 0 32 32" aria-hidden="true"><polygon points="6,3 6,10 9,13 9,7 12,3 12,13 9,17 12,20 14,25 10,23 4,17 3,14 3,6" fill="currentColor"/><polygon points="26,3 26,10 23,13 23,7 20,3 20,13 23,17 20,20 18,25 22,23 28,17 29,14 29,6" fill="currentColor"/></svg>';

  /* R0.3 shared Labs primitives (G1-G7). Shape/texture + word; colour never carries state alone. */
  function truthBadge(code, word) {
    return `<span class="lx-truth lx-truth-${esc(code).toLowerCase()}" data-truth="${esc(code)}"><span class="lx-truth-g" aria-hidden="true"></span>${chip(code, word)}</span>`;
  }
  function authStamp(word, cls) {
    return `<span class="lx-auth${cls ? ' ' + esc(cls) : ''}" data-auth="${esc(word)}"><b aria-hidden="true">◧</b>${esc(word)}</span>`;
  }
  /* Runtime/provider mode plate: REAL solid · FIXTURE/SIM stripes · PREPARED outline · UNAVAILABLE dashed red · NOT ENABLED ruled. */
  function modePlate(mode, word) {
    const code = String(mode || 'UNKNOWN').toUpperCase();
    const tone = { REAL: 'ok', REAL_ENABLED: 'ok', FIXTURE: 'sim', FIXTURE_SIM: 'sim', PREPARED: 'wait', UNAVAILABLE: 'unavail', WORKER_UNAVAILABLE: 'unavail', NOT_ENABLED: 'off' }[code] || 'unknown';
    const glyph = { REAL: '■', REAL_ENABLED: '■', FIXTURE: '◫', FIXTURE_SIM: '◫', PREPARED: '□', UNAVAILABLE: '⊘', WORKER_UNAVAILABLE: '⊘', NOT_ENABLED: '⊘' }[code] || '?';
    return `<span class="lx-mode lx-mode-${code.toLowerCase()}" data-mode="${esc(code)}"><i aria-hidden="true">${glyph}</i>${esc(word || (state(code) && state(code).word) || code)}</span>`;
  }
  function providerPlate(p) {
    const mode = String((p && p.execution_mode) || (p && p.mode) || 'UNKNOWN').toUpperCase();
    return `<span class="lx-prov" data-provider="${esc((p && p.name) || '')}"><b class="mono">${esc((p && p.name) || '?')}</b>` +
      `<span class="faint mono">v${esc((p && p.version) || '—')}</span>${modePlate(mode)}` +
      `${p && p.digest ? `<span class="faint mono">${esc(String(p.digest).slice(0, 11))}…</span>` : ''}</span>`;
  }
  function durabilityTag(persistence) {
    const word = persistence === 'EPHEMERAL_R0' ? 'EPHEMERAL_R0' : 'DURABLE';
    return `<span class="lx-dur" data-durability="${esc(word)}">${chip(persistence === 'EPHEMERAL_R0' ? 'EPHEMERAL' : 'IN_MODULE', word)}</span>`;
  }
  /* Absence is never a negative answer: hatched, with the “not a negative finding” line. */
  function absenceBlock(body, why) {
    return `<div class="lx-unk" data-absence="true"><span class="lx-unk-q" aria-hidden="true">?</span><div>${body || ''}${why ? `<p class="faint">${esc(why)}</p>` : ''}</div></div>`;
  }
  /* Failure family: name who refused (MODULE / BRIDGE / PROVIDER / WORKER) verbatim. */
  function failureStrip(who, code, message, detail) {
    return `<div class="lx-fail" role="alert" data-who="${esc(who)}"><span class="lx-fail-who">${esc(who)}</span>${code ? chip('FAILED', String(code)) : chip('FAILED')}<p class="mono">${esc(message || '')}</p>${detail ? `<p class="faint mono">${esc(detail)}</p>` : ''}</div>`;
  }
  /* Stale marker: a failed refresh must never leave stale data looking current. */
  function staleMark(who) {
    return `<div class="lx-stale" role="status"><span class="st t-fail"><i aria-hidden="true">✕</i>REFRESH FAILED — ${esc(who || 'SOURCE')} REFUSED</span><span class="faint mono">stale content cleared</span></div>`;
  }

  const MODULES = [
    { id: 'labs', href: 'index.html', label: 'LABS' },
    { id: 'model-forge', href: 'model-forge.html', label: 'MODEL FORGE' },
    { id: 're-lab', href: 're-lab-case.html', label: 'RE LAB' },
    { id: 'nation-scout', href: 'nation-scout.html', label: 'NATION SCOUT' },
    { id: 'war-room', href: 'war-room.html', label: 'WAR ROOM' },
    { id: 'replicant', href: 'replicant.html', label: 'REPLICANT' }
  ];

  /* Top bar: crest, LABS, module name, module nav, and the always-visible fixture badge. */
  /* What kind of data this page is showing. Never inferred — always set by the adapter resolution. */
  const DATA_CLASS = {
    FIXTURE: { text: 'PREVIEW DATA · FIXTURE', cls: 'dc-fixture', label: 'Fixture data, selected explicitly for demonstration or replay. Every value on this page comes from a local fixture; no module is read.' },
    LIVE: { text: 'MODULE API', cls: 'dc-live', label: 'Module data, read through the Control Center same-origin bridge (/api/labs/r0).' },
    NOT_CONNECTED: { text: 'MODULE API · NOT CONNECTED', cls: 'dc-nc', label: 'MODULE API is selected and the module could not be read. No fixture data is shown in its place.' },
    MIXED: { text: 'MODULE API · PER MODULE', cls: 'dc-live', label: 'Each module shows its own state. Fixtures appear only when FIXTURE is selected.' }
  };
  /* Current source for nav links: an explicit ?source=fixture travels with the operator between Labs pages. */
  function sourceParam() { const v = params.get('source') || params.get('adapter'); return v === 'fixture' ? 'fixture' : null; }
  function withSource(href) { return sourceParam() ? href + (href.includes('?') ? '&' : '?') + 'source=fixture' : href; }
  function sourceSwitch(dataClass) {
    const fx = dataClass === 'FIXTURE';
    const here = (src) => { try { const u = new URL(root.location.href); if (src) u.searchParams.set('source', src); else { u.searchParams.delete('source'); u.searchParams.delete('adapter'); } return u.pathname + u.search; } catch (e) { return src ? '?source=' + src : '?'; } };
    return `<span class="srcsw" role="group" aria-label="Data source"><span class="silk">SOURCE</span>` +
      `<a href="${esc(here(null))}" data-src="api"${fx ? '' : ' aria-current="true"'} title="Read the module through the Control Center bridge (default)">MODULE API</a>` +
      `<a href="${esc(here('fixture'))}" data-src="fixture"${fx ? ' aria-current="true"' : ''} title="Show the recorded / authored fixture — demonstration and replay only">FIXTURE</a></span>`;
  }
  function renderBar(o) {
    const nav = MODULES.map((m) => `<a href="${esc(withSource(m.href))}"${m.id === o.current ? ' aria-current="page"' : ''}>${m.label}</a>`).join('');
    const dc = DATA_CLASS[o.dataClass || 'FIXTURE'] || DATA_CLASS.FIXTURE;
    return `<a class="skip" href="#main">Skip to content</a>` +
      `<a class="baylink" href="../index.html?shell=bay" title="Back to the Equipment Bay"><span aria-hidden="true">‹</span> Equipment Bay</a><span class="lsep" aria-hidden="true"></span>` +
      `<a class="crest" href="${esc(withSource('index.html'))}" aria-label="AI Nation Labs home"><img src="../equipment-bay/brand/app-64.png" alt="" width="26" height="26"><span class="wm">AI NATION <b>LABS</b></span></a>` +
      `<span class="lsep" aria-hidden="true"></span>` +
      (o.title ? `<span class="modname">${esc(o.title)}</span>` : '') +
      `<nav class="lnav" aria-label="Labs modules">${nav}</nav>` +
      `<span class="lflex"></span>` +
      `<span class="fx-note" title="${esc(o.provenance || '')}">${esc(o.provenance || '')}</span>` +
      (o.health ? `<span class="mod-health" id="mod-health" data-state="${esc(o.health)}">${chip(o.health)}</span>` : '') +
      `<span class="fx-badge ${dc.cls}" id="fx-badge" data-data-class="${esc(o.dataClass || 'FIXTURE')}" role="note" aria-label="${esc(dc.label)}">${dc.text}</span>` +
      (o.noSwitch ? '' : sourceSwitch(o.dataClass || 'FIXTURE')) +
      (o.keys ? `<button type="button" class="keys-btn" data-act="keys" aria-expanded="false" aria-controls="keys-pop">KEYS</button>` : '');
  }
  function renderKeys(list) {
    return `<div class="keys" id="keys-pop" hidden role="dialog" aria-label="Keyboard shortcuts"><span class="silk">Keyboard</span><dl>` +
      list.map(([k, d]) => `<dt>${k}</dt><dd>${esc(d)}</dd>`).join('') + '</dl></div>';
  }

  /* URL state (deep links). Uses ?query so links work from disk and from the Control Center. */
  const params = {
    get(name) { try { return new URLSearchParams(root.location ? root.location.search : '').get(name); } catch (e) { return null; } },
    all() { try { return Object.fromEntries(new URLSearchParams(root.location.search)); } catch (e) { return {}; } },
    set(obj) {
      try {
        const u = new URL(root.location.href);
        for (const [k, v] of Object.entries(obj)) { if (v == null || v === '') u.searchParams.delete(k); else u.searchParams.set(k, v); }
        root.history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
      } catch (e) { /* file:// in some browsers refuses replaceState; deep links still work on load */ }
    }
  };

  /* Roving focus for a group of items (←/→ or ↑/↓, Home/End). Calls onMove(el) after focusing. */
  function roving(container, selector, opts) {
    if (!container) return;
    const o = Object.assign({ orientation: 'horizontal', onMove: null, activate: false }, opts || {});
    container.addEventListener('keydown', (ev) => {
      const items = [...container.querySelectorAll(selector)].filter((el) => !el.disabled);
      const i = items.indexOf(document.activeElement);
      if (i < 0) return;
      const prev = o.orientation === 'vertical' ? ['ArrowUp'] : ['ArrowLeft'];
      const next = o.orientation === 'vertical' ? ['ArrowDown'] : ['ArrowRight'];
      if (o.orientation === 'both') { prev.push('ArrowUp'); next.push('ArrowDown'); }
      let j = -1;
      if (prev.includes(ev.key)) j = Math.max(0, i - 1);
      else if (next.includes(ev.key)) j = Math.min(items.length - 1, i + 1);
      else if (ev.key === 'Home') j = 0;
      else if (ev.key === 'End') j = items.length - 1;
      if (j < 0) return;
      ev.preventDefault();
      items.forEach((el, k) => el.setAttribute('tabindex', k === j ? '0' : '-1'));
      items[j].focus();
      if (o.activate) items[j].click();
      if (o.onMove) o.onMove(items[j]);
    });
  }

  /* Inspector: a drawer on wide screens, a full-width sheet when narrow. Esc closes and focus
   * returns to whatever opened it. Content is always rendered from the facade. */
  const insp = { opener: null };
  function ensureInspector() {
    let el = document.getElementById('insp');
    if (el) return el;
    const scrim = document.createElement('div');
    scrim.className = 'insp-scrim'; scrim.id = 'insp-scrim'; scrim.hidden = true;
    el = document.createElement('aside');
    el.className = 'insp'; el.id = 'insp'; el.hidden = true;
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'insp-title');
    el.innerHTML = '<div class="insp-h"><h2 id="insp-title"></h2><span class="fx-badge" id="insp-dc"></span><button type="button" class="xbtn" data-act="insp-close">CLOSE <span class="sr">inspector</span></button></div><div class="insp-b" id="insp-body" tabindex="-1"></div>';
    const host = document.querySelector('.labs') || document.body;
    host.appendChild(scrim); host.appendChild(el);
    scrim.addEventListener('click', closeInspector);
    el.addEventListener('click', (ev) => { if (ev.target.closest('[data-act="insp-close"]')) closeInspector(); });
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') { ev.stopPropagation(); closeInspector(); return; }
      if (ev.key !== 'Tab') return;
      const f = [...el.querySelectorAll('button, a[href], [tabindex="0"], summary')].filter((n) => !n.disabled && n.offsetParent !== null);
      if (!f.length) return;
      if (ev.shiftKey && document.activeElement === f[0]) { ev.preventDefault(); f[f.length - 1].focus(); }
      else if (!ev.shiftKey && document.activeElement === f[f.length - 1]) { ev.preventDefault(); f[0].focus(); }
    });
    return el;
  }
  function openInspector(title, bodyHtml, opener, key) {
    const el = ensureInspector();
    insp.opener = opener || document.activeElement;
    el.querySelector('#insp-title').textContent = title;
    /* The inspector repeats the page's CURRENT data class, read from the top bar at open time — never a default. */
    const b = document.getElementById('fx-badge');
    const fx = !!(b && b.dataset.dataClass === 'FIXTURE'), dc = el.querySelector('#insp-dc');
    dc.textContent = fx ? 'FIXTURE' : 'MODULE API'; dc.className = 'fx-badge ' + (fx ? 'dc-fixture' : 'dc-live');
    el.querySelector('#insp-body').innerHTML = bodyHtml;
    el.dataset.key = key || '';
    el.hidden = false; document.getElementById('insp-scrim').hidden = false;
    el.querySelector('[data-act="insp-close"]').focus();
    if (key) params.set({ inspect: key });
  }
  function closeInspector() {
    const el = document.getElementById('insp');
    if (!el || el.hidden) return;
    el.hidden = true; document.getElementById('insp-scrim').hidden = true;
    params.set({ inspect: null });
    const o = insp.opener; insp.opener = null;
    if (o && document.contains(o)) o.focus();
  }
  function inspectorOpen() { const el = document.getElementById('insp'); return !!(el && !el.hidden); }

  /* Shared page wiring: header, keys popover, Esc, and a single delegated click handler. */
  function mountPage(o) {
    const header = document.getElementById('lbar');
    header.innerHTML = renderBar(o);
    if (o.keys) document.querySelector('.labs').insertAdjacentHTML('beforeend', renderKeys(o.keys));
    document.addEventListener('click', (ev) => {
      const k = ev.target.closest('[data-act="keys"]');
      if (!k) return;
      const pop = document.getElementById('keys-pop');
      pop.hidden = !pop.hidden; k.setAttribute('aria-expanded', String(!pop.hidden));
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        const pop = document.getElementById('keys-pop');
        if (pop && !pop.hidden) { pop.hidden = true; const b = document.querySelector('[data-act="keys"]'); if (b) { b.setAttribute('aria-expanded', 'false'); b.focus(); } }
      }
      if (ev.key === '?' && !/INPUT|TEXTAREA|SELECT/.test((ev.target.tagName || ''))) {
        const b = document.querySelector('[data-act="keys"]'); if (b) b.click();
      }
    });
  }
  const typing = (ev) => /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName || '') || ev.target.isContentEditable;

  const fmt = {
    pct: (x) => (x == null ? '—' : Math.round(x * 100) + '%'),
    n: (x) => (x == null ? '—' : Number(x).toLocaleString('en-US')),
    short: (h, n) => (h ? String(h).slice(0, n || 12) : '—')
  };

  /* MODULE API selected, module not readable: say which state and why, show nothing else. Never fixture data. */
  function renderNotConnected(r, title) {
    const st = r.state || 'UNAVAILABLE';
    const fxHref = (() => { try { const u = new URL(root.location.href); u.searchParams.set('source', 'fixture'); return u.pathname + u.search; } catch (e) { return '?source=fixture'; } })();
    return `<section class="fp nc-panel" aria-labelledby="nc-h" data-state="${esc(st)}">${screws()}<div class="fp-h"><h2 id="nc-h">${esc(title)} · module not connected</h2><span class="silk">NO FIXTURE FALLBACK</span></div>
      <div class="nc-body"><span class="nc-chips">${chip('NOT_CONNECTED', 'MODULE API · NOT CONNECTED')} ${chip(st)}</span>
        <p class="nc-why">${esc(r.reason || 'The module could not be read.')}</p>
        <dl class="kv"><dt>MODULE</dt><dd>${esc(r.moduleId)}</dd><dt>STATE</dt><dd>${esc(st.replace(/_/g, ' '))}</dd>${r.detail ? `<dt>DETAIL</dt><dd class="mono">${esc(r.detail)}</dd>` : ''}
          <dt>ROUTE</dt><dd class="mono">${esc((r.seam && r.seam.transport) || '/api/labs/r0')}</dd>
          <dt>FIXTURE</dt><dd>not shown — MODULE API never falls back to fixture data</dd></dl>
        <p class="nc-alt">To demonstrate the page anyway, select the fixture explicitly: <a href="${esc(fxHref)}">open this page in FIXTURE mode</a>.</p></div></section>`;
  }
  function renderStarting(title) {
    return `<section class="fp nc-panel" aria-labelledby="nc-h" data-state="STARTING">${screws()}<div class="fp-h"><h2 id="nc-h">${esc(title)} · reading module</h2><span class="silk">MODULE API</span></div>
      <div class="nc-body">${chip('STARTING', 'READING MODULE…')}<p class="nc-why">Reading the module through the Control Center bridge. Nothing is shown until the module answers.</p></div></section>`;
  }

  /* Resolve the module's data source, mount the shared bar with the right data class, and render.
   * renderFn(facade, truth, ctx) is called once data is ready. For MODULE API, ctx = { live: true, adapter,
   * reload(): Promise<boolean> (re-reads the module; on failure the page is replaced by the NOT CONNECTED view),
   * health }. A MODULE API page never renders fixture data. */
  function boot(moduleId, o, renderFn) {
    const FMF = root.FutureModuleFacade;
    const r = FMF.forModule(moduleId);
    const tr = r.facade ? r.facade.truth() : null;
    const prov = typeof o.provenance === 'function' ? (tr ? o.provenance(tr) : '') : o.provenance;
    const idl = FMF.identityLine ? FMF.identityLine(moduleId) : '';
    const bar = (dataClass, health, provenance) => { document.getElementById('lbar').innerHTML = renderBar(Object.assign({}, o, { dataClass, health, provenance })); };
    const main = () => document.getElementById('main');
    const foot = (html) => { const f = document.getElementById('lfoot'); if (f) f.innerHTML = html; };
    mountPage(Object.assign({}, o, { dataClass: r.status === 'LIVE' ? 'LIVE' : r.status, health: r.status === 'LIVE' ? 'STARTING' : null,
      provenance: r.status === 'FIXTURE' ? prov : r.status === 'LIVE' ? 'module · ' + idl : 'MODULE API · not connected' }));
    const done = () => { const d = document.getElementById('insp-dc'); if (d) d.textContent = r.status === 'FIXTURE' ? 'FIXTURE' : 'MODULE API'; };
    const fail = (state, why, detail) => {
      bar('NOT_CONNECTED', state || 'UNAVAILABLE', 'MODULE API · not connected');
      main().innerHTML = renderNotConnected(Object.assign({}, r, { state: state || 'UNAVAILABLE', reason: why, detail }), o.title || moduleId);
      foot(`MODULE API · ${esc(moduleId)} · ${esc(idl)} — ${esc(state || 'UNAVAILABLE')}. Read through the Control Center same-origin bridge only; no fixture was rendered.`);
    };
    if (r.status === 'NOT_CONNECTED') { fail(r.state, r.reason, ''); return r; }
    if (r.status !== 'LIVE') {
      renderFn(r.facade, tr, { live: false });
      done();
      return r;
    }
    main().innerHTML = renderStarting(o.title || moduleId);
    const ctx = { live: true, adapter: r.adapter, health: 'STARTING' };
    const health = () => { try { const h = r.adapter.read('health'); return (h && h.state) || 'READY'; } catch (e) { return 'UNAVAILABLE'; } };
    ctx.reload = () => r.adapter.load().then(() => { ctx.health = health(); bar('LIVE', ctx.health, 'module · ' + idl); return true; },
      (e) => { fail(e && e.state, e && e.message ? e.message : String(e), e && e.detail); return false; });
    r.adapter.load().then(() => {
      ctx.health = health();
      bar('LIVE', ctx.health, 'module · ' + idl);
      try { renderFn(r.facade, tr, ctx); done(); } catch (e) { fail('INCOMPATIBLE', 'The module answered with data this page could not read: ' + e.message, ''); }
    }, (e) => fail(e && e.state, e && e.message ? e.message : String(e), e && e.detail));
    return r;
  }

  root.AINationLabs = Object.freeze({ esc, state, chip, panel, btn, screws, ANTLER, MODULES, renderBar, renderKeys, params, roving, DATA_CLASS, renderNotConnected, renderStarting, boot, sourceParam, withSource, sourceSwitch,
    openInspector, closeInspector, inspectorOpen, mountPage, typing, fmt, truthBadge, authStamp, modePlate, providerPlate, durabilityTag, absenceBlock, failureStrip, staleMark });
})(typeof window !== 'undefined' ? window : globalThis);
