/* AI NATION · REPLICANT VOICE R0 — live call console · core (frontend skeleton).
 *
 * Pure and deterministic: no DOM, no network, no audio, no model. Defines
 *   - the CALL STATE MACHINE a future telephony backend maps its events onto,
 *   - the TAKEOVER safety states derived from it,
 *   - the SAFE REASONING CONTRACT (structured operator-facing summaries only — never raw chain-of-thought),
 *   - the ADAPTER CONTRACTS (call, transcript, reasoning, coach, customer context, voice profile, tools, audit)
 *     and a validator every adapter must pass before the console will use it.
 * R0 ships FIXTURE / NULL adapters only (replicant-voice-fixture.js).
 */
(function (root) {
  'use strict';

  /* ---------------- call state machine ----------------
   * phase  : IDLE · RINGING · AI_ACTIVE · CUSTOMER_SPEAKING · REPLICANT_SPEAKING · HOLD ·
   *          TAKEOVER_ACTIVATING · TAKEOVER_ACTIVE · CALL_ENDED · DEGRADED
   * owner  : NONE · REPLICANT · TRANSFERRING · HUMAN      — who owns the customer-facing audio
   * resume : phase to return to after HOLD / DEGRADED     — so a hold or a link drop never loses ownership
   * muted  : operator microphone muted (meaningful once the human owns the call)                       */
  var PHASE = Object.freeze({
    IDLE: 'IDLE', RINGING: 'RINGING', AI_ACTIVE: 'AI_ACTIVE', CUSTOMER_SPEAKING: 'CUSTOMER_SPEAKING',
    REPLICANT_SPEAKING: 'REPLICANT_SPEAKING', HOLD: 'HOLD', TAKEOVER_ACTIVATING: 'TAKEOVER_ACTIVATING',
    TAKEOVER_ACTIVE: 'TAKEOVER_ACTIVE', CALL_ENDED: 'CALL_ENDED', DEGRADED: 'DEGRADED'
  });
  var OWNER = Object.freeze({ NONE: 'NONE', REPLICANT: 'REPLICANT', TRANSFERRING: 'TRANSFERRING', HUMAN: 'HUMAN' });
  var EVENT = Object.freeze({
    RING: 'RING', ANSWER: 'ANSWER', CUSTOMER_SPEECH: 'CUSTOMER_SPEECH', REPLICANT_SPEECH: 'REPLICANT_SPEECH',
    SILENCE: 'SILENCE', HOLD: 'HOLD', RESUME: 'RESUME', TAKEOVER: 'TAKEOVER', TAKEOVER_CONFIRMED: 'TAKEOVER_CONFIRMED',
    TAKEOVER_FAILED: 'TAKEOVER_FAILED', LINK_LOST: 'LINK_LOST', LINK_RESTORED: 'LINK_RESTORED', MUTE: 'MUTE',
    UNMUTE: 'UNMUTE', HANGUP: 'HANGUP'
  });
  var AI_LIVE = [PHASE.AI_ACTIVE, PHASE.CUSTOMER_SPEAKING, PHASE.REPLICANT_SPEAKING];
  var LIVE = AI_LIVE.concat([PHASE.HOLD, PHASE.TAKEOVER_ACTIVATING, PHASE.TAKEOVER_ACTIVE, PHASE.DEGRADED]);

  function initial() { return { phase: PHASE.IDLE, owner: OWNER.NONE, resume: null, muted: false, reason: '' }; }
  function is(list, p) { return list.indexOf(p) >= 0; }
  function ownerFor(phase, prevOwner) {
    if (is(AI_LIVE, phase)) return OWNER.REPLICANT;
    if (phase === PHASE.TAKEOVER_ACTIVATING) return OWNER.TRANSFERRING;
    if (phase === PHASE.TAKEOVER_ACTIVE) return OWNER.HUMAN;
    if (phase === PHASE.HOLD || phase === PHASE.DEGRADED) return prevOwner;
    return OWNER.NONE;
  }
  function next(s, phase, extra) {
    var o = { phase: phase, owner: ownerFor(phase, s.owner), resume: s.resume, muted: s.muted, reason: '' };
    if (extra) Object.keys(extra).forEach(function (k) { o[k] = extra[k]; });
    return o;
  }

  /* transition(state, event) → new state. Events that do not apply leave the state unchanged and set `rejected`. */
  function transition(s, ev) {
    s = s || initial();
    var p = s.phase, reject = function (why) { var o = next(s, p); o.owner = s.owner; o.rejected = ev + ': ' + why; return o; };
    switch (ev) {
      case EVENT.RING: return p === PHASE.IDLE ? next(s, PHASE.RINGING) : reject('only from IDLE');
      case EVENT.ANSWER: return p === PHASE.RINGING ? next(s, PHASE.AI_ACTIVE) : reject('only from RINGING');
      case EVENT.CUSTOMER_SPEECH: return is(AI_LIVE, p) ? next(s, PHASE.CUSTOMER_SPEAKING) : reject('Replicant does not own the call');
      case EVENT.REPLICANT_SPEECH: return is(AI_LIVE, p) ? next(s, PHASE.REPLICANT_SPEAKING) : reject('Replicant does not own the call');
      case EVENT.SILENCE: return is(AI_LIVE, p) ? next(s, PHASE.AI_ACTIVE) : reject('Replicant does not own the call');
      case EVENT.HOLD:
        if (is(AI_LIVE, p)) return next(s, PHASE.HOLD, { resume: PHASE.AI_ACTIVE });
        if (p === PHASE.TAKEOVER_ACTIVE) return next(s, PHASE.HOLD, { resume: PHASE.TAKEOVER_ACTIVE });
        return reject('not holdable now');
      case EVENT.RESUME: return p === PHASE.HOLD ? next(s, s.resume || PHASE.AI_ACTIVE, { resume: null }) : reject('not on hold');
      /* Takeover is accepted from every state where Replicant owns or could resume owning the call — including
       * HOLD and DEGRADED: the operator's escape hatch must never be blocked by a secondary state. */
      case EVENT.TAKEOVER:
        if (is(AI_LIVE, p) || ((p === PHASE.HOLD || p === PHASE.DEGRADED) && s.owner === OWNER.REPLICANT))
          return next(s, PHASE.TAKEOVER_ACTIVATING, { resume: null });
        return reject('takeover not available');
      case EVENT.TAKEOVER_CONFIRMED: return p === PHASE.TAKEOVER_ACTIVATING ? next(s, PHASE.TAKEOVER_ACTIVE) : reject('no takeover in progress');
      /* A failed transfer never silently returns the call to the AI: it lands DEGRADED with REPLICANT muted-owner
       * so the console keeps shouting until a human acts. */
      case EVENT.TAKEOVER_FAILED:
        return p === PHASE.TAKEOVER_ACTIVATING ? next(s, PHASE.DEGRADED, { owner: OWNER.REPLICANT, resume: PHASE.AI_ACTIVE, reason: 'Takeover did not complete' }) : reject('no takeover in progress');
      case EVENT.LINK_LOST:
        if (is(LIVE, p) && p !== PHASE.DEGRADED && p !== PHASE.TAKEOVER_ACTIVATING) return next(s, PHASE.DEGRADED, { resume: p === PHASE.HOLD ? s.resume : (is(AI_LIVE, p) ? PHASE.AI_ACTIVE : p), reason: 'Connection lost' });
        return reject('no live link');
      case EVENT.LINK_RESTORED: return p === PHASE.DEGRADED ? next(s, s.resume || PHASE.AI_ACTIVE, { resume: null }) : reject('link not degraded');
      case EVENT.MUTE: return is(LIVE, p) ? next(s, p, { muted: true, owner: s.owner }) : reject('no live call');
      case EVENT.UNMUTE: return is(LIVE, p) ? next(s, p, { muted: false, owner: s.owner }) : reject('no live call');
      case EVENT.HANGUP: return (is(LIVE, p) || p === PHASE.RINGING) ? next(s, PHASE.CALL_ENDED, { resume: null, muted: false }) : reject('no call to end');
      default: return reject('unknown event');
    }
  }
  function run(events, s) { return events.reduce(function (acc, e) { return transition(acc, e); }, s || initial()); }

  /* ---------------- takeover safety states (what the big red control shows) ---------------- */
  var TAKEOVER = Object.freeze({ UNAVAILABLE: 'UNAVAILABLE', AVAILABLE: 'AVAILABLE', ACTIVATING: 'ACTIVATING', HUMAN_ACTIVE: 'HUMAN_ACTIVE', ENDED: 'ENDED' });
  function takeoverState(s) {
    if (s.phase === PHASE.CALL_ENDED) return TAKEOVER.ENDED;
    if (s.phase === PHASE.TAKEOVER_ACTIVATING) return TAKEOVER.ACTIVATING;
    if (s.owner === OWNER.HUMAN) return TAKEOVER.HUMAN_ACTIVE;
    if (s.owner === OWNER.REPLICANT) return TAKEOVER.AVAILABLE;
    return TAKEOVER.UNAVAILABLE;
  }
  /* Plain words for who owns the call — the operator must always know. */
  function ownerWords(s) {
    return ({ NONE: 'No one — no live call', REPLICANT: 'Replicant is talking to the customer', TRANSFERRING: 'Handing the call to you…', HUMAN: 'You are live — Replicant is muted' })[s.owner];
  }
  function isLive(s) { return is(LIVE, s.phase); }

  /* ---------------- SAFE REASONING CONTRACT ----------------
   * The "LLM THINKING" panel renders ONLY these structured, operator-facing fields. There is deliberately no
   * field for raw/hidden chain-of-thought, token streams or scratchpads; payloads carrying them are rejected.
   * ReasoningSummary {
   *   version, at,                                   // monotonically increasing revision + ISO time
   *   source: 'FIXTURE' | 'LOCAL_ANALYST',
   *   items: [{ kind: OBSERVATION|NEXT_ACTION|CUSTOMER_STATE|UNKNOWN|RISK, title, points: string[] (≤4) }],
   *   next_action: { label, detail, tool_id? } | null,
   *   customer_state: { sentiment: UPSET|FRUSTRATED|NEUTRAL|CALM|POSITIVE, note } | null,
   *   unknowns: string[]
   * }                                                                                                    */
  var KIND = Object.freeze({ OBSERVATION: 'OBSERVATION', NEXT_ACTION: 'NEXT_ACTION', CUSTOMER_STATE: 'CUSTOMER_STATE', UNKNOWN: 'UNKNOWN', RISK: 'RISK' });
  var SENTIMENT = ['UPSET', 'FRUSTRATED', 'NEUTRAL', 'CALM', 'POSITIVE'];
  var FORBIDDEN = /^(chain_of_thought|cot|thoughts?|thinking_raw|raw|raw_reasoning|reasoning_trace|scratchpad|tokens?|logits|hidden|internal)$/i;
  var MAX_POINTS = 4, MAX_TEXT = 240;

  function forbiddenKeys(obj, path, out) {
    out = out || []; path = path || '';
    if (obj && typeof obj === 'object') Object.keys(obj).forEach(function (k) {
      if (FORBIDDEN.test(k)) out.push((path ? path + '.' : '') + k);
      forbiddenKeys(obj[k], (path ? path + '.' : '') + k, out);
    });
    return out;
  }
  function validateReasoning(r) {
    var errs = [];
    if (!r || typeof r !== 'object') return ['summary missing'];
    forbiddenKeys(r).forEach(function (k) { errs.push('forbidden field ' + k + ' (raw reasoning is never displayed)'); });
    if (!Array.isArray(r.items)) errs.push('items must be an array');
    (r.items || []).forEach(function (it, i) {
      if (!KIND[it.kind]) errs.push('items[' + i + '] bad kind ' + it.kind);
      if (typeof it.title !== 'string' || !it.title.trim()) errs.push('items[' + i + '] needs a title');
      if (it.points && (!Array.isArray(it.points) || it.points.length > MAX_POINTS)) errs.push('items[' + i + '] points must be ≤' + MAX_POINTS);
    });
    if (r.customer_state && SENTIMENT.indexOf(r.customer_state.sentiment) < 0) errs.push('bad sentiment ' + r.customer_state.sentiment);
    return errs;
  }
  /* Whitelist copy: only contract fields survive, strings are clipped. Renderers consume ONLY this output. */
  function safeReasoning(r) {
    var clip = function (s) { s = String(s == null ? '' : s); return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT - 1) + '…' : s; };
    if (validateReasoning(r).length) return null;
    return {
      version: r.version | 0, at: r.at || null, source: r.source === 'LOCAL_ANALYST' ? 'LOCAL_ANALYST' : 'FIXTURE',
      items: r.items.map(function (it) { return { kind: it.kind, title: clip(it.title), points: (it.points || []).map(clip) }; }),
      next_action: r.next_action ? { label: clip(r.next_action.label), detail: clip(r.next_action.detail || ''), tool_id: r.next_action.tool_id || null } : null,
      customer_state: r.customer_state ? { sentiment: r.customer_state.sentiment, note: clip(r.customer_state.note || '') } : null,
      unknowns: (r.unknowns || []).map(clip)
    };
  }

  /* ---------------- ADAPTER CONTRACTS ----------------
   * The console talks to the world only through these. Method lists are the contract; a later backend
   * replaces the fixture objects without touching the UI. Every adapter reports `kind` in status()/describe(). */
  var CONTRACTS = Object.freeze({
    call: ['status', 'mute', 'unmute', 'hold', 'resume', 'takeover', 'hangup', 'subscribe'],
    transcript: ['history', 'subscribe'],
    reasoning: ['status', 'summary', 'subscribe'],
    coach: ['status', 'sendPrivateInstruction', 'requestSuggestion', 'history'],
    customer: ['getCustomerContext'],
    voice: ['status', 'profile'],
    tools: ['listTools', 'invoke'],
    audit: ['append', 'list']
  });
  function validateAdapters(a) {
    var errs = [];
    Object.keys(CONTRACTS).forEach(function (name) {
      var x = a && a[name];
      if (!x) { errs.push('missing adapter ' + name); return; }
      CONTRACTS[name].forEach(function (m) { if (typeof x[m] !== 'function') errs.push(name + '.' + m + '() missing'); });
    });
    return errs;
  }

  /* Transcript entry: { id, speaker: CUSTOMER|REPLICANT|HUMAN, name, text, at, final: bool }.
   * Coaching NEVER enters the transcript — it has its own store (coach.history()). */
  var SPEAKER = Object.freeze({ CUSTOMER: 'CUSTOMER', REPLICANT: 'REPLICANT', HUMAN: 'HUMAN' });
  function validateTranscriptEntry(e) {
    var errs = [];
    if (!e || !SPEAKER[e.speaker]) errs.push('bad speaker');
    if (!e || typeof e.text !== 'string') errs.push('text required');
    if (e && e.private) errs.push('private content cannot enter the transcript');
    return errs;
  }

  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(h) + ':' + p(m) + ':' + p(s);
  }

  var API = { PHASE: PHASE, OWNER: OWNER, EVENT: EVENT, TAKEOVER: TAKEOVER, KIND: KIND, SENTIMENT: SENTIMENT, SPEAKER: SPEAKER,
    CONTRACTS: CONTRACTS, initial: initial, transition: transition, run: run, takeoverState: takeoverState, ownerWords: ownerWords,
    isLive: isLive, validateReasoning: validateReasoning, safeReasoning: safeReasoning, validateAdapters: validateAdapters,
    validateTranscriptEntry: validateTranscriptEntry, fmtClock: fmtClock };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.ReplicantVoiceCore = API;
})(typeof window !== 'undefined' ? window : globalThis);
