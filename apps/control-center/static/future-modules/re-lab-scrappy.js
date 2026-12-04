/* AI NATION RE LAB R1 — Scrappy the Cyber-Badger (workbench-side presentation).
 *
 * Scrappy is the user-facing PERSONA of RE Lab's existing authorized local REINS analyst. He is
 * NOT a separate inference engine, not a cloud service, and not a second LLM backend. In an open
 * investigation he speaks through the real Case Fabric analyst (ask/challenge), with the module's
 * authorization, model routing, truth-typed claims, evidence citations, hypotheses, unknowns and
 * human-experiment approvals unchanged.
 *
 * TRUTH DISCIPLINE:
 *   - This file performs NO inference and NO network call. It wraps the existing conversation
 *     renderer and composer; the actual request goes through the frozen client (ask/challenge).
 *   - Scrappy never claims to have inspected a photo, measured a voltage, read serial output or
 *     operated an instrument. He only knows what reached the analyst through supported contracts
 *     (the case packet text and the operator's own typed question). The panel says so.
 *   - "Teach me" (BEGINNER/TECHNICAL) is a presentation preference. BEGINNER prepends a short
 *     instruction to the QUESTION TEXT only; it changes nothing about authorization or evidence.
 *   - The portrait is an original inline-SVG placeholder. Operator-supplied artwork is evaluated
 *     privately in WORK and is not embedded or published here; if an approved asset map is present
 *     (root.__SCRAPPY_ART[state] -> url) it is used instead.
 */
