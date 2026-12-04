/* AI NATION · REPLICANT R0 — SERVICE CHANGE AUDITOR · UI (Slice 1).
 *
 * Queue → Review → Replicant verdict (deterministic rules) → Human decision → Next.
 * READ-ONLY SOURCES: Accept / Flag record local review decisions. Nothing is written to
 * Gaiia, Teams, billing or any CRM. Ask Replicant is NOT CONNECTED (no local analyst in Slice 1).
 *
 * Routes (hash):  #/queue · #/item/<work_item_id> · #/summary · #/connections
 * Keys (no modifiers, never while typing):  A accept · F flag · N next needing you · J/K next/previous item ·
 *                 E toggle evidence · U undo last decision · Q queue · ? help · Esc close
 *
 * Render functions are pure (state in → HTML out) and exported for tests; the controller owns state.
 */
(function (root) {
  'use strict';
  var C = root.ReplicantCore;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtTime(iso) {
    if (!iso) return '—';
    var d = new Date(iso); if (isNaN(d.getTime())) return String(iso);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fmtDur(ms) {
    if (!ms) return '0m';
    var m = Math.round(ms / 60000); if (m < 1) return '<1m';
    return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }

  var V = {
    COMPLETE: { cls: 'complete', g: '✓', w: 'Complete' },
    NEEDS_ATTENTION: { cls: 'attention', g: '✗', w: 'Needs attention' },
    NEEDS_REVIEW: { cls: 'review', g: '?', w: 'Needs review' }
  };
  var M = {
    MATCH: { cls: 'match', g: '✓', w: 'Match' }, MISMATCH: { cls: 'mismatch', g: '✗', w: 'Mismatch' },
    MISSING: { cls: 'missing', g: '✗', w: 'Missing' }, UNKNOWN: { cls: 'unknown', g: '?', w: 'Unknown' }
  };
  var FR = { FRESH: 'fresh', STALE: 'stale', UNAVAILABLE: 'unavailable', NO_SOURCE: 'no source' };
  var ACT_WORD = { ADD: 'Add', REMOVE: 'Remove', CHANGE: 'Change', NO_CHANGE: 'No change' };

  function vchip(v) { var x = V[v]; return '<span class="rp-vb rp-v-' + x.cls + '"><i aria-hidden="true">' + x.g + '</i>' + x.w + '</span>'; }
  function mchip(s) { var x = M[s]; return '<span class="rp-mk rp-mk-' + x.cls + '" aria-label="' + x.w + '"><i aria-hidden="true">' + x.g + '</i><span class="rp-mw">' + x.w + '</span></span>'; }
  function dchip(d) {
    if (!d) return '';
    return d.decision === C.DECISION.ACCEPTED ? '<span class="rp-dec rp-dec-acc">✓ Accepted</span>' : '<span class="rp-dec rp-dec-flag">⚑ Flagged</span>';
  }

  /* ---------------- shared sub-bar (truth line) ---------------- */
  function renderSubbar(ctx) {
    var d = ctx.source, an = ctx.analyst;
    return '<div class="rp-sub">' +
      '<span class="rp-ro">READ-ONLY AUDITOR</span>' +
      '<span class="rp-src">source <b>' + esc(d.kind) + '</b> · ' + esc(d.label) + ' · as of ' + esc(fmtTime(d.as_of)) + '</span>' +
      (d.imported_at ? '<span class="rp-src">imported ' + esc(fmtTime(d.imported_at)) + ' · SHA-256 ' + esc(d.digest.slice(0, 12)) + '</span>' : '') +
      '<span class="rp-flex"></span>' +
      '<span class="rp-an rp-an-off" title="' + esc(an.reason) + '">ANALYST: ' + esc(an.label) + '</span>' +
      '<nav class="rp-tabs" aria-label="Replicant">' +
        '<a href="#/queue"' + (ctx.route === 'queue' || ctx.route === 'item' ? ' aria-current="page"' : '') + '>Queue</a>' +
        '<a href="#/summary"' + (ctx.route === 'summary' ? ' aria-current="page"' : '') + '>Summary</a>' +
        '<a href="#/connections"' + (ctx.route === 'connections' ? ' aria-current="page"' : '') + '>Connections</a>' +
        '<a href="replicant-voice.html" class="rp-tab-voice">Voice <span class="rp-fut">PREVIEW</span></a>' +
      '</nav>' +
      '<button type="button" class="rp-keysbtn" data-act="help" aria-haspopup="dialog">KEYS ?</button>' +
    '</div>' +
    (d.fixture ? '<div class="rp-fxband" role="note">⚠ FIXTURE — fictional service-change batch. <b>No real customer data.</b> Decisions are kept in this browser only; nothing is written to Gaiia, Teams or billing.</div>' : '');
  }

  /* ---------------- QUEUE ---------------- */
  function renderQueue(ctx) {
    var s = ctx.session, c = s.counts(), filter = ctx.filter || 'all';
    var ids = s.order().filter(function (id) {
      var e = s.evaluation(id), d = s.decision(id);
      if (filter === 'needs') return !d && e.verdict === C.VERDICT.NEEDS_ATTENTION;
      if (filter === 'review') return !d && e.verdict === C.VERDICT.NEEDS_REVIEW;
      if (filter === 'complete') return !d && e.verdict === C.VERDICT.COMPLETE;
      if (filter === 'done') return !!d;
      return true;
    });
    var rows = ids.map(function (id) { return queueRow(ctx, id); }).join('') ||
      '<div class="rp-empty">No items in this view.</div>';
    var nxt = s.next(null);
    var head = c.remaining
      ? c.total + ' service changes in this batch. Rules pre-checked all ' + c.total + ': <b>' + c.open.NEEDS_ATTENTION + ' need you</b>, ' + c.open.NEEDS_REVIEW + ' could not be verified, ' + c.open.COMPLETE + ' look complete.'
      : 'All ' + c.total + ' items are decided. See the summary.';
    var f = function (k, label, n) { return '<button type="button" data-act="filter" data-arg="' + k + '" aria-pressed="' + (filter === k) + '">' + label + (n != null ? ' <span class="rp-n">' + n + '</span>' : '') + '</button>'; };
    return '<div class="rp-home">' +
      '<div class="rp-home-main">' +
        '<div class="rp-greet"><h1>Work queue · ' + esc(ctx.sourceDesc.label) + '</h1><p>' + head + '</p></div>' +
        '<div class="rp-triage">' +
          tri('needme', c.open.NEEDS_ATTENTION, 'Needs attention', 'a requested change is not reflected', 'needs') +
          tri('review', c.open.NEEDS_REVIEW, 'Needs review', 'not enough fresh information to judge', 'review') +
          tri('clear', c.open.COMPLETE, 'Look complete', 'every requested check matches', 'complete') +
        '</div>' +
        '<div class="rp-qhead"><h2>Work items</h2><div class="rp-qfilter" role="group" aria-label="Filter">' +
          f('all', 'All', c.total) + f('needs', 'Needs me', c.open.NEEDS_ATTENTION) + f('review', 'Review', c.open.NEEDS_REVIEW) + f('complete', 'Complete', c.open.COMPLETE) + f('done', 'Decided', c.reviewed) +
        '</div></div>' +
        '<div class="rp-queue" role="list">' + rows + '</div>' +
      '</div>' +
      '<aside class="rp-home-side">' +
        renderProgress(c) +
        (nxt ? '<a class="rp-btn rp-btn-primary rp-block" href="#/item/' + esc(nxt) + '" data-act="start">' + (c.reviewed ? 'Continue reviewing →' : 'Start reviewing →') + '</a>'
             : '<a class="rp-btn rp-btn-primary rp-block" href="#/summary">Batch summary →</a>') +
        '<div class="rp-keyhint"><span class="rp-silk">Keyboard</span><span><kbd>N</kbd> next needing you · <kbd>A</kbd> accept · <kbd>F</kbd> flag · <kbd>E</kbd> evidence · <kbd>?</kbd> all keys</span></div>' +
        '<div class="rp-callout"><b>How Replicant works in R0.</b> Deterministic rules compare each requested change with the current account state and show what was checked. No model decides. Nothing is changed — you decide.</div>' +
      '</aside>' +
    '</div>';
    function tri(cls, n, lab, sub, fk) {
      return '<button type="button" class="rp-tcard rp-t-' + cls + '" data-act="filter" data-arg="' + fk + '"><span class="rp-num">' + n + '</span><span class="rp-lab">' + lab + '</span><span class="rp-tsub">' + sub + '</span></button>';
    }
  }
  function queueRow(ctx, id) {
    var s = ctx.session, e = s.evaluation(id), w = ctx.items[id], d = s.decision(id), x = V[e.verdict];
    return '<a role="listitem" class="rp-qrow rp-q-' + x.cls + (d ? ' rp-q-done' : '') + '" href="#/item/' + esc(id) + '">' +
      '<span class="rp-qg rp-g-' + x.cls + '" aria-hidden="true">' + x.g + '</span>' +
      '<span class="rp-qc"><b>' + esc(w.customer.display_name) + '</b><span>' + esc(w.customer.account_number) + ' · ' + esc(w.service.service_id) + ' · ' + esc(w.work_order_id) + '</span></span>' +
      '<span class="rp-qchange">' + esc(w.title) + '</span>' +
      '<span class="rp-qstate">' + (d ? dchip(d) : '') + vchip(e.verdict) + '</span></a>';
  }
  function renderProgress(c) {
    var pct = function (n) { return c.total ? (100 * n / c.total).toFixed(2) + '%' : '0%'; };
    return '<div class="rp-prog"><div class="rp-silk">Batch progress</div>' +
      '<div class="rp-pt"><span>' + c.reviewed + ' of ' + c.total + ' reviewed</span><span>' + c.remaining + ' remaining</span></div>' +
      '<div class="rp-ptrack" role="img" aria-label="' + c.accepted + ' accepted, ' + c.flagged + ' flagged, ' + c.remaining + ' remaining">' +
        '<i class="rp-pi-acc" style="width:' + pct(c.accepted) + '"></i><i class="rp-pi-flag" style="width:' + pct(c.flagged) + '"></i></div>' +
      '<dl class="rp-counts">' +
        '<div><dt>Accepted</dt><dd>' + c.accepted + '</dd></div><div><dt>Flagged</dt><dd>' + c.flagged + '</dd></div>' +
        '<div><dt>Needs review</dt><dd>' + c.open.NEEDS_REVIEW + '</dd></div><div><dt>Remaining</dt><dd>' + c.remaining + '</dd></div>' +
      '</dl></div>';
  }

  /* ---------------- REVIEW ---------------- */
  function renderReview(ctx, id) {
    var s = ctx.session, e = s.evaluation(id), w = ctx.items[id];
    if (!e || !w) return '<div class="rp-empty">Unknown work item <b>' + esc(id) + '</b>. <a href="#/queue">Back to the queue</a>.</div>';
    var srcById = ctx.sourcesById;
    var rows = e.rows.map(function (r) {
      var actual = r.fact && r.fact.display ? r.fact.display : (r.fact ? '—' : 'Not reported');
      var why = r.state === C.ROW.UNKNOWN || r.state === C.ROW.MISMATCH || r.state === C.ROW.MISSING ? '<span class="rp-why">' + esc(r.reason) + '</span>' : '';
      return '<div class="rp-drow rp-r-' + M[r.state].cls + '" role="row">' +
        '<div class="rp-d-req" role="cell"><span class="rp-dlabel">' + esc(r.label) + ' · ' + esc(ACT_WORD[r.action]) + '</span><span class="rp-dval">' + esc(r.display_expected) + '</span></div>' +
        '<div class="rp-d-act" role="cell"><span class="rp-dlabel">Actual' + (r.freshness && r.freshness !== 'FRESH' ? ' · <span class="rp-fresh-' + esc(String(r.freshness).toLowerCase()) + '">' + esc(FR[r.freshness]) + '</span>' : '') + '</span><span class="rp-dval">' + esc(actual) + '</span>' + why + '</div>' +
        '<div class="rp-d-mark" role="cell">' + mchip(r.state) + '</div></div>';
    }).join('');
    var unknowns = e.rows.filter(function (r) { return r.state === C.ROW.UNKNOWN; });
    var vcls = { COMPLETE: 'ok', NEEDS_ATTENTION: 'att', NEEDS_REVIEW: 'rev' }[e.verdict];
    var headline = { COMPLETE: 'Every requested change is reflected in the account.', NEEDS_ATTENTION: 'At least one requested change is not reflected.', NEEDS_REVIEW: 'Not enough fresh information to judge every check.' }[e.verdict];
    var pos = s.order().indexOf(id) + 1;
    return '<div class="rp-rev">' +
      '<aside class="rp-rail" aria-label="Queue">' + renderRail(ctx, id) + '</aside>' +
      '<main class="rp-center">' +
        '<div class="rp-idhead"><div class="rp-idmain"><h1 class="rp-acct">' + esc(w.customer.display_name) + '</h1>' +
          '<div class="rp-meta"><span>ACCT <b>' + esc(w.customer.account_number) + '</b></span><span>SVC <b>' + esc(w.service.service_id) + '</b></span><span>' + esc(w.service.address || '') + '</span></div></div>' +
          '<div class="rp-wo"><span class="rp-wotype">' + esc(w.type) + ' · item ' + pos + ' of ' + s.order().length + '</span><span class="rp-woid">' + esc(w.work_order_id) + '</span>' +
          '<span class="rp-faint">requested ' + esc(fmtTime(w.requested_at)) + ' · completed ' + esc(fmtTime(w.completed_at)) + '</span></div></div>' +
        '<div class="rp-diff" role="table" aria-label="Requested versus actual">' +
          '<div class="rp-diff-h" role="row"><div role="columnheader">Requested</div><div role="columnheader">Actual state</div><div role="columnheader" class="rp-dh-mark"><span class="rp-mw">Replicant</span></div></div>' +
          rows + '</div>' +
        '<section class="rp-verdict rp-verdict-' + vcls + '" aria-label="Replicant verdict">' +
          '<div class="rp-verdict-h">' + vchip(e.verdict) + '<span class="rp-vtext">' + headline + '</span><span class="rp-cf">' + esc(e.certainty) + '</span></div>' +
          '<div class="rp-verdict-b"><span class="rp-ava" aria-hidden="true">R</span><p>' + esc(e.summary) + '</p></div>' +
          '<div class="rp-verdict-f">Rule summary — produced by deterministic comparison, not by a model.</div>' +
        '</section>' +
        (unknowns.length ? '<div class="rp-unkbox"><div class="rp-uh">? Could not verify (' + unknowns.length + ')</div><ul>' + unknowns.map(function (r) { return '<li><b>' + esc(r.label) + '</b> — ' + esc(r.reason) + '</li>'; }).join('') + '</ul></div>' : '') +
        renderEvidence(ctx, w, e, srcById) +
      '</main>' +
      '<aside class="rp-dock" aria-label="Decision">' + (ctx.askOpen ? renderAsk(ctx, w) : renderDock(ctx, id)) + '</aside>' +
    '</div>' + (ctx.flagFor === id ? renderFlagDialog(ctx, id) : '');
  }
  function renderRail(ctx, active) {
    var s = ctx.session, c = s.counts();
    return '<div class="rp-silk">Queue · ' + c.reviewed + ' of ' + c.total + ' reviewed</div>' +
      '<div class="rp-ptrack rp-ptrack-sm" aria-hidden="true"><i class="rp-pi-acc" style="width:' + (100 * c.accepted / c.total).toFixed(2) + '%"></i><i class="rp-pi-flag" style="width:' + (100 * c.flagged / c.total).toFixed(2) + '%"></i></div>' +
      '<div class="rp-miniq">' + s.order().map(function (id) {
        var e = s.evaluation(id), w = ctx.items[id], d = s.decision(id), x = V[e.verdict];
        return '<a href="#/item/' + esc(id) + '"' + (id === active ? ' aria-current="true"' : '') + (d ? ' class="rp-done"' : '') + '>' +
          '<span class="rp-g rp-g-' + x.cls + '" aria-label="' + x.w + '">' + x.g + '</span><b>' + esc(w.customer.display_name) + '</b>' + (d ? '<span class="rp-dmini">' + (d.decision === 'ACCEPTED' ? '✓' : '⚑') + '</span>' : '') + '</a>';
      }).join('') + '</div>';
  }
  function renderEvidence(ctx, w, e, srcById) {
    var open = !!ctx.evidenceOpen;
    var lines = e.rows.map(function (r) {
      var src = r.source_id ? srcById[r.source_id] : null;
      var val = !r.fact ? 'not reported by any source' : r.fact.status === 'ABSENT' ? 'none (' + (r.fact.display || 'reported absent') + ')' : r.fact.status === 'UNAVAILABLE' ? 'unavailable (' + (r.fact.display || 'no value') + ')' : (r.fact.value + (r.fact.display ? ' — ' + r.fact.display : ''));
      return '<div class="rp-evitem"><span class="rp-ek">' + esc(r.label) + '</span>' +
        '<span class="rp-evv">requested <b>' + esc(ACT_WORD[r.action]) + (r.expected != null ? ' → ' + esc(r.expected) : '') + '</b><br>actual <b>' + esc(val) + '</b></span>' +
        '<span class="rp-ets">' + (src ? esc(src.label) + '<br>as of ' + esc(fmtTime(src.as_of)) : 'no source') + '<br><span class="rp-fresh-' + esc(String(r.freshness || 'no_source').toLowerCase()) + '">' + esc(FR[r.freshness] || 'no source') + '</span></span></div>';
    }).join('');
    var used = {}; e.rows.forEach(function (r) { if (r.source_id) used[r.source_id] = true; }); (w.notes || []).forEach(function (n) { if (n.source_id) used[n.source_id] = true; });
    var notes = (w.notes || []).map(function (n) { var src = srcById[n.source_id]; return '<div class="rp-evitem"><span class="rp-ek">Work-order note</span><span class="rp-evv">' + esc(n.text) + '</span><span class="rp-ets">' + (src ? esc(src.label) : '') + '</span></div>'; }).join('');
    return '<details class="rp-ev" id="rp-ev"' + (open ? ' open' : '') + '><summary data-act="toggle-ev">What was checked <span class="rp-faint">(' + e.rows.length + ' facts · ' + Object.keys(used).length + ' sources)</span><span class="rp-chev" aria-hidden="true">' + (open ? '▾' : '▸') + '</span><kbd class="rp-kbd-inline">E</kbd></summary>' +
      '<div class="rp-ev-body">' + lines + notes +
      '<div class="rp-evsrc">' + Object.keys(used).map(function (k) { var s = srcById[k]; return '<span class="rp-srcpill">' + esc(s ? s.label + ' · ' + fmtTime(s.as_of) : k) + '</span>'; }).join('') + '</div>' +
      '<div class="rp-faint">A value is used only if its source has an as-of time at or after the work completion (' + esc(fmtTime(w.completed_at)) + '). Older or missing data is shown as UNKNOWN, never filled in.</div></div></details>';
  }
  function renderDock(ctx, id) {
    var s = ctx.session, e = s.evaluation(id), d = s.decision(id), fb = s.feedback(id);
    var primary = e.verdict === C.VERDICT.COMPLETE
      ? btn('accept', '✓', 'Accept — matches request', 'A', 'rp-act-primary') + btn('flag', '⚑', 'Flag instead', 'F', 'rp-act-flag')
      : btn('flag', '⚑', e.verdict === C.VERDICT.NEEDS_REVIEW ? 'Flag for lookup' : 'Flag for correction', 'F', 'rp-act-flag rp-act-primary-flag') + btn('accept', '✓', 'Accept anyway', 'A', '');
    var decided = d ? '<div class="rp-decided">' + dchip(d) + '<span class="rp-faint">at ' + esc(fmtTime(d.decided_at)) + (d.route ? ' · ' + esc(d.route) : '') + '</span>' +
      (d.note ? '<span class="rp-dnote">“' + esc(d.note) + '”</span>' : '') + '<button type="button" class="rp-link" data-act="undo" data-arg="' + esc(id) + '">Undo <kbd>U</kbd></button></div>' : '';
    return '<div class="rp-dock-h">Your decision on this work item</div>' + decided +
      '<div class="rp-actions">' + primary +
        btn('ask', '◆', 'Ask Replicant', '', '') +
        '<button type="button" class="rp-act rp-act-disabled" disabled aria-describedby="rp-gaiia-why"><span class="rp-ag">⧉</span>Open in Gaiia<span class="rp-fut">FUTURE</span></button>' +
        '<span class="rp-sr" id="rp-gaiia-why">Not available: Gaiia is not connected in Slice 1.</span>' +
        btn('next', '→', 'Next needing you', 'N', '') +
      '</div>' +
      '<div class="rp-dock-note">Read-only. Accept / Flag record your decision in this browser; they do not change Gaiia, Teams or billing.</div>' +
      renderFeedback(ctx, id, e, fb);
    function btn(act, g, label, key, cls) {
      return '<button type="button" class="rp-act ' + cls + '" data-act="' + act + '" data-arg="' + esc(id) + '"' + (key ? ' aria-keyshortcuts="' + key + '"' : '') + '><span class="rp-ag" aria-hidden="true">' + g + '</span>' + label + (key ? '<kbd>' + key + '</kbd>' : '') + '</button>';
    }
  }
  /* Feedback is about REPLICANT's verdict — independent from the decision on the work item. */
  function renderFeedback(ctx, id, e, fb) {
    var editing = ctx.feedbackEditing === id;
    var head = '<div class="rp-fbk" aria-label="Feedback on Replicant">' +
      '<div class="rp-fh">Was Replicant right? <span class="rp-faint">— separate from your decision</span></div>' +
      '<div class="rp-fq">Replicant said ' + vchip(e.verdict) + '</div>';
    if (fb && !editing) {
      return head + '<div class="rp-fsaved">' + (fb.feedback === 'CORRECT' ? '<span class="rp-fb-ok">✓ You marked it correct</span>' : '<span class="rp-fb-no">✗ You marked it wrong</span><span class="rp-dnote">“' + esc(fb.correction) + '”</span>') +
        '<button type="button" class="rp-link" data-act="fb-change" data-arg="' + esc(id) + '">Change</button></div>' + retainNote() + '</div>';
    }
    return head +
      '<div class="rp-frow"><button type="button" class="rp-fb-yes" data-act="fb-correct" data-arg="' + esc(id) + '" aria-pressed="' + (fb && fb.feedback === 'CORRECT' ? 'true' : 'false') + '">Correct</button>' +
      '<button type="button" class="rp-fb-no-btn" data-act="fb-wrong" data-arg="' + esc(id) + '" aria-pressed="' + (editing ? 'true' : 'false') + '">Wrong</button></div>' +
      (editing ? '<div class="rp-correct"><label for="rp-corr">What should it have noticed?</label>' +
        '<textarea id="rp-corr" maxlength="1000" placeholder="e.g. The static IP is on the business sub-account, which the snapshot does not include.">' + esc(ctx.correctionDraft || (fb ? fb.correction : '')) + '</textarea>' +
        (ctx.correctionError ? '<div class="rp-err">' + esc(ctx.correctionError) + '</div>' : '') +
        '<div class="rp-frow"><button type="button" class="rp-btn rp-btn-sm" data-act="fb-save" data-arg="' + esc(id) + '">Save correction</button><button type="button" class="rp-link" data-act="fb-cancel">Cancel</button></div></div>' : '') +
      retainNote() + '</div>';
    function retainNote() {
      return '<div class="rp-retain">Kept in this browser as a review example (work item, Replicant verdict, your feedback, your note). <b>Nothing is trained or tuned.</b> Any future use requires a separate, approved process.</div>';
    }
  }
  function renderAsk(ctx, w) {
    var st = ctx.analyst;
    return '<div class="rp-ask"><div class="rp-dock-h">Ask Replicant · ' + esc(w.work_order_id) + '</div>' +
      '<div class="rp-ask-off"><span class="rp-an rp-an-off">ANALYST: ' + esc(st.label) + '</span>' +
      '<p><b>Local analyst not connected in Slice 1.</b> There is no model to answer questions yet, so none is simulated here.</p>' +
      '<p>Everything Replicant concluded comes from the deterministic rules. The facts it compared and their sources are in <button type="button" class="rp-link" data-act="ask-evidence">What was checked</button>.</p></div>' +
      '<div class="rp-composer" aria-disabled="true"><textarea disabled placeholder="Ask about this service change… (available when a local analyst is connected)"></textarea><button type="button" class="rp-btn rp-btn-sm" disabled>Ask</button></div>' +
      '<button type="button" class="rp-btn rp-btn-ghost rp-btn-sm" data-act="ask-close">← Back to decision</button></div>';
  }
  function renderFlagDialog(ctx, id) {
    var e = ctx.session.evaluation(id), w = ctx.items[id];
    var reason = ctx.flagDraft != null ? ctx.flagDraft : e.summary;
    return '<div class="rp-ov" data-act="flag-cancel-ov"><div class="rp-modal" role="dialog" aria-modal="true" aria-labelledby="rp-flag-h">' +
      '<div class="rp-modal-h" id="rp-flag-h">⚑ Flag — ' + esc(w.customer.display_name) + ' · ' + esc(w.work_order_id) + '</div>' +
      '<div class="rp-modal-b"><p>Collects this work item for follow-up. <b>Nothing in Gaiia changes</b> — R0 does not perform the fix.</p>' +
      '<label for="rp-flag-reason">Reason (pre-filled from the rule summary; edit freely)</label><textarea id="rp-flag-reason" maxlength="1000">' + esc(reason) + '</textarea>' +
      '<label for="rp-flag-route">Route to</label><select id="rp-flag-route">' + ['Correction queue', 'Provisioning / dispatch', 'Billing', 'Lookup / needs information'].map(function (r) {
        var sel = (ctx.flagRoute || (e.verdict === 'NEEDS_REVIEW' ? 'Lookup / needs information' : 'Correction queue')) === r;
        return '<option' + (sel ? ' selected' : '') + '>' + r + '</option>'; }).join('') + '</select></div>' +
      '<div class="rp-modal-f"><button type="button" class="rp-btn rp-btn-ghost" data-act="flag-cancel">Cancel <kbd>Esc</kbd></button><button type="button" class="rp-btn rp-btn-flag" data-act="flag-confirm" data-arg="' + esc(id) + '">Flag &amp; next →</button></div>' +
    '</div></div>';
  }

  /* ---------------- SUMMARY (measured session facts only) ---------------- */
  function renderSummary(ctx) {
    var s = ctx.session, sm = s.summary(), c = sm.counts;
    var title = sm.complete ? 'Batch complete — ' + c.total + ' of ' + c.total + ' decided' : c.reviewed + ' of ' + c.total + ' decided · ' + c.remaining + ' remaining';
    var follow = sm.follow_up.map(function (f) {
      var w = ctx.items[f.work_item_id], x = V[f.verdict];
      return '<a class="rp-sum-row" href="#/item/' + esc(f.work_item_id) + '"><span class="rp-g rp-g-' + x.cls + '" aria-hidden="true">' + x.g + '</span>' +
        '<span class="rp-qc"><b>' + esc(w.customer.display_name) + '</b><span>' + esc(w.work_order_id) + ' · ' + esc(w.title) + '</span></span>' +
        '<span class="rp-outcome">' + (f.decision ? '⚑ Flagged → ' + esc(f.route) : 'Undecided') + '</span>' + vchip(f.verdict) + '</a>';
    }).join('') || '<div class="rp-empty">No follow-up items.</div>';
    return '<div class="rp-summary">' +
      '<div class="rp-sum-hero"><span class="rp-silk">' + (sm.complete ? '✓ ' : '') + esc(ctx.sourceDesc.label) + '</span><h1>' + title + '</h1>' +
        '<p>' + (ctx.source.fixture ? 'Measured in this browser session: opened ' : 'Durable review: decision session started ') + esc(fmtTime(sm.opened_at)) + (sm.last_decision_at ? ', last decision ' + esc(fmtTime(sm.last_decision_at)) + ' — <b>' + fmtDur(sm.elapsed_ms) + '</b> elapsed.' : ', no decisions yet.') + '</p></div>' +
      '<div class="rp-sum-stats">' +
        stat('done', c.accepted, 'Accepted') + stat('flag', c.flagged, 'Flagged') + stat('review', c.open.NEEDS_REVIEW, 'Needs review (undecided)') + stat('rem', c.remaining, 'Remaining') +
      '</div>' +
      '<div class="rp-sum-fb"><span class="rp-silk">Feedback on Replicant</span> ' + c.feedback_correct + ' marked correct · ' + c.feedback_wrong + ' marked wrong <span class="rp-faint">(kept locally; nothing trained)</span></div>' +
      '<div class="rp-qhead"><h2>Follow-up</h2><span class="rp-faint">' + sm.follow_up.length + ' item' + (sm.follow_up.length === 1 ? '' : 's') + ' flagged or not yet verified</span></div>' +
      '<div class="rp-sum-list">' + follow + '</div>' +
      '<div class="rp-sum-actions"><a class="rp-btn rp-btn-primary" href="#/queue">Back to queue</a>' +
        (ctx.source.fixture ? '<button type="button" class="rp-btn rp-btn-ghost" disabled>Export follow-up list · LOCAL SNAPSHOT only</button>' : '<button type="button" class="rp-btn rp-btn-ghost" data-act="export">Export follow-up list · JSON</button>') +
        (ctx.source.fixture ? '<button type="button" class="rp-btn rp-btn-ghost" data-act="reset">Reset this batch</button>' : '') + '</div>' +
      '<div class="rp-callout"><b>Nothing was changed.</b> Flagged items are collected here for action in Gaiia by a person. No time-saved or confidence figures are shown because none are measured.</div>' +
    '</div>';
    function stat(cls, n, lab) { return '<div class="rp-sstat rp-s-' + cls + '"><span class="rp-num">' + n + '</span><span class="rp-lab">' + lab + '</span></div>'; }
  }

  /* ---------------- CONNECTIONS (truthful) ---------------- */
  var CONNECTIONS = [
    { ico: 'G', name: 'Gaiia snapshot', what: 'Account & service state, work orders', state: 'FIXTURE · NOT CONNECTED', cls: 'fx', note: 'Slice 1 reads a fictional fixture, not Gaiia.' },
    { ico: 'G', name: 'Gaiia writes', what: 'Correct service, update work orders', state: 'FUTURE · NOT ENABLED', cls: 'fut', note: 'R0 is read-only.' },
    { ico: 'T', name: 'Microsoft Teams', what: 'Notify dispatch / send follow-ups', state: 'FUTURE · NOT CONNECTED', cls: 'fut', note: '' },
    { ico: '☎', name: 'Voice', what: 'Bounded phone workflows', state: 'FUTURE · NOT ENABLED', cls: 'fut', note: '' },
    { ico: '◆', name: 'Local analyst', what: 'Explanations and Ask Replicant', state: 'NOT CONNECTED', cls: 'off', note: 'Verdicts come from deterministic rules.' }
  ];
  function renderConnections(ctx) {
    return '<div class="rp-conns"><h1 class="rp-h1">Connections</h1>' +
      CONNECTIONS.map(function (c) {
        if (ctx && !ctx.source.fixture && c === CONNECTIONS[0]) c = { ico: 'G', name: 'Local snapshot', what: 'Imported account & service state, work orders', state: 'LOCAL SNAPSHOT · GAIIA NOT CONNECTED', cls: 'fx', note: 'Read-only imported facts. Durable local review.' };
        if (ctx && ctx.source.kind === 'GAIIA ACCOUNT READ' && c.name === 'Local snapshot') c = { ico: 'G', name: 'Gaiia account observations', what: 'Bounded account reads only', state: 'TAB CONNECTION UNVERIFIED', cls: 'off', note: 'Saved observations do not prove a current connection. Fact freshness unavailable. Check binding or read account above.' };
        return '<div class="rp-conn"><span class="rp-cico" aria-hidden="true">' + esc(c.ico) + '</span><div class="rp-cmain"><b>' + esc(c.name) + '</b><span>' + esc(c.what) + '</span></div>' +
          '<div class="rp-cstate"><span class="rp-cst rp-cst-' + c.cls + '">' + esc(c.state) + '</span>' + (c.note ? '<span class="rp-faint">' + esc(c.note) + '</span>' : '') + '</div></div>';
      }).join('') +
      (ctx && ctx.source.kind === 'GAIIA ACCOUNT READ' ? '<div class="rp-callout">Private binding and fixed account reads are available through the controls above. Saved state does not prove a connected tab. All sources remain read only.</div></div>' : '<div class="rp-callout"><b>No integration is live.</b> Each one appears here only as its true state. A connection becomes usable only after a separately approved slice; none is ever shown as operational before then.</div></div>');
  }

  var KEYS = [['N', 'Next item that needs you'], ['A', 'Accept this work item'], ['F', 'Flag this work item'], ['E', 'Show / hide what was checked'],
    ['J / K', 'Next / previous item in queue order'], ['U', 'Undo your last decision'], ['Q', 'Back to the queue'], ['?', 'This list'], ['Esc', 'Close dialog']];
  function renderHelp() {
    return '<div class="rp-ov" data-act="help-close-ov"><div class="rp-modal" role="dialog" aria-modal="true" aria-labelledby="rp-help-h"><div class="rp-modal-h" id="rp-help-h">Keyboard</div>' +
      '<div class="rp-modal-b"><dl class="rp-keys">' + KEYS.map(function (k) { return '<div><dt><kbd>' + k[0] + '</kbd></dt><dd>' + k[1] + '</dd></div>'; }).join('') + '</dl>' +
      '<p class="rp-faint">Single keys only, never with Ctrl / Alt / ⌘, and never while typing in a field — browser and system shortcuts are left alone.</p></div>' +
      '<div class="rp-modal-f"><button type="button" class="rp-btn" data-act="help-close">Close</button></div></div></div>';
  }

  /* ---------------- controller ---------------- */
  function createApp(mount, deps) {
    deps = deps || {};
    var source = deps.source, analyst = deps.analyst || root.ReplicantData.NullAnalyst();
    var errs = root.ReplicantData.validateWorkSource(source);
    if (errs.length) { mount.innerHTML = '<div class="rp-empty"><b>Work source rejected.</b> ' + esc(errs.join('; ')) + '</div>'; return null; }
    var desc = source.describe(), items = {}, list = source.listWorkItems(), sources = source.getSources(), sourcesById = {};
    if (!desc.fixture && !deps.durable) { mount.innerHTML = '<div class="rp-empty" role="alert"><b>DURABLE STORE UNAVAILABLE</b> Local snapshot review requires the durable local backend.</div>'; return null; }
    sources.forEach(function (s) { sourcesById[s.source_id] = s; });
    var nowIso = deps.now || null;
    var evals = list.map(function (w) { items[w.work_item_id] = w; return C.evaluate(w, source.getActualState(w), sources, nowIso); });
    var storeKey = 'replicant.r0.session.' + desc.batch_id;
    var restore = null; try { restore = !deps.durable && deps.storage ? JSON.parse(deps.storage.getItem(storeKey) || 'null') : null; } catch (e) { restore = null; }
    if (deps.durable) restore = deps.durable.state;
    var session = C.createSession(evals, { batch_id: desc.batch_id, clock: deps.clock, restore: restore });
    var ui = { route: 'queue', id: null, filter: 'all', evidenceOpen: false, askOpen: false, flagFor: null, flagDraft: null, flagRoute: null,
      feedbackEditing: null, correctionDraft: null, correctionError: null, help: false, lastDecided: null, busy: false, storeError: null };

    function persist() { if (deps.durable) return; try { if (deps.storage) deps.storage.setItem(storeKey, JSON.stringify(session.snapshot())); } catch (e) { /* fixture storage optional */ } }
    async function commit(type, id, payload, fixtureAction, success) {
      if (ui.busy || ui.storeError) return;
      if (!deps.durable) { fixtureAction(); persist(); success(); return; }
      ui.busy = true; draw();
      try {
        var saved = await deps.durable.mutate(type, id, payload);
        session = C.createSession(evals, { batch_id: desc.batch_id, restore: saved });
        ui.busy = false; success();
      } catch (err) {
        ui.busy = false; ui.storeError = 'SAVE NOT CONFIRMED — ' + err.message;
        draw();
      }
    }
    function ctx() {
      return { session: session, items: items, sourcesById: sourcesById, source: desc, sourceDesc: desc, analyst: analyst.status(), route: ui.route,
        filter: ui.filter, evidenceOpen: ui.evidenceOpen, askOpen: ui.askOpen, flagFor: ui.flagFor, flagDraft: ui.flagDraft, flagRoute: ui.flagRoute,
        feedbackEditing: ui.feedbackEditing, correctionDraft: ui.correctionDraft, correctionError: ui.correctionError };
    }
    function draw() {
      var c = ctx(), body;
      if (ui.route === 'item') body = renderReview(c, ui.id);
      else if (ui.route === 'summary') body = renderSummary(c);
      else if (ui.route === 'connections') body = renderConnections(c);
      else body = renderQueue(c);
      mount.innerHTML = renderSubbar(c) + (ui.storeError ? '<div class="rp-store-error" role="alert">' + esc(ui.storeError) + ' <button class="rp-btn rp-btn-sm" data-act="reconnect">Reload saved state</button></div>' : '') +
        (ui.busy ? '<div class="rp-store-error" role="status">Saving to durable local store…</div>' : '') + '<div class="rp-body">' + body + '</div>' + (ui.help ? renderHelp() : '') + '<div class="rp-toast" id="rp-toast" role="status" aria-live="polite"></div>';
      if (ui.busy || ui.storeError) mount.querySelectorAll('[data-act="accept"], [data-act="flag-confirm"], [data-act="fb-correct"], [data-act="fb-save"], [data-act="undo"]').forEach(function (b) { b.disabled = true; });
      paintToast();
      if (ui.flagFor) { var ta = mount.querySelector('#rp-flag-reason'); if (ta) ta.focus(); }
      else if (ui.feedbackEditing) { var ca = mount.querySelector('#rp-corr'); if (ca) ca.focus(); }
    }
    /* The toast survives the re-render that follows navigation (Accept/Flag advance to the next item). */
    var pendingToast = null;
    function toast(msg, cls, undoId) {
      pendingToast = { msg: msg, cls: cls || '', undoId: undoId || null, until: Date.now() + 3200 };
      paintToast();
      clearTimeout(toast._t); toast._t = setTimeout(function () { pendingToast = null; paintToast(); }, 3200);
    }
    function paintToast() {
      var t = mount.querySelector('#rp-toast'); if (!t) return;
      if (!pendingToast || Date.now() > pendingToast.until) { t.className = 'rp-toast'; t.innerHTML = ''; return; }
      t.className = 'rp-toast on' + (pendingToast.cls ? ' ' + pendingToast.cls : '');
      t.innerHTML = esc(pendingToast.msg) + (pendingToast.undoId ? ' <button type="button" class="rp-link" data-act="undo" data-arg="' + esc(pendingToast.undoId) + '">Undo <kbd>U</kbd></button>' : '');
    }
    function route() {
      var h = (root.location && root.location.hash) || '';
      var m = h.match(/^#\/item\/(.+)$/);
      ui.askOpen = false; ui.flagFor = null; ui.feedbackEditing = null; ui.correctionError = null; ui.flagDraft = null; ui.flagRoute = null;
      if (m) { ui.route = 'item'; ui.id = decodeURIComponent(m[1]); }
      else if (h === '#/summary') ui.route = 'summary';
      else if (h === '#/connections') ui.route = 'connections';
      else { ui.route = 'queue'; ui.id = null; }
      draw();
      var main = mount.querySelector('.rp-center, .rp-home-main, .rp-summary, .rp-conns'); if (main && deps.scroll !== false && root.scrollTo) root.scrollTo(0, 0);
    }
    function go(hash) { if (root.location.hash === hash) route(); else root.location.hash = hash; }
    function goNext(fromId) { var n = session.next(fromId || null); go(n ? '#/item/' + encodeURIComponent(n) : '#/summary'); }

    function accept(id) {
      commit('decision', id, { decision: C.DECISION.ACCEPTED }, function () { session.decide(id, C.DECISION.ACCEPTED, {}); }, function () {
        ui.lastDecided = id; goNext(id); toast('Accepted ' + items[id].work_order_id + ' · next item', '', id);
      });
    }
    function openFlag(id) { ui.flagFor = id; ui.flagDraft = null; ui.flagRoute = null; draw(); }
    function confirmFlag(id) {
      var reason = (mount.querySelector('#rp-flag-reason') || {}).value || '';
      var routeSel = (mount.querySelector('#rp-flag-route') || {}).value || 'Correction queue';
      if (!reason.trim()) { toast('Flag requires a reason.'); return; }
      commit('decision', id, { decision: C.DECISION.FLAGGED, note: reason.trim(), route: routeSel },
        function () { session.decide(id, C.DECISION.FLAGGED, { note: reason.trim(), route: routeSel }); }, function () {
          ui.lastDecided = id; ui.flagFor = null; goNext(id); toast('Flagged ' + items[id].work_order_id + ' → ' + routeSel + ' · next item', 'flag', id);
        });
    }
    function undo(id) {
      id = id || ui.lastDecided; if (!id) return;
      if (!session.decision(id)) return;
      commit('undo', id, {}, function () { session.undo(id); }, function () { go('#/item/' + encodeURIComponent(id)); toast('Decision undone for ' + items[id].work_order_id); });
    }
    function step(delta) {
      var o = session.order(), i = o.indexOf(ui.id);
      var j = i < 0 ? 0 : Math.min(o.length - 1, Math.max(0, i + delta));
      go('#/item/' + encodeURIComponent(o[j]));
    }

    mount.addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('[data-act]') : null; if (!b) return;
      var a = b.getAttribute('data-act'), arg = b.getAttribute('data-arg');
      if (a === 'filter') { ui.filter = arg; draw(); return; }
      if (a === 'accept') { accept(arg); return; }
      if (a === 'flag') { openFlag(arg); return; }
      if (a === 'flag-confirm') { confirmFlag(arg); return; }
      if (a === 'flag-cancel' || (a === 'flag-cancel-ov' && ev.target === b)) { ui.flagFor = null; draw(); return; }
      if (a === 'next') { goNext(arg); return; }
      if (a === 'undo') { undo(arg); return; }
      if (a === 'ask') { ui.askOpen = true; draw(); return; }
      if (a === 'ask-close') { ui.askOpen = false; draw(); return; }
      if (a === 'ask-evidence') { ui.askOpen = false; ui.evidenceOpen = true; draw(); var evd = mount.querySelector('#rp-ev'); if (evd && evd.scrollIntoView) evd.scrollIntoView({ block: 'start' }); return; }
      if (a === 'toggle-ev') { ev.preventDefault(); ui.evidenceOpen = !ui.evidenceOpen; draw(); return; }
      if (a === 'fb-correct') { commit('feedback', arg, { feedback: C.FEEDBACK.CORRECT }, function () { session.giveFeedback(arg, C.FEEDBACK.CORRECT); }, function () { ui.feedbackEditing = null; draw(); toast('Feedback kept locally: Replicant was correct'); }); return; }
      if (a === 'fb-wrong' || a === 'fb-change') { ui.feedbackEditing = arg; ui.correctionDraft = null; ui.correctionError = null; draw(); return; }
      if (a === 'fb-cancel') { ui.feedbackEditing = null; ui.correctionError = null; draw(); return; }
      if (a === 'fb-save') {
        var txt = (mount.querySelector('#rp-corr') || {}).value || '';
        if (!txt.trim()) { ui.correctionDraft = ''; ui.correctionError = 'Say briefly what it should have noticed.'; draw(); return; }
        commit('feedback', arg, { feedback: C.FEEDBACK.WRONG, correction: txt }, function () { session.giveFeedback(arg, C.FEEDBACK.WRONG, txt); }, function () { ui.feedbackEditing = null; ui.correctionError = null; draw(); toast('Correction kept locally — nothing is trained'); }); return;
      }
      if (a === 'help') { ui.help = true; draw(); return; }
      if (a === 'help-close' || (a === 'help-close-ov' && ev.target === b)) { ui.help = false; draw(); return; }
      if (a === 'reconnect') { root.location.reload(); return; }
      if (a === 'export') {
        if (!deps.export || ui.busy || ui.storeError) return;
        deps.export().then(function () { toast('Follow-up exported locally'); }).catch(function (err) { ui.storeError = 'EXPORT FAILED — ' + err.message; draw(); }); return;
      }
      if (a === 'reset') { if (deps.durable || !root.confirm('Reset fixture decisions and feedback in this browser?')) return; session = C.createSession(evals, { batch_id: desc.batch_id, clock: deps.clock }); persist(); go('#/queue'); toast('Batch decisions cleared in this browser'); return; }
    });
    mount.addEventListener('input', function (ev) {
      if (ev.target && ev.target.id === 'rp-corr') ui.correctionDraft = ev.target.value;
      if (ev.target && ev.target.id === 'rp-flag-reason') ui.flagDraft = ev.target.value;
    });
    mount.addEventListener('change', function (ev) { if (ev.target && ev.target.id === 'rp-flag-route') ui.flagRoute = ev.target.value; });

    function typing(t) { if (!t) return false; var n = (t.tagName || '').toLowerCase(); return n === 'input' || n === 'textarea' || n === 'select' || t.isContentEditable; }
    function onKey(ev) {
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;            // never intercept browser/system shortcuts
      if (ev.key === 'Escape') {
        if (ui.help) { ui.help = false; draw(); ev.preventDefault(); return; }
        if (ui.flagFor) { ui.flagFor = null; draw(); ev.preventDefault(); return; }
        if (ui.feedbackEditing) { ui.feedbackEditing = null; draw(); ev.preventDefault(); return; }
        if (ui.askOpen) { ui.askOpen = false; draw(); ev.preventDefault(); return; }
        return;
      }
      if (typing(ev.target) || ui.flagFor || ui.help) return;
      var k = ev.key, inItem = ui.route === 'item' && ui.id;
      var handled = true;
      if (k === '?') { ui.help = true; draw(); }
      else if (k === 'n' || k === 'N') goNext(inItem ? ui.id : null);
      else if ((k === 'a' || k === 'A') && inItem) accept(ui.id);
      else if ((k === 'f' || k === 'F') && inItem) openFlag(ui.id);
      else if ((k === 'e' || k === 'E') && inItem) { ui.evidenceOpen = !ui.evidenceOpen; draw(); }
      else if ((k === 'j' || k === 'J') && inItem) step(1);
      else if ((k === 'k' || k === 'K') && inItem) step(-1);
      else if (k === 'u' || k === 'U') undo(null);
      else if (k === 'q' || k === 'Q') go('#/queue');
      else handled = false;
      if (handled) ev.preventDefault();
    }
    (deps.keyTarget || root.document).addEventListener('keydown', onKey);
    if (root.addEventListener) root.addEventListener('hashchange', route);
    route();
    return { session: function () { return session; }, route: route, draw: draw, ui: ui, items: items };
  }

  var API = { renderQueue: renderQueue, renderReview: renderReview, renderSummary: renderSummary, renderConnections: renderConnections,
    renderSubbar: renderSubbar, renderAsk: renderAsk, renderDock: renderDock, renderFeedback: renderFeedback, renderEvidence: renderEvidence,
    renderHelp: renderHelp, KEYS: KEYS, CONNECTIONS: CONNECTIONS, createApp: createApp, esc: esc };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.ReplicantUI = API;
})(typeof window !== 'undefined' ? window : globalThis);
