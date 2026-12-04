/* AI NATION — Equipment Bay · Fleet Model Selection drawer (R1).
 *
 * A right-side contextual drawer inside the Bay. It replaces navigating away to the classic
 * model-selection page; that page stays reachable as Advanced / Fallback.
 *
 * Authority: NONE of its own. Every eligibility decision, the request path and the post-switch
 * verification are imported unchanged from model-selection.js (the reviewed classic page):
 *   selectable / nodeSupportsSwitching / switchCurrentlyEligible   eligibility (REINS document)
 *   newRequestId                                                  request id
 *   modelSelectionRequest                                          GET status · POST the existing switch
 *   verifySwitch                                                   post-switch identity verification
 * Rules held here:
 *   - a Choose control exists only for a row selectable() accepts on the current, fresh document;
 *   - a switch needs an explicit confirmation, and the confirmation re-checks freshness, generation
 *     and selectable() against the newest read before sending;
 *   - the switch POST is sent at most once per confirmation and is never retried;
 *   - while it is in flight the drawer only READS (GET) to report REINS's own transition progress;
 *   - nothing shown is invented: absent facts read "not reported" / "not verified".
 */
import {
  newRequestId, nodeSupportsSwitching, switchCurrentlyEligible, selectable,
  modelSelectionRequest, verifySwitch,
} from './model-selection.js?v=bay-r2-fms-r1-ultrabrain-20261016';

export const CLASSIC_HREF = '/equipment-bay/model-selection.html';
export const READ_EVERY_MS = 10000;      // status re-read while the drawer is open and idle
export const PROGRESS_EVERY_MS = 4000;   // GET-only progress reads while the switch request is in flight
export const STALE_MS = 15000;           // same freshness rule as the classic page
export const SELECT_LIMIT_S = 245;       // the classic request timeout, shown to the operator

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const rowKey = r => `${r.profile_id}@${r.profile_revision}`;
const allRows = doc => [...(doc?.profiles || []), ...(doc?.unavailable || [])];
const ctxText = c => (Number.isInteger(c) ? `${c.toLocaleString('en-US')} tokens` : 'context not reported');
const clock = t => new Date(t).toTimeString().slice(0, 8);
const human = code => String(code || '').replace(/_/g, ' ').toLowerCase();
/* Request errors arrive as the JSON the Control Center returned ({"detail":{"code":…}}, possibly nested).
   Show the REINS code (and phase) when there is one; otherwise the text as received. */
export function errorText(message) {
  const raw = String(message ?? '');
  try {
    let d = JSON.parse(raw);
    for (let i = 0; i < 3 && d && typeof d === 'object' && !d.code && d.detail !== undefined; i++) d = d.detail;
    if (d && typeof d === 'object' && typeof d.code === 'string') return d.code + (typeof d.phase === 'string' ? ` (phase ${d.phase})` : '');
    if (typeof d === 'string') return d;
  } catch (_) { /* not JSON: keep as received */ }
  return raw;
}

/* ------------------------------------------------------------------ derive (pure) */
const UNAVAILABLE_WORD = { DISABLED: 'Disabled', MISSING: 'File missing', UNKNOWN: 'Not established', QUALIFIED: 'Qualified · not switchable here' };

/* One row's presentation class. Eligibility comes only from selectable(). */
export function classifyRow(doc, row) {
  const experimental = row.qualification_state === 'EXPERIMENTAL';
  const running = row.current === true && doc?.observed?.owned === true;
  const desired = row.selected === true;
  let kind, why = row.reason || null;
  if (selectable(doc, row)) kind = 'SELECTABLE';
  else if (row.availability === 'SELECTABLE') {
    kind = 'HELD';
    why = !nodeSupportsSwitching(doc) ? (doc?.actions?.select?.reason || 'STATUS_ONLY_MACHINE')
      : !switchCurrentlyEligible(doc) ? (doc?.actions?.select?.reason || 'SWITCHING_NOT_ALLOWED_NOW')
      : 'PROFILE_IDENTITY_NOT_ACCEPTED';
  } else if (row.availability === 'CATALOG-ONLY') kind = 'CATALOG';
  else kind = 'UNAVAILABLE';
  return { kind, experimental, running, desired, why };
}

