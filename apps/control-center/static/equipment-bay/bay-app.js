/* AI NATION — Equipment Bay standalone prototype · DOM glue (fixtures; R0.3 adds a read-only Ask dock view).
 *
 * Selection and view state only. Fixture mode (default) never touches the
 * network. Live mode (?source=live, when served by the Control Center) issues
 * GET requests to an explicit allowlist of existing read-only endpoints and
 * nothing else; there is no code path that sends any other method.
 */
(function () {
  'use strict';
  const M = window.BayModel, R = window.BayRender, FX = window.BayFixtures, A = window.BayAsk;
  const host = document.getElementById('bay-app');
  const params = new URLSearchParams(location.search);
  const live = params.get('source') === 'live';

  /* Read-only endpoints this prototype may read in live mode. GET only. */
  const LIVE_GET = Object.freeze(['/api/nodes', '/api/evidence/nodes', '/api/reins-ops', '/api/superbrain/models',
    '/api/jobs', '/api/doctor', '/api/nation/model-provenance', '/api/studio/r0/status', '/api/studio/r0/jobs']);
  async function getJSON(path) {
    const base = path.split('?')[0];
    const allowed = LIVE_GET.includes(base) || /^\/api\/jobs\/[A-Za-z0-9_-]+$/.test(base);
    if (!allowed) throw new Error('not in read-only allowlist: ' + base);
    const res = await fetch(path, { method: 'GET', cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(base + ' HTTP ' + res.status);
    return res.json();
  }
  async function readLive() {
    const opt = p => getJSON(p).catch(() => null);
    const [nodes, evidence, reinsOps, catalog, jobList, doctor, provenance] = await Promise.all(
      ['/api/nodes', '/api/evidence/nodes', '/api/reins-ops', '/api/superbrain/models', '/api/jobs', '/api/doctor', '/api/nation/model-provenance'].map(opt));
    const list = Array.isArray(jobList) ? jobList : (jobList && jobList.jobs) || [];
    const sb = list.filter(j => j.selected_node === 'SUPERBRAIN' || j.mode === 'SUPERBRAIN').slice(0, 3);
    const details = await Promise.all(sb.map(j => opt('/api/jobs/' + encodeURIComponent(j.id))));
    const jobs = list.map(j => details.find(d => d && d.id === j.id) || j);
    /* Studio R0 routes exist only once Studio lands; a 404 leaves Studio "not in this build". */
    const [studioStatus, studioJobs] = await Promise.all(['/api/studio/r0/status', '/api/studio/r0/jobs?limit=10'].map(opt));
    const studio = studioStatus ? { status: studioStatus, jobs: studioJobs } : null;
    return { now: new Date().toISOString(), nodes, evidence, reinsOps, catalog, jobs, doctor, provenance, studio };
  }

  const fixtures = FX.ORDER.map(id => ({ id, title: FX.FIXTURES[id].title }));
  const ui = { fixture: params.get('fixture') && FX.FIXTURES[params.get('fixture')] ? params.get('fixture') : 'A', view: 'bay', panel: 'front', sel: null, shelfModel: null };
  let snapshot = null;
  let label = 'fixture';

  function loadFixture(id) {
    const f = FX.FIXTURES[id];
    snapshot = FX.clone(f.snapshot);
    label = 'fixture ' + f.title;
    Object.assign(ui, { fixture: id, view: 'bay', panel: 'front', sel: null, shelfModel: null, dock: 'closed', target: 'task' }, FX.clone(f.ui || {}));
  }

  function render() {
    /* Live mode judges freshness against the wall clock, so a failed poll turns stale. */
    const view = M.buildView(snapshot, { now: live ? new Date().toISOString() : snapshot.now, sourceLabel: label, studioDerive: window.AINationStudioDerive || null });
    const focusKey = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.selKind + ':' + (document.activeElement.dataset.selId || '') : null;
    host.innerHTML = R.renderApp(view, ui, live ? null : fixtures, { dock: { disabled: true, placeholder: 'Standalone prototype: Ask is shown read-only here. It transmits only inside the Control Center.' } });
    /* The standalone page has no production composer, so the dock is a read-only rendering of the fixture. */
    const ask = snapshot.ask || {};
    const av = A.deriveAskView({ modes: ask.modes || [], selectedMode: ask.selectedMode || 'AUTO_ROUTE', conversationId: ask.conversationId || null,
      conversation: ask.conversation || null, taskJob: (snapshot.jobs || []).find(j => j.mode !== 'SUPERBRAIN' && !['COMPLETE', 'FAILED', 'INTERRUPTED'].includes(j.state)) || null,
      superbrainJob: ui.target === 'superbrain' ? (snapshot.jobs || []).find(j => j.mode === 'SUPERBRAIN') || null : null, superbrainAskable: !!ask.superbrainAskable },
      { derive: window.Derive || null, now: snapshot.now, target: ui.target });
    host.querySelector('[data-dock-region="modes"]').innerHTML = R.dockModes(av);
    host.querySelector('[data-dock-region="status"]').textContent = 'standalone · read-only';
    const th = host.querySelector('[data-dock-region="thread"]');
    th.innerHTML = R.dockThread(av); th.hidden = ui.dock !== 'open';
    host.classList.toggle('dock-open', ui.dock === 'open');
    host.querySelectorAll('[data-dock="target"]').forEach(b => { const on = b.dataset.val === (ui.target || 'task'); b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
    host.querySelectorAll('[data-dock="mode"],[data-dock="new"],[data-dock="target"]').forEach(b => { b.disabled = true; });
    host.dataset.fixture = live ? 'live' : ui.fixture;
    if (focusKey) {
      const [k, i] = focusKey.split(':');
      const el = host.querySelector(`[data-sel-kind="${CSS.escape(k)}"]${i ? `[data-sel-id="${CSS.escape(i)}"]` : ''}`);
      if (el) el.focus({ preventScroll: true });
    }
    return view;
  }

  host.addEventListener('click', e => {
    if (e.target.closest('[data-dock="toggle"]')) { ui.dock = ui.dock === 'open' ? 'closed' : 'open'; render(); return; }
    const t = e.target.closest('[data-sel-kind],[data-ui]');
    if (!t || !host.contains(t)) return;
    if (t.dataset.ui) {
      const k = t.dataset.ui, v = t.dataset.val;
      if (k === 'fixture') loadFixture(v);
      else if (k === 'view') { ui.view = v; if (v !== 'shelf') ui.shelfModel = null; }
      else if (k === 'panel') ui.panel = v;
      render();
      return;
    }
    const kind = t.dataset.selKind, id = t.dataset.selId ?? null;
    if (kind === 'model') { ui.view = 'shelf'; ui.shelfModel = id; }
    if (ui.sel && ui.sel.kind === kind && ui.sel.id === id && kind !== 'model') ui.sel = null;
    else { ui.sel = { kind, id }; if (kind === 'node') ui.panel = 'front'; }
    render();
  });

  host.addEventListener('keydown', e => {
    if (e.target.matches('[role="button"][data-sel-kind]') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.target.click(); }
  });

  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || /input|textarea|select/i.test(e.target.tagName)) return;
    const view = M.buildView(snapshot, { now: snapshot.now });
    const ids = view.nodes.map(n => n.id);
    const cur = ui.sel && ['node', 'deployment'].includes(ui.sel.kind) ? ids.indexOf(ui.sel.id) : -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const next = cur < 0 ? 0 : (cur + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length;
      ui.sel = { kind: 'node', id: ids[next] }; ui.panel = 'front';
    } else if ((e.key === 'r' || e.key === 'R') && ui.sel && ui.sel.kind === 'node') ui.panel = ui.panel === 'rear' ? 'front' : 'rear';
    else if (e.key === 'Escape') { ui.sel = null; ui.shelfModel = ui.view === 'shelf' ? ui.shelfModel : null; }
    else if (e.key === 'b' || e.key === 'B') ui.view = 'bay';
    else if (e.key === 's' || e.key === 'S') ui.view = 'shelf';
    else if (e.key === 'l' || e.key === 'L') ui.view = 'log';
    else return;
    e.preventDefault();
    render();
  });

  async function boot() {
    if (!live) { loadFixture(ui.fixture); render(); return; }
    label = 'live read-only';
    try { snapshot = await readLive(); } catch (_) { snapshot = { now: new Date().toISOString() }; }
    render();
    setInterval(async () => { try { snapshot = await readLive(); render(); } catch (_) { /* keep last; it will turn stale */ } }, 15000);
  }
  boot();
})();
