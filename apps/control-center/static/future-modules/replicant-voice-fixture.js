/* AI NATION · REPLICANT VOICE R0 — FIXTURE / NULL adapters and the fictional call.
 *
 * FICTIONAL: no real person, account, phone number or call. "Mike Chen", account A773-9910 and the 555-01xx
 * number are invented for the preview. Nothing here opens a socket, plays audio, synthesizes a voice or asks a
 * model. Every adapter reports kind:'FIXTURE' and connected:false so the UI can say so.
 */
(function (root) {
  'use strict';
  var V = root.ReplicantVoiceCore;

  var CALL = {
    call_id: 'CALL-R0-0187', work_order_id: 'WO-77130', started_at: '2026-10-10T10:23:02-07:00', started_label: '10:23 AM',
    topic: 'Internet service issue', topic_detail: 'No connectivity since about an hour ago'
  };

  var CUSTOMER = {
    name: 'Mike Chen', initials: 'MC', account: 'A773-9910', phone: '+1 (415) 555-0187', city: 'San Francisco, CA',
    segment: 'Residential', service: 'Fiber 1 Gig', since: 'Mar 2023', past_contacts: 3,
    last_contact: 'Billing question · Aug 2026', fixture: true
  };

  var LINES = [
    { id: 't1', speaker: 'CUSTOMER', at: '10:23 AM', text: 'Hi — yeah, my internet isn’t working. I just unplugged the router to try resetting it.' },
    { id: 't2', speaker: 'REPLICANT', at: '10:23 AM', text: 'That’s a good first step. Once you plug it back in, give it two or three minutes for all the lights to come back on.' },
    { id: 't3', speaker: 'CUSTOMER', at: '10:25 AM', text: 'Okay, it’s plugged back in. The power light is on, but the internet light is still blinking.' },
    { id: 't4', speaker: 'REPLICANT', at: '10:25 AM', text: 'Got it. While it comes back online, I’m going to check whether there are any known service issues in your area.' },
    { id: 't5', speaker: 'CUSTOMER', at: '10:26 AM', text: 'Thanks. It started about an hour ago and I’ve got meetings all afternoon, so I really need it working.' },
    { id: 't6', speaker: 'REPLICANT', at: '10:26 AM', text: 'Understood — I’ll keep this quick. I’m checking your service status now and I’ll tell you what I find in a moment.' },
    { id: 't7', speaker: 'CUSTOMER', at: '10:27 AM', text: 'Is it something on my end, or is it the whole neighborhood?' }
  ];
  var HUMAN_LINES = [
    { id: 'h1', speaker: 'HUMAN', at: '10:27 AM', text: 'Hi Mike, I’m picking this up personally. It doesn’t look like anything you did — let me confirm what’s happening on our side.' }
  ];

  /* Safe reasoning summaries (contract in replicant-voice-core.js). Written as operator-facing summaries — no raw reasoning. */
  var REASONING = {
    1: { version: 1, at: '10:23 AM', source: 'FIXTURE',
      items: [{ kind: 'OBSERVATION', title: 'Call connected — customer reports no internet.', points: ['Waiting for the first symptom details.'] }],
      next_action: { label: 'Listen for symptoms', detail: 'Let the customer describe what they tried.' },
      customer_state: { sentiment: 'NEUTRAL', note: 'Calm so far' }, unknowns: ['Area outage status'] },
    3: { version: 3, at: '10:23 AM', source: 'FIXTURE',
      items: [
        { kind: 'OBSERVATION', title: 'Customer is unplugging the router.', points: ['Internet will be fully offline during the reboot.', 'Confirm power is back before continuing.'] },
        { kind: 'NEXT_ACTION', title: 'Have them reconnect and wait.', points: ['Ask them to plug the router back in.', 'Wait 2–3 minutes for the lights.', 'Check service status if it does not recover.'] },
        { kind: 'CUSTOMER_STATE', title: 'Mildly frustrated, cooperative.', points: ['Keep responses short and reassuring.'] },
        { kind: 'UNKNOWN', title: 'Area outage status not checked yet.', points: [] }
      ],
      next_action: { label: 'Wait for router restart', detail: 'Then confirm the internet light' },
      customer_state: { sentiment: 'NEUTRAL', note: 'Mildly frustrated, cooperative' }, unknowns: ['Area outage status'] },
    5: { version: 5, at: '10:26 AM', source: 'FIXTURE',
      items: [
        { kind: 'OBSERVATION', title: 'Power light on, internet light blinking.', points: ['The router has power but no upstream signal.', 'Points to a line or area issue, not the router.'] },
        { kind: 'NEXT_ACTION', title: 'Check service status for the area.', points: ['Look for an outage on the customer’s node.', 'If there is none, offer a remote diagnostic.', 'Hold off on a technician until both are checked.'] },
        { kind: 'CUSTOMER_STATE', title: 'Under time pressure, still cooperative.', points: ['Has meetings this afternoon.', 'Be specific about the next step and timing.'] },
        { kind: 'UNKNOWN', title: 'Area outage status.', points: ['The service-status tool is not connected in this preview.'] }
      ],
      next_action: { label: 'Check service status', detail: 'Look for an area outage before offering a technician', tool_id: 'service-status' },
      customer_state: { sentiment: 'FRUSTRATED', note: 'Calm, cooperative — under time pressure' }, unknowns: ['Area outage status'] }
  };

  var INSIGHTS = { intent: 'Internet service issue', intent_detail: 'No connectivity', stage: 'Troubleshooting', escalation: 'Low', escalation_note: 'Cooperative; no request for a supervisor' };

  var TOOLS = [
    { id: 'service-status', label: 'Check service status', glyph: 'status', state: 'FUTURE', reason: 'Not connected in the preview.' },
    { id: 'diagnostics', label: 'Run diagnostics', glyph: 'pulse', state: 'FUTURE', reason: 'Not connected in the preview.' },
    { id: 'view-account', label: 'View account', glyph: 'person', state: 'FUTURE', reason: 'Gaiia is not connected.' },
    { id: 'schedule-tech', label: 'Schedule technician', glyph: 'calendar', state: 'DISABLED', reason: 'Writes need a separately approved slice.' }
  ];

  var QUICK_COACH = ['Keep this short.', 'Ask whether the ONT has power.', 'Don’t schedule a technician yet.', 'Check for an outage first.'];

  /* Preview scenes: every one is REACHED by replaying call events through the real state machine,
   * so a scene can never show a state the machine could not produce. */
  var SCENES = [
    { id: 'idle', label: 'Idle — no call', events: [], lines: 0, reasoning: null, elapsed: 0 },
    { id: 'ringing', label: 'Ringing — incoming call', events: ['RING'], lines: 0, reasoning: null, elapsed: 0 },
    { id: 'live', label: 'Replicant live (takeover available)', events: ['RING', 'ANSWER'], lines: 6, reasoning: 5, elapsed: 267 },
    { id: 'customer-speaking', label: 'Customer speaking', events: ['RING', 'ANSWER', 'CUSTOMER_SPEECH'], lines: 7, partial: true, reasoning: 5, elapsed: 271 },
    { id: 'replicant-speaking', label: 'Replicant speaking', events: ['RING', 'ANSWER', 'REPLICANT_SPEECH'], lines: 6, partialLast: true, reasoning: 5, elapsed: 262 },
    { id: 'hold', label: 'On hold', events: ['RING', 'ANSWER', 'HOLD'], lines: 6, reasoning: 5, elapsed: 284 },
    { id: 'takeover-activating', label: 'Takeover activating', events: ['RING', 'ANSWER', 'CUSTOMER_SPEECH', 'TAKEOVER'], lines: 7, reasoning: 5, elapsed: 276 },
    { id: 'human-active', label: 'Human takeover active', events: ['RING', 'ANSWER', 'TAKEOVER', 'TAKEOVER_CONFIRMED'], lines: 7, human: 1, reasoning: 5, elapsed: 291 },
    { id: 'degraded', label: 'Connection degraded', events: ['RING', 'ANSWER', 'LINK_LOST'], lines: 6, reasoning: 5, elapsed: 279 },
    { id: 'ended', label: 'Call ended', events: ['RING', 'ANSWER', 'TAKEOVER', 'TAKEOVER_CONFIRMED', 'HANGUP'], lines: 7, human: 1, reasoning: 5, elapsed: 372 }
  ];
  function scene(id) { for (var i = 0; i < SCENES.length; i++) if (SCENES[i].id === id) return SCENES[i]; return null; }
  function sceneState(sc) { return V.run(sc.events); }
  function sceneLines(sc) {
    var out = LINES.slice(0, sc.lines).map(function (l) { return Object.assign({ name: l.speaker === 'CUSTOMER' ? CUSTOMER.name : null, final: true }, l); });
    if (sc.partial && out.length) out[out.length - 1].final = false;
    if (sc.partialLast && out.length) out[out.length - 1].final = false;
    (HUMAN_LINES.slice(0, sc.human || 0)).forEach(function (l) { out.push(Object.assign({ name: null, final: true }, l)); });
    return out;
  }

  /* ---------------- fixture adapters ----------------
   * opts.timers: { set(fn, ms), clear(id) } — injectable so tests drive time.
   * opts.takeoverMs: simulated transfer time (default 900 ms). */
  function createFixtureAdapters(opts) {
    opts = opts || {};
    var timers = opts.timers || { set: function (f, ms) { return setTimeout(f, ms); }, clear: function (id) { clearTimeout(id); } };
    var callSubs = [], trSubs = [], rsSubs = [], audit = [], coachLog = [], seq = 0;
    var sc = scene(opts.scene || 'live') || scene('live');
    var lines = sceneLines(sc), reasoning = sc.reasoning ? REASONING[sc.reasoning] : null;
    function emit(ev) { callSubs.forEach(function (f) { f(ev); }); }
    function sub(list, f) { list.push(f); return function () { var i = list.indexOf(f); if (i >= 0) list.splice(i, 1); }; }
    function now() { return (opts.clock || function () { return new Date().toISOString(); })(); }
    function ok(v) { return Promise.resolve(Object.assign({ ok: true, fixture: true }, v || {})); }

    var call = {
      status: function () { return { kind: 'FIXTURE', connected: false, line: 'SIMULATED', call: CALL, note: 'No phone line. Events are simulated in this browser.' }; },
      subscribe: function (f) { return sub(callSubs, f); },
      mute: function () { emit('MUTE'); return ok(); }, unmute: function () { emit('UNMUTE'); return ok(); },
      hold: function () { emit('HOLD'); return ok(); }, resume: function () { emit('RESUME'); return ok(); },
      /* takeover(): the console shows ACTIVATING immediately; the (simulated) transport confirms after takeoverMs. */
      takeover: function () {
        emit('TAKEOVER');
        return new Promise(function (res) { timers.set(function () { emit('TAKEOVER_CONFIRMED'); res({ ok: true, fixture: true }); }, opts.takeoverMs == null ? 900 : opts.takeoverMs); });
      },
      hangup: function () { emit('HANGUP'); return ok(); },
      /* fixture-only helpers for the PREVIEW STATES drawer */
      _emit: emit
    };
    var transcript = {
      history: function () { return lines.slice(); },
      subscribe: function (f) { return sub(trSubs, f); },
      /* fixture-only: append the next scripted line (never coaching) */
      _step: function () {
        var all = LINES, have = lines.filter(function (l) { return l.speaker !== 'HUMAN'; }).length;
        if (have >= all.length) return null;
        var l = Object.assign({ name: all[have].speaker === 'CUSTOMER' ? CUSTOMER.name : null, final: true }, all[have]);
        lines.push(l); trSubs.forEach(function (f) { f(l); }); return l;
      },
      _push: function (l) { if (V.validateTranscriptEntry(l).length) return false; lines.push(l); trSubs.forEach(function (f) { f(l); }); return true; }
    };
    var reasoningA = {
      status: function () { return { kind: 'FIXTURE', connected: false, label: 'FIXTURE SCRIPT', note: 'Pre-written summaries. No model is running.' }; },
      summary: function () { return reasoning ? V.safeReasoning(reasoning) : null; },
      subscribe: function (f) { return sub(rsSubs, f); }
    };
    var coach = {
      status: function () { return { kind: 'FIXTURE', connected: false, label: 'FIXTURE ACK', note: 'Messages stay in this browser. No model receives them.' }; },
      sendPrivateInstruction: function (text) {
        text = String(text || '').trim();
        if (!text) return Promise.resolve({ ok: false, code: 'EMPTY' });
        if (text.length > 500) return Promise.resolve({ ok: false, code: 'TOO_LONG' });
        var item = { id: 'c' + (++seq), kind: 'INSTRUCTION', text: text, at: now(), state: 'RECEIVED', private: true, fixture: true };
        coachLog.push(item); return Promise.resolve({ ok: true, item: item });
      },
      /* After takeover the box becomes "Ask Replicant". With no model, the only honest suggestion is the current
       * structured next action from the reasoning summary — labelled as such, never a generated answer. */
      requestSuggestion: function (question) {
        var r = reasoningA.summary();
        var item = { id: 'c' + (++seq), kind: 'SUGGESTION', question: String(question || '').trim(), at: now(), private: true, fixture: true,
          state: r && r.next_action ? 'FROM_CURRENT_ANALYSIS' : 'NO_SUGGESTION',
          label: r && r.next_action ? r.next_action.label : null, detail: r && r.next_action ? r.next_action.detail : 'No analysis available.' };
        coachLog.push(item); return Promise.resolve({ ok: true, item: item });
      },
      history: function () { return coachLog.slice(); }
    };
    var customer = { getCustomerContext: function () { return { kind: 'FIXTURE', customer: Object.assign({}, CUSTOMER), insights: Object.assign({}, INSIGHTS) }; } };
    var voice = {
      status: function () { return { kind: 'FIXTURE', connected: false, label: 'NOT CONNECTED' }; },
      profile: function () { return { display: 'Your voice', mode: 'PREVIEW', clone: 'NOT CONNECTED', authorized: false, note: 'No voice is recorded, cloned or synthesized in R0.' }; }
    };
    var tools = {
      listTools: function () { return TOOLS.map(function (t) { return Object.assign({}, t); }); },
      invoke: function (id) { var t = TOOLS.filter(function (x) { return x.id === id; })[0]; return Promise.resolve({ ok: false, code: t ? 'TOOL_NOT_CONNECTED' : 'UNKNOWN_TOOL', reason: t ? t.reason : 'Unknown tool' }); }
    };
    var auditA = {
      append: function (e) { var rec = Object.assign({ seq: audit.length + 1, at: now() }, e); audit.push(rec); return rec; },
      list: function () { return audit.slice(); }
    };
    return { call: call, transcript: transcript, reasoning: reasoningA, coach: coach, customer: customer, voice: voice, tools: tools, audit: auditA,
      scene: sc, initialState: sceneState(sc), elapsed: sc.elapsed };
  }

  var API = { CALL: CALL, CUSTOMER: CUSTOMER, LINES: LINES, HUMAN_LINES: HUMAN_LINES, REASONING: REASONING, INSIGHTS: INSIGHTS, TOOLS: TOOLS,
    QUICK_COACH: QUICK_COACH, SCENES: SCENES, scene: scene, sceneState: sceneState, sceneLines: sceneLines, createFixtureAdapters: createFixtureAdapters };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.ReplicantVoiceFixture = API;
})(typeof window !== 'undefined' ? window : globalThis);
