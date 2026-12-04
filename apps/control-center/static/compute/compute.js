/* No URL-triggered actions, storage queue, retries, or automatic POST on open. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const labels = {enter: 'Enter Experiment Mode', restore: 'Restore AI Nation Mode', reconcile: 'Recovery · reconcile record only'};
  const consequences = {
    enter: "X1’s production Qwen will stop. Scrappy inference using x1-local will be unavailable. Other Control Center and RE Lab functions can remain available. Running jobs and reservations block this operation. Use separate scratch ports and directories for independent models.",
    restore: 'Scratch inference processes must be stopped first. Production Qwen will return under REINS authority. The original model and configuration will be verified. No scratch process will be killed automatically.',
    reconcile: 'This closes only the ACTIVE experiment record after the accepted reconciliation preflight proves the original worker is already READY. No worker is stopped or started. The original stop receipt and audit history are preserved.'
  };
  // Claude R1.1 presentation reference, adapted to stable R1 controls. No authority here.
  const panel = (() => {
  var esc = function (x) { return String(x == null ? '' : x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var human = function (c) { return String(c).replace(/_/g, ' '); };
  var MODES = ['NORMAL', 'EXPERIMENT', 'TRANSITIONING', 'DRIFT', 'UNKNOWN'];
  var EXPECTED = 'Qwen3-8B-Q4_K_M · x1-local';
  var LABEL = { enter: 'Enter Experiment Mode', restore: 'Restore AI NATION', reconcile: 'Reconcile record' };
  var BTN = { enter: 'ENTER EXPERIMENT MODE', restore: 'RESTORE AI NATION', reconcile: 'RECONCILE RECORD' };
  /* What the operator gets, in two lines. Full consequence text stays in the dialog verbatim. */
  var EFFECT = {
    enter: ['Stops production Qwen on X1. Scrappy x1-local becomes unavailable.', 'Other Control Center and RE Lab functions can remain available.'],
    restore: ['Returns the original Qwen under REINS authority and verifies it.', 'Stop your scratch inference first. Nothing is killed automatically.'],
    reconcile: ['Closes only the ACTIVE experiment record. Qwen is already READY.', 'No worker is stopped or started.']
  };
  var CONSEQUENCES = {
    enter: "X1’s production Qwen will stop. Scrappy inference using x1-local will be unavailable. Other Control Center and RE Lab functions can remain available. Running jobs and reservations block this operation. Use separate scratch ports and directories for independent models.",
    restore: 'Scratch inference processes must be stopped first. Production Qwen will return under REINS authority. The original model and configuration will be verified. No scratch process will be killed automatically.',
    reconcile: 'This closes only the ACTIVE experiment record after the accepted reconciliation preflight proves the original worker is already READY. No worker is stopped or started. The original stop receipt and audit history are preserved.'
  };
  var CONFIRM = { enter: 'CONFIRM LIVE PAUSE', restore: 'CONFIRM LIVE RESTORE', reconcile: 'CONFIRM RECORD-ONLY RECOVERY' };
  var STEPS = { enter: ['PREFLIGHT', 'STOPPING', 'STOPPED', 'COMPLETE'], restore: ['PREFLIGHT', 'RESTORING', 'VERIFYING', 'COMPLETE'], reconcile: ['PREFLIGHT', 'VERIFYING', 'COMPLETE'] };
  /* Blocker code -> plain words + which bay row it belongs to. Unmapped codes are still shown. */
  var BLOCK = {
    ASK_JOB_ACTIVE_OR_UNKNOWN: ['An Ask job is running, or the count could not be read', 'ask'],
    GHIDRA_ACTIVE_OR_UNKNOWN: ['Ghidra analysis is running, or could not be checked', 'ghidra'],
    RESERVATION_HELD: ['A compute reservation is held', 'res'], RESERVATION_UNCERTAIN: ['Reservation state is uncertain', 'res'], RESERVATION_UNKNOWN: ['Reservation state could not be read', 'res'],
    RESIDENCY_DEMAND_OR_UNKNOWN: ['A residency demand is present, or could not be checked', 'res'],
    ENGINE_BUSY_OR_UNKNOWN: ['The engine is busy, or its state could not be read', 'model'],
    SCRATCH_PRESENT_OR_UNVERIFIED: ['A scratch process is present, or its ownership is unverified', 'scratch'],
    PROFILE_MISMATCH: ['The production profile does not match', 'model'],
    SOURCE_PIN_MISMATCH: ['The running release does not match the pinned release', 'rel'], SOURCE_TREE_MISMATCH: ['The running release tree does not match the pin', 'rel'],
    CONTROL_CENTER_IDENTITY_MISMATCH: ['Control Center identity does not match the pin', 'rel'], CONTROL_CENTER_IDENTITY_UNREADABLE: ['Control Center identity could not be read', 'rel'],
    REINS_UNHEALTHY_OR_UNVERIFIED: ['REINS on X1 is unhealthy or unverified', 'reins'], DESIRED_AUTHORITY_UNAVAILABLE: ['REINS desired-state authority is unavailable', 'reins'],
    OBSERVATION_OR_AUTHORITY_UNAVAILABLE: ['Authoritative observations are unavailable', 'reins'], STATUS_UNAVAILABLE: ['Status could not be read', 'reins']
  };
  function blockText(c) { var b = BLOCK[c]; if (b) return b[0]; if (/_UNREADABLE$/.test(c)) return human(c.replace(/_UNREADABLE$/, '')).toLowerCase().replace(/^./, function (x) { return x.toUpperCase(); }) + ' could not be read'; return human(c); }
  function blockRow(c) { return (BLOCK[c] || [null, 'other'])[1]; }
  function lamp(kind, label) { return '<span class="lamp ' + kind + '" aria-hidden="true"></span>' + (label ? '<span class="sr">' + esc(label) + '</span>' : ''); }
  function primaryFor(s) {
    if (s.operation_blocks_dispatch) return null;
    var cp = s.can_preview || {};
    for (var a of ['reconcile', 'restore', 'enter']) if (cp[a] === true) return a;
    return null;
  }
  /* The action the operator would normally want in this mode, used only to say what is blocked. */
  function intendedFor(s, mode) { return mode === 'NORMAL' ? 'enter' : mode === 'EXPERIMENT' ? 'restore' : mode === 'DRIFT' && s.record === 'ACTIVE' ? 'reconcile' : null; }
  function gib(n) { return (n / 1073741824).toFixed(2); }
  function time(iso) { if (!iso) return null; var d = new Date(iso); return isNaN(d) ? null : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }); }

  function modeWindow(s, mode) {
    var op = s.operation, target = null;
    if (mode === 'TRANSITIONING') target = s.desired === 'RUNNING' ? 'NORMAL' : s.desired === 'STOPPED' ? 'EXPERIMENT' : null;
    var pos = function (name, cls) {
      var st = mode === name ? (name === 'NORMAL' ? 'on-sage' : 'on-cyan') : target === name ? 'pulse' : mode === 'DRIFT' ? 'ring-red' : mode === 'UNKNOWN' ? 'off-hatch' : 'off';
      return '<span class="pos ' + st + '">' + lamp(st) + esc(name) + '</span>';
    };
    var line = {
      NORMAL: 'Production Qwen is ready under REINS.',
      EXPERIMENT: 'Production Qwen is deliberately stopped. X1 is released for scratch inference.',
      TRANSITIONING: 'REINS reports a worker transition' + (target ? ' toward ' + target : '') + '.',
      DRIFT: s.record === 'ACTIVE' && s.engine === 'READY' ? 'The experiment record says EXPERIMENT, but REINS reports Qwen READY.' : 'The experiment record and production observations do not agree.',
      UNKNOWN: 'Current compute state cannot be verified. Nothing is presented as current.'
    }[mode];
    return '<div class="window m-' + mode.toLowerCase() + '" role="group" aria-label="Observed mode ' + mode + '">' +
      '<span class="silk">OBSERVED MODE</span><div id="mode" class="mword">' + esc(mode) + '</div><p id="mode-description" class="mline">' + esc(line) + '</p>' +
      '<div class="positions">' + pos('NORMAL') + '<span class="track" aria-hidden="true"></span>' + pos('EXPERIMENT') + '</div></div>';
  }

  function row(k, v, cls, flag) { return '<div class="r' + (flag ? ' flag' : '') + '"><span class="k">' + esc(k) + '</span><span class="v ' + (cls || '') + '">' + v + '</span>' + (flag ? '<span class="why">' + esc(flag) + '</span>' : '') + '</div>'; }
  function bays(s, mode) {
    var un = mode === 'UNKNOWN' && !s.schema;
    var b = {}; (s.blockers || []).forEach(function (c) { (b[blockRow(c)] = b[blockRow(c)] || []).push(c); });
    var blocks = function (key) { return b[key] ? 'BLOCKS OPERATIONS · ' + b[key].join(' · ') : null; };
    var U = '<span class="u">UNKNOWN</span>';
    var port = function (v, up, down) { return v === true ? up : v === false ? down : U; };
    /* MODEL */
    var mstate, mlamp;
    if (un) { mstate = U; mlamp = 'off-hatch'; }
    else if (s.available === true) { mstate = 'READY · verified REINS worker'; mlamp = 'on-sage'; }
    else if (mode === 'EXPERIMENT' && s.engine === 'STOPPED') { mstate = 'STOPPED by Experiment Mode'; mlamp = 'on-cyan'; }
    else if (['STARTING', 'LOADING', 'STOPPING'].indexOf(s.engine) >= 0) { mstate = esc(s.engine) + ' · not yet verified'; mlamp = 'pulse'; }
    else { mstate = 'NOT VERIFIED · engine ' + esc(s.engine || 'UNKNOWN'); mlamp = 'ring-red'; }
    var model = '<section id="bay-model" class="bay"><h3>' + lamp(mlamp) + 'PRODUCTION MODEL</h3><div class="cart"><b>' + esc(EXPECTED) + '</b><span>REINS-managed · expected identity</span></div>' +
      row('State', mstate, '', blocks('model')) +
      row('Loaded model', un ? U : s.model === 'x1-8b' ? 'x1-8b' : s.model === 'NONE' ? 'none' : s.model === 'OTHER' ? '<span class="bad">OTHER · not the production model</span>' : U) +
      row('Port 8082', un ? U : port(s.port_8082, 'listening', 'down')) +
      row('Profile', un ? U : s.profile_verified === true ? '✓ 4096 ctx · 1 slot · b11160' : '<span class="bad">UNVERIFIED</span>') + '</section>';
    /* RESOURCES */
    var g = s.gpu || {}, gpu;
    if (g.readable === true && Number.isFinite(g.dedicated) && Number.isFinite(g.shared)) gpu = '<b>' + gib(g.dedicated + g.shared) + ' GiB</b> used by the Qwen worker<br><span class="faint">' + gib(g.dedicated) + ' dedicated + ' + gib(g.shared) + ' shared</span>';
    else gpu = '<b>Not measured</b><br><span class="faint">' + (s.worker && s.worker.pid ? 'The worker reading was unavailable.' : 'Only the REINS worker is measured. A stopped Qwen does not mean the GPU is free.') + '</span>';
    var res = '<section id="bay-resources" class="bay"><h3>' + lamp(g.readable ? 'on-sage' : 'off') + 'RESOURCES</h3>' +
      '<div class="gpu"><span class="k">GPU memory</span><span class="v">' + gpu + '</span></div>' +
      row('Scratch port 8083', un ? U : port(s.port_8083, '<span class="warn">IN USE</span>', 'free'), '', s.port_8083 === true ? 'BLOCKS RESTORE' : null) +
      row('Scratch ownership', un ? U : s.scratch === 'CLEAR' ? 'clear' : '<span class="warn">present or unverified</span>', '', blocks('scratch')) + '</section>';
    /* WORKLOAD */
    var n = function (v) { return v === 0 ? '0' : v == null ? U : '<span class="warn">' + esc(v) + ' running</span>'; };
    var work = '<section id="bay-work" class="bay"><h3>' + lamp((s.blockers || []).length ? 'ring-red' : un ? 'off-hatch' : 'on-sage') + 'RESERVATIONS &amp; WORK</h3>' +
      row('Reservation', un ? U : s.reservation === 'CLEAR' ? 'clear' : '<span class="warn">' + esc(s.reservation || 'UNKNOWN') + '</span>', '', blocks('res')) +
      row('Ask jobs', un ? U : n(s.active_ask_jobs), '', blocks('ask')) +
      row('Ghidra analysis', un ? U : n(s.ghidra_processes), '', blocks('ghidra')) +
      row('REINS on X1', s.reins === 'HEALTHY' ? 'healthy' : U, '', blocks('reins')) +
      (b.rel ? row('Release identity', '<span class="bad">verification refused</span>', '', blocks('rel')) : '') +
      (b.other ? b.other.map(function (c) { return row('Other check', esc(blockText(c)), '', 'BLOCKS OPERATIONS · ' + c); }).join('') : '') + '</section>';
    return '<div class="bays">' + model + res + work + '</div>';
  }


    return {modeWindow,bays,primaryFor,intendedFor,blockText,blockRow,BTN,EFFECT,STEPS,LABEL,esc};
  })();

  let snapshot = null, preview = null, busy = false, reading = false, deadline = 0;
  const text = (id, value) => { $(id).textContent = value; };
  const display = v => v === null || v === undefined ? 'UNKNOWN' : String(v);
  const port = v => v === true ? 'LISTENING' : v === false ? 'DOWN' : 'UNKNOWN';
  const human = code => String(code).replaceAll('_', ' ');
  function notice(message) { text('notice', message); $('notice').hidden = !message; }
  async function api(path, body) {
    const options = {cache:'no-store', credentials:'same-origin'};
    if (body) Object.assign(options, {method:'POST', headers:{'Content-Type':'application/json','X-X1-Compute':'1'}, body:JSON.stringify(body)});
    const res = await fetch('/api/compute/x1/' + path, options);
    const result = await res.json();
    if (!res.ok) {
      const d = result.detail;
      // Never echo raw validation inputs, unknown upstream errors, or response HTML.
      const code = typeof d === 'object' && d && !Array.isArray(d) ? d.code : typeof d === 'string' ? d : 'REQUEST REFUSED';
      throw new Error(typeof code === 'string' && /^[A-Z_ ]{1,100}$/.test(code) ? human(code) : 'REQUEST REFUSED');
    }
    return result;
  }
  function buttons() {
    for (const a of ['enter','restore','reconcile']) $(a).disabled = busy || !snapshot?.can_preview?.[a];
    $('check').disabled = reading || busy;
    if ($('confirmation').open && Date.now() >= deadline && document.activeElement === $('confirm-action')) $('cancel').focus({preventScroll:true});
    $('confirm-action').disabled = busy || !preview || !preview.dispatch_enabled || Date.now() >= deadline;
    paintAction();paintCountdown();
  }
  function render(s) {
    snapshot = s;
    const mode = ['NORMAL','EXPERIMENT','TRANSITIONING','DRIFT','UNKNOWN'].includes(s.mode) ? s.mode : 'UNKNOWN';
    text('mode', mode); $('mode').closest('section').dataset.mode = mode;
    const headlines = {NORMAL:'X1 NORMAL MODE — QWEN READY',EXPERIMENT:'X1 EXPERIMENT MODE ACTIVE',TRANSITIONING:'REINS reports a worker transition.',DRIFT:'The experiment record and production observations do not agree.',UNKNOWN:'Current compute state cannot be verified.'};
    text('headline', headlines[mode]);
    text('checked', s.observed_at ? 'Observed ' + new Date(s.observed_at).toLocaleTimeString() : 'Observation unavailable');
    const g = s.gpu, w = s.worker || {};
    const facts = [
      ['Expected production identity','Qwen3-8B-Q4_K_M · x1-local'],['Actual model',display(s.model)],['REINS health',display(s.reins)],['Desired engine',display(s.desired)],
      ['Actual engine',display(s.engine)],['Active worker',w.pid ? 'PID '+w.pid+' / REINS '+display(w.reins_pid)+(s.identity_verified ? '' : ' · UNVERIFIED') : 'No verified worker'],['Production availability',s.available === true ? 'AVAILABLE' : s.available === false ? 'UNAVAILABLE' : 'UNKNOWN'],['Production port 8082',port(s.port_8082)],
      ['Profile verification',s.profile_verified === true ? '4096 context · 1 slot · b11160' : 'UNVERIFIED'],['Reservation',display(s.reservation)],['Experiment record',display(s.record)],['Scratch port 8083',port(s.port_8083)],
      ['Scratch ownership',human(display(s.scratch))],['GPU memory',g?.readable ? ((g.dedicated+g.shared)/1073741824).toFixed(2)+' GiB (dedicated + shared)' : 'Not available'],['Unfinished Ask jobs',display(s.active_ask_jobs)],['Ghidra processes',display(s.ghidra_processes)]
    ];
    facts.push(['Schema',display(s.schema)],['Observed at',display(s.observed_at)],['Desired-state generation',display(s.generation)],
      ['Worker PID',display(w.pid)],['Worker parent PID',display(w.parent)],['REINS PID',display(w.reins_pid)],
      ['Identity verified',display(s.identity_verified)],['Profile verified',display(s.profile_verified)],['Genuine record',display(s.genuine_record)],
      ['Record reconciled',display(s.record_reconciled)],['NODE_RESERVED retained',display(s.node_reserved_observed)],
      ['GPU dedicated bytes',display(g?.dedicated)],['GPU shared bytes',display(g?.shared)],['Operation gate held',display(s.operation_blocks_dispatch)],
      ['can_preview',JSON.stringify(s.can_preview || {})],['Raw blocker codes',(s.blockers || []).join(' · ') || 'none'],
      ['Port ownership','Not supplied by the accepted status response'],['Current release identity','Not supplied by /status; checked by the signed server identity contract'],
      ['Expected release identity','Not supplied by /status; checked by the signed server identity contract']);
    if (s.node_reserved_observed) facts.push(['Retained restore evidence','NODE_RESERVED · refusal, not a success receipt']);
    $('facts').replaceChildren(...facts.map(([k,v]) => { const d=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=v;d.append(dt,dd);return d; }));
    text('authority', s.dispatch_enabled ? 'Fixed R0.1 actions enabled' : 'Lifecycle dispatch disabled');
    text('blockers', s.blockers?.length ? 'Refusal checks: '+s.blockers.map(human).join(' · ') : '');
    $('recovery').hidden = !s.can_preview?.reconcile;
    $('work-banner').hidden = s.synthetic !== true;
    const op = s.operation;
    text('phase', op?.phase || 'NONE');
    text('operation-text', op ? labels[op.action]+' · '+op.id+(op.record_only ? ' · Record-only operation' : '') : 'No operation has been submitted.');
    $('audit').replaceChildren(...(op?.audit || []).map(e => { const li=document.createElement('li');li.textContent=e.phase+' · '+human(e.code);return li; }));
    if (op && ['UNKNOWN','FAILED'].includes(op.phase)) notice('Last operation '+op.phase+'. '+human(op.result?.code || 'DISPATCH_UNCONFIRMED')+'. Check current observations. No automatic retry will run.');
    else notice('');
    paintStatus(s);
    buttons();
  }

  const modeOf = s => ['NORMAL','EXPERIMENT','TRANSITIONING','DRIFT','UNKNOWN'].includes(s?.mode) ? s.mode : 'UNKNOWN';
  function paintAction() {
    if (!snapshot) return;
    const s=snapshot, mode=modeOf(s), primary=panel.primaryFor(s), op=s.operation;
    const guard=$('action-guard'), placeholder=$('primary-placeholder');
    const focused=document.activeElement;
    // Move the original buttons, never replace them or install another dispatch handler.
    for (const action of ['enter','restore','reconcile']) {
      const button=$(action), target=action===primary ? guard : $('other-actions');
      if (button.parentElement!==target) target.append(button);
    }
    if (focused && $('other-actions').contains(focused) && !$('technical').open) $('check').focus({preventScroll:true});
    guard.className='guard'; placeholder.hidden=!!primary;
    let effect='', extra='', label='', appearance='g-lock';
    if (primary) {
      const button=$(primary);
      button.replaceChildren(document.createTextNode(panel.BTN[primary]));
      const small=document.createElement('small'); small.textContent='Opens a read-only preflight first'; button.append(small);
      [effect,extra]=panel.EFFECT[primary];
      if ($('confirmation').open && preview) {
        label='AWAITING CONFIRMATION · '+remainingLabel(); appearance='g-wait';
      } else if (busy) { label='RUNNING PREFLIGHT…'; appearance='g-wait'; }
      // The same disabled button stays mounted throughout preflight / confirmation.
      if (label) { button.textContent=label;guard.classList.add(appearance); }
    } else {
      const intended=panel.intendedFor(s,mode);
      label='⊘ '+(intended ? panel.BTN[intended]+' · BLOCKED' : 'NO OPERATION AVAILABLE');
      effect='The server did not offer an operation for this state.';
      extra='Check status again. Refusals cannot be overridden from this page.';
      if (s.operation_blocks_dispatch) {
        effect='Operation gate held. Other operations stay locked until it settles.';
        if (op && ['PREFLIGHT','STOPPING','STOPPED','RESTORING','VERIFYING'].includes(op.phase)) {
          label=op.phase+' · '+(panel.LABEL[op.action] || display(op.action));appearance='g-run';
          extra='One confirmed operation is running. Progress comes from authoritative observations.';
        }
      }
      if (op?.phase==='UNKNOWN') {
        label='⊘ OUTCOME UNKNOWN';appearance='g-unk';
        effect='Outcome unknown. '+(s.operation_blocks_dispatch ? 'Operation gate held.' : 'Operation gate not reported held.')+' No automatic retry.';
        extra='External operator review must confirm the script exited and verify REINS and record state.';
      } else if (mode==='UNKNOWN') effect='Authoritative state is unavailable. No operation is available.';
      else if (mode==='TRANSITIONING' && !s.operation_blocks_dispatch) effect='REINS reports '+display(s.engine)+'. No operation is offered during this transition.';
      text('primary-placeholder',label);guard.classList.add(appearance);
    }
    text('action-effect',effect);text('action-extra',extra);
    const codes=s.blockers || [];
    $('blockers').replaceChildren(...codes.map(code=>{
      const li=document.createElement('li'),raw=document.createElement('code');
      li.append(document.createTextNode(panel.blockText(code)+' '));raw.textContent=code;li.append(raw);return li;
    }));
    $('blockers').hidden=!codes.length;
    $('dispatch-notice').hidden=s.dispatch_enabled!==false;
  }
  function remainingLabel() {
    const seconds=Math.max(0,Math.ceil((deadline-Date.now())/1000));
    return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  }
  function paintCountdown() {
    if (!$('confirmation').open || !preview) return;
    const expired=Date.now()>=deadline;
    text('expiry-text',expired ? 'Expired · 0:00' : 'Expires in '+remainingLabel());
    const remaining=Math.max(0,Math.min(120,(deadline-Date.now())/1000));
    $('expiry-bar').style.width=(remaining/120*100)+'%';
    $('expiry').classList.toggle('gone',expired);
    $('expiry').setAttribute('aria-label',expired ? 'Preflight expired' : 'Preflight '+remainingLabel()+' remaining');
    const lock=expired ? 'Preflight expired. Cancel, then select the action again to run a fresh preflight.' : !preview.dispatch_enabled ? 'WORK / deployment gate: lifecycle dispatch is disabled.' : '';
    text('confirmation-lock',lock);$('confirmation-lock').hidden=!lock;
    $('confirm-guard').classList.toggle('g-lock',$('confirm-action').disabled);
    $('confirmation').classList.toggle('rec',preview.action==='reconcile');
    text('confirmation-kind',preview.action==='reconcile'?'SEPARATE OPERATOR CONFIRMATION · RECORD-ONLY':'SEPARATE OPERATOR CONFIRMATION · LIVE X1');
    const s=preview.snapshot || {};
    const checks=[['REINS on X1',s.reins==='HEALTHY',s.reins],['Reservation clear',s.reservation==='CLEAR',s.reservation],
      ['No Ask jobs',s.active_ask_jobs===0,s.active_ask_jobs],['No Ghidra analysis',s.ghidra_processes===0,s.ghidra_processes],
      ['Scratch ownership clear',s.scratch==='CLEAR',s.scratch],['Production profile verified',s.profile_verified===true,s.profile_verified]];
    if(preview.action==='reconcile') checks.push(['Original worker verified READY',s.identity_verified===true && s.available===true && s.engine==='READY',s.engine]);
    $('checked-conditions').replaceChildren(...checks.map(([label,ok,value])=>{
      const li=document.createElement('li');li.className=ok?'ok':'no';
      li.textContent=(ok?'✓ ':'⊘ ')+label+' · '+display(value);return li;
    }));
  }
  function paintStatus(s) {
    const mode=modeOf(s), headline=$('headline').textContent;
    $('panel').dataset.mode=mode;
    $('mode-window').innerHTML=panel.modeWindow(s,mode);
    const h=document.createElement('p');h.id='headline';h.className='sr';h.textContent=headline;$('mode-window').append(h);
    $('bays').innerHTML=panel.bays(s,mode);
    $('reins-lamp').className='lamp '+(s.reins==='HEALTHY'?'on-sage':'off-hatch');
    text('reins-label','REINS '+display(s.reins));
    $('dispatch-lamp').className='lamp '+(s.dispatch_enabled===true?'on-cyan':'off');
    text('dispatch-label','DISPATCH '+(s.dispatch_enabled===true?'ENABLED':s.dispatch_enabled===false?'DISABLED':'UNKNOWN'));
    $('retained-evidence').hidden=s.node_reserved_observed!==true;
    const op=s.operation, phase=op?.phase;
    const verified=phase==='COMPLETE' && op.result?.code==='VERIFIED';
    $('phase').className='ob '+(verified?'ok':phase==='FAILED'?'fail':phase==='UNKNOWN'?'unk':op?'run':'');
    text('verified-result',verified?'✓ VERIFIED'+(op.record_only?' · RECORD-ONLY':''):'');
    text('operation-label',op ? panel.LABEL[op.action] || display(op.action) : 'No operation has been recorded.');
    const steps=panel.STEPS[op?.action] || [], audited=op?.audit || [];
    const terminal=phase==='FAILED' || phase==='UNKNOWN';
    $('operation-steps').replaceChildren(...(!op || terminal ? [] : steps.map(step=>{
      const li=document.createElement('li');li.textContent=step;
      // A checkmark requires an audited step (or the server's verified final receipt).
      li.className=verified || audited.some(e=>e.phase===step) && phase!==step?'done':phase===step?'now':'';
      return li;
    })));
    const last=audited.filter(e=>!['FAILED','UNKNOWN'].includes(e.phase)).at(-1);
    text('operation-evidence',terminal ? (last?'Last audited step: '+last.phase+' · '+display(last.code)+'. ':'')+'Outcome: '+display(op.result?.code)+'. No automatic retry.' : '');
    paintAction();
  }

  async function refresh() {
    if (reading) return;
    reading=true;buttons();
    try { render(await api('status')); }
    catch { render({mode:'UNKNOWN',can_preview:{},blockers:['STATUS_UNAVAILABLE']});notice('Status unavailable. Previous observations are no longer presented as current. No operation was submitted.'); }
    finally { reading=false;buttons(); }
  }
  async function prepare(action) {
    if (busy || !snapshot?.can_preview?.[action]) return;
    busy=true;preview=null;notice('PREFLIGHT · Reading current state and running the accepted read-only checks.');buttons();
    try {
      preview=await api('preflight',{action}); deadline=Date.now()+preview.expires_in_seconds*1000;
      text('confirmation-title',labels[action]);text('preflight-result','PREFLIGHT PASSED · '+(action==='reconcile' ? 'Record reconciliation is applicable. No record was changed.' : 'No lifecycle change has been made.'));
      text('consequences',consequences[action]);text('confirmation-authority',preview.dispatch_enabled ? 'This confirmation authorizes exactly one '+(action==='reconcile' ? 'record-only reconciliation.' : 'live '+(action==='enter'?'pause.':'restore.')) : 'WORK / deployment gate: lifecycle dispatch is disabled.');
      text('confirm-action',action==='reconcile'?'CONFIRM RECORD-ONLY RECOVERY':action==='enter'?'CONFIRM LIVE PAUSE':'CONFIRM LIVE RESTORE');
      // Record-only recovery keeps its retained refusal / stop evidence readable.
      // The drawer is closed on load; only this deliberate recovery preview opens it.
      if(action==='reconcile') $('technical').open=true;
      notice('');$('confirmation').showModal();
    } catch(e) { preview=null;notice(e.message+'. No action was submitted.'); }
    finally { busy=false;buttons(); }
  }
  async function commit() {
    if (busy || !preview || !preview.dispatch_enabled || Date.now()>=deadline) return;
    busy=true;const p=preview;preview=null;buttons();
    $('confirmation').close();notice('Submitting one confirmed operation. Waiting for observed progress.');
    try { await api('confirm',{confirmation:p.confirmation,confirmed:true});notice('Operation recorded. Progress and success depend on authoritative observations.'); }
    catch(e) { notice(e.message+'. Dispatch may be unconfirmed. Check status; this page will not resubmit.'); }
    finally { busy=false;await refresh();buttons(); }
  }
  $('check').addEventListener('click',refresh);
  for(const a of ['enter','restore','reconcile']) $(a).addEventListener('click',()=>prepare(a));
  $('confirm-action').addEventListener('click',commit);
  $('cancel').addEventListener('click',()=>{$('confirmation').close();preview=null;buttons();});
  $('confirmation').addEventListener('cancel',()=>{preview=null;buttons();});
  setInterval(()=>{buttons();if(!document.hidden&&!busy&&!$('confirmation').open)refresh();},15000);
  // Presentation tick only: reads the existing deadline; never fetches or renews a preview.
  setInterval(()=>{if($('confirmation').open)buttons();},1000);
  refresh();
})();
