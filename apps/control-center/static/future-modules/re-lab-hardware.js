/* AI NATION RE LAB R1 — Hardware Workbench (frontend render surface).
 *
 * An ADDITIVE layout over the SAME frozen Case Fabric API consumed by re-lab-case.js.
 * It does not create a new product, a new backend, or any new authority. It re-presents one
 * hardware case as four panels — Evidence (photographs + annotated observations), RE Analyst
 * (the existing Case Fabric conversation), Instruments (a presentational tool dock), and Lab
 * Notebook (operator records) — and teaches an operator new to electronics.
 *
 * TRUTH DISCIPLINE — this file never claims durability it does not have:
 *   - The backend has NO photo-upload, notebook, instrument-control or device-discovery API.
 *   - Photographs the operator opens here are LOCAL-ONLY previews (this browser, never saved to
 *     the case). The only case-saved images are admitted artifacts already in the context packet.
 *   - Notebook notes and instrument logs are LOCAL-ONLY (localStorage, best-effort, per browser).
 *     They become durable case evidence ONLY by promotion through a REAL contract: a human
 *     experiment observation (-> OBSERVED evidence), an unknown, or a hypothesis.
 *   - The instrument dock renders text only. It performs no serial probe, no power output, no
 *     JTAG scan, no firmware read, and makes NO network or device call by rendering or by click.
 *   - Evidence truth stays the backend's: this file reuses the case render API for evidence cards.
 */