export function deriveDrawer(doc) {
  const o = doc.observed || {};
  const rows = allRows(doc).map(r => ({ row: r, key: rowKey(r), ...classifyRow(doc, r) }));
  const sel = doc.selected_profile || null;
  const desiredRow = sel ? rows.find(x => x.row.profile_id === sel.profile_id && x.row.profile_revision === sel.profile_revision) || null : null;
  const runningRow = rows.find(x => x.running) || null;
  const models = (o.model_ids || []).join(', ');
  const engine = {
    word: o.state || 'UNKNOWN',
    health: o.healthy === true ? 'healthy' : o.healthy === false ? 'not healthy' : 'health unknown',
    models: models || (o.healthy === false ? 'No model loaded' : 'Identity unknown'),
    detail: [o.backend, o.pid != null ? 'PID ' + o.pid : null].filter(Boolean).join(' · ') || 'backend not reported',
  };
  const owner = o.owned === true ? { word: 'REINS OWNED', tone: 'dark', text: `REINS proved the running profile ${o.profile_id || ''}`.trim() }
    : doc.supported === false ? { word: 'STATUS ONLY', tone: 'unknown', text: 'REINS reports this machine but does not control its model here' }
    : o.state === 'READY' && o.healthy === true ? { word: 'NOT ESTABLISHED', tone: 'amber', text: 'A model answers, but REINS has not proven it owns the process' }
    : { word: 'NO OWNED WORKER', tone: 'off', text: 'No REINS-owned model process is running' };
  const effective = runningRow ? { word: ctxText(runningRow.row.context), text: `Verified by REINS for ${runningRow.row.profile_id}`, tone: 'dark' }
    : { word: 'Not verified', text: o.owned === true ? 'Running profile is not in this catalog' : 'No REINS-proven running profile', tone: 'unknown' };
  const t = doc.transition || {};
  const eligible = nodeSupportsSwitching(doc) && switchCurrentlyEligible(doc);
  const eligibility = eligible ? { allowed: true, word: 'SWITCHING AVAILABLE', text: 'Choose an approved profile, then confirm.' }
    : { allowed: false, word: nodeSupportsSwitching(doc) ? 'SWITCHING REFUSED BY REINS' : 'STATUS ONLY',
      text: doc.actions?.select?.reason ? human(doc.actions.select.reason) : nodeSupportsSwitching(doc) ? 'REINS does not allow a switch right now' : 'This machine does not support switching from the Control Center',
      code: doc.actions?.select?.reason || null };
  /* the selected-model presentation: what REINS retains as desired, and whether it is what runs */
  let focus;
  if (desiredRow && desiredRow.running) focus = { state: 'RUNNING', label: 'Running · verified by REINS', item: desiredRow };
  else if (desiredRow) focus = { state: 'DESIRED', label: 'Selected · not verified running', item: desiredRow };
  else if (sel) focus = { state: 'DESIRED', label: 'Selected · profile not in this catalog', item: null, id: sel.profile_id, rev: sel.profile_revision };
  else if (runningRow) focus = { state: 'RUNNING', label: 'Running · no retained selection', item: runningRow };
  else focus = { state: 'NONE', label: 'No model selected', item: null };
  const groups = [
    { id: 'approved', title: 'Approved profiles', items: rows.filter(x => x.kind === 'SELECTABLE' || x.kind === 'HELD' || (x.running && x.kind !== 'CATALOG' && x.kind !== 'UNAVAILABLE')) },
    { id: 'catalog', title: 'Catalog only', items: rows.filter(x => x.kind === 'CATALOG') },
    { id: 'unavailable', title: 'Unavailable', items: rows.filter(x => x.kind === 'UNAVAILABLE') },
  ];
  groups[0].items.sort((a, b) => (b.running - a.running) || (a.experimental - b.experimental));
  return {
    node: doc.node_id, generation: doc.generation, authority: doc.authority || null,
    resource: doc.desired_mode || 'UNKNOWN', observedMode: doc.operating_state?.observed_mode || null,
    transition: { phase: t.phase || 'UNKNOWN', reason: t.reason || null, alert: t.phase === 'FAILED' || t.phase === 'INTERRUPTED' },
    engine, owner, effective, eligibility, focus, groups, rows,
    selectableCount: rows.filter(x => x.kind === 'SELECTABLE').length,
  };
}

