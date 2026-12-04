/* AI NATION RE LAB R1 — Collaborative Case Workspace (frontend).
 *
 * ONE coherent product against the frozen Case Fabric API: Home → New Case → Focus View,
 * with evidence drilldown, artifacts, hypotheses, unknowns, human experiments, deterministic
 * action approval and an optional integrated second analyst. Conversation-first, progressively
 * disclosed, truth-typed. The forensic ceiling (full ledger, comparisons, reconstructions,
 * findings) is reached on demand through the existing R0 views — nothing is deleted.
 *
 * Truth discipline (reused Labs roles; NO dependency on the Visual Convergence commit):
 *   SOURCE  amber = FIXTURE / simulated only
 *   CLAIM   ink OBSERVED · blue DERIVED · violet INFERRED · hatch UNKNOWN
 *   NOW     bright ink (active attention), never amber
 * The backend owns truth. The UI keeps only interaction state (tab, expanded card, composer,
 * drawer). NOW/PROVEN/UNKNOWN/NEXT are DERIVED from the context packet each render — no mutable
 * strip state. A proposal never looks like execution; a hypothesis never looks like OBSERVED.
 */
(function (root) {
  'use strict';

  /* ---------------- small helpers (self-contained; styling via labs.css) ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function has(v) { return v !== undefined && v !== null && v !== ''; }

  /* Truth vocabulary — two real axes kept distinct (matches the module serializer):
   *   CLAIM  truth_class : OBSERVED/DERIVED/INFERRED/UNKNOWN (analyst claims; frozen contract)
   *   EVIDENCE state     : OBSERVED/DERIVED/INFERRED/UNKNOWN/UNAVAILABLE (re_lab/models.py)
   * UNAVAILABLE (the provider did not answer) is NOT UNKNOWN (an open question) and must never
   * collapse into it. No real evidence may read UNKNOWN because the UI read the wrong key. */
  var TRUTH = {
    OBSERVED: { g: '■', cls: 'obs', w: 'OBSERVED' },
    DERIVED: { g: '◫', cls: 'der', w: 'DERIVED' },
    INFERRED: { g: '◇', cls: 'inf', w: 'INFERRED' },
    UNKNOWN: { g: '?', cls: 'unk', w: 'UNKNOWN' },
    UNAVAILABLE: { g: '⊘', cls: 'na', w: 'UNAVAILABLE' }
  };
  function truth(tc) { return TRUTH[String(tc || '').toUpperCase()] || TRUTH.UNKNOWN; }
  function truthChip(tc) { var t = truth(tc); return '<span class="rc-st rc-' + t.cls + '"><i>' + t.g + '</i>' + t.w + '</span>'; }
  /* evidence truth comes from the real `state` field (never truth_class) */
  function evState(e) { return String((e && (e.state != null ? e.state : e.truth_class)) || 'UNKNOWN').toUpperCase(); }

  /* Canonical phase ordering is contract-backed (re_lab/models.py PHASES); use the real current
   * `phase` plus this known presentation order. DYNAMIC is DISABLED_R0. No per-phase counts are
   * invented — the real packet does not provide them. */
  var PHASE_ORDER = ['ORIENT', 'TRACE', 'DECOMPILE', 'DATA_FLOW', 'COMPARE', 'DOCUMENT'];
  var PHASE_DYNAMIC = 'DYNAMIC';

  var HYP_STATUS = { OPEN: 'open', LIKELY: 'likely', CONTESTED: 'contested', SUPPORTED: 'supported' };
  var REQ_STATUS = { PENDING: 'pending', RUNNING: 'running', COMPLETE: 'complete', FAILED: 'failed' };
  /* an ACTION request carries request.proposal.{capability,args} (real serializer), not top-level */
  function reqCapability(r) { return (r && (r.proposal ? r.proposal.capability : r.capability)) || null; }
  function reqArgs(r) { return (r && (r.proposal ? r.proposal.args : r.args)) || {}; }
  function reqInstruction(r) { return (r && (r.instruction || (r.proposal && r.proposal.instruction))) || ''; }

  /* ---------------- derive NOW/PROVEN/UNKNOWN/NEXT from the REAL flat context packet ----------------
   * The real packet is FLAT (re_lab build_model_input + R1 additions): investigation_id, phase,
   * state, question, target, evidence, unknowns, hypotheses, transcript, artifacts, findings,
   * capabilities, reconstructions. There is NO packet.case, NO packet.case.phases[], NO source. */
  function deriveSituation(packet, requests) {
    packet = packet || {};
    var ev = arr(packet.evidence);
    var unk = arr(packet.unknowns);
    var reqs = arr(requests);

    var running = reqs.filter(function (r) { return String(r.status).toUpperCase() === 'RUNNING'; })[0];
    var pendingAction = reqs.filter(function (r) { return r.kind === 'ACTION' && String(r.status).toUpperCase() === 'PENDING'; })[0];
    var pendingExp = reqs.filter(function (r) { return r.kind === 'EXPERIMENT' && String(r.status).toUpperCase() === 'PENDING'; })[0];
    var unconfirmed = reqs.filter(function (r) { return r.completion_unconfirmed; })[0];

    /* NOW — from real investigation state + phase; no source-based claim */
    var now, nowSub;
    if (running) { now = '▶ ' + (reqCapability(running) || 'capability') + ' running'; nowSub = 'request ' + esc(running.request_id); }
    else if (!has(packet.state)) { now = 'STATE NOT REPORTED'; nowSub = (has(packet.phase) ? 'phase ' + phaseLabel(packet.phase) : ''); }
    else { now = String(packet.state); nowSub = (has(packet.phase) ? ('phase ' + phaseLabel(packet.phase)) : ''); }

    /* PROVEN — real evidence whose state is OBSERVED or DERIVED (reads e.state, not truth_class) */
    var proven = ev.filter(function (e) { var s = evState(e); return s === 'OBSERVED' || s === 'DERIVED'; });
    var provenList = proven.slice(0, 2).map(function (e) { return e.claim; });

    /* UNKNOWN — real unknown ledger; OPEN (and CONTRADICTED) are still open questions, RESOLVED/UNAVAILABLE are not */
    var open = unk.filter(function (u) { var s = String(u.status || 'OPEN').toUpperCase(); return s === 'OPEN' || s === 'CONTRADICTED'; });
    var unkList = open.slice(0, 2).map(function (u) { return u.question; });

    /* NEXT — pending experiment → pending approval → hypothesis next_test → state-based */
    var next;
    if (pendingExp) next = 'Record result: ' + (reqInstruction(pendingExp) || 'the requested measurement');
    else if (pendingAction) next = 'Approve action: ' + (reqCapability(pendingAction) || 'the proposed capability');
    else {
      var hyp = arr(packet.hypotheses).filter(function (h) { return has(h.next_test); })[0];
      if (hyp) next = hyp.next_test;
      else if (String(packet.state).toUpperCase() === 'COMPLETE') next = 'Propose a Finding, or open a new question';
      else next = 'Ask the analyst where the case stands';
    }

    return {
      now: now, nowSub: nowSub,
      provenCount: proven.length, provenList: provenList,
      unkCount: open.length, unkList: unkList,
      next: next,
      unconfirmed: unconfirmed || null
    };
  }
  function phaseLabel(p) { return String(p || '').replace(/_/g, ' '); }

  /* ---------------- HOME ---------------- */
  function renderHome(cases, health, err, targets) {
    cases = arr(cases);
    var hs = '';
    var list;
    if (err) {
      /* list could not be read: NOT CONNECTED, never a false "No cases yet" and no fixture substitution */
      list = '<div class="rc-unavail"><div class="rc-unavail-k">⊘ NOT CONNECTED</div>' +
        '<h2>Case list unavailable</h2>' +
        '<p>The RE Lab module did not return the investigation list. This is read through the Control Center bridge only; <b>no fixture was substituted</b>, and this is <b>not</b> a claim that there are no cases.</p>' +
        '<div class="rc-unavail-code">[' + esc(err.code || 'MODULE_UNAVAILABLE') + '] ' + esc(err.message || '') + '</div></div>';
    } else if (!cases.length) {
      list = '<div class="rc-empty"><b>No cases yet.</b><span>The module returned an empty investigation list. Start a new case to open one — nothing is lost when you leave; a case resumes from its durable transcript and state.</span></div>';
    } else {
      list = '<div class="rc-cases">' + cases.map(function(c) { return root.AINationFieldStation ? root.AINationFieldStation.caseCard(c, targets) : caseCard(c); }).join('') + '</div>';
    }
    return '' +
      '<div class="rc-home">' +
        '<div class="rc-hero"><div class="rc-mk">RE</div><h1>Field Station</h1>' +
          '<p>A collaborative case bench. You and local AI analysts reverse-engineer a real target over hours or days — hardware, firmware, software, or any combination.</p></div>' +
        hs +
        '<div class="rc-actions">' +
          '<button class="rc-ha" data-act="new-case"><h3>New Case</h3><p>Describe what you are reverse engineering. Add artifacts now or later.</p><span class="go">Start →</span></button>' +
          '<button class="rc-ha" data-act="focus-open"><h3>Open Case</h3><p>Resume an investigation with conversation, evidence and unknowns intact.</p><span class="go">Browse below →</span></button>' +
          '<button class="rc-ha clean" data-act="clean-room"><h3>Clean Room</h3><p>Controlled information separation between analysis and clean implementation.</p><span class="go rc-future">FUTURE MODE →</span></button>' +
        '</div>' +
        '<div class="rc-sec">Your investigations</div>'+ (root.AINationCodenameUI?'<label class="fs-filter">Find a case by name, previous alias, title or canonical ID<input id="fs-case-filter" type="search"></label>':'') + list +
        '<div class="rc-callout"><b>Local-first.</b> All models and data live on this fleet; nothing in RE Lab reaches the internet.</div>' +
      '</div>';
  }
  /* Home cards show ONLY fields the real GET /investigations serializer supplies:
   * investigation_id, target_id, question, goal, phase, state, created_at, updated_at.
   * No source, proven/unknown counts, analyst, scope or display_name are invented. */
  function caseCard(c) {
    var sm = [];
    if (has(c.state)) sm.push(esc(String(c.state)));
    if (has(c.phase)) sm.push('phase ' + esc(phaseLabel(c.phase)));
    if (has(c.updated_at)) sm.push('updated ' + esc(fmtTime(c.updated_at)));
    return '<button class="rc-case" data-act="open" data-arg="' + esc(c.investigation_id) + '">' +
      '<div class="rc-ch"><span class="rc-cname">' + esc(c.question || c.investigation_id) + '</span>' +
      '<span class="rc-cid">' + esc(c.investigation_id) + '</span></div>' +
      (has(c.goal) ? '<div class="rc-csum">' + esc(c.goal) + '</div>' : '') +
      '<div class="rc-cmeta">' + sm.map(function (x) { return '<span>' + x + '</span>'; }).join('') + '</div>' +
    '</button>';
  }
  function fmtTime(t) { var s = String(t || ''); return s.length > 19 ? s.slice(0, 19).replace('T', ' ') + ' UTC' : s; }

  /* ---------------- NEW CASE ----------------
   * The real module REQUIRES target_id on create. The question stays dominant; a target is chosen
   * secondarily. One eligible target auto-selects (still visible); none disables Create and explains
   * the exact R0 admit path. Submit sends {target_id, question, goal?} exactly.
   *
   * Target-list truth (R2 release-blocker correction): `targetState` carries the RESULT of the
   * target read, distinct from its data. {status:'ok'} (or omitted, the legacy pure-render call)
   * is an authoritative module answer; only then may an empty list say "No admitted targets
   * exist". {status:'loading'} is a read still in flight; {status:'error', error:<client failure>}
   * is a read that did NOT produce a list (e.g. 503 MODULE_UNAVAILABLE) - reported as an
   * unavailable target list, never as an empty one. Creation is disabled in both cases. No target
   * is invented and nothing is retried automatically. */
  function renderNewCase(targets, pending, targetState) {
    targets = arr(targets);
    var hardware = pending && pending.workflow === 'hardware';
    if (hardware) targets = targets.filter(function (t) { return t.artifact_type === 'physical-hardware'; });
    else targets = targets.filter(function (t) { return t.artifact_type !== 'physical-hardware'; });
    var tstatus = targetState && (targetState.status === 'loading' || targetState.status === 'error') ? targetState.status : 'ok';
    if (tstatus !== 'ok') targets = [];
    var terr = tstatus === 'error' ? (targetState.error || {}) : null;
    var none = targets.length === 0;
    var sel = (pending && pending.target_id) || (targets.length === 1 ? targets[0].target_id : '');
    var radios = targets.map(function (t) {
      var on = t.target_id === sel;
      return '<label class="rc-tgt-pick' + (on ? ' on' : '') + '"><input type="radio" name="rc-target" class="rc-tgt" value="' + esc(t.target_id) + '"' + (on ? ' checked' : '') + '> ' +
        (root.AINationFieldStation ? root.AINationFieldStation.icon(t) : '') + '<span class="rc-art-name">' + esc(t.display_name || t.target_id) + '</span> <span class="rc-art-type">' + esc(t.artifact_type || '') + '</span>' + (root.AINationFieldStation ? '<span class="fs-target-id">' + esc(t.target_id) + '</span>' + root.AINationFieldStation.targetDetail(t) : '') + '</label>';
    }).join('');
    var err = pending && pending.error ? '<div class="rc-banner rc-warn">' + esc(pending.error) + '</div>' : '';
    /* operator workflow choice chip (UI-only, never part of the create payload) */
    var flow = (pending && pending.workflow && TARGET_WORKFLOWS[pending.workflow])
      ? '<div class="rc-nc-flow"><span class="rc-nc-flow-k">TARGET TYPE</span>' +
        '<span class="rc-nc-flow-v ' + TARGET_WORKFLOWS[pending.workflow].cls + '">' + TARGET_WORKFLOWS[pending.workflow].name + '</span>' +
        '<button class="rc-nc-flow-x" data-act="pick-target-back">← change</button>' +
        '<button class="rc-btn primary rc-nc-flow-s" data-act="ask-scrappy">Ask Scrappy — help me get started</button></div>'
      : '';
    return '' +
      '<div class="rc-newcase">' +
        '<div class="rc-nc-ask">' +
          '<button class="rc-back" data-act="home">← Cases</button>' + flow +
          '<div class="rc-nc-q">What are you reverse engineering?</div>' + err +
          '<textarea id="rc-nc-question" class="rc-nc-field" maxlength="2048" placeholder="e.g. I\'ve got an old Orion SC-212 motor controller. I want to understand how its firmware updater checks an image before it writes to flash.">' + esc(pending && pending.question || '') + '</textarea>' +
          '<label class="rc-nc-goal-l">Goal (optional)</label>' +
          '<input id="rc-nc-goal" class="rc-nc-goal" maxlength="256" placeholder="Document update verification behaviour" value="' + esc(pending && pending.goal || '') + '">' +
          (tstatus === 'error'
            ? '<div class="rc-unavail rc-nc-tunavail" data-target-list="unavailable"><div class="rc-unavail-k">⊘ NOT CONNECTED</div>' +
              '<h2>Target list unavailable</h2>' +
              '<p>The RE Lab module did not return the admitted target list. This is <b>not</b> a claim that no targets exist, and <b>no target was substituted</b>. Your question and goal are kept. Nothing was retried automatically - use <b>change</b> and pick the target type again to re-read the list when the module is back.</p>' +
              '<div class="rc-unavail-code">[' + esc(terr.code || 'MODULE_UNAVAILABLE') + '] ' + esc(terr.message || 'The module is not reachable.') + (terr.httpStatus ? ' (HTTP ' + esc(terr.httpStatus) + ')' : '') + '</div></div>' +
              '<button class="rc-btn" disabled>Start the case (target list unavailable)</button>'
            : tstatus === 'loading'
            ? '<div class="rc-banner" data-target-list="loading">Reading admitted targets from the RE Lab module…</div><button class="rc-btn" disabled>Start the case (reading targets)</button>'
            : none
            ? '<div class="rc-banner rc-warn" data-target-list="empty">' + (hardware ? 'Register your physical device below. No firmware image is needed.' : 'No admitted binary targets exist. Admit a software artifact through the existing target admission API first.') + '</div><button class="rc-btn" disabled>Start the case (needs a target)</button>'
            : '<button class="rc-btn primary" data-act="create-case">Start the case →</button>') +
          '<div class="rc-nc-note">The target is the admitted artifact the case is about. A link does not upload content or copy evidence.</div>' +
        '</div>' +
        '<div class="rc-nc-arts">' +
          '<div class="rc-nc-arts-h">Target' + (targets.length > 1 ? ' — choose one' : '') + '</div>' +
          (radios || (tstatus === 'error'
            ? '<div class="rc-empty-sm" data-target-list="unavailable">Target list unavailable - the module did not answer.</div>'
            : tstatus === 'loading'
            ? '<div class="rc-empty-sm" data-target-list="loading">Reading admitted targets…</div>'
            : '<div class="rc-empty-sm">No admitted targets available.</div>')) +
          (targets.length === 1 ? '<div class="rc-faint">One eligible target, selected automatically.</div>' : '') +
          (hardware && tstatus === 'ok' ? renderHardwareRegistration(pending || {}) : '') +
        '</div>' +
      '</div>';
  }

  function renderHardwareRegistration(pending) {
    var h = pending.hardware || {};
    return '<details class="rc-hw-register"' + (pending.registering || pending.registrationError ? ' open' : '') + '><summary>Register a new physical device</summary>' +
      '<p>Record what you know. These details are operator-reported and unverified. A device name does not prove its chipset. No hardware connection is performed.</p>' +
      ['display_name', 'manufacturer', 'model', 'board_revision'].map(function (k) {
        return '<label>' + esc({display_name:'Device name',manufacturer:'Manufacturer (optional)',model:'Model (optional)',board_revision:'Board revision (optional)'}[k]) +
          '<input class="rc-inp" data-hardware-field="' + k + '" maxlength="200" value="' + esc(h[k] || '') + '" placeholder="' + (k === 'display_name' ? 'e.g. My radio' : 'UNKNOWN') + '"' + (pending.registering ? ' disabled' : '') + '></label>';
      }).join('') + '<p class="rc-faint">Firmware, UART voltage and pinout remain UNKNOWN. Manufacturer and chipset claims remain UNVERIFIED.</p>' +
      (pending.registrationError ? '<p class="rc-banner rc-warn">' + esc(pending.registrationError) + '</p>' : '') +
      '<button class="rc-btn primary" data-act="register-hardware"' + (pending.registering ? ' disabled' : '') + '>' + (pending.registering ? 'Registering…' : 'Register device') + '</button></details>';
  }

  /* ---------------- TARGET SELECT (operator workflow choice, NOT backend truth) ----------------
   * Operator R1: physical-hardware is an explicit descriptor-backed registry type.
   * Hardware selects descriptors; Software retains existing non-descriptor artifacts.
   * The workflow choice itself remains UI-only:
   *   - the choice is NEVER sent with case creation and NEVER stored in a case record;
   *   - filenames never establish hardware identity;
   *   - both choices use the SAME existing case creation contract.
   * Clean Room is NESTED under Software (not a third top-level category) and stays
   * future/unavailable until its information-separation implementation exists. */
  var TARGET_WORKFLOWS = {
    hardware: {
      name: 'HARDWARE', cls: 'hw', glyph: '⌘',
      blurb: 'Physical devices, embedded systems, radios, firmware and hardware interfaces.',
      items: ['Physical devices, embedded systems and radios', 'Firmware', 'UART, JTAG and flash memory', 'USB hardware']
    },
    software: {
      name: 'SOFTWARE', cls: 'sw', glyph: '⌗',
      blurb: 'Applications, executables, binaries, drivers and protocols.',
      items: ['Applications', 'Executables and binaries', 'Drivers', 'Protocols'],
      /* nested under Software — future/unavailable, never a third top-level category.
       * Clean Room = Chinese-wall information separation between reverse engineering and
       * independent implementation; unavailable until that separation exists. */
      nested: { name: 'Clean Room', note: 'Chinese-wall information separation between reverse engineering and independent implementation — not yet implemented' }
    }
  };
  function renderTargetSelect(workflow) {
    var cards = Object.keys(TARGET_WORKFLOWS).map(function (key) {
      var w = TARGET_WORKFLOWS[key];
      var on = workflow === key;
      var nested = w.nested
        ? '<div class="rc-ts-nested" aria-disabled="true"><span class="rc-ts-n-glyph">◧</span>' +
            '<span class="rc-ts-n-name">' + esc(w.nested.name) + '</span>' +
            '<span class="rc-st rc-inf"><i>◧</i>FUTURE</span>' +
            '<span class="rc-faint">' + esc(w.nested.note) + '</span></div>'
        : '';
      return '<button class="rc-ts-card ' + w.cls + (on ? ' on' : '') + '" data-act="pick-target" data-arg="' + key + '"' +
        (on ? ' aria-pressed="true"' : ' aria-pressed="false"') + '>' +
        '<span class="rc-ts-head"><span class="rc-ts-glyph">' + w.glyph + '</span>' +
        '<span class="rc-ts-name">' + w.name + '</span>' +
        (on ? '<span class="rc-ts-on">SELECTED</span>' : '<span class="rc-ts-go">Select →</span>') + '</span>' +
        '<span class="rc-ts-blurb">' + esc(w.blurb) + '</span>' +
        '<ul class="rc-ts-items">' + w.items.map(function (i) { return '<li>' + esc(i) + '</li>'; }).join('') + '</ul>' +
        nested + '</button>';
    }).join('');
    /* ASK SCRAPPY entry — compact, collapsible, never blocks case creation.
     * The drawer (re-lab-scrappy-pre.js) is an overlay; opening/closing it never
     * re-renders this form, so workflow choice + typed inputs are preserved. */
    var scrappyEntry =
      '<button class="rc-scrappy-entry" data-act="ask-scrappy" aria-expanded="false">' +
      '<span class="rc-scrappy-entry-glyph">⾌</span>' +
      '<span class="rc-scrappy-entry-t"><b>ASK SCRAPPY</b> — Not sure where to begin?</span>' +
      '<span class="rc-scrappy-entry-go">Pre-case help · local model →</span></button>';
    return '' +
      '<div class="rc-home">' +
        '<button class="rc-back" data-act="home">← Cases</button>' +
        '<div class="rc-ts">' +
          '<h1 class="rc-ts-q">WHAT IS YOUR TARGET?</h1>' +
          '<p class="rc-ts-sub">Choose what you are investigating. A physical device can be registered before you have a firmware image.</p>' +
          '<div class="rc-ts-grid">' + cards + '</div>' +
          '<div class="rc-ts-scrappy">' + scrappyEntry + '</div>' +
          '<div class="rc-callout">Hardware lists registered physical devices. Software lists admitted files and other artifacts. Registering a device records your description; it does not verify the device or connect to it.</div>' +
        '</div>' +
      '</div>';
  }

  /* ---------------- WORKSPACE (Focus View) ---------------- */
  function renderWorkspace(st) {
    var packet = st.context && st.context.packet ? st.context.packet : {};
    var tgt = packet.target || {};
    var sit = deriveSituation(packet, st.requests);
    var FS = root.AINationFieldStation;
    var full = st.fsMode === 'forensics', tool = ['cleanroom','ghidra','instruments'].indexOf(st.tab)>=0;

    /* No source field exists in the case API, so no REAL/FIXTURE claim is made from case data. */
    var srcplate = '<span class="rc-srcplate none" title="The case API does not report a data source.">SOURCE NOT REPORTED</span>';
    /* The WORK proof harness identifies itself out-of-band (test-environment truth, not case truth). */
    var proofband = (typeof root !== 'undefined' && root.__RC_WORK_PROOF)
      ? '<div class="rc-proofband">▪ WORK PROOF HARNESS — responses are served by a mock shaped to the frozen serializer, not a live module.</div>' : '';

    return '' +
      '<div class="rc-ws">' +
        '<aside class="rc-left">' +
          '<button class="rc-back" data-act="home">← Cases</button>' +
          '<div class="rc-wl-sec">THIS CASE</div><div class="rc-wl-list">' +
          navBtn('conversation','◎','Overview',null,st.tab)+navBtn('evidence','■','Evidence',arr(packet.evidence).length,st.tab)+
          navBtn('hypotheses','◇','Hypotheses',arr(st.hypotheses).length,st.tab)+navBtn('unknowns','?','Unknowns',arr(packet.unknowns).filter(function(u){return ['OPEN','CONTRADICTED'].indexOf(String(u.status||'OPEN').toUpperCase())>=0;}).length,st.tab)+navBtn('artifacts','▦','Artifacts',arr(packet.artifacts).length,st.tab)+'</div>'+
          '<div class="rc-wl-sec">RESEARCH TOOLS</div><div class="rc-wl-list">'+navBtn('cleanroom','◧','Cleanroom · LOCAL',null,st.tab)+
          '<button class="rc-wl-btn" data-act="ghidra-open">⌘ Ghidra · WORK</button>'+navBtn('instruments','⌁','Instruments · SIM',null,st.tab)+
          (root.AINationRELabHardware?'<button class="rc-wl-btn" data-act="hw-open">Open Hardware Workbench</button>':'')+'</div>'+
          '<div class="rc-wl-sec">DEPTH</div><details class="fs-depth"><summary>R0 forensic views</summary><button class="rc-wl-btn" data-act="open-r0" data-arg="evidence">Full evidence ledger →</button><button class="rc-wl-btn" data-act="open-r0" data-arg="findings">Findings registry →</button><button class="rc-wl-btn" data-act="open-r0" data-arg="comparisons">Build comparisons →</button></details>'+
        '</aside>' +
        '<main class="rc-center">' +
          '<div class="rc-lbar">' +
            '<span class="rc-crest"><span class="rc-mk sm">RE</span><span class="rc-wm">AI&nbsp;<b>NATION</b></span></span>' +
            '<span class="rc-modname">RE LAB</span><span class="rc-lflex"></span>' + srcplate +
          '</div>' + proofband +
          (FS ? (tool ? FS.toolStrip(st,st.tab) : FS.identityHeader(st,API)) : renderSituation(sit)) +
          (st.requestsUnavailable?'<div class="fs-condition" role="status">Requests unavailable · pending approvals and outcomes UNKNOWN. Reopen this case to check again.</div>':'')+
          (!full||tool ? (sit.unconfirmed ? renderUnconfirmed(sit.unconfirmed) : '') : '') +
          (FS&&(tool||!full&&st.tab!=='conversation')?FS.safetyStrip(st):'')+
          (tool ? '<div class="rc-tabwrap fs-tool-body">'+renderTab(st)+'</div>' : full ?
            (FS ? FS.forensicsPanels(st,API) : '') + renderResidency(st.residency) + renderStepper(packet) + (sit.unconfirmed ? renderUnconfirmed(sit.unconfirmed) : '') +
            '<div class="rc-tabwrap">'+(FS && st.tab==='conversation'?'<div class="fs-case-actions">'+renderDock(st,sit,packet)+'</div>':renderTab(st))+'</div>' :
            st.tab==='conversation'&&FS?FS.operatorOverview(st,API,sit,packet):'<div class="rc-tabwrap">'+renderTab(st)+'</div>') +
        '</main>' +
        (FS ? FS.companion(st, API) : '<aside class="rc-right">' + renderDock(st, sit, packet) + '</aside>') +
      '</div>';
  }
  function navBtn(tab, ico, label, count, cur) {
    return '<button class="rc-wl-btn" data-act="tab" data-arg="' + tab + '"' + (cur === tab ? ' aria-current="true"' : '') + '>' +
      '<span class="rc-ico">' + ico + '</span>' + esc(label) + (has(count) ? '<span class="rc-ct">' + esc(count) + '</span>' : '') + '</button>';
  }

  function renderSituation(sit) {
    var ul = function (list, empty) { return list.length ? '<ul>' + list.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '<span class="v sm">' + empty + '</span>'; };
    return '<div class="rc-sit">' +
      '<div class="rc-sc now"><span class="lab">Now</span><span class="v">' + esc(sit.now) + '</span>' + (sit.nowSub ? '<span class="v sm">' + esc(sit.nowSub) + '</span>' : '') + '</div>' +
      '<div class="rc-sc proven"><span class="lab">Proven</span>' + (sit.provenCount ? ul(sit.provenList, '') + '<span class="v sm">' + sit.provenCount + ' observed/derived</span>' : '<span class="v sm">Nothing proven yet</span>') + '</div>' +
      '<div class="rc-sc unknown"><span class="lab">Still unknown</span>' + (sit.unkCount ? ul(sit.unkList, '') + '<span class="v sm">' + sit.unkCount + ' open</span>' : '<span class="v sm">No open unknowns</span>') + '</div>' +
      '<div class="rc-sc next"><span class="lab">Next</span><span class="v">' + esc(sit.next) + '</span></div>' +
    '</div>';
  }
  /* Stepper from the contract-backed canonical phase ordering + the real current `phase`.
   * No per-phase record counts/statuses are invented (the packet does not provide them). */
  function renderStepper(packet) {
    var cur = String(packet && packet.phase || '').toUpperCase();
    if (!has(cur)) return '<div class="rc-stepper"><div class="rc-step wait"><span class="l">PHASE NOT REPORTED</span></div></div>';
    var idx = PHASE_ORDER.indexOf(cur);
    var steps = PHASE_ORDER.map(function (p, i) {
      var cls = idx >= 0 && i < idx ? 'done' : (p === cur ? 'now' : 'wait');
      return '<div class="rc-step ' + cls + '"><span class="n">' + (i + 1) + '</span><span class="l">' + esc(phaseLabel(p)) + '</span><span class="c">' + (cls === 'now' ? 'current' : '') + '</span></div>';
    });
    steps.push('<div class="rc-step gate"><span class="n">+</span><span class="l">' + PHASE_DYNAMIC + '</span><span class="c">DISABLED_R0</span></div>');
    /* If the real phase is DYNAMIC or unknown to the canonical order, mark it current on the gate. */
    if (idx < 0) steps.unshift('<div class="rc-step now"><span class="l">' + esc(phaseLabel(cur)) + '</span><span class="c">current</span></div>');
    return '<div class="rc-stepper">' + steps.join('') + '</div>';
  }
  function renderUnconfirmed(r) {
    return '<div class="rc-banner rc-warn">Action <b>' + esc(r.request_id) + '</b> has not reported completion (deadline ' + esc(r.completion_deadline || '') + '). This does not mean it stopped. Inspect case evidence before requesting a new action — it is not replayed automatically.</div>';
  }

  /* ---------------- tabs ---------------- */
  function renderTab(st) {
    switch (st.tab) {
      case 'ghidra': return '<div id="rc-ghidra-slot"></div>';
      case 'evidence': return renderEvidenceTab(st);
      case 'hypotheses': return renderHypothesesTab(st);
      case 'unknowns': return renderUnknownsTab(st);
      case 'artifacts': return renderArtifactsTab(st);
      /* Instruments R1: Cleanroom workspace + Bus Pirate instrument panel. The controllers live on
       * the app instance (root.__RC_*_CTL); without them the tabs degrade to an honest notice. */
      case 'cleanroom':
        return (typeof root !== 'undefined' && root.__RC_CLEANROOM_CTL)
          ? root.__RC_CLEANROOM_CTL.render()
          : '<div class="rc-empty"><b>Cleanroom unavailable.</b><span>The Cleanroom module did not load. Nothing was analyzed.</span></div>';
      case 'instruments':
        return (typeof root !== 'undefined' && root.__RC_INSTRUMENTS_CTL)
          ? root.__RC_INSTRUMENTS_CTL.render()
          : '<div class="rc-empty"><b>Instruments unavailable.</b><span>The Instruments module did not load. No instrument state exists.</span></div>';
      default: return renderConversationTab(st);
    }
  }

  /* conversation */
  function renderConversationTab(st) {
    var turns = arr(st.conversation);
    var body;
    if (st.loadingConversation) body = loading('Loading conversation…');
    else if (!turns.length) body = '<div class="rc-empty"><b>No conversation yet.</b><span>Ask the analyst where the case stands, or what is known about a part of the target.</span></div>';
    else body = '<div class="rc-conv">' + turns.map(renderTurn).join('') + '</div>';
    var busy = st.asking ? '<div class="rc-sending">Sending to analyst… the human turn is already saved; a model failure will not erase it.</div>' : '';
    var compErr = st.composerError ? '<div class="rc-banner rc-warn">' + esc(st.composerError) + '</div>' : '';
    return body + busy + compErr +
      '<div class="rc-composer">' +
        '<textarea id="rc-composer" class="rc-inp" maxlength="2048" placeholder="Ask the case — “what do we know about the updater?”, “compare the firmware versions”, “what should I test next?”, “ask another model to challenge this.”"' + (st.asking ? ' disabled' : '') + '>' + esc(st.composerDraft || '') + '</textarea>' +
        '<button class="rc-send" data-act="ask"' + (st.asking ? ' disabled' : '') + '>Ask</button>' +
      '</div>';
  }

  function renderTurn(t) {
    var kind = String(t.kind || '').toUpperCase();
    if (kind === 'HUMAN') return turnShell('human', 'YOU', 'You', '<p class="rc-say">' + esc(t.text) + '</p>');
    if (kind === 'SYSTEM_STATUS') return '<div class="rc-sys"><span class="rc-sys-k">SYSTEM</span> ' + esc(t.text) + '</div>';
    if (kind === 'ACTION_REQUEST') return turnShell('host', 'ACT', 'Action proposed', renderActionBody(t, 'request'));
    if (kind === 'ACTION_RESULT') return turnShell('host', 'ACT', 'Action result', renderActionBody(t, 'result'));
    if (kind === 'HUMAN_EXPERIMENT') return turnShell('exp', 'EXP', 'Human experiment', '<p class="rc-say">' + esc(t.text) + '</p>' + refChips(t.evidence_refs, 'evidence'));
    /* ANALYST */
    var a = t.analyst || {};
    var isChallenge = t.result && t.result.comparison;
    var who = isChallenge ? 'Challenge' : 'Analyst';
    var ident = analystIdentity(a);
    var r = t.result || {};
    var claims = arr(r.claims).map(renderClaim).join('');
    var body = '<div class="rc-nm">' + who + ident + '</div>' +
      (has(r.answer) || has(t.text) ? (root.AINationRELabScrappyPre ? root.AINationRELabScrappyPre.formatAnswer(r.answer || t.text) : '<p class="rc-say">' + esc(r.answer || t.text) + '</p>') : '') +
      (claims ? '<div class="rc-claims">' + claims + '</div>' : '') +
      renderProposals(r) +
      (r.comparison ? renderComparison(r.comparison) : '');
    return turnShell(isChallenge ? 'ai second' : 'ai', 'AI', '', body);
  }
  function turnShell(cls, badge, nm, body) {
    return '<div class="rc-turn ' + cls + '"><div class="rc-who">' + esc(badge) + '</div><div class="rc-bub">' +
      (nm ? '<div class="rc-nm">' + esc(nm) + '</div>' : '') + body + '</div></div>';
  }
  function analystIdentity(a) {
    if (!a || !a.served_model) return '';
    return '<span class="rc-ident"><span class="rc-node">' + esc(a.node || '?') + '</span> · <span class="rc-model">' + esc(a.served_model) + '</span>' +
      (a.routing_mode ? ' · <span class="rc-mode">' + esc(a.routing_mode) + '</span>' : '') + '</span>';
  }
  function renderClaim(c) {
    var t = truth(c.truth_class);
    return '<div class="rc-claim rc-cl-' + t.cls + '"><span class="rc-cl-g" title="' + t.w + '">' + t.g + '</span>' +
      '<span class="rc-cl-t">' + esc(c.text) + '</span>' + refChips(c.evidence_refs, 'evidence') + '</div>';
  }
  function refChips(refs, kind) {
    refs = arr(refs);
    if (!refs.length) return '';
    return '<button class="rc-cite" data-act="cite" data-arg="' + esc(refs.join(',')) + '">' + truth('OBSERVED').g + ' ' + refs.length + ' ' + (refs.length === 1 ? kind : kind) + '</button>';
  }
  function renderProposals(r) {
    var out = '';
    arr(r.proposed_actions).forEach(function (p) {
      out += '<div class="rc-acard suggest"><div class="rc-ah"><span class="k">▸ proposes action</span><span class="rc-pill">needs your approval</span></div>' +
        '<div class="rc-det">' + esc(p.capability) + '(' + esc(JSON.stringify(p.args || {})) + ')</div>' +
        '<div class="rc-arow"><span class="rc-faint">A proposal performs no provider call. Approve it in the dock to run it.</span></div></div>';
    });
    arr(r.hypothesis_deltas).forEach(function (h) {
      out += '<div class="rc-acard suggest"><div class="rc-ah"><span class="k">▸ proposes hypothesis</span>' + truthChip('INFERRED') + '</div>' +
        '<div class="rc-det">' + esc(h.title) + ' — status ' + esc(h.status) + (h.next_test ? ' · next: ' + esc(h.next_test) : '') + '</div>' +
        '<div class="rc-arow"><button class="rc-btn sm" data-act="accept-hyp" data-arg="' + esc(encodeURIComponent(JSON.stringify(h))) + '">Accept into case</button><span class="rc-faint">Stays a proposal until you accept it.</span></div></div>';
    });
    arr(r.unknowns).forEach(function (u) {
      out += '<div class="rc-acard suggest"><div class="rc-ah"><span class="k">▸ proposes unknown</span></div>' +
        '<div class="rc-det">' + esc(u.question) + '</div>' +
        '<div class="rc-arow"><button class="rc-btn sm" data-act="accept-unk" data-arg="' + esc(encodeURIComponent(JSON.stringify(u))) + '">Add to ledger</button></div></div>';
    });
    if (r.human_request) {
      out += '<div class="rc-acard human"><div class="rc-ah"><span class="k">▸ requests human experiment</span><span class="rc-st-go"><i>⎙</i>MEASURE</span></div>' +
        '<div class="rc-det">' + esc(r.human_request.instruction) + '</div>' +
        '<div class="rc-arow"><span class="rc-faint">Becomes OBSERVED human evidence once you return a result (see the dock).</span></div></div>';
    }
    return out;
  }
  function renderActionBody(t, mode) {
    var st = String(t.status || '').toUpperCase();
    var scls = REQ_STATUS[st] || 'pending';
    var line = has(t.text) ? '<p class="rc-say">' + esc(t.text) + '</p>' : '';
    var cap = reqCapability(t);
    var meta = '<div class="rc-arow"><span class="rc-reqst rc-' + scls + '">' + esc(st || 'PENDING') + '</span>' +
      (cap ? '<span class="rc-pill">' + esc(cap) + '</span>' : '') + '</div>';
    return line + meta + refChips(t.evidence_refs, 'evidence');
  }
  function renderComparison(c) {
    var v = String(c.verdict || 'UNCERTAIN').toUpperCase();
    var remaining = arr(c.remaining_unknowns);
    return '<div class="rc-compare">' +
      '<div class="rc-cmp-h"><span class="rc-cmp-k">Integrated second opinion</span><span class="rc-verdict v-' + v.toLowerCase() + '">' + esc(v) + '</span></div>' +
      '<div class="rc-cmp-grid">' +
        '<div class="rc-opine primary"><span class="role">Primary</span><p>' + esc(c.primary_position || '—') + '</p></div>' +
        '<div class="rc-opine second"><span class="role">Challenger</span><p>' + esc(c.wording || '—') + '</p></div>' +
      '</div>' +
      (remaining.length ? '<div class="rc-cmp-unk"><span class="rc-faint">New / remaining unknowns:</span><ul>' + remaining.map(function (u) { return '<li>' + esc(u) + '</li>'; }).join('') + '</ul></div>' : '') +
      refChips(c.evidence_refs, 'evidence') +
    '</div>';
  }

  /* evidence tab (summary; full ledger via R0) */
  function renderEvidenceTab(st) {
    var review = notebookReview(st, 'evidence');
    if (review && (review.loading || review.error)) return reviewNotice(review);
    var ev = review ? review.records : arr(st.context && st.context.packet ? st.context.packet.evidence : []);
    if (!ev.length) return reviewNotice(review) + '<div class="rc-empty"><b>No evidence in this response.</b><span>Evidence appears as the analyst and tools establish it. The full ledger is in the R0 view.</span></div>' + ledgerLink();
    return reviewNotice(review) + '<div class="rc-evs">' + ev.map(function (e) { return evidenceCard(e, false); }).join('') + '</div>' + ledgerLink();
  }
  /* Evidence truth is the real `state` field. Provider identity is shown from the real `provider`/
   * `provider_version` fields; a fixture provider is marked amber (truthful, not absence-inference). */
  function evidenceCard(e, big) {
    var st = evState(e);
    var t = truth(st);
    var prov = String(e.provider || '') + ' ' + String(e.provider_version || '');
    var fx = /fixture/i.test(prov);
    var srctab = has(e.provider)
      ? '<span class="rc-srctab ' + (fx ? 'fx' : 'prov') + '">' + (fx ? '◫ ' : '▪ ') + esc(e.provider) + '</span>'
      : '';
    var meta = [];
    if (has(e.operation)) meta.push('<div><dt>OPERATION</dt><dd>' + esc(e.operation) + '</dd></div>');
    if (has(e.authority)) meta.push('<div><dt>AUTHORITY</dt><dd>' + esc(e.authority) + '</dd></div>');
    if (has(e.provider_version)) meta.push('<div><dt>PROVIDER VER</dt><dd>' + esc(e.provider_version) + '</dd></div>');
    return '<div class="rc-ev ' + t.cls + (big ? ' big' : '') + '">' +
      '<div class="rc-eh"><span class="rc-eid">' + esc(e.evidence_id) + '</span>' + truthChip(st) + srctab + '</div>' +
      '<div class="rc-eclaim">' + esc(e.claim) + '</div>' +
      (meta.length ? '<dl class="rc-emeta">' + meta.join('') + '</dl>' : '') +
      (has(e.limitations) ? '<details' + (st === 'UNAVAILABLE' || st === 'UNKNOWN' ? ' open' : '') + '><summary>limitations</summary><div>' + esc(e.limitations) + '</div></details>' : '') +
    '</div>';
  }
  function ledgerLink() { return '<div class="rc-ledger-link"><button class="rc-btn ghost" data-act="open-r0" data-arg="evidence">Open full evidence ledger (R0) →</button></div>'; }

  /* hypotheses tab */
  function notebookReview(st, label) {
    var r = st.hw && st.hw.review;
    return r && r.caseId === st.caseId && r.label === label ? r : null;
  }
  function reviewNotice(r) {
    if (!r) return '';
    if (r.loading) return loading('Reading case records…');
    if (r.error) return '<div class="rc-banner rc-warn">' + esc(r.error) + ' The note remains unconfirmed.</div>';
    return '<div class="rc-banner">Case records read for inspection. Checking records does not mark the notebook entry saved or prove that an unlisted request was refused.</div>';
  }
  function renderHypothesesTab(st) {
    var review = notebookReview(st, 'hypothesis');
    if (review && (review.loading || review.error)) return reviewNotice(review);
    var hs = review ? review.records : arr(st.hypotheses);
    if (!review && st.loadingHypotheses) return loading('Loading hypotheses…');
    if (!hs.length) return reviewNotice(review) + '<div class="rc-empty"><b>No hypotheses yet.</b><span>The analyst proposes hypotheses as reasoning; you accept them into the case. A hypothesis is never shown as OBSERVED.</span></div>';
    return reviewNotice(review) + '<div class="rc-hyps">' + hs.map(hypCard).join('') + '</div>';
  }
  function hypCard(h) {
    var scl = HYP_STATUS[String(h.status || 'OPEN').toUpperCase()] || 'open';
    return '<div class="rc-hyp">' +
      '<div class="rc-hh"><span class="rc-htitle">' + esc(h.title) + '</span><span class="rc-hyp-st ' + scl + '">◇ ' + esc(String(h.status || 'OPEN').toUpperCase()) + '</span>' + truthChip('INFERRED') + '</div>' +
      '<dl>' +
        '<dt>Support</dt><dd>' + (arr(h.supporting_evidence_ids).length ? refChips(h.supporting_evidence_ids, 'evidence') : '—') + '</dd>' +
        '<dt>Against</dt><dd>' + (arr(h.contradicting_evidence_ids).length ? refChips(h.contradicting_evidence_ids, 'evidence') : 'none yet') + '</dd>' +
        '<dt>Next test</dt><dd>' + esc(h.next_test || '—') + '</dd>' +
      '</dl>' +
      '<div class="rc-warn-inline">◇ Analyst inference. Not shown as OBSERVED even when SUPPORTED.</div>' +
    '</div>';
  }

  /* Unknowns use the real ledger status (OPEN/RESOLVED/CONTRADICTED/UNAVAILABLE) — no UI-only
   * priority tiers. Open questions first; resolved kept in history with their resolution evidence. */
  function unkRank(u) { var s = String(u.status || 'OPEN').toUpperCase(); return { OPEN: 0, CONTRADICTED: 1, UNAVAILABLE: 2, RESOLVED: 3 }[s]; }
  function renderUnknownsTab(st) {
    var review = notebookReview(st, 'unknown');
    if (review && (review.loading || review.error)) return reviewNotice(review);
    var unk = review ? review.records : arr(st.context && st.context.packet ? st.context.packet.unknowns : []);
    if (!unk.length) return reviewNotice(review) + '<div class="rc-empty"><b>No unknowns in this response.</b><span>Unknowns accumulate as questions the case has not answered. Resolved ones are kept in history.</span></div>';
    unk = unk.slice().sort(function (a, b) { return unkRank(a) - unkRank(b); });
    return reviewNotice(review) + '<div class="rc-unks">' + unk.map(unkCard).join('') + '</div>';
  }
  function unkCard(u) {
    var s = String(u.status || 'OPEN').toUpperCase();
    var done = s === 'RESOLVED';
    var scls = { OPEN: 'open', CONTRADICTED: 'contra', UNAVAILABLE: 'na', RESOLVED: 'res' }[s] || 'open';
    var glyph = done ? '✓' : s === 'UNAVAILABLE' ? '⊘' : '?';
    return '<div class="rc-unk ' + scls + (done ? ' resolved' : '') + '"><span class="q">' + glyph + '</span>' +
      '<span class="ut"><b>' + esc(u.question) + '</b>' +
      (has(u.suggested_next_phase) ? '<span class="faint">next phase: ' + esc(phaseLabel(u.suggested_next_phase)) + '</span>' : '') +
      '<span class="meta"><span class="rc-ust ' + scls + '">' + esc(s) + '</span>' +
      (done && has(u.resolution_evidence) ? '<span class="rc-pill approved">' + esc(u.resolution_evidence) + '</span>' : '') + '</span></span></div>';
  }

  /* artifacts tab */
  function renderArtifactsTab(st) {
    var arts = arr(st.context && st.context.packet ? st.context.packet.artifacts : []);
    if (!arts.length) return '<div class="rc-empty"><b>No linked artifacts.</b><span>Link admitted targets to the case from New Case or here. Artifacts are investigation objects, not an upload list.</span></div>';
    return '<div class="rc-arts">' + arts.map(artCard).join('') + '</div>';
  }
  function artCard(a) {
    var caps = arr(a.analyses).map(function (c) { return '<span class="rc-cap on">' + esc(c) + '</span>'; }).join('');
    return '<div class="rc-art"><div class="rc-afn">' + esc(a.display_name || a.artifact_id) + '</div>' +
      '<div class="rc-ameta"><span>' + esc(a.artifact_type || '') + '</span>' + (has(a.size) ? '<span>' + esc(a.size) + '</span>' : '') + '</div>' +
      (caps ? '<div class="rc-acaps">' + caps + '</div>' : '') + '</div>';
  }

  /* ---------------- dock ---------------- */
  function renderPrimary(st, sit, packet) {
    var reqs = arr(st.requests);
    var pendingExp = reqs.filter(function (r) { return r.kind === 'EXPERIMENT' && String(r.status).toUpperCase() === 'PENDING'; })[0];
    var pendingAction = reqs.filter(function (r) { return r.kind === 'ACTION' && String(r.status).toUpperCase() === 'PENDING'; })[0];
    var running = reqs.filter(function (r) { return String(r.status).toUpperCase() === 'RUNNING'; })[0];

    var primary = '';
    if (running) primary = '<div class="rc-primary running"><b>▶ ' + esc(reqCapability(running) || 'Action') + ' running</b><span>request ' + esc(running.request_id) + '</span></div>';
    else if (pendingExp) primary = '<div class="rc-primary"><b>Record: ' + esc(reqInstruction(pendingExp) || 'measurement') + '</b><span>human experiment → OBSERVED evidence</span>' +
        '<textarea id="rc-obs" class="rc-obs" maxlength="2048" placeholder="Enter the measured result…"></textarea>' +
        '<button class="rc-btn primary sm" data-act="observe" data-arg="' + esc(pendingExp.request_id) + '">Record as OBSERVED evidence</button></div>';
    else if (pendingAction) primary = '<div class="rc-primary"><b>Approve: ' + esc(reqCapability(pendingAction) || 'action') + '</b><span class="mono">' + esc(JSON.stringify(reqArgs(pendingAction))) + '</span>' +
        '<button class="rc-btn primary sm" data-act="approve" data-arg="' + esc(pendingAction.request_id) + '">Approve &amp; run</button>' +
        '<span class="rc-faint">Only this deliberate click sends approve:true. A proposal alone never executes.</span></div>';
    else primary = '<div class="rc-primary idle"><b>' + esc(sit.next) + '</b><span>no pending approval or experiment</span></div>';

    return primary;
  }
  function renderDock(st, sit, packet) {
    var primary = renderPrimary(st, sit, packet);
    var challenge = '<div class="rc-blk"><button class="rc-btn ghost sm" data-act="challenge">Ask a second analyst to challenge</button><span class="rc-why">integrated as one comparison, not a second chat</span></div>';
    var dynamic = '<div class="rc-blk"><div class="rc-bt" style="color:var(--rc-ink3)">Dynamic trace <span class="lk">DYNAMIC</span></div><div class="rc-why">⊘ DISABLED_R0 · requires HUMAN GO, not enabled</div></div>';

    var roster = '<div class="rc-dh">Analyst</div><div class="rc-roster">' + analystRoster(st) + '</div>';
    var unkMini = '';
    var open = arr(packet.unknowns).filter(function (u) { var s = String(u.status || 'OPEN').toUpperCase(); return s === 'OPEN' || s === 'CONTRADICTED'; }).slice(0, 2);
    if (open.length) unkMini = '<div class="rc-dh">Still unknown</div><div class="rc-unks mini">' + open.map(unkCard).join('') + '</div>' +
      '<button class="rc-btn ghost sm" data-act="tab" data-arg="unknowns">Full ledger →</button>';

    var err = st.actionError ? '<div class="rc-banner rc-warn">' + esc(st.actionError) + '</div>' : '';
    return '<div class="rc-dock"><div class="rc-dh">What you can do</div>' + primary + err + challenge + dynamic + '</div>' + roster + unkMini;
  }
  function analystRoster(st) {
    /* identity of the most recent analyst turn, plus available nodes if advertised */
    var last = arr(st.conversation).filter(function (t) { return String(t.kind).toUpperCase() === 'ANALYST' && t.analyst; }).slice(-1)[0];
    var rows = '';
    if (last && last.analyst) {
      var a = last.analyst;
      rows += '<div class="rc-an primary"><span class="dot"></span><span class="ai"><span class="role">Primary</span><span class="who">' + esc(a.served_model || 'model') + '</span></span><span class="node">' + esc(a.node || '') + '</span></div>';
    } else {
      rows += '<div class="rc-an idle"><span class="dot"></span><span class="ai"><span class="role">Primary</span><span class="who">not yet assigned</span></span><span class="node">—</span></div>';
    }
    return rows;
  }

  /* ---------------- evidence inspector (citation drilldown) ---------------- */
  function renderInspector(records, loading) {
    if (loading) return '<div class="rc-insp-body">' + loadingSm('Resolving citations…') + '</div>';
    if (!records || !records.length) return '<div class="rc-insp-body"><div class="rc-empty-sm">No evidence resolved for this claim.</div></div>';
    return '<div class="rc-insp-body">' +
      '<div class="rc-insp-lead">Only the evidence supporting this statement is shown. Open the full ledger for everything.</div>' +
      records.map(function (r) {
        if (r.error) return '<div class="rc-ev unk"><div class="rc-eh"><span class="rc-eid">' + esc(r.id) + '</span><span class="rc-reqst rc-failed">' + esc(r.code || 'ERROR') + '</span></div><div class="rc-eclaim">' + esc(r.message || 'Could not resolve this citation.') + '</div></div>';
        return evidenceCard(r, true);
      }).join('') +
      '<div class="rc-ledger-link"><button class="rc-btn ghost" data-act="open-r0" data-arg="evidence">Open full evidence ledger (R0) →</button></div>' +
    '</div>';
  }

  /* ---------------- module unavailable / case load failure ---------------- */
  function renderUnavailable(caseId, err) {
    err = err || {};
    return '<div class="rc-home"><button class="rc-back" data-act="home">← Cases</button>' +
      '<div class="rc-unavail"><div class="rc-unavail-k">⊘ NOT CONNECTED</div>' +
      '<h2>' + esc(caseId) + '</h2>' +
      '<p>The RE Lab module did not answer for this case. This is read through the Control Center bridge only; <b>no fixture was substituted</b> and no case state is shown.</p>' +
      '<div class="rc-unavail-code">[' + esc(err.code || 'MODULE_UNAVAILABLE') + '] ' + esc(err.message || 'The module is not reachable.') + '</div>' +
      (err.code === 'MODULE_UNAVAILABLE_PENDING_REQUEST' ? '<p class="rc-faint">A request you made is durable but unconfirmed. It is not replayed automatically — reopen the case when the module is back and inspect its requests.</p>' : '') +
      '</div></div>';
  }

  /* ---------------- clean room entry (future, not enabled) ---------------- */
  function renderCleanRoom() {
    return '<div class="rc-home"><button class="rc-back" data-act="home">← Cases</button>' +
      '<div class="rc-cr-hero"><span class="rc-cr-k">◧ Clean Room · FUTURE MODE — NOT ENABLED IN R1</span>' +
      '<h2>Two workspaces. One approved bridge.</h2>' +
      '<p>The Clean Room will keep original-analysis knowledge away from clean implementation. The analysis side may see original firmware, disassembly and decompilation; the clean side only approved transfer packages. This is the entry explainer only — no isolation backend, no cross-wall storage, and no claim that original artifacts are unreachable exists in R1.</p></div>' +
      '<div class="rc-callout"><b>Deferred by design.</b> Case-scoped rows leave room for future isolation, but no CRTP, side-scoped retrieval or Clean Room enforcement is implemented. No capability is faked here.</div></div>';
  }

  /* ---------------- shared small states ---------------- */
  function renderResidency(value) {
    var labels = {UNLOADED:'Analyst unloaded — acquired when you ask', STARTING:'Analyst starting',
      READY:'Analyst ready', WORKING:'Analyst working', KEEPING_WARM:'Analyst keeping warm',
      RELEASING:'Analyst releasing capacity', UNAVAILABLE:'Analyst unavailable', NODE_PAUSED:'Node paused — analyst wake refused',
      DEGRADED:'Degraded — resource may still be resident', UNKNOWN:'Analyst residency unknown'};
    var nodes = arr(value && value.nodes);
    return '<div class="rc-faint" aria-live="polite">' + (nodes.length ? nodes.map(function (n) {
      return esc(n.node) + ': ' + esc(labels[n.state] || labels.UNKNOWN) +
        (n.profile_id ? ' · ' + esc(n.profile_id) : '') +
        (n.grace_expiry ? ' · grace expires ' + esc(new Date(n.grace_expiry * 1000).toISOString()) : '');
    }).join('<br>') : 'Analyst capacity is acquired only when you Ask or Challenge.') + '</div>';
  }
  function loading(msg) { return '<div class="rc-loading"><span class="rc-spin"></span>' + esc(msg) + '</div>'; }
  function loadingSm(msg) { return '<div class="rc-loading sm"><span class="rc-spin"></span>' + esc(msg) + '</div>'; }

  /* ---------------- export render surface (pure, testable) ---------------- */
  var API = {
    esc: esc, truth: truth, truthChip: truthChip, deriveSituation: deriveSituation,
    renderHome: renderHome, renderNewCase: renderNewCase, renderTargetSelect: renderTargetSelect,
    TARGET_WORKFLOWS: TARGET_WORKFLOWS, renderWorkspace: renderWorkspace,
    renderTurn: renderTurn, renderClaim: renderClaim, renderComparison: renderComparison,
    renderHypothesesTab: renderHypothesesTab, renderUnknownsTab: renderUnknownsTab,
    renderArtifactsTab: renderArtifactsTab, renderEvidenceTab: renderEvidenceTab,
    renderConversationTab: renderConversationTab,
    renderSituation: renderSituation, renderStepper: renderStepper, renderDock: renderDock,
    renderInspector: renderInspector, renderCleanRoom: renderCleanRoom, evidenceCard: evidenceCard,
    renderUnavailable: renderUnavailable, renderResidency: renderResidency, renderPrimary: renderPrimary
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationRELabCaseRender = API;

  /* ---------------- controller (mount) ---------------- */
  if (typeof document !== 'undefined') {
    root.AINationRELabCaseApp = function (mountEl, client, opts) {
      opts = opts || {};
      var st = {
        view: 'home', caseId: null, tab: 'conversation', fsMode: 'operator',
        home: [], targets: [], health: null,
        /* target-list RESULT state, distinct from the list itself: loading | ok | error */
        targetsState: { status: 'loading' }, targetsSeq: 0,
        context: null, conversation: [], hypotheses: [], requests: [],
        asking: false, composerError: null, actionError: null,
        loadingConversation: false, loadingHypotheses: false,
        newPending: null, inspector: null,
        /* Cross-case async race guard. Every in-flight case-scoped request is bound to the case
         * id AND the refresh generation it was issued under; a response may only mutate shared
         * state while its case is still selected AND no newer refresh/case-switch has begun.
         * openCase()/refreshCase() bump the generation, so a late Case-A response (even a
         * failure) can never contaminate Case B — without touching backend contracts.
         *
         * ASTRA RESIDUALS (this commit):
         *   F1 — guard EVERY adoption boundary, including doAsk's nested refresh continuation.
         *   F2 — request polling joins the snapshot-freshness ordering (st.reqSeq/reqDisplayed):
         *        an older RUNNING response can never regress a newer COMPLETE display, while a
         *        legitimate newer completion still lands.
         *   F3 — the inspector binds to a selection token (st.inspToken): a newer citation
         *        invalidates prior selection responses, and closing invalidates pending ones.
         *   F4 — case ID is NOT visit identity (st.caseVisit): returning to Case A is a NEW UI
         *        session; an obsolete earlier visit's responses cannot clear its asking state
         *        or surface old errors. The backend outcome stays durable either way. */
        caseGen: 0, caseVisit: 0, inspToken: 0, reqSeq: 0, reqDisplayed: 0,
        /* Hardware Workbench interaction state (local only; never authoritative case truth). */
        workbench: false, hw: null, hwZoom: null, hwAck: null
      };
      try { st.fsMode = root.localStorage.getItem('ain-relab-fs-mode')==='forensics'?'forensics':'operator'; } catch(e) {}
      var CN=root.AINationCodenameUI;
      var HW = (typeof root !== 'undefined' && root.AINationRELabHardware) || null;

      /* Per-case local notebook (this browser only). Best-effort; absence is normal and harmless. */
      function hwKey(id) { return 'ain-relab-hw-notes:' + id; }
      var _hwNoteSeq = 0;
      function hwNewNoteId() { _hwNoteSeq += 1; return 'n-' + Date.now().toString(36) + '-' + _hwNoteSeq.toString(36); }
      /* A case visit does not end a promise in this document. Keep the transient owners per case;
       * only durable attempt receipts cross a reload. Attempt ids are local guards, never API keys. */
      var hwLiveCases = Object.create(null);
      function hwCaseLive(id) { return hwLiveCases[id] || (hwLiveCases[id] = Object.create(null)); }
      function hwAttemptId() {
        if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
        return hwNewNoteId() + '-' + Math.random().toString(36).slice(2);
      }
      function hwLoadNotes(id, recover) {
        try {
          var raw = root.localStorage.getItem(hwKey(id));
          var notes = raw ? (JSON.parse(raw) || []) : [];
          /* Every note carries a stable id. Migrate any legacy note that predates ids so promotion
           * is keyed by identity, never by array position. */
          var changed = false;
          notes.forEach(function (n) {
            if (!n) return;
            if (!n.id) { n.id = hwNewNoteId(); changed = true; }
            /* A legacy pending flag is evidence of an unconfirmed attempt, not of non-admission. */
            if (n.promoting && !n.promoted && !n.attempt) {
              n.attempt = { id: hwAttemptId(), label: n.kind === 'hypothesis' ? 'hypothesis' : n.kind === 'measurement' ? 'evidence' : 'unknown',
                uncertain: true, code: 'LEGACY_PENDING', message: 'An earlier save was pending. Its backend outcome was not confirmed.' };
              changed = true;
            }
            if ('promoting' in n) { delete n.promoting; changed = true; }
            /* Recover an abandoned attempt: a note persisted mid-promotion (attempt set, not
             * confirmed) has no live promise after reload, so its outcome is unknown — the backend
             * may already have applied it. Surface that rather than SAVING or a false "local". */
            if (n.attempt && !n.attempt.id) { n.attempt.id = hwAttemptId(); changed = true; }
            if (recover !== false && n.attempt && !n.promoted && !n.attempt.uncertain && hwCaseLive(id)[n.id] !== n.attempt.id) {
              n.attempt.uncertain = true; changed = true;
            }
          });
          if (changed) hwSaveNotes(id, notes);
          return notes;
        } catch (e) { return []; }
      }
      function hwSaveNotes(id, notes) {
        try { root.localStorage.setItem(hwKey(id), JSON.stringify(notes)); } catch (e) { /* non-durable; ignore */ }
      }
      function hwTeach() { try { var t = root.localStorage.getItem('ain-relab-teach'); return (t === 'TECHNICAL' || t === 'BEGINNER') ? t : 'BEGINNER'; } catch (e) { return 'BEGINNER'; } }
      function hwInit(id) { st.hw = { panel: 'evidence', notes: hwLoadNotes(id), previews: [], teach: hwTeach(), scrappyPlayful: false, busDraft: '', live: hwCaseLive(id), experimentSelections: Object.create(null) }; }

      /* Pre-case Ask Scrappy (KIMI-owned seam, re-lab-scrappy-pre.js). The drawer is an
       * overlay managed outside draw(); it never re-renders the case form, so workflow
       * choice, typed question/goal, selected target — and, at workbench convergence,
       * uploaded photographs / registration progress — survive open/close. If the module
       * failed to load the entry button simply does nothing. */
      var scrappyCtl = null;
      /* Scrappy Unified R0 (WORK integration): Living Avatar + BadgerBook glue. Presentation and
       * operator-approved memory only - it owns no request authority. Every POST still goes
       * through doAsk / the pre-case drawer with their existing guards. Absent module = R2. */
      var appDestroyed = false;
      var unified = null;
      try {
        if (root.AINationRELabScrappyUnified && root.AINationRELabAvatar) {
          unified = root.AINationRELabScrappyUnified.create({
            mountEl: mountEl,
            getState: function () { return st; },
            askExact: function (text, onSettled) { return doAsk(text, null, { exact: true, onSettled: onSettled }); },
            scrappy: function () { return scrappyCtl; },
            redraw: function () { draw(); },
            opts: opts.unified || null
          });
        }
      } catch (e) { unified = null; }
      try {
        if (root.AINationRELabScrappyPre) {
          /* Client options may be overridden by the isolated proof harness only
           * (window.__RC_SCRAPPY_CLIENT_OPTS: shorter deadlines for stuck-job scenarios).
           * Production uses the module defaults (explicit overall + per-attempt deadlines). */
          var scrappyClientOpts = Object.assign({ base: '' }, root.__RC_SCRAPPY_CLIENT_OPTS || {});
          scrappyCtl = root.AINationRELabScrappyPre.mount(mountEl,
            root.AINationRELabScrappyPre.ScrappyPreClient(scrappyClientOpts),
            Object.assign({}, opts.scrappy || {}, unified ? { presence: unified.precasePresence } : {}));
        }
      } catch (e) { scrappyCtl = null; }
      /* Instruments R1 (WORK): Cleanroom workspace + Bus Pirate instrument panel. Both are pure
       * presentation/integration: Cleanroom analysis is local read-only parsing; Instruments talks
       * to the simulated transport by default and its real path is operator-initiated banner-read
       * only. Attachments flow through the EXISTING notebook promote authority; Scrappy through
       * the existing doAsk path. Absent modules = tabs render an honest unavailable notice.
       *
       * R1.1 ownership contract (F4): every external note/ask carries the ORIGINATING case and the
       * hook verifies the current case matches before anything is written or asked; a mismatch
       * refuses with a receipt the tool surfaces. Nothing is ever silently reassigned. */
      var cleanroom = null, instruments = null;
      var ghidraView = null, ghidraHost = null, ghidraVisit = null, ghidraTarget = null;
      function currentTargetId() { return st.context && st.context.packet && st.context.packet.target && st.context.packet.target.target_id || null; }
      function discardGhidra() {
        if (ghidraView) ghidraView.destroy();
        if (ghidraHost) ghidraHost.remove();
        ghidraView = null; ghidraHost = null; ghidraVisit = null; ghidraTarget = null;
      }
      function ghidraVisible() { return st.workbench ? st.hw && st.hw.panel === 'ghidra' : st.tab === 'ghidra'; }
      function openGhidra(handoff) {
        if (appDestroyed || st.view !== 'workspace' || !st.caseId || !root.AINationGhidra) return false;
        var origin = st.caseId, visit = st.caseVisit, target = currentTargetId();
        if (handoff && (handoff.case_id !== origin || handoff.target_id !== target)) return false;
        if (!handoff && ghidraView && ghidraVisit===visit && ghidraTarget===target) { if(st.workbench)st.hw.panel='ghidra';else st.tab='ghidra';draw();focusTool();return true; }
        discardGhidra();ghidraVisit = visit;ghidraTarget = target;
        if (st.workbench) st.hw.panel = 'ghidra'; else st.tab = 'ghidra';
        ghidraHost = document.createElement('div');ghidraHost.className = 'gh-integrated';
        function current() { return !appDestroyed && st.view === 'workspace' && st.caseId === origin && st.caseVisit === visit && currentTargetId() === target; }
        ghidraView = root.AINationGhidra.mount(ghidraHost, {caseId:origin,targetId:target,visit:visit,converged:true,handoff:handoff,isCurrent:current,reveal:function(){if(current())openGhidra();},
          validateHandoff:function () { if (!current() || !cleanroom) throw Error('Case visit changed'); return cleanroom.ghidraSelection(handoff.artifact_id); },
          close:function () { discardGhidra(); if (st.workbench) st.hw.panel = 'cleanroom'; else st.tab = 'cleanroom'; draw(); },
          ask:function (question) { if (!current()) return false; discardGhidra(); if (st.workbench) st.hw.panel = 'analyst'; else st.tab = 'conversation'; return doAsk(question,null,{exact:true}); }});
        draw();focusTool();return true;
      }
      function currentCaseId() { return (st.view === 'workspace' && st.caseId) ? st.caseId : null; }
      function hwAddExternalNote(text, expectedCaseId, opts) {
        /* F4: write strictly to the expected (originating) case, verified NOW. */
        if (!st.caseId || !expectedCaseId || st.caseId !== expectedCaseId) return false;
        if (!st.hw) hwInit(st.caseId);
        var note = { id: hwNewNoteId(), kind: 'measurement', text: String(text || '').slice(0, 6000), at: new Date().toISOString().slice(0, 19).replace('T', ' '), promoted: null };
        if (opts && opts.simulated) note.simulated = true;   // SIMULATED captures can never complete a physical measurement (F5)
        st.hw.notes = st.hw.notes.concat([note]);
        hwPersist();
        return true;
      }
      try {
        if (root.AINationRELabCleanroom) {
          cleanroom = root.AINationRELabCleanroom.create({ hooks: {
            caseId: currentCaseId,
            targetId: currentTargetId,
            analyzeGhidra: openGhidra,
            redraw: draw,
            addMeasurementNote: hwAddExternalNote,
            askScrappy: function (text, done, expectedCaseId) {
              /* F4: the ask is bound to the originating case; refuse on mismatch. */
              if (!expectedCaseId || currentCaseId() !== expectedCaseId) return false;
              var ok = doAsk(text, null, { onSettled: function () { if (done) done(); } });
              if (!ok && done) done();
              return ok !== false;
            }
          } });
          root.__RC_CLEANROOM_CTL = cleanroom;
        }
      } catch (e) { cleanroom = null; }
      try {
        if (root.AINationRELabInstruments) {
          instruments = root.AINationRELabInstruments.create({ hooks: {
            caseId: currentCaseId,
            redraw: draw,
            addMeasurementNote: hwAddExternalNote,
            askScrappy: function (text, done, expectedCaseId) {
              if (!expectedCaseId || currentCaseId() !== expectedCaseId) return false;
              var ok = doAsk(text, null, { onSettled: function () { if (done) done(); } });
              if (!ok && done) done();
              return ok !== false;
            }
          } });
          root.__RC_INSTRUMENTS_CTL = instruments;
        }
      } catch (e) { instruments = null; }
      /* K2: pre-case assistance ENDS when the operator navigates away (Cases list, an existing
       * case, the clean-room view, or a created case). Invalidate the drawer: it hides and a
       * held response can no longer adopt into obsolete UI. The backend is NOT contacted and
       * no cancellation is claimed; typed question/goal, transcript and teach preference are
       * preserved for the operator's return. */
      function leavePreCase() {
        if (scrappyCtl && typeof scrappyCtl.invalidate === 'function') scrappyCtl.invalidate();
      }

      function draw() {
        if (appDestroyed) return;             /* Unified R0: a destroyed app never touches DOM again */
        if (ghidraView && (st.view !== 'workspace' || st.caseVisit !== ghidraVisit || currentTargetId() !== ghidraTarget)) discardGhidra();
        if (ghidraHost) ghidraHost.remove(); // keep module DOM/timers across an ordinary application redraw
        if(CN){
          CN.track('case',arr(st.home).map(function(c){var t=arr(st.homeTargets).find(function(t){return t.target_id===c.target_id;});return {id:c.investigation_id,title:(t?t.display_name+' · ':'')+c.question,created_at:c.created_at};}),function(id){openCase(id);},'cases');
          CN.track('target',arr(st.homeTargets).map(function(t){return {id:t.target_id,title:t.display_name};}),function(id){var c=st.home.find(function(c){return c.target_id===id;});if(c)openCase(c.investigation_id);},'targets');
          if(st.caseId){CN.resolve('case',[{id:st.caseId}]);var target=currentTargetId();if(target)CN.resolve('target',[{id:target}]);
            ['EXPERIMENT','ACTION'].forEach(function(kind){var cid=st.caseId;CN.track(kind==='EXPERIMENT'?'experiment':'job',arr(st.requests).filter(function(r){return r.kind===kind;}).map(function(r){return {id:r.request_id,title:r.instruction||r.proposal&&r.proposal.capability||r.kind,caseId:cid};}),function(id,row){if(st.caseId!==row.caseId)return;st.tab='conversation';st.fsMode='forensics';draw();},'requests-'+kind);});
          }
        }
        if(CN&&st.view!=='workspace'){CN.track('experiment',[],null,'requests-EXPERIMENT');CN.track('job',[],null,'requests-ACTION');}
        var html;
        if (st.view === 'home') html = renderHome(st.home, st.health, st.homeError, st.homeTargets);
        else if (st.view === 'target-select') html = renderTargetSelect(st.newPending && st.newPending.workflow);
        else if (st.view === 'hw-ack' && HW) html = HW.renderAck(st.hwAck);
        else if (st.view === 'new') html = renderNewCase(st.targets, st.newPending, st.targetsState);
        else if (st.view === 'clean') html = renderCleanRoom();
        else if (st.view === 'unavailable') html = renderUnavailable(st.caseId, st.caseError);
        else if (st.workbench && HW) html = HW.renderWorkbench(st, API);
        else html = renderWorkspace(st);
        mountEl.innerHTML = html;
        var ghSlot = mountEl.querySelector("#rc-ghidra-slot"); if (ghSlot && ghidraHost) ghSlot.appendChild(ghidraHost);
        if(CN)CN.decorate(mountEl);
        if (st.inspector) openInspectorEl();
        if (st.hwZoom) openZoomEl();
        if (unified) { try { unified.afterDraw(st); } catch (e) { } }   /* project CURRENT adopted state */
      }

      function focusTool(){var h=mountEl.querySelector('#fs-tool-heading');if(h){h.focus({preventScroll:true});h.closest('.fs-tool-strip').scrollIntoView({block:'start'});}}
      function backOverview(){if(st.workbench)st.workbench=false;st.tab='conversation';draw();var b=mountEl.querySelector('[data-act="tab"][data-arg="conversation"]');if(b){b.focus();b.scrollIntoView({block:'nearest'});}}
      function openZoomEl() {
        var p = (st.hw && arr(st.hw.previews)[st.hwZoom.i]) || null;
        if (!p) { st.hwZoom = null; return; }
        var ov = document.createElement('div');
        ov.className = 'rh-zoom-ov'; ov.setAttribute('data-act', 'hw-zoom-close');
        ov.innerHTML = '<div class="rh-zoom"><img alt="' + esc(p.name) + '" src="' + esc(p.url) + '">' +
          '<div class="rh-zoom-bar"><span>' + esc(p.name) + '</span><span class="rc-srctab fx">▫ LOCAL PREVIEW · NOT SAVED</span>' +
          '<button class="rh-zoom-x" data-act="hw-zoom-close">Close ✕</button></div></div>';
        mountEl.appendChild(ov);
      }

      function openInspectorEl() {
        var ov = document.createElement('div');
        ov.className = 'rc-insp-ov'; ov.setAttribute('data-act', 'close-insp');
        ov.innerHTML = '<div class="rc-insp"><div class="rc-insp-h"><b>Evidence</b><button class="rc-insp-x" data-act="close-insp">✕</button></div>' +
          renderInspector(st.inspector.records, st.inspector.loading) + '</div>';
        mountEl.appendChild(ov);
      }

      /* ------- loads ------- */
      function loadHome() {
        leavePreCase();
        st.view = 'home'; st.homeError = null; st.homeLoading = true;
        Promise.all([client.health(), client.listInvestigations(), root.AINationFieldStation && client.listTargets ? client.listTargets() : Promise.resolve(null)]).then(function (res) {
          st.homeTargets = res[2] && res[2].ok ? arr(res[2].data.targets || res[2].data) : [];
          st.homeLoading = false;
          st.health = res[0].ok ? res[0].data : res[0];
          /* A FAILED list is NOT an empty list. Only a successful response can claim "No cases yet". */
          if (res[1].ok) { st.home = arr(res[1].data.investigations || res[1].data); st.homeError = null; }
          else { st.home = []; st.homeError = res[1]; }
          draw();
        });
        draw();
      }
      function loadNew() {
        /* New Case begins at the operator target-type choice. The choice (st.newPending.workflow)
         * and any typed question/goal are retained across back/forward navigation in this flow. */
        st.view = 'target-select';
        draw();
      }
      /* Read the admitted targets ONCE per entry into New Case. A failed read is kept as an error
       * RESULT (never collapsed into an empty list); only the newest read may adopt (an older,
       * slower response cannot overwrite a newer result); no automatic retry. */
      function loadTargets() {
        var seq = ++st.targetsSeq;
        st.targets = []; st.targetsState = { status: 'loading' };
        client.listTargets().then(function (r) {
          if (seq !== st.targetsSeq) return;
          if (r && r.ok) { st.targets = arr(r.data.targets || r.data); st.targetsState = { status: 'ok' }; }
          else { st.targets = []; st.targetsState = { status: 'error', error: r || { code: 'ACTION_OUTCOME_UNKNOWN' } }; }
          if (st.view === 'new') draw();
        });
      }
      function pickTarget(workflow) {
        st.newPending = Object.assign({}, st.newPending, { workflow: workflow });
        /* Hardware requires a deliberate research/authorization acknowledgment before the workflow.
         * It is a UI gate only; it is never sent to the backend and never enables a physical op. */
        if (workflow === 'hardware' && HW && !(st.newPending && st.newPending.acked)) {
          st.hwAck = { back: 'new', ackChecked: false };
          st.view = 'hw-ack';
          return draw();
        }
        st.view = 'new';
        loadTargets();
        draw();
      }
      function proceedToNewCase() {
        st.view = 'new';
        loadTargets();
        draw();
      }
      function openCase(id) {
        leavePreCase();
        st.view = 'workspace'; st.caseId = id; st.tab = 'conversation';
        st.caseVisit += 1;                    // F4: switching/revisiting starts a NEW UI session
        st.caseGen += 1;                      // invalidate every in-flight request of the PREVIOUS case
        st.asking = false;                    // the previous case's pending ask may not lock/clear this composer
        st.inspToken += 1;                    // F3: pending evidence responses of the old session must not attach
        st.reqDisplayed = 0;                  // F2: this session's own snapshot is the freshest baseline
        /* A freshly created HARDWARE case opens in the workbench; any other open starts in the
         * classic view (the backend stores no Hardware/Software category, so a reopened case is
         * never silently assumed hardware — the operator opens the workbench explicitly). */
        st.workbench = !!(HW && st.newPending && st.newPending.workflow === 'hardware' && st.newPending.acked);
        if (HW) hwInit(id);
        st.hwZoom = null;
        st.residency = null; st.newPending = null;
        st.context = null; st.conversation = []; st.hypotheses = []; st.requests = []; st.requestsUnavailable = false;
        st.composerError = null; st.actionError = null; st.inspector = null; st.caseError = null; st.composerDraft = '';
        st.loadingConversation = true;
        refreshCase();
        pollResidency(id);
        draw();
      }
      function refreshCase() {
        var id = st.caseId, gen = (st.caseGen += 1), visit = st.caseVisit;   // freshest refresh + this visit
        var reqSeq = (st.reqSeq += 1);        // F2: this refresh's requests snapshot issue-order
        return Promise.all([client.getContext(id), client.getConversation(id), client.getRequests(id), client.getHypotheses(id)]).then(function (res) {
          /* STALE GUARD: drop this response entirely when the operator has switched to another
           * case (or revisited the same case — F4), or when a newer same-case refresh/case-switch
           * has been issued since this one began. A late Case-A response (even a failure) must
           * never write Case B's state — Astra's cross-case race. */
          if (st.caseId !== id || st.caseGen !== gen || st.caseVisit !== visit) return;
          if (!res[0].ok) { st.view = 'unavailable'; st.caseError = res[0]; st.loadingConversation = false; draw(); return; }
          st.context = res[0].data;
          st.conversation = res[1].ok ? arr(res[1].data.conversation) : [];
          /* F2: refresh is itself a requests-snapshot adoption in the same freshness ordering */
          if (reqSeq > st.reqDisplayed) { st.requestsUnavailable = !res[2].ok; st.requests = res[2].ok ? arr(res[2].data.requests) : []; st.reqDisplayed = reqSeq; }
          st.hypotheses = res[3].ok ? arr(res[3].data.hypotheses) : [];
          st.loadingConversation = false;
          draw();
          refreshResidency(id);
        });
      }
      function refreshResidency(id) {
        if (!client.getResidency) return Promise.resolve();
        return client.getResidency(id).then(function (r) {
          if (st.view !== 'workspace' || st.caseId !== id) return;
          st.residency = r.ok ? r.data : {nodes:[{node:'RE Lab',state:'UNKNOWN'}]};
          draw();
        });
      }
      function pollResidency(id) {
        if (!client.getResidency) return;
        /* Observation polling only. This timer never renews demand or decides expiry. */
        setTimeout(function () {
          if (st.view !== 'workspace' || st.caseId !== id) return;
          refreshResidency(id).then(function () { pollResidency(id); });
        }, opts.residencyPollMs || 5000);
      }

      /* ------- actions ------- */
      function doAsk(text, challengeTurnId, ex) {
        ex = ex || {};                        // Unified R0: {exact, onSettled} for approved-memory asks
        if (!text || appDestroyed) return false;
        var id = st.caseId, visit = st.caseVisit;   // the ask belongs to THIS case VISIT wherever the view goes
        if (!ex.exact) st.composerDraft = text;    // exact memory text never lands in the composer draft
        /* Scrappy's "Teach me" applies in the workbench or Field Station companion, ONLY to an ask
         * (not a challenge): BEGINNER prepends an explain-for-a-beginner instruction to the question
         * text and sets the contract `mode`. This is framing within the frozen ask body — it never
         * changes authorization, evidence, routing authority or the human-turn persistence. */
        var SC = (typeof root !== 'undefined' && root.AINationScrappy) || null;
        var askBody;
        if (SC && (st.workbench || root.AINationFieldStation) && !challengeTurnId && !ex.exact) {
          var teach = (st.hw && st.hw.teach) || 'BEGINNER';
          var questionError = SC.questionError && SC.questionError(teach, text);
          if (questionError) { st.composerError = questionError; draw(); return false; }
          askBody = { question: SC.applyTeach(teach, text), mode: SC.teachModeContract(teach) };
        } else {
          askBody = { question: text };
        }
        st.asking = true; st.composerError = null; draw();
        var call = challengeTurnId
          ? client.challenge(id, { question: text, challenge_turn_id: challengeTurnId })
          : client.ask(id, askBody);
        call.then(function (r) {
          /* STALE GUARD: a Case-A ask response may not clear Case-B's asking flag, surface
           * Case-A errors on Case-B's composer, or drive Case-B's refresh chain.
           * F4: revisiting Case A starts a new session — an obsolete visit's ask response
           * must not adopt into the current one. The backend outcome stays durable. */
          if (st.caseId !== id || st.caseVisit !== visit) return;
          st.asking = false;
          if (!r.ok) st.composerError = codeMsg(r);
          /* Instruments R1: non-exact callers (Cleanroom/Instruments ask hooks) learn when the
           * ask POST resolved so they can release their busy state. Exact (approved-memory)
           * callers keep their nested continuation below, unchanged. */
          if (ex.onSettled && !ex.exact) { try { ex.onSettled({ ok: !!r.ok }); } catch (e) { } }
          /* Decide draft retention from the DURABLE transcript, not from guessing the code:
           *  - admitted (ok, or the human turn is now persisted) → clear draft; a SYSTEM_STATUS
           *    failure after admission stays in the transcript, so no duplicate resubmission.
           *  - not admitted (module/validation failure before the human turn persisted) → retain. */
          var sent = challengeTurnId ? text : askBody.question;
          refreshCase().then(function () {
            /* F1: guard the NESTED continuation too — the operator may have moved on (or to
             * another case) between the refresh being issued and it resolving; its own write
             * is rejected inside refreshCase, but this continuation must equally refuse to
             * clear the composer draft (and must never touch asking/error) of the current UI. */
            if (st.caseId !== id || st.caseVisit !== visit) return;
            if (unified && r.ok && r.data && r.data.turn_id) {
              var answerTurn = arr(st.conversation).filter(function (t) { return t.turn_id === r.data.turn_id && t.kind === 'ANALYST'; })[0];
              if (answerTurn) unified.confirmedAnswer({ mode: 'in-case', case_id: id, visit: visit, response_id: answerTurn.turn_id,
                question: text, answer: (answerTurn.result && answerTurn.result.answer) || answerTurn.text || '', confirmed: true });
            }
            var lastHuman = arr(st.conversation).filter(function (h) { return String(h.kind).toUpperCase() === 'HUMAN'; }).slice(-1)[0];
            var admitted = r.ok || (lastHuman && lastHuman.text === sent);
            if (ex.exact) {
              /* the approved-memory owner learns the DURABLE admission verdict of THIS ask only */
              if (typeof ex.onSettled === 'function') {
                /* Only THIS POST's successful response confirms exact-memory use. A matching
                 * transcript, even a newer turn, cannot correlate an ambiguous failed POST.
                 * Errors after actual admission therefore stay unconfirmed; never auto-resend. */
                try { ex.onSettled({ ok: !!r.ok, code: r.code || null, admitted: !!r.ok,
                  turnId: r.ok && r.data && typeof r.data.turn_id === 'string' ? r.data.turn_id : null,
                  caseId: id, visit: visit }); } catch (e) { }
              }
            } else st.composerDraft = admitted ? '' : text;
            draw();
          });
        });
        return true;
      }
      function doApprove(reqId) {
        var id = st.caseId, visit = st.caseVisit;
        st.actionError = null; draw();
        client.approve(id, reqId).then(function (r) {
          if (st.caseId !== id || st.caseVisit !== visit) return;   // STALE GUARD: no error text between cases/visits
          if (!r.ok) st.actionError = codeMsg(r);
          refreshCase();
          if (r.ok && opts.pollRunning !== false) pollUntilSettled(reqId, 6, id);
        });
      }      function pollUntilSettled(reqId, left, id) {
        if (left <= 0 || !id) return;          // id is the originating case: polls never hop between cases
        var visit = st.caseVisit;              // F4: the poll belongs to THIS visit only
        /* F2 LIVENESS (R3+R4): one shared continuation rule for every non-adopting hop response.
         * A hop response may (a) be obsolete-but-successful, (b) FAIL (HTTP 503 and friends), or
         * (c) be a transport rejection — the production client never rejects; every failure arrives
         * here as a structured { ok:false } result. In ALL three cases the response is NOT adopted,
         * and the SAME finite rule decides whether observation continues: resume the chain only
         * while THIS visit's accepted snapshot still shows the same request RUNNING/PENDING (never
         * after a terminal state), never when the operator changed case or visit (the guards above
         * already returned), still bounded by the same attempt budget (this hop consumed one), and
         * exactly one chain continues — no duplicate observation, no POST retry, no invented
         * failure or completion. A failed read is never proof that the action failed. */
        function resumeIfActive() {
          var old = st.requests.filter(function (x) { return x.request_id === reqId; })[0];
          var oldStatus = old ? String(old.status).toUpperCase() : 'RUNNING';   // no snapshot yet → keep observing
          if (oldStatus === 'RUNNING' || oldStatus === 'PENDING') pollUntilSettled(reqId, left - 1, id);
        }
        setTimeout(function () {
          if (st.caseId !== id || st.caseVisit !== visit) return;   // STALE GUARD: stop on case or visit change
          /* F2: the poll's GET takes its place in the snapshot-freshness ordering at ISSUE time;
           * its response can adopt only if no fresher snapshot was displayed meanwhile. */
          var seq = (st.reqSeq += 1);
          client.getRequests(id).then(function (r) {
            if (st.caseId !== id || st.caseVisit !== visit) return;   // STALE GUARD: a stale hop writes nothing
            if (!r.ok) { resumeIfActive(); return; }   // F2 LIVENESS (R4): a failed read must not strand the chain
            if (seq <= st.reqDisplayed) {
              resumeIfActive();                        // F2 LIVENESS (R3): obsolete success keeps observing
              return;
            }
            st.requests = arr(r.data.requests); st.requestsUnavailable = false;
            st.reqDisplayed = seq;
            var me = st.requests.filter(function (x) { return x.request_id === reqId; })[0];
            draw();
            if (me && (String(me.status).toUpperCase() === 'RUNNING' || String(me.status).toUpperCase() === 'PENDING')) pollUntilSettled(reqId, left - 1, id);
            else refreshCase();
          });
        }, opts.pollMs || 500);
      }
      function doObserve(reqId, observation) {
        if (!observation) { st.actionError = 'Enter a measurement before recording.'; draw(); return; }
        var id = st.caseId, visit = st.caseVisit;
        st.actionError = null; draw();
        client.observe(id, reqId, observation).then(function (r) {
          if (st.caseId !== id || st.caseVisit !== visit) return;   // STALE GUARD: no cross-case/visit error text
          if (!r.ok) st.actionError = codeMsg(r);
          refreshCase();
        });
      }
      function doCite(ids) {
        var id = st.caseId, visit = st.caseVisit;
        /* F3: opening ANOTHER citation invalidates any prior selection's pending response,
         * and a later close invalidates THIS one — the token is the selection identity. */
        var token = (st.inspToken += 1);
        st.inspector = { records: null, loading: true }; draw();
        Promise.all(ids.map(function (id2) {
          return client.getEvidence(id2).then(function (r) {
            if (r.ok) { var d = r.data; d.id = id2; return d; }
            return { error: true, id: id2, code: r.code, message: r.message };
          });
        })).then(function (records) {
          /* STALE GUARDS: never attach obsolete records — not across cases, not across visits,
           * not after a newer citation, not after the inspector was closed. */
          if (st.caseId !== id || st.caseVisit !== visit || st.inspToken !== token) return;
          st.inspector = { records: records, loading: false }; draw();
        });
      }
      function createCase() {
        var q = val('rc-nc-question'); var goal = val('rc-nc-goal');
        var tgtEl = mountEl.querySelector('.rc-tgt:checked');
        var targetId = tgtEl ? tgtEl.value : '';
        /* preserve the user's typed input AND the operator workflow choice across any
         * validation re-render; the workflow choice is UI-only and never enters the payload */
        var keep = Object.assign({}, st.newPending, { question: q, goal: goal, target_id: targetId });
        if (!q) { st.newPending = Object.assign(keep, { error: 'Describe what you are reverse engineering first.' }); draw(); return; }
        if (!targetId) { st.newPending = Object.assign(keep, { error: 'Select the admitted target this case is about. The module requires a target_id.' }); draw(); return; }
        /* EXACT frozen create shape: {target_id, question, goal?} */
        var payload = { target_id: targetId, question: q }; if (goal) payload.goal = goal;
        client.createInvestigation(payload).then(function (r) {
          if (!r.ok) { st.newPending = Object.assign(keep, { error: codeMsg(r) }); draw(); return; }
          var id = r.data.investigation_id || (r.data.investigation && r.data.investigation.investigation_id);
          openCase(id);
        });
      }

      function registerHardware() {
        var pending = st.newPending;
        if (st.view !== 'new' || !pending || pending.workflow !== 'hardware' || pending.registering) return;
        var h = pending.hardware || {};
        if (!h.display_name || !h.display_name.trim()) { pending.registrationError = 'Enter a device name.'; draw(); return; }
        if (!pending.registrationId) pending.registrationId = root.AINationRELabScrappyPre.newRegistrationId();
        var body = { registration_id: pending.registrationId, display_name: h.display_name.trim(),
          manufacturer: (h.manufacturer || '').trim() || 'UNKNOWN', model: (h.model || '').trim() || 'UNKNOWN',
          board_revision: (h.board_revision || '').trim() || 'UNKNOWN' };
        pending.registering = true; pending.registrationError = null; draw();
        client.registerHardware(body).then(function (r) {
          pending.registering = false;
          if (!r.ok) pending.registrationError = 'Registration not confirmed. ' + codeMsg(r) + ' Re-reading targets or retrying this unchanged registration is safe; no case was created.';
          else if (!r.data || !r.data.target_id || r.data.artifact_type !== 'physical-hardware') pending.registrationError = 'The module returned no usable hardware target. No case was created.';
          else { pending.target_id = r.data.target_id; pending.registrationId = null; pending.hardware = {}; }
          if (st.view !== 'new' || st.newPending !== pending) return;
          if (r.ok && !pending.registrationError) loadTargets();
          draw();
        });
      }

      /* ------- hardware workbench (local-only state + promotion through real contracts) ------- */
      function hwNotes() { return (st.hw && arr(st.hw.notes)) || []; }
      function hwPersist() { if (st.hw) hwSaveNotes(st.caseId, st.hw.notes); }
      function hwAddNote() {
        var kind = val('rh-note-kind') || 'note'; var text = val('rh-note-text');
        if (!text) return;
        st.hw.notes = hwNotes().concat([{ id: hwNewNoteId(), kind: kind, text: text, at: new Date().toISOString().slice(0, 19).replace('T', ' '), promoted: null }]);
        st.hw.noteDraft = ''; st.hw.noteKind = 'note'; hwPersist(); draw();
      }
      /* Notes are identified by a stable id, never by array position. A promotion captures the note
       * id + the case id at click time; its result is applied strictly to THAT note in THAT case.
       * This is the P0 fix: completing one note's promotion can never mark a different note (e.g. one
       * that moved into the old array index after a delete). */
      function hwIndexById(id) { var ns = hwNotes(); for (var i = 0; i < ns.length; i++) { if (ns[i] && ns[i].id === id) return i; } return -1; }
      function hwReplaceCurrent(id, patch) {
        return hwPatchNote(st.caseId, id, patch);
      }
      /* Apply a patch to a note by id in the OWNING case: the current in-memory notes when that case
       * is open, otherwise its persisted localStorage copy — so a late result never touches another
       * case's notes and never leaves a stuck pending flag. */
      function hwPatchNote(caseId, id, patch, attemptId) {
        var current = st.hw && st.caseId === caseId;
        var notes = current ? hwNotes().slice() : hwLoadNotes(caseId, false);
        /* Another document may have started a newer explicit attempt or deleted this note.
         * Read the latest durable receipt before matching; do not restore a stale whole list. */
        try { if (root.localStorage.getItem(hwKey(caseId)) !== null) notes = hwLoadNotes(caseId, false); } catch (e) { }
        var done = false;
        notes.forEach(function (n) {
          if (n && n.id === id && (!attemptId || (n.attempt && n.attempt.id === attemptId))) {
            Object.assign(n, patch); done = true;
          }
        });
        if (done) hwSaveNotes(caseId, notes);
        if (current) st.hw.notes = notes;
        return done;
      }
      function hwDelNote(id) {
        var ns = hwNotes().filter(function (n) { return !(n && n.id === id); });
        st.hw.notes = ns; hwPersist(); draw();
      }
      /* Durable note status (`promoted`) is kept separate from an in-flight promotion:
       *   - `st.hw.live[id]`  — TRANSIENT, in-memory only, never persisted; a promise is pending now.
       *   - note.attempt       — DURABLE receipt {id,label,startedAt,uncertain,priorUnknown?} that a promotion was started and
       *                          not confirmed. On reload it recovers as uncertain (outcome unknown).
       * A note is `promoted` only on a CONFIRMED success. */
      function hwLive(id) { return !!(st.hw && st.hw.live && st.hw.live[id]); }
      /* Begin a promotion. Returns {id,text} when it may proceed, or null when the note is gone,
       * already saved, or a promise is already in flight for it (the duplicate-submit guard). A note
       * whose prior attempt is merely uncertain MAY be retried manually (never automatically). */
      function hwBeginPromote(id, label) {
        try { if (root.localStorage.getItem(hwKey(st.caseId)) !== null) st.hw.notes = hwLoadNotes(st.caseId); } catch (e) { }
        var i = hwIndexById(id); if (i < 0) return null;
        var n = hwNotes()[i]; if (n.promoted || hwLive(id)) return null;
        if (n.attempt && (!root.confirm || !root.confirm('The earlier save may already be in this case. Check the case records first. Saving again may create a duplicate. Send another save request?'))) return null;
        var prior = n.attempt && (n.attempt.priorUnknown || { label: n.attempt.label, startedAt: n.attempt.startedAt || null,
          code: n.attempt.code || 'UNCONFIRMED', message: n.attempt.message || 'An earlier save has no confirmed outcome.' });
        var attempt = { id: hwAttemptId(), label: label, startedAt: new Date().toISOString(), uncertain: false };
        if (prior) attempt.priorUnknown = prior;
        if (!hwReplaceCurrent(id, { attempt: attempt })) return null;
        st.hw.live = hwCaseLive(st.caseId); st.hw.live[id] = attempt.id;
        st.actionError = null;
        return { id: id, text: n.text, attempt: attempt };
      }
      /* Settle by note id in the owning case. outcome: 'ok' | 'fail' | 'uncertain'. A note is marked
       * saved only on 'ok'; uncertainty survives a refused retry if an earlier admission is unknown. */
      function hwSettlePromote(caseId, id, attempt, outcome, label, r) {
        var live = hwCaseLive(caseId);
        if (live[id] === attempt.id) delete live[id];
        var patch;
        if (outcome === 'ok') patch = { promoted: label, attempt: null };
        else if (outcome === 'uncertain' || attempt.priorUnknown) {
          patch = { attempt: Object.assign({}, attempt, { uncertain: true,
            code: r && r.code || 'ACTION_OUTCOME_UNKNOWN',
            message: outcome === 'fail' ? 'This retry was refused, but an earlier save may already be in the case.'
              : (r && r.message || 'No confirmed response was received. The case may already have this record.') }) };
        } else patch = { attempt: null };
        var adopted = hwPatchNote(caseId, id, patch, attempt.id);
        if (st.caseId === caseId && st.view === 'workspace') {
          if (!adopted) { draw(); return; } /* obsolete attempt / deleted note: no error or refresh adoption */
          if (outcome === 'fail' && r) st.actionError = codeMsg(r);
          if (outcome === 'ok') refreshCase(); else draw();
        }
      }
      /* A resolved result with transport:true (no backend verdict — timeout, dropped connection or an
       * interrupted response body) is UNCERTAIN, never a failure and never a success. A rejected
       * promise is treated the same, defensively, though the hardened client resolves instead. */
      function hwOutcome(r) { return r && r.ok ? 'ok' : (!r || r.transport || r.code === 'ACTION_OUTCOME_UNKNOWN' || r.code === 'MODULE_UNAVAILABLE_PENDING_REQUEST' ? 'uncertain' : 'fail'); }
      function hwRunPromote(id, label, send) {
        var job = hwBeginPromote(id, label); if (!job) return; draw();
        var caseId = st.caseId;
        try {
          Promise.resolve(send(caseId, job.text)).then(
            function (r) { hwSettlePromote(caseId, id, job.attempt, hwOutcome(r), label, r); },
            function () { hwSettlePromote(caseId, id, job.attempt, 'uncertain', label, null); }
          );
        } catch (e) { hwSettlePromote(caseId, id, job.attempt, 'uncertain', label, null); }
      }
      function hwPromoteUnknown(id) { hwRunPromote(id, 'unknown', function (c, t) { return client.addUnknown(c, t); }); }
      function hwPromoteHyp(id) { hwRunPromote(id, 'hypothesis', function (c, t) { return client.upsertHypothesis(c, { title: String(t).slice(0, 256), status: 'OPEN' }); }); }
      /* F5: evidence promotion requires an EXPLICITLY SELECTED pending experiment (the notebook
       * renders a per-note select listing request IDs + instructions). SIMULATED captures can
       * never complete a physical measurement: they stay local research notes. The selected
       * request is revalidated against the case IMMEDIATELY before observe() — if it is no
       * longer a pending experiment of this case, the promotion is refused and the note stays
       * local; nothing is auto-retried, nothing is auto-completed. */
      function hwPromoteMeasurement(id) {
        var i = hwIndexById(id); if (i < 0) return;
        var n = hwNotes()[i]; if (n.promoted || hwLive(id)) return;
        if (n.simulated) {
          st.actionError = 'This is a SIMULATED capture. It cannot satisfy or complete a physical measurement request — it remains a local, clearly labeled research note.';
          return draw();
        }
        var selection = st.hw.experimentSelections && st.hw.experimentSelections[id];
        if (!selection || !selection.requestId || selection.caseId !== st.caseId || selection.visit !== st.caseVisit) {
          st.actionError = 'Select the pending experiment this measurement answers (the request ID and instruction are listed next to the note).'; return draw();
        }
        var requestId = selection.requestId, visit = st.caseVisit, owner = st.hw;
        var began = hwBeginPromote(id, 'evidence');
        if (!began) return;
        /* Bind the chosen request to the note so the receipt is inspectable. */
        hwReplaceCurrent(id, { requestId: requestId });
        draw();
        var attempt = began.attempt;
        var caseId = st.caseId;
        try {
          Promise.resolve(client.getRequests(caseId)).then(function (r) {
            /* Late case switch: a stale promotion must not write into another case. */
            if (st.view !== 'workspace' || st.caseId !== caseId || st.caseVisit !== visit || st.hw !== owner) { hwSettlePromote(caseId, id, attempt, 'fail', 'evidence', { ok: false, code: 'CASE_CHANGED', message: 'The case visit changed before the request could be revalidated. The note was not recorded.' }); return; }
            var list = r && r.ok && r.data ? (r.data.requests || r.data) : [];
            var exp = arr(list).filter(function (x) { return x && x.request_id === requestId && x.kind === 'EXPERIMENT' && String(x.status).toUpperCase() === 'PENDING'; })[0];
            if (!exp) {
              delete owner.experimentSelections[id];
              hwSettlePromote(caseId, id, attempt, 'fail', 'evidence', { ok: false, code: 'REQUEST_NO_LONGER_PENDING', message: 'The selected request (' + requestId + ') is no longer a pending experiment of this case. The note was NOT recorded; it stays local.' });
              return;
            }
            client.observe(caseId, requestId, began.text).then(function (or) {
              hwSettlePromote(caseId, id, attempt, hwOutcome(or), 'evidence', or);
            }, function () { hwSettlePromote(caseId, id, attempt, 'uncertain', 'evidence', null); });
          }, function () { hwSettlePromote(caseId, id, attempt, 'uncertain', 'evidence', null); });
        } catch (e) { hwSettlePromote(caseId, id, attempt, 'uncertain', 'evidence', null); }
      }
      /* Inspect existing case projections before a deliberate retry; inspection changes no truth. */
      function hwReviewAttempt(id) {
        var i = hwIndexById(id); if (i < 0) return;
        var a = hwNotes()[i].attempt; if (!a) return;
        var owner = st.hw, caseId = st.caseId;
        var review = { caseId: caseId, label: a.label, loading: true, error: null, records: [] };
        owner.review = review;
        st.workbench = false; st.tab = a.label === 'hypothesis' ? 'hypotheses' : a.label === 'evidence' ? 'evidence' : 'unknowns';
        /* Read the existing list endpoints, not the bounded analyst context packet. The owning
         * case visit and this exact inspection must still be current before adopting any result. */
        var read = a.label === 'hypothesis' ? client.getHypotheses(caseId) : a.label === 'evidence' ? client.listEvidence(caseId) : client.listUnknowns(caseId);
        function settle(r) {
          if (st.view !== 'workspace' || st.caseId !== caseId || st.hw !== owner || owner.review !== review) return;
          review.loading = false;
          var records = r && r.ok && r.data && (r.data.unknowns || r.data.evidence || r.data.hypotheses || r.data);
          if (!Array.isArray(records)) review.error = 'Case records could not be confirmed. Try checking them again.';
          else review.records = records;
          draw();
        }
        Promise.resolve(read).then(settle, function () { settle(null); }); draw();
      }
      function hwBusText() { return val('rh-bus-text') || (st.hw && st.hw.busDraft) || ''; }
      function hwBusExplain() {
        var cap = hwBusText(); if (!cap) { st.actionError = 'Paste the Bus Pirate capture first.'; return draw(); }
        /* The capture becomes the operator's question to the analyst — it genuinely reaches Scrappy
         * as text. No device command is sent. Trim to the ask limit with a visible marker. */
        var q = 'Operator-submitted Bus Pirate capture. Explain what it means (settings, voltages, bytes) and propose next steps:\n' + cap;
        if (q.length > 2000) q = q.slice(0, 1997) + '…';
        /* Keep the complete manual capture when the framed excerpt is refused or needs shortening. */
        st.hw.panel = 'analyst'; st.hw.busDraft = cap;
        doAsk(q, null);
      }
      function hwBusNote() {
        var cap = hwBusText(); if (!cap) { st.actionError = 'Paste the Bus Pirate capture first.'; return draw(); }
        st.hw.notes = hwNotes().concat([{ id: hwNewNoteId(), kind: 'measurement', text: 'Bus Pirate capture:\n' + cap, at: new Date().toISOString().slice(0, 19).replace('T', ' '), promoted: null }]);
        st.hw.busDraft = ''; st.hw.panel = 'notebook'; hwPersist(); draw();
      }
      function hwLogInstrument(id) {
        var t = (HW && HW.INSTRUMENTS.filter(function (x) { return x.id === id; })[0]) || { name: id };
        st.hw.panel = 'notebook'; st.hw.noteKind = 'measurement';
        st.hw.noteDraft = 'Reading from ' + t.name + ': ';
        draw();
      }
      function hwPhotos(files) {
        if (!files || !files.length) return;
        var list = Array.prototype.slice.call(files).filter(function (f) { return /^image\//.test(f.type); });
        list.forEach(function (f) {
          var url; try { url = root.URL.createObjectURL(f); } catch (e) { url = ''; }
          var p = { name: f.name, url: url, note: '', sha: null };
          st.hw.previews = arr(st.hw.previews).concat([p]);
          /* hash locally for an integrity reference; never uploaded */
          try {
            f.arrayBuffer().then(function (buf) {
              return root.crypto.subtle.digest('SHA-256', buf);
            }).then(function (d) {
              p.sha = Array.prototype.map.call(new Uint8Array(d), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
              if (st.workbench && st.hw && st.hw.panel === 'evidence') draw();
            }).catch(function () {});
          } catch (e) { /* no subtle crypto: leave sha null, label stays honest */ }
        });
        draw();
      }

      function codeMsg(r) {
        var base = client.codeText(r.code) || r.message || ('Error ' + r.code);
        return '[' + r.code + '] ' + base;
      }
      function val(id) { var el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; }

      /* ------- events ------- */
      /* keep the composer draft in sync so redraws (e.g. action polling) never drop typed text */
      function onInput(e) {
        if(CN&&e.target.id==='fs-case-filter'){var rows=st.home.map(function(c){return {kind:'case',id:c.investigation_id,title:((st.homeTargets||[]).find(function(t){return t.target_id===c.target_id;})||{}).display_name+' '+c.question};});var ids=new Set(CN.search(rows,e.target.value).map(function(r){return r.id;}));mountEl.querySelectorAll('.fs-case').forEach(function(c){c.hidden=!ids.has(c.dataset.arg);});return;}

        if (appDestroyed) return;
        if (e.target && e.target.id === 'rc-composer') st.composerDraft = e.target.value;
        /* keep New Case fields in state so back/forward navigation and the async target-list
         * redraw never drop what the operator typed or selected */
        if (st.view === 'new' && e.target) {
          if (e.target.hasAttribute && e.target.hasAttribute('data-hardware-field')) {
            st.newPending.hardware = st.newPending.hardware || {};
            st.newPending.hardware[e.target.getAttribute('data-hardware-field')] = e.target.value;
            st.newPending.registrationId = null;
          }
          if (e.target.id === 'rc-nc-question') st.newPending = Object.assign({}, st.newPending, { question: e.target.value });
          else if (e.target.id === 'rc-nc-goal') st.newPending = Object.assign({}, st.newPending, { goal: e.target.value });
          else if (e.target.classList && e.target.classList.contains('rc-tgt')) st.newPending = Object.assign({}, st.newPending, { target_id: e.target.value });
        }
        /* keep the notebook composer in state so a redraw never drops typed text */
        if (e.target && e.target.id === 'rh-note-text' && st.hw) st.hw.noteDraft = e.target.value;
        if (e.target && e.target.id === 'rh-note-kind' && st.hw) st.hw.noteKind = e.target.value;
        if (e.target && e.target.id === 'rh-bus-text' && st.hw) st.hw.busDraft = e.target.value;
        /* acknowledgment checkbox enables the entry button without a full redraw race */
        if (e.target && e.target.id === 'rh-ack-check') {
          st.hwAck = Object.assign({ back: 'new' }, st.hwAck, { ackChecked: e.target.checked });
          var go = document.getElementById('rh-ack-go'); if (go) go.disabled = !e.target.checked;
        }
      }
      function onWorkbenchChange(e) {
        if (appDestroyed) return;
        if (e.target && e.target.id === 'rh-photo-in') { hwPhotos(e.target.files); e.target.value = ''; }
        if (e.target && e.target.id === 'rh-note-kind' && st.hw) st.hw.noteKind = e.target.value;
        if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-experiment-note') && st.hw) {
          var noteId = e.target.getAttribute('data-experiment-note'), requestId = e.target.value;
          var available = arr(st.requests).some(function (r) { return r.request_id === requestId && r.kind === 'EXPERIMENT' && String(r.status).toUpperCase() === 'PENDING'; });
          st.hw.experimentSelections = st.hw.experimentSelections || Object.create(null);
          if (available && hwIndexById(noteId) >= 0 && st.view === 'workspace') {
            st.hw.experimentSelections[noteId] = { requestId: requestId, caseId: st.caseId, visit: st.caseVisit };
          } else delete st.hw.experimentSelections[noteId];
          return;
        }
        /* Instruments R1: route module-local inputs (artifact import, bundle import, note kind). */
        if (cleanroom && cleanroom.onChange(e)) return;
        if (instruments && instruments.onChange(e)) return;
      }
      function onTargetChange(e) {
        if (appDestroyed) return;
        /* radio inputs fire change (not input) in some engines */
        if (st.view === 'new' && e.target && e.target.classList && e.target.classList.contains('rc-tgt')) {
          st.newPending = Object.assign({}, st.newPending, { target_id: e.target.value });
        }
      }
      function onClick(e) {
        if (appDestroyed) return;
        var b = e.target.closest ? e.target.closest('[data-act]') : null;
        if (!b) return;
        var act = b.getAttribute('data-act'); var arg = b.getAttribute('data-arg');
        /* Instruments R1: module-owned actions are namespaced (cr-*, bp-*) and handled by their
         * controllers before any core action runs. */
        if (cleanroom && act.indexOf('cr-') === 0 && cleanroom.handle(act, arg, b)) return;
        if (instruments && act.indexOf('bp-') === 0 && instruments.handle(act, arg, b)) return;
        if (act === 'fs-talk' || act === 'fs-close') { st.fsDockOpen = act === 'fs-talk'; if (root.AINationFieldStation) root.AINationFieldStation.focusDock(mountEl, st.fsDockOpen); return; }
        if(act==='fs-mode'){st.fsMode=arg==='forensics'?'forensics':'operator';try{root.localStorage.setItem('ain-relab-fs-mode',st.fsMode);}catch(e){}draw();var selected=mountEl.querySelector('[data-act="fs-mode"][aria-pressed="true"]');if(selected)selected.focus({preventScroll:true});return;}
        if(act==='fs-overview')return backOverview();
        if (act === 'home') return loadHome();
        if (act === 'new-case') return loadNew();
        if (act === 'pick-target') return pickTarget(arg);
        if (act === 'pick-target-back') { st.view = 'target-select'; return draw(); }
        if (act === 'hw-ack-accept') {
          var toWb = st.hwAck && st.hwAck.back === 'workbench';
          st.hwAck = null;
          if (toWb) { st.workbench = true; if (!st.hw) hwInit(st.caseId); st.view = 'workspace'; return draw(); }
          st.newPending = Object.assign({}, st.newPending, { acked: true, ackChecked: true });
          return proceedToNewCase();
        }
        if (act === 'hw-ack-cancel') { st.hwAck = null; st.view = 'workspace'; st.workbench = false; return draw(); }
        /* A reopened case cannot enter the Hardware Workbench without the deliberate acknowledgment:
         * the backend stores no Hardware/Software category, so entry is always gated here. */
        if (act === 'hw-open') { if (HW) { st.hwAck = { back: 'workbench', ackChecked: false }; st.view = 'hw-ack'; } return draw(); }
        if (act === 'hw-classic') { st.workbench = false; return draw(); }
        if (act === 'hw-panel') { if (st.hw) st.hw.panel = arg; draw();if(['cleanroom','instruments','ghidra'].indexOf(arg)>=0)focusTool();return; }
        if (act === 'hw-note-add') return hwAddNote();
        if (act === 'hw-note-del') return hwDelNote(arg);
        if (act === 'hw-promote-unknown') return hwPromoteUnknown(arg);
        if (act === 'hw-promote-hyp') return hwPromoteHyp(arg);
        if (act === 'hw-promote-measurement') {
          /* F5: the destination experiment is selected explicitly in the notebook (request ID +
           * instruction shown); the note id alone is never enough. */
          return hwPromoteMeasurement(arg);
        }
        if (act === 'hw-review-attempt') return hwReviewAttempt(arg);
        if (act === 'hw-log-instrument') return hwLogInstrument(arg);
        if (act === 'hw-bus-explain') return hwBusExplain();
        if (act === 'hw-bus-note') return hwBusNote();
        if (act === 'scrappy-teach') { if (st.hw) { st.hw.teach = (arg === 'TECHNICAL' ? 'TECHNICAL' : 'BEGINNER'); try { root.localStorage.setItem('ain-relab-teach', st.hw.teach); } catch (e2) {} } return draw(); }
        if (act === 'scrappy-wink') { if (st.hw) st.hw.scrappyPlayful = !st.hw.scrappyPlayful; return draw(); }
        if (act === 'hw-annotate') { var ai = Number(arg); var el = document.getElementById('rh-ann-' + ai); if (st.hw && st.hw.previews[ai] && el) { st.hw.previews[ai].note = String(el.value || ''); } return draw(); }
        if (act === 'hw-zoom') { st.hwZoom = { i: Number(arg) }; return draw(); }
        if (act === 'hw-zoom-close') { if (e.target === b || b.classList.contains('rh-zoom-x') || b.classList.contains('rh-zoom-ov')) { st.hwZoom = null; return draw(); } }
        if (act === 'clean-room') { leavePreCase(); st.view = 'clean'; return draw(); }
        if (act === 'ask-scrappy') { if (scrappyCtl) scrappyCtl.open(); return; }
        if (act === 'focus-open') { var first = mountEl.querySelector('.rc-case'); if (first) first.click(); return; }
        if (act === 'ghidra-open') return openGhidra();
        if (act === 'open') return openCase(arg);
        if (act === 'create-case') return createCase();
        if (act === 'register-hardware') return registerHardware();
        if (act === 'tab') { st.tab = arg; draw();if(['cleanroom','instruments','ghidra'].indexOf(arg)>=0)focusTool();return; }
        if (act === 'ask') { var t = val('rc-composer'); return doAsk(t, null); }
        if (act === 'challenge') {
          var lastAnalyst = arr(st.conversation).filter(function (x) { return String(x.kind).toUpperCase() === 'ANALYST' && !(x.result && x.result.comparison); }).slice(-1)[0];
          if (!lastAnalyst) { st.composerError = 'Ask the primary analyst something first, then challenge it.'; st.tab = 'conversation'; return draw(); }
          st.tab = 'conversation';
          return doAsk('Challenge our current conclusion.', lastAnalyst.turn_id);
        }
        if (act === 'approve') return doApprove(arg);
        if (act === 'close-case') { var ccId = st.caseId, ccVisit = st.caseVisit;
          return client.closeCase(ccId).then(function (r) {
            if (st.caseId !== ccId || st.caseVisit !== ccVisit) return;   // STALE GUARD: a late close must not navigate the other case/visit home
            if (!r.ok) { st.composerError = codeMsg(r); draw(); } else loadHome();
          });
        }
        if (act === 'observe') return doObserve(arg, val('rc-obs'));
        if (act === 'cite') return doCite(String(arg).split(','));
        if (act === 'accept-hyp') { var h = JSON.parse(decodeURIComponent(arg)); return client.upsertHypothesis(st.caseId, h).then(refreshCase); }
        if (act === 'accept-unk') { var u = JSON.parse(decodeURIComponent(arg)); return client.addUnknown(st.caseId, u.question, u.evidence_refs).then(refreshCase); }
        if (act === 'close-insp') { if (e.target === b || b.classList.contains('rc-insp-x') || b.classList.contains('rc-insp-ov')) { st.inspector = null; st.inspToken += 1; return draw(); } }
        if (act === 'open-r0') { if (opts.onOpenR0) opts.onOpenR0(st.caseId, arg); else window.open('./re-lab.html?case=' + encodeURIComponent(st.caseId || '') + '#' + encodeURIComponent(arg), '_blank'); return; }
      }
      function onFieldKey(e) {
        if (!appDestroyed && e.key === 'Escape' && st.fsDockOpen && e.target.closest && e.target.closest('#fs-companion')) { st.fsDockOpen = false; root.AINationFieldStation.focusDock(mountEl, false); }
      }
      mountEl.addEventListener('keydown', onFieldKey);
      mountEl.addEventListener('input', onInput);
      mountEl.addEventListener('change', onWorkbenchChange);
      mountEl.addEventListener('change', onTargetChange);
      mountEl.addEventListener('click', onClick);

      /* Unified R0 lifetime boundary: destroy() ends this app instance. Visit/generation guards are
       * advanced so every in-flight continuation and poll is rejected; overlays and avatar
       * controllers are destroyed (timers cleared, object URLs revoked). Nothing is sent. */
      function destroyApp() {
        if (appDestroyed) return;
        appDestroyed = true;
        discardGhidra();
        mountEl.removeEventListener('keydown', onFieldKey);
        mountEl.removeEventListener('input', onInput);
        mountEl.removeEventListener('change', onWorkbenchChange);
        mountEl.removeEventListener('change', onTargetChange);
        mountEl.removeEventListener('click', onClick);
        st.caseVisit += 1; st.caseGen += 1; st.inspToken += 1; st.targetsSeq += 1;
        st.view = 'destroyed'; st.caseId = null; st.asking = false;
        try { if (scrappyCtl && typeof scrappyCtl.destroy === 'function') scrappyCtl.destroy(); } catch (e) { }
        try { if (unified) unified.destroy(); } catch (e) { }
        try { if (cleanroom) cleanroom.destroy(); } catch (e) { }
        try { if (instruments) instruments.destroy(); } catch (e) { }
        try { root.__RC_CLEANROOM_CTL = null; root.__RC_INSTRUMENTS_CTL = null; } catch (e) { }
        mountEl.innerHTML = '';
      }

      loadHome();
      return { _state: st, draw: draw, loadHome: loadHome, openCase: openCase, refreshCase: refreshCase,
        destroy: destroyApp, isDestroyed: function () { return appDestroyed; }, _unified: unified };
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