(function (root) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function arr(x) { return Array.isArray(x) ? x : []; }

  var STATES = ['normal', 'thinking', 'debugging', 'success', 'playful'];
  var STATE_WORD = { normal: 'Ready', thinking: 'Thinking…', debugging: 'Stuck on something', success: 'Verified', playful: 'Having fun' };
  var GLOW = { normal: '#4fd0c0', thinking: '#6fb2d8', debugging: '#e2a547', success: '#8fbf9f', playful: '#b39ddb' };

  function eyes(state) {
    if (state === 'success') return '<path d="M23 30 q3 -4 6 0" fill="none" stroke="#141517" stroke-width="2.2" stroke-linecap="round"/><path d="M35 30 q3 -4 6 0" fill="none" stroke="#141517" stroke-width="2.2" stroke-linecap="round"/>';
    if (state === 'playful') return '<path d="M23 29 q3 -3 6 0" fill="none" stroke="#141517" stroke-width="2.2" stroke-linecap="round"/><circle cx="38" cy="30" r="2.6" fill="#141517"/>';
    if (state === 'thinking') return '<circle cx="26" cy="29" r="2.5" fill="#141517"/><circle cx="38" cy="30" r="2.5" fill="#141517"/><circle cx="27.1" cy="28" r=".8" fill="#fff"/>';
    if (state === 'debugging') return '<circle cx="26" cy="31" r="2.4" fill="#141517"/><circle cx="38" cy="31" r="2.4" fill="#141517"/>';
    return '<circle cx="26" cy="30" r="2.7" fill="#141517"/><circle cx="38" cy="30" r="2.7" fill="#141517"/><circle cx="27.1" cy="29" r=".8" fill="#fff"/><circle cx="39.1" cy="29" r=".8" fill="#fff"/>';
  }
  function brows(state) {
    if (state === 'debugging') return '<path d="M22 24 l7 2 M42 24 l-7 2" stroke="#1b1c1e" stroke-width="2" stroke-linecap="round"/>';
    if (state === 'thinking') return '<path d="M22 24 l7 -1" stroke="#1b1c1e" stroke-width="2" stroke-linecap="round"/>';
    return '';
  }
  function mouth(state) {
    if (state === 'success') return '<path d="M26 39 q6 6 12 0" fill="#141517"/>';
    if (state === 'debugging') return '<path d="M27 41 q5 -2 10 0" fill="none" stroke="#141517" stroke-width="2" stroke-linecap="round"/>';
    if (state === 'playful') return '<path d="M27 39 q5 4 10 0" fill="none" stroke="#141517" stroke-width="2"/><path d="M31 41 q2 3 4 0 z" fill="#e0645a"/>';
    if (state === 'thinking') return '<path d="M29 41 h6" stroke="#141517" stroke-width="2" stroke-linecap="round"/>';
    return '<path d="M28 40 q4 3 8 0" fill="none" stroke="#141517" stroke-width="2" stroke-linecap="round"/>';
  }

  /* Compact original badger portrait. Decorative; the adjacent text carries the real state. */
  function portrait(state, size) {
    state = STATES.indexOf(state) >= 0 ? state : 'normal';
    size = size || 48;
    var art = root.__SCRAPPY_ART && root.__SCRAPPY_ART[state];
    if (art) return '<img class="rs-portrait" width="' + size + '" height="' + size + '" alt="Scrappy (' + esc(STATE_WORD[state]) + ')" src="' + esc(art) + '">';
    var g = GLOW[state];
    return '' +
      '<svg class="rs-portrait" width="' + size + '" height="' + size + '" viewBox="0 0 64 64" role="img" aria-label="Scrappy the Cyber-Badger, ' + esc(STATE_WORD[state]) + '" focusable="false">' +
        '<circle cx="32" cy="34" r="22" fill="' + g + '" opacity=".12"/>' +
        '<path d="M16 16 l6 10 -11 2 z" fill="#2b2d31"/><path d="M48 16 l-6 10 11 2 z" fill="#2b2d31"/>' +
        '<path d="M14 34 q0 -18 18 -18 q18 0 18 18 q0 16 -18 16 q-18 0 -18 -16 z" fill="#2b2d31"/>' +
        '<path d="M26 18 q6 -3 12 0 l-3 24 q-3 3 -6 0 z" fill="#e7e4dc"/>' +
        '<path d="M27 40 q5 5 10 0 l-2 6 q-3 3 -6 0 z" fill="#b7b4ac"/>' +
        brows(state) + eyes(state) +
        '<path d="M30 37 h4 l-2 3 z" fill="#141517"/>' + mouth(state) +
        '<path d="M18 49 q14 8 28 0" fill="none" stroke="' + g + '" stroke-width="2.4" stroke-linecap="round" opacity=".85"/>' +
        '<circle cx="32" cy="52" r="1.8" fill="' + g + '"/>' +
      '</svg>';
  }

  /* Derive portrait state from REAL case state, truthfully. "success" only when an action or
   * experiment actually completed; "debugging" only on a real error/degraded signal. */
  function deriveState(st) {
    if (st && st.hw && st.hw.scrappyPlayful) return 'playful';
    if (st && st.asking) return 'thinking';
    if (st && (st.actionError || st.composerError)) return 'debugging';
    var packet = st && st.context && st.context.packet ? st.context.packet : {};
    var turns = arr(st && st.conversation);
    var last = turns[turns.length - 1] || {};
    var lastKind = String(last.kind || '').toUpperCase();
    if (lastKind === 'ACTION_RESULT' && String(last.status || '').toUpperCase() === 'COMPLETE') return 'success';
    if (lastKind === 'HUMAN_EXPERIMENT') return 'success';
    if (String(packet.state || '').toUpperCase() === 'DEGRADED') return 'debugging';
    return 'normal';
  }

  /* Identity from the REAL analyst turn (persona label + the actual served model/node). Never
   * invents a model; before any analyst reply it says capacity is acquired on demand. */
  function identityLine(st) {
    var turns = arr(st && st.conversation).filter(function (t) { return String(t.kind).toUpperCase() === 'ANALYST' && t.analyst; });
    var a = turns.length ? turns[turns.length - 1].analyst : null;
    if (a && a.served_model) {
      return 'Last recorded analyst · <b>' + esc(a.served_model) + '</b>' + (a.node ? ' on ' + esc(a.node) : ' · node not reported') +
        (a.routing_mode ? ' · ' + esc(a.routing_mode) : '');
    }
    return 'Scrappy is a persona of RE Lab’s authorized local analyst. Capacity is acquired only when you Ask or Challenge.';
  }

  /* Teach-me maps to the contract's analyst `mode` (framing only), and BEGINNER also prepends a
   * short instruction to the QUESTION TEXT. Neither changes authorization or evidence rules. */
  var TEACH = {
    BEGINNER: { label: 'Beginner', mode: 'GENERAL', hint: 'Scrappy explains terms, why each step matters, what to expect and any precautions.',
      prefix: 'Please answer for a beginner: explain the terms, why it matters, what result to expect, and any safety precautions. Question: ' },
    TECHNICAL: { label: 'Technical', mode: 'FAST_TECHNICAL', hint: 'Concise expert-level guidance.', prefix: '' }
  };
  function teachModeContract(teach) { return (TEACH[teach] || TEACH.BEGINNER).mode; }
  function applyTeach(teach, question) {
    var m = TEACH[teach] || TEACH.BEGINNER;
    return m.prefix ? (m.prefix + question) : question;
  }
  /* The frozen analyst contract caps the entire question at 2048 UTF-8 bytes, including framing.
   * Keep the operator's draft intact and explain the limit before an avoidable refused request. */
  function questionError(teach, question) {
    var framed = applyTeach(teach, question);
    var bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(framed).length : unescape(encodeURIComponent(framed)).length;
    if (bytes <= 2048) return null;
    return 'Your question is too long in ' + ((TEACH[teach] || TEACH.BEGINNER).label) + ' mode. Shorten it' +
      (teach === 'TECHNICAL' ? '' : ' or choose Technical') + '; your draft has been kept.';
  }

  /* The analyst panel: Scrappy header (portrait + identity + teach-me) over the EXISTING Case
   * Fabric conversation renderer. R is the case render API; it owns the conversation + claims. */
  function renderAnalystPanel(st, R) {
    var teach = (st.hw && st.hw.teach) || 'BEGINNER';
    var state = root.AINationFieldStation ? 'normal' : deriveState(st);
    /* Unified R0: when the host runs the Living Avatar, the portrait and state word come from the
     * avatar's static projection of CURRENT adopted host state (no SUCCESS from transcript
     * history); the host re-attaches its persistent avatar into the slot after each draw. */
    var AV = root.__RC_UNIFIED_AVATAR && root.AINationRELabAvatar;
    var proj = AV ? AV.deriveInCaseState(st) : null;
    var teachBtns = Object.keys(TEACH).map(function (k) {
      return '<button type="button" class="rs-teach-b' + (teach === k ? ' on' : '') + '" data-act="scrappy-teach" data-arg="' + k + '" aria-pressed="' + (teach === k ? 'true' : 'false') + '">' + esc(TEACH[k].label) + '</button>';
    }).join('');
    return '<div class="rh-panel rs-analyst">' +
      '<div class="rs-head">' +
        (proj ? '<span class="rc-uni-avatar-slot" data-uni-avatar-slot="incase"></span>'
          : '<button type="button" class="rs-portrait-btn" data-act="scrappy-wink" title="Scrappy">' + portrait(state, 52) + '</button>') +
        '<div class="rs-head-main">' +
          '<div class="rs-name">Scrappy <span class="rs-kind">the Cyber-Badger</span> ' + (proj ? '<span class="rs-state rs-' + proj.state + '" data-uni-state-word>' + esc(AV.labelFor(proj.state, proj.info)) + '</span>' : '<span class="rs-state rs-' + state + '">' + esc(STATE_WORD[state]) + '</span>') + '</div>' +
          '<div class="rs-ident">' + identityLine(st) + '</div>' +
          '<div class="rs-teach"><span class="rs-teach-k">Explanation level:</span>' + teachBtns +
            '<span class="rs-teach-hint">' + esc((TEACH[teach] || TEACH.BEGINNER).hint) + '</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="rh-banner info rs-honesty">Scrappy only knows what reached the analyst through supported contracts — the case packet and your typed question. ' +
        'He has <b>not</b> seen your photographs, measured any voltage, or read serial output unless you recorded it as evidence or pasted it into a question. ' +
        'He marks each statement as observed, derived, inferred or unknown.</div>' +
      R.renderConversationTab(st) +
    '</div>';
  }

  var API = {
    STATES: STATES, STATE_WORD: STATE_WORD, TEACH: TEACH,
    portrait: portrait, deriveState: deriveState, identityLine: identityLine,
    teachModeContract: teachModeContract, applyTeach: applyTeach, questionError: questionError, renderAnalystPanel: renderAnalystPanel
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationScrappy = API;
})(typeof window !== 'undefined' ? window : globalThis);