/* ------------------------------------------------------------------ render (pure) */
function tag(text, cls) { return `<span class="tag ${cls || ''}">${esc(text)}</span>`; }
function kindTag(x) {
  if (x.kind === 'SELECTABLE') return tag('Selectable', 'md-k-sel');
  if (x.kind === 'HELD') return tag('Approved · refused now', 'md-k-held');
  if (x.kind === 'CATALOG') return tag('Catalog only', 'md-k-cat');
  return tag(UNAVAILABLE_WORD[x.row.availability] || 'Unavailable', 'md-k-off');
}
function rowLine(x, s) {
  const r = x.row;
  const chosen = s.chosen && s.chosen.key === x.key && s.chosen.node === s.node;
  const busy = !!(s.op && s.op.inflight);
  const cls = ['mdrow', 'k-' + x.kind, x.running ? 'is-running' : '', x.desired ? 'is-desired' : '', x.experimental ? 'is-exp' : '', chosen ? 'is-chosen' : ''].filter(Boolean).join(' ');
  let act = '<span class="mdact-none" aria-hidden="true">—</span>';
  if (x.kind === 'SELECTABLE' && x.running && x.desired) act = '<span class="mdact-state">In use</span>';
  else if (x.kind === 'SELECTABLE') act = chosen ? '<span class="mdact-state on">Chosen</span>'
    : `<button type="button" class="mdbtn" data-md="choose" data-val="${esc(x.key)}" data-md-key="choose:${esc(x.key)}"${busy || !s.fresh ? ' disabled' : ''} aria-label="Choose ${esc(r.display_name)}">Choose</button>`;
  else if (x.kind === 'HELD') act = '<span class="mdact-state no">Refused</span>';
  const tags = (x.running ? tag('Running', 'md-run') : '') + (x.desired ? tag('Selected', 'md-des') : '') + kindTag(x) + (x.experimental ? tag('Experimental', 'md-exp') : '');
  const why = x.why ? `<div class="mdwhy">${esc(human(x.why))}</div>` : '';
  return `<div class="${cls}" data-md-row="${esc(x.key)}">
    <div class="mdrow-main"><div class="mdname">${esc(r.display_name || r.profile_id)}</div>
      <div class="mdid">${esc(r.profile_id)} · ${esc(ctxText(r.context))} · ${esc(r.backend || 'backend not reported')}${r.runtime ? ' · ' + esc(r.runtime) : ''}</div>
      <div class="tags">${tags}</div>${why}</div>
    <div class="mdact">${act}</div></div>`;
}
function focusCard(v) {
  const f = v.focus, r = f.item && f.item.row;
  const cls = f.state === 'RUNNING' ? 'serve' : f.state === 'DESIRED' ? 'want' : 'none';
  const name = r ? (r.display_name || r.profile_id) : f.id || 'Nothing retained';
  const sub = r ? `${r.profile_id} · ${ctxText(r.context)} · ${r.backend || 'backend not reported'} · rev ${String(r.profile_revision).slice(0, 12)}`
    : f.id ? `${f.id} · rev ${String(f.rev || '').slice(0, 12)}` : 'REINS reports no retained profile for this machine';
  return `<div class="mdcart ${cls}" data-md-focus="${esc(f.state)}"><span class="silk">${esc(f.label)}</span><div class="mdcart-name">${esc(name)}</div><div class="mdid">${esc(sub)}</div>${r && r.qualification_state === 'EXPERIMENTAL' ? `<div class="tags">${tag('Experimental', 'md-exp')}</div>` : ''}</div>`;
}
function fact(label, word, text, tone) {
  return `<div class="mdfact t-${esc(tone || 'dark')}"><span class="silk">${esc(label)}</span><b>${esc(word)}</b><small>${esc(text)}</small></div>`;
}

