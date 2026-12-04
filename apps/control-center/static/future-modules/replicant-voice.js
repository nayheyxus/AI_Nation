/* AI NATION · REPLICANT VOICE R0 — live call console · UI (frontend skeleton).
 *
 * PREVIEW / FIXTURE ONLY: no phone line, no audio, no speech-to-text, no voice clone, no model, no network.
 * Everything the screen shows comes through the adapter contracts in replicant-voice-core.js; R0 plugs in the
 * fixture adapters from replicant-voice-fixture.js. A later backend swaps adapters, not this file.
 *
 * Render functions are pure (state in → HTML out) and exported for tests. createConsole() owns state and paints
 * regions in place, so the private coaching box keeps focus and text while the call changes underneath it.
 * Preview scenes: #scene=<id>  (idle · ringing · live · customer-speaking · replicant-speaking · hold ·
 *                 takeover-activating · human-active · degraded · ended)
 */
(function (root) {
  'use strict';
  var V = root.ReplicantVoiceCore;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  /* ---------------- small icon set (inline SVG, decorative) ---------------- */
  var ICON = {
    phone: '<path d="M6.6 3.2 9 3l1.6 4-2 1.4a10.5 10.5 0 0 0 5 5l1.4-2 4 1.6-.2 2.4a2 2 0 0 1-2.2 1.8C10.6 16.7 5.3 11.4 4.8 5.4a2 2 0 0 1 1.8-2.2Z"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    micoff: '<path d="M9 9v2a3 3 0 0 0 5.2 2M15 10V6a3 3 0 0 0-5.8-1M5.5 11a6.5 6.5 0 0 0 10.6 5M18.5 11a6.4 6.4 0 0 1-.6 2.6M12 17.5V21M4 4l16 16"/>',
    pause: '<path d="M8.5 5v14M15.5 5v14"/>',
    play: '<path d="M8 5.5v13l10-6.5z"/>',
    keypad: '<circle cx="6" cy="5" r="1.2"/><circle cx="12" cy="5" r="1.2"/><circle cx="18" cy="5" r="1.2"/><circle cx="6" cy="11" r="1.2"/><circle cx="12" cy="11" r="1.2"/><circle cx="18" cy="11" r="1.2"/><circle cx="6" cy="17" r="1.2"/><circle cx="12" cy="17" r="1.2"/><circle cx="18" cy="17" r="1.2"/><circle cx="12" cy="22" r="1.2"/>',
    more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    id: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M7 10h5M7 14h8"/>',
    pin: '<path d="M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11Z"/><circle cx="12" cy="10" r="2.2"/>',
    home: '<path d="M4 11 12 4l8 7M6 9.5V20h12V9.5"/>',
    cal: '<rect x="4" y="5" width="16" height="15" rx="1.5"/><path d="M4 10h16M8 3v4M16 3v4"/>',
    doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
    status: '<path d="M4 18a10 10 0 0 1 16 0"/><path d="M7.5 18a6 6 0 0 1 9 0"/><circle cx="12" cy="18" r="1.3"/>',
    pulse: '<path d="M3 12h4l2-5 4 10 2-5h6"/>',
    person: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    calendar: '<rect x="4" y="5" width="16" height="15" rx="1.5"/><path d="M4 10h16M8 3v4M16 3v4M9 14h2"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
    wave: '<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>',
    end: '<path d="M3.5 13.5c4.8-3.6 12.2-3.6 17 0l-1.6 2.6-3.6-1.2v-2.4a12 12 0 0 0-6.6 0v2.4l-3.6 1.2Z"/>',
    send: '<path d="M4 12h14M13 6l6 6-6 6"/>'
  };
  function ico(name, cls) { return '<svg class="rv-i' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + ICON[name] + '</svg>'; }

  /* ---------------- waveform (decorative, deterministic) ---------------- */
  function waveform(n, mode, cls) {
    var bars = '', seed = 7;
    for (var i = 0; i < n; i++) {
      seed = (seed * 9301 + 49297) % 233280;
      var r = seed / 233280, env = Math.sin(Math.PI * (i + 0.5) / n);
      var h = Math.max(0.12, Math.min(1, (0.25 + 0.75 * r) * (0.35 + 0.65 * env)));
      bars += '<i style="--h:' + h.toFixed(2) + ';--d:' + (-(r * 1.2)).toFixed(2) + 's"></i>';
    }
    return '<span class="rv-wave rv-wave-' + mode + (cls ? ' ' + cls : '') + '" aria-hidden="true">' + bars + '</span>';
  }
  /* Which voice is active, from the call state — drives waveform colour + motion (never the only signal). */
  function activity(s) {
    switch (s.phase) {
      case 'CUSTOMER_SPEAKING': return 'cust';
      case 'REPLICANT_SPEAKING': return 'rep';
      case 'AI_ACTIVE': return 'rep';
      case 'TAKEOVER_ACTIVE': return 'human';
      case 'TAKEOVER_ACTIVATING': return 'xfer';
      case 'DEGRADED': return 'deg';
      case 'RINGING': return 'ring';
      default: return 'idle';
    }
  }

  /* ---------------- vocab ---------------- */
  var PHASE_WORD = {
    IDLE: 'NO CALL', RINGING: 'INCOMING CALL', AI_ACTIVE: 'LIVE CALL', CUSTOMER_SPEAKING: 'LIVE CALL', REPLICANT_SPEAKING: 'LIVE CALL',
    HOLD: 'ON HOLD', TAKEOVER_ACTIVATING: 'TAKING OVER', TAKEOVER_ACTIVE: 'YOU ARE LIVE', CALL_ENDED: 'CALL ENDED', DEGRADED: 'CONNECTION DEGRADED'
  };
  var STRIP_WORD = { DEGRADED: 'DEGRADED', TAKEOVER_ACTIVATING: 'TAKING OVER', RINGING: 'RINGING' };
  var PHASE_TONE = {
    IDLE: 'off', RINGING: 'warn', AI_ACTIVE: 'ok', CUSTOMER_SPEAKING: 'ok', REPLICANT_SPEAKING: 'ok', HOLD: 'warn',
    TAKEOVER_ACTIVATING: 'bad', TAKEOVER_ACTIVE: 'human', CALL_ENDED: 'off', DEGRADED: 'warn'
  };
  function speakingLine(s) {
    switch (s.phase) {
      case 'CUSTOMER_SPEAKING': return { tone: 'cust', text: 'Customer is speaking…' };
      case 'REPLICANT_SPEAKING': return { tone: 'rep', text: 'Replicant is speaking…' };
      case 'AI_ACTIVE': return { tone: 'rep', text: 'Replicant is listening' };
      case 'HOLD': return { tone: 'warn', text: 'On hold — customer hears hold audio (simulated)' };
      case 'TAKEOVER_ACTIVATING': return { tone: 'bad', text: 'Replicant stopped speaking — handing the call to you…' };
      case 'TAKEOVER_ACTIVE': return { tone: 'human', text: 'You are live · Replicant muted, still listening' };
      case 'DEGRADED': return { tone: 'warn', text: 'Audio link degraded — transcript may lag' };
      case 'CALL_ENDED': return { tone: 'off', text: 'Call ended — transcript kept' };
      case 'RINGING': return { tone: 'warn', text: 'Incoming call — Replicant will answer' };
      default: return { tone: 'off', text: 'No active call' };
    }
  }
  var KIND_WORD = { OBSERVATION: 'Noticed', NEXT_ACTION: 'Next step', CUSTOMER_STATE: 'Customer', UNKNOWN: 'Unknown', RISK: 'Risk' };
  var SENT_WORD = { UPSET: 'Upset', FRUSTRATED: 'Mildly frustrated', NEUTRAL: 'Neutral', CALM: 'Calm', POSITIVE: 'Positive' };

  function dot(tone, word, sub) {
    return '<span class="rv-st rv-t-' + tone + '"><i class="rv-dot" aria-hidden="true"></i><b>' + esc(word) + '</b>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span>';
  }

  /* ---------------- regions (pure) ---------------- */
  function renderSubnav(m) {
    return '<nav class="rv-subnav" aria-label="Replicant">' +
      '<a href="replicant.html">Service change auditor</a>' +
      '<a href="replicant-voice.html" aria-current="page">Voice <span class="rv-prev">PREVIEW</span></a>' +
      '</nav><span class="rv-flex"></span>' +
      '<button type="button" class="rv-prevbtn" data-act="scenes" aria-expanded="' + (m.scenesOpen ? 'true' : 'false') + '" aria-controls="rv-scenes">PREVIEW STATES</button>';
  }

  function renderStrip(m) {
    var s = m.state, deg = s.phase === 'DEGRADED';
    var parts = s.phase === 'IDLE' ? dot('off', 'NONE', 'No call') : s.phase === 'RINGING' ? dot('warn', 'CALLER WAITING', 'Not answered') :
      s.phase === 'CALL_ENDED' ? dot('off', 'DISCONNECTED', 'Call over') : dot(deg ? 'warn' : 'ok', 'CONNECTED', s.owner === 'HUMAN' ? 'Customer + you' : 'Customer + Replicant');
    var cells = [
      ['System', dot('ok', 'LOCAL', 'Runs offline')],
      ['Call status', dot(PHASE_TONE[s.phase], STRIP_WORD[s.phase] || PHASE_WORD[s.phase], s.owner === 'HUMAN' ? 'You own the call' : s.owner === 'REPLICANT' ? 'Replicant owns it' : s.owner === 'TRANSFERRING' ? 'Transferring' : 'Simulated')],
      ['Participants', parts],
      ['Voice', dot('off', 'PREVIEW', 'Clone not connected')],
      ['Analyst', dot('warn', 'FIXTURE', 'Script · no model')],
      ['Latency', deg ? dot('warn', 'LINK LOST', 'Simulated') : dot(V.isLive(s) ? 'ok' : 'off', V.isLive(s) ? '24 ms' : '—', 'Simulated')]
    ];
    return cells.map(function (c) { return '<div class="rv-cell"><dt>' + c[0] + '</dt><dd>' + c[1] + '</dd></div>'; }).join('');
  }

  function renderCallbar(m) {
    var s = m.state, c = m.customer, call = m.call, live = V.isLive(s), act = activity(s);
    var ring = s.phase === 'RINGING' || live;
    var who = s.phase === 'IDLE' ? '<span class="rv-cname rv-faint">Waiting for a call</span>' :
      '<span class="rv-cname">' + esc(c.name) + '</span><span class="rv-cmeta">' + esc(c.phone) + '<span class="rv-sep" aria-hidden="true"></span>' + esc(c.city) + '</span>';
    var owner = s.owner === 'NONE' ? '' :
      '<div class="rv-owner rv-owner-' + s.owner.toLowerCase() + '" role="status"><span class="rv-k">On the line</span><b>' +
        (s.owner === 'HUMAN' ? 'YOU' : s.owner === 'TRANSFERRING' ? 'HANDING TO YOU' : 'REPLICANT') + '</b>' +
        '<small>' + (s.owner === 'HUMAN' ? (s.muted ? 'Your mic is muted' : 'Your microphone') : s.owner === 'TRANSFERRING' ? 'Replicant has stopped' : 'Speaking as your voice profile') + '</small></div>';
    var held = s.phase === 'HOLD';
    var dis = live ? '' : ' disabled';
    return '<div class="rv-ringbadge rv-rb-' + PHASE_TONE[s.phase] + (ring ? ' on' : '') + '" aria-hidden="true">' + ico('phone') + '</div>' +
      '<div class="rv-who"><span class="rv-callstate rv-t-' + PHASE_TONE[s.phase] + '"><i class="rv-dot" aria-hidden="true"></i>' + PHASE_WORD[s.phase] +
        (s.phase !== 'IDLE' && s.phase !== 'RINGING' ? '<span class="rv-sep" aria-hidden="true"></span><span class="rv-timer" id="rv-timer" role="timer" aria-label="Call duration">' + V.fmtClock(m.elapsed) + '</span>' : '') + '</span>' + who + '</div>' +
      '<div class="rv-topic"><span class="rv-k">Topic</span><b>' + (s.phase === 'IDLE' ? '—' : esc(call.topic)) + '</b><small>Account ' + esc(c.account) + '<span class="rv-sep" aria-hidden="true"></span>' + esc(c.segment) + '</small></div>' +
      owner +
      '<div class="rv-callwave">' + waveform(56, act) + '</div>' +
      '<div class="rv-ctl" role="group" aria-label="Call controls (simulated)">' +
        '<button type="button" class="rv-cbtn" data-act="mute" aria-pressed="' + (s.muted ? 'true' : 'false') + '"' + dis + '>' + ico(s.muted ? 'micoff' : 'mic') + '<span>' + (s.muted ? 'UNMUTE' : 'MUTE') + '</span></button>' +
        '<button type="button" class="rv-cbtn" data-act="' + (held ? 'resume' : 'hold') + '" aria-pressed="' + (held ? 'true' : 'false') + '"' + (live && s.phase !== 'TAKEOVER_ACTIVATING' && s.phase !== 'DEGRADED' ? '' : ' disabled') + '>' + ico(held ? 'play' : 'pause') + '<span>' + (held ? 'RESUME' : 'HOLD') + '</span></button>' +
        '<button type="button" class="rv-cbtn" data-act="keypad" aria-expanded="' + (m.keypadOpen ? 'true' : 'false') + '"' + dis + '>' + ico('keypad') + '<span>KEYPAD</span></button>' +
        '<button type="button" class="rv-cbtn" data-act="more" aria-expanded="' + (m.moreOpen ? 'true' : 'false') + '"' + (s.phase === 'IDLE' ? ' disabled' : '') + '>' + ico('more') + '<span>MORE</span></button>' +
      '</div>' +
      (m.keypadOpen ? renderKeypad(m) : '') + (m.moreOpen ? renderMore(m) : '');
  }
  function renderKeypad(m) {
    var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];
    return '<div class="rv-pop rv-keypad" role="group" aria-label="Keypad (simulated)"><div class="rv-kgrid">' +
      keys.map(function (k) { return '<button type="button" data-act="dtmf" data-arg="' + k + '">' + k + '</button>'; }).join('') +
      '</div><p class="rv-faint">' + (m.dtmf ? 'Pressed <b class="rv-mono">' + esc(m.dtmf) + '</b> — no tone is sent in preview.' : 'Tones are not sent in preview.') + '</p></div>';
  }
  function renderMore(m) {
    var live = V.isLive(m.state);
    return '<div class="rv-pop rv-more" role="menu" aria-label="More call actions">' +
      '<button type="button" role="menuitem" data-act="hangup"' + (live || m.state.phase === 'RINGING' ? '' : ' disabled') + '>' + ico('end') + 'End call</button>' +
      '<button type="button" role="menuitem" data-act="log">' + ico('doc') + 'Event log (' + m.audit.length + ')</button>' +
      '<button type="button" role="menuitem" data-act="scenes">' + ico('keypad') + 'Preview states</button></div>';
  }

  function renderThinking(m) {
    var r = m.reasoning, s = m.state, listening = s.owner === 'HUMAN';
    var chip = !r ? dot('off', 'IDLE') : s.phase === 'CALL_ENDED' ? dot('off', 'FINAL') : dot('ok', listening ? 'ASSISTING' : 'LIVE');
    var head = '<header class="rv-ph"><div><h2>LLM thinking</h2><p>Live analysis and next steps</p></div>' + chip + '</header>';
    if (!r) return head + '<div class="rv-empty">Analysis starts when a call connects.</div>';
    var items = r.items.map(function (it, i) {
      return '<li class="rv-ti rv-k-' + it.kind.toLowerCase() + '"><span class="rv-tn" aria-hidden="true">' + (i + 1) + '</span>' +
        '<div><span class="rv-tkind">' + KIND_WORD[it.kind] + '</span><b>' + esc(it.title) + '</b>' +
        (it.points.length ? '<ul>' + it.points.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' : '') + '</div></li>';
    }).join('');
    return head + (listening ? '<div class="rv-assist">' + ico('wave') + 'Replicant is muted and still following the call.</div>' : '') +
      '<ol class="rv-tlist">' + items + '</ol>' +
      '<footer class="rv-tfoot"><span>Revision ' + r.version + ' · ' + esc(r.at) + '</span><span>Summary only — raw model reasoning is never shown</span></footer>';
  }

  function renderTranscriptHead(m) {
    var s = m.state;
    var chip = s.phase === 'CALL_ENDED' ? dot('off', 'ENDED') : s.phase === 'HOLD' ? dot('warn', 'ON HOLD') : s.phase === 'DEGRADED' ? dot('warn', 'DEGRADED') : V.isLive(s) ? dot('ok', 'LIVE') : dot('off', 'WAITING');
    return '<div><h2 id="rv-tr-h">Interaction so far</h2><p>Live transcription of the call</p></div>' + chip;
  }
  function renderLine(l, c) {
    var who = l.speaker === 'CUSTOMER' ? { cls: 'cust', k: 'Customer', n: l.name || c.name, av: '<span class="rv-av rv-av-cust" aria-hidden="true">' + esc(c.initials) + '</span>' } :
      l.speaker === 'REPLICANT' ? { cls: 'rep', k: 'Replicant (you)', n: 'AI voice · your profile', av: '<span class="rv-av rv-av-rep" aria-hidden="true">' + ico('wave') + '</span>' } :
      { cls: 'human', k: 'You', n: 'Live — your own voice', av: '<span class="rv-av rv-av-human" aria-hidden="true">' + ico('mic') + '</span>' };
    return '<li class="rv-line rv-l-' + who.cls + (l.final === false ? ' rv-partial' : '') + '" id="rv-line-' + esc(l.id) + '">' + who.av +
      '<div class="rv-lb"><div class="rv-lh"><span class="rv-sp">' + who.k + '</span><span class="rv-sn">' + esc(who.n) + '</span><time>' + esc(l.at) + '</time></div>' +
      '<p>' + esc(l.text) + (l.final === false ? '<span class="rv-caret" aria-hidden="true"></span><span class="rv-sr">(still transcribing)</span>' : '') + '</p></div></li>';
  }
  function renderTranscript(m) {
    if (!m.lines.length) return '<li class="rv-empty">' + (m.state.phase === 'RINGING' ? 'Replicant will answer and the conversation will appear here.' : 'The conversation will appear here when a call connects.') + '</li>';
    return m.lines.map(function (l) { return renderLine(l, m.customer); }).join('');
  }
  function renderTranscriptFoot(m) {
    var sl = speakingLine(m.state);
    return '<span class="rv-speak rv-t-' + sl.tone + '"><i class="rv-dot" aria-hidden="true"></i>' + esc(sl.text) + '</span>' + waveform(18, activity(m.state), 'rv-wave-mini');
  }

  function renderCoachHead(m) {
    var human = m.state.owner === 'HUMAN';
    return '<div><h2 id="rv-coach-h">' + (human ? 'Ask Replicant' : 'Message Replicant') + '</h2><p>' +
      (human ? 'Replicant is muted. Ask it what to do next — only you see the answer.' : 'Private guidance to your Replicant during the call') + '</p></div>' +
      '<span class="rv-lockchip">' + ico('lock') + 'PRIVATE</span>';
  }
  function renderCoachLog(m) {
    var items = m.coach.slice(-2).reverse();
    if (!items.length) return '';
    return items.map(function (it) {
      if (it.kind === 'SUGGESTION') return '<li class="rv-cl rv-cl-sug"><span class="rv-clk">Suggestion · from current analysis</span><b>' + esc(it.label || 'No suggestion') + '</b><small>' + esc(it.detail) + '</small></li>';
      return '<li class="rv-cl"><span class="rv-clk">' + ico('lock') + 'Coaching received <em>fixture</em></span><b>' + esc(it.text) + '</b></li>';
    }).join('');
  }
  function renderQuick(m) {
    var human = m.state.owner === 'HUMAN';
    var list = human ? ['What should I say next?', 'Is there an outage?', 'Summarize the call so far'] : m.quick;
    return list.map(function (q) { return '<button type="button" class="rv-chip" data-act="quick" data-arg="' + esc(q) + '">' + esc(q) + '</button>'; }).join('');
  }

  function renderTakeover(m) {
    var t = V.takeoverState(m.state);
    if (t === 'AVAILABLE') {
      return '<div class="rv-tk rv-tk-avail"><button type="button" class="rv-bigred" data-act="takeover" aria-describedby="rv-tk-why"' +
        ' aria-label="Emergency takeover: take this call from Replicant now. Replicant stops speaking and you become the active caller.">' +
        '<span class="rv-bigico" aria-hidden="true">' + ico('phone') + '</span><span class="rv-biglab">Emergency takeover call</span></button>' +
        '<p id="rv-tk-why" class="rv-tkcopy"><b>Instantly hand the live call back to you.</b> Replicant stops speaking and you become the active caller.</p></div>';
    }
    if (t === 'ACTIVATING') {
      return '<div class="rv-tk rv-tk-act" role="status"><div class="rv-bigred rv-bigred-busy" aria-hidden="true"><span class="rv-bigico">' + ico('phone') + '</span><span class="rv-biglab">Taking over…</span><span class="rv-bar"><i></i></span></div>' +
        '<ol class="rv-steps"><li class="done">Replicant speech stopped</li><li class="now">Routing call audio to you</li><li>You are live</li></ol></div>';
    }
    if (t === 'HUMAN_ACTIVE') {
      return '<div class="rv-tk rv-tk-human"><div class="rv-live" role="status"><span class="rv-liveico" aria-hidden="true">' + ico('mic') + '</span>' +
        '<span><b>You are live</b><small>Human takeover active · Replicant muted, still listening and assisting</small></span></div>' +
        '<button type="button" class="rv-endbtn" data-act="hangup">' + ico('end') + 'End call</button></div>';
    }
    if (t === 'ENDED') {
      return '<div class="rv-tk rv-tk-ended" role="status"><span class="rv-endico" aria-hidden="true">' + ico('end') + '</span><span><b>Call ended · ' + V.fmtClock(m.elapsed) + '</b><small>' +
        (m.endedBy === 'HUMAN' || m.lines.some(function (l) { return l.speaker === 'HUMAN'; }) ? 'You had the call when it ended.' : 'Replicant had the call when it ended.') + ' Transcript and notes are kept in this preview.</small></span></div>';
    }
    return '<div class="rv-tk rv-tk-off"><div class="rv-bigred rv-bigred-off" aria-hidden="true"><span class="rv-bigico">' + ico('phone') + '</span><span class="rv-biglab">Emergency takeover call</span></div>' +
      '<p class="rv-tkcopy">Available as soon as Replicant is on a live call.</p></div>';
  }

  function renderSide(m) {
    var c = m.customer, ins = m.insights, r = m.reasoning, idle = m.state.phase === 'IDLE';
    var sent = r && r.customer_state ? r.customer_state.sentiment : null;
    var scale = V.SENTIMENT.map(function (x) { return '<i class="' + (x === sent ? 'on' : '') + '"></i>'; }).join('');
    var row = function (icon, txt) { return '<li>' + ico(icon) + '<span>' + txt + '</span></li>'; };
    var na = r && r.next_action;
    var tools = m.tools.map(function (t) {
      return '<button type="button" class="rv-tool" data-act="tool" data-arg="' + esc(t.id) + '" aria-disabled="true" aria-describedby="rv-tool-' + esc(t.id) + '">' + ico(t.glyph) +
        '<span>' + esc(t.label) + '</span><em class="rv-tstate rv-ts-' + t.state.toLowerCase() + '">' + t.state + '</em><span class="rv-sr" id="rv-tool-' + esc(t.id) + '">' + esc(t.reason) + '</span></button>';
    }).join('');
    return '<section class="rv-panel rv-ctx" aria-labelledby="rv-ctx-h"><header class="rv-ph"><div><h2 id="rv-ctx-h">Customer context</h2></div>' +
        '<button type="button" class="rv-ghost" disabled aria-describedby="rv-gaiia-why">View in Gaiia <span class="rv-fut">FUTURE</span></button><span class="rv-sr" id="rv-gaiia-why">Gaiia is not connected in R0.</span></header>' +
        (idle ? '<div class="rv-empty">No caller yet.</div>' :
        '<div class="rv-cust"><span class="rv-av rv-av-cust rv-av-lg" aria-hidden="true">' + esc(c.initials) + '</span><div><b>' + esc(c.name) + '</b><span class="rv-fxtag">FICTIONAL</span>' +
        '<ul class="rv-facts">' + row('id', esc(c.account)) + row('phone', esc(c.phone)) + row('pin', esc(c.city)) + row('home', esc(c.segment) + ' · ' + esc(c.service)) +
        row('cal', 'Customer since ' + esc(c.since)) + row('doc', c.past_contacts + ' past support contacts') + '</ul></div></div>') +
      '</section>' +
      '<section class="rv-panel rv-ins" aria-labelledby="rv-ins-h"><header class="rv-ph"><div><h2 id="rv-ins-h">Call insights</h2></div>' + (r ? dot('ok', 'LIVE') : dot('off', 'IDLE')) + '</header>' +
        '<dl class="rv-insl">' +
          '<div><dt>Sentiment</dt><dd><span class="rv-scale" aria-hidden="true">' + scale + '</span><b>' + (sent ? SENT_WORD[sent] : '—') + '</b><small>' + esc(r && r.customer_state ? r.customer_state.note : '') + '</small></dd></div>' +
          '<div><dt>Call intent</dt><dd><b>' + (idle ? '—' : esc(ins.intent)) + '</b><small>' + (idle ? '' : esc(ins.intent_detail)) + '</small></dd></div>' +
          '<div><dt>Stage</dt><dd><b>' + (idle ? '—' : m.state.phase === 'CALL_ENDED' ? 'Wrap-up' : esc(ins.stage)) + '</b></dd></div>' +
          '<div><dt>Next best action</dt><dd class="rv-nba"><i class="rv-dot rv-t-warn" aria-hidden="true"></i><b>' + (na ? esc(na.label) : '—') + '</b><small>' + (na ? esc(na.detail) : '') + '</small></dd></div>' +
          '<div><dt>Escalation risk</dt><dd><b>' + (idle ? '—' : esc(ins.escalation)) + '</b><small>' + (idle ? '' : esc(ins.escalation_note)) + '</small></dd></div>' +
        '</dl><p class="rv-faint rv-note">Categories only — no confidence scores are shown.</p></section>' +
      '<section class="rv-panel rv-tools" aria-labelledby="rv-tools-h"><header class="rv-ph"><div><h2 id="rv-tools-h">Tools</h2><p>Call actions</p></div></header>' +
        '<div class="rv-tgrid">' + tools + '</div>' + (m.toolMsg ? '<p class="rv-toolmsg" role="status">' + esc(m.toolMsg) + '</p>' : '') + '</section>' +
      '<section class="rv-panel rv-voice" aria-labelledby="rv-voice-h"><header class="rv-ph"><div><h2 id="rv-voice-h">Voice profile</h2></div>' + dot('off', 'NOT CONNECTED') + '</header>' +
        '<div class="rv-vp"><span class="rv-vpico" aria-hidden="true">' + waveform(9, 'idle') + '</span><div><b>' + esc(m.voice.display) + ' · ' + esc(m.voice.mode) + '</b>' +
        '<small>Clone: ' + esc(m.voice.clone) + ' · Authorized: ' + (m.voice.authorized ? 'yes' : 'not yet') + '</small><small>' + esc(m.voice.note) + '</small></div></div></section>';
  }

  function renderCallId(m) {
    return '<div class="rv-cid"><span class="rv-k">Call ID</span><b class="rv-mono">' + esc(m.call.work_order_id) + '</b></div><div class="rv-cid"><span class="rv-k">Started</span><b>' +
      (m.state.phase === 'IDLE' || m.state.phase === 'RINGING' ? '—' : esc(m.call.started_label)) + '</b></div>' +
      '<button type="button" class="rv-iconbtn" data-act="copy" aria-label="Copy call ID">' + ico('copy') + '</button>';
  }
  function renderQuality(m) {
    var s = m.state, deg = s.phase === 'DEGRADED', live = V.isLive(s);
    var lvl = !live ? 0 : deg ? 1 : 4;
    var bars = [1, 2, 3, 4].map(function (i) { return '<i class="' + (i <= lvl ? 'on' : '') + '" style="height:' + (5 + i * 4) + 'px"></i>'; }).join('');
    return '<span class="rv-qbars rv-t-' + (deg ? 'warn' : live ? 'ok' : 'off') + '" aria-hidden="true">' + bars + '</span>' +
      '<div class="rv-cid"><span class="rv-k">Call quality</span><b>' + (!live ? '—' : deg ? 'Poor' : 'Good') + '</b></div>' +
      '<div class="rv-cid"><span class="rv-k">Latency</span><b>' + (!live ? '—' : deg ? 'Lost' : '24 ms') + '</b></div><span class="rv-simtag">SIMULATED</span>';
  }
  function renderScenes(m) {
    return '<div class="rv-scenes" id="rv-scenes" role="dialog" aria-label="Preview states"><header><b>Preview states</b><span class="rv-faint">Every state is reached by replaying simulated call events.</span>' +
      '<button type="button" class="rv-ghost" data-act="scenes-close">Close</button></header><div class="rv-sgrid">' +
      m.scenes.map(function (sc) { return '<a href="#scene=' + esc(sc.id) + '"' + (sc.id === m.sceneId ? ' aria-current="true"' : '') + '>' + esc(sc.label) + '</a>'; }).join('') +
      '</div><div class="rv-sact"><button type="button" class="rv-ghost" data-act="step">Next scripted line</button>' +
      '<button type="button" class="rv-ghost" data-act="sim" data-arg="CUSTOMER_SPEECH">Customer speaks</button><button type="button" class="rv-ghost" data-act="sim" data-arg="REPLICANT_SPEECH">Replicant speaks</button>' +
      '<button type="button" class="rv-ghost" data-act="sim" data-arg="LINK_LOST">Drop link</button><button type="button" class="rv-ghost" data-act="sim" data-arg="LINK_RESTORED">Restore link</button></div></div>';
  }
  function renderLog(m) {
    return '<div class="rv-scenes rv-log" role="dialog" aria-label="Event log"><header><b>Event log</b><span class="rv-faint">Kept in this browser tab only.</span><button type="button" class="rv-ghost" data-act="log-close">Close</button></header>' +
      '<ol>' + (m.audit.length ? m.audit.slice().reverse().map(function (e) { return '<li><span class="rv-mono">#' + e.seq + '</span> <b>' + esc(e.type) + '</b> ' + esc(e.detail || '') + '</li>'; }).join('') : '<li class="rv-faint">No events yet.</li>') + '</ol></div>';
  }

  /* Static frame: regions are filled by paint(). The coaching textarea lives here so it keeps focus and text. */
  function frame() {
    return '<div class="rv-subbar" id="rv-subbar"></div>' +
      '<div class="rv-top"><div class="rv-title"><h1>Replicant Voice</h1><p>Live call console</p></div>' +
        '<dl class="rv-strip" id="rv-strip" aria-label="System status"></dl>' +
        '<div class="rv-pflag" role="note"><b>Preview · fixture</b><span>Simulated call. No phone line, audio, voice clone or model.</span></div></div>' +
      '<section class="rv-call" id="rv-call" aria-label="Current call"></section>' +
      '<div class="rv-grid">' +
        '<section class="rv-panel rv-think" id="rv-think" aria-label="LLM thinking — analysis summary"></section>' +
        '<section class="rv-panel rv-tr" aria-labelledby="rv-tr-h"><header class="rv-ph" id="rv-tr-head"></header>' +
          '<ol class="rv-lines" id="rv-lines" role="log" aria-live="polite" aria-relevant="additions" aria-labelledby="rv-tr-h" tabindex="0"></ol>' +
          '<footer class="rv-trfoot" id="rv-tr-foot"></footer></section>' +
        '<aside class="rv-side" id="rv-side" aria-label="Customer and call details"></aside>' +
        '<section class="rv-panel rv-coach" aria-labelledby="rv-coach-h"><header class="rv-ph" id="rv-coach-head"></header>' +
          '<label class="rv-sr" for="rv-coach-in" id="rv-coach-lab">Private message to Replicant</label>' +
          '<textarea id="rv-coach-in" maxlength="500" rows="2" placeholder="Type a message to your Replicant…" aria-describedby="rv-coach-help"></textarea>' +
          '<div class="rv-chelp"><span id="rv-coach-help">Private coaching only — customer cannot see this.</span><span id="rv-count" class="rv-mono">0/500</span></div>' +
          '<div class="rv-cact"><div class="rv-chips" id="rv-quick"></div><button type="button" class="rv-send" data-act="send" id="rv-send">Send' + ico('send') + '</button></div>' +
          '<p class="rv-cerr" id="rv-cerr" role="alert"></p>' +
          '<ul class="rv-clog" id="rv-clog" aria-label="Private coaching history"></ul></section>' +
        '<div class="rv-panel rv-callid" id="rv-callid"></div>' +
        '<section class="rv-takewrap" id="rv-take" aria-label="Emergency takeover"></section>' +
        '<div class="rv-panel rv-quality" id="rv-quality"></div>' +
      '</div>' +
      '<div id="rv-overlay"></div><div class="rv-sr" id="rv-announce" role="status" aria-live="assertive"></div>';
  }

  /* ---------------- controller ---------------- */
  function createConsole(mount, deps) {
    deps = deps || {};
    var F = root.ReplicantVoiceFixture;
    var timers = deps.timers || { set: function (f, ms) { return setTimeout(f, ms); }, clear: function (id) { clearTimeout(id); }, every: function (f, ms) { return setInterval(f, ms); }, stop: function (id) { clearInterval(id); } };
    var m, A, unsubs = [], tick = null;

    function load(sceneId) {
      unsubs.forEach(function (u) { u(); }); unsubs = [];
      A = (deps.adapters || F.createFixtureAdapters)({ scene: sceneId, timers: timers, takeoverMs: deps.takeoverMs, clock: deps.clock });
      var errs = V.validateAdapters(A);
      if (errs.length) { mount.innerHTML = '<div class="rv-empty">Console adapters rejected: ' + esc(errs.join('; ')) + '</div>'; return false; }
      var ctx = A.customer.getCustomerContext();
      m = { sceneId: A.scene ? A.scene.id : null, scenes: F.SCENES, state: A.initialState || V.initial(), elapsed: A.elapsed || 0,
        call: A.call.status().call, customer: ctx.customer, insights: ctx.insights, voice: A.voice.profile(), tools: A.tools.listTools(),
        lines: A.transcript.history(), reasoning: A.reasoning.summary(), coach: A.coach.history(), audit: A.audit.list(), quick: F.QUICK_COACH,
        scenesOpen: false, logOpen: false, keypadOpen: false, moreOpen: false, dtmf: '', toolMsg: '', endedBy: null };
      unsubs.push(A.call.subscribe(onCallEvent));
      unsubs.push(A.transcript.subscribe(function (l) { m.lines = A.transcript.history(); paintTranscript(true); }));
      return true;
    }
    function audit(type, detail) { A.audit.append({ type: type, detail: detail || '' }); m.audit = A.audit.list(); }
    function announce(t) { var a = mount.querySelector('#rv-announce'); if (a) a.textContent = t; }

    function onCallEvent(ev) {
      var before = m.state, after = V.transition(m.state, ev);
      if (after.rejected) { audit('REJECTED', after.rejected); return; }
      if (ev === 'HANGUP') m.endedBy = before.owner;
      m.state = after; audit(ev, before.phase + ' → ' + after.phase);
      if (ev === 'TAKEOVER') announce('Taking over. Replicant has stopped speaking.');
      if (ev === 'TAKEOVER_CONFIRMED') announce('You are live. Replicant is muted and still listening.');
      if (ev === 'HANGUP') announce('Call ended.');
      m.keypadOpen = m.keypadOpen && V.isLive(after); m.moreOpen = false;
      paint();
      if (ev === 'TAKEOVER_CONFIRMED') { var ta = mount.querySelector('#rv-coach-in'); if (ta && deps.focusCoachOnTakeover !== false) ta.focus(); }
    }

    function q(sel) { return mount.querySelector(sel); }
    function set(sel, html) { var el = q(sel); if (el) el.innerHTML = html; }
    function paintTranscript(scroll) {
      set('#rv-tr-head', renderTranscriptHead(m)); set('#rv-lines', renderTranscript(m)); set('#rv-tr-foot', renderTranscriptFoot(m));
      var ol = q('#rv-lines'); if (scroll && ol) ol.scrollTop = ol.scrollHeight;
    }
    function paint() {
      var s = m.state;
      mount.setAttribute('data-phase', s.phase); mount.setAttribute('data-owner', s.owner); mount.setAttribute('data-takeover', V.takeoverState(s));
      set('#rv-subbar', renderSubnav(m)); set('#rv-strip', renderStrip(m)); set('#rv-call', renderCallbar(m));
      set('#rv-think', renderThinking(m)); paintTranscript(true); set('#rv-side', renderSide(m));
      set('#rv-coach-head', renderCoachHead(m)); set('#rv-quick', renderQuick(m)); set('#rv-clog', renderCoachLog(m));
      set('#rv-callid', renderCallId(m)); set('#rv-take', renderTakeover(m)); set('#rv-quality', renderQuality(m));
      set('#rv-overlay', (m.scenesOpen ? renderScenes(m) : '') + (m.logOpen ? renderLog(m) : ''));
      var human = s.owner === 'HUMAN', ta = q('#rv-coach-in'), send = q('#rv-send'), lab = q('#rv-coach-lab');
      if (ta) { ta.placeholder = human ? 'Ask your Replicant for a suggestion…' : 'Type a message to your Replicant…'; ta.disabled = !V.isLive(s); }
      if (lab) lab.textContent = human ? 'Private question to Replicant' : 'Private message to Replicant';
      if (send) { send.innerHTML = (human ? 'Get suggestion' : 'Send') + ico('send'); send.disabled = !V.isLive(s); }
    }
    function measure() {
      var g = q('.rv-grid'); if (!g || !g.getBoundingClientRect) return;
      mount.style.setProperty('--rv-gtop', Math.round(g.getBoundingClientRect().top + (root.scrollY || 0)) + 'px');
      var ol = q('#rv-lines'); if (ol) ol.scrollTop = ol.scrollHeight;
    }
    function startClock() {
      if (tick) timers.stop(tick);
      if (!timers.every) return;
      tick = timers.every(function () {
        if (!V.isLive(m.state)) return;
        m.elapsed++; var t = q('#rv-timer'); if (t) t.textContent = V.fmtClock(m.elapsed);
      }, 1000);
    }

    function sendCoach(text) {
      var ta = q('#rv-coach-in'), err = q('#rv-cerr');
      text = String(text != null ? text : (ta ? ta.value : '')).trim();
      if (!text && m.state.owner !== 'HUMAN') { if (err) err.textContent = 'Type a message first.'; return Promise.resolve(null); }
      if (err) err.textContent = '';
      var p = m.state.owner === 'HUMAN' ? A.coach.requestSuggestion(text) : A.coach.sendPrivateInstruction(text);
      return p.then(function (res) {
        if (!res.ok) { if (err) err.textContent = res.code === 'TOO_LONG' ? 'Keep it under 500 characters.' : 'Message not sent.'; return res; }
        audit(res.item.kind === 'SUGGESTION' ? 'SUGGESTION_REQUESTED' : 'COACHING_SENT', '(private)');
        m.coach = A.coach.history(); if (ta) { ta.value = ''; updateCount(); }
        set('#rv-clog', renderCoachLog(m)); announce(res.item.kind === 'SUGGESTION' ? 'Suggestion ready.' : 'Coaching received.');
        return res;
      });
    }
    function updateCount() { var ta = q('#rv-coach-in'), c = q('#rv-count'); if (ta && c) c.textContent = ta.value.length + '/500'; }

    function onClick(ev) {
      var b = ev.target.closest ? ev.target.closest('[data-act]') : null; if (!b || b.disabled) return;
      var a = b.getAttribute('data-act'), arg = b.getAttribute('data-arg');
      if (a === 'takeover') { audit('TAKEOVER_PRESSED', 'operator'); A.call.takeover(); return; }
      if (a === 'mute') { m.state.muted ? A.call.unmute() : A.call.mute(); return; }
      if (a === 'hold') { A.call.hold(); return; }
      if (a === 'resume') { A.call.resume(); return; }
      if (a === 'hangup') { A.call.hangup(); return; }
      if (a === 'keypad') { m.keypadOpen = !m.keypadOpen; m.moreOpen = false; set('#rv-call', renderCallbar(m)); return; }
      if (a === 'dtmf') { m.dtmf = (m.dtmf + arg).slice(-12); audit('KEYPAD', arg + ' (not sent)'); set('#rv-call', renderCallbar(m)); return; }
      if (a === 'more') { m.moreOpen = !m.moreOpen; m.keypadOpen = false; set('#rv-call', renderCallbar(m)); return; }
      if (a === 'scenes') { m.scenesOpen = !m.scenesOpen; m.moreOpen = false; paint(); return; }
      if (a === 'scenes-close') { m.scenesOpen = false; paint(); var sb = q('[data-act="scenes"]'); if (sb) sb.focus(); return; }
      if (a === 'log') { m.logOpen = true; m.moreOpen = false; paint(); return; }
      if (a === 'log-close') { m.logOpen = false; paint(); return; }
      if (a === 'step') { A.transcript._step && A.transcript._step(); return; }
      if (a === 'sim') { A.call._emit && A.call._emit(arg); return; }
      if (a === 'send') { sendCoach(); return; }
      if (a === 'quick') { var ta = q('#rv-coach-in'); if (ta && !ta.disabled) { ta.value = arg; updateCount(); ta.focus(); } return; }
      if (a === 'tool') {
        A.tools.invoke(arg).then(function (r) { m.toolMsg = (m.tools.filter(function (t) { return t.id === arg; })[0] || {}).label + ': ' + (r.reason || r.code) + ' Nothing was run.'; audit('TOOL_BLOCKED', arg); set('#rv-side', renderSide(m)); });
        return;
      }
      if (a === 'copy') { try { root.navigator.clipboard.writeText(m.call.work_order_id).catch(function () {}); } catch (e) { /* clipboard optional */ } announce('Call ID copied.'); return; }
    }
    function onKey(ev) {
      if (ev.key === 'Escape') {
        if (m.keypadOpen || m.moreOpen) { m.keypadOpen = m.moreOpen = false; set('#rv-call', renderCallbar(m)); return; }
        if (m.scenesOpen || m.logOpen) { m.scenesOpen = m.logOpen = false; paint(); return; }
      }
      if (ev.target && ev.target.id === 'rv-coach-in' && ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); sendCoach(); }
    }
    function onHash() {
      var h = (root.location && root.location.hash) || '', mm = h.match(/scene=([\w-]+)/);
      var id = mm ? mm[1] : 'live';
      if (m && id === m.sceneId) return;
      if (load(id)) { paint(); measure(); }
    }

    mount.innerHTML = frame();
    mount.addEventListener('click', onClick);
    mount.addEventListener('input', function (ev) { if (ev.target && ev.target.id === 'rv-coach-in') updateCount(); });
    (deps.keyTarget || root.document).addEventListener('keydown', onKey);
    if (root.addEventListener) root.addEventListener('hashchange', onHash);
    var h0 = (root.location && root.location.hash) || '', m0 = h0.match(/scene=([\w-]+)/);
    if (!load(m0 ? m0[1] : (deps.scene || 'live'))) return null;
    paint(); measure(); startClock();
    if (root.addEventListener) root.addEventListener('resize', measure);
    return { model: function () { return m; }, adapters: function () { return A; }, paint: paint, sendCoach: sendCoach, load: function (id) { load(id); paint(); } };
  }

  var API = { renderStrip: renderStrip, renderCallbar: renderCallbar, renderThinking: renderThinking, renderTranscript: renderTranscript,
    renderTranscriptFoot: renderTranscriptFoot, renderCoachHead: renderCoachHead, renderCoachLog: renderCoachLog, renderTakeover: renderTakeover,
    renderSide: renderSide, renderQuality: renderQuality, renderScenes: renderScenes, renderSubnav: renderSubnav, frame: frame, waveform: waveform,
    activity: activity, speakingLine: speakingLine, createConsole: createConsole, esc: esc };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.ReplicantVoiceUI = API;
})(typeof window !== 'undefined' ? window : globalThis);
