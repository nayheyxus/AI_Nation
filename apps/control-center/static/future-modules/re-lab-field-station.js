/* Field Station R1. Presentation only: no transport, storage, approval or avatar state authority.
 * Original synthetic SVG adapted from Claude’s approved re-lab-workbench.html; no mock data imported. */
(function(root){
 "use strict";
 function esc(x){return String(x==null?"":x).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;", "'":"&#39;"}[c];});}
 function arr(x){return Array.isArray(x)?x:[];}
var ST = {
  normal:   {word:"Ready",            accent:"#6fb2d8",   means:"Attentive & available"},
  thinking: {word:"Thinking…",        accent:"#6fb2d8",   means:"A real request is pending"},
  speaking: {word:"Explaining",       accent:"#6fb2d8",   means:"Delivering an actual answer"},
  confused: {word:"Outcome uncertain",accent:"#e2a547",  means:"Error or unknown outcome"},
  success:  {word:"Complete",         accent:"#8fbf9f",   means:"A confirmed completion"},
  playful:  {word:"Having fun",       accent:"#b39ddb", means:"A brief idle moment"}
};
function portrait(state, size, label){
  var s = ST[state]?state:"normal", a = ST[s].accent;
  // per-state feature fragments
  var ears = s==="success"||s==="playful"
    ? '<path d="M44 40 q-6 -16 4 -22 q10 4 8 20" fill="#26282b"/><path d="M114 40 q6 -16 -4 -22 q-10 4 -8 20" fill="#26282b"/>'
    : s==="confused"
    ? '<path d="M46 44 q-8 -10 0 -20 q10 3 10 18" fill="#26282b"/><path d="M112 44 q8 -10 0 -20 q-10 3 -10 18" fill="#26282b"/>'
    : '<path d="M46 42 q-7 -14 2 -22 q11 3 10 20" fill="#26282b"/><path d="M112 42 q7 -14 -2 -22 q-11 3 -10 20" fill="#26282b"/>';
  var brow = s==="confused" ? '<path d="M52 64 l20 6 M108 64 l-20 6" stroke="#121314" stroke-width="3.2" stroke-linecap="round" fill="none"/>'
    : s==="thinking" ? '<path d="M52 62 l20 -4" stroke="#121314" stroke-width="3.2" stroke-linecap="round" fill="none"/>'
    : s==="success"||s==="playful" ? '<path d="M50 60 q12 -5 22 1 M88 60 q12 -6 22 -1" stroke="#121314" stroke-width="2.6" stroke-linecap="round" fill="none"/>'
    : '';
  // left eye natural; right eye is the cyber-eye (accent). playful winks the left.
  var leye = s==="playful" ? '<path d="M58 74 q7 -6 14 0" stroke="#121314" stroke-width="3.4" stroke-linecap="round" fill="none"/>'
    : s==="success" ? '<path d="M58 76 q7 -7 14 0" stroke="#121314" stroke-width="3.4" stroke-linecap="round" fill="none"/>'
    : s==="thinking" ? '<circle cx="65" cy="75" r="4.4" fill="#121314"/>'
    : '<circle cx="65" cy="75" r="5" fill="#121314"/><circle cx="66.6" cy="73.4" r="1.4" fill="#fff"/>';
  var reyeR = s==="thinking"?5.2:(s==="success"?6:5.4);
  var cyeye = '<circle class="cyeye" cx="95" cy="75" r="'+(reyeR+3)+'" fill="'+a+'" opacity="0.28"/>'+
              '<circle cx="95" cy="75" r="'+reyeR+'" fill="none" stroke="'+a+'" stroke-width="2.2"/>'+
              '<circle cx="95" cy="75" r="'+(reyeR-2.4)+'" fill="'+a+'"/>'+
              (s==="confused"?'<path d="M90 70 l10 10 M100 70 l-10 10" stroke="'+a+'" stroke-width="1.6"/>':'<circle cx="96.4" cy="73.2" r="1.3" fill="#fff"/>');
  var snout = '<ellipse cx="80" cy="92" rx="12" ry="9" fill="#d9d5cc"/><ellipse cx="80" cy="88" rx="5" ry="3.4" fill="#141314"/>';
  var mouth = s==="success" ? '<path d="M68 100 q12 12 24 0 q-12 5 -24 0z" fill="#141314"/><path d="M72 101 q8 3 16 0" stroke="#d9d5cc" stroke-width="1.4" fill="none"/>'
    : s==="speaking" ? '<path d="M72 100 q8 10 16 0 q-8 3 -16 0z" fill="#141314"/>'
    : s==="playful" ? '<path d="M70 99 q10 9 20 0" stroke="#141314" stroke-width="2.6" fill="none"/><path d="M80 103 q4 6 9 2 z" fill="'+'#e0645a'+'"/>'
    : s==="confused" ? '<path d="M72 103 q8 -3 16 0" stroke="#141314" stroke-width="2.6" stroke-linecap="round" fill="none"/>'
    : '<path d="M72 101 q8 5 16 0" stroke="#141314" stroke-width="2.6" stroke-linecap="round" fill="none"/>';
  var fx = s==="thinking" ? '<g fill="'+a+'"><circle cx="120" cy="52" r="2.6" opacity=".9"/><circle cx="128" cy="44" r="2" opacity=".6"/><circle cx="134" cy="38" r="1.5" opacity=".35"/></g>'
    : s==="confused" ? '<text x="120" y="50" font-family="var(--eng)" font-size="20" fill="'+a+'" font-weight="700">?</text>'
    : s==="success" ? '<g stroke="'+a+'" stroke-width="2" stroke-linecap="round"><path d="M122 46 l0 -8M118 50 l-6 -5M126 50 l6 -5"/></g>'
    : s==="playful" ? '<text x="118" y="48" font-size="15">✶</text>' : '';
  return '<svg class="rsa-svg fs-rpg" width="'+(Number(size)||148)+'" height="'+(Number(size)||148)+'" viewBox="0 0 160 160" role="img" focusable="false" aria-label="Scrappy the Cyber-Badger — '+esc(label||ST[s].word)+'">'+
    '<rect x="4" y="4" width="152" height="152" rx="10" fill="'+a+'" opacity=".05"/>'+
    '<g class="body">'+
      ears+
      // head
      '<path d="M40 86 q0 -44 40 -44 q40 0 40 44 q0 38 -40 38 q-40 0 -40 -38z" fill="#2b2d31"/>'+
      // white badger stripes
      '<path d="M74 44 q6 -3 12 0 l-3 40 q-3 3 -6 0z" fill="#ece9e1"/>'+
      '<path d="M50 52 q8 20 16 30 q-14 -2 -22 -14 q2 -10 6 -16z" fill="#ece9e1"/>'+
      '<path d="M110 52 q-8 20 -16 30 q14 -2 22 -14 q-2 -10 -6 -16z" fill="#ece9e1"/>'+
      brow+leye+cyeye+snout+mouth+
      // tactical vest hint w/ "RE" plate
      '<path d="M52 120 q28 14 56 0 l-4 26 q-24 10 -48 0z" fill="#202327" stroke="#34373c" stroke-width="1.5"/>'+
      '<rect x="66" y="126" width="28" height="13" rx="2" fill="#15181b" stroke="'+a+'" stroke-width="1" opacity=".9"/>'+
      '<text x="80" y="136" text-anchor="middle" font-family="var(--eng)" font-weight="700" font-size="9" fill="'+a+'" letter-spacing="1">RE</text>'+
    '</g>'+ fx +
  '</svg>';
}


  function kind(t) { return t && t.artifact_type === 'physical-hardware' ? 'Hardware' : t && t.artifact_type ? 'Software / artifact' : 'Target type unavailable'; }
  function icon(t) {
    return '<span class="fs-thumb" aria-hidden="true"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4">' +
      (t && t.artifact_type === 'physical-hardware' ? '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3"/>' : '<path d="M12 2l9 5v10l-9 5-9-5V7zM12 7v10M8 10l8 4"/>') + '</svg></span>';
  }
  function chip(text, cls) { return '<span class="fs-chip '+(cls||'')+'">'+esc(text)+'</span>'; }
  function targetDetail(t) {
    if (!t) return '';
    var d=t.hardware_descriptor;
    if (t.artifact_type==='physical-hardware') return '<span class="fs-target-detail">'+
      chip('OPERATOR-REPORTED · UNVERIFIED','unknown')+'<span>Model: '+esc(d&&d.model||'UNKNOWN')+' · Board: '+esc(d&&d.board_revision||'UNKNOWN')+'</span>'+
      '<span>Chipset: '+esc(d&&d.chipset||'UNVERIFIED')+' · Firmware: '+esc(d&&d.firmware||'UNKNOWN')+'</span>'+
      '<span>UART voltage: '+esc(d&&d.uart_voltage||'UNKNOWN')+' · Pinout: '+esc(d&&d.uart_pinout||'UNKNOWN')+'</span>'+
      '<span>Descriptor only · physical identity is not verified</span></span>';
    return '<span class="fs-target-detail">'+chip(t.artifact_type||'Type unavailable', /fixture/i.test(t.artifact_type||'')?'fixture':'')+'</span>';
  }
  function caseCard(c, targets) {
    var t=arr(targets).filter(function(t){return t.target_id===c.target_id;})[0];
    return '<button class="rc-case fs-case '+(t&&t.artifact_type==='physical-hardware'?'hardware':'software')+'" data-act="open" data-arg="'+esc(c.investigation_id)+'">'+
      '<span class="fs-case-top">'+icon(t)+'<span><span class="fs-eyebrow">'+esc(kind(t))+'</span><span class="rc-cname">'+humanName('case',c.investigation_id)+'</span><span class="fs-original-title">'+esc(t&&t.display_name||c.question||c.investigation_id)+'</span></span></span>'+
      '<span class="fs-case-question">'+esc(c.question||'Question not recorded')+'</span><span class="rc-csum">Goal: '+esc(c.goal||'Not recorded')+'</span>'+
      '<span class="rc-cmeta"><span>'+esc(c.investigation_id)+'</span><span>target · '+esc(c.target_id||'not reported')+'</span></span>'+
      '<span class="fs-case-foot">'+chip(c.state||'State not reported')+'<span>'+esc(c.updated_at||'Activity time not reported')+'</span></span>'+
      '<span class="fs-card-resume">Resume investigation →</span><span class="rc-faint">Evidence / unknown counts available inside the case</span></button>';
  }
  function panel(name,body,meta,cls) { return '<section class="fs-panel '+(cls||'')+'" data-fs-panel="'+name.toLowerCase().replace(/ /g,'-')+'"><div class="fs-panel-head"><h2>'+name+'</h2><span>'+esc(meta||'')+'</span></div>'+body+'</section>'; }
  function empty(text) {return '<p class="fs-empty">'+esc(text)+'</p>';}
  function record(text,label,cls) {return '<div class="fs-record">'+chip(label,cls)+'<p>'+esc(text)+'</p></div>';}
  function overview(st,R,withoutHeader) {
    var p=st.context&&st.context.packet||{},t=p.target||{},summary=arr(st.home).filter(function(c){return c.investigation_id===st.caseId;})[0]||{};
    var ev=arr(p.evidence),unknown=arr(p.unknowns).filter(function(u){return ['OPEN','CONTRADICTED'].indexOf(String(u.status||'OPEN').toUpperCase())>=0;});
    var proven=ev.filter(function(e){return ['OBSERVED','DERIVED'].indexOf(String(e.state||e.truth_class||'UNKNOWN').toUpperCase())>=0;});
    var req=arr(st.requests).filter(function(r){return r.kind==='EXPERIMENT'||r.kind==='ACTION';});
    var header='<header class="fs-case-head">'+icon(t)+'<div>'+chip(kind(t))+'<h1>'+esc(t.display_name||p.question||st.caseId)+'</h1><div class="fs-mono">case · '+esc(st.caseId)+'<br>target · '+esc(t.target_id||summary.target_id||'not reported')+'</div>'+targetDetail(t)+'</div></header>';
    var now=record(p.goal||summary.goal||p.question||'Current investigation context has not been reported.',p.goal||summary.goal?'OPERATOR GOAL · RECORDED':'CASE QUESTION · RECORDED')+
      '<p class="rc-faint">State: '+esc(p.state||'not reported')+' · Phase: '+esc(p.phase||'not reported')+'</p>';
    var provenBody=proven.length?'<p class="rc-faint">Case evidence support; DERIVED is not direct observation. Provider and limitations remain attached.</p>'+proven.slice(0,3).map(function(e){return R.evidenceCard(e,false);}).join(''):empty(Array.isArray(p.evidence)?'No observed or derived evidence in this case packet.':'Evidence has not been reported.');
    var unks=unknown.length?unknown.slice(0,4).map(function(u){return record(u.question,String(u.status||'OPEN')+' · QUESTION, NOT A FINDING','unknown');}).join(''):empty(Array.isArray(p.unknowns)?'No open unknowns in this case packet.':'Unknown ledger has not been reported.');
    var evBody=ev.length?ev.slice(0,3).map(function(e){return R.evidenceCard(e,false);}).join('')+'<button class="rc-btn" data-act="tab" data-arg="evidence">Open case evidence →</button>':empty(Array.isArray(p.evidence)?'No evidence in this case packet.':'Evidence has not been reported.');
    var experiments=req.length?req.slice(0,4).map(function(r){
      var status=String(r.status||'UNKNOWN').toUpperCase();
      var label=status==='PENDING'?'PROPOSED · NOT PERFORMED':status==='COMPLETE'?(r.evidence_id?'RESULT RECORDED · HUMAN-REPORTED':'COMPLETION REPORTED · SEE RECEIPT'):status==='RUNNING'?'RUNNING · NOT A COMPLETION':status;
      return '<div class="fs-record">'+chip(label,status==='PENDING'?'unknown':'')+'<p>'+esc(r.instruction||r.proposal&&r.proposal.capability||r.kind)+'</p><span class="fs-mono">'+esc(r.request_id)+'</span>'+
        (r.approved_at?'<span class="rc-faint">Approval recorded: '+esc(r.approved_at)+' · '+esc(r.approved_by||'approver not reported')+'</span>':'<span class="rc-faint">Approval not reported in this record</span>')+
        (r.evidence_id?'<button class="rc-cite" data-act="cite" data-arg="'+esc(r.evidence_id)+'">Evidence · '+esc(r.evidence_id)+'</button>':'')+'</div>';
    }).join(''):empty('No action or experiment records in this loaded view. No experiment is implied.');
    var next=[];
    if(p.goal||summary.goal)next.push(record(p.goal||summary.goal,'OPERATOR GOAL · RECORDED'));
    arr(st.hypotheses).filter(function(h){return h.next_test;}).slice(0,3).forEach(function(h){next.push(record(h.next_test,'CASE HYPOTHESIS · AUTHOR NOT REPORTED','hypothesis'));});
    var last=arr(st.conversation).filter(function(x){return x.kind==='ANALYST'&&x.result;}).slice(-1)[0];
    if(last&&last.result.human_request)next.push(record(last.result.human_request.instruction,'AI-SUGGESTED · NOT PERFORMED','suggestion'));
    return (withoutHeader?'':header)+'<div class="fs-grid">'+panel('NOW',now,'Current case context','fs-now')+
      panel('PROVEN',provenBody,Array.isArray(p.evidence)?proven.length+' in packet':'Unavailable')+
      panel('UNKNOWNS',unks,Array.isArray(p.unknowns)?unknown.length+' open in packet':'Unavailable')+
      panel('EVIDENCE',evBody,Array.isArray(p.evidence)?ev.length+' in packet':'Unavailable')+
      panel('EXPERIMENTS',experiments,'Recorded request state')+
      panel('NEXT STEPS',next.join('')||empty('No structured next step has been recorded. Ask Scrappy for a suggestion; it will remain a suggestion.'),'Guidance, not execution','fs-next')+'</div>';
  }

  function humanName(kind,id) {var C=root.AINationCodenameUI;return C?C.renderName(C.get(kind,id)):esc(id);}
  function nameControls(kind,id){return root.AINationCodenameUI?root.AINationCodenameUI.controls(kind,id):'';}
  function requestLabel(r){var status=String(r.status||'UNKNOWN').toUpperCase();return status==='PENDING'?'PROPOSED · NOT PERFORMED':status==='RUNNING'?'RUNNING · NOT A COMPLETION':status==='COMPLETE'?(r.evidence_id?'RESULT RECORDED · HUMAN-REPORTED':'COMPLETION REPORTED · SEE RECEIPT'):status;}
  function identityHeader(st,R){
    var p=st.context&&st.context.packet||{},t=p.target||{},summary=arr(st.home).find(function(c){return c.investigation_id===st.caseId;})||{},mode=st.fsMode||'operator';
    var phases=['ORIENT','TRACE','DECOMPILE','DATA_FLOW','COMPARE','DOCUMENT'];
    return '<header class="fs-identity fs-case-head"><div class="fs-id-top"><div><div class="fs-eyebrow">'+esc(kind(t))+' · '+esc(p.state||'STATE NOT REPORTED')+'</div><h1>'+humanName('case',st.caseId)+'</h1><p class="fs-original-title">'+esc(t.display_name||p.question||st.caseId)+'</p>'+(t.display_name&&p.question?'<p class="fs-case-question">'+esc(p.question)+'</p>':'')+'</div><div class="fs-mode" role="group" aria-label="Case presentation">'+['operator','forensics'].map(function(m){return '<button class="rc-btn sm" data-act="fs-mode" data-arg="'+m+'" aria-pressed="'+(m===mode)+'">'+(m==='operator'?'Operator View':'Full Forensics')+'</button>';}).join('')+'</div></div>'+
      '<div class="fs-identifiers"><span>case <code>'+esc(st.caseId)+'</code> '+nameControls('case',st.caseId)+'</span><span>target '+humanName('target',t.target_id||summary.target_id||'')+' <code>'+esc(t.target_id||summary.target_id||'not reported')+'</code></span></div>'+
      '<div class="fs-phase-line" aria-label="Current phase">'+phases.map(function(ph,i){return '<span'+(ph===p.phase?' aria-current="step"':'')+'>'+((ph===p.phase?i+1+' ':'')+ph.replace(/_/g,' '))+'</span>';}).join('<i aria-hidden="true">›</i>')+(phases.indexOf(p.phase)<0?'<span>'+esc(p.phase||'PHASE NOT REPORTED')+'</span>':'')+'</div>'+
      '<p class="fs-goal">'+chip('OPERATOR GOAL · '+(p.goal||summary.goal?'RECORDED':'NOT REPORTED'))+' '+esc(p.goal||summary.goal||'No goal recorded.')+'</p>'+
      '<div class="fs-id-details">'+(mode==='forensics'?'<div class="fs-forensic-target">Target details · operator-reported, unverified'+targetDetail(t)+'</div>':'<details><summary>Target details · operator-reported, unverified</summary>'+targetDetail(t)+'</details>')+'<details><summary>Case actions</summary><button class="rc-btn" data-act="close-case">Complete case</button></details></div></header>';
  }
  function toolStrip(st,tool){var title={cleanroom:'Cleanroom',ghidra:'Ghidra analysis',instruments:'Instruments'}[tool]||tool;return '<section class="fs-tool-strip'+(tool==='cleanroom'?' rc-local':'')+'"><button class="rc-btn ghost" data-act="fs-overview">← Back to Overview</button><div class="fs-mode" role="group" aria-label="Case presentation">'+['operator','forensics'].map(function(m){return '<button class="rc-btn sm" data-act="fs-mode" data-arg="'+m+'" aria-pressed="'+(m===st.fsMode)+'">'+(m==='operator'?'Operator View':'Full Forensics')+'</button>';}).join('')+'</div><h2 tabindex="-1" id="fs-tool-heading">'+esc(title)+'</h2><span>'+humanName('case',st.caseId)+' <code>'+esc(st.caseId)+'</code></span><span class="fs-chip '+(tool==='cleanroom'?'rc-local':tool==='instruments'?'fixture':'')+'">'+(tool==='cleanroom'?'⌂ LOCAL TO THIS BROWSER':tool==='instruments'?'SIMULATED UNTIL PHYSICAL ACCEPTANCE':'WORK ADAPTER')+'</span></section>';}
  function safetyStrip(st){return '<div class="fs-safety">'+arr(st.requests).filter(function(r){return ['PENDING','RUNNING','FAILED','UNKNOWN','CANCELLING'].indexOf(String(r.status).toUpperCase())>=0;}).map(function(r){return '<div>'+chip(requestLabel(r),'unknown')+' <code>'+esc(r.request_id)+'</code> · '+esc(r.instruction||r.proposal&&r.proposal.capability||r.kind)+'</div>';}).join('')+'</div>';}
  function nextCard(st,R,sit,p){
    var req=arr(st.requests),primary=req.find(function(r){return String(r.status).toUpperCase()==='RUNNING';})||req.find(function(r){return r.kind==='EXPERIMENT'&&String(r.status).toUpperCase()==='PENDING';})||req.find(function(r){return r.kind==='ACTION'&&String(r.status).toUpperCase()==='PENDING';});
    var also=req.filter(function(r){return r!==primary&&['PENDING','RUNNING'].indexOf(String(r.status).toUpperCase())>=0;}).map(function(r){return '<div class="fs-also-row">'+chip(requestLabel(r),'unknown')+'<span>'+esc(r.instruction||r.proposal&&r.proposal.instruction||r.proposal&&r.proposal.capability||r.kind)+'</span><code>'+esc(r.request_id)+'</code></div>';});
    var last=arr(st.conversation).filter(function(t){return t.kind==='ANALYST'&&t.result;}).slice(-1)[0];
    if(last&&last.result.human_request)also.push(record(last.result.human_request.instruction,'AI-SUGGESTED · NOT PERFORMED','suggestion'));
    arr(st.hypotheses).filter(function(h){return h.next_test;}).slice(0,3).forEach(function(h){also.push(record(h.next_test,'CASE HYPOTHESIS · AUTHOR NOT REPORTED','hypothesis'));});
    var errors=req.filter(function(r){return ['FAILED','UNKNOWN','CANCELLING'].indexOf(String(r.status).toUpperCase())>=0;}).map(function(r){return '<div class="fs-condition" role="status">'+chip(requestLabel(r),'unknown')+' '+esc(r.request_id)+' · '+esc(r.error||r.instruction||r.proposal&&r.proposal.capability||r.kind)+'</div>';}).join('');
    return panel('WHAT TO DO NEXT',errors+(st.requestsUnavailable?empty('Next action UNKNOWN — request list unavailable.'):st.loadingConversation&&!req.length?empty('Loading accepted requests; the next action is not yet reported.'):R.renderPrimary(st,sit,p))+(primary&&String(primary.status).toUpperCase()==='RUNNING'?'<p class="rc-faint">Running is not a completion. Wait for its result before requesting another action.</p>':'')+(st.actionError?'<p role="alert">'+esc(st.actionError)+'</p>':'')+(also.length?'<div class="fs-also">'+also.join('')+'</div>':'')+'<button class="rc-btn ghost sm" data-act="challenge">Ask a second analyst to challenge</button>','From recorded requests','fs-next-card');
  }
  function knowCard(st,R){var p=st.context&&st.context.packet||{},ev=arr(p.evidence),unknown=arr(p.unknowns).filter(function(u){return ['OPEN','CONTRADICTED'].indexOf(String(u.status||'OPEN').toUpperCase())>=0;});
    var supported=ev.filter(function(e){return ['OBSERVED','DERIVED'].indexOf(String(e.state||e.truth_class||'UNKNOWN').toUpperCase())>=0;}),inferred=ev.filter(function(e){return String(e.state||e.truth_class).toUpperCase()==='INFERRED';});
    var body='<p class="fs-know-counts">'+(Array.isArray(p.evidence)?supported.length+' supported · '+inferred.length+' inferred, not promoted':'Evidence not reported by the case API')+' · '+(Array.isArray(p.unknowns)?unknown.length+' open questions':'Unknowns not reported by the case API')+'</p>';
    body+=supported.length?supported.slice(0,2).map(function(e){return R.evidenceCard(e,false);}).join(''):empty(Array.isArray(p.evidence)?'No observed or derived evidence recorded yet.':'Evidence not reported.');
    body+=unknown.length?unknown.slice(0,2).map(function(u){return record(u.question,String(u.status||'OPEN')+' · QUESTION, NOT A FINDING','unknown');}).join(''):empty(Array.isArray(p.unknowns)?'No open questions recorded.':'Unknown ledger not reported.');
    return panel('WHAT WE KNOW',body+'<div class="fs-row"><button class="rc-btn sm" data-act="tab" data-arg="evidence">Open evidence ('+ev.length+')</button><button class="rc-btn sm" data-act="tab" data-arg="unknowns">Unknowns ('+unknown.length+')</button></div>','Case evidence only','fs-know');
  }
  function activityList(st){var req=arr(st.requests).filter(function(r){return r.kind==='EXPERIMENT'||r.kind==='ACTION';}).slice().sort(function(a,b){return String(b.updated_at||b.created_at||b.approved_at||'').localeCompare(String(a.updated_at||a.created_at||a.approved_at||''));});return panel('RECENT ACTIVITY',req.length?req.slice(0,4).map(function(r){return '<div class="fs-activity-row"><div>'+humanName(r.kind==='EXPERIMENT'?'experiment':'job',r.request_id)+' · '+esc(r.instruction||r.proposal&&r.proposal.capability||r.kind)+'</div>'+chip(requestLabel(r),r.status==='PENDING'?'unknown':'')+'<code>'+esc(r.request_id)+'</code><small>'+(r.approved_at?'Approval recorded: '+esc(r.approved_at)+' · '+esc(r.approved_by||'approver not reported'):'Approval not reported in this record')+'</small></div>';}).join('')+'<button class="rc-btn sm" data-act="fs-mode" data-arg="forensics">All requests in Full Forensics</button>':empty(st.requestsUnavailable?'Request history unavailable.':st.loadingConversation?'Loading request history.':'No action or experiment records in this loaded view.'),req.length+' requests');}
  function operatorOverview(st,R,sit,p){return '<div class="fs-operator">'+nextCard(st,R,sit,p)+knowCard(st,R)+activityList(st)+'</div>';}

  function companion(st,R) {
    if(!root.AINationScrappy)return '<aside class="fs-companion"><p>Scrappy presentation unavailable.</p></aside>';
    return '<aside id="fs-companion" class="fs-companion'+(st.fsDockOpen?' fs-open':'')+'" aria-label="Scrappy companion">'+
      '<div class="fs-dock-label"><span>CASE CHAT · YOUR RESEARCH COMPANION</span><button class="rc-btn fs-close" data-act="fs-close">Back to case</button></div>'+
      '<div class="fs-chat-context">About '+humanName('case',st.caseId)+'<p>Uses the case packet and what you type. Native Ghidra sessions are separate.</p>'+R.renderResidency(st.residency)+'</div>'+root.AINationScrappy.renderAnalystPanel(st,R)+'</aside>'+
      '<button class="fs-talk" data-act="fs-talk" aria-controls="fs-companion" aria-expanded="'+!!st.fsDockOpen+'">◉ Talk to Scrappy</button>';
  }
  function focusDock(mount,open) {
    var dock=mount.querySelector('#fs-companion'),trigger=mount.querySelector('.fs-talk');
    if(!dock)return;
    dock.classList.toggle('fs-open',open);
    if(trigger)trigger.setAttribute('aria-expanded',String(open));
    var el=open?dock.querySelector('#rc-composer'):trigger;
    if(el)el.focus({preventScroll:true});
  }
  var API={portrait:portrait,STATES:Object.keys(ST),kind:kind,icon:icon,targetDetail:targetDetail,caseCard:caseCard,overview:overview,forensicsPanels:function(st,R){return overview(st,R,true);},identityHeader:identityHeader,toolStrip:toolStrip,safetyStrip:safetyStrip,operatorOverview:operatorOverview,humanName:humanName,companion:companion,focusDock:focusDock};
  if(typeof module!=='undefined'&&module.exports)module.exports=API;
  root.AINationFieldStation=API;
})(typeof window!=='undefined'?window:globalThis);
