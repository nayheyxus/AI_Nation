/* AI NATION LABS — RE LAB (R0 final).
 * An evidence console, not a disassembler in a browser. Every claim carries its provider, authority,
 * confidence and limits; UNKNOWN is kept open on purpose. MODULE API (default) reads the module's cases,
 * evidence and UNKNOWN ledger through the Control Center bridge and offers phase changes and TIER 0
 * capabilities only (DYNAMIC / TIER 1–3 stay disabled). FIXTURE (explicit) shows an authored case.
 */
(function (root) {
  'use strict';
  const L = root.AINationLabs, FMF = root.FutureModuleFacade;
  const { esc, chip, panel, btn, fmt } = L;
  const DEMO_WHY = 'FIXTURE data is selected (authored case). Nothing can be analysed from a fixture; switch SOURCE to MODULE API to use the module.';
  const GO_WHY = 'REQUIRES HUMAN GO / NOT ENABLED IN R0. Dynamic analysis and debugging are outside the bounded router.';
  /* RE Lab R0 evidence states (module vocabulary): OBSERVED / DERIVED / INFERRED / UNKNOWN / UNAVAILABLE.
   * UNAVAILABLE (the provider did not answer) is not UNKNOWN (an open question about the target). */
  const STATUS_ORDER = ['ALL', 'OBSERVED', 'DERIVED', 'INFERRED', 'UNKNOWN', 'UNAVAILABLE'];
  /* Module phase ids are DATA_FLOW etc.; the display may say "DATA FLOW". Legacy display ids are accepted on input. */
  const phaseId = (p) => String(p || '').trim().toUpperCase().replace(/\s+/g, '_');
  const phaseLabel = (p) => String(p || '').replace(/_/g, ' ');
  const has = (v) => v !== undefined && v !== null && v !== '';

  const prov = (p) => p === '—' ? '<span class="pv pv-none">NO PROVIDER</span>' : `<span class="pv pv-${esc(p.toLowerCase().replace(/[^a-z]/g, ''))}">${esc(p)}</span>`;
  /* One evidence shape for the page: the authored fixture and the RE Lab R0 record (state, operation,
   * no phase / confidence / address) both normalize here. Missing fields stay missing (null). */
  function normEv(e) {
    return { evidence_id: e.evidence_id, provider: e.provider || '—', status: String(e.status || e.state || 'UNKNOWN').toUpperCase(),
      op: e.op || e.operation || null, phase: has(e.phase) ? phaseId(e.phase) : null, authority: has(e.authority) ? e.authority : null,
      confidence: typeof e.confidence === 'number' ? e.confidence : null, target_digest: e.target_digest || null, addr: e.addr || null,
      refs: Array.isArray(e.refs) ? e.refs : [], claim: e.claim || '', limitations: has(e.limitations) ? e.limitations : null, resolve: e.resolve || null,
      digest: e.digest || null, native: e.native_result_reference || null, observed_at: e.observed_at || null, provider_version: e.provider_version || null };
  }

  /* confidence:null is "not reported" — never drawn as a numeric meter. */
  function confMeter(c, status) {
    if (status === 'UNKNOWN' && !has(c)) return '<span class="cm cm-u" aria-label="confidence: not applicable, unknown">n/a · unknown</span>';
    if (!has(c) || typeof c !== 'number' || !isFinite(c)) return '<span class="cm cm-u" aria-label="confidence not reported">not reported</span>';
    const n = Math.round(c * 5);
    return `<span class="cm" aria-label="confidence ${fmt.pct(c)}">${[0, 1, 2, 3, 4].map((i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}<b>${fmt.pct(c)}</b></span>`;
  }

  /* Target: accepts the authored fixture shape and the RE Lab R0 record (display_name, artifact_type,
   * sha256, size, architecture, platform). A field the source does not report is omitted, never invented;
   * identity (digest) is always shown, as "not reported" if absent. */
  function targetView(t) {
    t = t || {};
    const format = has(t.format) ? t.format : [t.artifact_type, t.architecture, t.platform].filter(has).join(' · ');
    return { name: t.name || t.display_name || t.target_id || null, what: has(t.what) ? t.what : null, format: format || null,
      size: has(t.size) ? t.size : null, symbols: has(t.symbols) ? t.symbols : null, digest: t.digest || t.sha256 || null,
      authority: has(t.authority) ? t.authority : null, synthetic: !!t.what && /synthetic/i.test(t.what) };
  }
  function renderTarget(s) {
    const t = targetView(s.target);
    const rows = [['FORMAT', t.format], ['SIZE', t.size == null ? null : fmt.n(t.size) + ' bytes'], ['SYMBOLS', t.symbols]].filter((r) => r[1] != null)
      .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
    const digest = t.digest ? `<dt>DIGEST</dt><dd title="${esc(t.digest)}">${esc(fmt.short(t.digest, 27))}…</dd>` : '<dt>DIGEST</dt><dd class="u">not reported</dd>';
    return panel({ id: 'target', title: 'Target', aside: s.case_id ? 'CASE ' + esc(s.case_id) : 'NO CASE', cls: 'r-target' },
      `<div class="r-tg">
        <div class="r-tg-id"><span class="r-file mono">${t.name ? esc(t.name) : '<span class="u">name not reported</span>'}</span>${t.what ? `<span class="muted">${esc(t.what)}</span>` : ''}
          <div class="r-tg-chips">${t.synthetic ? chip('UNKNOWN', 'SYNTHETIC FIXTURE TARGET') : ''}${t.authority ? `<span class="st t-info"><i aria-hidden="true">■</i>${esc(t.authority)}</span>` : ''}</div></div>
        <dl class="kv">${rows}${digest}</dl>
        ${has(s.question) ? `<blockquote class="r-q"><span class="silk">INVESTIGATION</span><p>${esc(s.question)}</p></blockquote>` : ''}
      </div>`);
  }

  function renderPhases(s, ui) {
    const items = [{ id: 'ALL', state: null, note: 'every phase' }].concat(s.phases).map((p, i) => {
      const on = ui.phase === p.id;
      return `<li class="ph ph-${p.state ? p.state.toLowerCase() : 'all'}"><button type="button" class="ph-b" data-act="phase" data-arg="${esc(p.id)}" aria-pressed="${on}" tabindex="${on ? 0 : -1}">
        <span class="ph-n mono">${i === 0 ? '··' : '0' + i}</span><span class="ph-l">${esc(phaseLabel(p.id))}</span>${p.state ? chip(p.state === 'ACTIVE' ? 'ACTIVE' : p.state, p.state === 'ACTIVE' ? 'IN PROGRESS' : null) : '<span class="faint mono">filter off</span>'}
        <span class="ph-note faint">${esc(p.note)}</span></button></li>`;
    }).join('');
    return `<nav class="fp r-phases" aria-label="Investigation phases">${L.screws()}<div class="fp-h"><h2>Phase</h2><span class="silk">ORIENT → TRACE → DECOMPILE → DATA FLOW → COMPARE → DOCUMENT</span></div><ol class="phs" id="phs">${items}</ol></nav>`;
  }

  function renderChain(s, caps) {
    const chain = s.chain.map((c, i) => `<li class="ch ch-${esc(c.kind)}"><span class="silk">${esc(c.kind)}</span><b>${c.kind === 'provider' ? prov(c.name.toUpperCase()) : esc(c.name)}</b>
      <span class="faint">${esc(c.role)}</span>${c.placement ? `<span class="st t-wait"><i aria-hidden="true">◌</i>${esc(c.placement)}</span>` : ''}</li>${i < s.chain.length - 1 ? '<li class="ch-arrow" aria-hidden="true">→</li>' : ''}`).join('');
    const ops = s.router_allowlist.map((o) => `<li>${prov(o.provider)}<code>${esc(o.op)}</code></li>`).join('');
    const refused = s.router_refused.map((o) => `<li><code class="refused">${esc(o)}</code></li>`).join('');
    const dyn = caps.find((c) => c.id === 'dynamic.debugger');
    return panel({ id: 'chain', title: 'Analysis chain', aside: 'FUTURE PLACEMENT · NOT CONNECTED', cls: 'r-chain' },
      `<ol class="chs" aria-label="Analysis chain">${chain}</ol>
      <div class="r-router"><div><span class="silk">BOUNDED ROUTER · ALLOWLIST (fixture)</span><ul class="ops">${ops}</ul></div>
        <div><span class="silk">REFUSED BY DESIGN</span><ul class="ops">${refused}</ul></div>
        <div class="r-dyn">${chip(dyn.status)}<span class="muted">${esc(dyn.label)}</span></div></div>`);
  }

  function card(e, ui, live) {
    const sel = ui.evidence === e.evidence_id;
    const selectable = live && ui.canPropose && e.status !== 'UNKNOWN' && e.status !== 'UNAVAILABLE';
    const limitable = live && ui.canPropose && (e.status === 'UNKNOWN' || e.status === 'UNAVAILABLE');
    return `<li><article class="ev ev-${e.status.toLowerCase()}${sel ? ' is-sel' : ''}" aria-labelledby="${esc(e.evidence_id)}-c">
      <div class="ev-h">${e.phase ? '' : ''}<button type="button" class="ev-id mono" data-act="evidence" data-arg="${esc(e.evidence_id)}" aria-label="Open ${esc(e.evidence_id)}">${esc(e.evidence_id)}</button>${prov(e.provider)}${chip(e.status)}${e.phase ? `<span class="ev-ph silk dim">${esc(phaseLabel(e.phase))}</span>` : '<span class="ev-ph silk dim">phase not reported</span>'}</div>
      <p class="ev-claim" id="${esc(e.evidence_id)}-c">${esc(e.claim)}</p>
      <dl class="ev-meta">${e.authority ? `<div><dt>AUTHORITY</dt><dd>${esc(e.authority)}</dd></div>` : ''}<div><dt>CONFIDENCE</dt><dd>${confMeter(e.confidence, e.status)}</dd></div>
        ${e.op ? `<div><dt>OP</dt><dd><code>${esc(e.op)}</code></dd></div>` : ''}${e.addr ? `<div><dt>ADDR</dt><dd><code>${esc(e.addr)}</code></dd></div>` : ''}${e.target_digest ? `<div><dt>TARGET</dt><dd><code>${esc(fmt.short(e.target_digest, 11))}</code></dd></div>` : ''}</dl>
      ${e.limitations ? `<p class="ev-lim"><span class="silk">LIMITS</span> ${esc(e.limitations)}</p>` : ''}
      ${e.status === 'UNAVAILABLE' ? '<p class="ev-res"><span class="silk">NOT AN UNKNOWN</span> The provider did not answer; the question about the target was never asked of it successfully.</p>' : ''}
      ${e.resolve ? `<p class="ev-res"><span class="silk">WOULD RESOLVE</span> ${esc(e.resolve)}</p>` : ''}
      ${selectable ? `<button type="button" class="re-select" data-act="support" data-arg="${esc(e.evidence_id)}" aria-pressed="${ui.supporting.has(e.evidence_id)}">${ui.supporting.has(e.evidence_id) ? 'Supporting evidence selected' : 'Cite as supporting evidence'}</button>` : ''}
      ${limitable ? `<button type="button" class="re-select" data-act="limit" data-arg="${esc(e.evidence_id)}" aria-pressed="${ui.limitations.has(e.evidence_id)}">${ui.limitations.has(e.evidence_id) ? 'Limitation selected' : 'Cite as limitation only'}</button>` : ''}</article></li>`;
  }

  function filtered(ev, ui) {
    return ev.filter((e) => (ui.phase === 'ALL' || e.phase === ui.phase) && (ui.status === 'ALL' || e.status === ui.status) &&
      (!ui.node || (e.refs || []).includes(ui.node)));
  }

  function renderEvidence(ev, ui, live) {
    const list = filtered(ev, ui);
    const counts = Object.fromEntries(STATUS_ORDER.map((k) => [k, k === 'ALL' ? ev.length : ev.filter((e) => e.status === k).length]));
    const seg = STATUS_ORDER.map((k) => `<button type="button" data-act="status" data-arg="${k}" aria-pressed="${ui.status === k}">${k === 'ALL' ? '' : L.state(k).glyph + ' '}${k} <span class="mono">${counts[k]}</span></button>`).join('');
    const scope = [ui.phase !== 'ALL' ? `phase ${ui.phase}` : '', ui.node ? `function ${ui.node}` : ''].filter(Boolean).join(' · ');
    return panel({ id: 'evidence', title: 'Evidence', aside: live ? 'MODULE EVIDENCE STORE · INSERT-ONLY' : 'EVIDENCE STORE · FIXTURE', cls: 'r-ev' },
      `<div class="r-ev-ctl"><div class="seg" role="group" aria-label="Filter by epistemic status">${seg}</div>
        ${scope ? `<span class="mono faint">scope: ${esc(scope)}</span> ${btn({ label: 'Clear scope', act: 'clear' })}` : ''}</div>
      <p class="sr" aria-live="polite">${list.length} evidence records shown</p>
      ${list.length ? `<ul class="evs" id="evs">${list.map((e) => card(e, ui, live)).join('')}</ul>` : `<div class="ro is-unknown"><b>No evidence in this scope.</b> That is not proof of absence.</div>`}`);
  }

  /* Unknowns: the module's UNKNOWN ledger when supplied (unknown_id, question, status OPEN / RESOLVED /
   * CONTRADICTED / UNAVAILABLE, evidence_refs, suggested_next_phase, revision) — history is never hidden;
   * otherwise the UNKNOWN evidence records. */
  const LEDGER_STATE = { OPEN: 'UNKNOWN', RESOLVED: 'DONE', CONTRADICTED: 'FAILED', UNAVAILABLE: 'UNAVAILABLE' };
  function renderUnknowns(ev, ledger) {
    if (Array.isArray(ledger) && ledger.length) {
      const open = ledger.filter((u) => u.status === 'OPEN' || u.status === 'UNAVAILABLE');
      return panel({ id: 'unknowns', title: 'Unknowns', aside: 'UNKNOWN LEDGER · HISTORY NEVER DELETED', cls: 'r-unk' },
        `<p class="r-unk-lead"><b>${open.length}</b> of ${ledger.length} ledger questions are still open or unanswerable. Resolved ones stay listed with the evidence that closed them.</p>
        <ol class="unks">${ledger.map((u) => `<li class="unk-${esc(String(u.status).toLowerCase())}"><div class="unk-b unk-l"><span class="unk-q" aria-hidden="true">${u.status === 'RESOLVED' ? '✓' : u.status === 'UNAVAILABLE' ? '⊘' : u.status === 'CONTRADICTED' ? '✕' : '?'}</span>
          <span class="unk-t"><span class="mono faint">${esc(u.unknown_id)} · rev ${esc(u.revision == null ? '—' : u.revision)}${u.suggested_next_phase ? ' · next ' + esc(phaseLabel(u.suggested_next_phase)) : ''}</span>
          <span>${esc(u.question)}</span>
          <span class="unk-meta">${chip(LEDGER_STATE[u.status] || 'UNKNOWN', String(u.status))}${(u.evidence_refs || []).map((r) => ` <button type="button" class="cite mono" data-act="evidence" data-arg="${esc(r)}">[${esc(r)}]</button>`).join('')}
            ${u.resolution_evidence ? `<span class="faint mono">resolved by ${esc(u.resolution_evidence)}</span>` : ''}</span></span></div></li>`).join('')}</ol>`);
    }
    const u = ev.filter((e) => e.status === 'UNKNOWN');
    return panel({ id: 'unknowns', title: 'Unknowns', aside: 'KEPT OPEN ON PURPOSE', cls: 'r-unk' },
      `<p class="r-unk-lead">${u.length} questions this case has <b>not</b> answered. They stay visible until evidence closes them — an unanswered question is never rounded to “safe”.</p>
      <ol class="unks">${u.map((e) => `<li><button type="button" class="unk-b" data-act="evidence" data-arg="${esc(e.evidence_id)}"><span class="unk-q" aria-hidden="true">?</span>
        <span class="unk-t"><span class="mono faint">${esc(e.evidence_id)}${e.phase ? ' · ' + esc(phaseLabel(e.phase)) : ''}</span><span>${esc(e.claim)}</span>
        <span class="faint">${esc(e.resolve || e.limitations || '')}</span></span></button></li>`).join('')}</ol>`);
  }

  /* No call-graph data from the source → say so. Never synthesize a graph from evidence text. */
  function renderGraphUnavailable(rels) {
    const list = Array.isArray(rels) && rels.length
      ? `<span class="silk">EVIDENCE RELATIONSHIPS (as reported)</span><ul class="rels">${rels.map((r) => `<li><code>${esc(r.from_evidence_id)}</code> <b>${esc(r.relation)}</b> <code>${esc(r.to_evidence_id)}</code> <span class="faint">${esc(r.basis || '')}</span></li>`).join('')}</ul>` : '';
    return panel({ id: 'graph', title: 'Call graph / relationships', aside: 'NO GRAPH DATA SUPPLIED', cls: 'r-graph' },
      `<div class="graph-na is-unknown">${chip('UNAVAILABLE', 'CALL GRAPH UNAVAILABLE')}<p>The data source supplied no call-graph data. Nothing is drawn rather than a guessed graph. Evidence remains readable on the board.</p></div>${list}`);
  }

  const GPOS = { reset_handler: [8, 128], update_main: [172, 128], pkg_open: [350, 22], pkg_verify: [350, 92], flash_write: [350, 162], rollback_path: [350, 232],
    sha256_block: [536, 22], 'sig_verify?': [536, 92], flash_read_key: [536, 162], '?indirect': [536, 232] };
  function renderGraph(g, ui, rels) {
    if (!g || !Array.isArray(g.nodes) || !g.nodes.length) return renderGraphUnavailable(rels);
    const W = 150, H = 40;
    const pos = (id) => GPOS[id] || [0, 0];
    const edges = g.edges.map((e) => {
      const [x1, y1] = pos(e.from), [x2, y2] = pos(e.to);
      const vertical = x1 === x2;
      const a = vertical ? [x1 + W / 2, y1 + H] : [x1 + W, y1 + H / 2];
      const b = vertical ? [x2 + W / 2, y2] : [x2, y2 + H / 2];
      const mx = (a[0] + b[0]) / 2;
      const d = vertical ? `M${a[0]} ${a[1]} L${b[0]} ${b[1]}` : `M${a[0]} ${a[1]} C${mx} ${a[1]} ${mx} ${b[1]} ${b[0]} ${b[1]}`;
      const hot = ui.node && (e.from === ui.node || e.to === ui.node);
      return `<path d="${d}" class="ed ed-${e.kind}${hot ? ' hot' : ''}" marker-end="url(#ah-${e.kind})"><title>${esc(e.from)} → ${esc(e.to)} · ${esc(e.kind)} · ${esc(e.ev)}</title></path>`;
    }).join('');
    const nodes = g.nodes.map((n) => {
      const [x, y] = pos(n.id);
      const on = ui.node === n.id;
      return `<g class="nd nd-${n.kind}${on ? ' on' : ''}" transform="translate(${x},${y})" tabindex="0" role="button" data-act="node" data-arg="${esc(n.id)}"
        aria-pressed="${on}" aria-label="${esc(n.label)}${n.sub ? ', ' + esc(n.sub) : ''}${n.addr ? ' at ' + n.addr : ''}. Show related evidence.">
        <rect width="${W}" height="${H}" rx="2"/>${n.kind === 'unknown' ? `<rect width="${W}" height="${H}" rx="2" fill="url(#hatch)" class="hz"/>` : ''}
        <text x="8" y="16" class="nl">${esc(n.label)}</text><text x="8" y="31" class="ns">${esc(n.sub || n.addr || '')}</text></g>`;
    }).join('');
    const mk = (k) => `<marker id="ah-${k}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L8 4 L0 8z" class="ah-${k}"/></marker>`;
    return panel({ id: 'graph', title: 'Call graph / relationships', aside: g.source ? esc(g.source) : 'CLICK A FUNCTION TO SCOPE EVIDENCE', cls: 'r-graph' + (g.source ? ' g-authored' : '') },
      `<div class="r-graph-wrap"><svg viewBox="0 0 694 284" role="group" aria-label="Call relationships around the verify routine">
        <defs>${mk('observed')}${mk('inferred')}${mk('unresolved')}<pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="#948f86" stroke-opacity=".5"/></pattern></defs>
        ${edges}${nodes}</svg></div>
      <ul class="r-legend"><li><span class="lg lg-o" aria-hidden="true"></span>observed xref</li><li><span class="lg lg-i" aria-hidden="true"></span>inferred flow</li>
        <li><span class="lg lg-u" aria-hidden="true"></span>unresolved (UNKNOWN)</li><li><span class="lg lg-n" aria-hidden="true"></span>inferred role</li></ul>`);
  }

  function renderRecon(s, ev) {
    const blocks = s.reconstruction.map((b) => b.kind === 'h'
      ? `<h3>${esc(b.text)}</h3>`
      : `<p>${b.parts.map((p) => `<span class="rc rc-${p.s.toLowerCase()}"><span class="rc-tag" aria-hidden="true">${L.state(p.s).glyph}</span><span class="sr">${p.s}: </span>${esc(p.t)}${p.ev.map((id) => ` <button type="button" class="cite mono" data-act="evidence" data-arg="${esc(id)}">[${esc(id)}]</button>`).join('')}</span>`).join(' ')}</p>`).join('');
    const counts = ['OBSERVED', 'INFERRED', 'UNKNOWN'].map((k) => `${chip(k)} <span class="mono">${s.reconstruction.filter((b) => b.parts).flatMap((b) => b.parts).filter((p) => p.s === k).length}</span>`).join(' ');
    return panel({ id: 'recon', title: 'Reconstruction', aside: 'DRAFT · EVERY SENTENCE CITES EVIDENCE', cls: 'r-recon' },
      `<div class="r-recon-h">${counts}</div><div class="r-doc">${blocks}</div>`);
  }

  function renderActions() {
    return `<section class="fp" aria-labelledby="re-acts">${L.screws()}<div class="fp-h"><h2 id="re-acts">Case controls</h2><span class="silk">FIXTURE · ACTIONS NEED MODULE API</span></div>
      <div class="acts">${btn({ label: 'Import target', disabled: true, why: DEMO_WHY })}${btn({ label: 'Run next phase', disabled: true, why: DEMO_WHY })}
      ${btn({ label: 'Attach debugger', disabled: true, why: GO_WHY })}${btn({ label: 'Export report', disabled: true, why: DEMO_WHY })}</div>
      <p class="demo-why">${esc(DEMO_WHY)} Dynamic analysis: ${esc(GO_WHY)}</p></section>`;
  }

  /* MODULE API case controls: pick a case, move its phase (DYNAMIC stays DISABLED_R0), run a TIER 0 capability of
   * the current phase, open a new investigation on an admitted target. The module's router decides; refusals verbatim. */
  const TIER_WHY = { 1: 'TIER 1 (annotation) — exists in the module schema, NOT ENABLED in R0.', 2: 'TIER 2 (dynamic) — NOT ENABLED in R0; DYNAMIC is DISABLED_R0.', 3: 'TIER 3 — never exposed.' };
  function renderLiveControls(s, note) {
    const inv = s.investigation, cur = s.current_phase;
    const cases = s.investigations.map((i) => `<option value="${esc(i.investigation_id)}"${inv && inv.investigation_id === i.investigation_id ? ' selected' : ''}>${esc(i.investigation_id)} · ${esc(i.phase)} · ${esc(String(i.question).slice(0, 60))}</option>`).join('');
    const phaseBtns = Object.keys(s.phase_status).map((p) => s.phase_status[p] === 'DISABLED_R0'
      ? btn({ label: phaseLabel(p), disabled: true, lock: '⊘ R0', why: GO_WHY })
      : btn({ label: phaseLabel(p), act: 'set-phase', arg: p, pressed: p === cur, on: p === cur })).join('');
    const caps = Object.entries(s.caps);
    const runnable = caps.filter(([, c]) => c.tier === 0 && c.phase === cur);
    const t0other = caps.filter(([, c]) => c.tier === 0 && c.phase !== cur);
    const refused = caps.filter(([, c]) => c.tier !== 0);
    const tg = s.targets.map((t) => `<option value="${esc(t.target_id)}">${esc(t.display_name)} · ${esc(t.target_id)}</option>`).join('');
    return `<section class="fp r-live" aria-labelledby="re-live">${L.screws()}<div class="fp-h"><h2 id="re-live">Case controls</h2><span class="silk">MODULE API · TIER 0 STATIC ONLY</span></div>
      <div class="r-live-grid">
        <div><span class="silk">CASE</span><select id="re-case" aria-label="Investigation"${s.investigations.length ? '' : ' disabled'}>${cases || '<option>no investigations</option>'}</select>
          ${btn({ label: 'Open case', act: 'open-case', disabled: !s.investigations.length, lock: '⊘ n/a', why: 'The module has no investigations.' })}${btn({ label: 'Refresh', act: 'refresh' })}</div>
        <div><span class="silk">PHASE${cur ? ' · NOW ' + esc(phaseLabel(cur)) : ''}</span><div class="acts r-phase-acts">${inv ? phaseBtns : '<span class="faint">open a case first</span>'}</div></div>
        <div><span class="silk">RUN A TIER 0 CAPABILITY OF THE CURRENT PHASE</span>
          <div class="acts">${inv && runnable.length ? runnable.map(([id, c]) => btn({ label: id, act: 'route', arg: id })).join('') : '<span class="faint">none for this phase</span>'}</div>
          <div class="r-args"><input id="re-arg-member" class="mono" placeholder="member token or name (managed detail)" aria-label="managed member argument" maxlength="256"><input id="re-arg-fn" class="mono" placeholder="function (optional)" aria-label="function argument" maxlength="256"><input id="re-arg-sym" class="mono" placeholder="symbol (optional)" aria-label="symbol argument" maxlength="256"><input id="re-arg-var" class="mono" placeholder="variable (optional)" aria-label="variable argument" maxlength="256"></div>
          <p class="faint mono">other phases: ${t0other.map(([id, c]) => esc(id) + ' (' + esc(phaseLabel(c.phase)) + ')').join(' · ') || '—'}</p></div>
        <div><span class="silk">NOT OFFERED IN R0</span><ul class="ops">${refused.map(([id, c]) => `<li><code class="refused" title="${esc(TIER_WHY[c.tier] || '')}">${esc(id)}</code> <span class="faint mono">T${esc(c.tier)} · ${esc(c.phase)}</span></li>`).join('')}</ul></div>
        <div><span class="silk">NEW INVESTIGATION</span><select id="re-target" aria-label="Target"${s.targets.length ? '' : ' disabled'}>${tg || '<option>no admitted targets</option>'}</select>
          <input id="re-question" placeholder="question" aria-label="Question" maxlength="2000">
          ${btn({ label: 'Open investigation', act: 'new-case', disabled: !s.targets.length, lock: '⊘ n/a', why: 'The module has no admitted targets. Target admission is a module/operator step and is not offered from Labs R0.' })}</div>
      </div>
      <p class="sc-actnote" role="status" aria-live="polite" id="re-note">${note ? esc(note) : ''}</p>
      <p class="demo-why">Phase changes and capability runs go to the module through the Control Center bridge. The module's bounded router decides (ALLOWED / REFUSED / UNAVAILABLE); the bridge refuses anything that is not TIER 0 before the module is contacted. ${esc(GO_WHY)}</p></section>`;
  }

  function renderFindingRegistry(s, ui, live, note) {
    const list = live ? (s.findings || []) : [];
    const chosen = list.find((f) => f.finding_id === ui.finding);
    const targetFor = (f) => (s.targets || []).find((t) => t.target_id === f.target_id);
    const citations = (ids) => (ids || []).map((id) => `<button type="button" class="cite mono" data-act="evidence" data-arg="${esc(id)}">[${esc(id)}]</button>`).join(' ');
    const rows = list.map((f) => `<li><button type="button" class="re-finding-row" data-act="finding" data-arg="${esc(f.finding_id)}" aria-pressed="${chosen === f}">
      <b>${esc(f.title)}</b><span>${esc(f.classification)} · ${esc(f.severity)} · ${esc(f.status)}</span>
      <small class="mono">target ${esc((targetFor(f) || {}).display_name || f.target_id)} · investigation ${esc(f.investigation_id)} · rev ${esc(f.revision)}</small></button></li>`).join('');
    const detail = chosen ? `<section id="finding-detail" class="re-finding-detail" tabindex="-1" aria-label="Finding detail">
      <h3>${esc(chosen.title)}</h3><p>${esc(chosen.summary)}</p>
      <dl class="kv"><dt>CLASSIFICATION</dt><dd>${esc(chosen.classification)}</dd><dt>SEVERITY</dt><dd>${esc(chosen.severity)}</dd>
      <dt>STATUS</dt><dd>${esc(chosen.status)}</dd><dt>CONFIRMATION</dt><dd>${esc(chosen.confirmation_state || (chosen.status === 'PROPOSED' ? 'REQUIRES_HUMAN_GO' : chosen.status))}</dd>
      <dt>TARGET</dt><dd class="mono">${esc((targetFor(chosen) || {}).display_name || 'name not reported')} · ${esc(chosen.target_id)}</dd>
      <dt>TARGET SHA256</dt><dd class="mono">${esc((targetFor(chosen) || {}).sha256 || 'not reported')}</dd>
      <dt>INVESTIGATION</dt><dd class="mono">${esc(chosen.investigation_id)}</dd>
      <dt>CONFIRMATION REFERENCE</dt><dd class="mono">${esc(chosen.confirmation_ref || 'none')}</dd>
      <dt>CONFIRMED AT</dt><dd>${esc(chosen.confirmed_at || 'not confirmed')}</dd></dl>
      <div><b>Supporting Evidence</b><p>${citations(chosen.evidence_refs)}</p></div>
      <div class="re-limit"><b>UNKNOWN / UNAVAILABLE limitations · not proof</b><p>${(chosen.limitation_refs || []).length ? citations(chosen.limitation_refs) : 'none cited'}</p></div>
      <div><b>Revision history · append only</b><ol class="re-history">${(chosen.history || []).map((h) => `<li><span>${esc(h.status)} · revision ${esc(h.revision)} · ${esc(h.updated_at)}</span><span class="mono">${esc(h.transition_ref || h.created_from)}${h.transition_reason ? ' · ' + esc(h.transition_reason) : ''}</span></li>`).join('')}</ol></div>
      ${chosen.status === 'PROPOSED' ? `<p class="ro is-unknown">REQUIRES HUMAN GO. The browser cannot confirm this Finding.</p>${btn({ label: 'CONFIRM FINDING', disabled: true, lock: 'REQUIRES HUMAN GO', why: 'No trusted HUMAN GO confirmation transport exists in RE Lab R0.2.' })}` : ''}</section>` : '';
    const d = ui.draft;
    const form = live && s.investigation ? `<div class="re-propose"><h3>Propose a Finding</h3>
      <p>${s.investigation.state === 'COMPLETE' ? 'Select supporting Evidence above. UNKNOWN and UNAVAILABLE may be cited only as limitations.' : 'A Finding may be proposed only from a COMPLETE investigation.'}</p>
      <label>Title <input id="re-f-title" data-draft="title" maxlength="200" value="${esc(d.title)}"${s.investigation.state === 'COMPLETE' ? '' : ' disabled'}></label>
      <label>Summary <textarea id="re-f-summary" data-draft="summary" maxlength="4000"${s.investigation.state === 'COMPLETE' ? '' : ' disabled'}>${esc(d.summary)}</textarea></label>
      <label>Classification <input id="re-f-classification" data-draft="classification" maxlength="64" value="${esc(d.classification)}"${s.investigation.state === 'COMPLETE' ? '' : ' disabled'}></label>
      <label>Severity <select id="re-f-severity" data-draft="severity"${s.investigation.state === 'COMPLETE' ? '' : ' disabled'}>${['UNASSESSED', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((x) => `<option${d.severity === x ? ' selected' : ''}>${x}</option>`).join('')}</select></label>
      <p class="mono">Supporting Evidence: ${ui.supporting.size ? esc([...ui.supporting].join(', ')) : 'none selected'} · limitations: ${ui.limitations.size ? esc([...ui.limitations].join(', ')) : 'none selected'}</p>
      ${btn({ label: 'PROPOSE FINDING', act: 'propose-finding', disabled: s.investigation.state !== 'COMPLETE' || !ui.supporting.size, why: 'Requires a COMPLETE investigation and at least one supporting Evidence citation.' })}
      <p>Proposals remain PROPOSED · REQUIRES HUMAN GO. Model and provider output never confirms them.</p></div>` : '';
    return panel({ id: 'findings', title: 'Findings Registry', aside: live ? 'MODULE API · CROSS-INVESTIGATION' : 'FIXTURE · NO REGISTRY', cls: 're-findings' },
      `${live ? `<p>Confirmed findings are separate from immutable Evidence. Status and revision history remain visible.</p>${note ? `<p class="re-finding-note" role="status">${esc(note)}</p>` : ''}
       ${list.length ? `<ul class="re-finding-list">${rows}</ul>` : '<p>No Findings recorded. Absence of a Finding is not evidence of absence.</p>'}${detail}${form}`
        : '<p>Authored fixture data has no Finding Registry. Select MODULE API to read or propose durable Findings.</p>'}`);
  }

  /* R0.2 PATCH DELTA (COMPARE phase): bounded, evidence-backed diff read.
   * The module derives same/changed/missing/ambiguous from cited OBSERVED
   * function records; provider-declared ambiguity stays OBSERVED. A PATCH
   * DELTA entry is NOT a Finding — Findings remain in the Registry below. */
  const DELTA_CATS = ['same', 'changed', 'missing', 'ambiguous'];
  function normDelta(d) {
    d = d || {};
    return { item_id: d.item_id, item_key: d.item_key, symbol: d.symbol || null, category: String(d.category || 'ambiguous').toLowerCase(),
      identity_basis: d.identity_basis || null, truth_state: String(d.truth_state || 'UNKNOWN').toUpperCase(),
      confidence: typeof d.confidence === 'number' ? d.confidence : null, base_evidence_id: d.base_evidence_id || null,
      other_evidence_id: d.other_evidence_id || null, summary: d.detail || d.summary || null };
  }
  /* R0.2 review correction: a PATCH DELTA citation must resolve to the exact
   * Evidence record it cites. Local investigation Evidence is tried first;
   * comparison Evidence (investigation_id=null) resolves through the fixed
   * Evidence-by-ID read. A missing/corrupt citation returns an explicit
   * refusal — never a silent no-op. */
  async function resolveEvidenceCitation(localEvidence, id, adapter) {
    const local = (localEvidence || []).find((x) => x.evidence_id === id);
    if (local) return { ok: true, evidence: local };
    if (!adapter || typeof adapter.getEvidence !== 'function') return { ok: false, error: 'EVIDENCE RESOLUTION UNAVAILABLE', by: 'client' };
    const r = await adapter.getEvidence(id);
    if (!r.ok) return { ok: false, error: r.detail || r.error || 'EVIDENCE UNAVAILABLE', status: r.status, by: r.by };
    const raw = (r.body && r.body.evidence) || r.body || {};
    return { ok: true, evidence: normEv(raw) };
  }
  /* R0.2 truth correction. A comparison CATEGORY is not a truth state: it gets its own neutral presentation
   * (structural glyph + word, no traffic-light colour) and never goes through the generic state chip, whose
   * fallback is UNKNOWN. "missing" is split by direction from the cited side. */
  const DELTA_KIND = {
    changed: { g: '≠', w: 'CHANGED' }, base_only: { g: '−', w: 'BASE ONLY' }, other_only: { g: '+', w: 'OTHER ONLY' },
    ambiguous: { g: '≈?', w: 'AMBIGUOUS' }, same: { g: '=', w: 'SAME' }, missing: { g: '∅', w: 'MISSING · DIRECTION NOT REPORTED' }
  };
  const KIND_ORDER = ['changed', 'base_only', 'other_only', 'ambiguous', 'same', 'missing'];
  function deltaKind(d) {
    if (d.category === 'missing') {
      if (d.base_evidence_id && !d.other_evidence_id) return 'base_only';
      if (d.other_evidence_id && !d.base_evidence_id) return 'other_only';
      return 'missing';
    }
    return DELTA_KIND[d.category] ? d.category : 'ambiguous';
  }
  function kindChip(k) {
    const x = DELTA_KIND[k] || DELTA_KIND.ambiguous;
    return `<span class="dk dk-${esc(k)}" data-delta-kind="${esc(k)}"><i aria-hidden="true">${x.g}</i>${esc(x.w)}</span>`;
  }
  /* Truth badge: always the module's actual truth-state word. */
  const TRUTH_STATES = ['OBSERVED', 'DERIVED', 'INFERRED', 'UNKNOWN', 'UNAVAILABLE'];
  function truthChip(ts) {
    const t = String(ts || 'UNKNOWN').toUpperCase();
    const known = TRUTH_STATES.includes(t);
    return `<span class="dtruth" data-truth="${esc(t)}">${chip(known ? t : 'UNKNOWN', known ? t : 'UNRECOGNISED · ' + t)}</span>`;
  }
  /* Tally from the delta rows actually loaded. No rows loaded (failed / not read) → no tally at all. */
  function deltaTally(list) {
    if (!Array.isArray(list)) return null;
    const c = Object.fromEntries(KIND_ORDER.map((k) => [k, 0]));
    for (const d of list) c[deltaKind(d)] += 1;
    return c;
  }
  function renderPatchDelta(s, ui, live) {
    if (!live) return '';
    const comp = s.comparison || null;
    const deltas = Array.isArray(s.deltas) ? s.deltas.map(normDelta) : null;
    const list = deltas || [];
    const counts = deltaTally(deltas);
    const baseT = comp ? (s.targets || []).find((t) => t.target_id === comp.base_target_id) : null;
    const otherT = comp ? (s.targets || []).find((t) => t.target_id === comp.other_target_id) : null;
    const pair = comp ? `${(baseT || {}).display_name || comp.base_target_id} vs ${(otherT || {}).display_name || comp.other_target_id}` : null;
    const sel = list.find((d) => d.item_id === ui.delta) || list.find((d) => d.category === 'changed') || list[0] || null;
    const seg = counts ? KIND_ORDER.filter((k) => k !== 'missing' || counts.missing).map((k) => `<span class="r-delta-chip dc-${k}" data-tally="${k}"><i aria-hidden="true">${DELTA_KIND[k].g}</i> ${esc(DELTA_KIND[k].w.toLowerCase())} <b class="mono">${counts[k]}</b></span>`).join('') +
      `<span class="faint mono r-delta-tally-note">counted from the ${list.length} delta row${list.length === 1 ? '' : 's'} shown</span>` : '';
    const citation = (id) => id ? `<button type="button" class="cite mono" data-act="evidence" data-arg="${esc(id)}">[${esc(id)}]</button>` : '<span class="faint">no observation cited</span>';
    const rows = list.map((d) => `<li><button type="button" class="r-delta-row" data-act="delta" data-arg="${esc(d.item_id)}" aria-pressed="${sel === d}">
      ${kindChip(deltaKind(d))}<b>${esc(d.symbol || d.item_key)}</b>
      <span class="faint mono">${esc(d.truth_state)} · ${esc(d.identity_basis || 'basis not reported')}</span></button></li>`).join('');
    const detail = sel ? `<section class="r-delta-detail" tabindex="-1" aria-label="Delta item detail">
      <h3>${esc(sel.symbol || sel.item_key)}</h3>
      <div class="r-delta-chips"><span class="silk">CATEGORY</span>${kindChip(deltaKind(sel))}<span class="silk">TRUTH</span>${truthChip(sel.truth_state)}${sel.identity_basis ? `<span class="st t-info"><i aria-hidden="true">■</i>${esc(sel.identity_basis)}</span>` : ''}</div>
      <p>${esc(sel.summary || 'no change summary reported')}</p>
      <dl class="kv">
        <dt>TRUTH / EVIDENCE STATE</dt><dd>${esc(sel.truth_state)}${sel.confidence == null ? ' · confidence not reported' : ' · confidence ' + fmt.pct(sel.confidence)}</dd>
        <dt>BASE EVIDENCE</dt><dd>${citation(sel.base_evidence_id)}</dd>
        <dt>OTHER EVIDENCE</dt><dd>${citation(sel.other_evidence_id)}</dd>
        <dt>MATCHED BASIS</dt><dd>${esc(sel.identity_basis || 'not reported')}</dd>
      </dl>
      ${sel.category === 'ambiguous' ? '<p class="ro is-unknown">AMBIGUOUS MATCH — kept ambiguous on purpose. No inference may masquerade as identity; no fuzzy automatic homolog confirmation.</p>' : ''}
    </section>` : '';
    const body = comp
      ? `<div class="r-delta-head"><span class="silk">BUILD PAIR</span><b class="mono">${esc(pair)}</b><span class="faint mono">comparison ${esc(comp.comparison_id)}</span></div>
         ${counts ? `<div class="r-delta-counts" role="group" aria-label="Patch delta counts">${seg}</div>` : ''}
         ${s.delta_error ? `<p class="ro is-unknown">DELTA READ FAILED — stale delta content cleared. ${esc(s.delta_error)}</p>` : ''}
         ${!s.delta_error && !list.length ? '<p class="ro is-unknown">No comparison evidence. The provider pair reported no structured deltas — nothing is invented.</p>' : ''}
         ${list.length ? `<div class="r-delta-grid"><ul class="r-delta-list">${rows}</ul>${detail}</div>` : ''}`
      : `<div class="ro is-unknown r-empty">No comparison evidence.${(s.targets || []).length >= 2 ? ' Run a deterministic build comparison below.' : ' Admit two targets to the module first (module/operator step).'}</div>
         ${(s.targets || []).length >= 2 ? `<div class="r-delta-new"><span class="silk">NEW COMPARISON</span>
           <select id="re-base-target" aria-label="Base target">${(s.targets || []).map((t) => `<option value="${esc(t.target_id)}">${esc(t.display_name)} · ${esc(t.target_id)}</option>`).join('')}</select>
           <select id="re-other-target" aria-label="Other target">${(s.targets || []).map((t) => `<option value="${esc(t.target_id)}">${esc(t.display_name)} · ${esc(t.target_id)}</option>`).join('')}</select>
           ${btn({ label: 'Compare builds (PATCH DELTA)', act: 'compare-builds' })}</div>` : ''}`;
    return panel({ id: 'patch-delta', title: 'Patch Delta', aside: 'COMPARE PHASE · EVIDENCE-BACKED · NOT A FINDING', cls: 'r-delta' }, body);
  }

  function renderPage(F, ui, note) {
    const s = F.scene(), ev = F.evidence().map(normEv), live = !!s.live;
    ui.canPropose = !!(live && s.investigation && s.investigation.state === 'COMPLETE');
    if (live && !s.investigation) return `<div class="ro is-unknown r-empty"><b>No investigations on the module yet.</b> ${s.targets.length ? 'Open one on an admitted target below.' : 'The module has no admitted targets either.'}</div>${renderPatchDelta(s, ui, live)}${renderFindingRegistry(s, ui, live, note)}${renderLiveControls(s, note)}`;
    return `${renderTarget(s)}${s.phases ? renderPhases(s, ui) : ''}${s.chain ? renderChain(s, F.capabilities()) : ''}${live ? renderPatchDelta(s, ui, live) : ''}
      <div class="grid r-cols"><div class="r-colA">${renderEvidence(ev, ui, live)}</div><div class="r-colB">${renderUnknowns(ev, s.unknown_ledger)}${renderGraph(s.graph, ui, s.relationships)}</div></div>
      ${s.reconstruction ? renderRecon(s, ev) : ''}${renderFindingRegistry(s, ui, live, note)}${live ? renderLiveControls(s, note) : renderActions()}`;
  }

  function evidenceBody(e, live) {
    return `<div class="ev ev-${e.status.toLowerCase()} ev-big"><div class="ev-h"><span class="mono">${esc(e.evidence_id)}</span>${prov(e.provider)}${chip(e.status)}</div>
      <p class="ev-claim">${esc(e.claim)}</p></div>
      <dl class="kv"><dt>PHASE</dt><dd${e.phase ? '' : ' class="u"'}>${e.phase ? esc(phaseLabel(e.phase)) + ` <span class="faint">(${esc(e.phase)})</span>` : 'not reported'}</dd><dt>PROVIDER</dt><dd>${esc(e.provider)}</dd>
      ${e.op ? `<dt>OPERATION</dt><dd>${esc(e.op)}</dd>` : ''}${e.authority ? `<dt>AUTHORITY</dt><dd>${esc(e.authority)}</dd>` : ''}
      <dt>CONFIDENCE</dt><dd${e.confidence == null ? ' class="u"' : ''}>${e.confidence == null ? (e.status === 'UNKNOWN' ? 'not applicable — unknown' : 'not reported') : fmt.pct(e.confidence)}</dd>${e.addr ? `<dt>ADDRESS</dt><dd>${esc(e.addr)}</dd>` : ''}
      ${e.refs.length ? `<dt>FUNCTIONS</dt><dd>${esc(e.refs.join(', '))}</dd>` : ''}<dt>TARGET</dt><dd${e.target_digest ? '' : ' class="u"'}>${esc(e.target_digest || 'not reported')}</dd></dl>
      ${e.limitations ? `<div class="ro"><b>LIMITS</b> ${esc(e.limitations)}</div>` : ''}${e.resolve ? `<div class="ro is-unknown"><b>WOULD RESOLVE</b> ${esc(e.resolve)}</div>` : ''}
      ${live ? `<dl class="kv"><dt>OBSERVED</dt><dd>${esc(e.observed_at || '—')}</dd><dt>PROVIDER VERSION</dt><dd>${esc(e.provider_version || '—')}</dd><dt>NATIVE RESULT</dt><dd class="mono">${esc(e.native || 'not reported')}</dd><dt>EVIDENCE DIGEST</dt><dd class="mono">${esc(e.digest || 'not reported')}</dd></dl>
        <p class="faint mono">Phase shown is the module's capability-table phase for this operation. Provider identity and version above distinguish fixture results from real static observations.</p>` : '<p class="faint mono">fx: digest is a fixture placeholder. No binary was analysed.</p>'}`;
  }

  function initialUi(s) {
    const p = L.params.all();
    const phases = ['ALL'].concat((s.phases || []).map((x) => x.id));
    const ph = p.phase ? (p.phase === 'ALL' ? 'ALL' : phaseId(p.phase)) : 'ALL';
    const nodes = (s.graph && s.graph.nodes) || [];
    return { phase: phases.includes(ph) ? ph : 'ALL', status: STATUS_ORDER.includes(p.status) ? p.status : 'ALL', node: nodes.some((n) => n.id === p.node) ? p.node : null, evidence: null,
      finding: null, delta: null, supporting: new Set(), limitations: new Set(), draft: { title: '', summary: '', classification: '', severity: 'UNASSESSED' } };
  }

  function mount() {
    L.boot('re-lab', { current: 're-lab', title: 'RE LAB', provenance: (tr) => tr.provenance.label + ' · ' + tr.provenance.note,
      keys: [['← →', 'Move between phases (phase focused)'], ['Enter / Space', 'Filter by phase, scope by function'], ['u', 'Show only UNKNOWN'], ['a', 'Show all evidence'], ['Esc', 'Close inspector'], ['?', 'This list']] }, (F, tr0, ctx) => {
    const live = !!(ctx && ctx.live);
    const tr = F.truth();
    let s = F.scene(), ev = F.evidence().map(normEv);
    document.getElementById('lfoot').innerHTML = live
      ? `MODULE API — RE Lab ${esc(F.identity().stage)} · read through ${esc(tr.provenance.source)}. ${esc(tr.provenance.note)}`
      : `${esc(tr.provenance.label)} — ${esc(tr.provenance.source)}. ${esc(tr.provenance.note)} Selected explicitly; MODULE API is the default source.`;
    const ui = initialUi(s);
    const main = document.getElementById('main');
    let note = '', busy = false;
    function draw(focusSel) {
      main.innerHTML = renderPage(F, ui, note);
      L.params.set({ phase: ui.phase === 'ALL' ? null : ui.phase, status: ui.status === 'ALL' ? null : ui.status, node: ui.node, case: live && s.case_id ? s.case_id : null });
      L.roving(document.getElementById('phs'), '.ph-b', { orientation: 'horizontal', activate: true });
      if (focusSel) { const el = main.querySelector(focusSel); if (el) el.focus(); }
    }
    function openEv(id, opener) { const e = ev.find((x) => x.evidence_id === id); if (e) L.openInspector('Evidence · ' + e.evidence_id, evidenceBody(e, live), opener, 'evidence:' + id); }
    const say = (r, ok) => {
      if (r.ok) return typeof ok === 'function' ? ok(r) : ok;
      const b = r.body || {};
      const who = r.by === 'bridge' ? 'BRIDGE REFUSED' : r.by === 'module' ? 'MODULE ' + ((b.route && b.route.decision) || 'REFUSED') : r.by === 'client' ? 'PAGE REFUSED' : 'NOT SENT';
      const d = b.route && b.route.reason ? b.route.reason : r.detail == null || r.detail === '' ? '' : typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail);
      return `${who} — HTTP ${r.status} · ${r.error}${d ? ' — ' + d : ''}`;
    };
    async function run(call, ok, focus, select) {
      if (busy) return; busy = true; note = 'Talking to the module…'; draw();
      let r; try { r = await call(); } finally { busy = false; }
      note = say(r, ok);
      if (select && r.ok) ctx.adapter.select(select(r));
      if (!(await ctx.reload())) return;
      s = F.scene(); ev = F.evidence().map(normEv);
      draw(focus);
    }
    main.addEventListener('input', (evt) => {
      const field = evt.target && evt.target.dataset && evt.target.dataset.draft;
      if (field && Object.prototype.hasOwnProperty.call(ui.draft, field)) ui.draft[field] = evt.target.value;
    });
    main.addEventListener('change', (evt) => {
      const field = evt.target && evt.target.dataset && evt.target.dataset.draft;
      if (field && Object.prototype.hasOwnProperty.call(ui.draft, field)) ui.draft[field] = evt.target.value;
    });
    main.addEventListener('click', (evt) => {
      const b = evt.target.closest('[data-act]');
      if (!b || b.disabled) return;
      const act = b.dataset.act, arg = b.dataset.arg;
      if (act === 'phase') { ui.phase = arg; draw(`[data-act="phase"][data-arg="${arg}"]`); }
      else if (act === 'status') { ui.status = arg; draw(`[data-act="status"][data-arg="${arg}"]`); }
      else if (act === 'node') { ui.node = ui.node === arg ? null : arg; draw(`[data-act="node"][data-arg="${CSS.escape(arg)}"]`); }
      else if (act === 'clear') { ui.node = null; ui.phase = 'ALL'; draw('[data-act="status"][aria-pressed="true"]'); }
      else if (act === 'evidence') {
        const opener = b;
        resolveEvidenceCitation(ev, arg, live && ctx.adapter.actions ? ctx.adapter.actions : null).then((res) => {
          if (res.ok) {
            const e = res.evidence;
            L.openInspector('Evidence · ' + e.evidence_id, evidenceBody(e, live), opener, 'evidence:' + e.evidence_id);
          } else {
            L.openInspector('Evidence · ' + arg,
              `<div class="ro is-unknown"><b>EVIDENCE UNAVAILABLE / INTEGRITY REFUSED</b><p>${esc(res.error || 'citation could not be resolved')}${res.by ? ' · ' + esc(res.by) : ''}${res.status ? ' · HTTP ' + esc(res.status) : ''}</p></div>`,
              opener, 'evidence:' + arg);
          }
        });
        return;
      }
      else if (act === 'delta') { ui.delta = arg; draw(`[data-act="delta"][data-arg="${CSS.escape(arg)}"]`); }
      else if (!live) return;
      else if (act === 'support' || act === 'limit') {
        const e = ev.find((x) => x.evidence_id === arg);
        if (!ui.canPropose || !e) return;
        const proof = e.status !== 'UNKNOWN' && e.status !== 'UNAVAILABLE';
        if ((act === 'support') !== proof) return;
        const set = proof ? ui.supporting : ui.limitations;
        if (set.has(arg)) set.delete(arg); else set.add(arg);
        draw(`[data-act="${act}"][data-arg="${CSS.escape(arg)}"]`);
      }
      else if (act === 'finding') {
        ui.finding = arg;
        const f = (s.findings || []).find((x) => x.finding_id === arg);
        if (!f) return;
        if (f.investigation_id !== s.case_id) {
          ui.supporting.clear(); ui.limitations.clear();
          run(async () => ({ ok: true }), 'Opened the Finding investigation.', '#finding-detail', () => f.investigation_id);
        } else draw('#finding-detail');
      }
      else if (act === 'propose-finding' && s.investigation && ui.canPropose && ui.supporting.size) {
        const d = ui.draft;
        if (!d.title.trim() || !d.summary.trim() || !d.classification.trim()) {
          note = 'Title, summary, and classification are required.'; draw('#re-f-title'); return;
        }
        const payload = { investigation_id: s.investigation.investigation_id, title: d.title.trim(), summary: d.summary.trim(),
          classification: d.classification.trim(), severity: d.severity, evidence_refs: [...ui.supporting], limitation_refs: [...ui.limitations] };
        run(() => ctx.adapter.actions.proposeFinding(payload), (r) => {
          ui.finding = r.body && r.body.finding_id;
          ui.supporting.clear(); ui.limitations.clear();
          ui.draft = { title: '', summary: '', classification: '', severity: 'UNASSESSED' };
          return `Finding ${ui.finding} is PROPOSED · REQUIRES HUMAN GO.`;
        }, '#finding-detail');
      }
      else if (act === 'refresh') run(async () => ({ ok: true }), 'Re-read from the module.', '[data-act="refresh"]');
      else if (act === 'compare-builds') {
        const b = (document.getElementById('re-base-target') || {}).value, o = (document.getElementById('re-other-target') || {}).value;
        if (!b || !o || b === o) { note = 'Choose two different admitted targets.'; draw('#re-note'); return; }
        run(() => ctx.adapter.actions.createComparison(b, o), (r) => {
          const id = r.body && r.body.comparison_id;
          if (id && ctx.adapter.selectComparison) ctx.adapter.selectComparison(id);
          ui.delta = null;
          return `Comparison ${id} created — PATCH DELTA derived by the module from cited observations.`;
        }, '#patch-delta');
      }
      else if (act === 'open-case') { const id = (document.getElementById('re-case') || {}).value; ui.phase = 'ALL'; ui.status = 'ALL'; ui.node = null; ui.supporting.clear(); ui.limitations.clear(); run(async () => ({ ok: true }), 'Opened case ' + id + '.', '#re-note', () => id); }
      else if (act === 'set-phase' && s.investigation) run(() => ctx.adapter.actions.setPhase(s.investigation.investigation_id, arg), `Phase set to ${phaseLabel(arg)} by the module.`, '#re-note');
      else if (act === 'route' && s.investigation) {
        const args = {}; const v = (id) => ((document.getElementById(id) || {}).value || '').trim();
        if (arg === 'managed_member_detail') args.member = v('re-arg-member');
        else if (!arg.startsWith('managed_')) { if (v('re-arg-fn')) args.function = v('re-arg-fn'); if (v('re-arg-sym')) args.symbol = v('re-arg-sym'); if (v('re-arg-var')) args.variable = v('re-arg-var'); }
        run(() => ctx.adapter.actions.route(s.investigation.investigation_id, arg, args), (r) => `${arg}: ${(r.body && r.body.route && r.body.route.decision) || 'ALLOWED'} — ${((r.body && r.body.evidence_ids) || []).length} evidence, ${((r.body && r.body.unknown_ids) || []).length} unknowns recorded by the module.`, '#re-note');
      } else if (act === 'new-case') {
        const t = (document.getElementById('re-target') || {}).value, q = ((document.getElementById('re-question') || {}).value || '').trim();
        run(() => ctx.adapter.actions.createInvestigation(t, q), (r) => `Opened investigation ${r.body && r.body.investigation_id} (phase ${r.body && r.body.phase}).`, '#re-note', (r) => r.body && r.body.investigation_id);
      }
    });
    main.addEventListener('keydown', (evt) => {
      const g = evt.target.closest && evt.target.closest('g[data-act="node"]');
      if (g && (evt.key === 'Enter' || evt.key === ' ')) { evt.preventDefault(); g.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
    });
    document.addEventListener('keydown', (evt) => {
      if (L.typing(evt) || L.inspectorOpen() || evt.ctrlKey || evt.metaKey || evt.altKey) return;
      if (evt.key === 'u') { ui.status = 'UNKNOWN'; draw('[data-act="status"][data-arg="UNKNOWN"]'); }
      if (evt.key === 'a') { ui.status = 'ALL'; ui.phase = 'ALL'; ui.node = null; draw('[data-act="status"][data-arg="ALL"]'); }
    });
    const start = () => {
      draw();
      const insp = L.params.get('inspect') || (L.params.get('evidence') ? 'evidence:' + L.params.get('evidence') : null);
      if (insp && insp.startsWith('evidence:')) openEv(insp.slice(9), document.querySelector('.ev-id'));
    };
    const want = live ? L.params.get('case') : null;
    if (want && want !== ctx.adapter.selected()) { ctx.adapter.select(want); ctx.reload().then((ok) => { if (ok) { s = F.scene(); ev = F.evidence().map(normEv); start(); } }); } else start();
    });
  }

  root.AINationRELab = Object.freeze({ renderPage, renderLiveControls, initialUi, evidenceBody, filtered, normEv, targetView, renderGraph, renderUnknowns, renderPatchDelta, normDelta, DELTA_CATS, deltaKind, deltaTally, DELTA_KIND, resolveEvidenceCitation, confMeter, phaseLabel, phaseId, STATUS_ORDER });
  if (typeof document !== 'undefined' && document.getElementById('lbar')) mount();
})(typeof window !== 'undefined' ? window : globalThis);
