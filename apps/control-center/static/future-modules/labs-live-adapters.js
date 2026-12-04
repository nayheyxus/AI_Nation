/* AI NATION LABS — MODULE API adapters (R0 final).
 *
 * One adapter per module. Each reads its module ONLY through labs-bridge.js (same-origin
 * /api/labs/r0/<module>/...), keeps the last successful read as a synchronous snapshot for the page
 * renderers, and exposes the module's named supported actions. There is no fixture fallback: a read
 * that fails rejects load() with a ModuleUnavailable { state, message, detail } and the page shows
 * NOT CONNECTED / UNAVAILABLE instead of data.
 *
 * Source material: Nation Scout mapping and actions from the Kimi adapter (287a103, rebased from a
 * direct loopback URL onto the bridge); Model Forge stage/state normalization from the Deep adapter
 * (73a047f); War Room per-seat loading is new — actor seats read only the module's server-filtered
 * actor view, the GM seat alone reads /gm/ truth routes.
 */
(function (root) {
  'use strict';
  const B = root.AINationLabsBridge, FMF = root.FutureModuleFacade;
  if (!B || !FMF) return;

  const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; };
  const incompatible = (what) => new B.ModuleUnavailable({ state: 'INCOMPATIBLE', why: 'The module answered, but not in the shape this page reads: ' + what + '.', detail: '' });
  async function get(mod, path, opts) {
    const r = await B.call(mod, 'GET', path, opts);
    if (!r.ok) throw new B.ModuleUnavailable(B.classify(r));
    return r;
  }
  /* Health: the module must answer as itself. A 503 from the module with its own identity is DEGRADED, not absent. */
  async function health(mod, moduleId, okFn) {
    const r = await B.call(mod, 'GET', '/health');
    if (r.origin === 'upstream' && r.body && r.body.module === moduleId && (r.ok || r.status === 503 || r.status === 500)) {
      const good = r.ok && okFn(r.body);
      return { state: good ? 'READY' : 'DEGRADED', word: good ? 'READY' : 'DEGRADED', raw: r.body, http: r.status };
    }
    if (r.ok) throw new B.ModuleUnavailable({ state: 'INCOMPATIBLE', why: `The module on this port did not identify as ${moduleId}.`, detail: 'health.module = ' + String(r.body && r.body.module) });
    throw new B.ModuleUnavailable(B.classify(r));
  }
  /* Action result → { ok, status, by: 'module' | 'bridge' | 'client' | 'network', code, error, detail, body }. Refusals verbatim. */
  async function act(mod, path, body) {
    const r = await B.call(mod, 'POST', path, { body });
    const by = r.origin === 'upstream' ? 'module' : r.origin === 'bridge' ? 'bridge' : r.origin === 'client' ? 'client' : 'network';
    if (r.ok) return { ok: true, status: r.status, by, body: r.body };
    const b = r.body || {};
    return { ok: false, status: r.status, by, code: r.code || null, error: b.error || b.code || (r.status ? 'HTTP ' + r.status : 'NO RESPONSE'), detail: r.detail != null ? r.detail : (b.detail || ''), body: r.body };
  }
  function identity(id, name, tagline) {
    const m = FMF.MODULE_IDENTITY[id] || {};
    return { id, name, tagline, module_version: m.version || null, sha: m.sha || null, persistence: m.persistence || null, stage: FMF.identityLine(id) };
  }
  function truth(id, key) {
    return deepFreeze({ data_class: 'LIVE', label: 'MODULE API', provenance: { kind: 'api', label: 'MODULE API · ' + id, source: B.PREFIX + '/' + key,
      note: 'Read through the Control Center same-origin bridge. A failed read shows NOT CONNECTED — never fixture data.' } });
  }
  function base(id, key, name, tagline, loadFn) {
    let snap = null, inflight = null;
    const a = {
      kind: 'api', moduleId: id, truth: truth(id, key),
      read(kind) {
        if (kind === 'identity') return identity(id, name, tagline);
        if (!snap) throw new Error('module not read yet');
        if (!(kind in snap)) throw new Error('not a readable kind: ' + kind);
        return snap[kind];
      },
      load() {
        if (inflight) return inflight;
        inflight = loadFn(a).then((s) => { snap = deepFreeze(s); inflight = null; }, (e) => { inflight = null; throw e; });
        return inflight;
      },
      snapshot: () => snap
    };
    return a;
  }

  /* ============================== NATION SCOUT ============================== */
  const SCOUT_RULES = Object.freeze([
    'Passive observation only. No active scanning capability exists in this module.',
    'No generic shell execution surface.',
    'No breach-data queries, no credential harvesting, no third-party person investigations.',
    'UNKNOWN is a first-class status and is never coerced into a positive one.',
    'Correlations are conservative, reversible, exact-typed-identifier only — identities are never merged by string similarity.'
  ]);
  const normSkipped = (scope) => ((scope && scope.skipped_providers) || []).map((x) => (typeof x === 'string' ? x : `${x.provider} (${x.reason})`));
  const SCOUT_MAX = 40;
  /* Provider mode from the module's own capabilities[]/health (never inferred from the word ENABLED). */
  function scoutProviderMode(p) {
    if (!p) return 'UNKNOWN';
    if (p.execution_mode) return p.execution_mode;
    if (p.real_execution) return 'REAL_ENABLED';
    if (p.enabled) return 'FIXTURE';
    return 'PREPARED';
  }
  /* Per-investigation execution record: provider tasks with module-observed timings,
   * outcomes, native report digest, limitations and ignored fields — no invented fields.
   * S2: mode derives from the actual task/run metadata. A launched child is never PREPARED.
   * S3: Evidence counts are provider-scoped; if no theHarvester task exists, ran=false. */
  function scoutExecution(inv, evidence) {
    const theEvidence = (evidence || []).filter((e) => e.provider === 'theharvester');
    const the = theEvidence[0] || null;
    const tasks = (inv.plan && Array.isArray(inv.plan.tasks)) ? inv.plan.tasks : [];
    const hasTask = tasks.some((t) => t.provider === 'theharvester');
    const notes = Array.isArray(inv.notes) ? inv.notes : [];
    const errors = notes.filter((n) => /^provider theharvester:/.test(n)).map((n) => n.replace(/^provider theharvester:\s*/, ''));
    /* A provider that returned an error DID run (or attempted to launch) — never
     * treated as absent; a no-error, no-task, no-evidence case is the only not-run. */
    const ran = hasTask || theEvidence.length > 0 || errors.length > 0;
    const raw = the && the.raw_record ? the.raw_record : null;
    let outcome = 'NOT RUN';
    if (theEvidence.length) {
      outcome = the.status === 'UNKNOWN' ? 'NO IN-SCOPE RESULT'
        : `${the.status} × ${theEvidence.filter((e) => e.status === 'OBSERVED').length}`;
    } else if (errors.length) {
      outcome = 'PROVIDER ERROR';
    }
    let failure = null;
    for (const err of errors) {
      if (/timed out/i.test(err)) failure = { code: 'TIMEOUT', message: err };
      else if (/exited -?\d+/i.test(err)) failure = { code: 'NONZERO EXIT', message: err };
      else if (/JSON parse failure|JSON root/i.test(err)) failure = { code: 'BAD REPORT', message: err };
      else if (/expected JSON report/i.test(err)) failure = { code: 'MISSING REPORT', message: err };
      else if (/PREPARED|not enabled/i.test(err)) failure = { code: 'PREPARED / NOT ENABLED', message: err };
      else if (/UNAVAILABLE|no executable/i.test(err)) failure = { code: 'UNAVAILABLE', message: err };
    }
    /* One canonical mode source: the run's own metadata first; launched failures
     * cannot be PREPARED; an unavailable launch is UNAVAILABLE. */
    let mode = 'PREPARED';
    if (raw && raw.execution_mode) mode = raw.execution_mode;
    else if (failure && ['TIMEOUT', 'NONZERO EXIT', 'BAD REPORT', 'MISSING REPORT'].includes(failure.code)) mode = 'REAL_ENABLED';
    else if (failure && failure.code === 'UNAVAILABLE') mode = 'UNAVAILABLE';
    else if (theEvidence.length) mode = 'FIXTURE';
    return {
      provider: 'theharvester',
      provider_version: the ? the.provider_version : null,
      ran,
      has_task: hasTask,
      mode,
      operation: raw && raw.operation ? raw.operation : 'passive_ct_crtsh',
      query_class: inv.query_class,
      subject: inv.subject,
      started_at: inv.started_at || null,
      completed_at: inv.finished_at || null,
      outcome, failure,
      evidence_count: theEvidence.length,
      observed_count: theEvidence.filter((e) => e.status === 'OBSERVED').length,
      unknown_count: theEvidence.filter((e) => e.status === 'UNKNOWN').length,
      native_reference: the ? the.raw_record_reference : null,
      content_digest: raw && raw.content_digest ? raw.content_digest : null,
      limitations: raw && Array.isArray(raw.limitations) ? raw.limitations : [],
      ignored_fields: raw && Array.isArray(raw.ignored_native_fields) ? raw.ignored_native_fields : []
    };
  }
  function NationScoutBridgeAdapter() {
    const M = 'nation-scout';
    const a = base(M, 'scout', 'NATION SCOUT', 'Find what the open world says.', async () => {
      const [h, caps, list] = await Promise.all([health(M, M, (b) => b.status === 'ok'), get(M, '/capabilities'), get(M, '/investigations')]);
      const c = caps.body;
      if (!c || !Array.isArray(c.query_classes) || !Array.isArray(c.providers)) throw incompatible('GET /capabilities without query_classes[] and providers[]');
      if (!list.body || !Array.isArray(list.body.investigations)) throw incompatible('GET /investigations without investigations[]');
      const all = list.body.investigations;
      const investigations = [];
      for (const raw of all.slice(0, SCOUT_MAX)) {
        const id = raw.investigation_id;
        const scope = Object.assign({ r0_constraints: [], skipped_providers: [] }, raw.declared_scope, { skipped_providers: normSkipped(raw.declared_scope) });
        if (!Array.isArray(scope.r0_constraints)) scope.r0_constraints = [];
        const inv = Object.assign({}, raw, { declared_scope: scope });
        const [ev, graph, rep] = await Promise.all([get(M, `/investigations/${id}/evidence`), get(M, `/investigations/${id}/graph`), B.call(M, 'GET', `/investigations/${id}/report`)]);
        if (!rep.ok && rep.origin !== 'upstream') throw new B.ModuleUnavailable(B.classify(rep));
        const g = graph.body && Array.isArray(graph.body.edges) ? graph.body : { edges: [], nodes: [] };
        const evidence = (ev.body && ev.body.evidence) || [];
        investigations.push({ investigation: inv, plan: inv.plan || null, evidence, graph: g,
          report: rep.ok ? rep.text : null, report_status: rep.ok ? null : 'module HTTP ' + rep.status,
          execution: scoutExecution(inv, evidence) });
      }
      return {
        health: Object.assign({}, h, { detail: h.state === 'DEGRADED' ? 'degraded providers: ' + ((h.raw.degraded_providers || []).join(', ') || 'reported by module') : 'module answered; enabled providers report healthy', providers: h.raw.providers || {} }),
        capabilities: [
          { id: 'investigation.plan', label: 'Deterministic plan for a declared query class', status: 'IN_MODULE' },
          { id: 'investigation.run', label: 'Run a planned investigation across enabled providers', status: 'IN_MODULE' },
          { id: 'evidence.read', label: 'Normalized evidence (OBSERVED / CORRELATED / INFERRED / UNKNOWN)', status: 'IN_MODULE' },
          { id: 'graph.read', label: 'Conservative reversible correlation graph', status: 'IN_MODULE' }],
        jobs: investigations.map(({ investigation: i }) => ({ id: i.investigation_id, kind: 'investigation', state: i.state, label: `${i.query_class} · ${i.subject}` })),
        evidence: [], artifacts: investigations.map(({ investigation: i }) => ({ id: 'report-' + i.investigation_id, kind: 'report', label: 'Text report' })),
        scene: { query_classes: c.query_classes, investigations, total: all.length, truncated: all.length > SCOUT_MAX,
          providers: c.providers.map((p) => Object.assign({}, p, { excluded: /EXCLUDED/.test(((p && p.notes) || [])[0] || '') })),
          illustrative: [], hard_rules: SCOUT_RULES }
      };
    });
    a.actions = Object.freeze({
      createInvestigation: (query_class, subject) => act(M, '/investigations', { query_class, subject }),
      start: (id) => act(M, `/investigations/${encodeURIComponent(id)}/start`, {}),
      cancel: (id) => act(M, `/investigations/${encodeURIComponent(id)}/cancel`, {})
    });
    return a;
  }

  /* ============================== MODEL FORGE ============================== */
  /* Line stations ↔ module stages / artifact kinds (Deep 73a047f normalization). */
  const FORGE_STATIONS = Object.freeze([
    { id: 'dataset', n: '01', label: 'DATASET', name: 'Dataset reference', kind: 'DATASET_REF', stage: 'PREPARING' },
    { id: 'base', n: '02', label: 'BASE', name: 'Base model reference', kind: 'BASE_MODEL', stage: 'PREPARING' },
    { id: 'train', n: '03', label: 'TRAIN', name: 'Train (fixture worker)', kind: 'CHECKPOINT', stage: 'TRAINING' },
    { id: 'merge', n: '04', label: 'MERGE', name: 'Merge adapter', kind: 'MERGED_SAFETENSORS', stage: 'MERGING' },
    { id: 'convert', n: '05', label: 'CONVERT', name: 'Convert to GGUF F16', kind: 'GGUF_F16', stage: 'CONVERTING' },
    { id: 'quantize', n: '06', label: 'QUANTIZE', name: 'Quantize Q4_K_M', kind: 'GGUF_Q4_K_M', stage: 'QUANTIZING' },
    { id: 'qualify', n: '07', label: 'QUALIFY', name: 'Evaluate & qualify', kind: 'MODEL_MANIFEST', stage: 'QUALIFYING' }
  ]);
  const FORGE_TERMINAL = Object.freeze(['COMPLETE', 'FAILED', 'CANCELLED']);
  /* Job state -> page word. Real-worker jobs (params.worker === 'real-local') keep the exact
   * lifecycle words; fixture-pipeline jobs say SIMULATED because they are. No invented progress. */
  function forgeLineState(job) {
    if (!job) return { code: 'UNKNOWN', word: 'NO JOB SELECTED' };
    const s = job.state;
    const real = !!(job.params && job.params.worker === 'real-local');
    if (s === 'QUEUED') return { code: 'QUEUED', word: 'QUEUED' };
    if (s === 'RUNNING') return { code: 'RUNNING', word: real ? 'RUNNING · REAL WORKER' : 'RUNNING · FIXTURE WORKER' };
    if (s === 'ADMITTED' || s === 'PREPARING') return { code: 'NOT_STARTED', word: s };
    if (s === 'TRAINING') return { code: 'TRAINING', word: 'TRAINING · SIMULATED (fixture worker)' };
    if (s === 'MERGING' || s === 'CONVERTING' || s === 'QUANTIZING') return { code: 'CONVERTING', word: s + ' · SIMULATED (fixture worker)' };
    if (s === 'EVALUATING' || s === 'QUALIFYING') return { code: 'QUALIFYING', word: s + ' · SIMULATED (fixture worker)' };
    if (s === 'COMPLETE') return { code: 'COMPLETE', word: real ? 'COMPLETE · INSPECTED' : 'COMPLETE · FIXTURE PIPELINE' };
    if (s === 'CANCELLED') return { code: 'CANCELLED', word: 'CANCELLED' };
    if (s === 'FAILED') return { code: 'FAILED', word: 'FAILED' };
    return { code: 'UNKNOWN', word: String(s || 'UNKNOWN') };
  }
  function forgeWorkerMode(job, realAvailability) {
    if (job && job.params && job.params.worker === 'real-local') return realAvailability && realAvailability.available ? 'REAL' : 'WORKER_UNAVAILABLE';
    return 'FIXTURE';
  }
  /* PRODUCED vs QUALITY: an artifact existing is never model quality. R0.1 has no overall
   * model-quality verdict, so the QUALITY rail is NOT EVALUATED even when an evaluation record
   * exists. The evaluation record is still shown separately as EVALUATION RECORDED (per-artifact). */
  function forgeQuality(evaluation) {
    if (!evaluation) return { code: 'NOT_EVALUATED', word: 'NOT EVALUATED', note: 'no evaluation exists for this job' };
    return { code: 'NOT_EVALUATED', word: 'NOT EVALUATED', note: 'evaluation record exists; per-artifact PASS/FAIL is evidence, not an overall quality verdict' };
  }
  /* Bounded run sheet from module data only: stage timings, provenance data, no invented percent/ETA. */
  function forgeRunSheet(sel) {
    const j = sel && sel.job; if (!j) return null;
    const stages = sel.stages || [];
    const prov = (sel.provenance || []).find((p) => p.record && p.record.kind === 'REAL_WORKER_EXEC');
    const data = (prov && prov.record && prov.record.data) || {};
    const logs = (data.provenance && data.provenance.logs) || {};
    const first = stages.find((st) => st.started_at) || {};
    const last = stages.filter((st) => st.ended_at).pop() || {};
    return {
      worker: (data.provenance && data.provenance.worker) || (data.worker) || null,
      op: (data.provenance && data.provenance.op) || (j.params && j.params.op) || null,
      input_digest: (data.provenance && data.provenance.input_artifact && data.provenance.input_artifact.sha256) || null,
      config_digest: data.provenance && data.provenance.config_digest,
      started_at: first.started_at || (data.provenance && data.provenance.started_at) || j.started_at || null,
      ended_at: last.ended_at || (data.provenance && data.provenance.ended_at) || j.ended_at || null,
      duration_ms: (data.provenance && data.provenance.duration_ms) ?? null,
      exit_code: (data.provenance && data.provenance.exit_code) ?? null,
      stdout_truncated: logs.stdout_truncated || false, stderr_truncated: logs.stderr_truncated || false,
      stdout_bytes: logs.stdout_bytes || 0, stderr_bytes: logs.stderr_bytes || 0,
      argv: (data.provenance && data.provenance.argv) || null,
      output: (data.provenance && data.provenance.output) || null
    };
  }
  function forgeStageState(st) {
    if (!st) return 'WAITING';
    if (st.state === 'COMPLETE') return 'FINISHED';
    if (st.state === 'RUNNING') return 'ACTIVE';
    if (st.state === 'FAILED') return 'FAILED';
    if (st.state === 'CANCELLED') return 'CANCELLED';
    if (st.state === 'PENDING') return 'WAITING';
    return 'UNKNOWN';
  }
  function forgeStations(job, stages, artifacts) {
    const byStage = {}; for (const s of stages || []) byStage[s.stage] = s;
    const byKind = {}; for (const x of artifacts || []) byKind[x.kind] = x;
    return FORGE_STATIONS.map((d) => {
      let state = forgeStageState(byStage[d.stage]);
      if (d.id === 'qualify') { const ev = byStage.EVALUATING, q = byStage.QUALIFYING; if (ev && ev.state === 'FAILED') state = 'FAILED'; else if (q) state = forgeStageState(q); }
      if ((d.id === 'dataset' || d.id === 'base') && byKind[d.kind]) state = 'FINISHED';
      if (job && job.state === 'FAILED' && byStage[d.stage] && byStage[d.stage].state === 'FAILED') state = 'FAILED';
      return Object.assign({}, d, { state, artifact: byKind[d.kind] || null, note: (byStage[d.stage] && byStage[d.stage].note) || null });
    });
  }
  function ModelForgeBridgeAdapter() {
    const M = 'model-forge';
    let selected = null;
    const a = base(M, 'forge', 'MODEL FORGE', 'Build and qualify specialized local models.', async () => {
      const [h, caps, projects, jobs, recipes, approvals] = await Promise.all([health(M, M, (b) => b.ok === true), get(M, '/capabilities'),
        get(M, '/projects'), get(M, '/jobs'), get(M, '/recipes'), get(M, '/approvals')]);
      for (const [r, k] of [[projects, 'projects'], [jobs, 'jobs'], [recipes, 'recipes'], [approvals, 'approvals']]) if (!r.body || !Array.isArray(r.body[k])) throw incompatible(`GET /${k} without ${k}[]`);
      const rw = await B.call(M, 'GET', '/real-worker');          // pin + availability; a failed read is a worker-unavailable truth, not a page failure
      const realAvailability = (rw.ok && rw.body && rw.body.availability) || null;
      const realPin = (rw.ok && rw.body && rw.body.pin) || null;
      const jobList = jobs.body.jobs;
      const jid = selected && jobList.some((j) => j.job_id === selected) ? selected : (jobList[0] && jobList[0].job_id) || null;
      let sel = null;
      if (jid) {
        const [jr, arts, prov, ev] = await Promise.all([get(M, `/jobs/${jid}`), get(M, `/jobs/${jid}/artifacts`), get(M, `/jobs/${jid}/provenance`), get(M, `/jobs/${jid}/evaluation`)]);
        const job = jr.body && jr.body.job;
        if (!job) throw incompatible('GET /jobs/{id} without job');
        const opt = async (path) => { const r = await B.call(M, 'GET', path); if (r.ok) return r.body; if (r.origin === 'upstream' && r.status === 404) return null; throw new B.ModuleUnavailable(B.classify(r)); };
        const [man, rec, proj, projArts] = await Promise.all([opt(`/models/${jid}/manifest`), job.recipe_id ? opt(`/recipes/${job.recipe_id}`) : null, job.project_id ? opt(`/projects/${job.project_id}`) : null, job.project_id ? opt(`/projects/${job.project_id}/artifacts`) : null]);
        const recipe = rec && rec.recipe ? rec.recipe : null;
        const ds = recipe && recipe.dataset_id ? await opt(`/datasets/${recipe.dataset_id}`) : null;
        const stages = (jr.body.stages) || [], artifacts = (arts.body && arts.body.artifacts) || [];
        const workerMode = forgeWorkerMode(job, realAvailability);
        sel = { job, stages, artifacts, stations: forgeStations(job, stages, artifacts), line: forgeLineState(job),
          provenance: (prov.body && prov.body.provenance) || [], chain_ok: prov.body ? prov.body.chain_ok : null,
          evaluation: ev.body ? ev.body.evaluation : null, manifest: man && man.manifest ? man.manifest : null,
          recipe, dataset: ds && ds.dataset ? ds.dataset : null, project: proj && proj.project ? proj.project : null,
          project_artifacts: (projArts && projArts.artifacts) || [], worker_mode: workerMode,
          quality: forgeQuality(ev.body ? ev.body.evaluation : null), run_sheet: null,
          terminal: FORGE_TERMINAL.includes(job.state) };
        sel.run_sheet = forgeRunSheet(sel);
      }
      selected = jid;
      const worker = { fixture: h.raw.worker || null, real_availability: realAvailability, real_pin: realPin,
        mode: (!(h.raw.worker && h.raw.worker.available) && !(realAvailability && realAvailability.available)) ? 'WORKER_UNAVAILABLE'
          : (realAvailability && realAvailability.available) ? 'REAL' : 'FIXTURE' };
      return {
        health: Object.assign({}, h, { detail: `store ${h.raw.store || '—'} · worker ${worker.mode === 'REAL' ? 'real worker verified by digest' : worker.mode === 'FIXTURE' ? 'fixture worker available' : 'worker unavailable'} · Homebrew ${(h.raw.homebrew && h.raw.homebrew.available) ? 'available' : 'not activated'} · gpu ${h.raw.gpu || 'none'}` }),
        capabilities: ((caps.body && caps.body.capabilities) || []).map((c) => ({ id: c, label: c, status: 'IN_MODULE' })),
        jobs: jobList.map((j) => ({ id: j.job_id, kind: 'training_line', state: j.state, label: j.stage, project_id: j.project_id, recipe_id: j.recipe_id, authority: j.authority, created_at: j.created_at,
          worker_mode: forgeWorkerMode(j, realAvailability) })),
        evidence: sel && sel.evaluation ? [sel.evaluation] : [], artifacts: sel ? sel.artifacts : [],
        scene: { health_raw: h.raw, authority_modes: (caps.body && caps.body.authority) || [], projects: projects.body.projects, recipes: recipes.body.recipes,
          approvals: approvals.body.approvals, jobs: jobList, selected: sel, stations: FORGE_STATIONS, worker }
      };
    });
    a.select = (jobId) => { selected = jobId || null; };
    a.selected = () => selected;
    a.actions = Object.freeze({
      createProject: (p) => act(M, '/projects', p),
      createJob: (project_id, recipe_id, authority) => act(M, '/jobs', authority ? { project_id, recipe_id, authority } : { project_id, recipe_id }),
      /* No authority override: the job's own authority goes to the module's seam. Only FIXTURE runs; anything
       * else comes back REQUIRES_APPROVAL with a REQUESTED approval — never self-granted. */
      start: (id) => act(M, `/jobs/${encodeURIComponent(id)}/start`, {}),
      cancel: (id) => act(M, `/jobs/${encodeURIComponent(id)}/cancel`, {})
    });
    return a;
  }

  /* ================================ RE LAB ================================ */
  const RE_TIER0 = Object.freeze(['target_inventory', 'function_listing', 'metadata_read', 'xref_lookup', 'call_graph', 'decompile_function', 'dataflow_query', 'compare_builds', 'evidence_digest', 'managed_artifact_overview', 'managed_member_inventory', 'managed_member_detail', 'managed_native_boundaries']);
  const RE_PHASES = Object.freeze(['ORIENT', 'TRACE', 'DECOMPILE', 'DATA_FLOW', 'COMPARE', 'DOCUMENT', 'DYNAMIC']);
  function RELabBridgeAdapter() {
    const M = 're-lab';
    let selected = null;
    const cfg = { comp: null };
    const a = base(M, 're-lab', 'RE LAB', 'Understand software through evidence, not guesses.', async () => {
      const [h, caps, targets, invs, findings, comps] = await Promise.all([health(M, M, (b) => b.status === 'ok' && !(b.evidence_integrity || []).length && !(b.finding_integrity || []).length), get(M, '/capabilities'), get(M, '/targets'), get(M, '/investigations'), get(M, '/findings'), get(M, '/comparisons')]);
      const c = caps.body;
      if (!c || !c.phases || !c.capabilities) throw incompatible('GET /capabilities without phases and capabilities');
      if (!targets.body || !Array.isArray(targets.body.targets)) throw incompatible('GET /targets without targets[]');
      if (!invs.body || !Array.isArray(invs.body.investigations)) throw incompatible('GET /investigations without investigations[]');
      if (!findings.body || !Array.isArray(findings.body.findings)) throw incompatible('GET /findings without findings[]');
      if (!comps.body || !Array.isArray(comps.body.comparisons)) throw incompatible('GET /comparisons without comparisons[]');
      const list = invs.body.investigations;
      const iid = selected && list.some((i) => i.investigation_id === selected) ? selected : (list.length ? list[list.length - 1].investigation_id : null);
      let inv = null, evidence = [], unknowns = [], target = null;
      if (iid) {
        const [ir, er, ur] = await Promise.all([get(M, `/investigations/${iid}`), get(M, `/investigations/${iid}/evidence`), get(M, `/investigations/${iid}/unknowns`)]);
        inv = ir.body;
        if (!inv || !inv.investigation_id) throw incompatible('GET /investigations/{id} without investigation_id');
        evidence = (er.body && er.body.evidence) || [];
        unknowns = (ur.body && ur.body.unknowns) || [];
        target = targets.body.targets.find((t) => t.target_id === inv.target_id) || null;
      }
      selected = iid;
      /* R0.2 PATCH DELTA: bounded read of the comparison delta set. A failed
       * delta read must NOT keep stale delta content on screen — deltas is set
       * to null and delta_error carries the module/bridge refusal. */
      const comparisonList = comps.body.comparisons;
      let comp = comparisonList.find((x) => x.comparison_id === cfg.comp) || (comparisonList.length ? comparisonList[comparisonList.length - 1] : null);
      cfg.comp = comp ? comp.comparison_id : null;
      let deltas = null, delta_error = null;
      if (comp) {
        const dr = await B.call(M, 'GET', `/comparisons/${comp.comparison_id}/deltas`);
        if (!dr.ok) {
          deltas = null;
          delta_error = dr.detail != null ? dr.detail : ('module HTTP ' + dr.status);
        } else if (!dr.body || !Array.isArray(dr.body.deltas)) {
          deltas = null;
          delta_error = 'GET /comparisons/{id}/deltas without deltas[]';
        } else {
          deltas = dr.body.deltas;
        }
      }
      /* Evidence phase: the module records operation "<capability>/<record>"; the phase is the module's own
       * capability table entry for that capability (no other inference). */
      const capPhase = (op) => { const k = String(op || '').split('/')[0]; return c.capabilities[k] ? c.capabilities[k].phase : null; };
      const ev = evidence.map((e) => Object.assign({}, e, { phase: capPhase(e.operation), confidence: null }));
      const cur = inv ? inv.phase : null;
      const phases = RE_PHASES.map((p) => ({ id: p, state: c.phases[p] === 'DISABLED_R0' ? 'REQUIRES_HUMAN_GO' : p === cur ? 'ACTIVE' : c.phases[p] === 'ENABLED' ? 'WAITING' : 'UNKNOWN',
        note: c.phases[p] === 'DISABLED_R0' ? 'DISABLED_R0' : p === cur ? 'current phase (module)' : 'enabled in R0' }));
      return {
        health: Object.assign({}, h, { detail: `providers ${Object.entries(h.raw.providers || {}).map(([k, v]) => k + ' ' + v).join(', ')} · ${h.raw.principle || ''}`, integrity: h.raw.evidence_integrity || [] }),
        capabilities: Object.entries(c.capabilities).map(([id, x]) => ({ id, label: x.description, tier: x.tier, phase: x.phase, status: x.tier === 0 ? 'IN_MODULE' : 'NOT_ENABLED' })),
        jobs: list.map((i) => ({ id: i.investigation_id, kind: 'investigation', state: i.state, label: i.question, phase: i.phase, target_id: i.target_id })),
        evidence: ev, artifacts: [],
        scene: { live: true, case_id: inv ? inv.investigation_id : null, target, question: inv ? inv.question : null, goal: inv ? inv.goal : null,
          investigation: inv, phases: inv ? phases : null, current_phase: cur, unknown_ledger: unknowns, graph: null, relationships: [],
          caps: c.capabilities, phase_status: c.phases, evidence_states: c.evidence_states || [], targets: targets.body.targets, investigations: list,
          findings: findings.body.findings, comparisons: comparisonList, comparison: comp, deltas: deltas, delta_error: delta_error }
      };
    });
    a.select = (id) => { selected = id || null; };
    a.selected = () => selected;
    a.selectComparison = (id) => { cfg.comp = id || null; };
    a.actions = Object.freeze({
      createInvestigation: (target_id, question) => act(M, '/investigations', { target_id, question }),
      createComparison: (base_target_id, other_target_id) => act(M, '/comparisons', { base_target_id, other_target_id }),
      /* R0.2 review correction: exact Evidence-by-ID read for PATCH DELTA
       * citations (comparison Evidence has investigation_id=null and is not in
       * any investigation Evidence list). Fixed route only; refusal verbatim. */
      getEvidence: async (id) => {
        const r = await B.call(M, 'GET', `/evidence/${encodeURIComponent(id)}`);
        const by = r.origin === 'upstream' ? 'module' : r.origin === 'bridge' ? 'bridge' : r.origin === 'client' ? 'client' : 'network';
        if (r.ok) return { ok: true, status: r.status, by, body: r.body };
        const b = r.body || {};
        return { ok: false, status: r.status, by, code: r.code || null,
          error: b.error || b.code || (r.status ? 'HTTP ' + r.status : 'NO RESPONSE'),
          detail: r.detail != null ? r.detail : (b.detail || ''), body: r.body };
      },
      proposeFinding: (proposal) => act(M, '/findings', proposal),
      setPhase: (id, phase) => act(M, `/investigations/${encodeURIComponent(id)}/phase`, { phase }),
      /* TIER 0 only. The bridge refuses anything else before the module is contacted; so does this page. */
      route: (id, capability, args) => RE_TIER0.includes(capability) ? act(M, `/investigations/${encodeURIComponent(id)}/route`, { capability, args: args || {} })
        : Promise.resolve({ ok: false, status: 0, by: 'client', error: 'NOT TIER 0', detail: capability + ' is not a TIER 0 read-only static capability; not offered in R0.' })
    });
    a.TIER0 = RE_TIER0;
    return a;
  }

  /* =============================== WAR ROOM =============================== */
  const WAR_ACTORS = Object.freeze(['WEST', 'EAST', 'MERIDIANA']);
  function WarRoomBridgeAdapter() {
    const M = 'war-room';
    const cfg = { game: null, seat: null, branch: 'main' };
    const a = base(M, 'war-room', 'WAR ROOM', 'Run multi-agent strategic simulations.', async () => {
      const h = await health(M, M, (b) => b.ok === true);
      const out = { health: Object.assign({}, h, { detail: `games in module memory: ${h.raw.games_active == null ? '—' : h.raw.games_active} · EPHEMERAL_R0` }),
        capabilities: [], jobs: [], evidence: [], artifacts: [],
        scene: { game_id: cfg.game, seat: cfg.seat, branch: cfg.branch, game: null, gone: false, view: null, gm: null } };
      if (!cfg.game) return out;
      const g = await B.call(M, 'GET', `/games/${cfg.game}`);
      if (!g.ok) {
        if (g.origin === 'upstream' && g.status === 404) { out.scene.gone = true; return out; }
        throw new B.ModuleUnavailable(B.classify(g));
      }
      out.scene.game = g.body;
      out.jobs = [{ id: cfg.game, kind: 'game', state: g.body.started ? 'STARTED' : 'CREATED', label: g.body.scenario }];
      const branches = Array.isArray(g.body.branches) ? g.body.branches.map((b) => b.branch_id) : ['main'];
      if (!branches.includes(cfg.branch)) cfg.branch = 'main';
      out.scene.branch = cfg.branch;
      if (!cfg.seat) return out;
      const opts = { branch: cfg.branch };
      if (cfg.seat === 'GM') {
        /* GM seat only: full truth through the explicit /gm/ routes, plus the public state (full standings). */
        const [v, tl, aar, st] = await Promise.all([get(M, `/games/${cfg.game}/gm/view`, opts), get(M, `/games/${cfg.game}/gm/timeline`, opts),
          get(M, `/games/${cfg.game}/gm/after-action`, opts), get(M, `/games/${cfg.game}/state`, opts)]);
        out.scene.view = v.body; out.scene.gm = { timeline: (tl.body && tl.body.events) || [], after_action: aar.body, state: st.body };
      } else if (WAR_ACTORS.includes(cfg.seat)) {
        /* Actor seat: the module's server-filtered actor view and nothing else. */
        const v = await get(M, `/games/${cfg.game}/actors/${cfg.seat}/view`, opts);
        out.scene.view = v.body;
      }
      if (out.scene.view && !out.scene.view.allowed_world_state) throw incompatible('actor view without allowed_world_state');
      return out;
    });
    a.configure = (o) => { if ('game' in o) cfg.game = o.game || null; if ('seat' in o) cfg.seat = o.seat || null; if ('branch' in o) cfg.branch = o.branch || 'main'; };
    a.config = () => Object.assign({}, cfg);
    a.actions = Object.freeze({
      newGame: async () => {
        const c = await act(M, '/games', { scenario: 'project_meridiana' });
        if (!c.ok) return c;
        const id = c.body && c.body.game_id;
        const s = await act(M, `/games/${encodeURIComponent(id)}/start`, {});
        return Object.assign(s, { game_id: id });
      },
      advance: (mode) => act(M, `/games/${encodeURIComponent(cfg.game)}/advance`, { branch: cfg.branch, mode: mode === 'turn' ? 'turn' : 'phase' }),
      inject: (text, visibility, recipients) => act(M, `/games/${encodeURIComponent(cfg.game)}/inject`, { text, visibility, recipients: recipients || [], branch: cfg.branch, player_id: 'control-center' }),
      fork: (turn) => act(M, `/games/${encodeURIComponent(cfg.game)}/fork`, { branch: cfg.branch, turn: Number(turn) })
    });
    return a;
  }

  FMF.registerApiAdapter('nation-scout', NationScoutBridgeAdapter);
  FMF.registerApiAdapter('model-forge', ModelForgeBridgeAdapter);
  FMF.registerApiAdapter('re-lab', RELabBridgeAdapter);
  FMF.registerApiAdapter('war-room', WarRoomBridgeAdapter);
  root.AINationLabsLive = Object.freeze({ NationScoutBridgeAdapter, ModelForgeBridgeAdapter, RELabBridgeAdapter, WarRoomBridgeAdapter,
    forgeLineState, forgeWorkerMode, forgeQuality, forgeRunSheet, forgeStageState, forgeStations, FORGE_STATIONS,
    scoutProviderMode, scoutExecution, RE_TIER0, RE_PHASES, WAR_ACTORS });
})(typeof window !== 'undefined' ? window : globalThis);