export function renderHead(s) {
  const tabs = s.nodes.map(n => `<button type="button" role="tab" class="mdtab${n.id === s.node ? ' on' : ''}" aria-selected="${n.id === s.node}" data-md="node" data-val="${esc(n.id)}" data-md-key="node:${esc(n.id)}">${esc(n.id)}</button>`).join('');
  const me = s.nodes.find(n => n.id === s.node) || { id: s.node, name: s.node, findings: [] };
  const fnd = (me.findings || []).filter(f => f.severity !== 'INFO');
  const findings = fnd.length ? `<div class="mdfind">${fnd.slice(0, 3).map(f => `<button type="button" class="docmark sev-${esc(f.severity)}" data-md="finding" data-val="${esc(f.id)}" data-md-key="finding:${esc(f.id)}" title="${esc(f.title)}">Doctor · ${esc(f.severity)} · ${esc(f.code)}</button>`).join('')}</div>` : '';
  return `<div class="mdtop"><span class="silk">Models</span><span class="mdsub">Fleet model selection · REINS</span>
      <button type="button" class="mdx" data-md="close" data-md-key="close" aria-label="Close models drawer" title="Close (Esc)">✕</button></div>
    <div class="mdtabs" role="tablist" aria-label="Machine">${tabs}</div>
    <div class="mdtitle"><h2 tabindex="-1" data-md-key="title" id="eb-models-title">${esc(me.name || me.id)}</h2>
      <span class="obs" data-md-clock></span>
      <button type="button" class="mdbtn ghost" data-md="refresh" data-md-key="refresh"${s.reading ? ' disabled' : ''}>Refresh</button></div>${findings}`;
}

export function renderBody(s) {
  const r = s.read || {};
  if (!r.doc) {
    if (r.error) return `<div class="mdempty t-red" role="alert"><b>Model selection unavailable</b><p>${esc(r.error)}</p><p>Nothing was changed. Retry, or use the classic page.</p><button type="button" class="mdbtn" data-md="refresh" data-md-key="retry">Retry</button></div>`;
    return `<div class="mdempty"><b>Reading model selection for ${esc(s.node)}…</b><p>Status comes from REINS on that machine.</p></div>`;
  }
  const v = deriveDrawer(r.doc);
  const stale = r.error ? `<div class="mdnote t-amber" role="status">Latest read failed: ${esc(r.error)}. Showing the read from ${esc(clock(r.at))}; choosing is paused until a fresh read succeeds.</div>` : '';
  const elig = `<div class="mdelig ${v.eligibility.allowed ? 'ok' : 'no'}" role="status"><b>${esc(v.eligibility.word)}</b> <span>${esc(v.eligibility.text)}</span></div>`;
  const tr = v.transition.alert ? `<div class="mdnote t-red" role="alert">REINS reports ${esc(v.transition.phase)}${v.transition.reason ? ': ' + esc(human(v.transition.reason)) : ''}. Inspect engine identity and recovery before continuing.</div>` : '';
  const facts = `<div class="mdfacts">
      ${fact('Observed model', v.engine.models, `${v.engine.word} · ${v.engine.health} · ${v.engine.detail}`, v.engine.word === 'READY' && v.engine.health === 'healthy' ? 'blue' : v.engine.word === 'UNKNOWN' ? 'unknown' : 'dark')}
      ${fact('Desired profile', v.focus.item ? v.focus.item.row.profile_id : (r.doc.selected_profile?.profile_id || 'none retained'), `resource mode ${v.resource}${v.observedMode ? ' · observed ' + v.observedMode : ''}`, 'dark')}
      ${fact('Effective context', v.effective.word, v.effective.text, v.effective.tone)}
      ${fact('REINS ownership', v.owner.word, v.owner.text, v.owner.tone)}
      ${fact('Engine state', v.engine.word, `transition ${v.transition.phase}${v.transition.reason ? ' · ' + human(v.transition.reason) : ''}`, v.transition.alert ? 'red' : 'dark')}
      ${fact('Authority', v.authority || 'not reported', `generation ${v.generation ?? 'not reported'}`, 'dark')}
    </div>`;
  const groups = v.groups.filter(g => g.items.length || g.id === 'approved').map(g => `<section class="mdgroup g-${g.id}" aria-label="${esc(g.title)}">
      <div class="mdgh"><span class="silk">${esc(g.title)}</span><span class="obs">${g.id === 'approved' ? `${v.selectableCount} selectable now` : g.items.length}</span></div>
      ${g.items.length ? g.items.map(x => rowLine(x, s)).join('') : '<p class="mdnone">No approved profiles on this machine.</p>'}</section>`).join('');
  return `${stale}${tr}<section class="mdnow" aria-label="Current model">${focusCard(v)}${facts}${elig}</section>${groups}`;
}

