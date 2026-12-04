/* AI NATION · REPLICANT R0 — SERVICE CHANGE AUDITOR · core (Slice 1).
 *
 * Pure, deterministic, unit-testable. No DOM, no network, no model.
 *
 *   compareCheck()   one requested attribute vs the actual fact  → MATCH | MISMATCH | MISSING | UNKNOWN
 *   compareItem()    every check of a work item                    → rows[]
 *   aggregate()      rows                                          → COMPLETE | NEEDS_ATTENTION | NEEDS_REVIEW
 *   summarize()      deterministic rule summary (NOT model text)
 *   createSession()  operator DECISIONS and Replicant FEEDBACK, kept SEPARATE, plus batch counts / next / summary
 *
 * THE MODEL DOES NOT DECIDE WHETHER A SERVICE CHANGE IS CORRECT. These rules do.
 * A future local analyst may explain or answer questions over these results; it never sets a row state.
 */
(function (root) {
  'use strict';

  var ROW = Object.freeze({ MATCH: 'MATCH', MISMATCH: 'MISMATCH', MISSING: 'MISSING', UNKNOWN: 'UNKNOWN' });
  var VERDICT = Object.freeze({ COMPLETE: 'COMPLETE', NEEDS_ATTENTION: 'NEEDS_ATTENTION', NEEDS_REVIEW: 'NEEDS_REVIEW' });
  var ACTION = Object.freeze({ ADD: 'ADD', REMOVE: 'REMOVE', CHANGE: 'CHANGE', NO_CHANGE: 'NO_CHANGE' });
  var FACT = Object.freeze({ PRESENT: 'PRESENT', ABSENT: 'ABSENT', UNAVAILABLE: 'UNAVAILABLE' });
  var FRESH = Object.freeze({ FRESH: 'FRESH', STALE: 'STALE', UNAVAILABLE: 'UNAVAILABLE', NO_SOURCE: 'NO_SOURCE' });
  var DECISION = Object.freeze({ ACCEPTED: 'ACCEPTED', FLAGGED: 'FLAGGED' });
  var FEEDBACK = Object.freeze({ CORRECT: 'CORRECT', WRONG: 'WRONG' });

  function norm(v) { return v === null || v === undefined ? null : String(v).trim().toLowerCase(); }
  function t(iso) { var n = Date.parse(iso); return isNaN(n) ? null : n; }

  /* ---------------- freshness ----------------
   * A source is usable for a work item only if it reports an as_of time AND that time is not earlier than
   * the work order's completion time (a snapshot taken before the work finished cannot show its result).
   * If the source declares max_age_hours and the evaluation clock is supplied, older data is STALE too. */
  function freshness(source, item, nowIso) {
    if (!source) return FRESH.NO_SOURCE;
    if (source.available === false) return FRESH.UNAVAILABLE;
    var asOf = t(source.as_of);
    if (asOf === null) return FRESH.UNAVAILABLE;
    var done = item && t(item.completed_at);
    if (done !== null && done !== undefined && asOf < done) return FRESH.STALE;
    if (source.max_age_hours != null && nowIso) {
      var now = t(nowIso);
      if (now !== null && now - asOf > source.max_age_hours * 3600 * 1000) return FRESH.STALE;
    }
    return FRESH.FRESH;
  }

  /* ---------------- one check ----------------
   * check: { check_id, attribute, label, action, expected, display_expected, required }
   * fact:  { attribute, status: PRESENT|ABSENT|UNAVAILABLE, value, display, source_id } | undefined
   * Rules (in order):
   *   U1 no fact for the attribute                          → UNKNOWN  (not reported by any source)
   *   U2 fact.status UNAVAILABLE                            → UNKNOWN  (source could not provide it)
   *   U3 fact's source is missing / unavailable / STALE     → UNKNOWN  (never judge from data that cannot show the result)
   *   U4 PRESENT but no value                               → UNKNOWN
   *   ADD / CHANGE   ABSENT → MISSING · value == expected → MATCH · otherwise → MISMATCH
   *   REMOVE         ABSENT → MATCH   · PRESENT → MISMATCH (still present)
   *   NO_CHANGE      expected null:  ABSENT → MATCH, PRESENT → MISMATCH (something appeared)
   *                  expected value: PRESENT & equal → MATCH · PRESENT & different → MISMATCH · ABSENT → MISMATCH (removed)
   * Values compare after trim + lower-case. */
  function compareCheck(check, fact, source, item, nowIso) {
    var out = { check_id: check.check_id, attribute: check.attribute, label: check.label, action: check.action,
      expected: check.expected === undefined ? null : check.expected, display_expected: check.display_expected,
      required: check.required !== false, fact: fact || null, source_id: fact ? fact.source_id || null : null,
      freshness: null, state: null, reason: '' };
    if (!fact) { out.freshness = FRESH.NO_SOURCE; return set(out, ROW.UNKNOWN, 'Not reported by any source.'); }
    out.freshness = freshness(source, item, nowIso);
    if (fact.status === FACT.UNAVAILABLE) return set(out, ROW.UNKNOWN, 'The source could not provide this value.');
    if (out.freshness === FRESH.NO_SOURCE) return set(out, ROW.UNKNOWN, 'The value has no traceable source.');
    if (out.freshness === FRESH.UNAVAILABLE) return set(out, ROW.UNKNOWN, 'The source is unavailable or has no as-of time.');
    if (out.freshness === FRESH.STALE) return set(out, ROW.UNKNOWN, 'The source predates the work completion, so it cannot show the result.');
    if (fact.status === FACT.PRESENT && (fact.value === null || fact.value === undefined || fact.value === ''))
      return set(out, ROW.UNKNOWN, 'Reported present without a value.');
    var present = fact.status === FACT.PRESENT, absent = fact.status === FACT.ABSENT;
    var equal = present && norm(fact.value) === norm(check.expected);
    switch (check.action) {
      case ACTION.ADD:
      case ACTION.CHANGE:
        if (absent) return set(out, ROW.MISSING, 'Requested, but the account shows none.');
        return equal ? set(out, ROW.MATCH, 'Actual value matches the request.') : set(out, ROW.MISMATCH, 'Actual value differs from the request.');
      case ACTION.REMOVE:
        return absent ? set(out, ROW.MATCH, 'Removed as requested.') : set(out, ROW.MISMATCH, 'Still present after a requested removal.');
      case ACTION.NO_CHANGE:
        if (check.expected === null || check.expected === undefined)
          return absent ? set(out, ROW.MATCH, 'Unchanged (none before, none now).') : set(out, ROW.MISMATCH, 'Something appeared that was not requested.');
        if (absent) return set(out, ROW.MISMATCH, 'Expected to stay unchanged, but it is gone.');
        return equal ? set(out, ROW.MATCH, 'Unchanged, as expected.') : set(out, ROW.MISMATCH, 'Changed, but no change was requested.');
      default:
        return set(out, ROW.UNKNOWN, 'Unrecognised requested action.');
    }
  }
  function set(o, s, r) { o.state = s; o.reason = r; return o; }

  /* ---------------- one work item ---------------- */
  function compareItem(item, actual, sources, nowIso) {
    var byId = {}; (sources || []).forEach(function (s) { byId[s.source_id] = s; });
    return (item.checks || []).map(function (c) {
      var f = actual ? actual[c.attribute] : undefined;
      return compareCheck(c, f, f ? byId[f.source_id] : undefined, item, nowIso);
    });
  }

  /* ---------------- aggregate verdict ----------------
   * Over REQUIRED rows only (required:false rows are shown but never change the verdict):
   *   A1 any MISMATCH or MISSING        → NEEDS_ATTENTION
   *   A2 else any UNKNOWN               → NEEDS_REVIEW
   *   A3 else (all MATCH, ≥1 row)       → COMPLETE
   *   A4 no required rows at all        → NEEDS_REVIEW (nothing could be verified)
   * NO_CHANGE rows count like any other required row: an unrequested side effect is a real discrepancy. */
  function aggregate(rows) {
    var req = (rows || []).filter(function (r) { return r.required !== false; });
    if (!req.length) return VERDICT.NEEDS_REVIEW;
    if (req.some(function (r) { return r.state === ROW.MISMATCH || r.state === ROW.MISSING; })) return VERDICT.NEEDS_ATTENTION;
    if (req.some(function (r) { return r.state === ROW.UNKNOWN; })) return VERDICT.NEEDS_REVIEW;
    return VERDICT.COMPLETE;
  }

  /* Truthful certainty word — no percentages (no calibrated score exists). */
  function certainty(verdict) {
    return verdict === VERDICT.NEEDS_REVIEW ? 'MISSING INFORMATION' : 'CONFIRMED BY RULES';
  }

  /* Deterministic rule summary (template text over the rows — NOT model output). */
  function summarize(rows, verdict) {
    var bad = rows.filter(function (r) { return r.required !== false && (r.state === ROW.MISMATCH || r.state === ROW.MISSING); });
    var unk = rows.filter(function (r) { return r.required !== false && r.state === ROW.UNKNOWN; });
    var ok = rows.filter(function (r) { return r.state === ROW.MATCH; });
    var parts = [];
    if (verdict === VERDICT.COMPLETE) return 'All ' + ok.length + ' requested check' + (ok.length === 1 ? '' : 's') + ' match the current account state.';
    if (bad.length) parts.push(bad.map(function (r) { return r.label + ': ' + r.reason.replace(/\.$/, '').toLowerCase(); }).join('; ') + '.');
    if (unk.length) parts.push('Could not verify ' + unk.map(function (r) { return r.label; }).join(', ') + ' — ' + unk[0].reason.replace(/\.$/, '').toLowerCase() + '.');
    if (ok.length) parts.push(ok.length + ' other check' + (ok.length === 1 ? '' : 's') + ' match.');
    return parts.join(' ');
  }

  /* Evaluate a whole item once (pure). */
  function evaluate(item, actual, sources, nowIso) {
    var rows = compareItem(item, actual, sources, nowIso);
    var verdict = aggregate(rows);
    return { work_item_id: item.work_item_id, rows: rows, verdict: verdict, certainty: certainty(verdict), summary: summarize(rows, verdict) };
  }

  /* ---------------- session: decisions and feedback, SEPARATE ----------------
   * decisions[id] = { decision: ACCEPTED|FLAGGED, note, route, replicant_verdict, decided_at }   — what the operator did with the WORK ITEM
   * feedback[id]  = { feedback: CORRECT|WRONG, correction, replicant_verdict, work_item_id, at } — whether REPLICANT was right
   * A flagged item can carry CORRECT feedback; an accepted item can carry WRONG feedback. Neither implies the other. */
  function createSession(evals, opts) {
    opts = opts || {};
    var clock = opts.clock || function () { return new Date().toISOString(); };
    var order = evals.map(function (e) { return e.work_item_id; });
    var byId = {}; evals.forEach(function (e) { byId[e.work_item_id] = e; });
    var st = { batch_id: opts.batch_id || null, opened_at: opts.opened_at || clock(), decisions: {}, feedback: {}, first_decision_at: null, last_decision_at: null };
    if (opts.restore && opts.restore.batch_id === st.batch_id) {
      st.opened_at = opts.restore.opened_at || st.opened_at;
      st.decisions = scrub(opts.restore.decisions); st.feedback = scrub(opts.restore.feedback);
      st.first_decision_at = opts.restore.first_decision_at || null; st.last_decision_at = opts.restore.last_decision_at || null;
    }
    function scrub(m) { var o = {}; Object.keys(m || {}).forEach(function (k) { if (byId[k]) o[k] = m[k]; }); return o; }
    function need(id) { if (!byId[id]) throw new Error('unknown work item ' + id); }

    function decide(id, decision, extra) {
      need(id);
      if (decision !== DECISION.ACCEPTED && decision !== DECISION.FLAGGED) throw new Error('bad decision ' + decision);
      extra = extra || {};
      var now = clock();
      st.decisions[id] = { decision: decision, note: extra.note || '', route: decision === DECISION.FLAGGED ? (extra.route || 'Correction queue') : null,
        replicant_verdict: byId[id].verdict, decided_at: now };
      if (!st.first_decision_at) st.first_decision_at = now;
      st.last_decision_at = now;
      return st.decisions[id];
    }
    function undo(id) { need(id); var had = !!st.decisions[id]; delete st.decisions[id]; return had; }
    function giveFeedback(id, kind, correction) {
      need(id);
      if (kind !== FEEDBACK.CORRECT && kind !== FEEDBACK.WRONG) throw new Error('bad feedback ' + kind);
      if (kind === FEEDBACK.WRONG && !String(correction || '').trim()) throw new Error('WRONG feedback needs a correction note');
      st.feedback[id] = { work_item_id: id, feedback: kind, correction: kind === FEEDBACK.WRONG ? String(correction).trim() : '',
        replicant_verdict: byId[id].verdict, at: clock() };
      return st.feedback[id];
    }
    function clearFeedback(id) { need(id); delete st.feedback[id]; }

    function counts() {
      var c = { total: order.length, reviewed: 0, remaining: 0, accepted: 0, flagged: 0,
        verdict: { COMPLETE: 0, NEEDS_ATTENTION: 0, NEEDS_REVIEW: 0 },
        open: { COMPLETE: 0, NEEDS_ATTENTION: 0, NEEDS_REVIEW: 0 }, feedback_correct: 0, feedback_wrong: 0 };
      order.forEach(function (id) {
        var v = byId[id].verdict; c.verdict[v]++;
        var d = st.decisions[id];
        if (d) { c.reviewed++; if (d.decision === DECISION.ACCEPTED) c.accepted++; else c.flagged++; }
        else { c.remaining++; c.open[v]++; }
        var f = st.feedback[id]; if (f) { if (f.feedback === FEEDBACK.CORRECT) c.feedback_correct++; else c.feedback_wrong++; }
      });
      return c;
    }

    /* Next: the next UNDECIDED item after `fromId` (wrapping) that needs a human — NEEDS_ATTENTION or
     * NEEDS_REVIEW — and only when none of those remain, the next undecided COMPLETE item. null = batch done. */
    function next(fromId) {
      var start = fromId ? order.indexOf(fromId) : -1;
      var seq = []; for (var i = 1; i <= order.length; i++) seq.push(order[(start + i + order.length) % order.length]);
      if (start < 0) seq = order.slice();
      var open = seq.filter(function (id) { return !st.decisions[id]; });
      var human = open.filter(function (id) { return byId[id].verdict !== VERDICT.COMPLETE; });
      return human[0] || open[0] || null;
    }
    function elapsedMs() {
      if (!st.first_decision_at || !st.last_decision_at) return 0;
      return Math.max(0, t(st.last_decision_at) - t(st.opened_at));
    }
    function summary() {
      var c = counts();
      var follow = order.filter(function (id) {
        var d = st.decisions[id]; return (d && d.decision === DECISION.FLAGGED) || (!d && byId[id].verdict !== VERDICT.COMPLETE);
      }).map(function (id) { var d = st.decisions[id]; return { work_item_id: id, verdict: byId[id].verdict, decision: d ? d.decision : null, route: d ? d.route : null, note: d ? d.note : '' }; });
      return { batch_id: st.batch_id, counts: c, complete: c.remaining === 0, elapsed_ms: elapsedMs(), opened_at: st.opened_at,
        first_decision_at: st.first_decision_at, last_decision_at: st.last_decision_at, follow_up: follow };
    }
    /* Retained review examples (for a FUTURE, separately approved process — nothing trains here). */
    function feedbackExamples() {
      return Object.keys(st.feedback).map(function (id) { var f = st.feedback[id]; return { work_item_id: id, rows: byId[id].rows.map(function (r) { return { attribute: r.attribute, action: r.action, expected: r.expected, actual: r.fact ? r.fact.value : null, state: r.state }; }), replicant_verdict: f.replicant_verdict, feedback: f.feedback, correction: f.correction, approved_for_training: false }; });
    }
    function snapshot() { return JSON.parse(JSON.stringify(st)); }

    return { decide: decide, undo: undo, giveFeedback: giveFeedback, clearFeedback: clearFeedback, counts: counts, next: next,
      summary: summary, elapsedMs: elapsedMs, feedbackExamples: feedbackExamples, snapshot: snapshot,
      decision: function (id) { return st.decisions[id] || null; }, feedback: function (id) { return st.feedback[id] || null; },
      order: function () { return order.slice(); }, evaluation: function (id) { return byId[id] || null; } };
  }

  var API = { ROW: ROW, VERDICT: VERDICT, ACTION: ACTION, FACT: FACT, FRESH: FRESH, DECISION: DECISION, FEEDBACK: FEEDBACK,
    freshness: freshness, compareCheck: compareCheck, compareItem: compareItem, aggregate: aggregate, certainty: certainty,
    summarize: summarize, evaluate: evaluate, createSession: createSession };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.ReplicantCore = API;
})(typeof window !== 'undefined' ? window : globalThis);
