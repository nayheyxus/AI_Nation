/* AI NATION — Equipment Bay · production shell (R0.3).
 *
 * Loaded by static/index.html AFTER app.js, doctor.js, studio.js and shell-pref.js. It:
 *   - reads app.js state through ONE read-only facade (classic-script globals, never written);
 *   - adds GET reads only for facts app.js does not keep, and only while the Bay is shown;
 *   - renders into <div id="bay-shell" class="eb"> as independent regions and patches only the
 *     regions whose HTML changed, preserving selection, focus, scroll and open disclosures;
 *   - presents ASK AI NATION by driving the production composer (bay-ask.js), never a copy;
 *   - hands every action to the EXISTING owner (machine drawer, Doctor, Studio, Classic sections)
 *     without calling an API, and never encodes an action in a URL;
 *   - reports any render failure to AINationShell, which shows the Classic Console.
 * No route, request or authority is added or changed.
 * R2: the one exception is the REINS operator deck — after an explicit confirmation it sends
 * POST /api/reins-ops/nodes/{id}/engine/{start|stop} (the existing verified lifecycle route, whose
 * refusal ladder decides). Machine and REINS status are re-read every 5 s (GET) while the Bay is shown.
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./bay-model.js') : root.BayModel);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.EquipmentBayShell = api;
})(typeof self !== 'undefined' ? self : this, function (BM) {
  'use strict';
  /* R0.5: every error/reason string the Bay captures is sanitised at the point of capture */
  const red = (t, n) => { const v = BM && BM.redactSecrets ? BM.redactSecrets(String(t).replace(/[\r\n\t]+/g, ' ')) : String(t); return n ? v.slice(0, n) : v; };

  /* Read-only facts app.js does not keep. GET only, only while the Bay is visible. */
  /* R2: machine and REINS status are re-read by the Bay itself every 5 s while it is shown, so the
     plates move with the fleet instead of waiting for Classic's 12-15 s cadence. GET only. */
  const STATUS_EVERY_MS = 5000;
  const SHELL_GET = Object.freeze({
    '/api/nodes': STATUS_EVERY_MS,
    '/api/reins-ops': STATUS_EVERY_MS,
    '/api/evidence/nodes': 30000,
    '/api/superbrain/models': 60000,
    '/api/doctor': 30000,
    '/api/nation/doctor/run': 30000,
    '/api/studio/r0/status': 15000,
    '/api/studio/r0/jobs?limit=10': 15000,
  });
  const CONVERSATION_RE = /^[a-f0-9]{32}$/;

  /* Classic owners for workflows the Bay does not port (R0.3 section 8 / 18). */
  const CLASSIC = [
    { key: 'ask', label: 'Ask · normal task', view: 'lab', anchor: 'ask-section' },
    { key: 'superbrain', label: 'Superbrain console', view: 'lab', anchor: 'superbrain-section' },
    { key: 'doctor', label: 'Doctor', click: 'btn-doctor' },
    { key: 'studio', label: 'Studio', click: 'btn-studio-r01' },
    { key: 'modellab', label: 'Model Lab', view: 'workbench', anchor: 'modellab-section' },
    { key: 'projects', label: 'Projects', view: 'workbench', anchor: 'projects-section' },
    { key: 'training', label: 'Training', view: 'workbench', anchor: 'training-section' },
    { key: 'mcp', label: 'MCP · tools', view: 'workbench', anchor: 'mcp-section' },
    { key: 'ops', label: 'Operations · diagnostics', view: 'ops', anchor: 'ops-section' },
    { key: 'runs', label: 'Run history', view: 'ops', anchor: 'runs-section' },
    { key: 'facts', label: 'Verified facts', view: 'ops', anchor: 'facts-section' },
  ];
  const CLASSIC_BY_KEY = Object.fromEntries(CLASSIC.map(c => [c.key, c]));
  CLASSIC_BY_KEY.console = { key: 'console', label: 'Classic Console', view: null, anchor: null };

  /* Selection -> existing owner. kinds: call an existing global, click an existing control,
     open a Classic section (temporary; preference unchanged), or a scoped Doctor / Studio open. */
  const HANDOFF = {
    none: () => [{ label: 'Doctor', kind: 'doctor' }, { label: 'Engineer', kind: 'click', id: 'btn-engineer' }],
    node: id => [{ label: 'Machine details · engine and REINS controls', kind: 'call', fn: 'openMachineDrawer', args: [id] },
      { label: 'REINS Operations (scrolls to this machine only)', kind: 'classic', view: 'ops', anchor: 'ops-section', scope: { node: id } }],
    deployment: id => [{ label: 'Switch or restart in machine details', kind: 'call', fn: 'openMachineDrawer', args: [id] },
      { label: 'Open Model Lab · model scope not supported by the owner', kind: 'classic', view: 'workbench', anchor: 'modellab-section' }],
    link: id => [{ label: 'Machine details', kind: 'call', fn: 'openMachineDrawer', args: [id] }],
    finding: (id, view) => {
      const f = view && view.doctor.findings.find(x => x.id === id);
      /* Doctor reads its own current report: the finding is highlighted, the report/run version is not bound */
      return [{ label: 'Open in Doctor (preview, then confirm) · highlights this finding; report version not bound by the owner', kind: 'doctor', scope: f ? { node: f.anchor.node, code: f.code, report: view.doctor.asOf || null, run: view.doctor.run && view.doctor.run.runId || null } : null }];
    },
    doctor: () => [{ label: 'Open Doctor', kind: 'doctor' }],
    fabric: (id, view) => {
      const r = view && (view.fabric.active || view.fabric.last);
      return [{ label: 'Superbrain console (Classic)', kind: 'classic', view: 'lab', anchor: 'superbrain-section', scope: r ? { job: r.jobId } : null },
        { label: 'Run history', kind: 'classic', view: 'ops', anchor: 'runs-section' }];
    },
    job: id => [{ label: 'This job in Classic', kind: 'classic', view: 'lab', anchor: 'activity-section', scope: { job: id } }],
    studio: (id, view) => {
      const a = view && view.studio.mounted ? view.studio.active.find(x => x.node === id) || null : null;
      const j = !a && view && view.studio.mounted ? view.studio.jobs.find(x => x.node === id) || null : null;
      return [{ label: 'Open Studio · opens the selected Studio R0.1 tab; generation node not preset by the owner', kind: 'studio', scope: { node: id || null, mode: a ? a.mode : j ? j.mode : null, job: a ? a.jobId : j ? j.id : null } }];
    },
    model: () => [{ label: 'Open Model Lab · model scope not supported by the owner', kind: 'classic', view: 'workbench', anchor: 'modellab-section' }],
  };
  function handoffsFor(sel, view) {
    const k = sel && HANDOFF[sel.kind] ? sel.kind : 'none';
    return HANDOFF[k](sel && sel.id, view);
  }

  /* Navigation only: clicks an existing control, calls an existing function, opens a Classic
     section through AINationShell, or opens Doctor / Studio with presentation-only scope.
     It never fetches and never posts. */
  function runHandoff(h, env) {
    const doc = env.document, win = env.window;
    if (!h) return false;
    if (h.kind === 'click') { const el = doc.getElementById(h.id); if (el) { el.click(); return true; } return false; }
    if (h.kind === 'call') { const fn = win[h.fn]; if (typeof fn === 'function') { fn.apply(win, h.args || []); return true; } return false; }
    if (h.kind === 'doctor') {
      const btn = doc.getElementById('btn-doctor');
      if (!btn) return false;
      const dlg = doc.getElementById('doctor-dialog');
      if (dlg && h.scope) { dlg.dataset.bayNode = h.scope.node || ''; dlg.dataset.bayCode = h.scope.code || ''; dlg.dataset.bayReport = h.scope.report || ''; dlg.dataset.bayRun = h.scope.run || ''; }
      btn.click();
      if (h.scope && h.scope.code) focusDoctorFinding(doc, win, h.scope);
      return true;
    }
    if (h.kind === 'studio') {
      /* Bay Studio actions open the accepted R0.1 sheet (#btn-studio-r01). R0 stays reachable
         from Classic (#btn-studio). No resume pointer is seeded here: R0 job ids must not be
         translated into R0.1 state; studio-r01.js owns aination.studio.r01.lastJob itself. */
      const btn = doc.getElementById('btn-studio-r01');
      if (!btn) return false;
      btn.click();
      if (h.scope && h.scope.mode) { const tab = doc.getElementById('studio-r01-tab-' + (h.scope.mode === 'video' ? 'video' : 'image')); if (tab && tab.getAttribute('aria-selected') !== 'true') tab.click(); }
      return true;
    }
    if (h.kind === 'classic') {
      const sh = env.shell;
      if (sh) sh.openClassic({ view: h.view, anchor: h.anchor });
      else if (typeof win.applyView === 'function') win.applyView(h.view);
      if (h.scope && h.scope.job) {
        const row = doc.querySelector('.activity-item[data-job="' + String(h.scope.job).replace(/[^A-Za-z0-9]/g, '') + '"]');
        if (row) row.click();   /* existing Classic behaviour: GET the job and show it */
      }
      if (h.scope && h.scope.node && h.anchor === 'ops-section') {
        const el = doc.querySelector('#ops-section [data-node="' + String(h.scope.node).replace(/[^A-Za-z0-9_-]/g, '') + '"]');
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
      }
      return true;
    }
    return false;
  }
  /* Presentation only: once doctor.js has rendered the report, bring the matching finding into view. */
  function focusDoctorFinding(doc, win, scope) {
    const report = doc.getElementById('doctor-report');
    if (!report) return;
    let tries = 0;
    const look = () => {
      const hit = [...report.querySelectorAll('.doctor-finding')].find(a => {
        const code = a.querySelector('code');
        return code && code.textContent.trim() === scope.code && (!scope.node || a.textContent.includes(scope.node));
      });
      if (hit) { hit.classList.add('bay-handoff-target'); const d = hit.querySelector('details'); if (d) d.open = true; if (hit.scrollIntoView) hit.scrollIntoView({ block: 'center' }); return; }
      if (++tries < 25) win.setTimeout(look, 200);
    };
    win.setTimeout(look, 150);
  }

  /* ---------------------------------------------------------------- shared read-only state facade
     One place reads app.js state. It records only what this browser observed and when:
     observedAt  the time a job object changed (app.js replaces it on every poll it receives)
     grewAt      the time that job's streamed text grew
     Nothing is fetched here; nothing is written to app.js. */
  /* R0.4 event rule: the FIRST sight of a job (or a Studio progress value) only records a baseline.
     An event (grewAt / changedAt) is recorded only when a later observation differs from that
     baseline: retained text on hydration, re-reads of identical state and an unchanged progress
     string are never events. */
  function createFacade(readApp, clock) {
    const track = {};
    const studio = {};
    const stale = new Set();
    let lastConv;
    function observe(job) {
      if (!job || !job.id) return;
      const len = String(job.stream_text || '').length;
      let t = track[job.id];
      if (!t) { track[job.id] = { obj: job, observedAt: clock(), len, grewAt: null }; return; }
      if (t.obj !== job) {
        t.obj = job;
        t.observedAt = clock();
        if (len > t.len) t.grewAt = clock();
        t.len = len;
      }
    }
    function forget(app) { [app.fieldLatestJob, app.activeJob, app.superbrainJob].forEach(j => { if (j && j.id) stale.add(j.id); }); }
    return {
      read() {
        const app = readApp();
        [app.fieldLatestJob, app.activeJob, app.superbrainJob].forEach(observe);
        /* production New conversation sets conversationId to null: everything shown before it is hidden */
        if (lastConv !== undefined && lastConv !== null && app.conversationId === null) forget(app);
        lastConv = app.conversationId;
        app.staleJobIds = [...stale];
        return app;
      },
      resetConversation() { forget(readApp()); lastConv = null; },
      observeStudio(body) {
        (body && Array.isArray(body.nodes) ? body.nodes : []).forEach(n => {
          if (!n || !n.node_id) return;
          const busy = n.busy && n.busy.job_id ? n.busy : null;
          const key = busy ? busy.job_id + '|' + (busy.progress_detail || '') : null;
          const t = studio[n.node_id];
          if (!t || !key || t.key === null || t.jobId !== busy.job_id) { studio[n.node_id] = { key, jobId: busy ? busy.job_id : null, progress: busy ? busy.progress_detail || null : null, changedAt: null }; return; }
          if (t.key !== key) Object.assign(t, { key, progress: busy.progress_detail || null, changedAt: clock() });
        });
      },
      studioTrack() { const o = {}; Object.entries(studio).forEach(([k, v]) => { o[k] = { jobId: v.jobId, progress: v.progress, changedAt: v.changedAt ? new Date(v.changedAt).toISOString() : null }; }); return o; },
      jobTrack() { const o = {}; Object.entries(track).forEach(([k, v]) => { o[k] = { observedAt: v.observedAt ? new Date(v.observedAt).toISOString() : null, grewAt: v.grewAt ? new Date(v.grewAt).toISOString() : null }; }); return o; },
    };
  }

  const TERMINAL_STATES = ['COMPLETE', 'FAILED', 'INTERRUPTED', 'CANCELLED'];
  function isRetired(app, j) { return !!(j && j.id && TERMINAL_STATES.includes(j.state) && Array.isArray(app.staleJobIds) && app.staleJobIds.includes(j.id)); }

  /* app.js state -> Bay snapshot. Original bodies and their read errors are preserved. */
  function snapshotFrom(app, extra, jobTrack, nowIso, more) {
    more = more || {};
    /* R0.5: a finished job from before production's New conversation is RETIRED: it is not current
       work. A retired Superbrain run is still shown, but only as PREVIOUS COMPLETED RUN (historical). */
    const retired = j => isRetired(app, j);
    const jobs = [app.superbrainJob, app.fieldLatestJob, app.activeJob].filter(j => j && j.id && !retired(j))
      .filter((j, i, a) => a.findIndex(x => x.id === j.id) === i);
    const prevSb = retired(app.superbrainJob) ? app.superbrainJob : null;
    const body = p => extra[p] ? (extra[p].error ? { __readError: extra[p].error } : extra[p].body) : null;
    const plain = p => extra[p] && !extra[p].error ? extra[p].body : null;
    const nodesRead = typeof app.lastCheckedAt === 'number' && Array.isArray(app.nodesCache);
    /* R2: the Bay's own 5 s reads win when present; app.js's cache is the fallback (first paint). */
    const ownN = extra['/api/nodes'], ownO = extra['/api/reins-ops'];
    const ownNodes = ownN && !ownN.error && ownN.body && Array.isArray(ownN.body.nodes) ? ownN.body.nodes : null;
    const ownOps = ownO && !ownO.error && ownO.body && Array.isArray(ownO.body.nodes) ? ownO.body : null;
    return {
      now: nowIso,
      nodes: ownNodes ? { nodes: ownNodes } : nodesRead ? { nodes: app.nodesCache } : null,
      /* R0.4: a newer read failure stays visible even when a cached snapshot exists */
      nodesError: ownN && ownN.error ? 'GET /api/nodes: ' + red(ownN.error, 120) : ownNodes ? null : app.apiErr ? 'GET /api/nodes: ' + red(app.apiErr, 120) : nodesRead ? null : 'no fleet snapshot read yet',
      reinsOps: ownOps || (ownO && ownO.error ? (ownO.lastBody || null) : app.opsState && !app.opsState.error ? app.opsState : null),
      reinsOpsError: ownO && ownO.error ? ownO.error : (!ownOps && app.opsState && app.opsState.error ? red(app.opsState.error, 120) : null),
      opsLocal: more.opsLocal || {},
      jobs, jobTrack,
      evidence: plain('/api/evidence/nodes'),
      catalog: plain('/api/superbrain/models'),
      doctor: body('/api/doctor'),
      doctorRun: body('/api/nation/doctor/run'),
      studio: studioSnapshot(extra),
      studioTrack: more.studioTrack || {},
      historicalJob: prevSb || more.historicalJob || null, historicalReadAt: prevSb ? nowIso : more.historicalReadAt || null,
      provenance: null,
    };
  }

  /* Studio read states: 404 = not in this build; any other failure = unavailable (never "absent"). */
  function studioSnapshot(extra) {
    const st = extra['/api/studio/r0/status'], jb = extra['/api/studio/r0/jobs?limit=10'];
    if (!st || (!st.body && !st.error)) return null;
    if (st.error) return st.httpStatus === 404 ? { absent: true } : { statusError: st.error };
    return { status: st.body, jobs: jb && !jb.error ? jb.body : null, jobsError: jb && jb.error ? jb.error : null };
  }

  /* ---------------------------------------------------------------- region patching */
  function focusKey(el) {
    if (!el || !el.getAttribute) return null;
    /* R0.4: a disclosure summary is identified by its <details> key */
    if (el.tagName === 'SUMMARY' && el.parentElement) {
      const d = el.parentElement;
      const k = d.getAttribute('data-layer') || d.getAttribute('data-key');
      if (k) return 'summary=' + k + '|';
    }
    if (el.tagName === 'CODE' && el.classList && el.classList.contains('hash')) return 'hash=' + el.textContent + '|';
    if (el.classList && el.classList.contains('strip') && el.classList.contains('shelf')) return 'shelf=strip|';
    for (const a of ['data-copy-model', 'data-models', 'data-op', 'data-sel-kind', 'data-ui', 'data-handoff', 'data-classic', 'data-dock', 'id']) {
      const v = el.getAttribute(a);
      if (v !== null) return a + '=' + v + '|' + (el.getAttribute('data-sel-id') || el.getAttribute('data-op-node') || el.getAttribute('data-val') || '');
    }
    return null;
  }
  function findByKey(root, key) {
    if (!key) return null;
    const [attr, rest] = key.split('=');
    const [val, sub] = rest.split('|');
    if (attr === 'summary') { const d = [...root.querySelectorAll('details')].find(x => (x.getAttribute('data-layer') || x.getAttribute('data-key')) === val); return d ? d.querySelector('summary') : null; }
    if (attr === 'shelf') return root.querySelector('.strip.shelf');
    if (attr === 'hash') return [...root.querySelectorAll('code.hash')].find(x => x.textContent === val) || null;
    return [...root.querySelectorAll('[' + attr + ']')].find(el => el.getAttribute(attr) === val &&
      (el.getAttribute('data-sel-id') || el.getAttribute('data-op-node') || el.getAttribute('data-val') || '') === sub) || null;
  }
  /* Replace a region only when its HTML changed. Focus, scroll and <details> survive. */
  function patchRegion(el, html, scope, doc) {
    if (!el || el.__html === html) return false;
    const active = doc.activeElement;
    const wasInside = !!(active && active !== el && el.contains(active));
    const fk = wasInside ? focusKey(active) : null;
    const scrolls = {};
    el.querySelectorAll('[data-scroll]').forEach(s => { scrolls[s.getAttribute('data-scroll')] = s.scrollTop; });
    const opened = {};
    if (el.__scope === scope) el.querySelectorAll('details[data-layer],details[data-key]').forEach(d => { opened[d.getAttribute('data-layer') || d.getAttribute('data-key')] = d.open; });
    /* A selected full hash (copy fallback, or the user selecting it) survives the re-render. */
    const win = doc.defaultView, sel0 = win && win.getSelection ? win.getSelection() : null;
    let selHash = null;
    if (sel0 && sel0.rangeCount && !sel0.isCollapsed) {
      const n = sel0.anchorNode, he = n && (n.nodeType === 1 ? n : n.parentElement);
      const c = he && he.closest && he.closest('code.hash');
      if (c && el.contains(c)) selHash = c.textContent;
    }
    el.innerHTML = html;
    el.__html = html; el.__scope = scope;
    if (selHash) {
      const c = [...el.querySelectorAll('code.hash')].find(x => x.textContent === selHash);
      if (c && doc.createRange) { const rg = doc.createRange(); rg.selectNodeContents(c); sel0.removeAllRanges(); sel0.addRange(rg); }
    }
    Object.entries(opened).forEach(([k, v]) => { const d = el.querySelector('details[data-layer="' + k + '"],details[data-key="' + k + '"]'); if (d) d.open = v; });
    el.querySelectorAll('[data-scroll]').forEach(s => { const v = scrolls[s.getAttribute('data-scroll')]; if (v !== undefined) s.scrollTop = v; });
    if (wasInside) {
      let f = fk ? findByKey(el, fk) : null;
      /* R2: a control that became disabled cannot hold focus; stay on the same machine's Status button */
      if (f && f.disabled && f.getAttribute('data-op-node')) f = el.querySelector('[data-op="status"][data-op-node="' + f.getAttribute('data-op-node') + '"]') || null;
      if (f && f.focus) f.focus({ preventScroll: true });
      else {
        /* the focused control is gone. R0.5: a hash-copy control falls back to its model's Shelf row,
           then to the Shelf itself; anything else stays inside this region. Never <body>. */
        let alt = null;
        if (fk && fk.indexOf('data-copy-model=') === 0) {
          const id = fk.slice('data-copy-model='.length).split('|')[0];
          const host = el.closest('#bay-shell') || doc;
          alt = [...host.querySelectorAll('[data-sel-kind="model"]')].find(x => x.getAttribute('data-sel-id') === id) || host.querySelector('.strip.shelf');
        }
        const target = alt || el;
        if (!/^(BUTTON|A|INPUT|TEXTAREA|SELECT|SUMMARY)$/.test(target.tagName) && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
        target.focus({ preventScroll: true });
      }
    }
    return true;
  }

  /* ---------------------------------------------------------------- mount */
  function mount(doc, win) {
    const M = win.BayModel, R = win.BayRender, A = win.BayAsk;
    const host = doc.getElementById('bay-shell');
    const shellApi = win.AINationShell && win.AINationShell.get ? win.AINationShell.get() : null;
    if (!M || !R || !A || !host) { if (shellApi) shellApi.reportFailure('Equipment Bay scripts incomplete'); return null; }
    R.setAssets({ brand: 'equipment-bay/brand/', art: 'art/', labs: 'future-modules/' });
    const bridge = A.bridge(doc);
    const ui = { view: 'bay', panel: 'front', sel: null, shelfModel: null, dock: 'closed', target: 'task', insp: null };
    const extra = {};
    const conv = { id: null, body: null, error: null, loadedFor: null, inflight: false };
    let visible = false, built = false, timers = [], lastView = null;

    /* Lexical globals declared by app.js (classic script). typeof keeps a missing one safe. */
    /* eslint-disable no-undef */
    const readApp = () => ({
      nodesCache: typeof nodesCache !== 'undefined' ? nodesCache : null,
      lastCheckedAt: typeof lastCheckedAt !== 'undefined' ? lastCheckedAt : null,
      apiErr: typeof apiErr !== 'undefined' ? apiErr : null,
      opsState: typeof opsState !== 'undefined' ? opsState : null,
      activeJob: typeof activeJob !== 'undefined' ? activeJob : null,
      fieldLatestJob: typeof fieldLatestJob !== 'undefined' ? fieldLatestJob : null,
      superbrainJob: typeof superbrainJob !== 'undefined' ? superbrainJob : null,
      superbrainState: typeof superbrainState !== 'undefined' ? superbrainState : null,
      superbrainAskFeedback: typeof superbrainAskFeedback !== 'undefined' ? superbrainAskFeedback : '',
      conversationId: typeof conversationId !== 'undefined' ? conversationId : null,
      selectedMode: typeof selectedMode !== 'undefined' ? selectedMode : null,
      modes: typeof modes !== 'undefined' ? modes : [],
      fieldMotionEnabled: typeof fieldMotionEnabled !== 'undefined' ? fieldMotionEnabled : null,
    });
    /* eslint-enable no-undef */
    const facade = createFacade(readApp, () => Date.now());

    function askApp(app) {
      const D = win.Derive;
      const posture = D && D.deriveSuperbrainPosture && app.superbrainState ? D.deriveSuperbrainPosture(app.superbrainState) : null;
      return {
        modes: app.modes, selectedMode: app.selectedMode, conversationId: app.conversationId,
        conversation: conv.body, conversationError: conv.id === app.conversationId ? conv.error : null,
        taskJob: app.fieldLatestJob || app.activeJob, superbrainJob: app.superbrainJob,
        staleJobIds: app.staleJobIds || [],
        superbrainAskable: !!(posture && posture.askable) && bridge.superbrainAvailable(),
        superbrainFeedback: app.superbrainAskFeedback || null, submitError: bridge.submitError(),
      };
    }

    /* conversation history: GET /api/conversations/{id}, only on change or turn completion */
    function syncConversation(app) {
      const id = app.conversationId && CONVERSATION_RE.test(app.conversationId) ? app.conversationId : null;
      const job = app.fieldLatestJob;
      const marker = id + '|' + (job && job.id) + '|' + (job && ['COMPLETE', 'FAILED', 'INTERRUPTED'].includes(job.state) ? 'done' : 'live');
      if (!id) { conv.id = null; conv.body = null; conv.error = null; conv.loadedFor = marker; return; }
      if (conv.loadedFor === marker || conv.inflight || ui.dock !== 'open') return;
      conv.inflight = true;
      win.fetch('/api/conversations/' + id, { method: 'GET', cache: 'no-store' })
        .then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
        .then(b => { conv.id = id; conv.body = b; conv.error = null; })
        .catch(e => { conv.id = id; conv.error = red(e && e.message || e, 160); })
        .finally(() => { conv.inflight = false; conv.loadedFor = marker; safeRender(); });
    }

    /* Fleet Model Selection R1: the Models drawer (bay-models.js, an ES module) owns its own region
       (#eb-models, static, never patched by the shell) and its own reads/switch through the reviewed
       model-selection.js functions. The shell only opens/closes it, keeps machine selection in sync and
       hands it presentation context. Created lazily: the module may finish loading after this script. */
    let drawer = null;
    function ensureDrawer() {
      if (drawer) return drawer;
      const el = host.querySelector('#eb-models');
      if (!el || !win.BayModels || typeof win.BayModels.createModelsDrawer !== 'function') return null;
      drawer = win.BayModels.createModelsDrawer({
        root: el, win,
        onSelectNode: id => select({ kind: 'node', id }),
        /* a Doctor finding is shown by the inspector: close the drawer so nothing hides it */
        onFinding: id => { drawer.close(); select({ kind: 'finding', id }); },
        onChange: () => safeRender(),
        onClose: id => {
          safeRender();
          const b = host.querySelector('.fp[data-node="' + String(id).replace(/[^A-Za-z0-9_-]/g, '') + '"] [data-models]') || host.querySelector('[data-models-open]');
          if (b && doc.activeElement && (doc.activeElement === doc.body || !doc.activeElement.isConnected || host.querySelector('#eb-models').contains(doc.activeElement))) b.focus();
        },
      });
      return drawer;
    }
    function openModels(id, opener) {
      const d = ensureDrawer();
      if (!d || !id) return false;
      select({ kind: 'node', id });
      d.open(id, opener);
      /* keep the chosen machine's faceplate header in view (narrow layouts shrink the rack) */
      (win.requestAnimationFrame || (f => win.setTimeout(f, 16)))(() => {
        const sc = host.querySelector('.stagescroll');
        const fp = host.querySelector('.fp[data-node="' + String(id).replace(/[^A-Za-z0-9_-]/g, '') + '"]');
        if (!sc || !fp || !fp.getBoundingClientRect) return;
        const a = sc.getBoundingClientRect(), b = fp.getBoundingClientRect();
        if (b.top < a.top || b.top > a.bottom - 60) sc.scrollTop += b.top - a.top - 6;
        if (b.left < a.left || b.right > a.right) sc.scrollLeft += b.left - a.left - 6;
      });
      return true;
    }
    win.addEventListener('baymodels:ready', () => { if (visible) safeRender(); });

    function build() {
      host.innerHTML = R.skeleton({ dock: {}, models: true }) + `<dialog id="eb-opconfirm" class="opconfirm" aria-labelledby="eb-opconfirm-title"><h2 id="eb-opconfirm-title" data-c="title"></h2><p data-c="what"></p><p class="opwhy" data-c="why"></p><p class="ophow" data-c="how"></p><div class="opbtns"><button type="button" class="opb ghost" data-c="cancel">Cancel</button><button type="button" class="opb halt" data-c="go">Confirm</button></div></dialog>`;
      built = true;
      host.querySelectorAll('[data-region]').forEach(r => { r.__html = null; });
      const ta = host.querySelector('#eb-ask');
      ta.value = bridge.draft(ui.target);
    }

    let reflowing = false;
    function render() {
      if (!visible) return;
      if (!built) build();
      const app = facade.read();
      const nowIso = new Date().toISOString();
      syncHistory(app);
      const snap = snapshotFrom(app, extra, facade.jobTrack(), nowIso, { studioTrack: facade.studioTrack(), historicalJob: hist.job, historicalReadAt: hist.at, opsLocal: ops.local });
      const view = M.buildView(snap, { now: nowIso, sourceLabel: 'live', studioDerive: win.AINationStudioDerive || null, doctorApi: win.AINationDoctor || null });
      lastView = view;
      if (ui.sel && ui.sel.kind === 'node' && !view.nodes.some(n => n.id === ui.sel.id) && view.nodes.length) ui.sel = null;
      /* R0.5c: plates size to the rack's usable width (presentation only; quantised in the renderer) */
      const sc = host.querySelector('.stagescroll');
      if (R.setStageWidth) R.setStageWidth(sc ? sc.clientWidth : 0);
      const md = ensureDrawer();
      if (md) md.setFleet(view.nodes.map(n => ({ id: n.id, name: n.name, findings: n.findings })));
      const regions = R.renderRegions(view, ui, null, { mounted: true, controls: true, refresh: refreshState(), handoffs: handoffsFor(ui.sel, view), classic: CLASSIC, studioEntry: !!doc.getElementById('btn-studio-r01'), modelsState: md ? md.summary() : null });
      const scope = JSON.stringify([ui.sel, ui.panel]);
      for (const [k, html] of Object.entries(regions)) patchRegion(host.querySelector('[data-region="' + k + '"]'), html, k === 'inspector' ? scope : k, doc);
      host.classList.toggle('insp-hidden', ui.insp === false);
      host.classList.toggle('insp-open', ui.insp === true);
      host.classList.toggle('has-sel', !!ui.sel);
      host.classList.toggle('models-open', !!(md && md.isOpen()));
      /* the operator's explicit MOTION OFF (app.js cc.field.motion) also stops conduit pulses */
      const motion = app.fieldMotionEnabled === false ? 'off' : 'on';
      if (host.dataset.motion !== motion) host.dataset.motion = motion;
      host.classList.toggle('dock-open', ui.dock === 'open');
      renderDock(app);
      /* R0.5c: if this render changed the rack's width (inspector shown/hidden), re-flow once */
      if (R.setStageWidth && sc && sc.clientWidth && !reflowing) {
        const before = sc.clientWidth;
        if (R.setStageWidth(before)) { reflowing = true; try { render(); } finally { reflowing = false; } }
      }
    }

    function renderDock(app) {
      syncConversation(app);
      const av = A.deriveAskView(askApp(app), { derive: win.Derive, now: new Date().toISOString(), target: ui.target });
      patchRegion(host.querySelector('[data-dock-region="modes"]'), R.dockModes(av), 'modes', doc);
      const st = host.querySelector('[data-dock-region="status"]');
      const stText = R.dockStatus(av);
      if (st && st.textContent !== stText) st.textContent = stText;
      const th = host.querySelector('[data-dock-region="thread"]');
      if (th) {
        th.hidden = ui.dock !== 'open';
        const follow = !win.Derive || win.Derive.shouldAutoFollow(th.scrollTop, th.clientHeight, th.scrollHeight);
        if (patchRegion(th, R.dockThread(av), 'thread', doc) && follow) th.scrollTop = th.scrollHeight;
      }
      const ta = host.querySelector('#eb-ask');
      if (ta && doc.activeElement !== ta) { const v = bridge.draft(ui.target); if (ta.value !== v) ta.value = v; }
      const send = host.querySelector('[data-dock="send"]');
      if (send) send.disabled = !bridge.canTransmit(ui.target);
      /* app.js newConversation() refuses while a request is in flight; the Bay mirrors that rule
         instead of pretending to clear a thread the owner keeps. */
      const nb = host.querySelector('[data-dock="new"]');
      if (nb) {
        /* R0.5: aria-disabled, not disabled: the click is always delivered and checked against app.js at
           that instant, so New works the moment the owner allows it (no wait for the next render tick). */
        const busy = !!app.activeJob;
        if (nb.getAttribute('aria-disabled') !== String(busy)) nb.setAttribute('aria-disabled', String(busy));
        const t = busy ? 'New conversation is available when the request in flight finishes (Classic rule)' : 'Start a new conversation (production New conversation)';
        if (nb.title !== t) nb.title = t;
      }
      host.querySelectorAll('[data-dock="target"]').forEach(b => { const on = b.dataset.val === ui.target; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
      const exp = host.querySelector('[data-dock="toggle"]');
      if (exp) { exp.setAttribute('aria-expanded', String(ui.dock === 'open')); exp.textContent = ui.dock === 'open' ? '▾' : '▴'; }
      if (ta) ta.placeholder = ui.target === 'superbrain' ? (av.superbrainAskable ? 'Ask Superbrain…  Ctrl+Enter transmits' : 'Superbrain is not askable now') : 'Ask anything…  Ctrl+Enter transmits';
    }

    function safeRender() {
      try { render(); } catch (e) { stopTimers(); visible = false; if (shellApi) shellApi.reportFailure(e); else throw e; }
    }

    /* GET collectors: single-flight per path, original bodies and errors kept with their time */
    /* Read ownership (R0.4): these GETs belong to the Bay and run only while the Bay is shown and the
       tab is visible. While an owner dialog that reads the same facts is open (Doctor, Studio), the Bay
       pauses its own read of them so the two never poll in parallel; the owner keeps its readers. */
    const OWNER_DIALOG = { '/api/doctor': 'doctor-dialog', '/api/nation/doctor/run': 'doctor-dialog',
      '/api/studio/r0/status': 'studio-dialog', '/api/studio/r0/jobs?limit=10': 'studio-dialog' };
    function ownerActive(path) { const d = OWNER_DIALOG[path] && doc.getElementById(OWNER_DIALOG[path]); return !!(d && d.open); }
    function read(path, url) {
      if (!visible || doc.hidden || ownerActive(path)) return Promise.resolve();
      const slot = extra[path] || (extra[path] = {});
      if (slot.inflight) return Promise.resolve();
      slot.inflight = true;
      return win.fetch(url || path, { method: 'GET', cache: 'no-store' })
        .then(r => r.ok ? r.json().then(b => { slot.body = b; slot.lastBody = b; slot.okAt = Date.now(); slot.error = null; slot.httpStatus = r.status; if (path === '/api/studio/r0/status') facade.observeStudio(b); })
          : Promise.reject(Object.assign(new Error('HTTP ' + r.status), { httpStatus: r.status })))
        /* the last good body is kept for reference, but the error is what the model sees */
        .catch(e => { slot.error = red(e && e.message || e, 160); slot.httpStatus = e && e.httpStatus || 0; })
        .finally(() => { slot.inflight = false; slot.at = Date.now(); safeRender(); });
    }

    /* Historical Superbrain (R0.4): when this console holds no Superbrain job, read the newest
       completed one ONCE on Bay entry and again only when a job finishes. Bounded: two GETs, no loop. */
    const hist = { job: null, at: null, key: null, inflight: false };
    function syncHistory(app) {
      const current = [app.superbrainJob, app.activeJob, app.fieldLatestJob].some(j => j && (j.mode === 'SUPERBRAIN' || j.selected_node === 'SUPERBRAIN'));
      if (current) return;   /* a current run wins; a retired one is shown as history without any read */
      const key = (app.fieldLatestJob ? app.fieldLatestJob.id + ':' + app.fieldLatestJob.state : '-') + '|' + entries;
      if (hist.key === key || hist.inflight) return;
      hist.key = key; hist.inflight = true;
      win.fetch('/api/jobs', { method: 'GET', cache: 'no-store' })
        .then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
        .then(b => {
          const row = (b && Array.isArray(b.jobs) ? b.jobs : []).find(j => j && j.mode === 'SUPERBRAIN' && ['COMPLETE', 'FAILED', 'INTERRUPTED', 'CANCELLED'].includes(j.state));
          if (!row || !/^[A-Za-z0-9]{1,32}$/.test(String(row.id))) return null;
          return win.fetch('/api/jobs/' + row.id, { method: 'GET', cache: 'no-store' }).then(r => r.ok ? r.json() : null);
        })
        .then(j => { hist.job = j && j.id ? j : null; hist.at = new Date().toISOString(); })
        .catch(() => { hist.job = null; })
        .finally(() => { hist.inflight = false; safeRender(); });
    }
    /* ---------------------------------------------------------------- R2 refresh status */
    function refreshState() {
      const slots = ['/api/nodes', '/api/reins-ops'].map(p => extra[p] || {});
      const okAt = Math.max(0, ...slots.map(s => s.okAt || 0)) || null;
      const failed = slots.some(s => s.error);
      const state = doc.hidden ? 'paused' : failed ? 'failed' : okAt && Date.now() - okAt > 3 * STATUS_EVERY_MS ? 'stale' : 'live';
      return { at: okAt, state, every: STATUS_EVERY_MS, inflight: slots.some(s => s.inflight) };
    }
    function refreshNow(force) {
      read('/api/nodes');
      return read('/api/reins-ops', force ? '/api/reins-ops?force=true' : null);
    }

    /* ---------------------------------------------------------------- R2 REINS operator controls
       The ONLY writes the Bay makes: POST /api/reins-ops/nodes/{id}/engine/{start|stop}, the same verified
       lifecycle route Classic's REINS Operations panel uses (adapters/reins_ops.request_action: the backend
       re-checks its refusal ladder, refuses foreign processes, never kills a PID, and verifies by re-probing).
       Each POST happens only from the confirm dialog's own button, after re-checking the current view. */
    const ops = { local: {}, polls: {} };
    const OP_ACTIONS = { start: 'Start', stop: 'Stop' };
    const SAFE_NODE = /^[A-Za-z0-9]{1,32}$/;
    let confirmFor = null, confirmReturn = null;
    function nodeOps(id) { const n = lastView && lastView.nodes.find(x => x.id === id); return n ? n.ops : null; }
    function opConfirm() { return host.querySelector('#eb-opconfirm'); }
    function openConfirm(id, action, trigger) {
      const o = nodeOps(id);
      if (!o || !o.controls || !OP_ACTIONS[action] || !o.controls[action].allowed) return;
      const dlg = opConfirm();
      if (!dlg) return;
      const n = lastView.nodes.find(x => x.id === id);
      const what = action === 'stop'
        ? 'This stops the production engine' + (o.loaded ? ' serving ' + o.loaded : '') + ' on ' + id + '. Requests to ' + id + ' fail until it is started again. Studio, Superbrain and other machines are not touched.'
        : 'This starts REINS\'s configured model' + (o.startTarget ? ' (' + o.startTarget + ')' : '') + ' on ' + id + '. Loading takes GPU memory and may take a minute.';
      dlg.querySelector('[data-c="title"]').textContent = OP_ACTIONS[action] + ' the engine on ' + id + '?';
      dlg.querySelector('[data-c="what"]').textContent = what;
      dlg.querySelector('[data-c="why"]').textContent = 'REINS says: ' + o.controls[action].reason + '. Current view: engine ' + o.engineState + ' · ' + o.ownWord + (n && n.model && n.model.display ? ' · serving ' + n.model.display : '') + '.';
      dlg.querySelector('[data-c="how"]').textContent = 'Sent through the REINS lifecycle route (verified afterwards by re-probing). REINS refuses a process it does not own; nothing is killed by process id.';
      const go = dlg.querySelector('[data-c="go"]');
      go.textContent = OP_ACTIONS[action] + ' engine';
      go.className = 'opb ' + (action === 'stop' ? 'halt' : 'go');
      confirmFor = { id, action, token: Math.random().toString(36).slice(2) };
      go.dataset.token = confirmFor.token;
      confirmReturn = trigger || null;
      if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
      const cancel = dlg.querySelector('[data-c="cancel"]'); if (cancel) cancel.focus();
    }
    function closeConfirm() {
      const dlg = opConfirm();
      confirmFor = null;
      if (dlg && dlg.open) { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); }
      const back = confirmReturn && host.querySelector('[data-op="' + confirmReturn.op + '"][data-op-node="' + confirmReturn.node + '"]');
      if (back && back.focus) back.focus({ preventScroll: true });
      confirmReturn = null;
    }
    function submitOp(token) {
      const c = confirmFor;
      if (!c || c.token !== token) return;
      closeConfirm();
      const o = nodeOps(c.id);
      /* re-check against the newest view: a control that became refused is not sent */
      if (!o || !o.controls || !o.controls[c.action] || !o.controls[c.action].allowed || !SAFE_NODE.test(c.id)) {
        ops.local[c.id] = { action: c.action, state: 'REFUSED', reason: o && o.controls && o.controls[c.action] ? o.controls[c.action].reason : 'status changed before sending', at: Date.now() };
        safeRender(); return;
      }
      ops.local[c.id] = { action: c.action, state: 'REQUESTED', at: Date.now() };
      safeRender();
      win.fetch('/api/reins-ops/nodes/' + c.id + '/engine/' + c.action, { method: 'POST', cache: 'no-store' })
        .then(r => r.json().catch(() => ({})).then(b => ({ ok: r.ok, status: r.status, b })))
        .then(({ ok, status, b }) => {
          if (!ok || !b || !b.operation_id) { ops.local[c.id] = { action: c.action, state: 'REFUSED', reason: red((b && b.detail) || ('HTTP ' + status), 160), at: Date.now() }; return; }
          ops.local[c.id] = { action: c.action, state: b.state || 'RUNNING', opId: String(b.operation_id), at: Date.now() };
          pollOp(c.id);
        })
        .catch(e => { ops.local[c.id] = { action: c.action, state: 'FAILED', reason: 'request failed: ' + red(e && e.message || e, 120) + ' — outcome unknown; use Status', at: Date.now() }; })
        .finally(() => { refreshNow(true); safeRender(); });
    }
    function pollOp(id) {
      const l = ops.local[id];
      if (!l || !l.opId || !/^[A-Za-z0-9]{1,32}$/.test(l.opId) || ops.polls[id]) return;
      let misses = 0;
      const tick = () => {
        ops.polls[id] = null;
        const cur = ops.local[id];
        if (!cur || cur.opId !== l.opId) return;
        win.fetch('/api/reins-ops/operations/' + l.opId, { method: 'GET', cache: 'no-store' })
          .then(r => r.ok ? r.json() : Promise.reject(Object.assign(new Error('HTTP ' + r.status), { httpStatus: r.status })))
          .then(op => { misses = 0; Object.assign(cur, { state: op.state, reason: op.reason || null, checks: op.checks || [], verified: op.verified === true, environmentLabel: op.environment_label || null, at: Date.now() }); })
          .catch(e => { misses++; if ((e && e.httpStatus === 404) || misses > 5) Object.assign(cur, { state: 'FAILED', reason: 'operation record unavailable — the result is unknown; use Status', at: Date.now() }); })
          .finally(() => {
            refreshNow(true);
            safeRender();
            if (['RUNNING', 'VERIFYING', 'REQUESTED'].includes(cur.state)) ops.polls[id] = win.setTimeout(tick, 1500);
            else win.setTimeout(() => { if (ops.local[id] === cur) { delete ops.local[id]; safeRender(); } }, 120000);
          });
      };
      ops.polls[id] = win.setTimeout(tick, 1200);
    }

    let entries = 0;
    function startTimers() {
      stopTimers();
      Object.entries(SHELL_GET).forEach(([p, every]) => { read(p); timers.push(win.setInterval(() => read(p), every)); });
      timers.push(win.setInterval(safeRender, 1000));   /* re-read app.js memory; patches only changed regions */
    }
    function stopTimers() { timers.forEach(t => win.clearInterval(t)); timers = []; }

    function select(sel, opts) {
      const prev = ui.sel;
      const same = !!(prev && sel && prev.kind === sel.kind && (prev.id ?? null) === (sel.id ?? null));
      if (same && (!opts || !opts.force)) return;   /* idempotent: a double activation adds no history */
      ui.sel = sel;
      if (sel) ui.insp = null;   /* a new selection always shows the inspector */
      /* an open Models drawer follows the selected machine */
      if (drawer && drawer.isOpen() && sel && (sel.kind === 'node' || sel.kind === 'deployment') && sel.id && sel.id !== drawer.node()) drawer.setNode(sel.id);
      if (sel && sel.kind === 'model') { ui.view = 'shelf'; ui.shelfModel = sel.id; }
      if (!sel || sel.kind !== 'node' || !prev || prev.kind !== 'node' || prev.id !== sel.id) ui.panel = 'front';
      safeRender();
      if (!opts || opts.push !== false) shellApi && shellApi.navigated();
    }

    function onClick(e) {
      const t = e.target;
      /* R2: confirm dialog (outside the regions, never re-rendered by polling) */
      const cd = t.closest('#eb-opconfirm [data-c]');
      if (cd) { if (cd.dataset.c === 'cancel') closeConfirm(); else if (cd.dataset.c === 'go') submitOp(cd.dataset.token); return; }
      /* R2: EQUIPMENT BAY is a real link (/?shell=bay). A plain click stays in-page: back to the whole rack. */
      const nav = t.closest('[data-nav="home"]');
      if (nav) {
        if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;   /* new tab / window: the browser follows the href */
        e.preventDefault();
        ui.view = 'bay'; ui.panel = 'front';
        if (ui.sel) select(null); else { safeRender(); shellApi && shellApi.navigated(); }
        return;
      }
      const opb = t.closest('[data-op]');
      if (opb && host.contains(opb)) {
        const id = opb.getAttribute('data-op-node'), a = opb.getAttribute('data-op');
        if (!SAFE_NODE.test(String(id))) return;
        if (a === 'status') { select({ kind: 'node', id }); refreshNow(true); return; }
        if (opb.disabled || opb.getAttribute('aria-disabled') === 'true') return;
        openConfirm(id, a, { op: a, node: id });
        return;
      }
      const dock = t.closest('[data-dock]');
      if (dock) {
        const k = dock.dataset.dock;
        if (k === 'toggle') { ui.dock = ui.dock === 'open' ? 'closed' : 'open'; safeRender(); }
        else if (k === 'target') { ui.target = dock.dataset.val === 'superbrain' ? 'superbrain' : 'task'; const ta = host.querySelector('#eb-ask'); ta.value = bridge.draft(ui.target); safeRender(); }
        else if (k === 'mode') { bridge.selectMode(dock.dataset.val); safeRender(); }
        else if (k === 'new') {
          /* production owns the conversation: clear the Bay thread only once app.js has cleared it */
          if (!readApp().activeJob) {
            bridge.newConversation();
            if (readApp().conversationId === null) { facade.resetConversation(); conv.body = null; conv.id = null; }
          }
          safeRender();
        }
        else if (k === 'send') transmit();
        return;
      }
      /* Models: a faceplate's Models button selects that machine and opens its drawer; the toolbar
         Models entry opens it for the selected machine (or the first), and closes it when open.
         Modified clicks keep the link's own behaviour (the classic page in a new tab). */
      const mo = t.closest('[data-models],[data-models-open]');
      if (mo && !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button > 0) && ensureDrawer()) {
        e.preventDefault();
        if (mo.hasAttribute('data-models-open') && drawer.isOpen()) { drawer.close(); return; }
        const cur = ui.sel && (ui.sel.kind === 'node' || ui.sel.kind === 'deployment') ? ui.sel.id : null;
        openModels(mo.getAttribute('data-models') || cur || (lastView && lastView.nodes[0] && lastView.nodes[0].id), mo);
        return;
      }
      const cp = t.closest('[data-copy]');
      if (cp) {
        const v = cp.getAttribute('data-copy');
        try { if (win.navigator && win.navigator.clipboard) win.navigator.clipboard.writeText(v); } catch (_) { /* clipboard optional */ }
        const code = cp.closest('.ibody') && [...cp.closest('.ibody').querySelectorAll('code.hash')].find(c => c.textContent === v);
        if (code && doc.createRange && win.getSelection) { code.focus(); const rg = doc.createRange(); rg.selectNodeContents(code); const sl = win.getSelection(); sl.removeAllRanges(); sl.addRange(rg); }
        return;
      }
      const pe = t.closest('[data-product="studio"]');
      if (pe) { runHandoff({ kind: 'studio', scope: null }, { document: doc, window: win, shell: shellApi }); return; }
      const h = t.closest('[data-handoff]');
      if (h) { runHandoff(handoffsFor(ui.sel, lastView)[Number(h.dataset.handoff)], { document: doc, window: win, shell: shellApi }); return; }
      const c = t.closest('[data-classic]');
      if (c) {
        const dest = CLASSIC_BY_KEY[c.dataset.classic];
        if (c.dataset.classic === 'job') { runHandoff(HANDOFF.job(c.dataset.job)[0], { document: doc, window: win, shell: shellApi }); return; }
        if (dest && dest.click) { const b = doc.getElementById(dest.click); if (b) b.click(); return; }
        if (dest && shellApi) shellApi.openClassic({ view: dest.view, anchor: dest.anchor });
        return;
      }
      const u = t.closest('[data-ui]');
      if (u) {
        if (u.dataset.ui === 'refresh') { refreshNow(true); safeRender(); return; }
        if (u.dataset.ui === 'view') { ui.view = u.dataset.val; safeRender(); shellApi && shellApi.navigated(); }
        else if (u.dataset.ui === 'panel') { ui.panel = u.dataset.val; safeRender(); shellApi && shellApi.navigated(); }
        else if (u.dataset.ui === 'insp') {
          /* toggle against what is visible now (wide: shown unless hidden; narrow: shown when selected or opened) */
          const insp = host.querySelector('.insp');
          const shown = !!insp && win.getComputedStyle && win.getComputedStyle(insp).display !== 'none';
          /* where the Models drawer takes the inspector's place, Inspector closes the drawer */
          if (!shown && drawer && drawer.isOpen()) drawer.close();
          ui.insp = !shown; safeRender();
        }
        return;
      }
      const s = t.closest('[data-sel-kind]');
      if (s) select({ kind: s.dataset.selKind, id: s.dataset.selId ?? null });
    }

    function transmit() {
      const ta = host.querySelector('#eb-ask');
      bridge.setDraft(ui.target, ta.value);
      if (bridge.transmit(ui.target)) {
        ui.dock = 'open';
        win.setTimeout(() => { ta.value = bridge.draft(ui.target); safeRender(); }, 0);
      }
      safeRender();
    }

    function onKey(e) {
      const tag = (e.target && e.target.tagName) || '';
      if (e.target && e.target.closest && e.target.closest('#eb-models')) return;   /* the drawer owns its keys */
      if (e.target && e.target.closest && e.target.closest('#eb-opconfirm')) return;   /* the dialog owns its keys (Esc closes it) */
      if (e.target && e.target.id === 'eb-ask') {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); transmit(); }
        return;
      }
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || e.ctrlKey || e.metaKey || e.altKey) return;
      /* Enter/Space on any selectable element selects it (SVG groups have no native activation; for native
         buttons the browser's own click follows and is idempotent). */
      const selEl = e.target && e.target.closest && e.target.closest('[data-sel-kind]');
      if ((e.key === 'Enter' || e.key === ' ') && selEl && host.contains(selEl)) {
        if (selEl.tagName !== 'BUTTON') e.preventDefault();
        select({ kind: selEl.getAttribute('data-sel-kind'), id: selEl.getAttribute('data-sel-id') }); return;
      }
      const k = e.key.toLowerCase();
      if (k === 'b' || k === 's' || k === 'l') { ui.view = { b: 'bay', s: 'shelf', l: 'log' }[k]; safeRender(); shellApi && shellApi.navigated(); }
      else if (k === 'r' && ui.sel && ui.sel.kind === 'node') { ui.panel = ui.panel === 'rear' ? 'front' : 'rear'; safeRender(); shellApi && shellApi.navigated(); }
      else if (k === 'escape') select(null);
      else if ((k === 'arrowright' || k === 'arrowleft') && lastView && lastView.nodes.length) {
        const ids = lastView.nodes.map(n => n.id);
        const i = ui.sel && ui.sel.kind === 'node' ? ids.indexOf(ui.sel.id) : -1;
        const next = ids[(i + (k === 'arrowright' ? 1 : -1) + ids.length) % ids.length];
        select({ kind: 'node', id: next });
        const b = host.querySelector('.fp[data-node="' + next + '"] .nm'); if (b) b.focus();
      }
    }

    host.addEventListener('close', e => { if (e.target && e.target.id === 'eb-opconfirm' && confirmFor) closeConfirm(); }, true);
    /* R2: catch up at once when the tab becomes visible again */
    doc.addEventListener('visibilitychange', () => { if (visible && !doc.hidden) refreshNow(false); else if (visible) safeRender(); });
    host.addEventListener('click', e => { try { onClick(e); } catch (err) { shellApi ? shellApi.reportFailure(err) : null; } });
    /* R0.5c: re-flow plates when the rack's width changes (window resize, inspector shown/hidden) */
    let resizeQueued = false;
    win.addEventListener('resize', () => {
      if (resizeQueued || !visible) return;
      resizeQueued = true;
      (win.requestAnimationFrame || (f => win.setTimeout(f, 16)))(() => { resizeQueued = false; const sc = host.querySelector('.stagescroll'); if (visible && sc && R.setStageWidth && R.setStageWidth(sc.clientWidth)) safeRender(); });
    });
    /* R0.5: production New conversation may be pressed in either shell. Observe it (read-only, after
       app.js's own handler): once app.js has accepted it, everything finished before it is retired. */
    const prodNew = doc.getElementById('btn-new-conversation');
    if (prodNew) prodNew.addEventListener('click', () => {
      const a = readApp();
      if (!a.activeJob && a.conversationId === null) { facade.resetConversation(); conv.body = null; conv.id = null; if (visible) safeRender(); }
    });
    host.addEventListener('keydown', e => { try { onKey(e); } catch (err) { shellApi ? shellApi.reportFailure(err) : null; } });
    host.addEventListener('input', e => { if (e.target && e.target.id === 'eb-ask') bridge.setDraft(ui.target, e.target.value); });

    const bay = {
      show(state) {
        entries++;   /* a Bay entry re-arms the one-shot history read */
        if (state && typeof state === 'object') {
          if (['bay', 'shelf', 'log'].includes(state.view)) ui.view = state.view;
          if (['front', 'rear'].includes(state.panel)) ui.panel = state.panel;
          ui.sel = state.sel && state.sel.kind ? { kind: state.sel.kind, id: state.sel.id ?? null } : (state.sel === null ? null : ui.sel);
          if (state.shelfModel) ui.shelfModel = state.shelfModel;
        }
        visible = true;
        startTimers();
        render();   /* throws to AINationShell.show(), which falls back to Classic */
      },
      hide() { visible = false; stopTimers(); if (drawer) drawer.close(); const ta = host.querySelector('#eb-ask'); if (ta) bridge.setDraft(ui.target, ta.value); },
      getState() { return { view: ui.view, panel: ui.panel, sel: ui.sel, shelfModel: ui.shelfModel }; },
      ui, render: safeRender, ops,
    };
    if (shellApi) shellApi.register(bay);
    return bay;
  }

  if (typeof document !== 'undefined' && document.getElementById && document.getElementById('bay-shell')) {
    const go = () => {
      try { mount(document, window); }
      catch (e) { const s = window.AINationShell && window.AINationShell.get && window.AINationShell.get(); if (s) s.reportFailure(e); }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
  }
  return { SHELL_GET, STATUS_EVERY_MS, HANDOFF, CLASSIC, handoffsFor, runHandoff, snapshotFrom, createFacade, patchRegion, focusKey, mount };
});