export function renderFoot(s) {
  const fallback = `<a class="mdfallback" href="${CLASSIC_HREF}" data-md-key="classic" title="The original model-selection page (Advanced / Fallback)">Advanced · classic model selection ↗</a>`;
  const note = s.notice ? `<div class="mdnote t-${esc(s.notice.tone)}" role="status">${esc(s.notice.text)}</div>` : '';
  const op = s.op;
  if (op && op.inflight) {
    return `<div class="mdop" role="status" aria-live="polite"><div class="mdop-h"><span class="lamp t-blue"><i></i>Switching</span><b>${esc(op.node)} → ${esc(op.toName)}</b><span class="obs" data-md-elapsed></span></div>
      <ol class="mdlog">${op.events.slice(-5).map(e => `<li><span class="tm">${esc(clock(e.at))}</span>${esc(e.text)}</li>`).join('')}</ol>
      <p class="mdsmall">Waiting for REINS to verify the exact profile and running identity. The request is sent once and is not repeated.</p></div>${fallback}`;
  }
  if (op && op.outcome) {
    const tone = op.outcome === 'VERIFIED' ? 'dark' : op.outcome === 'FAILED' ? 'red' : 'amber';
    return `<div class="mdop done t-${tone}" role="${op.outcome === 'VERIFIED' ? 'status' : 'alert'}" tabindex="-1" data-md-key="result"><div class="mdop-h"><span class="lamp t-${tone === 'dark' ? 'blue' : tone}"><i></i>${esc(op.outcome === 'VERIFIED' ? 'Verified' : op.outcome === 'FAILED' ? 'Not completed' : 'Not verified')}</span><b>${esc(op.node)} → ${esc(op.toName)}</b></div>
      <p>${esc(op.resultText)}</p>
      <ol class="mdlog">${op.events.slice(-6).map(e => `<li><span class="tm">${esc(clock(e.at))}</span>${esc(e.text)}</li>`).join('')}</ol>
      <button type="button" class="mdbtn ghost" data-md="dismiss" data-md-key="dismiss">Dismiss</button></div>${note}${fallback}`;
  }
  if (s.chosen && s.chosen.node === s.node) {
    const c = s.chosen;
    return `<div class="mdconfirm" role="group" aria-labelledby="eb-models-confirm"><div class="silk" id="eb-models-confirm">Confirm model switch</div>
      <div class="mdfromto"><div><span class="silk dim">Now</span><b>${esc(c.fromText)}</b></div><span class="mdarrow" aria-hidden="true">→</span><div><span class="silk dim">Use</span><b>${esc(c.name)}</b><small>${esc(c.profile_id)} · ${esc(ctxText(c.context))} · rev ${esc(String(c.profile_revision).slice(0, 12))}</small></div></div>
      ${c.experimental ? '<p class="mdsmall t-amber">REINS qualification state: EXPERIMENTAL.</p>' : ''}
      <p class="mdsmall">The current owned model may stop. REINS verifies the requested profile and resulting identity. Resource mode is unchanged.</p>
      <div class="mdbtns"><button type="button" class="mdbtn ghost" data-md="cancel" data-md-key="cancel">Cancel</button><button type="button" class="mdbtn primary" data-md="confirm" data-md-key="confirm">Use this model on ${esc(c.node)}</button></div></div>${note}${fallback}`;
  }
  return `${note}${fallback}`;
}

