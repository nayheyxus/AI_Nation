/* AI NATION LABS — landing (R0 final). Four launch tiles. MODULE API (default): each tile shows its module's state from the
 * Control Center bridge (/api/labs/r0/status — one same-origin call). FIXTURE (explicit): recorded / authored facts. */
(function (root) {
  'use strict';
  const L = root.AINationLabs, FMF = root.FutureModuleFacade;
  const { esc, chip } = L;
  /* inner SVG of a flag (the full <svg> wrapper is dropped so it nests inside the motif) */
  const FLAGS = (id) => (root.AINationWarFlags ? root.AINationWarFlags.flag(id).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '') : '');

  /* Motifs are drawn, not decorative noise: each one is a miniature of the page it opens. */
  const MOTIF = {
    'model-forge': `<svg viewBox="0 0 260 90" class="motif" aria-hidden="true">
      <line x1="10" y1="58" x2="232" y2="58" stroke="currentColor" stroke-width="2"/>
      <line x1="10" y1="64" x2="232" y2="64" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="3 5"/>
      ${[0, 1, 2, 3, 4, 5, 6].map(i => `<g transform="translate(${16 + i * 33},0)"><rect x="0" y="34" width="22" height="18" rx="1.5" fill="none" stroke="currentColor" stroke-opacity="${i < 4 ? 1 : .4}"/>
        <line x1="11" y1="52" x2="11" y2="58" stroke="currentColor" stroke-opacity=".6"/><text x="11" y="28" text-anchor="middle" class="m-t">${'0' + (i + 1)}</text></g>`).join('')}
      <rect x="115" y="34" width="22" height="18" rx="1.5" fill="var(--amber)" fill-opacity=".18" stroke="var(--amber)"/>
      <path d="M126 44 l-4 -5 h8z" fill="var(--amber)"/>
      <rect x="236" y="48" width="18" height="24" rx="1" fill="none" stroke="currentColor"/><line x1="240" y1="54" x2="250" y2="54" stroke="currentColor"/>
      <text x="245" y="84" text-anchor="middle" class="m-t">Q4</text></svg>`,
    're-lab': `<svg viewBox="0 0 260 90" class="motif" aria-hidden="true">
      <g fill="none" stroke="currentColor"><rect x="10" y="10" width="54" height="16" rx="2"/><rect x="90" y="10" width="62" height="16" rx="2"/><rect x="90" y="40" width="62" height="16" rx="2"/>
      <rect x="180" y="10" width="62" height="16" rx="2"/><rect x="180" y="62" width="62" height="16" rx="2" stroke-dasharray="3 3"/></g>
      <g stroke="currentColor"><line x1="64" y1="18" x2="90" y2="18"/><line x1="64" y1="18" x2="90" y2="48"/><line x1="152" y1="18" x2="180" y2="18"/>
      <line x1="152" y1="48" x2="180" y2="70" stroke-dasharray="2 4"/></g>
      <text x="211" y="74" text-anchor="middle" class="m-t">? unresolved</text><text x="121" y="22" text-anchor="middle" class="m-t">verify</text>
      <text x="211" y="22" text-anchor="middle" class="m-t">sig?</text></svg>`,
    'nation-scout': `<svg viewBox="0 0 260 90" class="motif" aria-hidden="true">
      <circle cx="70" cy="45" r="36" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="2 4"/>
      <circle cx="70" cy="45" r="18" fill="none" stroke="currentColor" stroke-opacity=".5"/>
      <circle cx="70" cy="45" r="3" fill="currentColor"/>
      <g><circle cx="168" cy="26" r="6" fill="none" stroke="var(--sage)"/><circle cx="168" cy="64" r="6" fill="none" stroke="var(--sage)"/>
      <line x1="168" y1="32" x2="168" y2="58" stroke="var(--sage)" stroke-dasharray="3 3"/><line x1="76" y1="44" x2="161" y2="27" stroke="currentColor" stroke-opacity=".5"/>
      <line x1="76" y1="46" x2="161" y2="63" stroke="currentColor" stroke-opacity=".5"/></g>
      <text x="180" y="30" class="m-t">ip · dns</text><text x="180" y="68" class="m-t">ip · dns:mail</text>
      <text x="176" y="49" class="m-t">same_ip · not merged</text></svg>`,
    'war-room': `<svg viewBox="0 0 260 90" class="motif" aria-hidden="true">
      <circle cx="44" cy="45" r="32" fill="none" stroke="currentColor"/><circle cx="44" cy="45" r="27" fill="none" stroke="currentColor" stroke-opacity=".3"/>
      ${Array.from({ length: 12 }, (_, i) => { const a = i * Math.PI / 6; return `<line x1="${44 + 27 * Math.sin(a)}" y1="${45 - 27 * Math.cos(a)}" x2="${44 + 31 * Math.sin(a)}" y2="${45 - 31 * Math.cos(a)}" stroke="currentColor"/>`; }).join('')}
      <line x1="44" y1="45" x2="62" y2="27" stroke="var(--wr-red)" stroke-width="2"/><circle cx="44" cy="45" r="2.5" fill="currentColor"/>
      <g transform="translate(96,10)"><svg x="0" y="0" width="66" height="44" viewBox="0 0 150 100">${FLAGS('WEST')}</svg></g>
      <text x="176" y="37" text-anchor="middle" class="m-vs">VS</text>
      <g transform="translate(190,10)"><svg x="0" y="0" width="66" height="44" viewBox="0 0 150 100">${FLAGS('EAST')}</svg></g>
      <g transform="rotate(-6 176 72)"><rect x="128" y="61" width="96" height="21" fill="none" stroke="var(--wr-red)" stroke-width="2"/>
      <text x="176" y="76" text-anchor="middle" class="m-stamp">TOP SECRET</text></g></svg>`
  };
  const TILES = [
    { id: 'model-forge', href: 'model-forge.html', n: '01', name: 'MODEL FORGE', tag: 'Build and qualify specialized local models.', why: 'Follow a model down the whole line — dataset, train, merge, GGUF, Q4_K_M, qualification — with provenance and authority at every stop.' },
    { id: 're-lab', href: 're-lab-case.html', n: '02', name: 'RE LAB', tag: 'Understand software through evidence, not guesses.', why: 'See how every claim about a binary carries its provider, its confidence and its limits — and how UNKNOWN is kept, not hidden.' },
    { id: 'nation-scout', href: 'nation-scout.html', n: '03', name: 'NATION SCOUT', tag: 'Find what the open world says.', why: 'Follow a passive, scoped investigation from plan to report, with identities kept separate unless an exact identifier links them.' },
    { id: 'war-room', href: 'war-room.html', n: '04', name: 'WAR ROOM', tag: 'Run multi-agent strategic simulations.', why: 'Take a seat in a 1962 Cold War crisis — NATO, USSR, Meridiana or the umpire — and see only what your seat is allowed to see.' }
  ];

  function fact(id, F) {
    const s = F.scene();
    if (id === 'model-forge') return `Fixture line · ${esc(s.recipe.base.name)} → ${esc(s.recipe.converter.quant)} · ${s.run_order.length} states incl. FAILED`;
    if (id === 're-lab') { const ev = F.evidence(); return `Fixture case · ${ev.length} evidence · ${ev.filter(e => e.status === 'UNKNOWN').length} UNKNOWN kept open`; }
    if (id === 'nation-scout') { const i = s.investigations[0]; return `Recorded offline run · ${esc(i.investigation.subject)} · ${i.evidence.length} observed · ${i.graph.edges.length} correlation`; }
    if (id === 'war-room') { const m = s.branches.main; return `Recorded scenario · ${esc(s.scenario.name)} → ${esc(m.end.end_state)} · ${m.events} ledger events`; }
    return '';
  }

  const STATE_FACT = {
    STARTING: 'reading the Control Center bridge…', READY: 'module answered through the Control Center bridge', DEGRADED: 'module answered and reports itself degraded',
    STOPPED: 'nothing listening on the module\u2019s fixed port — stopped or not installed', UNAVAILABLE: 'module did not answer usably through the bridge',
    INCOMPATIBLE: 'something answered, but not as this module', NOT_INSTALLED: 'this Control Center has no Labs bridge (/api/labs/r0)'
  };

  /* r = { status: FIXTURE | LIVE | NOT_CONNECTED, facade?, state?, detail?, reason? }. A MODULE API tile shows the
   * current build identity and the bridge state — never fixture facts standing in for module facts. */
  function renderTile(t, r) {
    const F = r.status === 'FIXTURE' ? r.facade : null;
    const stage = F ? F.identity().stage : FMF.identityLine(t.id);
    let chips, factHtml;
    if (F) {
      const h = F.health(), tr = F.truth();
      chips = `${chip(h.display.code, h.display.word)} <span class="st t-sim"><i aria-hidden="true">◫</i>${tr.provenance.kind === 'recorded' ? 'RECORDED FIXTURE' : 'AUTHORED FIXTURE'}</span>`;
      factHtml = fact(t.id, F);
    } else if (r.status === 'LIVE') {
      chips = `${chip(r.state || 'STARTING')} <span class="st t-info"><i aria-hidden="true">◧</i>MODULE API</span>`;
      factHtml = esc(STATE_FACT[r.state || 'STARTING'] || '') + (r.detail ? ' · ' + esc(r.detail) : '');
    } else {
      chips = `${chip('NOT_CONNECTED', 'MODULE API · NOT CONNECTED')} ${chip(r.state || 'UNAVAILABLE')}`;
      factHtml = esc(r.reason || '');
    }
    return `<li class="tile tile-${esc(t.id)}" data-module="${esc(t.id)}" data-data-class="${esc(r.status)}" data-state="${esc(r.state || '')}">
      <a class="tile-a" href="${esc(L.withSource(t.href))}" data-n="${esc(t.n)}" aria-describedby="why-${esc(t.id)} st-${esc(t.id)}">
        <span class="tile-plate"><span class="silk">LAB ${esc(t.n)}</span><span class="tile-key" aria-hidden="true">${Number(t.n)}</span></span>
        <span class="tile-name">${esc(t.name)}</span>
        <span class="tile-tag">${esc(t.tag)}</span>
        <span class="tile-motif">${MOTIF[t.id]}</span>
      </a>
      <p class="tile-why" id="why-${esc(t.id)}"><span class="silk">WHY CLICK</span> ${esc(t.why)}</p>
      <div class="tile-status" id="st-${esc(t.id)}"><span class="silk">CURRENT STATUS</span>
        <span class="tile-chips">${chips}</span>
        <span class="tile-stage mono">${esc(stage)}</span>
        <span class="tile-fact mono">${factHtml}</span></div>
    </li>`;
  }

  function renderLanding(resolved, anyApi) {
    return `<section class="hero" aria-labelledby="hero-h">
        <div class="hero-l"><span class="silk">AI NATION · CAPABILITY WORKSPACES · ENTERED FROM THE EQUIPMENT BAY</span>
          <h1 id="hero-h" class="hero-h">LABS</h1>
          <p class="hero-p">${anyApi ? 'Four capability workspaces, each backed by its own standalone module. Pages read the modules through the Control Center\u2019s same-origin bridge; a module that is not running is shown as such, with nothing in its place. <b>Fixtures appear only when you choose FIXTURE.</b>'
            : 'FIXTURE selected: every tile shows recorded or authored preview data, for demonstration and replay. <b>No module is read in this view.</b>'}</p></div>
        <dl class="roles" aria-label="How the shells divide the work">
          <div><dt>CLASSIC</dt><dd>engineering console</dd></div>
          <div><dt>EQUIPMENT BAY</dt><dd>machine &amp; fleet cockpit</dd></div>
          <div class="cur"><dt>LABS</dt><dd>capability workspaces</dd></div>
        </dl>
      </section>
      <ol class="tiles" id="tiles" aria-label="Labs modules">${TILES.map(t => renderTile(t, resolved[t.id])).join('')}</ol>`;
  }
  function renderFoot(anyApi) {
    return `Truth contract: the top bar always names the data class. MODULE API (default) reads modules only through same-origin /api/labs/r0
      Control Center routes and never falls back to fixtures. FIXTURE (explicit) shows recorded fixtures (War Room, Nation Scout — captured once from
      earlier builds) and authored fixtures (Model Forge, RE Lab). No Labs page starts or stops a module. ${anyApi ? '' : '<b>This view: FIXTURE.</b> '}Keys: <kbd>1</kbd>–<kbd>4</kbd> open a lab · arrow keys move between tiles.`;
  }

  function mount() {
    const resolved = {};
    for (const t of TILES) {
      const c = FMF.adapterConfig(t.id);
      if (c.invalid) resolved[t.id] = { status: 'NOT_CONNECTED', state: 'INCOMPATIBLE', reason: 'Unknown data source ' + c.adapter };
      else if (c.adapter === 'api') resolved[t.id] = { status: 'LIVE', state: 'STARTING' };
      else { const r = FMF.forModule(t.id); resolved[t.id] = r.status === 'FIXTURE' ? r : { status: 'NOT_CONNECTED', state: r.state, reason: r.reason }; }
    }
    const classes = new Set(Object.values(resolved).map((r) => r.status));
    const anyApi = classes.has('LIVE');
    const dataClass = classes.size === 1 ? [...classes][0] : 'MIXED';
    L.mountPage({ current: 'labs', title: '', dataClass, provenance: dataClass === 'FIXTURE' ? 'local fixtures · selected explicitly' : 'Control Center bridge · /api/labs/r0', keys: [['1 – 4', 'Open a lab'], ['← → ↑ ↓', 'Move between tiles'], ['?', 'This list']] });
    const main = document.getElementById('main');
    const paint = () => {
      const focusN = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('tile-a') ? document.activeElement.dataset.n : null;
      main.innerHTML = renderLanding(resolved, anyApi);
      L.roving(document.getElementById('tiles'), '.tile-a', { orientation: 'both' });
      if (focusN) { const el = main.querySelector(`.tile-a[data-n="${focusN}"]`); if (el) el.focus(); }
    };
    paint();
    document.getElementById('lfoot').innerHTML = renderFoot(anyApi);
    if (anyApi) {
      const B = root.AINationLabsBridge;
      B.status().then((r) => {
        const mods = r.ok && r.body && Array.isArray(r.body.modules) ? r.body.modules : null;
        const c = mods ? null : B.classify(Object.assign({ code: null }, r));
        for (const t of TILES) {
          if (resolved[t.id].status !== 'LIVE') continue;
          if (!mods) { resolved[t.id] = { status: 'NOT_CONNECTED', state: c.state, reason: c.why }; continue; }
          const m = mods.find((x) => x.module_id === t.id);
          const st = m ? (B.STATUS_STATE[m.state] || 'UNAVAILABLE') : 'INCOMPATIBLE';
          resolved[t.id] = st === 'READY' || st === 'DEGRADED' ? { status: 'LIVE', state: st, detail: '' }
            : { status: 'NOT_CONNECTED', state: st, reason: (STATE_FACT[st] || '') + (m && m.detail ? ' · ' + m.detail : '') };
        }
        paint();
      });
    }
    document.addEventListener('keydown', (ev) => {
      if (L.typing(ev) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const t = TILES[Number(ev.key) - 1];
      if (t) { ev.preventDefault(); root.location.href = L.withSource(t.href); }
    });
  }
  root.AINationLabsLanding = Object.freeze({ renderLanding, renderTile, TILES });
  if (typeof document !== 'undefined' && document.getElementById('lbar')) mount();
})(typeof window !== 'undefined' ? window : globalThis);
