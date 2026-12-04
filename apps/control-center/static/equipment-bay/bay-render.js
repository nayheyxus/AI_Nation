/* AI NATION — Equipment Bay · renderer (R0.3).
 *
 * PURE: view model + UI state in, HTML string out. No DOM access, no network.
 * Every interactive element is a real <button> (or an SVG group with role="button" and
 * tabindex) that is a SELECTION (data-sel-kind / data-sel-id), a view toggle (data-ui),
 * or a HANDOFF to an existing production surface (data-handoff). There is no element
 * that requests a state change. renderRegions() returns per-region HTML so the mounted
 * shell can patch only what changed.
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./bay-model.js') : root.BayModel);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BayRender = api;
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /* R0.5: operator-visible error / refusal text passes through the model's credential redaction */
  const RED = v => (M && M.redactSecrets ? M.redactSecrets(v) : String(v ?? ''));
  const PAD = 14, GAP = 16;
  /* R0.5c: faceplates breathe. The shell reports the rack's usable width (setStageWidth); plates grow
     from their hardware-class base width up to PLATE_GROW_MAX, keeping their relative proportions, so
     four machines use the viewport instead of huddling at the left. Below the base widths the rack
     scrolls horizontally (deliberate, unchanged). Without a stage width (tests, standalone first
     paint) plates keep their base widths, so rendering stays deterministic. */
  const PLATE_GROW_MAX = 1.6;
  const LAYOUT = { stage: null };
  function setStageWidth(px) {
    const v = Number(px) > 0 ? Math.floor(Number(px) / 24) * 24 : null;   /* quantised: no resize ping-pong */
    const changed = v !== LAYOUT.stage; LAYOUT.stage = v; return changed;
  }
  function plateWidths(view) {
    const base = view.nodes.map(n => n.hw.width);
    const sum = base.reduce((a, b) => a + b, 0);
    if (!LAYOUT.stage || !sum) return base;
    const avail = LAYOUT.stage - 2 * PAD - GAP * Math.max(0, base.length - 1);
    const f = Math.max(1, Math.min(PLATE_GROW_MAX, avail / sum));
    return base.map(w => Math.floor(w * f));
  }
  function plateWidth(view, n) { const i = view.nodes.indexOf(n); return i >= 0 ? plateWidths(view)[i] : n.hw.width; }
  const sel = (kind, id) => ` data-sel-kind="${esc(kind)}"${id !== undefined && id !== null ? ` data-sel-id="${esc(id)}"` : ''}`;
  const isSel = (ui, kind, id) => !!ui.sel && ui.sel.kind === kind && (id === undefined || ui.sel.id === id);
  const NO_ACTION = 'Prototype is read-only. No action exists here.';
  /* Asset bases. Standalone page: brand/ beside index.html, production art one level up.
     Phase 1 mount inside static/index.html calls setAssets({ brand: 'equipment-bay/brand/', art: 'art/' }). */
  const ASSET = { brand: 'brand/', art: '../art/', labs: '../future-modules/' };
  function setAssets(a) { Object.assign(ASSET, a || {}); }
  /* REINS Companion status glyphs: polygons copied verbatim from reins-companion/assets/generated/*.svg
     (also shipped byte-identical in brand/). Unknown adds a dot, Idle is hollow, Serving is filled,
     Attention has a cut-out notch: none of them relies on colour. */
  const ANTLER_L = '6,3 6,10 9,13 9,7 12,3 12,13 9,17 12,20 14,25 10,23 4,17 3,14 3,6';
  const ANTLER_R = '26,3 26,10 23,13 23,7 20,3 20,13 23,17 20,20 18,25 22,23 28,17 29,14 29,6';
  function reinsGlyph(state, uid) {
    if (!state) return '';
    const filled = state === 'Serving' || state === 'Attention';
    const poly = pts => `<polygon points='${pts}' fill='${filled ? 'currentColor' : 'none'}' stroke='currentColor' stroke-width='1.6' stroke-linejoin='round'/>`;
    const mask = state === 'Attention' ? `<defs><mask id='notch-${esc(uid)}'><rect width='32' height='32' fill='white'/><path d='M0 12H8V16H0Z' fill='black'/></mask></defs>` : '';
    const dot = state === 'Unknown' ? `<circle cx='16' cy='28' r='1.6' fill='currentColor'/>` : '';
    return `<svg class="antler a-${esc(state.toLowerCase())}" viewBox="0 0 32 32" role="img" aria-label="REINS ${esc(state)}" data-reins-glyph="${esc(state)}">${mask}<g${state === 'Attention' ? ` mask='url(#notch-${esc(uid)})'` : ''}>${poly(ANTLER_L)}${poly(ANTLER_R)}${dot}</g></svg>`;
  }
  function portrait(n, size) {
    return `<img class="portrait${n.reach.word === 'UNKNOWN' ? ' is-unknown' : n.stale ? ' is-stale' : ''}${n.reach.tone === 'off' ? ' is-off' : ''}" src="${esc(ASSET.art)}${esc(n.art)}-48.png" srcset="${esc(ASSET.art)}${esc(n.art)}-48.png 1x, ${esc(ASSET.art)}${esc(n.art)}-96.png 2x" width="${size}" height="${size}" alt="" aria-hidden="true">`;
  }

  /* ---------------------------------------------------------- silicon */
  const S = '#8c8981', TXT = `fill="${S}" stroke="none" font-family="Cascadia Mono, Consolas, monospace"`;
  const GLYPH = {
    apu: `<svg viewBox="0 0 150 60" fill="none" stroke="${S}"><rect x="2" y="3" width="146" height="38" rx="3"/><rect x="8" y="9" width="38" height="26"/><text x="14" y="25" ${TXT} font-size="8">CPU</text><rect x="50" y="9" width="58" height="26"/><text x="56" y="25" ${TXT} font-size="8">GPU 890M</text><rect x="112" y="9" width="30" height="26" stroke-dasharray="2 2"/><text x="116" y="25" ${TXT} font-size="8">NPU</text><path d="M27 41v8M79 41v8M127 41v8" stroke-dasharray="2 2"/><rect x="2" y="49" width="146" height="8"/><text x="40" y="56" ${TXT} font-size="6.5">ONE SHARED POOL</text></svg>`,
    tower: `<svg viewBox="0 0 170 60" fill="none" stroke="${S}"><rect x="2" y="14" width="28" height="28"/><text x="6" y="31" ${TXT} font-size="8">CPU</text><rect x="34" y="8" width="3" height="40"/><rect x="39" y="8" width="3" height="40"/><rect x="44" y="8" width="3" height="40"/><rect x="49" y="8" width="3" height="40"/><path d="M56 28h10"/><rect x="66" y="3" width="102" height="50" rx="2" stroke="#b9b6ad"/><circle cx="92" cy="28" r="15"/><circle cx="92" cy="28" r="4"/><circle cx="136" cy="28" r="15"/><circle cx="136" cy="28" r="4"/><text x="98" y="51" ${TXT} font-size="6.5">DISCRETE GPU</text></svg>`,
    laptop: `<svg viewBox="0 0 150 60" fill="none" stroke="${S}"><rect x="22" y="3" width="106" height="34" rx="2"/><path d="M8 41h134l6 10H2z"/><rect x="96" y="43" width="18" height="6" stroke="#b9b6ad"/><text x="90" y="59" ${TXT} font-size="6.5">MOBILE GPU</text><rect x="20" y="43" width="22" height="6"/><path d="M42 45v2"/><text x="16" y="59" ${TXT} font-size="6.5">BATTERY</text></svg>`,
    soc: `<svg viewBox="0 0 130 60" fill="none" stroke="${S}"><rect x="18" y="3" width="54" height="54" rx="7"/><rect x="24" y="9" width="19" height="19"/><text x="25" y="21" ${TXT} font-size="7">CPU</text><rect x="47" y="9" width="19" height="19"/><text x="48" y="21" ${TXT} font-size="7">GPU</text><rect x="24" y="32" width="42" height="19" stroke-dasharray="2 2"/><text x="35" y="44" ${TXT} font-size="7">ANE</text><rect x="78" y="6" width="22" height="22" rx="2"/><rect x="78" y="32" width="22" height="22" rx="2"/><text x="104" y="33" ${TXT} font-size="6.5">UNIFIED</text></svg>`,
    unknown: `<svg viewBox="0 0 150 60" fill="none" stroke="${S}" stroke-dasharray="3 3"><rect x="30" y="6" width="90" height="48" rx="3"/><text x="44" y="34" ${TXT} font-size="8">NOT CLASSIFIED</text></svg>`,
  };
  const KEY = '<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="3.2" cy="5" r="2.2"/><path d="M5.4 5H9.5M8 5v2M9.5 5v1.5"/></svg>';

  /* ---------------------------------------------------------- atoms */
  function lamp(l) {
    return `<span class="lamp t-${esc(l.tone)}${l.stale ? ' is-stale' : ''}" title="${esc(l.why)}"><i aria-hidden="true"></i>${esc(l.label)}<span class="sr"> ${esc(l.tone === 'dark' ? 'normal' : l.tone)}</span></span>`;
  }
  function docMark(findings, part) {
    const fs = findings.filter(f => f.anchor.part === part);
    if (!fs.length) return '';
    const f = fs[0];
    return `<button type="button" class="docmark sev-${esc(f.severity)}"${sel('finding', f.id)} title="Doctor: ${esc(f.title)}" aria-label="Doctor finding ${esc(f.code)}">D${fs.length > 1 ? fs.length : ''}</button>`;
  }
  /* R0.5c presentation: a STALE sticker (model tone 'unknown', text from the model) is drawn in the stale
     style, distinct from UNKNOWN (hatched) and from OFFLINE/NO REPLY (red/dim). Text is unchanged. */
  function sticker(s, n) {
    if (!s) return '';
    const tone = n && n.stale && s.tone === 'unknown' && /^STALE/.test(s.text) ? 'stale' : s.tone;
    return `<div class="sticker t-${esc(tone)}">${tone === 'stale' ? '<i class="clock" aria-hidden="true"></i>' : ''}${esc(s.text)}</div>`;
  }

  /* ---------------------------------------------------------- memory bay */
  function hostDomainIndex(n) {
    const i = n.memory.domains.findIndex(d => d.kind === 'dedicated_vram' || /^VRAM/.test(d.label));
    return i >= 0 ? i : 0;
  }
  function bay(n, d, i, ui, view) {
    const host = i === hostDomainIndex(n);
    const parts = [];
    const tags = [];
    let usedPct = 0;
    /* R0.5c meter: colour states occupancy, words and numbers state the facts. Bands are presentation
       only: under 60 % in use = capacity available, 60–85 % = meaningful occupancy, 85 %+ = pressure.
       Stale measurements keep their band but are drawn desaturated with the stale hatch. */
    let band = null;
    if (d.measured && d.usedBytes !== null) {
      usedPct = Math.min(100, d.usedBytes / d.totalBytes * 100);
      band = usedPct >= 85 ? 'p-high' : usedPct >= 60 ? 'p-busy' : 'p-low';
      parts.push(`<span class="fill" style="width:${usedPct.toFixed(2)}%" title="in use, not attributed to a model"></span><span class="pct">${Math.round(usedPct)}%</span>`);
    }
    if (host && n.studioJob) {
      tags.push(`<button type="button" class="cart serve unscaled studiocart"${sel('studio', n.id)} title="Studio job ${esc(n.studioJob.jobId)}">${esc(n.studioJob.model || 'Studio model')}<em>Studio ${esc(n.studioJob.mode)} · size not reported</em></button>`);
      const disp = n.studioJob.job && n.studioJob.job.displacement;
      if (disp && disp.wasReady) tags.push(`<span class="cart cold unscaled" title="production LLM stopped by Studio for this job">${esc(disp.modelId || 'production LLM')}<em>${disp.stopped === true ? 'displaced' : 'displacement ' + esc(String(disp.stopped))} · restore ${disp.restored === true ? 'verified' : 'pending'}</em></span>`);
    }
    /* R0.3: a deployment cartridge is ALWAYS unscaled. A catalogue file size is a lower bound,
       never runtime memory use, so it never sets a width inside a measured memory bay. */
    if (host && (n.model.served || n.model.loaded)) {
      const cat = n.model.id ? view.shelf.models.find(m => m.id === n.model.id) : null;
      const bytes = cat ? cat.fileBytes : null;
      /* M1: a model observed through the macOS endpoint is never current under another environment */
      const lastKnown = n.untrusted || !!n.macosNotCurrent;
      const cls = `cart ${lastKnown ? 'last' : n.busy ? 'serve' : 'res'} unscaled${isSel(ui, 'deployment', n.id) ? ' is-sel' : ''}`;
      const name = n.model.served ? n.model.served.id : (n.model.loaded.id || n.model.loaded.profile);
      const sub = n.macosNotCurrent ? (n.dispatchName || 'macOS') + ' inference · not environment-confirmed' : lastKnown ? 'last known' : n.model.served ? 'served' + (n.model.identityGap ? ' · loaded id differs' : '') : 'loaded (REINS) · served alias not observed';
      tags.push(`<button type="button" class="${cls}"${sel('deployment', n.id)} title="drawn unscaled">${esc(name)}<em>${esc(sub)}${bytes ? ' · file ≥ ' + esc(M.gibText(bytes)) : ''}</em></button>`);
    }
    if (host && ui.view === 'shelf' && ui.shelfModel) {
      const m = view.shelf.models.find(x => x.id === ui.shelfModel);
      const p = m && m.perNode[n.id];
      if (m && p && p.verdict !== 'SERVING') {
        const tone = p.tone === 'red' ? ' no' : p.tone === 'amber' ? ' warn' : p.tone === 'dark' ? ' listed' : '';
        if (d.measured && m.fileBytes) {
          const w = m.fileBytes / d.totalBytes * 100;
          const left = Math.min(usedPct, 99);
          parts.push(`<span class="cart ghost${tone}" style="left:${left.toFixed(2)}%;width:${Math.max(2, Math.min(100 - left, w)).toFixed(2)}%" title="FILE SIZE LOWER BOUND: runtime footprint unknown; not an admission">file size lower bound ≥ ${esc(M.gibText(m.fileBytes))}${w > 100 - left ? ' · overflows' : ''}</span>`);
        } else {
          tags.push(`<span class="cart ghost${tone} unscaled" title="drawn unscaled">${m.fileBytes ? 'file size lower bound ≥ ' + esc(M.gibText(m.fileBytes)) : 'size unknown'}<em>${d.measured ? 'no file size' : 'pool not measured'}</em></span>`);
        }
      }
    }
    const cap = d.measured ? `${M.gibText(d.totalBytes)}${d.freshness === 'fresh' ? '' : d.freshness === 'stale' ? ' · stale ' + M.ageText(d.ageS) : ' · age unknown'}` : 'not measured';
    const used = d.measured && d.usedBytes !== null ? `${M.gibText(d.usedBytes)} in use` : (d.measured ? 'use not reported' : 'capacity unknown');
    const free = d.measured && d.usedBytes !== null ? `${M.gibText(Math.max(0, d.totalBytes - d.usedBytes))} free` : '';
    const fr = d.measured ? (d.freshness === 'fresh' ? '' : d.freshness === 'stale' ? ' is-stale' : ' is-aged') : '';
    const aria = d.measured ? `${d.label}: ${used}${band ? ' (' + Math.round(usedPct) + '%)' : ''} of ${M.gibText(d.totalBytes)}${free ? ', ' + free : ''}${d.freshness === 'fresh' ? '' : d.freshness === 'stale' ? ', stale ' + M.ageText(d.ageS) : ', age unknown'}` : `${d.label}: not measured`;
    return `<div class="mem${d.measured ? '' : ' unmeasured'}">
      <div class="lab"><span class="silk">${esc(d.label)}</span><span class="silk cap${fr}">${esc(cap)}</span>${host ? docMark(n.findings, 'memory') : ''}</div>
      <div class="track${d.measured ? ' meter' : ' t-unknown'}${band ? ' ' + band : ''}${fr}" role="img" aria-label="${esc(aria)}">${parts.join('')}</div>
      ${tags.length ? `<div class="tags">${tags.join('')}</div>` : ''}
      <div class="scale"><span>${esc(used)}</span><span>${esc(free)}</span><span>${d.measured ? esc(M.gibText(d.totalBytes)) : ''}</span></div>
    </div>`;
  }

  /* ---------------------------------------------------------- plate */
  function plate(n, ui, view) {
    /* Every machine is a brain; its role is the one it holds in the current task. */
    const tr = n.taskRole;
    const ctx = `<span class="tag ${tr.state === 'CONFIRMED' ? 't-recruited' : tr.state === 'PLANNED' ? 't-planned' : 'dim'}${tr.state === 'UNKNOWN' ? (n.stale && n.reach.word !== 'UNKNOWN' ? ' t-stale' : ' t-unknown') : ''}${tr.state === 'RESERVED' || tr.state === 'NOT SERVING' ? ' t-warn' : ''}" title="${esc(tr.text)}">${esc(tr.short)}</span>`;
    const roleTags = `<span class="tag t-brain">brain</span>${ctx}${view.seat === n.id ? '<span class="tag dim">control seat</span>' : ''}`;
    const fab = n.fabricRoles.length ? `<div class="fabchips">${n.fabricRoles.map(r => `<button type="button" class="fabchip${r.evidence === 'planned' ? ' is-planned' : ''}"${sel('fabric')} title="Superbrain Fabric stage ${esc(r.letter)} · ${esc(r.evidence === 'planned' ? 'planned route; live stage not reported' : r.outcome)}">${esc(r.letter)} · ${esc(r.role)}</button>`).join('')}</div>` : '';
    /* R0.5a: current Studio presentation ONLY when the one reconciled bay-model state says current.
       Superseded activity renders as explicitly historical (PREVIOUS ACTIVITY / SUPERSEDED /
       LAST OBSERVED …) — never as a current chip, badge or label. The renderer re-derives nothing. */
    const studio = n.studioJob ? `<div class="fabchips"><button type="button" class="fabchip studio"${sel('studio', n.id)}>STUDIO · ${esc(n.studioJob.mode.toUpperCase())}</button></div>`
      : n.studioSuperseded ? `<div class="fabchips"><button type="button" class="fabchip studio prev"${sel('studio', n.id)} title="Previous Studio activity · superseded by ${esc(String(n.studioSuperseded.supersededBy || '').toLowerCase())} · last observed ${esc(n.studioSuperseded.mode)} ${esc(String(n.studioSuperseded.state || '').toLowerCase())}">STUDIO · PREVIOUS ACTIVITY</button></div>` : '';
    const sn = n.studioNode;
    const sup = n.studioSuperseded;
    const studioModule = sn ? `<div class="studiomod${n.studioJob ? ' is-busy' : ''}${sup ? ' is-superseded' : ''}" data-studio-node="${esc(n.id)}"><button type="button" class="silk studiolabel"${sel('studio', n.id)}>Studio</button>${['image', 'video'].map(m => { const e = sn.modes[m]; const tone = sup ? 'unknown' : (n.stale && e.tone !== 'dark' ? 'unknown' : e.tone); const label = sup ? String(e.state || '') + ' · SUPERSEDED' : e.state; return `<button type="button" class="lamp t-${esc(tone)}"${sel('studio', n.id)} title="${esc(sup ? 'Previous Studio activity · superseded by ' + String(sup.supersededBy || '').toLowerCase() + ' · last observed ' + m + ' ' + String(e.state || '').toLowerCase() : (e.text || e.state))}"><i aria-hidden="true"></i>${esc(m)} · ${esc(label)}</button>`; }).join('')}</div>` : '';
    const disk = n.macosNotCurrent ? '<span class="dtab none" title="REINS profiles come from the ' + esc(n.dispatchName || 'macOS') + ' endpoint">' + esc(n.dispatchName || 'macOS') + ' profiles · not current</span>'
      : n.catalog.read
      ? (n.catalog.models.length ? n.catalog.models.map(m => `<span class="dtab${m.current ? ' cur' : ''}${m.status === 'UNSUPPORTED_RUNTIME' ? ' ref' : ''}" title="${esc(m.display)} · REINS: ${esc(m.status || 'status unknown')}${m.reason ? ' · ' + esc(m.reason) : ''}">${esc(m.display)}</span>`).join('') : '<span class="dtab none">REINS lists no models</span>')
      : '<span class="dtab none">REINS catalog not read</span>';
    /* R0.3 truth rule I: the owner lamp says OWNED only when REINS positively manages the process. */
    const reinsStrip = n.reinsNote ? `<span class="silk${n.env && n.env.linux ? '' : ' dim'}">${esc(n.reinsNote)}</span>`
      : n.reins.configured
      ? `${lamp({ label: 'Harness', tone: n.reins.available ? (n.untrusted ? 'unknown' : 'dark') : 'unknown', why: n.reins.available ? 'REINS answered' : 'REINS did not answer' })}${lamp({ label: n.owner.word === 'OWNED' ? 'Owned' : n.owner.word.toLowerCase().replace(/^./, c => c.toUpperCase()), tone: n.owner.tone, why: 'REINS ownership: ' + (n.owner.raw || 'not read') + (n.owner.workloadOwner ? ' · workload owner ' + n.owner.workloadOwner : '') + ' (evidence on the rear panel)' })}<span class="obs">wants ${esc(n.engine.desired)}</span>`
      : `<span class="silk dim">Not configured on this node</span>`;
    const classes = ['fp', 'f-' + n.hw.form];
    if (n.stale) classes.push('is-stale');
    if (n.reach.word === 'UNKNOWN') classes.push('is-unknown');
    if (n.taskRole.state === 'CONFIRMED') classes.push('in-task');
    if (n.taskRole.state === 'PLANNED') classes.push('is-planned');
    if (n.reach.tone === 'off') classes.push('is-off');
    if (isSel(ui, 'node', n.id) || isSel(ui, 'deployment', n.id)) classes.push('is-sel');
    const domains = n.memory.domains.map((d, i) => bay(n, d, i, ui, view)).join('');
    const roTone = n.stale && n.work.tone === 'unknown' && n.reach.word !== 'UNKNOWN' ? 'stale' : n.work.tone;
    const warmth = n.residency && n.residency.qualifier ? ' · ' + n.residency.qualifier : '';
    return `<article class="${classes.join(' ')}" style="width:${plateWidth(view, n)}px" data-node="${esc(n.id)}"${n.ops && n.ops.mode === 'REINS' ? ` data-eng="${esc(n.ops.engineTone)}"` : ''} aria-label="${esc(n.id)}: ${esc(n.reach.word)}">
      <i class="scr a"></i><i class="scr b"></i><i class="scr c"></i><i class="scr d"></i>
      ${fab}${studio}
      <header class="hd">${portrait(n, 34)}<button type="button" class="nm"${sel('node', n.id)} aria-pressed="${isSel(ui, 'node', n.id)}">${esc(n.name)}</button><div class="role">${roleTags}${n.optional ? '<span class="tag dim">optional</span>' : ''}</div>${docMark(n.findings, 'plate')}</header>
      <div class="hw">${n.machineLines.slice(0, 2).map(esc).join('<br>')}</div>
      ${opDeck(n)}
      <div class="glyph" title="${esc(n.hw.label)} (classified from configured description)">${GLYPH[n.hw.form]}</div>
      ${sticker(n.sticker, n)}
      ${domains}
      ${studioModule}
      <div class="disk"><span class="silk">REINS profiles</span><div class="dtabs">${disk}</div></div>
      <div class="ro t-${esc(roTone)}"><b>${esc(n.work.head)}${esc(warmth)}</b> ${esc(n.work.text)}</div>
      <div class="lamps">${n.lamps.map(lamp).join('')}${docMark(n.findings, 'engine')}${docMark(n.findings, 'model')}</div>
      <footer class="reins"><div class="reinshead"><span class="rl" title="${n.reins.glyph ? 'REINS · ' + esc(n.reins.glyph) : 'REINS not configured'}">${n.reins.glyph ? reinsGlyph(n.reins.glyph, n.id) : KEY}REINS</span>${reinsStrip}${docMark(n.findings, 'reins')}</div></footer>
    </article>`;
  }

  /* ---------------------------------------------------------- R2: REINS operator deck
     Start / Stop / Status on every REINS machine, straight from the backend's own refusal ladder
     (bay-model deriveOps). Buttons are real buttons; a refused action stays visible, disabled, with
     its reason. Front-panel rule: process ids and ports are not printed on the face (full text on the
     rear panel / inspector). Only the mounted production shell wires the buttons (CONTROLS.live). */
  const CONTROLS = { live: false };
  const MODELS_HREF = '/equipment-bay/model-selection.html';
  const faceText = t => String(t || '').replace(/\s(on|at)\s+:\d{2,5}\b/gi, '').replace(/\bpids?\s*[:#]?\s*\d+(\s*,\s*\d+)*/gi, 'a process').replace(/\(\s*\)/g, '').replace(/\s:\d{2,5}\b/g, '').replace(/\b(port)\s*\d{2,5}\b/gi, '$1');
  function chip(label, tone, title) { return `<span class="opchip t-${esc(tone)}" title="${esc(title || label)}">${esc(label)}</span>`; }
  function opLine(o) {
    if (!o.op) return '';
    const p = o.op;
    const word = p.state === 'REQUESTED' ? 'requested…' : p.state === 'RUNNING' ? 'running…' : p.state === 'VERIFYING' ? 'verifying…'
      : p.state === 'COMPLETE' ? (p.verified ? 'complete · verified' : 'complete') : p.state === 'REFUSED' ? 'refused' : p.state === 'FAILED' ? 'failed' : String(p.state || '').toLowerCase();
    const tone = p.state === 'COMPLETE' ? 'dark' : p.state === 'FAILED' || p.state === 'REFUSED' ? 'red' : 'blue';
    return `<div class="opprog t-${tone}" role="status" aria-live="polite">${p.envLabel ? `<span class="silk">${esc(p.envLabel)}</span> ` : ''}<b>${esc(String(p.action || '').toUpperCase())}</b> ${esc(word)}${p.reason ? ' — ' + esc(faceText(p.reason)) : ''}</div>`;
  }
  /* what is running, at a glance: a model is named as serving only when the residency verdict says so */
  function nowLine(n) {
    if (n.env && n.env.linux) return `<div class="opnow t-off"><span class="silk">Engine</span><b>LINUX ${esc(String(n.env.facts.engine_state || 'NOT REPORTED'))}</b><span class="ctx" title="observed by the ${esc(n.env.labelWord || 'Omarchy')} REINS endpoint">status only</span></div>`;
    if (n.env && !(n.env.primary || n.env.macos)) return `<div class="opnow t-unknown"><span class="silk">Model</span><b>${esc(n.env.state)}</b><span class="ctx" title="no environment is currently confirmed">not current</span></div>`;
    const r = n.residency || {};
    const o = n.ops;
    /* newer negative evidence wins: a fresh REINS record saying the engine is not READY withdraws "serving" */
    const engineNo = o && o.mode === 'REINS' && o.freshness === 'fresh' && o.engineState !== 'READY';
    const serving = !engineNo && (r.code === 'LOADED_IDLE' || r.code === 'BUSY_GENERATING') && n.model && n.model.display;
    if (engineNo) return `<div class="opnow t-${esc(o.engineTone)}"><span class="silk">Model</span><b>ENGINE ${esc(o.engineState)}</b><span class="ctx" title="REINS reports no engine serving">not serving</span></div>`;
    if (serving) {
      const ctx = typeof n.model.servedContext === 'number' ? 'ctx ' + n.model.servedContext.toLocaleString('en-US') : 'context not reported';
      return `<div class="opnow t-${r.code === 'BUSY_GENERATING' ? 'blue' : 'dark'}"><span class="silk">${r.code === 'BUSY_GENERATING' ? 'Generating' : 'Serving'}</span><b title="${esc(n.model.display)}">${esc(n.model.display)}</b><span class="ctx">${esc(ctx)}</span></div>`;
    }
    return `<div class="opnow t-${esc(r.tone || 'unknown')}"><span class="silk">Model</span><b>${esc(r.label || 'UNKNOWN')}</b><span class="ctx" title="no model is confirmed as serving">not confirmed</span></div>`;
  }
  function opDeck(n) {
    const o = n.ops;
    if (!o) return '';
    const models = `<a class="opb oplink" href="${MODELS_HREF}" data-models="${esc(n.id)}" title="Fleet model selection (REINS): choose an approved profile for ${esc(n.id)}">Models ›</a>`;
    if (o.mode === 'ENV') {
      return `<div class="opdeck is-direct" data-ops-node="${esc(n.id)}" data-env="${esc(n.env ? n.env.state : '')}">${nowLine(n)}<div class="opstate">${chip(o.word, o.tone || 'unknown', o.text)}</div>${opLine(o)}<div class="opnote">${esc(faceText(o.text))}${o.facts ? ' · ' + esc(faceText(o.facts)) : ''}</div></div>`;
    }
    if (o.mode !== 'REINS') {
      return `<div class="opdeck is-direct" data-ops-node="${esc(n.id)}">${nowLine(n)}<div class="opstate">${chip(o.word, 'unknown', o.text)}</div><div class="opbtns">${models}</div><div class="opnote">${esc(faceText(o.text))} · no REINS engine controls on this machine</div></div>`;
    }
    const live = CONTROLS.live;
    const btn = (a, label, cls) => {
      const c = o.controls[a];
      const ok = live && c.allowed;
      const why = !live ? NO_ACTION : c.reason;
      return `<button type="button" class="opb ${cls}" data-op="${a}" data-op-node="${esc(n.id)}"${ok ? '' : ' disabled'} aria-disabled="${!ok}" title="${esc(label + ' · ' + faceText(why))}">${esc(label)}</button>`;
    };
    const status = `<button type="button" class="opb ghost" data-op="status" data-op-node="${esc(n.id)}" title="Re-read REINS status for ${esc(n.id)} now (read-only) and open its details">Status</button>`;
    /* the one sentence that matters most right now */
    const c = o.controls;
    const note = o.op && !o.op.terminal ? 'Controls locked while the operation runs.'
      : c.stop.allowed ? 'Stop: ' + c.stop.reason
      : c.start.allowed ? 'Start' + (o.startTarget ? ' ' + o.startTarget : '') + ': ' + c.start.reason
      : 'Stop unavailable: ' + c.stop.reason;
    const sw = o.switchable.allowed ? 'switching available' : 'switching unavailable';
    return `<div class="opdeck" data-ops-node="${esc(n.id)}">${nowLine(n)}
      <div class="opstate">${chip('REINS ' + o.reinsState.replace('_', ' '), o.reinsTone)}${chip('ENGINE ' + o.engineState, o.engineTone)}${chip(o.ownWord, o.freshness === 'fresh' ? o.ownTone : 'unknown', o.ownReason ? faceText(o.ownReason) : o.ownWord)}${o.freshness !== 'fresh' ? chip(o.freshness === 'stale' ? 'STALE ' + M.ageText(o.ageS) : 'AGE UNKNOWN', 'stale') : ''}</div>
      <div class="opbtns" role="group" aria-label="${esc(n.id)} REINS engine controls">${btn('start', 'Start', 'go')}${btn('stop', 'Stop', 'halt')}${status}${models}</div>
      ${opLine(o)}<div class="opnote">${esc(faceText(note))} <span class="opsw t-${o.switchable.allowed ? 'dark' : 'off'}" title="${esc(faceText(o.switchable.reason))}">· ${esc(sw)}</span></div>
    </div>`;
  }

  /* ---------------------------------------------------------- channel + fabric rail */
  function centers(view) {
    const out = {};
    const w = plateWidths(view);
    let x = PAD;
    view.nodes.forEach((n, i) => { out[n.id] = x + w[i] / 2; x += w[i] + GAP; });
    out._width = Math.max(x - GAP + PAD, view.nodes.length ? 300 : 960);
    return out;
  }
  /* ---------------------------------------------------------- conduits (R0.5c: cable tray)
     The seat's manifold feeds one armoured cable per machine. Cables rise from the manifold into a
     shared cable tray, run in their own lane (farthest machine highest, so no two cables cross) and
     drop into a jack on top of each faceplate. Weight states truth, never decoration:
       confirmed  plasma core + halo (the ONLY glow); pulse only on a proven live event
       planned    dim teal dashed core, no glow
       potential  dark armoured jacket; a thin status core says what is known about the machine:
                  steel = answering · sand dashes = stale · grey dots = unknown · red dashes = no reply
                  · amber = degraded · dark sagging = optional machine off
     Each jack carries a small status lamp in the same vocabulary. Selection is a soft warm underlay. */
  const LANE0 = 34, LANE_STEP = 13;
  const CABLE = {
    answering: { jacket: '#20272b', rib: '#2b3337', core: '#5f7884', dash: '', w: 1.4, led: '#7f97a1' },
    stale: { jacket: '#24221d', rib: '#2e2b24', core: '#9e9070', dash: '5 6', w: 1.2, led: '#b9a77c' },
    unknown: { jacket: '#1c1c1c', rib: '#262626', core: '#948f86', dash: '1.5 4', w: 1.5, led: null },
    'no-reply': { jacket: '#261818', rib: '#321f1e', core: '#c0544a', dash: '3 4', w: 1.5, led: '#c0544a' },
    degraded: { jacket: '#2a2318', rib: '#352c1d', core: '#d29a44', dash: '6 3', w: 1.5, led: '#d29a44' },
    slack: { jacket: '#17191b', rib: '#1f2124', core: '#3a3d41', dash: '4 5', w: 1.2, led: '#3a3d41' },
  };
  function trayPath(x1, x2, y0, ly, slack) {
    const dir = x2 > x1 ? 1 : -1, span = Math.abs(x2 - x1);
    const r = Math.max(2, Math.min(14, span / 2, y0 - ly - 2));
    if (slack) {   /* an optional machine that is off: the cable hangs out of the tray */
      const mid = (x1 + x2) / 2;
      return `M${x1} ${y0} L${x1} ${ly + r} Q${x1} ${ly} ${x1 + dir * r} ${ly} Q${mid} ${ly + 30} ${x2 - dir * r} ${ly} Q${x2} ${ly} ${x2} ${ly + r} L${x2} ${y0}`;
    }
    return `M${x1} ${y0} L${x1} ${ly + r} Q${x1} ${ly} ${x1 + dir * r} ${ly} L${x2 - dir * r} ${ly} Q${x2} ${ly} ${x2} ${ly + r} L${x2} ${y0}`;
  }
  function conduit(l, d, selected) {
    const label = l.energy === 'confirmed' ? 'confirmed, ' + l.roles.join(', ') + (l.pulse ? ', live event' : '')
      : l.energy === 'planned' ? 'planned, ' + l.roles.join(', ') + ', not confirmed' : l.state + (l.plannedButUntrusted ? ', named by task but state not trusted' : '');
    const a = ` class="conduit k-${esc(l.state)} e-${esc(l.energy)}${l.active ? ' is-active' : ''}${l.pulse ? ' has-pulse' : ''}${selected ? ' is-sel' : ''}"${sel('link', l.to)} tabindex="0" role="button" aria-pressed="${selected}" aria-label="Conduit ${esc(l.from)} to ${esc(l.to)}: ${esc(label)}"`;
    const J = ' fill="none" stroke-linecap="round" stroke-linejoin="round"';
    const selLine = selected ? `<path d="${d}" class="c-select" stroke="#f1ead8" stroke-width="15"${J} opacity=".2"/>` : '';
    const shadow = `<path d="${d}" class="c-shadow" stroke="#000" stroke-opacity=".6" stroke-width="12"${J}/>`;
    if (l.energy === 'confirmed') {
      return `<g${a}>${selLine}${shadow}
        <path d="${d}" class="c-halo" stroke="#3fc6ff" stroke-width="18" opacity=".38"${J} filter="url(#eb-plasma-blur)"/>
        <path d="${d}" class="c-sheath" stroke="#06202b" stroke-width="10"${J}/>
        <path d="${d}" class="c-ribs" stroke="#1f5a70" stroke-width="10" fill="none" stroke-dasharray="1.6 7"/>
        <path d="${d}" class="c-plasma" stroke="#38b6f0" stroke-width="3.8"${J} filter="url(#eb-plasma-soft)"/>
        <path d="${d}" class="c-core" stroke="#eafcff" stroke-width="1.3"${J}/>${l.pulse ? `
        <path d="${d}" class="c-pulse" stroke="#ffffff" stroke-width="2.6"${J} stroke-dasharray="16 260" filter="url(#eb-plasma-soft)"/>
        <path d="${d}" class="c-pulse c-pulse-2" stroke="#bff3ff" stroke-width="2"${J} stroke-dasharray="9 330"/>` : ''}
      </g>`;
    }
    if (l.energy === 'planned') {
      return `<g${a}>${selLine}${shadow}
        <path d="${d}" class="c-sheath" stroke="#0d1518" stroke-width="9"${J}/>
        <path d="${d}" class="c-ribs" stroke="#172a31" stroke-width="9" fill="none" stroke-dasharray="1.4 7"/>
        <path d="${d}" class="c-core c-planned" stroke="#4f8ea6" stroke-width="1.4" fill="none" stroke-dasharray="5 5" opacity=".85"/>
      </g>`;
    }
    const c = CABLE[l.state] || CABLE.unknown;
    return `<g${a}>${selLine}${shadow}
      <path d="${d}" class="c-sheath" stroke="${c.jacket}" stroke-width="8"${J}/>
      <path d="${d}" class="c-ribs" stroke="${c.rib}" stroke-width="8" fill="none" stroke-dasharray="1.4 8"/>
      <path d="${d}" class="c-core" stroke="${c.core}" stroke-width="${c.w}" fill="none" stroke-linecap="round"${c.dash ? ` stroke-dasharray="${c.dash}"` : ''}/>
    </g>`;
  }
  function jack(x, y, l) {
    const c = CABLE[l.state] || CABLE.unknown;
    const led = l.energy === 'confirmed' ? '#9feaff' : l.energy === 'planned' ? '#4f8ea6' : c.led;
    const rim = l.energy === 'confirmed' ? '#3fc6ff' : l.energy === 'planned' ? '#4f8ea6' : l.state === 'stale' ? '#6d6450' : '#3a3f43';
    return `<g class="port e-${esc(l.energy)} k-${esc(l.state)}"><rect x="${x - 15}" y="${y - 5}" width="30" height="11" rx="2" fill="#0b0d0e" stroke="${rim}" stroke-width="1.2"${l.state === 'unknown' || l.energy === 'planned' ? ' stroke-dasharray="2 2"' : ''}/><rect x="${x - 5}" y="${y - 2}" width="10" height="5" rx="1" fill="#000"/>${led ? `<circle cx="${x + 10}" cy="${y + 0.5}" r="2.2" fill="${led}"${l.energy === 'confirmed' ? ' filter="url(#eb-plasma-soft)"' : ''}/>` : `<circle cx="${x + 10}" cy="${y + 0.5}" r="2" fill="none" stroke="#948f86" stroke-width=".9" stroke-dasharray="1 1"/>`}</g>`;
  }
  function channel(view, ui) {
    const c = centers(view);
    const seat = view.seat;
    const links = seat ? view.links.filter(l => c[l.from] !== undefined && c[l.to] !== undefined) : [];
    const lanes = Math.max(1, links.length);
    const H = Math.max(118, LANE0 + (lanes - 1) * LANE_STEP + 52);
    const W = c._width, Y = H - 8;
    let tubes = '', ports = '', labels = '', tray = '';
    if (view.fleet && view.fleet.evidence === 'NONE') labels = `<text x="${PAD}" y="48" fill="#948f86" font-size="10.5">UNKNOWN · NO CURRENT FLEET EVIDENCE · ${esc(view.fleet.why)}</text>`;
    else if (!seat) labels = `<text x="${PAD}" y="40" fill="#948f86" font-size="10">No coordinating node in configuration. Conduits cannot be drawn.</text>`;
    if (links.length) {
      const sx = c[seat];
      /* lanes: farthest machine runs highest; exits on the manifold: farther machines exit nearer the
         centre on their side. Together these guarantee cables never cross. */
      const bySpan = [...links].sort((a, b) => Math.abs(c[b.to] - sx) - Math.abs(c[a.to] - sx));
      const lane = new Map(bySpan.map((l, i) => [l.to, LANE0 + i * LANE_STEP]));
      const left = links.filter(l => c[l.to] < sx).sort((a, b) => c[a.to] - c[b.to]);
      const right = links.filter(l => c[l.to] >= sx).sort((a, b) => c[b.to] - c[a.to]);
      const exit = new Map();
      const step = 11;
      left.forEach((l, i) => exit.set(l.to, sx - 8 - i * step));     /* farthest first = innermost exit */
      right.forEach((l, i) => exit.set(l.to, sx + 8 + i * step));
      const xs = links.map(l => c[l.to]).concat([sx]);
      const tx0 = Math.min(...xs) - 18, tx1 = Math.max(...xs) + 18;
      const ty0 = LANE0 - 8, ty1 = LANE0 + (lanes - 1) * LANE_STEP + 8;
      tray = `<rect x="${tx0}" y="${ty0}" width="${tx1 - tx0}" height="${ty1 - ty0}" rx="3" fill="url(#eb-tray)" stroke="#1a1d20" class="tray"/>`;
      const rank = { potential: 0, planned: 1, confirmed: 2 };
      const ordered = links.map((l, i) => ({ l, i })).sort((a, b) => (rank[a.l.energy] - rank[b.l.energy]) || (a.i - b.i));
      ordered.forEach(({ l }) => {
        const d = trayPath(exit.get(l.to), c[l.to], Y - 4, lane.get(l.to), l.state === 'slack');
        tubes += conduit(l, d, isSel(ui, 'link', l.to));
      });
      links.forEach(l => {
        const x2 = c[l.to];
        ports += jack(x2, Y, l);
        const cc = CABLE[l.state] || CABLE.unknown;
        const col = l.energy === 'confirmed' ? '#9feaff' : l.energy === 'planned' ? '#6fa9bf' : l.state === 'answering' ? '#8a9aa1' : l.state === 'slack' ? '#6c6a64' : cc.core;
        const text = l.energy === 'confirmed' ? l.roles.join(' · ') : l.energy === 'planned' ? 'planned · ' + l.roles.join(' · ') : l.label + (l.withdrawn ? ' · energy withdrawn' : l.plannedButUntrusted ? ' · named by task' : '');
        labels += `<text x="${x2 + 20}" y="${Y + 3}" class="c-label e-${esc(l.energy)}" fill="${col}" font-size="9.5">${esc(text)}${l.findings.length ? ' · D' : ''}</text>`;
      });
    }
    const p = view.participation || {};
    if (seat) {
      const sx = c[seat], live = !!p.hubLive;
      const nOut = Math.max(1, links.length);
      const mw = Math.max(34, nOut * 11 + 22);
      const col = live ? '#9feaff' : view.seatTrusted ? '#e7e4dc' : '#948f86';
      ports += `<g class="hub${live ? ' is-active' : ''}${view.seatTrusted ? '' : ' is-untrusted'}"><rect x="${sx - mw / 2}" y="${Y - 6}" width="${mw}" height="13" rx="3" fill="#07090a" stroke="${col}" stroke-width="1.5"${view.seatTrusted ? '' : ' stroke-dasharray="3 2"'}/><rect x="${sx - mw / 2 + 4}" y="${Y - 2}" width="${mw - 8}" height="5" rx="1" fill="${live ? col : '#15181a'}"${live ? ' filter="url(#eb-plasma-soft)"' : ''}/></g>`;
      const seatText = !view.seatTrusted ? 'control seat · not current' : p.seatRoles && p.seatRoles.length ? 'control seat · ' + p.seatRoles.join(' · ') + ' here' : p.seatPlanned && p.seatPlanned.length ? 'control seat · planned ' + p.seatPlanned.join(' · ') : 'control seat';
      labels += `<text x="${sx + mw / 2 + 8}" y="${Y + 3}" fill="${live && p.seatRoles.length ? '#9feaff' : view.seatTrusted ? '#a7a49c' : '#948f86'}" font-size="9.5">${esc(seatText)}</text>`;
    }
    const nConf = (p.nodes || []).length, nPlan = (p.plannedNodes || []).length;
    const legend = view.fleet && view.fleet.evidence === 'NONE' ? 'no fleet evidence'
      : !view.seatTrusted && seat ? 'control seat not current · nothing energised'
      : nConf ? `${nConf} confirmed in this task${nPlan ? ' · ' + nPlan + ' planned, not confirmed' : ''}`
      : nPlan ? `planned route only · ${nPlan} named · live stage not reported` : 'no task in flight · conduits dark';
    return `<div class="channel"><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Cascadia Mono, Consolas, monospace" role="group" aria-label="Conduits from ${esc(seat || 'no seat')}: ${esc(legend)}">
      <defs>
        <filter id="eb-plasma-blur" x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="4.5"/></filter>
        <filter id="eb-plasma-soft" x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="1.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
        <pattern id="eb-tray" width="18" height="40" patternUnits="userSpaceOnUse"><rect width="18" height="40" fill="#0c0e0f"/><path d="M0.5 0V40" stroke="#16191b" stroke-width="1"/></pattern>
      </defs>
      <text x="${PAD}" y="13" fill="#6c6a64" font-size="9" letter-spacing="1.5">CONDUITS · FROM ${esc(seat || '—')} · ${esc(legend.toUpperCase())}</text>${tray}${tubes}${ports}${labels}</svg></div>`;
  }
  function fabricRail(view, ui) {
    const run = view.fabric.active;
    if (!run || !run.stages.length) return '';
    const c = centers(view);
    const W = c._width;
    if (run.stages.some(s => c[s.node] === undefined)) {
      return `<div class="fabrail"><span class="silk">Superbrain Fabric · ${esc(run.template)} · planned route names a node not in this bay</span></div>`;
    }
    const seen = {};
    const pos = run.stages.map(s => {
      const k = (seen[s.node] = (seen[s.node] || 0) + 1);
      const count = run.stages.filter(t => t.node === s.node).length;
      return c[s.node] + (k - (count + 1) / 2) * 30;
    });
    let d = '', marks = '';
    const col = '#4f8ea6';
    run.stages.forEach((s, i) => {
      const x = pos[i];
      marks += `<g${sel('fabric')} class="fabhop" role="button" tabindex="0" aria-label="${esc(s.letter + ' ' + s.role + ' on ' + s.node + ' · ' + s.outcome)}"><title>${esc(s.letter + ' ' + s.role + ' on ' + s.node + ' · ' + s.outcome)}</title><circle cx="${x}" cy="36" r="9" fill="#0e0f10" stroke="${col}" stroke-width="1.5" stroke-dasharray="3 2"/><text x="${x - 3.5}" y="40" fill="${col}" font-size="10" font-weight="700">${esc(s.letter)}</text></g>`;
      if (i) {
        const a = pos[i - 1], b = x, dir = b > a ? 1 : -1, mid = (a + b) / 2, up = i % 2 === 1;
        d += `<path d="M${a + 9 * dir} 36 Q${mid} ${up ? 4 : 68} ${b - 9 * dir} 36" stroke="${col}" stroke-width="1.3" fill="none" stroke-dasharray="4 4" marker-end="url(#arr)"/>`;
      }
    });
    const route = run.stages.map(s => s.letter + ' ' + s.role + ' ' + s.node).join(' → ');
    return `<div class="fabrail${isSel(ui, 'fabric') ? ' is-sel' : ''}"><img class="railart" src="${esc(ASSET.art)}${esc(view.art.superbrain)}-48.png" width="22" height="22" alt="" aria-hidden="true"><svg width="${W}" height="58" viewBox="0 0 ${W} 58" font-family="Cascadia Mono, Consolas, monospace" role="group" aria-label="Superbrain Fabric planned route: ${esc(route)}. Live stage not reported."><defs><marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="${col}"/></marker></defs><text x="${PAD}" y="12" fill="${col}" font-size="9" letter-spacing="1.2">SUPERBRAIN FABRIC · ${esc(run.template)} · IN FLIGHT · PLANNED ROUTE ${esc(route)} · LIVE STAGE NOT REPORTED · separate resident models, not one split model</text>${d}${marks}</svg></div>`;
  }

  /* ---------------------------------------------------------- lower strip */
  function timeText(at) {
    const e = M.toEpoch(at);
    if (e === null) return '—';
    return new Date(e * 1000).toISOString().slice(11, 19);
  }
  function logStrip(view, ui, full) {
    /* R0.4: a row that selects something is a real <button> (Tab/Enter/Space); a plain record stays a div */
    const LOG_SELECTABLE = ['node', 'link', 'fabric', 'job', 'studio', 'doctor', 'finding'];
    const rows = view.log.slice(0, full ? 40 : 6).map(r => {
      const inner = `<span class="tm">${esc(timeText(r.at))}</span><span class="who">${esc(r.who)}</span><span class="gl t-${esc(r.tone)}" aria-hidden="true">●</span><span class="tx">${esc(r.text)}</span>`;
      return r.ref && LOG_SELECTABLE.includes(r.ref.kind) ? `<button type="button" class="logrow"${sel(r.ref.kind, r.ref.id)}>${inner}</button>` : `<div class="logrow">${inner}</div>`;
    }).join('');
    return `<section class="strip" aria-label="Station log"><div class="sh"><span class="silk">Station log · what changed</span><span class="obs">rows carry real input timestamps only · ${view.log.length} rows</span></div>${rows || '<div class="logrow"><span class="tx">No timestamped events in this snapshot.</span></div>'}</section>`;
  }
  function shelfStrip(view, ui) {
    /* R0.4: one column per machine actually in the fleet (no fixed count); rows are real buttons */
    const nodes = view.nodes.map(n => n.id);
    const cols = `grid-template-columns: minmax(150px, 200px) 100px 120px ${nodes.length ? `repeat(${nodes.length}, minmax(92px, 1fr))` : ''} minmax(140px, 180px)`;
    const head = `<div class="shrow h" style="${cols}"><span>Model</span><span>File (lower bound)</span><span>Runtime</span>${nodes.map(n => `<span>${esc(n)}</span>`).join('')}<span>Sources</span></div>`;
    const rows = view.shelf.models.map(m => {
      const s = ui.shelfModel === m.id;
      return `<button type="button" class="shrow${s ? ' is-sel' : ''}" style="${cols}"${sel('model', m.id)} aria-pressed="${s}"><span class="mn">${esc(m.display)}</span><span class="tm">${m.fileBytes ? '≥ ' + esc(M.gibText(m.fileBytes)) : 'unknown'}</span><span class="tm" title="${esc(m.runtime ? m.runtime.basis : '')}">${esc(m.runtime ? m.runtime.name : 'UNKNOWN')}</span>${nodes.map(n => { const p = m.perNode[n]; return `<span class="fit t-${esc(p.tone)}" title="${esc(p.reasons.join('; '))}">${esc(p.verdict)}</span>`; }).join('')}<span class="tm">${esc(m.sources.join(', '))}</span></button>`;
    }).join('');
    return `<section class="strip shelf" aria-label="Model shelf"><div class="sh"><span class="silk">Shelf · models known to this Control Center</span><span class="obs">${esc(view.shelf.note)} Selecting a model ghosts it into every bay. Nothing is loaded.</span></div>${head}${rows}</section>`;
  }

  /* ---------------------------------------------------------- inspector */
  const kv = (k, v, mono) => `<div class="kv"><span>${esc(k)}</span><span${mono === false ? ' class="sans"' : ''}>${esc(v ?? '—')}</span></div>`;
  function layer(n, name, sum, body, open) {
    return `<details class="layer" data-layer="${esc(name)}"${open ? ' open' : ''}><summary><span class="n">${n}</span>${esc(name)}<span class="sum">${esc(sum)}</span></summary>${body ? `<div class="lb">${body}</div>` : ''}</details>`;
  }
  function scope(path, notes) {
    return `<div class="scope"><div class="scopepath">${path}</div>${notes ? `<div class="scopenote">${esc(notes)}</div>` : ''}</div>`;
  }
  /* Coarse on purpose: a live view must not rewrite itself every second to say "7 s" then "8 s". */
  const ageOf = (at, now) => { const f = M.freshness(at, now); return f.state === 'unknown' ? 'age unknown' : f.state === 'fresh' ? 'fresh (≤ ' + M.STALE_SECONDS + ' s)' : 'stale · ' + M.ageText(f.ageS) + ' ago'; };

  function inspNone(view) {
    const items = view.attention.map(a => `<button type="button" class="att"${sel(a.select.kind, a.select.id)}><span class="g t-${esc(a.tone)}" aria-hidden="true">●</span><b>${esc(a.title)}</b><span>${esc(a.text)}</span></button>`).join('');
    const noFleet = view.fleet && view.fleet.evidence === 'NONE';
    const quiet = noFleet ? [] : view.nodes.filter(n => !view.attention.some(a => a.node === n.id)).map(n => n.id);
    const empty = noFleet ? '' : '<div class="att quiet"><b>Nothing reported needs you.</b><span>Coverage below still shows what is unmeasured.</span></div>';
    return `<div class="ih"><div><div class="silk">Nothing selected</div><div class="ititle">${noFleet ? 'UNKNOWN · NO CURRENT FLEET EVIDENCE' : 'NEEDS ATTENTION'}</div></div><span class="obs">${view.attention.length}</span></div>
      <div class="ibody">${items || empty}
      ${quiet.length ? `<div class="att quiet"><b>Quiet: ${esc(quiet.join(', '))}</b><span>Nothing to report is reported as nothing. Their lamps are dark.</span></div>` : ''}
      <div class="cov"><span class="silk">Coverage</span> <span class="obs">${noFleet ? 'no fleet facts read' : `fresh ${view.coverage.fresh} · stale ${view.coverage.stale} · unknown ${view.coverage.unknown} of ${view.coverage.total} facts`}</span></div></div>
      ${scope('Scope <i>·</i> <b>whole fleet</b>', NO_ACTION)}`;
  }

  /* P2: under another (or no confirmed) environment the model evidence below was observed through the
     macOS endpoint; its keys say so. Values, timestamps, freshness and verification are unchanged. */
  const MAC_SCOPE = ' · macOS endpoint';
  /* CC R0: scope names the node's dispatch environment (macOS on the M1, Windows on the MSI) */
  const scopeOf = (n) => n.macosNotCurrent ? (n.dispatchName ? ' · ' + n.dispatchName + ' endpoint' : MAC_SCOPE) : '';
  function modelRows(n) {
    const m = n.model;
    const sc = scopeOf(n);
    const cur = n.env && n.env.linux
      ? kv('Current (' + (n.env.labelWord || 'Omarchy') + ' · Linux REINS)', 'engine ' + String(n.env.facts.engine_state || 'not reported') + ' · model ' + String(n.env.facts.loaded_model || 'none reported'))
      : '';
    return cur + kv('DESIRED' + sc, (m.desired.model || 'not recorded') + ' · engine wanted ' + m.desired.intent + ' · ' + m.desired.source)
      + kv('LOADED' + sc, m.loaded ? (m.loaded.id || '—') + (m.loaded.profile && m.loaded.profile !== m.loaded.id ? ' · profile ' + m.loaded.profile : '') + ' · ' + m.loaded.source + ' · ' + m.loaded.freshness : 'not reported (REINS absent or did not say)')
      + kv('SERVED' + sc, m.served ? m.served.id + (m.served.aliases.length > 1 ? ' (+' + (m.served.aliases.length - 1) + ' more)' : '') + ' · ' + m.served.source + ' · ' + m.served.freshness : 'not observed at the endpoint')
      + (m.identityGap ? kv('Note', 'LOADED and SERVED ids differ; both are shown, neither is assumed', false) : '')
      + kv('Identity' + sc, m.identity) + kv('Configured name', m.configuredDisplay || '—')
      + kv('Configured ctx', m.configuredContext != null ? String(m.configuredContext) : 'not recorded')
      + kv('Served ctx' + sc, m.servedContext != null ? String(m.servedContext) : 'not observed');
  }

  /* P2 (deployment inspector, "On this machine"): engine, desired state, observation time/freshness and
     ownership all come from the macOS endpoint (n.engine / n.owner). Under another or no confirmed
     environment their keys say so, with the same wording as the machine inspector. Values unchanged;
     the section summary stays the physical fleet machine (n.id). */
  function deploymentMachineRows(n) {
    const sc = scopeOf(n);
    return kv('Engine' + sc, n.engine.state) + kv('Wanted' + sc, n.engine.desired)
      + kv('Observed' + sc, (n.engine.observedAt || 'never') + ' · ' + n.engine.freshness) + kv('Owner' + sc, n.owner.word);
  }

  /* R0.5b: the model guarantees an array; the guard keeps one malformed record from taking the
     whole Bay down. No REINS process evidence is said as such, not as "none". */
  function unmanagedText(engine) {
    const pids = Array.isArray(engine.unmanagedPids) ? engine.unmanagedPids : [];
    if (pids.length) return pids.join(', ');
    return engine.state === 'NOT CONFIGURED' || engine.state === 'UNKNOWN' ? 'not reported · no REINS process evidence' : 'none reported';
  }

  function envLayer(n, rear) {
    const e = n.env;
    const eps = Object.entries(e.endpoints || {}).map(([name, r]) => kv((r.label || name) + (r.dispatch ? ' · dispatch' : ' · observe only'),
      String(r.verdict || 'not observed') + (r.reason ? ' — ' + r.reason : '') + (r.endpoint ? ' · ' + r.endpoint : ''), false)).join('');
    return layer(0, 'Environment', e.word,
      kv('State', e.state + (e.ageS !== null ? ' · confirmed ' + M.ageText(e.ageS) + ' ago' : '')) +
      kv('Physical', (e.physicalLabel || 'M1') + (e.physicalMachine ? ' · ' + e.physicalMachine : '') + ' · fleet id ' + n.id, false) +
      kv('Control', e.admission + (e.linux ? ' · Linux status only' : ''), false) +
      (e.history && e.history.label ? kv('History', 'last ' + e.history.label + (e.history.ageS !== null ? ' · ' + M.ageText(e.history.ageS) + ' ago' : ''), false) : '') +
      (e.reason ? kv('Reason', e.reason, false) : '') + eps, !rear);
  }

  function inspNode(view, n, ui) {
    const rear = ui.panel === 'rear';
    const rows = view.log.filter(r => r.who === n.id);
    const front =
      (n.env ? envLayer(n, rear) : '') +
      layer(1, 'Identity', n.displayName, kv('Machine', n.machineText, false) + kv('Form', n.hw.label + ' (classified from text)', false) + kv('Optional', n.optional ? 'yes' : 'no'), !rear) +
      layer(2, 'Current role', n.taskRole.text, kv('In this task', n.taskRole.text) + (n.taskRole.sources ? kv('Evidence', n.taskRole.sources.join(' · '), false) : '') + kv('Configured strengths', (n.capabilities.join(', ') || 'none') + ' · ROUTING HINTS from config, not role limits', false) + kv('Control seat', view.seat === n.id ? (view.seatTrusted ? 'yes' : 'yes · not current') : 'no'), !rear) +
      layer(3, 'Model', (n.macosNotCurrent ? (n.dispatchName || 'macOS') + ' endpoint · ' : '') + (n.model.served ? n.model.served.id : n.model.loaded ? 'loaded, not served-verified' : 'none observed'), modelRows(n), !rear) +
      layer(4, 'Services', (n.macosNotCurrent ? (n.dispatchName || 'macOS') + ' endpoint · ' : '') + 'engine ' + n.engine.state, kv('Engine' + (scopeOf(n)), n.engine.state + ' · ' + (n.engine.observedAt ? ageOf(n.engine.observedAt, view.now) : 'no observation time')) + kv('Healthy', n.engine.healthy === null || n.engine.healthy === undefined ? 'not reported' : String(n.engine.healthy)) + kv('Wanted', n.engine.desired + (n.engine.desiredSetBy ? ' · by ' + n.engine.desiredSetBy : '')) + kv('Busy', n.engine.busy ? (n.engine.busyReason || 'yes') + ' (fresh)' : n.engine.busyStale ? 'reported busy, report not fresh' : 'no') + kv('Reserved', n.engine.reserved ? 'yes · ' + n.engine.reservedDetail : 'no') + kv('Owner', n.owner.word) + (n.engine.lastError ? kv('Last error', n.engine.lastError) : '') + (n.engine.note ? kv('Note', n.engine.note, false) : ''), !rear) +
      layer(5, 'Resources', n.memory.domains.map(d => d.measured ? M.gibText(d.totalBytes) : 'not measured').join(' + '), n.memory.domains.map(d => kv(d.label, d.measured ? `${M.gibText(d.usedBytes)} of ${M.gibText(d.totalBytes)} · ${d.observedAt ? ageOf(d.observedAt, view.now) : 'age unknown'} · ${d.source || 'evidence'}` : 'NOT MEASURED')).join('') + kv('Telemetry', 'source: ' + n.memory.source + ' · each counter keeps its own age', false), !rear);
    const back =
      layer(6, 'Network', n.reach.word, kv('Reach', n.reach.word + (n.reach.note ? ' (' + n.reach.note + ')' : '')) + kv('Latency', n.reach.latencyMs !== null ? n.reach.latencyMs + ' ms' : 'not measured') + kv('Observed', (n.reach.observedAt || 'no timestamp') + ' · ' + n.reach.freshness) + kv('Endpoint', n.raw.endpoint || 'not exposed by /api/nodes'), rear) +
      layer(7, 'Events', rows.length + ' rows', rows.slice(0, 6).map(r => kv(timeText(r.at), r.text, false)).join(''), rear) +
      layer(8, 'Diagnostics', n.findings.length + ' Doctor findings', n.findings.map(f => `<button type="button" class="linkish"${sel('finding', f.id)}>${esc(f.severity)} · ${esc(f.title)}</button>`).join('') + kv('Warnings', n.warnings.join(', ') || 'none') + kv('Ownership', n.owner.word + (n.owner.reason ? ' · ' + n.owner.reason : '')) + kv('Unmanaged pids', unmanagedText(n.engine)), rear) +
      layer(9, 'Raw engineering data', '/api/nodes record', `<pre class="raw">${esc(JSON.stringify(n.raw, null, 2))}</pre>` + kv('PID', n.engine.pid) + kv('REINS', n.reins.version || 'version not reported'), rear);
    return `<div class="ih">${portrait(n, 40)}<div style="flex:1"><div class="silk">Selected machine</div><div class="ititle">${esc(n.name)}</div></div>${sticker(n.sticker)}</div>
      <div class="ibody">
        <div class="panelswitch" role="tablist"><button type="button" role="tab" data-ui="panel" data-val="front" aria-selected="${!rear}">Front panel · 1–5</button><button type="button" role="tab" data-ui="panel" data-val="rear" aria-selected="${rear}">Rear panel · 6–9 <span class="kbd">R</span></button></div>
        <div class="front${rear ? ' folded' : ''}" data-panel="front">${front}</div>
        <div class="rear${rear ? '' : ' folded'}" data-panel="rear"><div class="rh"><span>REAR PANEL · ENGINEERING</span></div>${back}</div>
      </div>
      ${scope(`Scope <i>·</i> machine <b>${esc(n.id)}</b>`, `Engine start/stop and model switching stay in machine details (REINS Operations). ${NO_ACTION}`)}`;
  }

  function inspDeployment(view, n) {
    const m = n.model.id ? view.shelf.models.find(x => x.id === n.model.id) : null;
    const runtime = m && m.runtime ? m.runtime.name : 'UNKNOWN';
    const title = n.model.served ? n.model.served.id : n.model.loaded ? (n.model.loaded.id || n.model.loaded.profile) : 'no model observed';
    return `<div class="ih"><div style="flex:1"><div class="silk">Selected deployment</div><div class="ititle">${esc(title)}</div></div></div>
      <div class="ibody">
      ${layer(1, 'This model', 'desired · loaded · served', modelRows(n) + kv('Catalog file', m && m.fileBytes ? 'file size lower bound ≥ ' + M.gibText(m.fileBytes) : 'not catalogued') + kv('Sources', m ? m.sources.join(', ') : '—'), true)}
      ${layer(2, 'On this machine', n.id, deploymentMachineRows(n), true)}
      ${layer(3, 'Using this runtime', runtime, kv('Basis', m && m.runtime ? m.runtime.basis : 'not recorded', false) + kv('Proven config', 'NOT AVAILABLE: no proven-configuration record is exposed by a current API', false), true)}
      </div>
      ${scope(`Scope <i>·</i> this model <b>${esc(title)}</b> <i>›</i> on this machine <b>${esc(n.id)}</b> <i>›</i> using <b>${esc(runtime)}</b>`, `Switching stays in machine details (REINS Operations). ${NO_ACTION}`)}`;
  }

  function inspModel(view, m) {
    const rows = view.nodes.map(n => { const p = m.perNode[n.id]; return `<div class="kv"><span>${esc(n.id)}</span><span class="t-${esc(p.tone)}">${esc(p.verdict)}<small>${esc(p.reasons.join(' · '))}</small></span></div>`; }).join('');
    return `<div class="ih"><div style="flex:1"><div class="silk">Selected model · fleet-wide</div><div class="ititle">${esc(m.display)}</div></div></div>
      <div class="ibody">
      ${layer(1, 'Known model', m.id, kv('Configured file', m.path || 'no path recorded') + kv('File size', m.fileBytes ? 'lower bound ≥ ' + M.gibText(m.fileBytes) + ' (not runtime memory)' : 'unknown') + (m.sha256 ? `<div class="kv"><span>SHA-256</span><span>${esc(m.sha256.slice(0, 12))}… <button type="button" class="linkish" data-copy="${esc(m.sha256)}" data-copy-model="${esc(m.id)}" aria-label="Copy full SHA-256 ${esc(m.sha256)}">copy</button></span></div><div class="kv"><span>Full SHA-256</span><code class="hash" tabindex="0">${esc(m.sha256)}</code></div>` : kv('SHA-256', 'unknown')) + kv('Quant', m.quantization) + kv('Catalog status', m.catalogStatus) + kv('Ownership', 'not proven by any current API', false), true)}
      ${layer(2, 'Where it is known', m.sources.length + ' sources', kv('Listed by', m.sources.join(', ')) + kv('Path host', m.path ? 'not stated by catalog (configured path, not file-verified)' : '—', false), true)}
      ${layer(3, 'Runtime', m.runtime ? m.runtime.name : 'UNKNOWN', kv('Basis', m.runtime ? m.runtime.basis : '—', false), true)}
      ${layer(4, 'Known / proven configs', m.knownGood === true ? 'known_good (configured)' : m.knownGood === false ? 'not known good' : 'not recorded', kv('known_good', m.knownGood === null ? 'not recorded' : String(m.knownGood)) + kv('Per-node proof', 'NOT AVAILABLE from current APIs', false), true)}
      ${layer(5, 'Fit preview per node', 'evidence only · never an admission', rows, true)}
      </div>
      ${scope(`Scope <i>·</i> this model <b>${esc(m.id)}</b> <i>›</i> on <b class="pick">no machine chosen</b>`, `Fit is evidence only; a Shelf ghost never implies admission. Switching and qualification stay in Model Lab and machine details. ${NO_ACTION}`)}`;
  }

  function inspFinding(view, f) {
    const tone = f.severity === 'HIGH' ? 'red' : f.severity === 'WARNING' ? 'amber' : 'off';
    return `<div class="ih"><div style="flex:1"><div class="silk">Doctor finding · ${esc(f.owner)} · ${esc(f.anchor.part)}</div><div class="ititle">${esc(f.title)}</div></div><span class="sticker t-${tone}">${esc(f.severity)}</span></div>
      <div class="ibody">
      ${layer(1, 'Observed', f.code, f.facts.map(x => kv('fact', x, false)).join(''), true)}
      ${layer(2, 'Why it matters', '', `<p>${esc(f.why)}</p>`, true)}
      ${layer(3, 'Next check', '', `<p>${esc(f.recommendation)}</p>`, true)}
      ${layer(4, 'Remediation', f.remediation || 'MANUAL_ACTION_REQUIRED', kv('Class', f.remediation || 'MANUAL_ACTION_REQUIRED') + (f.remediationId ? kv('Offered by Doctor', f.remediationId) : '') + kv('Where', 'Doctor dialog: preview, then explicit confirmation. Bay only opens it.', false), true)}
      ${layer(5, 'Report', view.doctor.overall || '—', kv('Read', view.doctor.asOf || 'unknown') + kv('Run', view.doctor.run ? view.doctor.run.state + (view.doctor.run.runId ? ' · ' + view.doctor.run.runId : '') : 'run status not read'), false)}
      </div>
      ${scope(`Scope <i>·</i> finding <b>${esc(f.code)}</b> <i>›</i> on <b>${esc(f.anchor.node)}</b> <i>›</i> part <b>${esc(f.anchor.part)}</b>`, NO_ACTION)}`;
  }

  function inspDoctor(view) {
    const d = view.doctor;
    const tone = d.state === 'AVAILABLE' ? (d.findings.some(f => f.severity === 'HIGH') ? 'red' : d.findings.some(f => f.severity === 'WARNING') ? 'amber' : 'off') : 'unknown';
    const findings = d.findings.map(f => `<button type="button" class="linkish"${sel('finding', f.id)}>${esc(f.severity)} · ${esc(f.owner)} · ${esc(f.title)}</button>`).join('');
    const checks = d.checks.map(c => kv(c.owner + ' · ' + c.state, c.detail + (c.observedAt ? ' · ' + c.observedAt : ''), false)).join('');
    const run = d.run;
    return `<div class="ih"><div style="flex:1"><div class="silk">Doctor · observation only</div><div class="ititle">${esc(d.state === 'AVAILABLE' ? (d.overall || 'REPORT') : 'DOCTOR ' + d.state)}</div></div><span class="sticker t-${tone}">${esc(d.state)}</span></div>
      <div class="ibody">
      ${layer(1, 'Report availability', d.state, kv('State', d.state) + kv('Read', d.asOf || 'no report time') + (d.why ? kv('Why', d.why, false) : '') + (d.validator ? kv('Validated by', d.validator) : '') + (d.basis ? kv('Basis', d.basis, false) : ''), true)}
      ${layer(2, 'All findings', d.state === 'AVAILABLE' ? d.findings.length + ' findings' : 'unknown, not zero', d.state === 'AVAILABLE' ? (findings || '<p>No rules found an anomaly. The evidence has limits; see coverage.</p>') : '<p>Findings are UNKNOWN because the report is ' + esc(d.state) + '.</p>', true)}
      ${layer(3, 'Coverage', d.state === 'AVAILABLE' ? d.checks.length + ' recorded checks' : 'unknown', checks || '<p>No coverage checks in this report.</p>', false)}
      ${layer(4, 'Checkup run', run ? run.state : 'not read', run ? kv('State', run.state) + kv('Run id', run.runId) + kv('Started', run.startedAt) + kv('Completed', run.completedAt) + (run.errorCode ? kv('Error', run.errorCode) : '') + kv('Last good report', run.latestReportRunId || 'none') : '<p>Run status not read by this view.</p>', false)}
      </div>${scope('Scope <i>·</i> <b>Doctor</b>', 'Checkup, preview, confirm and repair stay in the Doctor dialog. ' + NO_ACTION)}`;
  }

  function inspLink(view, l, n) {
    const tone = l.energy === 'confirmed' ? 'blue' : l.state === 'answering' ? 'off' : (l.state === 'unknown' || l.state === 'stale') ? 'unknown' : l.state === 'slack' ? 'off' : 'red';
    const claim = l.state === 'stale' ? 'The last observation is older than 30 s. Values shown are last known, not current.' : l.state === 'unknown' ? 'DOWN is not claimed. A snapshot without a trusted observation is UNKNOWN.' : l.state === 'slack' ? 'Optional node; not counted as a fault.' : 'Nothing beyond the probe result is inferred.';
    const energy = l.energy === 'confirmed' ? 'Confirmed participation: ' + l.evidence.join(' · ') + (l.pulse ? ' · live event observed' : ' · no live event, no pulse')
      : l.energy === 'planned' ? 'Planned only: ' + l.evidence.join(' · ') + '. Not drawn as energy until evidence confirms it.'
      : l.withdrawn ? 'Energy withdrawn: ' + l.withdrawn + '. Newer negative evidence wins over retained positive state.'
      : l.plannedButUntrusted ? 'The task names this machine, but its state is not trusted, so the conduit stays dark.' : 'Potential connection. Eligibility is never drawn as energy.';
    return `<div class="ih"><div style="flex:1"><div class="silk">Conduit</div><div class="ititle">${esc(l.from)} → ${esc(l.to)}</div></div><span class="sticker t-${tone}">${esc((l.energy === 'potential' ? l.state : l.energy).toUpperCase())}</span></div>
      <div class="ibody">
      ${layer(1, 'Energy', l.energy, `<p>${esc(energy)}</p>`, true)}
      ${layer(2, 'Reading', n.reach.word, kv('Probe', n.reach.raw || 'none') + kv('Observed', (n.reach.observedAt || 'no timestamp') + ' · ' + n.reach.freshness) + kv('Latency', n.reach.latencyMs !== null ? n.reach.latencyMs + ' ms' : 'not measured'), true)}
      ${layer(3, 'Not claimed', '', `<p>${esc(claim)}</p>`, true)}
      ${layer(4, 'Doctor', l.findings.length + ' findings', l.findings.map(f => `<button type="button" class="linkish"${sel('finding', f.id)}>${esc(f.title)}</button>`).join(''), false)}
      </div>${scope(`Scope <i>·</i> link <b>${esc(l.from)} → ${esc(l.to)}</b>`, NO_ACTION)}`;
  }

  /* Superbrain terminal result parity (R0.3). Everything below comes from job.fabric/job.result. */
  function fabricParity(r) {
    const res = r.result;
    if (r.running) {
      const plan = r.planned.length ? r.planned.map(s => s.letter + ' · ' + s.node + ' · ' + s.role.toLowerCase()).join(' → ') : 'route not reported';
      return kv('PLANNED ROUTE', plan) + kv('Live stage', 'LIVE STAGE NOT REPORTED · the backend exposes no per-stage progress and no critic verdict while running', false)
        + (r.streamText ? kv('Partial text', r.streamText.slice(0, 160) + (r.streamText.length > 160 ? '…' : ''), false) : '');
    }
    if (!res) return kv('Result', r.error ? 'no Fabric record · ' + RED(r.error) : 'no Fabric record on this job', false);
    const stages = res.stages.map(s => kv(s.letter + ' · ' + s.role, (s.node || 'no machine') + ' · ' + s.outcome.toLowerCase() + (s.skippedReason ? ' · ' + s.skippedReason : '') + (s.model ? ' · ' + s.model : ''))).join('');
    return stages
      + kv('Revision', res.revision || 'not part of this template')
      + kv('Committed', res.commit ? res.commit.letter + ' · ' + (res.commit.node || 'machine not recorded') + (res.commit.partial ? ' · PARTIAL' : '') : 'nothing committed')
      + kv('Commit basis', res.commit ? res.commit.basis + (res.commit.basisText ? ' · ' + res.commit.basisText : '') : '—', false)
      + kv('Terminal state', (res.state || r.state) + (res.terminalCode ? ' · ' + res.terminalCode : ''))
      + (res.rejection || r.error ? kv('Refusal / error', RED([res.rejection, r.error].filter(Boolean).join(' · '))) : '')
      + kv('Warnings', res.warnings.length ? RED(res.warnings.join(', ')) : 'none')
      + kv('Partial', res.partial ? 'yes · retained text is not a completed answer' : 'no')
      + kv('Lifecycle actions', res.lifecycleActions === null ? 'not reported' : String(res.lifecycleActions))
      ;
  }
  function fabricProve(r) {
    const res = r.result;
    if (!res) return '<p>No terminal record yet.</p>';
    const atts = res.stages.flatMap(s => s.attempts.map(a => kv(s.letter + ' · ' + (a.attemptId || 'no id'), [a.dispatch, a.outcome, a.node, a.model, a.footprint.length ? 'footprint ' + a.footprint.join('+') : null].filter(Boolean).join(' · ')))).join('');
    return kv('Authority', res.deep.authority) + kv('Budget artifact', res.deep.budgetArtifact) + kv('Offers seen', res.deep.offersSeen)
      + kv('Labels', res.deep.labels ? Object.entries(res.deep.labels).map(([k, v]) => k + '=' + v).join(' · ') : '—')
      + kv('Schema', [res.schema, res.deep.version, res.deep.caller].filter(Boolean).join(' · ')) + atts;
  }
  function inspFabric(view) {
    const r = view.fabric.active || view.fabric.last || view.fabric.history;
    if (!r) return `<div class="ih"><div><div class="silk">Superbrain Fabric</div><div class="ititle">NO RUN OBSERVED</div></div></div><div class="ibody"><p class="note">No Superbrain job is held by this console.</p></div>${scope('Scope <i>·</i> <b>Superbrain Fabric</b>', NO_ACTION)}`;
    const last = view.fabric.active && view.fabric.last ? layer(6, 'Previous run', view.fabric.last.state, fabricParity(view.fabric.last), false) : '';
    return `<div class="ih"><img class="portrait" src="${esc(ASSET.art)}${esc(view.art.superbrain)}-48.png" srcset="${esc(ASSET.art)}${esc(view.art.superbrain)}-48.png 1x, ${esc(ASSET.art)}${esc(view.art.superbrain)}-96.png 2x" width="40" height="40" alt="" aria-hidden="true"><div style="flex:1"><div class="silk">Superbrain Fabric · ${esc(r.template)}${r.historical ? ' · read from run history, not current' : ''}</div><div class="ititle">${r.historical ? 'PREVIOUS COMPLETED RUN · ' + esc(r.state) : r.running ? 'IN FLIGHT · PLANNED ROUTE' : esc(r.state)}</div></div>${r.historical ? '<span class="sticker t-off">HISTORICAL</span>' : ''}</div>
      <div class="ibody">
      ${layer(1, 'Request', r.jobId, kv('Prompt', r.prompt, false) + kv('Created', r.created) + kv('Elapsed', r.elapsedMs !== null ? (r.elapsedMs / 1000).toFixed(1) + ' s' : 'not reported') + kv('Route note', r.routeNote || 'none', false), true)}
      ${layer(2, r.running ? 'Planned route' : 'Stages and outcome', r.running ? 'live stage not reported' : (r.result && r.result.commit ? 'committed ' + r.result.commit.letter : r.state), fabricParity(r), true)}
      ${!r.running && r.answer ? layer(3, 'Final committed answer', r.answer.length + ' chars', `<div class="answerbox">${esc(r.answer)}</div>`, false) : ''}
      ${layer(4, 'What this is', 'cognition, not placement', `<p>Fabric is a sequence of separate calls to models already resident on each machine. It is not one model split across machines.</p>`, false)}
      ${layer(5, 'PROVE · details', 'authority · budget · offers · footprints · attempts', fabricProve(r), false)}
      ${last}
      </div>${scope(`Scope <i>·</i> <b>Superbrain Fabric run ${esc(r.jobId)}</b>`, `Asking Superbrain uses the production Superbrain console (also reachable from the Ask dock). ${NO_ACTION}`)}`;
  }

  function inspStudio(view, nodeId) {
    const s = view.studio;
    if (!s.mounted) return `<div class="ih"><div><div class="silk">Studio</div><div class="ititle">${esc(s.readState || 'UNKNOWN')}</div></div>${s.readState === 'UNAVAILABLE' || s.readState === 'UNREADABLE' ? '<span class="sticker t-unknown">UNKNOWN</span>' : ''}</div><div class="ibody"><p class="note">${esc(s.note)}</p></div>${scope('Scope <i>·</i> <b>Studio</b>', NO_ACTION)}`;
    const id = nodeId || (s.active[0] && s.active[0].node) || s.declared[0];
    const sn = s.nodes[id];
    const node = view.nodes.find(n => n.id === id);
    if (!sn) return `<div class="ih"><div><div class="silk">Studio</div><div class="ititle">${esc(id || '—')}</div></div></div><div class="ibody"><p class="note">This node declares no Studio service.</p></div>${scope('Scope <i>·</i> <b>Studio</b>', NO_ACTION)}`;
    const act = s.active.find(a => a.node === id) || null;
    /* R0.5a: superseded Studio evidence stays available here as explicitly historical fact. */
    const sup = (s.superseded || []).find(x => x.node === id) || null;
    const jobs = s.jobs.filter(j => j.node === id);
    const jobRows = jobs.slice(0, 5).map(j => kv(j.id.replace(/^studio-/, ''), `${j.mode} · ${j.state}${j.code ? ' · ' + j.failureText : ''}${j.sha256 ? ' · sha ' + j.sha256.slice(0, 10) + '…' : ''}`)).join('');
    const disp = act && act.job && act.job.displacement;
    const mode = act ? act.mode : 'image';
    const e = sn.modes[mode] || {};
    return `<div class="ih">${node ? portrait(node, 40) : ''}<div style="flex:1"><div class="silk">Studio on ${esc(id)}</div><div class="ititle">${act ? esc(act.mode.toUpperCase() + ' · ' + act.state) : sup ? 'PREVIOUS STUDIO ACTIVITY · SUPERSEDED' : sn.busyStale ? 'BUSY REPORT NOT CURRENT' : 'NO CURRENT JOB REPORTED'}</div></div></div>
      <div class="ibody">
      ${act ? layer(1, 'Job in flight', act.jobId, kv('Mode', act.mode) + kv('Progress', act.progress || 'not reported') + kv('Model', act.model) + kv('Provider', act.provider) + kv('Started', act.job && act.job.started), true) : ''}
      ${!act && sup ? layer(1, 'Previous Studio activity (superseded)', sup.jobId, kv('Last observed', sup.mode + ' · ' + sup.state) + kv('Superseded by', String(sup.supersededBy || '').toLowerCase()) + kv('Studio observation', sup.lastObservedAt || 'no timestamp') + kv('Negative observation', sup.supersededAt || 'no timestamp'), true) : ''}
      ${!act && sn.busyStale ? layer(1, 'Busy report not current', sn.busyStale.jobId, kv('Reported', sn.busyStale.mode + ' · ' + sn.busyStale.state) + kv('Freshness', sn.busyStale.freshness + ' · not shown as active'), true) : ''}
      ${layer(2, 'Modes on this node', ['image', 'video'].map(m => m + ' ' + sn.modes[m].state + (sup ? ' · superseded' : '')).join(' · '), ['image', 'video'].map(m => kv(m, sn.modes[m].state + (sup ? ' · superseded (last observed)' : '') + (sn.modes[m].text ? ' · ' + sn.modes[m].text : ''))).join(''), true)}
      ${layer(3, 'GPU and production LLM', sn.gpu || 'GPU not reported', kv('GPU', sn.gpu) + kv('VRAM', sn.vramTotalBytes ? M.gibText(sn.vramFreeBytes) + ' free of ' + M.gibText(sn.vramTotalBytes) : 'not reported') + kv('Production', sn.production ? (sn.production.ready ? (sn.production.modelId || 'unknown') + ' · READY' : sn.production.state) + (sn.production.code ? ' · ' + sn.production.codeText : '') : 'not reported') + (disp ? kv('This job', `${disp.modelId || 'production LLM'} stopped ${disp.stopped === true ? 'yes' : String(disp.stopped)} · restored ${disp.restored === true ? 'yes' : disp.restored === false ? 'NO' : 'pending'}`) : ''), true)}
      ${layer(4, 'Recent jobs', s.jobsRead === 'UNAVAILABLE' ? 'jobs unreadable' : s.jobErrors.some(e => e.node === id) ? 'jobs on ' + id + ' unreadable' : jobs.length + ' on ' + id,
        s.jobsRead === 'UNAVAILABLE' ? `<p>Jobs list unavailable: ${esc(s.jobsError)}. Unknown, not zero.</p>`
        : s.jobsRead === 'NOT READ' ? '<p>Jobs list not read yet.</p>'
        : s.jobErrors.filter(e => e.node === id).map(e => `<p>Jobs on ${esc(e.node)} unreadable: ${esc(e.code)}${e.http ? ' (HTTP ' + esc(e.http) + ')' : ''}. Unknown, not zero.</p>`).join('') + (jobRows || (s.jobErrors.some(e => e.node === id) ? '' : '<p>No jobs reported.</p>')), false)}
      ${layer(5, 'Derivation', s.derive, kv('Status', 'StudioProductStatusV1') + kv('Jobs', 'StudioProductJobsV1'), false)}
      </div>${scope(`Scope <i>·</i> this mode <b>${esc(mode)}</b> <i>›</i> on this machine <b>${esc(id)}</b> <i>›</i> using <b>${esc(e.provider || e.model || 'provider not reported')}</b>`, `GENERATE, displacement acknowledgement and recovery stay in the Studio sheet. ${NO_ACTION}`)}`;
  }

  function inspector(view, ui, opts) {
    const s = ui.sel || {};
    const node = id => view.nodes.find(n => n.id === id);
    let body;
    if (s.kind === 'node' && node(s.id)) body = inspNode(view, node(s.id), ui);
    else if (s.kind === 'deployment' && node(s.id)) body = inspDeployment(view, node(s.id));
    else if (s.kind === 'model' && view.shelf.models.find(m => m.id === s.id)) body = inspModel(view, view.shelf.models.find(m => m.id === s.id));
    else if (s.kind === 'finding' && view.doctor.findings.find(f => f.id === s.id)) body = inspFinding(view, view.doctor.findings.find(f => f.id === s.id));
    else if (s.kind === 'doctor') body = inspDoctor(view);
    else if (s.kind === 'link' && view.links.find(l => l.to === s.id)) body = inspLink(view, view.links.find(l => l.to === s.id), node(s.id));
    else if (s.kind === 'fabric' || s.kind === 'job') body = inspFabric(view);
    else if (s.kind === 'studio') body = inspStudio(view, s.id);
    else body = inspNone(view);
    /* Handoffs exist only when mounted inside the production page (bay-shell.js). Each one
       opens an EXISTING surface; none of them calls an API. */
    const hs = opts && Array.isArray(opts.handoffs) ? opts.handoffs : [];
    const classic = opts && Array.isArray(opts.classic) ? opts.classic : [];
    const hand = hs.length ? `<div class="handoff"><span class="silk">Act in the existing surface</span>${hs.map((h, i) => `<button type="button" class="hbtn" data-handoff="${i}">${esc(h.label)} ↗</button>`).join('')}</div>` : '';
    const cl = classic.length ? `<details class="classicnav" data-key="classicnav"><summary><span class="silk">Open in Classic Console</span><span class="sum">${classic.length} owners</span></summary><div class="classiclist">${classic.map(c => `<button type="button" class="hbtn ghost" data-classic="${esc(c.key)}">${esc(c.label)}</button>`).join('')}</div></details>` : '';
    if (hs.length) body = body.split(NO_ACTION).join('Actions open in their existing surface below. Nothing here calls an API.');
    return `<div class="inspscroll" data-scroll="insp">${body}</div>${hand}${cl}`;
  }

  /* ---------------------------------------------------------- toolbar */
  function doctorChip(view) {
    const d = view.doctor;
    const text = d.state === 'AVAILABLE' ? `DOCTOR · ${d.overall || '—'} · ${d.findings.length}` : `DOCTOR · ${d.state}`;
    const tone = d.state !== 'AVAILABLE' ? 'unknown' : d.findings.some(f => f.severity === 'HIGH') ? 'red' : d.findings.some(f => f.severity === 'WARNING') ? 'amber' : 'dark';
    return `<button type="button" class="tbtn dchip t-${tone}"${sel('doctor')} title="Doctor report: ${esc(d.state)}${d.why ? ' · ' + esc(d.why) : ''}">${esc(text)}</button>`;
  }
  /* AI Nation Labs entrance: one quiet toolbar link to the capability workspaces (Model Forge, RE Lab,
     Nation Scout, War Room). Navigation only — no state, no action, nothing read from the fleet. */
  function labsEntry() {
    return `<a class="tbtn labsbtn" href="${esc(ASSET.labs)}index.html" title="AI Nation Labs — Model Forge, RE Lab, Nation Scout, War Room. Capability workspaces: each reads its module through the Control Center (MODULE API) and shows its data class; fixtures only when chosen."><svg class="labsglyph" viewBox="0 0 12 12" aria-hidden="true"><rect x="0.5" y="0.5" width="4.5" height="4.5"/><rect x="7" y="0.5" width="4.5" height="4.5"/><rect x="0.5" y="7" width="4.5" height="4.5"/><rect x="7" y="7" width="4.5" height="4.5"/></svg>Labs</a>`;
  }
  /* Product entrances (Replicant, Studio): navigation only, in the same quiet toolbar language as Labs.
     Replicant opens its own page: local review of a fixture or an imported snapshot, usable without
     Gaiia. Studio opens the existing Studio sheet through the Bay's own Studio handoff, and only when
     that owner is on this page and the Studio read says the route exists in this build. The state word
     is derived from the Bay's existing Studio read; nothing is fetched or sent here. */
  function studioEntryState(st) {
    if (!st || st.readState === 'NOT READ' || st.readState === 'NOT IN THIS BUILD') return null;
    if (!st.mounted) return { word: 'UNAVAILABLE', tone: 'unknown', why: st.note || 'Studio status could not be read' };
    if (st.active && st.active.length) return { word: 'BUSY', tone: 'blue', why: 'a Studio job is running' };
    const states = Object.values(st.nodes || {}).flatMap(n => Object.values(n.modes || {}).map(m => m.state));
    if (states.some(s => s === 'READY' || s === 'AVAILABLE')) return { word: 'AVAILABLE', tone: 'dark', why: 'at least one Studio mode reports ready' };
    if (states.some(s => s === 'STARTING')) return { word: 'STARTING', tone: 'blue', why: 'a Studio mode is starting' };
    return { word: 'UNAVAILABLE', tone: 'amber', why: 'no Studio mode is available right now' };
  }
  function productEntries(view, opts) {
    const rp = `<a class="tbtn prodbtn" data-product="replicant" href="${esc(ASSET.labs)}replicant.html" title="Replicant \u2014 Service Change Auditor. Reviews service changes locally from a fixture or an imported snapshot; Gaiia is not connected.">Replicant<span class="pstate">LOCAL</span></a>`;
    const s = opts && opts.mounted && opts.studioEntry ? studioEntryState(view.studio) : null;
    const st = s ? `<button type="button" class="tbtn prodbtn t-${esc(s.tone)}" data-product="studio" title="Studio \u2014 local image and short-video jobs on a lab GPU. Status: ${esc(s.word)} \u00b7 ${esc(s.why)}.">Studio<span class="pstate">${esc(s.word)}</span></button>` : '';
    /* Models (Fleet Model Selection R1): mounted, the shell opens the Bay's Models drawer for the selected
       machine; the href stays the classic page (fallback, new tab, standalone prototype). */
    const ms = opts && opts.modelsState;
    const mword = ms && ms.switching ? 'SWITCHING' : ms && ms.outcome === 'FAILED' ? 'FAILED' : ms && ms.outcome === 'UNVERIFIED' ? 'CHECK' : 'REINS';
    const mtone = mword === 'SWITCHING' ? ' t-blue' : mword === 'FAILED' ? ' t-red' : mword === 'CHECK' ? ' t-amber' : '';
    const ub = '<a class="tbtn prodbtn" data-product="ultrabrain" href="/ultrabrain/index.html" title="UltraBrain — single-model research, planning and evidence. No execution controls.">UltraBrain<span class="pstate">RESEARCH</span></a>';
    return rp + st + `<a class="tbtn prodbtn${mtone}${ms && ms.open ? ' on' : ''}" href="/equipment-bay/model-selection.html" data-models-open="1"${ms ? ` aria-expanded="${!!ms.open}" aria-controls="eb-models"` : ''} title="Models \u2014 observed and selected model per machine, approved profiles, REINS-verified switching">Models<span class="pstate">${mword}</span></a>` + `<a class="tbtn prodbtn" href="/compute/index.html" title="X1 compute: status, experiment pause and restore">Compute<span class="pstate">X1</span></a>` + ub;
  }
  /* R2: automatic refresh status + manual fallback. Only the shell knows when its reads succeeded. */
  function refreshChip(opts) {
    const r = opts && opts.refresh;
    if (!r) return '';
    const t = r.at ? new Date(r.at).toISOString().slice(11, 19) : null;
    const word = r.state === 'failed' ? 'UPDATE FAILED · showing last known' : r.state === 'paused' ? 'updates paused (tab hidden)' : r.state === 'stale' ? 'updates delayed' : 'auto ' + Math.round((r.every || 5000) / 1000) + ' s';
    return `<span class="obs trefresh t-${esc(r.state || 'live')}" role="status" title="Machine and REINS status are re-read automatically while this page is open. Reads only: nothing is started, stopped or switched.">${t ? 'updated ' + esc(t) + ' · ' : ''}${esc(word)}</span><button type="button" class="tbtn refreshbtn" data-ui="refresh"${r.inflight ? ' aria-busy="true"' : ''} title="Re-read machine and REINS status now (read-only)">Refresh</button>`;
  }
  function toolbar(view, ui, fixtures, opts) {
    const mounted = !!(opts && opts.mounted);
    const fx = (fixtures || []).map(f => `<button type="button" class="tbtn fx${ui.fixture === f.id ? ' on' : ''}" data-ui="fixture" data-val="${esc(f.id)}" title="${esc(f.title)}" aria-pressed="${ui.fixture === f.id}">${esc(f.id)}</button>`).join('');
    const v = ['bay', 'shelf', 'log'].map((k, i) => `<button type="button" role="tab" class="tbtn${(ui.view || 'bay') === k ? ' on' : ''}" data-ui="view" data-val="${k}" aria-selected="${(ui.view || 'bay') === k}" title="${k[0].toUpperCase() + k.slice(1)} (${'BSL'[i]})">${k[0].toUpperCase() + k.slice(1)}</button>`).join('');
    const noFleet = view.fleet && view.fleet.evidence === 'NONE';
    const fleet = noFleet ? 'UNKNOWN · NO CURRENT FLEET EVIDENCE' : view.fleet && view.fleet.readError ? 'FLEET READ FAILED · showing last known · ' + view.fleet.readError : `newest observation ${view.asOf ? view.asOf.slice(11, 19) : 'none'} · ${view.source}`;
    return `<div class="toolbar" role="toolbar" aria-label="Equipment Bay">${mounted ? '' : `<img class="crest" src="${esc(ASSET.brand)}app-64.png" srcset="${esc(ASSET.brand)}app-64.png 1x, ${esc(ASSET.brand)}app-128.png 2x" width="26" height="26" alt="AI Nation crest"><span class="fleetname">AI NATION</span>`}${mounted ? `<a class="proto navhome" href="/?shell=bay" data-nav="home" aria-current="page" title="Equipment Bay home: all machines, nothing selected">EQUIPMENT BAY</a>` : '<span class="proto">PROTOTYPE · READ-ONLY</span>'}<span class="tsep"></span><span class="tabs" role="tablist" aria-label="Bay view">${v}</span><span class="tsep"></span>${labsEntry()}${productEntries(view, opts)}<span class="tsep"></span>${doctorChip(view)}<span class="obs tfleet${noFleet || (view.fleet && view.fleet.readError) ? ' t-unknown' : ''}">${esc(fleet)}</span><span class="tflex"></span>${refreshChip(opts)}${fx ? `<span class="silk">Fixture</span>${fx}` : ''}${mounted ? `<button type="button" class="tbtn classicbtn" data-classic="console" title="Open the Classic Console. Your saved interface is not changed.">Classic Console ↗</button><button type="button" class="tbtn" data-ui="insp" aria-controls="eb-insp" title="Show or hide the inspector">Inspector</button>` : ''}</div>`;
  }

  /* ---------------------------------------------------------- Ask AI Nation dock (R0.3)
     The composer is built ONCE by the shell (dockComposer) and never re-rendered, so focus,
     caret and IME state survive every update. Only modes, status and thread are patched. */
  function dockComposer(opts) {
    const o = opts || {};
    return `<div class="dockbar" role="group" aria-label="Ask AI Nation">
      <button type="button" class="dockexp" data-dock="toggle" aria-expanded="false" aria-controls="eb-thread" title="Show or hide the conversation">▴</button>
      <span class="docktitle">ASK AI NATION</span>
      <span class="docktarget" role="radiogroup" aria-label="Send to">
        <button type="button" role="radio" class="dtgt on" data-dock="target" data-val="task" aria-checked="true">AI Nation</button>
        <button type="button" role="radio" class="dtgt" data-dock="target" data-val="superbrain" aria-checked="false">Superbrain</button>
      </span>
      <span class="dockmodes" role="radiogroup" aria-label="Strategy" data-dock-region="modes"></span>
      <label class="sr" for="eb-ask">Your request to AI Nation</label>
      <textarea id="eb-ask" class="dockinput" rows="1" placeholder="${esc(o.placeholder || 'Ask anything…  Ctrl+Enter transmits')}"${o.disabled ? ' disabled' : ''}></textarea>
      <button type="button" class="dockbtn ghost" data-dock="new" title="Start a new conversation (production New conversation)">New</button>
      <button type="button" class="dockbtn primary" data-dock="send"${o.disabled ? ' disabled' : ''}>TRANSMIT ▸</button>
      <span class="dockstatus" data-dock-region="status" role="status" aria-live="polite"></span>
    </div>
    <div class="dockthread" id="eb-thread" data-dock-region="thread" data-scroll="thread" hidden></div>`;
  }
  function dockModes(av) {
    if (av.target === 'superbrain') return `<span class="silk">Fabric · REFINE</span>`;
    if (!av.modes.length) return '<span class="silk">modes not loaded</span>';
    return av.modes.map(m => `<button type="button" role="radio" class="dmode${m.on ? ' on' : ''}${m.wired ? '' : ' unwired'}" data-dock="mode" data-val="${esc(m.id)}" aria-checked="${m.on}">${esc(m.label)}${m.wired ? '' : ' · not wired'}</button>`).join('');
  }
  function provenanceTask(e) {
    if (!e.provenance || !e.provenance.length) return '';
    return `<details class="prov" data-key="prov-${esc(e.id)}"><summary>HOW THIS ANSWER WAS MADE</summary><div class="provbody">${e.provenance.map(p => kv(p.k, p.v, false)).join('')}${e.runId ? kv('Run', e.runId) : ''}${e.id && e.kind === 'task' ? `<button type="button" class="linkish" data-classic="job" data-job="${esc(e.id)}">Details in Classic Console ↗</button>` : ''}</div></details>`;
  }
  function provenanceSuperbrain(e) {
    const r = e.run;
    if (!r) return '';
    let lines;
    if (r.running) lines = (r.planned.length ? r.planned.map(s => `<div class="pstage planned"><b>${esc(s.letter)}</b> · ${esc(s.node)} · ${esc(s.role.toLowerCase())}</div>`).join('') : '<div class="pstage">route not reported</div>') + `<div class="pnote">PLANNED ROUTE · LIVE STAGE NOT REPORTED</div>`;
    else if (r.result) {
      const res = r.result;
      lines = res.stages.map(s => `<div class="pstage${s.outcome === 'SKIPPED' ? ' skipped' : ''}"><b>${esc(s.letter)}</b> · ${esc(s.node || '—')} · ${esc(s.role.toLowerCase())}${s.outcome === 'SKIPPED' ? ' · skipped' + (s.skippedReason ? ' (' + esc(s.skippedReason) + ')' : '') : s.outcome !== 'COMPLETED' ? ' · ' + esc(s.outcome.toLowerCase()) : ''}</div>`).join('')
        + `<div class="pnote">${res.commit ? 'committed ' + esc(res.commit.letter) + (res.commit.basisText ? ' · ' + esc(res.commit.basisText) : '') : 'nothing committed'}${res.warnings.length ? ' · warnings ' + esc(RED(res.warnings.join(', '))) : ''}${res.lifecycleActions !== null ? ' · lifecycle actions ' + esc(String(res.lifecycleActions)) : ''}</div>`;
    } else lines = `<div class="pnote">${esc(RED(r.error || 'no Fabric record'))}</div>`;
    return `<details class="prov" data-key="prov-${esc(e.id)}"><summary>HOW THIS ANSWER WAS MADE</summary><div class="provbody">${lines}<button type="button" class="linkish"${sel('fabric')}>PROVE · details in the inspector</button></div></details>`;
  }
  function dockEntry(e) {
    const who = e.kind === 'superbrain' ? 'SUPERBRAIN' : 'AI NATION';
    const status = e.streaming ? (e.text ? 'answering…' : e.kind === 'superbrain' ? 'planned route · live stage not reported' : 'selecting a suitable warm model…')
      : e.state === 'FAILED' ? 'failed' : e.partial ? 'partial · not a completed answer' : '';
    const warn = (e.warnings || []).map(w => `<div class="dwarn">${esc(RED(w))}</div>`).join('');
    const err = e.error ? `<div class="derr">${esc(RED(e.error))}</div>` : '';
    return `<article class="turn" data-turn="${esc(e.kind + ':' + e.id)}">
      <div class="you"><span class="who">YOU</span><p>${esc(e.you)}</p></div>
      <div class="ai${e.partial ? ' partial' : ''}${e.state === 'FAILED' ? ' failed' : ''}"><span class="who">${who}</span>${status ? `<span class="dstate">${esc(status)}</span>` : ''}${warn}${err}${e.text ? `<p class="atext">${esc(e.text)}</p>` : ''}${e.kind === 'superbrain' ? provenanceSuperbrain(e) : provenanceTask(e)}</div>
    </article>`;
  }
  function dockThread(av) {
    const items = av.thread.map(dockEntry).join('') + (av.superbrain ? dockEntry(av.superbrain) : '');
    const note = av.conversationState === 'UNAVAILABLE' ? 'history unavailable · ' + RED(av.conversationError || '')
      : av.conversationState === 'NOT LOADED' ? 'history not loaded yet' : 'one conversation, shared with the Classic Console';
    const head = `<div class="threadhead"><span class="silk">${av.conversationId ? 'Conversation ' + esc(av.conversationId.slice(0, 8)) + '…' : 'New conversation'}</span><span class="obs">${esc(note)}</span></div>`;
    const refusal = av.submitError ? `<div class="derr">Not sent: ${esc(RED(av.submitError))}</div>` : '';
    const sbfb = av.superbrainFeedback ? `<div class="derr">${esc(RED(av.superbrainFeedback))}</div>` : '';
    return head + (items || '<p class="tempty">Ask AI Nation something. The fleet stays in view while it answers.</p>') + refusal + sbfb;
  }
  function dockStatus(av) {
    if (av.target === 'superbrain') return av.superbrainAskable ? (av.sbBusy ? 'Superbrain working · live stage not reported' : 'Superbrain ready') : 'Superbrain not askable now';
    const last = av.thread[av.thread.length - 1];
    if (av.busy) return 'answering…';
    if (av.submitError) return 'not sent';
    if (!av.modeWired) return 'mode not wired';
    return last ? (last.state === 'COMPLETE' ? 'last answer complete' : last.state === 'FAILED' ? 'last request failed' : String(last.state || '').toLowerCase()) : 'ready';
  }

  /* ---------------------------------------------------------- regions + app */
  function lowerStrip(view, ui) { return ui.view === 'shelf' ? shelfStrip(view, ui) : logStrip(view, ui, ui.view === 'log'); }
  function renderRegions(view, ui, fixtures, opts) {
    CONTROLS.live = !!(opts && opts.mounted && opts.controls);
    ui = ui || {};
    return {
      toolbar: toolbar(view, ui, fixtures, opts),
      channel: channel(view, ui),
      fabrail: fabricRail(view, ui),
      bay: view.nodes.length ? view.nodes.map(n => plate(n, ui, view)).join('') : `<div class="nofleet"><b>UNKNOWN · NO CURRENT FLEET EVIDENCE</b><span>${esc(view.fleet ? view.fleet.why : '')}</span></div>`,
      lower: lowerStrip(view, ui),
      inspector: inspector(view, ui, opts),
    };
  }
  /* Skeleton: built once; each data-region is patched independently. The dock composer is
     static (data-region-static) and is never replaced after it is built. */
  function skeleton(opts) {
    return `<div class="tbwrap" data-region="toolbar"></div>
      <div class="wbody">
        <div class="bstage"><div class="stagescroll" data-scroll="stage"><div data-region="channel"></div><div data-region="fabrail"></div><div class="bay" data-region="bay"></div></div><div data-region="lower" class="lowerwrap"></div>${opts && opts.dock ? `<div class="dock" data-region-static="dock">${dockComposer(opts.dock)}</div>` : ''}</div>
        <aside class="insp" id="eb-insp" aria-label="Inspector" data-region="inspector"></aside>${opts && opts.models ? `
        <aside class="mdrw" id="eb-models" aria-label="Models" aria-labelledby="eb-models-title" data-region-static="models" hidden></aside>` : ''}
      </div>`;
  }
  function renderApp(view, ui, fixtures, opts) {
    const r = renderRegions(view, ui, fixtures, opts);
    let html = skeleton(opts);
    Object.entries(r).forEach(([k, v]) => { html = html.replace(`data-region="${k}"></`, () => `data-region="${k}">${v}</`); });
    return html;
  }

  return { setStageWidth, plateWidths, opDeck, refreshChip, faceText, CONTROLS, renderApp, renderRegions, skeleton, plate, channel, fabricRail, inspector, shelfStrip, logStrip, toolbar, labsEntry, productEntries, studioEntryState, dockComposer, dockModes, dockThread, dockStatus, dockEntry, esc, GLYPH, NO_ACTION, setAssets, ASSET, ANTLER_L, ANTLER_R, reinsGlyph };
});