/* ------------------------------------------------------------------ controller */
export function createModelsDrawer(env) {
  const root = env.root;
  const win = env.win || (typeof window !== 'undefined' ? window : globalThis);
  const request = env.request || modelSelectionRequest;
  const now = env.now || (() => Date.now());
  const makeId = env.newRequestId || newRequestId;
  const redact = t => { const m = win.BayModel; const v = String(t ?? '').replace(/[\r\n\t]+/g, ' '); return (m && m.redactSecrets ? m.redactSecrets(v) : v).slice(0, 240); };
  const cb = name => (...a) => { try { if (typeof env[name] === 'function') env[name](...a); } catch (_) { /* host callback failures never break the drawer */ } };
  const onSelectNode = cb('onSelectNode'), onFinding = cb('onFinding'), onChange = cb('onChange'), onClose = cb('onClose');

  const s = { open: false, node: null, nodes: [], reads: {}, chosen: null, op: null, notice: null, opener: null };
  const R = id => (s.reads[id] ||= { doc: null, at: 0, error: null, attempt: 0, chain: Promise.resolve(), queued: 0 });

  root.innerHTML = '<div class="mdhead" data-md-region="head"></div><div class="mdbody" data-md-region="body"></div><div class="mdfoot" data-md-region="foot"></div>';
  root.hidden = true;
  const regions = { head: root.querySelector('[data-md-region="head"]'), body: root.querySelector('[data-md-region="body"]'), foot: root.querySelector('[data-md-region="foot"]') };

  function fresh(id) { const r = R(id); return !!r.doc && !r.error && now() - r.at <= STALE_MS; }
  function view() { const r = R(s.node); return { ...s, read: r, fresh: fresh(s.node), reading: r.queued > 0 }; }

  /* Patch one region only when its HTML changed; keep focus (by data-md-key) and scroll position. */
  function patch(el, html) {
    if (el.__html === html) return false;
    const doc = el.ownerDocument;
    const active = doc.activeElement;
    const key = active && el.contains(active) ? active.getAttribute('data-md-key') : null;
    const top = el.scrollTop;
    el.innerHTML = html; el.__html = html;
    el.scrollTop = top;
    if (key) { const t = el.querySelector(`[data-md-key="${CSS_ESCAPE(key)}"]`); if (t && !t.disabled) t.focus({ preventScroll: true }); else root.querySelector('[data-md-key="title"]')?.focus({ preventScroll: true }); }
    return true;
  }
  const CSS_ESCAPE = v => (win.CSS && win.CSS.escape ? win.CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&'));

  function render() {
    if (!s.open || !s.node) return;
    const v = view();
    patch(regions.head, renderHead(v));
    patch(regions.body, renderBody(v));
    patch(regions.foot, renderFoot(v));
    tickText();
  }
  function tickText() {
    const r = R(s.node);
    const c = root.querySelector('[data-md-clock]');
    if (c) {
      const t = r.queued > 0 && !r.doc ? 'reading…' : r.doc ? `checked ${clock(r.at)} · ${Math.max(0, Math.round((now() - r.at) / 1000))} s ago${r.queued > 0 ? ' · reading…' : ''}` : r.error ? 'read failed' : 'not read';
      if (c.textContent !== t) c.textContent = t;
    }
    const e = root.querySelector('[data-md-elapsed]');
    if (e && s.op) { const sec = Math.floor((now() - s.op.startedAt) / 1000); const t = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} elapsed · limit ${Math.floor(SELECT_LIMIT_S / 60)}:${String(SELECT_LIMIT_S % 60).padStart(2, '0')}`; if (e.textContent !== t) e.textContent = t; }
  }

  /* Reads are serialised per machine: a read requested while one is running runs after it, so the
     confirming read after a switch is always a fresh one. GET only. */
  function readNow(id) {
    const r = R(id);
    r.queued++; r.attempt = now();
    const run = () => request(id).then(data => {
      if (!data || data.schema !== 1 || data.node_id !== id) throw Error('NODE_IDENTITY_MISMATCH');
      r.doc = data; r.at = now(); r.error = null;
      reconcile(id);
      if (s.op && s.op.inflight && s.op.node === id) progress(data);
    }).catch(err => { r.error = redact(errorText(err && err.message || err)); }).finally(() => { r.queued--; render(); onChange(); });
    r.chain = r.chain.then(run, run);
    render();
    return r.chain;
  }

  /* A pending choice survives refreshes only while REINS still offers exactly it. */
  function reconcile(id) {
    const c = s.chosen;
    if (!c || c.node !== id) return;
    const doc = R(id).doc;
    const row = allRows(doc).find(x => rowKey(x) === c.key);
    if (!row || !selectable(doc, row)) {
      s.chosen = null;
      s.notice = { tone: 'amber', text: `Choice withdrawn: REINS no longer offers ${c.name} on ${id}${doc.actions?.select?.reason ? ' (' + human(doc.actions.select.reason) + ')' : ''}. Nothing was sent.` };
    } else if (doc.generation !== c.generation) {
      s.chosen = null;
      s.notice = { tone: 'amber', text: `${id} changed while you were deciding (generation ${c.generation} → ${doc.generation}). Nothing was sent; review and choose again.` };
    }
  }

  function progress(doc) {
    const t = doc.transition || {}, o = doc.observed || {};
    const text = `REINS: transition ${t.phase || 'UNKNOWN'}${t.reason ? ' · ' + human(t.reason) : ''} · engine ${o.state || 'UNKNOWN'}${(o.model_ids || []).length ? ' · ' + o.model_ids.join(', ') : ''}`;
    const last = s.op.events[s.op.events.length - 1];
    if (!last || last.text !== text) s.op.events.push({ at: now(), text });
  }

  function choose(key) {
    if (s.op && s.op.inflight) return;
    const id = s.node, r = R(id);
    if (!fresh(id)) { s.notice = { tone: 'amber', text: 'Status is not current. Reading again; choose once it is fresh. Nothing was sent.' }; readNow(id); render(); return; }
    const doc = r.doc;
    const row = allRows(doc).find(x => rowKey(x) === key);
    if (!row || !selectable(doc, row)) return;
    let requestId;
    try { requestId = makeId(); } catch (err) { s.chosen = null; s.notice = { tone: 'red', text: redact(err.message) }; render(); return; }
    const o = doc.observed || {};
    s.notice = null;
    s.chosen = { node: id, key, profile_id: row.profile_id, profile_revision: row.profile_revision, generation: doc.generation, request_id: requestId,
      name: row.display_name || row.profile_id, context: row.context, experimental: row.qualification_state === 'EXPERIMENTAL',
      fromText: (o.model_ids || []).join(', ') || (o.healthy === false ? 'No model loaded' : 'none reported') };
    render(); onChange();
    root.querySelector('[data-md-key="cancel"]')?.focus();
  }

  function cancel() { if (!s.chosen) return; s.chosen = null; s.notice = { tone: 'dark', text: 'Cancelled. Nothing was sent.' }; render(); onChange(); root.querySelector('[data-md-key="title"]')?.focus(); }

  function confirm() {
    const c = s.chosen;
    if (!c || (s.op && s.op.inflight)) return;
    s.chosen = null;   /* consumed: a second activation finds nothing to send */
    const r = R(c.node), doc = r.doc;
    const row = doc && allRows(doc).find(x => rowKey(x) === c.key);
    if (!fresh(c.node) || !row || !selectable(doc, row) || doc.generation !== c.generation) {
      s.notice = { tone: 'amber', text: 'Status changed or expired before confirmation. Nothing was sent; reading again.' };
      readNow(c.node); render(); onChange(); return;
    }
    const body = { profile_id: c.profile_id, profile_revision: c.profile_revision, expected_generation: c.generation, request_id: c.request_id };
    const op = s.op = { node: c.node, toName: c.name, body, startedAt: now(), inflight: true, outcome: null, resultText: '', events: [{ at: now(), text: `Switch request sent to REINS (generation ${c.generation})` }] };
    s.notice = null;
    R(c.node).progressAt = now() + 1500;   /* first progress read ~1.5 s after sending, then every PROGRESS_EVERY_MS */
    render(); onChange();
    let failure = null;
    const settle = () => {
      op.inflight = false;
      op.events.push({ at: now(), text: failure ? 'REINS request ended without success' : 'REINS answered the switch request' });
      return readNow(op.node).then(() => {
        const after = R(op.node);
        if (failure) { op.outcome = 'FAILED'; op.resultText = `Switch could not be confirmed. Nothing was retried. ${failure}`; }
        else if (after.error) { op.outcome = 'UNVERIFIED'; op.resultText = `REINS answered, but the confirming status read failed (${after.error}). Inspect before acting.`; }
        else if (verifySwitch(after.doc, body)) { op.outcome = 'VERIFIED'; op.resultText = 'REINS verified the selected profile and running identity.'; }
        else { op.outcome = 'UNVERIFIED'; op.resultText = 'Requested model is not verified as running. Inspect the current identity and transition.'; }
        render(); onChange();
        if (s.open && s.node === op.node) root.querySelector('[data-md-key="result"]')?.focus();
      });
    };
    return request(op.node, body).then(() => null, err => { failure = redact(errorText(err && err.message || err)); }).then(settle);
  }

  function open(id, opener) {
    if (!id) return;
    if (s.chosen && s.chosen.node !== id) s.chosen = null;
    s.open = true; s.node = id; s.opener = opener || null;
    root.hidden = false;
    render(); onChange();
    if (!fresh(id) && R(id).queued === 0) readNow(id);
    root.querySelector('[data-md-key="title"]')?.focus({ preventScroll: true });
  }
  function close() {
    if (!s.open) return;
    s.open = false; s.chosen = null; s.notice = null;
    root.hidden = true; onChange(); onClose(s.node, s.opener);
  }
  function setNode(id) {
    if (!id || id === s.node) return;
    if (s.chosen) s.chosen = null;
    s.notice = null; s.node = id;
    render(); onSelectNode(id); onChange();
    if (!fresh(id) && R(id).queued === 0) readNow(id);
  }
  /* Bay context: machine list, names and Doctor findings (presentation only). */
  function setFleet(nodes) {
    const next = (nodes || []).map(n => ({ id: n.id, name: n.name || n.id, findings: (n.findings || []).map(f => ({ id: f.id, severity: f.severity, code: f.code, title: f.title })) }));
    if (JSON.stringify(next) === JSON.stringify(s.nodes)) return;
    s.nodes = next; render();
  }

  /* Scheduler: one 1 s tick keeps the clock honest and re-reads when due (GET only). */
  function tick() {
    if (!s.open || !s.node || (win.document && win.document.hidden)) return;
    const r = R(s.node);
    if (s.op && s.op.inflight && s.op.node === s.node) progressDue(r, s.node);
    else if (r.queued === 0 && now() - Math.max(r.at, r.attempt) >= READ_EVERY_MS) readNow(s.node);
    if (s.chosen && !fresh(s.chosen.node) && r.queued === 0) readNow(s.chosen.node);
    tickText();
  }
  const timer = env.setInterval ? env.setInterval(tick, 1000) : win.setInterval(tick, 1000);
  /* an in-flight switch keeps reporting even when the drawer is closed */
  const opTimer = (env.setInterval || win.setInterval).call(win, () => {
    if (!s.op || !s.op.inflight || (s.open && s.node === s.op.node) || (win.document && win.document.hidden)) return;
    progressDue(R(s.op.node), s.op.node);
  }, 1000);
  function progressDue(r, id) {
    if (r.queued === 0 && now() >= (r.progressAt || 0)) { r.progressAt = now() + PROGRESS_EVERY_MS; readNow(id); }
  }

  root.addEventListener('click', e => {
    const b = e.target.closest('[data-md]');
    if (!b || !root.contains(b) || b.disabled) return;
    const k = b.dataset.md, v = b.dataset.val;
    if (k === 'close') close();
    else if (k === 'node') setNode(v);
    else if (k === 'refresh') { s.notice = null; readNow(s.node); }
    else if (k === 'choose') choose(v);
    else if (k === 'cancel') cancel();
    else if (k === 'confirm') confirm();
    else if (k === 'dismiss') { if (s.op && !s.op.inflight) s.op = null; render(); onChange(); root.querySelector('[data-md-key="title"]')?.focus(); }
    else if (k === 'finding') onFinding(v);
  });
  root.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (s.chosen) cancel(); else close(); }
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && e.target.closest('[data-md="node"]')) {
      const ids = s.nodes.map(n => n.id); const i = ids.indexOf(s.node);
      if (i >= 0 && ids.length) { e.preventDefault(); setNode(ids[(i + (e.key === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length]); root.querySelector(`[data-md-key="node:${CSS_ESCAPE(s.node)}"]`)?.focus(); }
    }
  });

  return {
    open, close, setNode, setFleet, refresh: () => readNow(s.node),
    isOpen: () => s.open, node: () => s.node,
    summary: () => ({ open: s.open, node: s.node, switching: !!(s.op && s.op.inflight), outcome: s.op ? s.op.outcome : null, opNode: s.op ? s.op.node : null }),
    destroy() { (env.clearInterval || win.clearInterval).call(win, timer); (env.clearInterval || win.clearInterval).call(win, opTimer); },
    _state: s,
  };
}

if (typeof window !== 'undefined') {
  window.BayModels = { createModelsDrawer, deriveDrawer, classifyRow, renderHead, renderBody, renderFoot, CLASSIC_HREF };
  try { window.dispatchEvent(new Event('baymodels:ready')); } catch (_) { /* no events in this host */ }
}
