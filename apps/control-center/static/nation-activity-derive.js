/* CONTROL CENTER DOCTOR / ENGINEER ACTIVITY R0 — pure derivation.
   Inputs: AI_NATION_ACTIVITY_R0 and AI_NATION_MODEL_PROVENANCE_R0 (read-only
   projections). No DOM, no fetch, no timers. Unknown or malformed data never
   becomes healthy; unknown finding codes are shown as faults, not hidden. */
(function (root) {
  'use strict';
  const ACTIVITY = 'AI_NATION_ACTIVITY_R0';
  const PROVENANCE = 'AI_NATION_MODEL_PROVENANCE_R0';
  const DEPTHS = ['FAST', 'DEEP', 'SUPERBRAIN'];
  const STAGES = ['research', 'planning', 'implementation', 'testing', 'iterating', 'sealed', 'review'];
  const STAGE_LABEL = {research: 'Research', planning: 'Planning', implementation: 'Implementation',
    testing: 'Testing', iterating: 'Iterating', sealed: 'Sealed', review: 'Review'};

  /* Three buckets, never flattened. Evidence gaps are facts Doctor could not
     establish; expected states are operator policy or an unengaged plane. */
  const GAP = new Set(['EVIDENCE_INVALID', 'WORKER_EVIDENCE_INCOMPLETE', 'INFERENCE_UNVERIFIED',
    'ENGINE_HTTP_UNAVAILABLE', 'READY_WITHOUT_PROCESS_IDENTITY', 'TO_STALE', 'TO_UNAVAILABLE',
    'WORKER_HEALTHY_TO_UNVERIFIED', 'RA1_UNREACHABLE', 'RA1_UNCERTAIN']);
  const EXPECTED = new Set(['RUNTIME_READY_POLICY_MANUAL', 'TO_ABSENT']);
  const CLASS = {
    fault: {glyph: '!', word: 'FAULT', plural: 'Faults', hint: 'Something is wrong'},
    gap: {glyph: '?', word: 'EVIDENCE GAP', plural: 'Evidence gaps', hint: 'A fact Doctor could not confirm'},
    expected: {glyph: '–', word: 'EXPECTED', plural: 'Expected / manual', hint: 'Operator policy or an unengaged plane'},
  };
  const SEVERITY_RANK = {HIGH: 0, WARNING: 1, INFO: 2};
  const OVERALL = {ATTENTION: 'Needs attention', CHECK: 'A closer look would help',
    LIMITED: 'Some answers are still missing', CLEAR: 'No anomaly in the evidence', UNKNOWN: 'Health unknown'};

  const str = v => (typeof v === 'string' ? v : '');
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const num = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

  function validateActivity(a) {
    if (!isObj(a) || a.schema !== ACTIVITY || a.read_only !== true || a.apply !== false ||
        a.mutation_authority !== false || !['FIXTURE', 'RECORDED', 'LIVE'].includes(a.source) ||
        !isObj(a.routing_policy)) {
      throw new Error('Invalid activity projection');
    }
    if (a.doctor !== null && (!isObj(a.doctor) || !Array.isArray(a.doctor.findings))) throw new Error('Invalid Doctor section');
    if (a.engineer !== null && !isObj(a.engineer)) throw new Error('Invalid Engineer section');
    return a;
  }

  function validateProvenance(p) {
    if (!isObj(p) || p.schema !== PROVENANCE || p.read_only !== true || p.apply !== false ||
        !Array.isArray(p.recent_engineer_calls)) {
      throw new Error('Invalid provenance projection');
    }
    if (p.recent_doctor_calls !== undefined && !Array.isArray(p.recent_doctor_calls)) throw new Error('Invalid Doctor calls');
    return p;
  }

  function classifyFinding(f, ctx = {}) {
    const code = str(f && f.code);
    if (code === 'SUPERBRAIN_MIND_MISSING') {
      // A missing mind is only a fault when an operator-held session expects it.
      return ctx.held_session === true ? 'fault' : 'expected';
    }
    if (code === 'ENGINE_MISSING') {
      return /desired_intent=STOPPED\b/.test(str(f.observed_fact)) ? 'expected' : 'fault';
    }
    if (GAP.has(code)) return 'gap';
    if (EXPECTED.has(code)) return 'expected';
    return 'fault';
  }

  function doctorView(activity) {
    const d = activity.doctor;
    if (!d) return {available: false};
    const ctx = isObj(d.superbrain) ? d.superbrain : {};
    const rows = d.findings.filter(isObj).map(f => ({...f, cls: classifyFinding(f, ctx)}))
      .sort((a, b) => (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3) ||
        str(a.owner).localeCompare(str(b.owner)) || str(a.code).localeCompare(str(b.code)));
    const groups = {fault: [], gap: [], expected: []};
    for (const r of rows) groups[r.cls].push(r);
    const lead = groups.fault[0] || groups.gap[0] || null;
    const nodes = Array.isArray(d.nodes) ? d.nodes.filter(isObj) : [];
    const healthy = nodes.filter(n => n.worker_healthy === true && n.evidence_complete === true).length;
    let status = 'unknown';
    if (groups.fault.length) status = groups.fault.some(f => f.severity === 'HIGH') ? 'bad' : 'warn';
    else if (groups.gap.length) status = 'gap';
    else if ((d.severity === 'CLEAR' || d.severity === 'LIMITED') && nodes.length) status = 'ok';
    const r = isObj(d.rehearsal) ? d.rehearsal : null;
    let rehearsal = {state: 'none', text: 'No repair rehearsal on record', candidate: 'No recovery candidate'};
    if (r) {
      const passed = r.simulation_only === true && r.forward_verified === true && r.rollback_verified === true;
      rehearsal = {
        state: passed ? 'passed' : 'failed',
        text: `${passed ? 'Rehearsal passed' : 'Rehearsal failed'} · ${str(r.kind) || 'unknown playbook'} on ${str(r.node_id) || '?'}` +
          ` · simulation only${r.rollback_verified === true ? ' · rollback verified' : ''}`,
        candidate: `${str(r.status) || 'NO_CANDIDATE'} · independent review ${r.independent_review || 'not started'} · HUMAN GO ${str(r.human_go).toLowerCase() || 'pending'}`,
        synthetic: r.known_good_kind === 'synthetic_reviewed_fixture',
        live: r.live_repair_performed === true,
        finding: str(r.finding_code),
      };
    }
    return {
      available: true, status, overall: OVERALL[d.severity] || OVERALL.UNKNOWN, severity: str(d.severity) || 'UNKNOWN',
      confidence: str(d.confidence) || 'unknown', observed_at: str(d.observed_at),
      checkup: isObj(d.checkup) ? d.checkup : null,
      nodes: nodes.length, healthy, groups,
      lead: lead && {code: str(lead.code), owner: str(lead.owner), cls: lead.cls,
        text: str(lead.inferred_diagnosis) || str(lead.observed_fact),
        next: str(lead.suggested_operator_action), missing: Array.isArray(lead.missing_unverified) ? lead.missing_unverified : []},
      depth: DEPTHS.includes(d.requested_depth) ? d.requested_depth : null,
      rehearsal,
    };
  }

  function isProvenanceRecent(e) {
    return isObj(e) && (e.execution === 'recent' || e.stage === 'UNKNOWN');
  }

  function engineerView(activity) {
    const e = activity.engineer;
    if (!e) return {available: false};
    if (isProvenanceRecent(e)) {
      const candidateId = e.candidate_id == null || e.candidate_id === '' ? null : str(e.candidate_id);
      return {
        available: true,
        presentation: 'recent',
        status: 'recent',
        statusText: 'Recent Engineer activity · stage unknown',
        case_id: str(e.case_id),
        depth: DEPTHS.includes(e.requested_depth) ? e.requested_depth : (str(e.requested_depth) || null),
        model: str(e.selected_model) || null,
        provider: str(e.provider) || null,
        call_count: num(e.call_count),
        elapsed: num(e.elapsed_seconds),
        last_call_status: str(e.last_call_status) || null,
        last_activity_at: str(e.last_activity_at) || null,
        candidate_id: candidateId,
        stage: null,
        track: [],
      };
    }
    const iter = num(e.iteration_count) ?? 0;
    const max = num(e.max_iterations);
    const stage = STAGES.includes(e.stage) ? e.stage : null;
    const failed = e.status === 'FAILED_ITERATION_LIMIT' || e.status === 'FAILED';
    const done = e.status === 'READY_FOR_INDEPENDENT_REVIEW';
    const rv = isObj(e.review) ? e.review : {};
    const landed = done && rv.human_go === 'COMPLETE';
    const idx = stage ? STAGES.indexOf(stage) : -1;
    const track = STAGES.map((s, i) => {
      let state = 'todo';
      if (i < idx) state = 'done';
      else if (i === idx) state = failed ? 'stopped' : (done && s === 'sealed') || landed ? 'done' : 'current';
      return {key: s, label: STAGE_LABEL[s], state};
    });
    const t = isObj(e.tests) ? e.tests : {};
    let tests;
    if (!t.ran) tests = {state: done || failed ? 'none' : 'running', text: done || failed ? 'No targeted test result' : 'Targeted tests not finished'};
    else if (t.all_passed === true) tests = {state: 'pass', text: `PASS · ${t.passed}/${t.total} targeted test runs`};
    else tests = {state: 'fail', text: `FAIL · ${t.passed}/${t.total} targeted test runs passed`};
    const acc = isObj(e.acceptance) ? e.acceptance : {};
    const c = isObj(e.candidate) ? e.candidate : {};
    let candidate;
    if (c.sealed === true) candidate = {state: 'pass', text: 'Candidate sealed', sha: str(c.patch_sha256)};
    else if (failed) candidate = {state: 'fail', text: e.status === 'FAILED' ? 'No candidate · case failed' : 'No candidate · iteration limit reached'};
    else candidate = {state: 'running', text: c.built === true ? 'Candidate built · not sealed' : 'No candidate yet'};
    const review = rv.independent_review == null ? (done ? 'Awaiting independent review' : 'Not reached') :
      `Independent review ${String(rv.independent_review).toLowerCase().replace('_', ' ')}`;
    const go = rv.human_go === 'COMPLETE' ? 'complete' : rv.human_go === 'PENDING' ? 'pending' : 'not reached';
    let statusText = STAGE_LABEL[stage] ? `${STAGE_LABEL[stage]} in progress` : 'Unknown stage';
    if (failed) statusText = e.status === 'FAILED' ? `Stopped during ${(STAGE_LABEL[stage] || 'unknown stage').toLowerCase()} · failed` : `Stopped · iteration limit (${iter}${max ? ` of ${max}` : ''})`;
    else if (done && stage === 'sealed') statusText = 'Sealed · ready for independent review';
    else if (stage === 'review') statusText = landed ? 'Reviewed · HUMAN GO complete' : 'In independent review';
    return {
      available: true, case_id: str(e.case_id), goal: str(e.goal), origin: str(e.origin), stage, track,
      status: failed ? 'bad' : done ? 'ok' : 'active', statusText, rawStatus: str(e.status),
      iteration: iter ? `${iter}${max ? ` of ${max}` : ''}` : '0',
      lastFailure: str(e.last_failure),
      tests, acceptance: acc.met === true ? 'met' : acc.met === false ? 'not met' : 'unknown',
      candidate, review, go, depth: str(e.requested_depth) || null, model: str(e.selected_model) || null,
      elapsed: num(e.elapsed_seconds),
    };
  }

  function routingView(activity) {
    const p = activity.routing_policy || {};
    const held = activity.doctor && isObj(activity.doctor.superbrain) ? activity.doctor.superbrain.held_session : null;
    return DEPTHS.map(depth => {
      const row = isObj(p[depth]) ? p[depth] : {};
      if (depth === 'SUPERBRAIN') {
        return {depth, model: 'operator-authorized only', note: held === true ? 'session held by operator' : 'not engaged · never automatic', manual: true};
      }
      return {depth, model: str(row.model) || 'unassigned', note: depth === 'FAST' ? 'short, structured work' : 'implementation work', manual: false};
    });
  }

  function duration(s) {
    if (s == null) return 'time unknown';
    if (s < 90) {
      const r = Math.round(s);
      return `${r} second${r === 1 ? '' : 's'}`;
    }
    const m = Math.floor(s / 60), r = Math.round(s - m * 60);
    return `${m} min${r ? ` ${r} s` : ''}`;
  }

  function callRows(provenance, activity) {
    const policy = activity.routing_policy || {};
    const all = [...(provenance.recent_doctor_calls || []), ...provenance.recent_engineer_calls]
      .filter(isObj)
      .sort((a, b) => str(b.started_at).localeCompare(str(a.started_at)));
    return all.map(c => {
      const depth = DEPTHS.includes(c.requested_depth) ? c.requested_depth : null;
      const model = str(c.returned_model) || str(c.requested_model) || 'model unknown';
      const expected = depth && isObj(policy[depth]) ? policy[depth].model : null;
      const notes = [];
      if (!depth) notes.push('depth not recorded');
      if (c.returned_model && c.requested_model && c.returned_model !== c.requested_model) notes.push(`requested ${c.requested_model}`);
      if (expected && c.returned_model && c.returned_model !== expected) notes.push(`policy expects ${expected}`);
      if (depth === 'SUPERBRAIN') notes.push('operator-authorized');
      return {actor: c.actor === 'Doctor' ? 'Doctor' : 'Engineer', case_id: str(c.case_id), depth, model,
        ok: c.status === 'success', error: str(c.error), elapsed: num(c.elapsed_seconds),
        prompt: num(c.prompt_tokens), completion: num(c.completion_tokens), finish: str(c.finish_reason),
        started: str(c.started_at), isolate: str(c.isolate_id), candidate: str(c.candidate_id),
        endpoint: str(c.endpoint), notes};
    });
  }

  function outcome(activity, caseId) {
    const e = activity.engineer;
    if (!e || e.case_id !== caseId) return null;
    if (isProvenanceRecent(e)) return 'recent activity, stage unknown';
    if (e.status === 'READY_FOR_INDEPENDENT_REVIEW') {
      return e.review && e.review.human_go === 'COMPLETE' ? 'candidate passed, HUMAN GO complete' : 'candidate passed';
    }
    if (e.status === 'FAILED_ITERATION_LIMIT') return 'candidate failed (iteration limit)';
    if (e.status === 'FAILED') return 'case failed';
    return `in progress (${STAGE_LABEL[e.stage] ? STAGE_LABEL[e.stage].toLowerCase() : 'unknown stage'})`;
  }

  function callGroups(provenance, activity) {
    const rows = callRows(provenance, activity);
    const byKey = new Map();
    for (const r of rows) {
      const key = r.actor + '|' + r.case_id;
      if (!byKey.has(key)) byKey.set(key, {actor: r.actor, case_id: r.case_id, rows: []});
      byKey.get(key).rows.push(r);
    }
    return [...byKey.values()].map(g => {
      const depths = [...new Set(g.rows.map(r => r.depth || 'depth unknown'))];
      const models = [...new Set(g.rows.map(r => r.model))];
      const errors = g.rows.filter(r => !r.ok).length;
      const known = g.rows.map(r => r.elapsed).filter(v => v != null);
      const total = known.length ? Math.round(known.reduce((a, b) => a + b, 0) * 10) / 10 : null;
      const route = `${depths.join(' / ')} → ${models.join(', ')}`;
      const parts = [`${g.actor} used ${route}`, `${g.rows.length} call${g.rows.length === 1 ? '' : 's'}`, duration(total)];
      if (errors) parts.push(`${errors} error${errors === 1 ? '' : 's'}`);
      const out = g.actor === 'Engineer' ? outcome(activity, g.case_id) : null;
      if (out) parts.push(out);
      return {...g, sentence: parts.join(', ') + '.', errors, total, route, latest: g.rows[0] ? g.rows[0].started : ''};
    });
  }

  function view(activity, provenance) {
    validateActivity(activity);
    let calls = null, callsError = null;
    if (provenance !== undefined && provenance !== null) {
      try { calls = callGroups(validateProvenance(provenance), activity); } catch (err) { callsError = 'invalid'; }
    } else callsError = 'unavailable';
    return {source: activity.source, as_of: str(activity.as_of), doctor: doctorView(activity),
      engineer: engineerView(activity), routing: routingView(activity), calls, callsError};
  }

  const api = {ACTIVITY, PROVENANCE, STAGES, CLASS, validateActivity, validateProvenance,
    classifyFinding, isProvenanceRecent, doctorView, engineerView, routingView, callRows, callGroups, duration, view};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AINationActivityDerive = api;
})(globalThis);