(function (root) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function has(v) { return v !== undefined && v !== null && v !== ''; }

  /* The exact research/authorization acknowledgment required before the hardware workflow.
   * This is a UI acknowledgment only. It is NOT permission to perform any physical operation,
   * and it is never sent to the backend or stored on the case. */
  var ACK_TEXT = 'I confirm that I own this hardware or have authorization to examine it. ' +
    'I understand that physical testing may damage the device or interrupt service. ' +
    'I am using RE Lab for lawful research, education, or interoperability.';

  /* ackState: { ackChecked, back }. back==='workbench' means a reopened case is entering the
   * workbench (back returns to that case); otherwise it is the New Case create flow. Either way the
   * gate is mandatory before the workbench opens. */
  function renderAck(ackState) {
    var checked = !!(ackState && ackState.ackChecked);
    var toWorkbench = ackState && ackState.back === 'workbench';
    var backBtn = toWorkbench
      ? '<button class="rc-back" data-act="hw-ack-cancel">← Back to case</button>'
      : '<button class="rc-back" data-act="pick-target-back">← Change target type</button>';
    return '' +
      '<div class="rc-home rh-ackwrap">' +
        backBtn +
        '<div class="rh-ack">' +
          '<div class="rh-ack-k">⌨ HARDWARE WORKBENCH · RESEARCH ACKNOWLEDGMENT</div>' +
          '<h1>Before you open the Hardware Workbench</h1>' +
          '<p class="rh-ack-lead">The Hardware Workbench is for examining a physical device you are allowed to examine. ' +
            'Working on real hardware can damage it or interrupt a service that depends on it. Please read and confirm:</p>' +
          '<label class="rh-ack-box"><input type="checkbox" id="rh-ack-check"' + (checked ? ' checked' : '') + '> ' +
            '<span>' + esc(ACK_TEXT) + '</span></label>' +
          '<div class="rh-ack-note">This confirmation records your acknowledgment in this screen only. ' +
            'It is <b>not</b> permission for RE Lab to perform any physical operation, and it is never sent to the module or saved on a case. ' +
            'Nothing here powers, probes, reads or writes a device.</div>' +
          '<button class="rc-btn primary" id="rh-ack-go"' + (checked ? '' : ' disabled') + ' data-act="hw-ack-accept">Enter the Hardware Workbench →</button>' +
        '</div>' +
      '</div>';
  }

  /* ---------------- instrument dock (presentational only) ----------------
   * Every instrument is MANUAL: RE Lab R1 exposes no instrument-control API, so no connection
   * state can be observed. The dock teaches what each tool is for and how a reading becomes case
   * evidence (through a human experiment), and it is honest that nothing is auto-detected. */
  var INSTRUMENTS = [
    { id: 'bus-pirate', name: 'Bus Pirate', kind: 'Multi-protocol bus tool',
      use: 'Talk to SPI, I²C, UART and 1-Wire chips by hand; read a flash JEDEC ID; sniff a bus.',
      teach: 'A pocket adapter between your PC and a chip’s pins. You type commands; it toggles the pins.' },
    { id: 'bit-pirate', name: 'ESP32 Bit Pirate', kind: 'ESP32 bus tool',
      use: 'An ESP32 build of the same idea — bus poking over USB, with Wi-Fi left unused here.',
      teach: 'Same role as the Bus Pirate on cheaper, common hardware.' },
    { id: 'fiddy', name: 'Fiddy / Fiddy Plus', kind: 'Flash / level helper',
      use: 'Help with low-voltage flash parts and level translation while reading storage.',
      teach: 'Keeps a 1.8 V flash chip from being damaged by 3.3 V signals.' },
    { id: 'uart', name: 'UART adapter', kind: 'Serial console',
      use: 'Read a board’s boot log and serial console on the TX/RX/GND header.',
      teach: 'The most common first step: watch what the device prints as it starts.' },
    { id: 'logic', name: 'Logic analyzer', kind: 'Digital capture',
      use: 'Capture several pins at once to see the actual signals on a bus.',
      teach: 'A recorder for digital wires; you read the captured waveform afterwards.' },
    { id: 'jtag', name: 'JTAG / SWD (future)', kind: 'Debug port', future: true,
      use: 'Chip debug and halt/step. Not wired to any control here.',
      teach: 'A manufacturing debug port; powerful and easy to misuse, so it stays manual.' },
    { id: 'flash', name: 'Flash reader (future)', kind: 'Storage reader', future: true,
      use: 'Clip onto a flash chip and read its contents. Not wired to any control here.',
      teach: 'Reads the stored firmware image for offline analysis.' }
  ];

  function instrumentCard(t) {
    var state = t.future ? 'FUTURE' : 'MANUAL';
    var scls = t.future ? 'future' : 'manual';
    return '<div class="rh-inst ' + scls + '">' +
      '<div class="rh-inst-h"><span class="rh-inst-name">' + esc(t.name) + '</span>' +
        '<span class="rh-inst-state ' + scls + '">' + state + '</span></div>' +
      '<div class="rh-inst-kind">' + esc(t.kind) + '</div>' +
      '<p class="rh-inst-use">' + esc(t.use) + '</p>' +
      '<p class="rh-inst-teach"><span class="rh-teach-k">What it is</span> ' + esc(t.teach) + '</p>' +
      (t.future
        ? '<div class="rh-inst-foot">Listed for planning. No control exists in R1.</div>'
        : '<button class="rc-btn ghost sm" data-act="hw-log-instrument" data-arg="' + esc(t.id) + '">Record a reading from this tool</button>') +
      '</div>';
  }

  /* Bus Pirate 5 capture helper. The operator pastes serial output they captured at the bench; the
   * two actions are the only honest ones: submit that pasted text to the analyst to explain, or
   * keep it as a local notebook measurement. There is NO transmit, power, pull-up, JTAG or flash
   * control here, and no claim that any physical operation happened. */
  function renderBusPirate(st) {
    var draft = (st && st.hw && st.hw.busDraft) || '';
    return '<div class="rh-bus">' +
      '<div class="rh-sec-h">Bus Pirate 5 capture <span class="rh-hint">paste what you captured · nothing is transmitted</span></div>' +
      teach('Reading a Bus Pirate', 'The Bus Pirate sits between your PC and a chip and lets you talk to a bus (UART, SPI, I²C) by hand. ' +
        'Capture its serial output in your terminal, paste it here, and Scrappy can explain what the settings, voltages and bytes mean. ' +
        'Scrappy cannot send commands, set power or pull-ups, or flash firmware — those stay in your hands at the bench.') +
      '<textarea id="rh-bus-text" class="rh-bus-text" maxlength="4000" placeholder="e.g. UART @ 115200 8N1&#10;[ 0.00] U-Boot 2021.04 ...&#10;3.28V on VPU">' + esc(draft) + '</textarea>' +
      '<div class="rh-bus-actions">' +
        '<button type="button" class="rc-btn primary sm" data-act="hw-bus-explain">Ask Scrappy to explain this capture</button>' +
        '<button type="button" class="rc-btn ghost sm" data-act="hw-bus-note">Save capture to notebook</button>' +
        '<span class="rh-hint">“Explain” sends this text to the analyst as your question. It is not a device command.</span>' +
      '</div>' +
    '</div>';
  }
  function renderInstruments(st) {
    return '<div class="rh-panel">' +
      '<div class="rh-banner info">ℹ Read-only bench. RE Lab R1 has no instrument-control interface, so no tool is ' +
        'detected, connected, powered or driven from here. Each tool is <b>manual</b>: you use it at the bench, then record ' +
        'what you measured — that recorded reading is what can become case evidence.</div>' +
      renderBusPirate(st) +
      '<div class="rh-inst-grid">' + INSTRUMENTS.map(instrumentCard).join('') + '</div>' +
    '</div>';
  }

  /* ---------------- evidence / photographs panel ----------------
   * Saved case images = admitted artifacts (artifact_type image/photo) already in the packet.
   * Local previews = files the operator opened in THIS browser; they are never uploaded or saved. */
  function isImageArtifact(a) {
    var t = String(a && a.artifact_type || '').toLowerCase();
    return t.indexOf('image') >= 0 || t.indexOf('photo') >= 0;
  }
  function renderEvidencePanel(st, R) {
    var packet = st.context && st.context.packet ? st.context.packet : {};
    var arts = arr(packet.artifacts).filter(isImageArtifact);
    var ev = arr(packet.evidence);
    var previews = arr(st.hw && st.hw.previews);

    var saved = arts.length
      ? '<div class="rh-gal">' + arts.map(function (a) {
          return '<div class="rh-shot saved"><div class="rh-shot-ph">▣</div>' +
            '<div class="rh-shot-meta"><span class="rh-shot-n">' + esc(a.display_name || a.artifact_id) + '</span>' +
            '<span class="rh-tag saved">SAVED CASE ARTIFACT</span>' +
            '<span class="rh-shot-id">' + esc(a.artifact_id) + '</span></div></div>';
        }).join('') + '</div>'
      : '<div class="rc-empty-sm">No image artifact is admitted on this case. Admitted images appear here as saved case references.</div>';

    var local = previews.length
      ? '<div class="rh-gal">' + previews.map(function (p, i) {
          return '<div class="rh-shot local"><img class="rh-shot-img" alt="' + esc(p.name) + '" src="' + esc(p.url) + '" data-act="hw-zoom" data-arg="' + i + '">' +
            '<div class="rh-shot-meta"><span class="rh-shot-n">' + esc(p.name) + '</span>' +
            '<span class="rh-tag local">LOCAL PREVIEW · NOT SAVED</span>' +
            (p.sha ? '<span class="rh-shot-id">sha256 ' + esc(p.sha.slice(0, 16)) + '…</span>' : '<span class="rh-shot-id">hashing…</span>') +
            (has(p.note) ? '<div class="rh-shot-note">' + esc(p.note) + '</div>' : '') +
            '<div class="rh-shot-ann"><input class="rh-ann-in" id="rh-ann-' + i + '" maxlength="500" placeholder="Annotate / suspected component (local only)" value="' + esc(p.note || '') + '">' +
            '<button class="rc-btn ghost sm" data-act="hw-annotate" data-arg="' + i + '">Save note (this browser)</button></div>' +
            '</div></div>';
        }).join('') + '</div>'
      : '<div class="rc-empty-sm">No local photo opened yet.</div>';

    return '<div class="rh-panel">' +
      teach('Photographs', 'Start every hardware case with clear, well-lit photos of both sides of the board. ' +
        'You mark the chips and headers you suspect, then ask the analyst about them. Photos you open here stay on ' +
        'this computer — they are not uploaded. Only an image an operator formally admitted as a case artifact is saved.') +
      '<div class="rh-sec-h">Saved case images <span class="rh-hint">from the admitted case packet</span></div>' + saved +
      '<div class="rh-sec-h">Local photographs <span class="rh-hint">this browser only · never uploaded</span>' +
        '<label class="rc-btn ghost sm rh-add"><input type="file" id="rh-photo-in" accept="image/*" multiple hidden>Open photos…</label></div>' +
      '<div class="rh-banner warn">Local photographs and their notes live only in this browser. They are <b>not</b> case evidence. ' +
        'To make a measurement part of the case, record it as a reading in the Lab Notebook — that uses the real human-experiment path.</div>' +
      local +
      '<div class="rh-sec-h">Evidence in the case packet <span class="rh-hint">backend truth · ' + ev.length + '</span></div>' +
      (ev.length ? '<div class="rc-evs">' + ev.map(function (e) { return R.evidenceCard(e, false); }).join('') + '</div>'
                 : '<div class="rc-empty-sm">No evidence yet. Recorded measurements and analyst-run actions appear here with their IDs and hashes.</div>') +
      '<div class="rc-ledger-link"><button class="rc-btn ghost" data-act="open-r0" data-arg="evidence">Open full evidence ledger (R0) →</button></div>' +
    '</div>';
  }

  /* ---------------- lab notebook ----------------
   * Local scratch records (this browser). Each record can be promoted through a REAL contract:
   *   measurement  -> if a pending EXPERIMENT exists, record it as the human observation (OBSERVED)
   *   question     -> POST /unknowns
   *   hypothesis   -> POST /hypotheses
   * Until promoted, a record is explicitly NOT durable. */
  var NOTE_KINDS = [
    { k: 'note', label: 'Note / observation' },
    { k: 'measurement', label: 'Measurement' },
    { k: 'question', label: 'Question (unknown)' },
    { k: 'hypothesis', label: 'Hypothesis' },
    { k: 'experiment', label: 'Proposed experiment' }
  ];
  /* Actions are keyed by the note's stable id, never its array position, so a promotion that
   * resolves after the list changed can only ever affect its own note. While a promotion is in
   * flight the note shows "Saving…" and its promote/delete controls are withheld (no duplicate
   * submit, no delete mid-flight). A note is marked saved only after a confirmed success. */
  /* Four mutually exclusive states, from durable status + the transient live-promise set:
   *   promoted            -> SAVED, no actions
   *   live (promise now)  -> SAVING…, promote withheld (no duplicate), Delete kept
   *   attempt (uncertain) -> OUTCOME UNKNOWN: the backend may already have it; offer a manual
   *                          case inspection and an explicitly confirmed retry, plus Delete. Never auto.
   *   otherwise           -> LOCAL ONLY, promote + Delete
   * Actions are keyed by the stable note id, never an array index. */
  function noteEntry(n, pendingExps, live, selection) {
    var id = esc(n.id || '');
    var promote = '';
    if (n.kind === 'question') promote = '<button class="rc-btn ghost sm" data-act="hw-promote-unknown" data-arg="' + id + '">Add to case unknowns →</button>';
    else if (n.kind === 'hypothesis') promote = '<button class="rc-btn ghost sm" data-act="hw-promote-hyp" data-arg="' + id + '">Add to case hypotheses →</button>';
    else if (n.kind === 'measurement') {
      if (n.simulated) {
        /* F5: a SIMULATED capture is a local research note. It can NEVER satisfy or complete a
         * pending physical measurement — no promote control is rendered for it at all. */
        promote = '<span class="rh-hint">SIMULATED capture — a local, clearly labeled research note. It cannot satisfy or complete a physical measurement request.</span>';
      } else if (pendingExps && pendingExps.length) {
        /* F5: explicit destination selection — the exact request ID and its instruction. */
        var chosen = selection && pendingExps.some(function (r) { return r.request_id === selection; }) ? selection : '';
        promote = '<label class="rh-exp-pick">Record against: <select id="rh-exp-' + id + '" class="rh-exp-sel" data-experiment-note="' + id + '">' +
          '<option value=""' + (!chosen ? ' selected' : '') + '>Select an experiment…</option>' +
          pendingExps.map(function (r) {
            return '<option value="' + esc(r.request_id) + '"' + (r.request_id === chosen ? ' selected' : '') + '>' + esc(String(r.request_id)) + ' — ' + esc(String((r && (r.instruction || (r.proposal && r.proposal.instruction))) || r.kind || 'experiment').slice(0, 90)) + '</option>';
          }).join('') + '</select></label>' +
          '<button class="rc-btn ghost sm" data-act="hw-promote-measurement" data-arg="' + id + '">Record as the selected experiment result →</button>' +
          (n.requestId ? '<span class="rh-hint">bound to ' + esc(n.requestId) + '</span>' : '');
      } else {
        promote = '<span class="rh-hint">To save a measurement as evidence, the analyst first requests a measurement (an experiment). Then record it here and select WHICH pending experiment it answers.</span>';
      }
    }
    var del = '<button class="rc-btn ghost sm" data-act="hw-note-del" data-arg="' + id + '">Delete</button>';
    var isLive = !!(live && live[n.id]);
    var uncertain = !n.promoted && !isLive && n.attempt;
    var tag = n.promoted ? '<span class="rh-tag saved">PROMOTED → ' + esc(n.promoted) + ' · confirmed saved</span>'
      : isLive ? '<span class="rh-tag pending">SAVING…</span>'
      : uncertain ? '<span class="rh-tag uncertain">OUTCOME UNKNOWN</span>'
      : '<span class="rh-tag local">LOCAL ONLY</span>';
    var actions;
    if (n.promoted) actions = '';
    else if (isLive) actions = '<div class="rh-note-act"><span class="rh-hint">Saving to the case… no confirmation received yet.</span>' + del + '</div>';
    else if (uncertain) {
      promote = promote.replace(/>[^<]*<\/button>/, '>Save again…</button>');
      actions = '<div class="rh-note-uncertain">This promotion did not confirm. <b>The case may already have it</b> — check the case before saving again; saving is never retried for you.' +
        (n.attempt.startedAt ? '<div>Attempted: ' + esc(n.attempt.startedAt) + '</div>' : '') +
        (n.attempt.message ? '<div>' + esc(n.attempt.message) + '</div>' : '') + '</div>' +
        '<div class="rh-note-act"><button class="rc-btn ghost sm" data-act="hw-review-attempt" data-arg="' + id + '">Check case records →</button>' + promote + del + '</div>';
    }
    else actions = '<div class="rh-note-act">' + promote + del + '</div>';
    return '<div class="rh-note ' + esc(n.kind) + (n.promoted ? ' promoted' : '') + (isLive ? ' promoting' : '') + (uncertain ? ' uncertain' : '') + '">' +
      '<div class="rh-note-h"><span class="rh-note-k">' + esc((NOTE_KINDS.filter(function (x) { return x.k === n.kind; })[0] || {}).label || n.kind) + '</span>' +
      tag + '<span class="rh-note-t">' + esc(n.at || '') + '</span></div>' +
      '<div class="rh-note-body">' + esc(n.text) + '</div>' + actions +
    '</div>';
  }
  function renderNotebook(st) {
    var notes = arr(st.hw && st.hw.notes);
    var reqs = arr(st.requests);
    /* F5: the operator explicitly selects the destination experiment; the UI never silently
     * picks "the first pending experiment" for a measurement note. */
    var pendingExps = reqs.filter(function (r) { return r.kind === 'EXPERIMENT' && String(r.status).toUpperCase() === 'PENDING'; });
    var draftKind = (st.hw && st.hw.noteKind) || 'note';
    var draftText = (st.hw && st.hw.noteDraft) || '';
    var opts = NOTE_KINDS.map(function (x) { return '<option value="' + x.k + '"' + (x.k === draftKind ? ' selected' : '') + '>' + esc(x.label) + '</option>'; }).join('');
    return '<div class="rh-panel">' +
      teach('Lab notebook', 'Keep a running log: what you see, what you measured, what you still wonder, and what to try next. ' +
        'Everything you type here is saved only in this browser. When a note is worth keeping on the case, promote it — a ' +
        'question becomes a case unknown, a hypothesis becomes a case hypothesis, and a measurement becomes OBSERVED evidence ' +
        'through the analyst’s experiment request. You always pick WHICH pending experiment a measurement answers.') +
      '<div class="rh-nb-compose">' +
        '<select id="rh-note-kind" class="rh-nb-kind">' + opts + '</select>' +
        '<textarea id="rh-note-text" class="rh-nb-text" maxlength="2000" placeholder="e.g. U-something near the SFP cage reads &quot;Pulse HT7229NL&quot; — Ethernet magnetics, not flash.">' + esc(draftText) + '</textarea>' +
        '<button class="rc-btn primary sm" data-act="hw-note-add">Add to notebook</button>' +
      '</div>' +
      '<div class="rh-banner warn">The notebook is local to this browser and is <b>not</b> durable case state. ' +
        'Only confirmed promotions are marked saved. An OUTCOME UNKNOWN entry may already exist in the case; check before retrying. ' +
        'SIMULATED captures stay local research notes and can never complete a physical measurement.</div>' +
      (notes.length ? '<div class="rh-notes">' + notes.map(function (n) {
        var selected = st.hw && st.hw.experimentSelections && st.hw.experimentSelections[n.id];
        return noteEntry(n, pendingExps, st.hw && st.hw.live,
          selected && selected.caseId === st.caseId && selected.visit === st.caseVisit ? selected.requestId : '');
      }).join('') + '</div>'
                    : '<div class="rc-empty-sm">No notebook entries yet.</div>') +
    '</div>';
  }

  function teach(title, body) {
    return '<details class="rh-teach"><summary><span class="rh-teach-k">New to this?</span> ' + esc(title) + '</summary>' +
      '<p>' + esc(body) + '</p></details>';
  }

  /* ---------------- workbench shell ----------------
   * Reuses the case render API (R) for the analyst conversation, dock, situation and residency so
   * there is exactly one analyst implementation and one truth vocabulary. */
  function renderWorkbench(st, R) {
    var packet = st.context && st.context.packet ? st.context.packet : {};
    var tgt = packet.target || {};
    var sit = R.deriveSituation(packet, st.requests);
    var panel = (st.hw && st.hw.panel) || 'evidence';
    var proof = (typeof root !== 'undefined' && root.__RC_WORK_PROOF)
      ? '<div class="rc-proofband">▪ WORK PROOF HARNESS — responses are served by a mock shaped to the frozen serializer, not a live module.</div>' : '';

    var Scrappy = (typeof root !== 'undefined' && root.AINationScrappy) || null;
    var panelBody;
    if (panel === 'analyst') panelBody = Scrappy
      ? Scrappy.renderAnalystPanel(st, R)
      : '<div class="rh-panel rh-analyst">' + R.renderConversationTab(st) + '</div>';
    else if (panel === 'ghidra') panelBody = '<div id="rc-ghidra-slot"></div>';
    else if (panel === 'cleanroom') panelBody = root.__RC_CLEANROOM_CTL ? root.__RC_CLEANROOM_CTL.render() : '<p>Cleanroom unavailable</p>';
    else if (panel === 'instruments') panelBody = renderInstruments(st);
    else if (panel === 'notebook') panelBody = renderNotebook(st);
    else panelBody = renderEvidencePanel(st, R);

    var nav = [
      navBtn('evidence', '▣', 'Evidence & photos', panel),
      navBtn('analyst', '◎', 'RE analyst', panel),
      navBtn('instruments', '⌨', 'Instruments', panel),
      navBtn('cleanroom', '◧', 'Cleanroom', panel),
      '<button class="rc-wl-btn" data-act="ghidra-open">⌘ Ghidra analysis</button>',
      navBtn('notebook', '✎', 'Lab notebook', panel)
    ].join('');

    return '' +
      '<div class="rc-ws rh-ws">' +
        '<aside class="rc-left">' +
          '<button class="rc-back" data-act="home">← Cases</button>' +
          '<div class="rc-wl-case">' + esc(tgt.display_name || packet.question || st.caseId) + '</div>' +
          '<div class="rc-wl-kind">Hardware Workbench' + (has(packet.phase) ? ' · phase ' + esc(String(packet.phase).replace(/_/g, ' ')) : '') + '</div>' +
          '<button class="rc-btn ghost sm rh-toggle" data-act="hw-classic">Switch to classic case view</button>' +
          '<button class="rc-back" data-act="close-case">Complete case</button>' +
          '<div class="rc-wl-sec">Workbench</div>' +
          '<div class="rc-wl-list">' + nav + '</div>' +
          '<div class="rc-wl-sec">Forensic depth</div>' +
          '<div class="rc-wl-list">' +
            '<a class="rc-wl-link" data-act="open-r0" data-arg="evidence">Full evidence ledger →</a>' +
            '<a class="rc-wl-link" data-act="open-r0" data-arg="findings">Findings registry →</a>' +
          '</div>' +
          '<div class="rc-faint rc-depth-note">The classic case view and the R0 forensic views remain available unchanged.</div>' +
        '</aside>' +
        '<main class="rc-center">' +
          '<div class="rc-lbar">' +
            '<span class="rc-crest"><span class="rc-mk sm">RE</span><span class="rc-wm">AI&nbsp;<b>NATION</b></span></span>' +
            '<span class="rc-modname">RE LAB · HARDWARE</span><span class="rc-lflex"></span>' +
            '<span class="rc-srcplate none" title="The case API does not report a data source.">SOURCE NOT REPORTED</span>' +
          '</div>' + proof +
          (root.AINationFieldStation && ['cleanroom','ghidra','instruments'].indexOf(panel)>=0
            ? root.AINationFieldStation.toolStrip(st,panel) + root.AINationFieldStation.safetyStrip(st)
            : R.renderSituation(sit) + R.renderResidency(st.residency)) +
          '<div class="rc-tabwrap">' + panelBody + '</div>' +
        '</main>' +
        '<aside class="rc-right">' + R.renderDock(st, sit, packet) + '</aside>' +
      '</div>';
  }
  function navBtn(panel, ico, label, cur) {
    return '<button class="rc-wl-btn" data-act="hw-panel" data-arg="' + panel + '"' + (cur === panel ? ' aria-current="true"' : '') + '>' +
      '<span class="rc-ico">' + ico + '</span>' + esc(label) + '</button>';
  }

  /* An explicit entry affordance for a reopened case whose Hardware/Software choice the UI cannot
   * recover (the backend stores no category). Shown in the classic workspace. */
  function workbenchEntryButton() {
    return '<button class="rc-btn ghost sm rh-enter" data-act="hw-open">Open Hardware Workbench</button>';
  }

  var API = {
    ACK_TEXT: ACK_TEXT, INSTRUMENTS: INSTRUMENTS,
    renderAck: renderAck, renderInstruments: renderInstruments, renderNotebook: renderNotebook,
    renderEvidencePanel: renderEvidencePanel, renderWorkbench: renderWorkbench,
    workbenchEntryButton: workbenchEntryButton, isImageArtifact: isImageArtifact
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationRELabHardware = API;
})(typeof window !== 'undefined' ? window : globalThis);
