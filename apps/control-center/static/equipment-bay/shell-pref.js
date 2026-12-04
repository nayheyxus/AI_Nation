/* AI NATION — two shells, one product (R0.3). Settings → Interface.
 *
 * This file has NO dependency on the Equipment Bay scripts, so the Classic Console keeps a
 * working interface switch and a recovery path even if every Bay file fails to load.
 *
 *   preference   localStorage "aination.shell" = "bay" | "classic". Validated. Default and
 *                every invalid value mean "bay". Presentation only: zero authority.
 *   URL          ?shell=bay | ?shell=classic chooses the shell for THIS page view without
 *                changing the saved preference. Any other value is ignored. Nothing that
 *                acts is ever read from the URL.
 *   history      user navigation (switching shells, Bay selection, Classic handoffs) pushes one
 *                entry; Back/Forward restore it. Polling never touches history.
 *   handoff      a temporary trip to the Classic Console never rewrites the preference and
 *                shows RETURN TO EQUIPMENT BAY, which restores the prior Bay selection.
 *   failure      if the Bay reports a render failure, or never registers, the Classic Console
 *                is shown with a notice. Nothing is restarted, retried or cancelled.
 *
 * Switching shells only flips body[data-shell]. app.js keeps running underneath both shells, so
 * drafts, conversation, active jobs and results are untouched by construction.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AINationShell = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PREF_KEY = 'aination.shell';
  const SHELLS = ['bay', 'classic'];
  const DEFAULT_SHELL = 'bay';
  /* Classic sections a deep link or handoff may scroll to (static/index.html ids). */
  const ANCHORS = ['ask-section', 'superbrain-section', 'fleet-section', 'activity-section', 'projects-section', 'training-section',
    'modellab-section', 'mcp-section', 'ops-section', 'runs-section', 'facts-section', 'thought-section', 'orchestration-field',
    'remote-control-panel', 'orchestration-control-panel', 'jobs-recent'];
  const VIEWS = ['bay', 'shelf', 'log'];
  const PANELS = ['front', 'rear'];
  const SEL_KEYS = { node: 'node', link: 'link', finding: 'finding', model: 'model', studio: 'studio', deployment: 'deployment', job: 'job' };
  const SAFE_ID = /^[A-Za-z0-9_.:\-]{1,96}$/;

  function validShell(v) { return SHELLS.includes(v) ? v : null; }
  function readPref(storage) {
    try { return validShell(storage && storage.getItem(PREF_KEY)) || DEFAULT_SHELL; } catch (_) { return DEFAULT_SHELL; }
  }
  function writePref(storage, v) {
    if (!validShell(v)) return false;
    try { storage.setItem(PREF_KEY, v); return true; } catch (_) { return false; }
  }

  /* Allowlisted URL -> state. Unknown keys and values are dropped silently. */
  function parseLocation(search, hash) {
    const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
    const out = { shell: validShell(q.get('shell')), bay: {}, anchor: null };
    const view = q.get('view'); if (VIEWS.includes(view)) out.bay.view = view;
    const panel = q.get('panel'); if (PANELS.includes(panel)) out.bay.panel = panel;
    for (const [k, kind] of Object.entries(SEL_KEYS)) {
      const v = q.get(k);
      if (v && SAFE_ID.test(v)) { out.bay.sel = { kind, id: v }; if (kind === 'model') { out.bay.view = 'shelf'; out.bay.shelfModel = v; } break; }
    }
    if (!out.bay.sel && q.get('fabric') === '1') out.bay.sel = { kind: 'fabric', id: null };
    if (!out.bay.sel && q.get('doctor') === '1') out.bay.sel = { kind: 'doctor', id: null };
    const a = String(hash || '').replace(/^#/, '');
    if (ANCHORS.includes(a)) out.anchor = a;
    return out;
  }
  function buildSearch(state) {
    const q = new URLSearchParams();
    if (validShell(state.shell)) q.set('shell', state.shell);
    const b = state.bay || {};
    if (state.shell === 'bay') {
      if (VIEWS.includes(b.view) && b.view !== 'bay') q.set('view', b.view);
      if (b.sel && SEL_KEYS[b.sel.kind] && SAFE_ID.test(String(b.sel.id || ''))) q.set(SEL_KEYS[b.sel.kind], b.sel.id);
      else if (b.sel && (b.sel.kind === 'fabric' || b.sel.kind === 'doctor')) q.set(b.sel.kind, '1');
      if (PANELS.includes(b.panel) && b.panel !== 'front' && b.sel && b.sel.kind === 'node') q.set('panel', b.panel);
    }
    const s = q.toString();
    return (s ? '?' + s : '') + (state.shell === 'classic' && ANCHORS.includes(state.anchor) ? '#' + state.anchor : '');
  }

  function create(doc, win) {
    const storage = (() => { try { return win.localStorage; } catch (_) { return null; } })();
    const body = doc.body;
    let bay = null;               /* the Bay registers { show(state), hide(), getState() } */
    let failed = null;            /* failure message once the Bay failed */
    let bayState = {};            /* last Bay selection, restored by RETURN */
    let current = { shell: DEFAULT_SHELL, temp: false, anchor: null };

    function notice(text, actions) {
      let el = doc.getElementById('shell-notice');
      if (!text) { if (el) el.hidden = true; return; }
      if (!el) return;
      el.hidden = false;
      el.querySelector('[data-notice-text]').textContent = text;
      el.querySelectorAll('[data-notice-action]').forEach(b => { b.hidden = !(actions || []).includes(b.dataset.noticeAction); });
    }

    function paint() {
      const pref = readPref(storage);
      body.dataset.shell = current.shell;
      if (current.shell === 'classic' && (current.temp || pref === 'bay') && !failed) {
        notice(current.temp ? 'Classic Console · opened from the Equipment Bay. Your saved interface is unchanged.' : 'Classic Console for this view. Your saved interface is the Equipment Bay.', ['return']);
      } else if (failed) {
        notice('Equipment Bay could not render (' + failed + '). Classic Console shown. Nothing was restarted, retried or cancelled.', ['retry']);
      } else notice(null);
      doc.querySelectorAll('input[name="aination-shell"]').forEach(r => { r.checked = r.value === pref; });
      const optBay = doc.getElementById('shell-opt-bay');
      if (optBay) {
        optBay.disabled = !bay && !!failed;
        const why = doc.getElementById('shell-opt-bay-why');
        if (why) why.textContent = !bay ? (failed ? 'unavailable: ' + failed : 'loading…') : '';
      }
    }

    function show(shell, opts) {
      opts = opts || {};
      shell = validShell(shell) || DEFAULT_SHELL;
      if (shell === 'bay' && (!bay || failed)) shell = 'classic';
      const leaving = current.shell;
      if (leaving === 'bay' && bay && bay.getState) bayState = bay.getState();
      current = { shell, temp: !!opts.temp && shell === 'classic', anchor: opts.anchor || null };
      if (shell === 'bay') {
        paint();
        try { bay.show(opts.bay || bayState); } catch (e) { fail(e); return; }
      } else {
        if (bay && leaving === 'bay') { try { bay.hide(); } catch (_) { /* hiding must never block Classic */ } }
        paint();
        current.view = reveal(current.anchor, opts.view);
      }
      if (opts.push !== false) record(opts.replace);
    }

    /* R0.4: make a Classic destination actually visible. Switch to the view that owns it (the section's
       own data-level unless a view is given), open every closed <details> around it, scroll it into
       view and move focus to it. Presentation only: the owner's own applyView() does the switching. */
    function reveal(anchor, view) {
      const a = anchor ? doc.getElementById(anchor) : null;
      const owning = a && a.closest ? a.closest('main > section[data-level]') : null;
      const want = view || (owning ? owning.getAttribute('data-level') : null) || (doc.body.dataset.view || null);
      if (want && doc.body.dataset.view !== want && typeof win.applyView === 'function') { try { win.applyView(want); } catch (_) { /* classic owns its view */ } }
      if (a) {
        for (let d = a.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) d.open = true;
        if (a.tagName === 'DETAILS') a.open = true;
        if (a.scrollIntoView) a.scrollIntoView({ block: 'start' });
        if (!a.hasAttribute('tabindex') && !/^(A|BUTTON|INPUT|TEXTAREA|SELECT|SUMMARY)$/.test(a.tagName)) a.setAttribute('tabindex', '-1');
        try { a.focus({ preventScroll: true }); } catch (_) { /* focus optional */ }
      }
      return doc.body.dataset.view || want || null;
    }
    function stateNow() {
      return { aination: 1, shell: current.shell, temp: current.temp, anchor: current.anchor, view: current.shell === 'classic' ? (doc.body.dataset.view || current.view || null) : null,
        bay: current.shell === 'bay' && bay && bay.getState ? bay.getState() : bayState };
    }
    function record(replace) {
      if (!win.history || !win.history.pushState) return;
      const st = stateNow();
      const url = buildSearch(st) || win.location.pathname;
      try { (replace ? win.history.replaceState : win.history.pushState).call(win.history, st, '', url); } catch (_) { /* file:// or sandbox */ }
    }

    function fail(err) {
      failed = String(err && err.message || err || 'unknown error').slice(0, 160);
      if (bay) { try { bay.hide(); } catch (_) { /* ignore */ } }
      current = { shell: 'classic', temp: false, anchor: null };
      paint();
      try { win.console && win.console.error && win.console.error('[Equipment Bay] render failed; Classic Console shown:', err); } catch (_) { /* ignore */ }
    }

    const api = {
      PREF_KEY,
      preference: () => readPref(storage),
      /* Settings → Interface. The ONLY writer of the saved preference. */
      setPreference(v) {
        if (!writePref(storage, v)) return false;
        failed = v === 'bay' ? null : failed;
        show(v);
        return true;
      },
      register(b) {
        bay = b;
        paint();
        if (current.shell === 'bay' || (pendingBay && !failed)) { pendingBay = false; show('bay', { replace: true, bay: initial.bay }); }
      },
      reportFailure: fail,
      failed: () => failed,
      current: () => Object.assign({}, current),
      openClassic(opts) { show('classic', Object.assign({ temp: true }, opts || {})); },
      returnToBay() { failed = null; show('bay', { bay: bayState }); },
      /* The Bay calls this on USER navigation only (never from polling). */
      navigated() { if (current.shell === 'bay') record(false); },
      show,
    };

    /* initial shell: URL wins for this view, otherwise the saved preference */
    const initial = parseLocation(win.location.search, win.location.hash);
    const wanted = initial.shell || readPref(storage);
    let pendingBay = wanted === 'bay';
    if (initial.bay && Object.keys(initial.bay).length) bayState = initial.bay;
    current = { shell: 'classic', temp: false, anchor: initial.anchor };
    paint();
    /* a direct Classic anchor (?shell=classic#projects-section) is revealed after app.js has applied its
       saved view (initViewLevel runs on a 0 ms timer), so the owning view and disclosures win */
    if (!pendingBay && initial.anchor) {
      const late = () => { if (current.shell === 'classic' && current.anchor === initial.anchor) { current.view = reveal(initial.anchor); record(true); } };
      show('classic', { anchor: initial.anchor, push: false });
      win.setTimeout(late, 0);
      if (doc.readyState === 'complete') win.setTimeout(late, 30); else win.addEventListener('load', () => win.setTimeout(late, 30));
    }
    record(true);

    /* the Bay must register before the page finishes loading; otherwise it is unavailable */
    const giveUp = () => { if (pendingBay && !bay) { pendingBay = false; fail('Equipment Bay scripts did not load'); } };
    if (doc.readyState === 'complete') win.setTimeout(giveUp, 0); else win.addEventListener('load', () => win.setTimeout(giveUp, 0));

    win.addEventListener('popstate', ev => {
      const st = ev.state && ev.state.aination ? ev.state : Object.assign({ aination: 1, temp: false }, parseLocation(win.location.search, win.location.hash));
      const shell = validShell(st.shell) || readPref(storage);
      if (st.bay) bayState = st.bay;
      show(shell, { push: false, temp: !!st.temp, anchor: st.anchor || null, bay: st.bay, view: st.view || null });
    });

    /* Settings → Interface wiring (markup lives in static/index.html) */
    const dlg = doc.getElementById('interface-dialog');
    const openBtn = doc.getElementById('btn-interface');
    if (openBtn && dlg) openBtn.addEventListener('click', () => { paint(); if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', ''); });
    doc.querySelectorAll('input[name="aination-shell"]').forEach(r => r.addEventListener('change', () => { if (r.checked) api.setPreference(r.value); }));
    const closeBtn = doc.getElementById('interface-close');
    if (closeBtn && dlg) closeBtn.addEventListener('click', () => (dlg.close ? dlg.close() : dlg.removeAttribute('open')));
    /* Rail links into Classic sections, while the Bay is shown, become a temporary Classic handoff. */
    doc.addEventListener('click', e => {
      if (current.shell !== 'bay') return;
      const a = e.target && e.target.closest ? e.target.closest('a[href^="#"]') : null;
      if (!a || (bay && doc.getElementById('bay-shell').contains(a))) return;
      const id = a.getAttribute('href').slice(1);
      if (!ANCHORS.includes(id)) return;
      e.preventDefault();
      api.openClassic({ anchor: id, view: a.dataset.needs || null });
    }, true);
    /* R2: the Classic header's EQUIPMENT BAY link (/?shell=bay). A plain click switches in-page, keeping
       app.js state; modified clicks (new tab/window) follow the real href. */
    const navBay = doc.getElementById('nav-bay');
    if (navBay) navBay.addEventListener('click', e => {
      if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      if (!bay || failed) return;   /* Bay unavailable in this page: let the browser load /?shell=bay */
      e.preventDefault();
      api.returnToBay();
    });
    const n = doc.getElementById('shell-notice');
    if (n) n.addEventListener('click', e => {
      const b = e.target.closest('[data-notice-action]');
      if (!b) return;
      if (b.dataset.noticeAction === 'return' || b.dataset.noticeAction === 'retry') api.returnToBay();
    });
    return api;
  }

  let instance = null;
  function boot() { if (!instance && typeof document !== 'undefined' && document.body) instance = create(document, window); return instance; }
  const exported = { create, parseLocation, buildSearch, readPref, writePref, validShell, PREF_KEY, ANCHORS, DEFAULT_SHELL,
    get: () => instance || boot() };
  if (typeof document !== 'undefined' && document.body && document.getElementById('bay-shell')) boot();
  return exported;
});
