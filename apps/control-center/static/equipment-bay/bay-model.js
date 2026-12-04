/* AI NATION — Equipment Bay R0 prototype · adapter / view-model layer.
 *
 * PURE. No DOM, no network, no clocks of its own (the caller passes `now`).
 * Input is a SNAPSHOT whose members are the unchanged bodies of existing
 * read-only Control Center endpoints. Nothing here invents a field: where the
 * current product does not supply a fact, the view says UNKNOWN or
 * NOT AVAILABLE and names the missing source.
 *
 * Snapshot member            Source (GET only, current SOURCE 2641e90)
 * -------------------------  -------------------------------------------------
 * nodes                      /api/nodes            adapters/health.py probe_node()
 * evidence                   /api/evidence/nodes   adapters/evidence_contracts.node_evidence()
 * reinsOps                   /api/reins-ops        adapters/reins_ops.status_all()
 * catalog                    /api/superbrain/models  superbrain-models.json projection
 *                            (the retired distributed catalog is still the
 *                             evidence/fit catalog: adapters/evidence_api.fit())
 * jobs                       /api/jobs/{id} detail  adapters/ask.get_job() (stages, fabric)
 * doctor                     /api/doctor           DoctorReportV1 (static/doctor.js normalize)
 * provenance                 /api/nation/model-provenance  Engineer current_case
 * studio.status             /api/studio/r0/status  StudioProductStatusV1   (Studio R0 candidate e69f319,
 * studio.jobs               /api/studio/r0/jobs    StudioProductJobsV1      not yet in SOURCE; null = not mounted)
 *                            Studio states and code words come from AINationStudioDerive when it is
 *                            loaded (opts.studioDerive); this file never re-defines Studio semantics.
 *
 * Behaviour is frozen: this layer only READS these shapes.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BayModel = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* Mirrors adapters/evidence_contracts.STALE_SECONDS (30). */
  const STALE_SECONDS = 30;
  const GIB = 1024 ** 3;
  const TERMINAL_JOB = ['COMPLETE', 'FAILED', 'INTERRUPTED', 'CANCELLED'];
  const FABRIC_ROLES = {
    REFINE: { A: 'DRAFT', B: 'CRITIC', C: 'REVISE' },
    DIRECT: { A: 'DIRECT' },
  };
  /* Doctor finding code -> the physical part it belongs to. Codes are the
     ones emitted by adapters/doctor.py diagnose(); unknown codes anchor to
     the plate as a whole rather than being dropped. */
  const DOCTOR_ANCHOR = {
    CONTROL_UNREACHABLE: 'cable', PROBE_FAILED: 'cable',
    ENGINE_ERROR: 'engine', ENGINE_STOPPED: 'engine', ENGINE_STOPPED_UNEXPECTED: 'engine',
    ENGINE_TRANSITION: 'engine', ENGINE_UNHEALTHY: 'engine', ENGINE_UNKNOWN: 'engine',
    EVIDENCE_CONFLICT: 'engine', ACTIVE_REQUEST_ANOMALY: 'engine',
    MEMORY_UNAVAILABLE: 'memory', MEMORY_INVALID: 'memory', MEMORY_STALE: 'memory',
    EXECUTION_IDENTITY_INCOMPLETE: 'model',
    EVIDENCE_STALE: 'plate', NO_PROBE: 'plate', EVIDENCE_INVALID: 'plate',
    ACTIVITY_STALE: 'plate', NODE_DISABLED: 'plate',
    REINS_UNAVAILABLE: 'reins',
  };
  const SEVERITY_RANK = { HIGH: 0, WARNING: 1, INFO: 2 };
  /* Production identity art: copied verbatim from static/app.js MACHINE_ART / MODE_ART (2641e90). */
  const MACHINE_ART = { X1: 'orchestrator', DESKTOP: 'deer1', MSI: 'deer2', MAC: 'deer3' };
  const MACHINE_ART_FALLBACK = 'deer4';
  const SUPERBRAIN_ART = 'braindeer';
  /* Studio R0 product states (studio_node/service.py MODE_STATES) mapped onto the dark cockpit.
     READY / AVAILABLE / COMPLETE are normal: dark, with the word. */
  const STUDIO_STATES = ['AVAILABLE', 'UNAVAILABLE', 'STARTING', 'READY', 'GENERATING', 'COMPLETE', 'FAILED', 'UNKNOWN'];
  const STUDIO_TONE = { READY: 'dark', AVAILABLE: 'dark', COMPLETE: 'dark', STARTING: 'blue', GENERATING: 'blue',
    UNAVAILABLE: 'amber', FAILED: 'red', UNKNOWN: 'unknown' };
  const STUDIO_RESTORE_CODES = ['PRODUCTION_RESTORE_REQUIRED', 'MEDIA_GENERATED_PRODUCTION_RESTORE_FAILED',
    'REINS_RESTORE_FAILED', 'REINS_RESTORE_TIMEOUT'];
  const MIB = 1024 ** 2;

  /* ------------------------------------------------------------ helpers */
  function toEpoch(v) {
    if (typeof v === 'number' && isFinite(v)) return v > 1e12 ? v / 1000 : v;
    if (typeof v !== 'string' || !v) return null;
    const t = Date.parse(v);
    return isNaN(t) ? null : t / 1000;
  }
  /* R0.4: ONE freshness rule for every fact (reach, engine, ownership, memory, model/alias,
     Studio, task participation). Missing or unreadable time -> unknown. A time in the future
     (beyond a small clock-skew allowance) -> unknown, never fresh. Older than STALE_SECONDS -> stale. */
  /* R0.5: no frontend clock-skew grace. Any observation time strictly later than NOW is UNKNOWN
     (invalid for current freshness); a time equal to NOW is valid. */
  function freshness(at, now) {
    const a = toEpoch(at);
    if (a === null || now === null) return { state: 'unknown', ageS: null, reason: a === null ? 'no observation time' : 'no clock' };
    if (a > now) return { state: 'unknown', ageS: null, reason: 'observation time is in the future' };
    const age = Math.max(0, now - a);
    return { state: age > STALE_SECONDS ? 'stale' : 'fresh', ageS: age };
  }
  /* the weakest of several freshness readings: fresh only if every one is fresh */
  function weakest(list) {
    const rank = { fresh: 0, stale: 1, unknown: 2 };
    return list.reduce((w, f) => (rank[f.state] > rank[w.state] ? f : (rank[f.state] === rank[w.state] && (f.ageS || 0) > (w.ageS || 0) ? f : w)), { state: 'fresh', ageS: 0 });
  }
  function ageText(s) {
    if (s === null || s === undefined) return 'age unknown';
    if (s < 60) return Math.round(s) + ' s';
    if (s < 3600) return Math.round(s / 60) + ' min';
    return (s / 3600).toFixed(1) + ' h';
  }
  function gib(bytes) { return typeof bytes === 'number' ? (bytes / GIB) : null; }
  function gibText(bytes) {
    const g = gib(bytes);
    return g === null ? 'not measured' : (g >= 10 ? g.toFixed(0) : g.toFixed(1)) + ' GB';
  }
  function list(v) { return Array.isArray(v) ? v : []; }
  function byId(arr, key, id) { return list(arr).find(x => x && x[key] === id) || null; }

  /* Same classification rule as adapters/evidence_contracts.memory_evidence(),
     plus a form-factor reading of the configured machine text. The text
     classifies topology only; it is never a capacity measurement. */
  function classifyHardware(machineText) {
    const t = String(machineText || '').toLowerCase();
    if (/apple\s+m\d/.test(t)) return { form: 'soc', topology: 'unified', width: 226, label: 'Apple silicon' };
    if (/890m|hx 370/.test(t)) return { form: 'apu', topology: 'shared', width: 262, label: 'Mini PC · shared memory' };
    if (/(rtx|nvidia)/.test(t) && /(laptop|gp66)/.test(t)) return { form: 'laptop', topology: 'discrete', width: 244, label: 'Laptop · discrete GPU' };
    if (/(rtx|nvidia)/.test(t)) return { form: 'tower', topology: 'discrete', width: 300, label: 'Tower · discrete GPU' };
    return { form: 'unknown', topology: 'unknown', width: 230, label: 'Hardware not classified' };
  }
  function splitMachineText(t) {
    const s = String(t || '').split(/\s+[—–-]\s+|;\s*/).map(x => x.trim()).filter(Boolean);
    return s.length ? s : ['machine description not configured'];
  }

  /* ------------------------------------------------------------ nodes */
  /* R0.3 truth rule A: a node record without its OWN observation timestamp is UNKNOWN.
     The fleet-level fetch time (a host heartbeat) never stands in for a node observation. */
  function deriveReach(n, now) {
    const at = n.last_checked || null;
    const fr = freshness(at, now);
    let word, tone;
    if (n.enabled === false) { word = 'DISABLED'; tone = 'off'; }
    else if (fr.state === 'unknown') {
      return { word: 'UNKNOWN', tone: 'unknown', raw: n.state || null, latencyMs: null, observedAt: null, freshness: 'unknown',
        ageS: null, optional: !!n.optional, untimed: true, note: !at ? 'no observation timestamp on this node record' : fr.reason === 'observation time is in the future' ? 'observation time is in the future' : 'observation time unreadable' };
    }
    else if (n.state === 'ONLINE') { word = 'ANSWERING'; tone = 'dark'; }
    else if (n.state === 'DEGRADED') { word = 'DEGRADED'; tone = 'amber'; }
    else if (n.state === 'LOADING') { word = 'LOADING'; tone = 'blue'; }
    else if (n.state === 'OFFLINE' && n.reins && n.reins.available === true) {
      /* Reachable is not serving: REINS answered, the inference endpoint did not. */
      word = 'ANSWERING'; tone = 'dark';
      return { word, tone, raw: n.state, latencyMs: null, observedAt: at || null, freshness: fr.state,
        ageS: fr.ageS, optional: !!n.optional, endpointAnswered: false, note: 'control plane (REINS) answered; inference endpoint did not' };
    } else if (n.state === 'OFFLINE') {
      word = n.optional ? 'NO REPLY · OPTIONAL' : 'NO REPLY';
      tone = n.optional ? 'off' : 'red';
    } else { word = 'UNKNOWN'; tone = 'unknown'; }
    return { word, tone, raw: n.state || null, latencyMs: typeof n.latency_ms === 'number' ? n.latency_ms : null,
      observedAt: at || null, freshness: fr.state, ageS: fr.ageS, optional: !!n.optional, endpointAnswered: n.state === 'ONLINE' };
  }

  /* R0.5b data contract: every engine record carries the process-evidence fields, and
     unmanagedPids is ALWAYS an array. When REINS is null, not configured or not answering,
     [] means "no unmanaged-PID evidence in this record" - never "REINS proved there are none";
     the uncertainty stays in state / note / freshness. */
  const NO_PROCESS_EVIDENCE = () => ({ pid: null, pidAlive: null, unmanagedPids: [] });

  function deriveEngine(n, now) {
    const r = n.reins;
    if (!r || r.configured === false) {
      return Object.assign(NO_PROCESS_EVIDENCE(), { state: 'NOT CONFIGURED', tone: 'off', desired: 'NOT RECORDED', drift: false, observedAt: null,
        freshness: 'unknown', notBusy: false, busyExplicit: false, note: 'No REINS agent configured for this node.' });
    }
    if (r.available === false) {
      return Object.assign(NO_PROCESS_EVIDENCE(), { state: 'UNKNOWN', tone: 'unknown', desired: 'UNKNOWN', drift: false, observedAt: null,
        freshness: 'unknown', notBusy: false, busyExplicit: false, note: 'REINS did not answer, so engine state is unknown.' });
    }
    const operating = readOperatingMode(n, now);
    const unloaded = operating && operating.fresh && operating.observed === 'UNLOADED' && operating.transition === 'IDLE';
    const es = unloaded ? 'UNLOADED' : r.engine_state || 'UNKNOWN';
    const fr = freshness(r.status_observed_at, now);
    let desired = 'UNKNOWN';
    if (r.desired_engine && r.desired_engine.intent) desired = String(r.desired_engine.intent).toUpperCase();
    else if (r.desired_status_http === 404) desired = 'NOT RECORDED';
    const drift = desired === 'RUNNING' && (es === 'STOPPED' || es === 'ERROR');
    let tone = 'dark';
    if (es === 'ERROR') tone = 'red';
    else if (drift) tone = 'amber';
    else if (es === 'STARTING' || es === 'LOADING') tone = 'blue';
    else if (es === 'READY' && r.engine_healthy === false) tone = 'amber';
    else if (!['READY', 'STOPPED', 'UNLOADED'].includes(es)) tone = 'unknown';
    /* R0.3 truth rule B: a REINS busy flag is only a CURRENT fact while its own observation is
       fresh. An old busy flag is reported as stale and never marks a fresh host as working. */
    const busyRaw = r.busy === true;
    const busyFresh = busyRaw && fr.state === 'fresh';
    const reserved = r.reserved !== undefined && r.reserved !== null && r.reserved !== false;
    return {
      state: es, tone, healthy: r.engine_healthy === undefined ? null : r.engine_healthy,
      desired, desiredSetBy: (r.desired_engine || {}).set_by || null, desiredSetAt: (r.desired_engine || {}).set_at || null,
      drift, busy: busyFresh, busyReported: busyRaw, busyStale: busyRaw && !busyFresh, busyReason: r.busy_reason || null,
      /* A missing busy bit is not "not generating". Only a fresh explicit false is not-busy. */
      notBusy: fr.state === 'fresh' && r.busy === false,
      busyExplicit: fr.state === 'fresh' && (r.busy === true || r.busy === false),
      reserved, reservedDetail: reserved ? (typeof r.reserved === 'object' ? JSON.stringify(r.reserved) : String(r.reserved)) : null,
      lastError: r.last_error || null,
      pid: r.pid ?? null, pidAlive: r.pid_alive ?? null, unmanagedPids: list(r.unmanaged_pids),
      version: r.version || null, observedAt: r.status_observed_at || null,
      freshness: fr.state, ageS: fr.ageS, loadedModel: unloaded ? null : r.loaded_model || null, loadedProfile: unloaded ? null : r.current_model_id || null,
      configuredDefault: r.configured_default_model || null, workloadOwner: r.workload_owner || null,
    };
  }

  /* R0.3 truth rule G: DESIRED, LOADED and SERVED are three different facts from three sources.
     None of them stands in for another, and the configured display name is never "serving". */
  function deriveServedModel(n, engine, reach) {
    const ids = engine.state === 'UNLOADED' ? [] : list(n.detected_models);
    const servedId = n.models_kind === 'loaded' && ids.length ? ids[0] : null;
    const desiredModel = engine.configuredDefault || n.configured_model || null;
    const loaded = engine.loadedModel || engine.loadedProfile ? { id: engine.loadedModel || null, profile: engine.loadedProfile || null,
      source: 'REINS /engine/status', observedAt: engine.observedAt, freshness: engine.freshness } : null;
    const served = servedId ? { id: servedId, aliases: ids, source: '/api/nodes endpoint probe (/v1/models, loaded semantics)',
      observedAt: reach.observedAt, freshness: reach.freshness } : null;
    const norm = s => String(s || '').toLowerCase().replace(/\.gguf$/, '').split(/[\\/]/).pop();
    const gap = !!(loaded && served && loaded.id && norm(loaded.id) !== norm(served.id) && norm(loaded.profile) !== norm(served.id));
    return {
      id: servedId, display: servedId, configuredDisplay: n.model_display || null,
      desired: { intent: engine.desired, model: desiredModel, source: engine.configuredDefault ? 'REINS configured_default_model' : n.configured_model ? 'config.json configured_model' : 'not recorded' },
      loaded, served, identityGap: gap,
      identity: n.identity || 'UNKNOWN', kind: n.models_kind || null,
      /* Structured /props n_ctx only. A display-name digit is not a context. */
      servedContext: structuredContext(n.served_context), configuredContext: null, detected: ids,
    };
  }

  /* R0.3 truth rule I: OWNED only when REINS positively manages the process and no other
     workload owner is reported. Vocabulary is adapters/reins_ops.assess_ownership(). */
  function deriveOwner(n, catalog, engine, stale, now) {
    const own = catalog.ownership;
    const times = catalog.ownershipTimes && catalog.ownershipTimes.length ? catalog.ownershipTimes : [catalog.ownershipAt];
    const frs = times.map(t => freshness(t, now));
    const ofr = weakest(frs);
    const ofrAt = times[frs.indexOf(ofr)] || catalog.ownershipAt || null;
    const wo = engine.workloadOwner;
    let word, tone;
    if (wo && wo !== 'REINS') { word = 'FOREIGN OWNER · ' + wo; tone = 'amber'; }
    else if (own === 'CONFIRMED') { word = 'OWNED'; tone = 'dark'; }
    else if (own === 'REFUSED') { word = 'FOREIGN OWNER'; tone = 'amber'; }
    else if (own === 'NOTHING_RUNNING') { word = 'NOTHING RUNNING'; tone = 'dark'; }
    else if (own === 'UNKNOWN') { word = 'OWNER UNKNOWN'; tone = 'unknown'; }
    else if (own) { word = 'OWNER ' + own; tone = 'unknown'; }
    else { word = 'OWNER NOT READ'; tone = 'unknown'; }
    if (!(n.reins && n.reins.configured !== false)) { word = 'NO REINS'; tone = 'dark'; }
    /* R0.4: ownership has its OWN age. A stale or untimed ownership probe never reads OWNED,
       even when the host itself answered moments ago. */
    const ownStale = own && ofr.state !== 'fresh';
    if ((stale || ownStale) && word === 'OWNED') { word = ofr.state === 'unknown' && !stale ? 'OWNED · AGE UNKNOWN' : 'OWNED · STALE'; tone = 'unknown'; }
    else if ((stale || ownStale) && tone === 'dark') tone = 'unknown';
    return { word, tone, raw: own || null, workloadOwner: wo || null, reason: catalog.ownershipReason || null, owned: word === 'OWNED',
      freshness: own ? ofr.state : 'unknown', ageS: ofr.ageS, observedAt: ofrAt };
  }

  /* R0.3 truth rule H: every memory counter keeps its OWN observation time. A fresh host
     heartbeat never makes old memory evidence fresh; a counter without a time is age-unknown. */
  function deriveMemory(hw, ev, now) {
    const mem = ev && ev.memory;
    const topology = (mem && mem.topology && mem.topology.value) || hw.topology;
    const domains = list(mem && mem.domains).map(d => {
      const total = d.total_bytes && typeof d.total_bytes.value === 'number' ? d.total_bytes.value : null;
      const used = d.used_bytes && typeof d.used_bytes.value === 'number' ? d.used_bytes.value : null;
      const free = d.free_bytes && typeof d.free_bytes.value === 'number' ? d.free_bytes.value : null;
      /* R0.4: a domain is only as fresh as its OLDEST counter in use (total, used, free each keep their own time) */
      const parts = [d.total_bytes, d.used_bytes, d.free_bytes].filter(x => x && typeof x.value === 'number');
      const fr = parts.length ? weakest(parts.map(x => freshness(x.observed_at, now))) : { state: 'unknown', ageS: null };
      return {
        kind: d.kind, pool: d.physical_pool,
        label: d.kind === 'dedicated_vram' ? 'VRAM · discrete' : d.kind === 'unified_physical' ? 'Unified memory'
          : topology === 'shared' ? 'Shared system memory' : 'System RAM',
        totalBytes: total, usedBytes: used, freeBytes: free, freshness: total === null ? 'unknown' : fr.state,
        ageS: total === null ? null : fr.ageS, observedAt: (d.total_bytes && d.total_bytes.observed_at) || null,
        measured: total !== null, source: 'evidence',
      };
    });
    if (!domains.length) {
      /* No evidence document: draw the bays the topology implies, unmeasured. */
      const base = topology === 'unified' ? ['Unified memory'] : topology === 'discrete' ? ['VRAM · discrete', 'System RAM']
        : topology === 'shared' ? ['Shared system memory'] : ['Memory'];
      base.forEach(label => domains.push({ kind: null, pool: null, label, totalBytes: null, usedBytes: null,
        freeBytes: null, freshness: 'unknown', measured: false }));
    }
    /* Discrete machines: the VRAM bay (where a model resides) is drawn first. */
    domains.sort((x, y) => (y.kind === 'dedicated_vram' || y.label.startsWith('VRAM')) - (x.kind === 'dedicated_vram' || x.label.startsWith('VRAM')));
    return { topology, domains, source: mem ? 'evidence' : 'topology only' };
  }

  function nodeCatalog(reinsOps, id) {
    const rec = byId(reinsOps && reinsOps.nodes, 'node', id);
    if (!rec) return { read: false, models: [], ownership: null };
    return {
      read: true,
      models: list(rec.catalog && rec.catalog.models).map(m => ({
        id: m.id, display: m.display_name || m.alias || m.id, status: m.status || null,
        switchable: m.switchable === true, current: m.current === true, reason: m.reason || null,
        context: structuredContext(m.context),
      })),
      ownership: (rec.ownership && rec.ownership.ownership) || null,
      ownershipReason: (rec.ownership && rec.ownership.reason) || null,
      /* adapters/reins_ops records carry probed_at; the ownership verdict is only as fresh as that probe.
         When a record carries more than one time, the weakest (oldest / untimed / future) decides. */
      ownershipTimes: [rec.probed_at, rec.observed_at].filter(t => t !== undefined && t !== null),
      ownershipAt: rec.probed_at || rec.observed_at || null,
      machineState: (rec.machine && rec.machine.state) || null,
    };
  }

  /* ------------------------------------------------------------ doctor */
  /* R0.3 truth rule J: Doctor validity is decided by the PRODUCTION normaliser
     (static/doctor.js AINationDoctor.normalize) when it is loaded, otherwise by an identical
     strict check. A report that does not validate is MALFORMED; a read that failed is
     UNAVAILABLE; neither is ever "available with zero findings". */
  const DOCTOR_OVERALL = ['ATTENTION', 'CHECK', 'LIMITED', 'CLEAR'];
  function strictDoctorNormalize(report) {
    if (report && report.schema_version === 'DoctorReportV1' && report.read_only === true &&
        DOCTOR_OVERALL.includes(report.overall) && Array.isArray(report.findings) && Array.isArray(report.checks)) return report;
    if (report && report.read_only === true && report.doctor_contract && Array.isArray(report.findings)) {
      return { schema_version: 'DoctorReportV1', read_only: true, overall: DOCTOR_OVERALL.includes(report.severity) ? report.severity : 'LIMITED',
        as_of: report.observed_at || '', basis: report.basis || '', checks: Array.isArray(report.checks) ? report.checks : [],
        findings: report.findings.map(f => ({ code: f.code, remediation: f.remediation, inference_status: f.inference_status,
          severity: f.severity, owner: f.owner, title: f.inferred_diagnosis || f.observed_fact || f.code,
          recommendation: f.suggested_operator_action || '', why: f.why || '',
          facts: [f.observed_fact].concat(f.missing_unverified || []).filter(Boolean) })) };
    }
    throw new Error('Invalid Doctor report');
  }
  function doctorEmpty(state, why, run) {
    return { state, available: false, overall: null, asOf: null, findings: [], checks: [], basis: null, why, run: run || null };
  }
  function deriveDoctorRun(run) {
    if (!run) return null;
    if (run.__readError) return { state: 'UNAVAILABLE', why: run.__readError };
    if (typeof run !== 'object' || typeof run.state !== 'string') return { state: 'MALFORMED', why: 'run status did not validate' };
    return { state: run.state, runId: run.run_id || null, startedAt: run.started_at || null, completedAt: run.completed_at || null,
      errorCode: run.error_code || null, latestReportPresent: run.latest_report_present === true,
      latestReportRunId: run.latest_report_run_id || null, latestReportAt: run.latest_report_observed_at || null };
  }
  function normalizeDoctor(report, doctorApi, runDoc) {
    const run = deriveDoctorRun(runDoc);
    if (report === undefined || report === null) return doctorEmpty('NOT READ', 'Doctor report not read by this view', run);
    if (report.__readError) return doctorEmpty('UNAVAILABLE', 'Doctor read failed: ' + report.__readError, run);
    let n;
    try {
      n = (doctorApi && typeof doctorApi.normalize === 'function' ? doctorApi.normalize : strictDoctorNormalize)(report);
      if (!Array.isArray(n.findings) || n.findings.some(f => !f || SEVERITY_RANK[f.severity] === undefined || !Array.isArray(f.facts))) throw new Error('Invalid finding');
    } catch (e) {
      return doctorEmpty('MALFORMED', 'Doctor response did not validate (' + (e && e.message || 'invalid') + ')', run);
    }
    const findings = n.findings;
    return {
      state: 'AVAILABLE', available: true, overall: n.overall, asOf: n.as_of || null, basis: n.basis || null, run,
      validator: doctorApi && doctorApi.normalize ? 'AINationDoctor.normalize' : 'strict built-in check',
      checks: list(n.checks).map(c => ({ owner: c.owner || '—', state: c.state || 'UNKNOWN', detail: c.detail || '', observedAt: c.observed_at || null })),
      findings: findings.map((f, i) => ({
        id: 'f' + i + '-' + f.code, code: f.code, severity: SEVERITY_RANK[f.severity] !== undefined ? f.severity : 'INFO',
        owner: f.owner, title: f.title || f.code, recommendation: f.recommendation || '', why: f.why || '',
        facts: list(f.facts), remediation: (f.remediation && f.remediation.classification) || null,
        remediationId: (f.remediation && f.remediation.id) || null, inference: f.inference_status || null,
        anchor: { node: f.owner, part: String(f.code || '').startsWith('SUPERBRAIN') ? 'fabric'
          : (f.owner === 'EVIDENCE' ? 'log' : (DOCTOR_ANCHOR[f.code] || 'plate')) },
      })).sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]),
    };
  }

  /* ------------------------------------------------------------ fabric */
  const PLAN_RE = /\(([A-Z0-9_]+) draft -> ([A-Z0-9_]+) critic -> ([A-Z0-9_]+) revision\)/i;
  /* Superbrain result parity (R0.3). Terminal facts come only from job.fabric
     (adapters/ask._fabric_run_summary) and job.result / job.error. While a run is in flight the
     backend exposes NO per-stage progress and NO normalised critic verdict, so the stages are the
     PLANNED ROUTE from the route note and their live state is "LIVE STAGE NOT REPORTED". */
  const COMMIT_BASIS_TEXT = {
    REVISION_VERIFIED: 'revision C verified and committed',
    ORIGINAL_NO_ACTIONABLE_DEFECTS: 'critic found no actionable defects; original draft committed',
    ORIGINAL_REVIEW_INVALID: 'critic review invalid; original draft committed (degraded)',
    ORIGINAL_REVISION_REJECTED: 'revision rejected by its gate; original draft committed',
    ORIGINAL_REVISION_UNAVAILABLE: 'revision unavailable; original draft committed (degraded)',
    ORIGINAL_REVIEW_UNAVAILABLE: 'review unavailable; original draft committed (degraded)',
    PARTIAL: 'partial output committed', PANEL_INTEGRATED: 'panel integrated', PANEL_SINGLE_CANDIDATE: 'single panel candidate (degraded)',
  };
  function fabricResult(j, fab, roles) {
    if (!fab) return null;
    const topo = list(fab.topology);
    const byLetter = {};
    topo.forEach(a => { (byLetter[a.node] = byLetter[a.node] || []).push(a); });
    const letters = [...new Set(Object.keys(roles).concat(Object.keys(byLetter)).concat(Object.keys(fab.skipped || {})))];
    const stages = letters.map(l => {
      const atts = byLetter[l] || [];
      const last = atts[atts.length - 1] || null;
      const skipped = fab.skipped && fab.skipped[l] ? String(fab.skipped[l]) : null;
      return { letter: l, role: roles[l] || l, node: last ? (last.offer_node || null) : null, outcome: skipped ? 'SKIPPED' : last ? (last.outcome || 'UNKNOWN') : 'NOT RUN',
        skippedReason: skipped, model: last ? last.observed_model || null : null, attempts: atts.map(a => ({ attemptId: a.attempt_id || null,
          outcome: a.outcome || null, dispatch: a.dispatch_class || null, node: a.offer_node || null, model: a.observed_model || null, footprint: list(a.footprint) })) };
    });
    const commit = fab.commit ? { letter: fab.commit.node, basis: fab.commit.basis || null, basisText: COMMIT_BASIS_TEXT[fab.commit.basis] || fab.commit.basis || null,
      partial: fab.commit.partial === true, attemptId: fab.commit.attempt_id || null,
      node: (topo.find(a => a.attempt_id === fab.commit.attempt_id) || {}).offer_node || null } : null;
    const c = stages.find(s => s.letter === 'C');
    const revision = !c ? null : c.outcome === 'SKIPPED' ? 'skipped · ' + c.skippedReason
      : commit && commit.letter === 'C' ? 'committed' : commit && commit.basis === 'ORIGINAL_REVISION_REJECTED' ? 'ran · rejected by its gate'
      : c.outcome === 'NOT RUN' ? 'not run' : 'ran · ' + c.outcome.toLowerCase() + (commit ? ' · not committed' : '');
    /* R0.5a: run/task warnings are operator-visible Superbrain error metadata; they pass through the
       ONE authoritative sanitizer here so every display path (dock, provenance, inspector) inherits it. */
    const warnings = [...new Set(list(fab.warnings).concat(list(j.task_warnings)).concat(list(j.result && j.result.warnings)))].map(w => redactSecrets(w));
    return {
      schema: fab.schema || null, template: fab.template || null, accepted: fab.accepted ?? null, rejection: fab.rejection || null,
      state: fab.state || null, terminalCode: fab.terminal_code || null, stages, commit, revision, warnings,
      partial: !!(commit && commit.partial) || !!(j.result && j.result.possibly_truncated),
      lifecycleActions: fab.lifecycle_actions ?? null,
      deep: { authority: fab.authority ?? null, budgetArtifact: fab.budget_artifact_id || null, offersSeen: fab.offers_seen ?? null,
        labels: fab.labels || null, version: fab.version || null, caller: fab.caller || null },
    };
  }
  function deriveFabric(jobs, now) {
    const sb = list(jobs).filter(j => j && (j.selected_node === 'SUPERBRAIN' || j.mode === 'SUPERBRAIN'));
    if (!sb.length) return { active: null, last: null };
    sb.sort((a, b) => (toEpoch(b.created) || 0) - (toEpoch(a.created) || 0));
    const view = j => {
      const fab = j.fabric || (j.result && j.result.fabric) || null;
      const template = (fab && fab.template) || 'REFINE';
      const roles = FABRIC_ROLES[template] || {};
      const running = !TERMINAL_JOB.includes(j.state);
      const result = !running ? fabricResult(j, fab, roles) : null;
      const detail = list(j.stages).map(s => s.detail || '').find(d => PLAN_RE.test(d));
      const m = detail && detail.match(PLAN_RE);
      const planned = m ? [['A', m[1]], ['B', m[2]], ['C', m[3]]].map(([l, nd]) => ({ letter: l, role: roles[l] || l, node: nd.toUpperCase() })) : [];
      let stages, source, evidence;
      if (result && result.stages.length) {
        stages = result.stages.map(s => ({ letter: s.letter, role: s.role, node: s.node, outcome: s.outcome, model: s.model }));
        source = 'fabric run record (job.fabric.topology, terminal)'; evidence = 'terminal';
      } else if (planned.length) {
        stages = planned.map(s => ({ ...s, outcome: running ? 'LIVE STAGE NOT REPORTED' : 'UNKNOWN', model: null }));
        source = 'PLANNED ROUTE from the route note; /api/jobs reports no per-stage progress and no critic verdict while running'; evidence = 'planned';
      } else { stages = []; source = 'topology unknown'; evidence = 'none'; }
      const answerText = j.result && typeof j.result.answer === 'string' ? j.result.answer : null;
      return { jobId: j.id, state: j.state, running, template, stages, planned, source, evidence,
        created: j.created || null, prompt: j.prompt_preview || (j.prompt || '').slice(0, 400),
        routeNote: detail || null, result, answer: answerText, streamText: j.stream_text || j.stream_partial_text || null,
        error: j.error || null, elapsedMs: j.route_elapsed_ms ?? null,
        terminalCode: fab && fab.terminal_code || null, warnings: result ? result.warnings : list(fab && fab.warnings).map(w => redactSecrets(w)),
        lifecycleActions: fab ? fab.lifecycle_actions : null };
    };
    const active = sb.find(j => !TERMINAL_JOB.includes(j.state));
    const last = sb.find(j => TERMINAL_JOB.includes(j.state));
    return { active: active ? view(active) : null, last: last ? view(last) : null };
  }

  /* ------------------------------------------------------------ studio */
  /* R0.4 read states are kept apart; a failed read never collapses into "absent":
       NOT READ          no Studio read has completed yet (snapshot.studio missing)
       NOT IN THIS BUILD the Studio route does not exist here ({ absent: true }, e.g. HTTP 404)
       UNAVAILABLE       the read failed ({ statusError: reason })
       UNREADABLE        a body arrived that is not StudioProductStatusV1
       MOUNTED           a valid status body */
  function studioEmpty(readState, note) {
    return { mounted: false, readState, note, declared: [], nodes: {}, jobs: [], active: [], modes: {}, jobsRead: 'NOT READ', jobErrors: [] };
  }
  /* R0.5: presentation sanitisation for operator-visible error/reason strings. Credential VALUES are
     replaced; the key and scheme stay readable ("Authorization: Bearer [REDACTED]"). Ordinary text
     ("tokens per second", "authorization failed") is left alone: a value is redacted only after an
     Authorization key, a Bearer/Basic scheme word, or a credential-named key followed by ':' or '='. */
  const SECRET_KEY = '(?:access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|token|api[_-]?key|x-api-key|client[_-]?secret|secret|password|passwd|pwd)';
  function redactSecrets(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:(bearer|basic|token|digest|negotiate)\s+)?([^\s"',;&]+)/gi,
        (m, key, scheme) => key + (scheme ? scheme + ' ' : '') + '[REDACTED]')
      .replace(/\b(bearer|basic)\s+(?!\[REDACTED\])[A-Za-z0-9._~+\/=:-]{4,}/gi, '$1 [REDACTED]')
      .replace(new RegExp('\\b(' + SECRET_KEY + ')(["\']?\\s*[:=]\\s*["\']?)(?!\\[REDACTED\\])[^\\s"\'&,;]+', 'gi'), '$1$2[REDACTED]');
  }
  function boundedReason(r) { return redactSecrets(String(r || 'unknown error').replace(/[\r\n\t]+/g, ' ')).slice(0, 160); }
  /* R0.5a: THE Studio current/superseded reconciliation. One rule, one home.
     A Studio node's own FRESH busy report drives CURRENT presentation only while no authoritative
     negative observation of the same machine — machine NO REPLY / disabled / optional-off (reach
     tone off or red), or REINS configured but not answering — is newer than or EQUAL to it.
     Equal timestamps: the NEGATIVE wins. A genuinely newer Studio observation (a later node status
     time, or an observed progress change recorded by the Bay facade) makes Studio current again.
     Superseded busy evidence is returned as `superseded` (kept as history, never erased) and must
     not drive any current presentation. bay-model and bay-render both consume this ONE result;
     no renderer re-derives the rule. */
  function reconcileStudioActivity(job, items, reach, reinsUnavailable) {
    if (!job) return { current: null, superseded: null };
    const explicitNeg = reach.tone === 'off' || reach.tone === 'red' || reinsUnavailable === true;
    const negAt = toEpoch(reach.observedAt);
    const newerThanNegative = it => {
      const t = Math.max(toEpoch(it.at) ?? -Infinity, toEpoch(it.eventAt) ?? -Infinity);
      return negAt !== null && t !== -Infinity && t > negAt;
    };
    if (!explicitNeg || items.some(newerThanNegative)) return { current: job, superseded: null };
    const supersededBy = reach.tone === 'off' || reach.tone === 'red' ? reach.word : 'REINS did not answer';
    return { current: null, superseded: { node: job.node, jobId: job.jobId, mode: job.mode, state: job.state,
      lastObservedAt: job.observedAt || null, supersededBy, supersededAt: reach.observedAt || null } };
  }
  function deriveStudio(studio, sd, now) {
    if (studio === null || studio === undefined) return studioEmpty('NOT READ', 'Studio status has not been read yet.');
    if (studio.absent) return studioEmpty('NOT IN THIS BUILD', 'Studio is not in this build (no /api/studio/r0 route).');
    if (studio.statusError) return studioEmpty('UNAVAILABLE', 'Studio status unavailable: ' + boundedReason(studio.statusError) + '. Studio state is unknown, not absent.');
    const status = studio.status;
    if (!status || status.schema_version !== 'StudioProductStatusV1') return studioEmpty('UNREADABLE', 'Studio status unreadable (expected StudioProductStatusV1).');
    const safe = st => STUDIO_STATES.includes(st) ? st : 'UNKNOWN';
    const words = (code, detail) => !code ? (detail || '') : (sd && sd.codeText ? sd.codeText(code, detail) : code + (detail ? ' (' + detail + ')' : ''));
    const nodes = {};
    list(status.nodes).forEach(n => {
      const modes = {};
      ['image', 'video'].forEach(m => {
        const e = (n.modes || {})[m] || {};
        const state = safe(e.state);
        /* UNAVAILABLE only because this node is already busy with its own Studio job is expected, not a fault. */
        const expectedBusy = state === 'UNAVAILABLE' && ['GPU_BUSY', 'WAN_RESOURCE_LEASE_HELD'].includes(e.code) && !!(n.busy && n.busy.job_id);
        modes[m] = { mode: m, state, tone: expectedBusy ? 'dark' : STUDIO_TONE[state], code: e.code || null, text: words(e.code, e.detail),
          model: e.model || null, runtime: e.runtime || null, provider: e.provider_id || null };
      });
      const prod = n.production || null;
      nodes[n.node_id] = {
        node: n.node_id, reachable: n.reachable !== false, code: n.code || null, codeText: words(n.code, n.detail),
        gpu: n.gpu || null, vramTotalBytes: typeof n.vram_total_mib === 'number' ? n.vram_total_mib * MIB : null,
        vramFreeBytes: typeof n.vram_free_mib === 'number' ? n.vram_free_mib * MIB : null, observedAt: n.observed_at || null,
        modes, production: prod ? { readable: prod.readable !== false, state: prod.state || 'UNKNOWN', ready: prod.ready === true,
          modelId: prod.model_id || null, code: prod.code || null, codeText: words(prod.code, prod.detail) } : null,
        /* R0.3 truth rule K: a node's busy report is current only while its own observation is fresh. */
        busy: n.busy && n.busy.job_id && freshness(n.observed_at, now).state === 'fresh' ? { jobId: n.busy.job_id, mode: n.busy.mode, state: safe(n.busy.product_state), progress: n.busy.progress_detail || null } : null,
        busyStale: n.busy && n.busy.job_id && freshness(n.observed_at, now).state !== 'fresh' ? { jobId: n.busy.job_id, mode: n.busy.mode, state: safe(n.busy.product_state), freshness: freshness(n.observed_at, now).state } : null,
        freshness: freshness(n.observed_at, now).state,
        restoreRequired: !!(prod && STUDIO_RESTORE_CODES.includes(prod.code)),
      };
    });
    (status.declared_nodes || []).forEach(id => { if (!nodes[id]) nodes[id] = { node: id, reachable: false, code: 'UNKNOWN', codeText: 'declared but not in status', modes: {
      image: { mode: 'image', state: 'UNKNOWN', tone: 'unknown', text: '' }, video: { mode: 'video', state: 'UNKNOWN', tone: 'unknown', text: '' } }, production: null, busy: null, busyStale: null, freshness: 'unknown', restoreRequired: false }; });
    const jobs = list(studio.jobs && studio.jobs.jobs).map(j => {
      const v = sd && sd.jobView ? sd.jobView(j) : null;
      const p = j.provenance || {};
      const ts = p.timestamps || {};
      const disp = p.production_displacement || null;
      const state = safe(j.product_state);
      return { id: j.job_id, node: j.node_id, mode: j.mode, state, tone: STUDIO_TONE[state],
        terminal: v ? v.terminal : (state === 'COMPLETE' || state === 'FAILED'), progress: j.progress_detail || null,
        code: j.failure_code || null, failureText: v ? v.failureText : words(j.failure_code, j.failure_detail),
        at: ts.completed_at || ts.failed_at || ts.started_at || ts.queued_at || null, started: ts.started_at || ts.queued_at || null,
        model: p.model || null, provider: p.provider_id || null, sha256: p.sha256 || null, seed: p.seed ?? null,
        mediaAvailable: !!j.media_available, mediaUrl: j.media_url || null,
        displacement: disp ? { wasReady: disp.production_was_ready ?? null, modelId: disp.production_model_id || null,
          stopped: disp.stopped ?? null, restored: disp.restored ?? null, verified: disp.production_ready_verified ?? null } : null,
        restoreFailed: STUDIO_RESTORE_CODES.includes(j.failure_code),
        provenance: v ? v.provenance : null };
    });
    /* The generating machine is the node whose own status reports the job as busy. */
    /* An active Studio job needs the node's own FRESH busy report AND a non-terminal job record
       (if the job list has the job). An old job that still says GENERATING is never active. */
    const active = Object.values(nodes).filter(n => n.busy && n.reachable !== false).map(n => {
      const j = jobs.find(x => x.id === n.busy.jobId) || null;
      if (j && j.terminal) return null;
      return { node: n.node, jobId: n.busy.jobId, mode: n.busy.mode, state: n.busy.state, progress: n.busy.progress, observedAt: n.observedAt || null,
        model: (n.modes[n.busy.mode] || {}).model || (j && j.model) || null,
        provider: (n.modes[n.busy.mode] || {}).provider || (j && j.provider) || null, job: j };
    }).filter(Boolean);
    const modes = {};
    Object.entries(status.modes || {}).forEach(([m, a]) => { modes[m] = { state: safe(a.state), selected: a.selected_node || null,
      reason: a.selection_reason || '', compatible: list(a.compatible_nodes) }; });
    /* job list read state: whole-read failure, and per-node errors from StudioProductJobsV1.errors */
    const jobsRead = studio.jobsError ? 'UNAVAILABLE' : studio.jobs && studio.jobs.schema_version === 'StudioProductJobsV1' ? 'OK' : studio.jobs ? 'UNREADABLE' : 'NOT READ';
    const jobErrors = list(studio.jobs && studio.jobs.errors).map(e => ({ node: e.node_id || null, code: e.code || 'ERROR', http: e.http ?? null }));
    return { mounted: true, readState: 'MOUNTED', declared: list(status.declared_nodes), nodes, jobs, active, modes, jobsRead,
      jobsError: studio.jobsError ? boundedReason(studio.jobsError) : null, jobErrors,
      derive: sd ? 'AINationStudioDerive' : 'built-in fallback (codes shown verbatim)' };
  }

  /* ------------------------------------------------------------ models */
  function runtimeFromPath(p) {
    const s = String(p || '').toLowerCase();
    if (s.endsWith('.gguf')) return { name: 'llama.cpp (GGUF)', basis: 'derived from file extension' };
    if (s.includes('mlx')) return { name: 'MLX', basis: 'derived from path' };
    return { name: 'UNKNOWN', basis: 'no runtime recorded' };
  }

  function deriveShelf(snapshot, nodeViews) {
    const byKey = new Map();
    const add = (id, patch) => {
      if (!id) return;
      const m = byKey.get(id) || { id, display: id, sources: [], fileBytes: null, sha256: null, path: null,
        quantization: null, architecture: null, catalogStatus: null, knownGood: null, runtime: null, perNode: {} };
      Object.assign(m, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined && v !== null)));
      byKey.set(id, m);
      return m;
    };
    list(snapshot.catalog && snapshot.catalog.models).forEach(c => {
      const m = add(c.id, { display: c.display || c.id, fileBytes: typeof c.bytes === 'number' ? c.bytes : null,
        sha256: c.sha256 || null, path: c.path || null, quantization: c.quantization || null,
        architecture: c.architecture || null, catalogStatus: c.status || null,
        knownGood: typeof c.known_good === 'boolean' ? c.known_good : null });
      m.sources.push('evidence catalog');
      m.runtime = runtimeFromPath(c.path);
    });
    nodeViews.forEach(nv => {
      nv.catalog.models.forEach(cm => {
        const m = add(cm.id, { display: cm.display });
        m.sources.push('REINS ' + nv.id);
        if (!m.runtime) m.runtime = { name: 'UNKNOWN', basis: 'REINS profile; runtime not exposed by /api/reins-ops' };
      });
      if (nv.model.id) {
        const m = add(nv.model.id, {});
        if (!m.sources.includes('served on ' + nv.id)) m.sources.push('served on ' + nv.id);
        if (!m.runtime) m.runtime = { name: 'UNKNOWN', basis: 'observed serving id only' };
      }
    });
    const models = [...byKey.values()];
    models.forEach(m => {
      nodeViews.forEach(nv => {
        const listed = nv.catalog.models.find(x => x.id === m.id) || null;
        const serving = nv.model.id === m.id;
        let verdict = 'UNKNOWN', tone = 'unknown';
        const reasons = [];
        const pools = nv.memory.domains.filter(d => d.measured);
        const largest = pools.reduce((a, d) => Math.max(a, d.totalBytes), 0);
        /* R0.4: the served alias has its own age; only a FRESH endpoint observation says SERVING */
        if (serving && nv.model.served && nv.model.served.freshness === 'fresh' && !nv.untrusted) { verdict = 'SERVING'; tone = 'blue'; reasons.push('observed serving this id (fresh)'); }
        else if (serving) { verdict = 'LAST SERVED · ' + (nv.model.served ? nv.model.served.freshness : 'unknown').toUpperCase(); tone = 'unknown'; reasons.push('last observed serving this id; observation not fresh'); }
        else if (listed && listed.status === 'UNSUPPORTED_RUNTIME') { verdict = 'RUNTIME REFUSED'; tone = 'red';
          reasons.push(listed.reason || 'REINS reports UNSUPPORTED_RUNTIME'); }
        else if (m.fileBytes !== null && pools.length && m.fileBytes > largest) { verdict = 'FILE EXCEEDS MEASURED POOL'; tone = 'red';
          reasons.push('file ' + gibText(m.fileBytes) + ' > largest measured pool ' + gibText(largest)); }
        else if (listed) { verdict = 'LISTED BY REINS'; tone = 'dark'; reasons.push('REINS catalog status ' + (listed.status || 'UNKNOWN')); }
        else {
          const vram = pools.find(d => d.kind === 'dedicated_vram');
          if (m.fileBytes !== null && vram && m.fileBytes > vram.totalBytes) {
            verdict = 'EXCEEDS VRAM'; tone = 'amber';
            reasons.push('file ' + gibText(m.fileBytes) + ' > measured VRAM ' + gibText(vram.totalBytes) + '; full GPU residency impossible, partial offload not proven');
          }
        }
        if (verdict === 'UNKNOWN' || verdict === 'LISTED BY REINS') {
          reasons.push('load footprint: no validated estimator (evidence_api fit)');
          reasons.push('runtime compatibility: not proven for this node and exact model');
          if (!pools.length) reasons.push('memory capacity not measured on ' + nv.id);
        }
        if (nv.reach.word === 'UNKNOWN') reasons.push(nv.id + ' state is UNKNOWN');
        m.perNode[nv.id] = { verdict, tone, reasons, listed: !!listed, listedStatus: listed ? listed.status : null,
          ghostBytes: m.fileBytes, ghostScaled: m.fileBytes !== null && pools.length > 0 };
      });
    });
    return { models, note: 'KNOWN models: listed by the evidence catalog, by REINS, or observed served. Ownership is not proven here. Fit is evidence, not admission: FILE SIZE is a LOWER BOUND, never runtime memory use; KV cache and runtime overhead are unknown.' };
  }

  /* ------------------------------------------------------------ build */
  /* ------------------------------------------------------------ task participation (R0.3)
     Three levels, from evidence only:
       potential  every other machine: a dark conduit. Eligibility is never drawn as energy.
       planned    the task NAMES this machine but nothing proves it is working yet:
                  a Superbrain route note (live stage not reported), or an Auto Route selection
                  that has not produced output. Dim, dashed, no pulse.
       confirmed  current evidence that this machine is doing this task's work now:
                  the Studio node's own FRESH busy report for a non-terminal job, or an Auto Route
                  job on this node whose answer is arriving (observed by this browser, fresh).
     A travelling pulse is drawn only for confirmed participation with a live event: Studio
     progress reported fresh, or answer text that grew within the freshness window.
     Never energised: a planned route, a generic REINS busy flag, an old Studio job, a stale or
     untimed value, or a machine that is merely eligible. */
  function taskEvidence(snapshot, fabric, studio, now) {
    const planned = new Map(), confirmed = new Map();
    const put = (m, id, label, source, extra) => { if (!id) return; const p = m.get(id) || { labels: [], sources: [], pulse: false, items: [] };
      if (!p.labels.includes(label)) p.labels.push(label); if (!p.sources.includes(source)) p.sources.push(source);
      p.items.push(Object.assign({ label, source }, extra || {}));
      if (extra && extra.pulse) p.pulse = true; m.set(id, p); };
    if (fabric.active) fabric.active.planned.forEach(s => put(planned, s.node, s.letter + ' ' + s.role, 'Superbrain ' + fabric.active.jobId + ' · planned route (live stage not reported)'));
    const track = snapshot.jobTrack || {};
    list(snapshot.jobs).forEach(j => {
      if (!j || TERMINAL_JOB.includes(j.state) || j.mode === 'SUPERBRAIN' || j.selected_node === 'SUPERBRAIN') return;
      const sel = j.task_result && j.task_result.selection || {};
      const nodeId = sel.node || j.selected_node || null;
      if (!nodeId) return;
      const t = track[j.id] || {};
      const obs = freshness(t.observedAt, now);
      const grew = freshness(t.grewAt, now);
      const text = String(j.stream_text || '');
      const streaming = (j.stream_status === 'STREAMING' || text.length > 0) && obs.state === 'fresh';
      /* R0.4: a pulse is an observed EVENT: the facade saw this text before and then saw it grow
         (grewAt). First sight of retained text sets a baseline only. */
      if (streaming) put(confirmed, nodeId, 'ANSWERING', 'task ' + j.id + ' · answer arriving (observed ' + ageText(obs.ageS) + ' ago)',
        { kind: 'task', pulse: grew.state === 'fresh', eventAt: grew.state === 'fresh' ? t.grewAt : null });
      else put(planned, nodeId, 'SELECTED', 'task ' + j.id + ' · selected, no output observed yet');
    });
    /* Studio pulse: the progress value must have been observed and then observed to CHANGE
       (snapshot.studioTrack, recorded by the Bay facade). An unchanged string is not an event. */
    const stTrack = snapshot.studioTrack || {};
    if (studio.mounted) studio.active.forEach(a => {
      const t = stTrack[a.node] || {};
      const changed = t.jobId === a.jobId && t.progress === a.progress && freshness(t.changedAt, now).state === 'fresh';
      put(confirmed, a.node, 'STUDIO ' + String(a.mode || '').toUpperCase(), 'Studio ' + a.jobId + ' · node reports busy (fresh)',
        { kind: 'studio', pulse: changed, eventAt: changed ? t.changedAt : null, at: a.observedAt || null });
    });
    return { planned, confirmed };
  }

  /* A context is a structured positive integer already on the record.
     Display-name prose is never scanned for a number. */
  function structuredContext(value) {
    return typeof value === 'number' && isFinite(value) && value > 0 && Math.floor(value) === value ? value : null;
  }
  function configuredContextOf(catalog, engine, model) {
    const rows = (catalog && catalog.models) || [];
    const want = [engine.loadedProfile, engine.loadedModel, model && model.served && model.served.id].filter(Boolean);
    let row = null;
    for (let i = 0; i < want.length && !row; i++) row = rows.find(m => m.id === want[i]) || null;
    if (!row) row = rows.find(m => m.current === true) || null;
    return row ? structuredContext(row.context) : null;
  }
  function gpuNumber(bytes) {
    const tenths = Math.round((bytes / GIB) * 10) / 10;
    if (Math.abs(tenths - Math.round(tenths)) < 1e-9) return String(Math.round(tenths));
    return tenths.toFixed(1);
  }
  /* Whole-device telemetry only. Never a per-worker or per-process share.
     One decimal so 11.4 stays 11.4. The memory meter keeps its own rounding. */
  function wholeGpuLine(memory) {
    const d = ((memory && memory.domains) || []).find(x => x.kind === 'dedicated_vram' || (x.label && String(x.label).indexOf('VRAM') === 0));
    if (!d || !d.measured || typeof d.usedBytes !== 'number' || typeof d.totalBytes !== 'number' || d.totalBytes <= 0) return 'Whole GPU not measured';
    return 'Whole GPU ' + gpuNumber(d.usedBytes) + ' / ' + gpuNumber(d.totalBytes) + ' GB used';
  }
  function modelContextLine(model) {
    const name = model.served && model.served.id ? model.served.id : (model.loaded && (model.loaded.id || model.loaded.profile)) || null;
    const served = model.servedContext != null ? ('served ctx ' + model.servedContext) : 'served context not observed';
    const configured = model.configuredContext != null ? ('configured ctx ' + model.configuredContext) : null;
    return [name ? ('serves ' + name) : 'no served model observed', served, configured].filter(Boolean).join(' · ');
  }
  /* Optional settled observation already on the node body. This is not a client
     of any operating-state route, and desired_mode is not evidence. */
  const MODE_OBSERVED = ['NORMAL', 'PAUSE', 'UNLOADED', 'DEGRADED', 'UNKNOWN'];
  const MODE_TRANSITION = ['PAUSING', 'RESUMING', 'SWITCHING', 'QUALIFYING', 'IDLE', 'FAILED'];
  function readOperatingMode(raw, now) {
    const os = raw && (raw.operating_state || (raw.reins && raw.reins.operating_state));
    if (!os || typeof os !== 'object' || Array.isArray(os)) return null;
    if (typeof os.observed_mode !== 'string' || MODE_OBSERVED.indexOf(os.observed_mode) < 0) return null;
    if (os.transition_state != null && (typeof os.transition_state !== 'string' || MODE_TRANSITION.indexOf(os.transition_state) < 0)) return null;
    const fr = freshness(os.observed_at, now);
    return { observed: os.observed_mode, transition: os.transition_state || null,
      selectedProfile: os.selected_profile && os.selected_profile.profile_id || null, residencyState: os.residency_state || null,
      observedAt: os.observed_at || null, freshness: fr.state, fresh: fr.state === 'fresh' };
  }
  function servedVerified(model, reach) {
    return !!(model.served && model.served.id && model.kind === 'loaded'
      && reach.freshness === 'fresh' && reach.word === 'ANSWERING' && reach.endpointAnswered !== false
      && model.served.freshness === 'fresh');
  }
  /* STOPPED + fresh NOTHING_RUNNING + no live managed pid + no served model.
     IDLE, an empty task list, and a dark busy lamp are not this proof. */
  function workerAbsent(engine, owner, model) {
    if (engine.state !== 'STOPPED' || engine.freshness !== 'fresh' || engine.healthy !== false) return false;
    if (engine.pid && engine.pidAlive === true) return false;
    if (model.served && model.served.id) return false;
    return owner.raw === 'NOTHING_RUNNING' && owner.freshness === 'fresh';
  }
  function packResidency(extra, code, label, tone, line) {
    return Object.assign({ code: code, label: label, tone: tone, line: line, qualifier: null }, extra);
  }
  /* Future RE Lab demand leasing can project through this map. buildView does
     not call it and does not start a lease or a timer. */
  function projectLeasePhase(phase) {
    if (phase === 'WORKING') return { code: null, qualifier: null };
    if (phase === 'KEEPING_WARM') return { code: 'LOADED_IDLE', qualifier: 'KEEPING WARM' };
    if (phase === 'UNLOADED') return { code: 'UNLOADED', qualifier: null };
    return null;
  }
  function deriveResidency(raw, reach, engine, model, memory, owner, now) {
    const mode = readOperatingMode(raw, now);
    const gpu = wholeGpuLine(memory);
    const facts = modelContextLine(model);
    const resident = 'MODEL RESIDENT · ' + gpu;
    const absent = 'NO MANAGED WORKER · ' + gpu;
    const meta = { mode: mode ? { observed: mode.observed, transition: mode.transition, freshness: mode.freshness } : null,
      servedContext: model.servedContext, configuredContext: model.configuredContext, gpu: gpu };
    const stale = reach.freshness !== 'fresh' || reach.word === 'UNKNOWN'
      || (engine.state !== 'NOT CONFIGURED' && engine.freshness !== 'fresh');
    if (stale) return packResidency(meta, 'UNKNOWN_STALE', 'UNKNOWN / STALE', 'unknown', facts + ' · residency unverified · ' + gpu);
    if (mode && mode.fresh) {
      if (mode.transition === 'PAUSING') return packResidency(meta, 'RELEASING', 'RELEASING', 'blue', facts + ' · ' + gpu);
      if (mode.transition === 'RESUMING') return packResidency(meta, 'LOADING', 'LOADING', 'blue', facts + ' · ' + gpu);
      if (mode.transition === 'SWITCHING' || mode.transition === 'QUALIFYING') return packResidency(meta, mode.transition, mode.transition, 'blue', facts + ' · ' + gpu);
      if (mode.observed === 'PAUSE' && (mode.transition === 'IDLE' || mode.transition === null)) return packResidency(meta, 'PAUSED', 'PAUSED', 'amber', (servedVerified(model, reach) ? facts + ' · ' + resident : 'no served model observed · ' + absent));
      if (mode.transition === 'FAILED') return packResidency(meta, 'FAILED_DEGRADED', 'FAILED / DEGRADED', 'amber', facts + ' · ' + gpu);
      if (mode.residencyState === 'STARTING') return packResidency(meta, 'LOADING', 'LOADING', 'blue', facts + ' · ' + gpu);
      if (mode.residencyState === 'RELEASING') return packResidency(meta, 'RELEASING', 'RELEASING', 'blue', facts + ' · ' + gpu);
      if (mode.observed === 'DEGRADED') return packResidency(meta, 'FAILED_DEGRADED', 'FAILED / DEGRADED', 'amber', facts + ' · ' + gpu);
      if (mode.observed === 'UNLOADED' && mode.transition === 'IDLE') return packResidency(meta, 'UNLOADED', 'UNLOADED', 'dark', (mode.selectedProfile || 'Selected profile not reported') + ' selected · not resident · ' + gpu);
    }
    if (engine.state === 'STARTING' || engine.state === 'LOADING' || reach.word === 'LOADING') return packResidency(meta, 'LOADING', 'LOADING', 'blue', facts + ' · ' + gpu);
    if (engine.state === 'STOPPING' || engine.state === 'RELEASING') return packResidency(meta, 'RELEASING', 'RELEASING', 'blue', facts + ' · ' + gpu);
    if (engine.state === 'ERROR' || reach.word === 'DEGRADED' || (engine.healthy === false && engine.state !== 'STOPPED')) return packResidency(meta, 'FAILED_DEGRADED', 'FAILED / DEGRADED', 'amber', facts + ' · ' + gpu);
    if (servedVerified(model, reach) && engine.busy === true) return packResidency(meta, 'BUSY_GENERATING', 'BUSY · GENERATING', 'blue', facts + ' · ' + resident);
    if (servedVerified(model, reach) && engine.state === 'READY' && engine.notBusy === true) return packResidency(meta, 'LOADED_IDLE', 'LOADED · IDLE', 'dark', facts + ' · ' + resident);
    if (workerAbsent(engine, owner, model)) return packResidency(meta, 'UNLOADED', 'UNLOADED', 'dark', 'no served model observed · ' + absent);
    return packResidency(meta, 'UNKNOWN_STALE', 'UNKNOWN / STALE', 'unknown', facts + ' · residency unverified · ' + gpu);
  }

  /* ------------------------------------------------------------ R2: REINS operator controls
     Start / Stop / Status on the machine plate. The ONLY authority is adapters/reins_ops: its record
     carries `controls[action] = { allowed, reason }` computed by the backend's refusal ladder (REINS
     reachability, authentication, backend capability, busy operation, engine state, ownership). The Bay
     never widens that answer; it only narrows it when its own view is not current:
       * no /api/reins-ops record, or the last read failed          -> disabled, says why
       * the record is not fresh by the shared rule (> 30 s, future) -> disabled, "refresh first"
       * a lifecycle operation is running (Bay or anyone else)        -> disabled
     Restart is not offered: its target after a fleet model selection is REINS's configured default,
     which the record cannot confirm is the model now running (see EQUIPMENT-BAY-R2.md). */
  const OPS_ACTIONS = ['start', 'stop'];
  const OP_TERMINAL = ['COMPLETE', 'FAILED', 'REFUSED'];
  function deriveOps(snapshot, id, now) {
    const ro = snapshot.reinsOps;
    const local = (snapshot.opsLocal || {})[id] || null;
    const readError = snapshot.reinsOpsError || null;
    const direct = ro ? byId(ro.direct_nodes, 'node', id) : null;
    const rec = ro ? byId(ro.nodes, 'node', id) : null;
    const op = local ? {
      action: local.action, state: local.state, id: local.opId || null, reason: local.reason ? boundedReason(local.reason) : null,
      checks: list(local.checks).map(c => ({ name: String(c.name || ''), ok: c.ok === true, detail: boundedReason(c.detail || '') })),
      verified: local.verified === true, terminal: OP_TERMINAL.includes(local.state), at: local.at || null,
      envLabel: local.environmentLabel ? String(local.environmentLabel) : null,
    } : null;
    const base = { op, readError: readError ? boundedReason(readError) : null };
    if (direct && !rec) return Object.assign(base, { mode: 'DIRECT', word: 'DIRECT', tone: 'unknown', text: boundedReason(direct.reason || direct.presentation || 'operator managed'), controls: null });
    if (!rec) return Object.assign(base, { mode: 'NONE', word: ro ? 'NO REINS RECORD' : 'NOT READ', tone: 'unknown',
      text: readError ? 'REINS operations read failed: ' + boundedReason(readError) : ro ? 'REINS operations lists no record for this machine' : 'REINS operations not read yet', controls: null });
    const fr = freshness(rec.probed_at, now);
    const reinsState = rec.reins && rec.reins.state || 'UNKNOWN';
    const engine = rec.engine || {};
    const own = rec.ownership && rec.ownership.ownership || 'UNKNOWN';
    const busyOp = rec.controls && rec.controls.busy_operation || null;
    const running = !!(op && !op.terminal) || !!busyOp;
    const narrow = readError ? 'the last REINS operations read failed — state unknown'
      : fr.state === 'stale' ? 'status is ' + ageText(fr.ageS) + ' old — refresh before acting'
      : fr.state === 'unknown' ? 'status time ' + (fr.reason || 'unknown') + ' — refusing to act'
      : running ? 'a lifecycle operation is running on this machine' : null;
    const controls = {};
    OPS_ACTIONS.forEach(a => {
      const c = rec.controls && rec.controls[a];
      const backend = c && typeof c.allowed === 'boolean' ? { allowed: c.allowed, reason: boundedReason(c.reason || '') } : { allowed: false, reason: 'REINS operations did not state whether ' + a + ' is allowed' };
      controls[a] = narrow ? { allowed: false, reason: narrow, backend } : Object.assign({ backend }, backend);
    });
    const sw = rec.controls && rec.controls.switch;
    const ownWord = own === 'CONFIRMED' ? 'OWNED' : own === 'NOTHING_RUNNING' ? 'NOTHING RUNNING' : own === 'REFUSED' ? 'NOT OWNED' : 'OWNER UNKNOWN';
    const ownTone = own === 'CONFIRMED' ? 'dark' : own === 'NOTHING_RUNNING' ? 'off' : own === 'REFUSED' ? 'amber' : 'unknown';
    const engState = String(engine.state || 'UNKNOWN');
    const engTone = fr.state !== 'fresh' ? 'unknown' : engState === 'READY' ? 'dark' : engState === 'ERROR' ? 'red' : (engState === 'STARTING' || engState === 'LOADING') ? 'blue' : engState === 'STOPPED' ? 'off' : 'unknown';
    const reinsTone = fr.state !== 'fresh' ? 'unknown' : reinsState === 'AUTHENTICATED' || reinsState === 'AUTH_DISABLED' ? 'dark' : reinsState === 'AUTH_FAILED' || reinsState === 'UNREACHABLE' ? 'red' : 'amber';
    return Object.assign(base, {
      mode: 'REINS', freshness: fr.state, ageS: fr.ageS, probedAt: rec.probed_at || null,
      reinsState, reinsTone, engineState: engState, engineTone: engTone, ownership: own, ownWord, ownTone,
      ownReason: rec.ownership && rec.ownership.reason ? boundedReason(rec.ownership.reason) : null,
      foreign: own === 'REFUSED' || list(engine.unmanaged_pids).length > 0,
      startTarget: engine.configured_default_model || null, loaded: engine.loaded_model || null,
      busyOp, running, controls,
      switchable: sw && typeof sw.allowed === 'boolean' ? { allowed: sw.allowed && !narrow, reason: boundedReason(narrow || sw.reason || '') } : { allowed: false, reason: 'REINS operations did not state switch availability' },
    });
  }

  /* ------------------------------------------------------------ M1 adaptive node (R0)
     One physical machine (fleet id unchanged), several boot environments. The backend
     (adapters/node_environment) resolves ONE coherent result per refresh round from every
     configured endpoint; the Bay only presents it and NARROWS it further by its own clock:
     a confirmation older than the configured window is shown as STALE, never as current.
     Header word: the environment label (MAC / OMARCHY) only while freshly confirmed; otherwise
     "<physical> · <state>". The last confirmed environment is history, never current. Data
     observed through the macOS endpoint (served model, REINS profiles, lamps) is never
     presented as current while another environment is active; it is labelled as macOS. */
  const ENV_STATES = ['MACOS_CONFIRMED', 'WINDOWS_CONFIRMED', 'LINUX_CONFIRMED', 'OFFLINE', 'UNKNOWN', 'CONFLICT', 'STALE'];
  /* CC R0 dual-boot generalization: the environment bound to the node's reins_url (macOS on the M1,
     Windows on the MSI) is the dispatch (primary) environment and keeps today's card; any other
     confirmed environment is status only. Words come from configuration, never from the node id. */
  const PLATFORM_WORD = { macos: 'macOS', windows: 'Windows', linux: 'Linux' };
  function dispatchWord(endpoints) {
    const d = Object.keys(endpoints || {}).map(k => endpoints[k]).find(x => x && x.dispatch === true);
    return (d && PLATFORM_WORD[d.platform]) || 'macOS';
  }
  function titleWord(label) {
    const s = String(label || '');
    return s ? s.charAt(0) + s.slice(1).toLowerCase() : '';
  }
  function deriveEnvironment(snapshot, id, now) {
    const ro = snapshot && snapshot.reinsOps;
    if (!ro) return null;
    const rec = byId(ro.nodes, 'node', id) || byId(ro.direct_nodes, 'node', id);
    const e = rec && rec.environment;
    if (!e || typeof e !== 'object') return null;
    let state = ENV_STATES.includes(e.state) ? e.state : 'UNKNOWN';
    const fresh = typeof e.fresh_s === 'number' && e.fresh_s > 0 ? e.fresh_s : STALE_SECONDS;
    const evaluated = toEpoch(e.evaluated_at);
    let ageS = null;
    let history = e.history && typeof e.history === 'object'
      ? { label: String(e.history.label || ''), env: e.history.environment || null,
          ageS: typeof e.history.age_s === 'number' ? e.history.age_s + (evaluated !== null && now !== null ? Math.max(0, now - evaluated) : 0) : null }
      : null;
    let reason = boundedReason(e.reason || '');
    if (/_CONFIRMED$/.test(state)) {
      const future = evaluated !== null && now !== null && evaluated > now;
      ageS = typeof e.identity_age_s === 'number' && evaluated !== null && now !== null && !future
        ? e.identity_age_s + Math.max(0, now - evaluated) : null;
      if (ageS === null || ageS > fresh) {
        history = { label: String(e.label || ''), env: e.current || null, ageS };
        reason = ageS === null ? 'confirmation time unknown' : 'last confirmation is ' + ageText(ageS) + ' old';
        state = 'STALE';
      }
    }
    const confirmed = /_CONFIRMED$/.test(state);
    const physical = e.physical && typeof e.physical === 'object' ? e.physical : {};
    const physLabel = String(physical.label || 'M1');
    const endpoints = e.endpoints && typeof e.endpoints === 'object' ? e.endpoints : {};
    const cur = confirmed ? endpoints[e.current] || null : null;
    return {
      state, confirmed, current: confirmed ? e.current : null, label: confirmed ? String(e.label || '') : null,
      word: confirmed ? String(e.label || physLabel) : physLabel + ' · ' + state,
      physicalLabel: physLabel, physicalMachine: physical.machine ? String(physical.machine) : null,
      runtime: confirmed && e.runtime ? String(e.runtime) : null,
      macos: state === 'MACOS_CONFIRMED', linux: state === 'LINUX_CONFIRMED', windows: state === 'WINDOWS_CONFIRMED',
      primary: confirmed && !!(cur && cur.dispatch === true), dispatchName: dispatchWord(endpoints),
      labelWord: confirmed ? titleWord(e.label) : null,
      admission: confirmed ? String(e.control_admission || 'NOT_ADMITTED') : 'NOT_ADMITTED',
      facts: cur && cur.facts && typeof cur.facts === 'object' ? cur.facts : {},
      endpoints, history, reason, ageS, fresh,
      tone: state === 'CONFLICT' ? 'amber' : confirmed ? 'dark' : state === 'OFFLINE' ? 'off' : 'unknown',
    };
  }
  function envFactsLine(f) {
    const parts = [];
    if (f.os || f.os_name) parts.push(String(f.os || f.os_name));
    if (f.architecture) parts.push(String(f.architecture));
    if (f.backend) parts.push('backend ' + String(f.backend));
    if (f.engine_state) parts.push('engine ' + String(f.engine_state));
    if (f.gpu_driver) parts.push('GPU driver ' + String(f.gpu_driver) + ' (not a Vulkan qualification)');
    return parts.length ? parts.join(' · ') : 'no telemetry reported';
  }
  function applyEnvironment(n, env) {
    n.env = env;
    if (!env) return;
    n.name = env.word;
    const hist = env.history && env.history.label ? 'last ' + env.history.label + (env.history.ageS !== null ? ' · ' + ageText(env.history.ageS) + ' ago' : '') : 'no environment confirmed yet';
    n.machineLines = [env.physicalMachine || n.machineLines[0] || '', env.confirmed ? (env.runtime || env.label) : env.state + ' · ' + hist];
    n.dispatchName = env.dispatchName;
    if (env.primary || env.macos) return;      /* dispatch environment confirmed: today's card, unchanged below the header */
    /* Not the dispatch environment: nothing observed through its endpoint may read as current. */
    const dn = env.dispatchName || 'macOS';
    n.capabilities = [];
    n.macosNotCurrent = true;
    n.lamps.forEach(l => { if (['link', 'engine', 'identity', 'busy', 'drift'].includes(l.key)) { l.why = dn + ' endpoint · ' + l.why; if (l.tone !== 'dark') l.tone = 'unknown'; l.stale = true; } });
    const op = n.ops ? n.ops.op : null;
    const readError = n.ops ? n.ops.readError : null;
    n.reinsNote = env.linux ? 'Linux REINS answered · status only · control ' + env.admission
      : dn + ' REINS · environment ' + env.state + ' · no controls';
    if (env.linux) {
      n.ops = { mode: 'ENV', word: 'STATUS ONLY', tone: 'off', op, readError, controls: null,
        text: 'Linux control ' + env.admission + ' for this machine', facts: envFactsLine(env.facts) };
      n.work = { tone: 'dark', head: env.label || 'OMARCHY', text: 'Linux · engine ' + String(env.facts.engine_state || 'state not reported') + ' · status only' };
      n.sticker = { tone: 'off', text: (env.label || 'OMARCHY') + ' · CONTROL NOT ADMITTED' };
      return;
    }
    n.ops = { mode: 'ENV', word: env.state, tone: env.tone, op, readError, controls: null,
      text: 'environment ' + env.state + (env.reason ? ': ' + env.reason : '') + ' — no controls', facts: hist };
    n.sticker = { tone: env.tone, text: env.word + (env.history && env.history.label ? ' · LAST ' + env.history.label : '') };
    if (n.work && n.work.text) n.work = { tone: n.work.tone === 'dark' ? 'unknown' : n.work.tone, head: n.work.head, text: dn + ' inference (direct): ' + n.work.text };
  }

  function buildView(snapshot, opts) {
    snapshot = snapshot || {};
    opts = opts || {};
    const now = toEpoch(opts.now || snapshot.now) ?? null;
    const nodesDoc = snapshot.nodes || {};
    const doctor = normalizeDoctor(snapshot.doctor, opts.doctorApi || (typeof self !== 'undefined' && self.AINationDoctor) || null, snapshot.doctorRun);
    const fabric = deriveFabric(snapshot.jobs, now);
    /* R0.4: a previous completed Superbrain run read from history (GET /api/jobs) when this console holds
       none. It is labelled historical and is NEVER used for participation, roles, energy or busy. */
    fabric.history = null;
    if (!fabric.active && !fabric.last && snapshot.historicalJob && TERMINAL_JOB.includes(snapshot.historicalJob.state)) {
      const h = deriveFabric([snapshot.historicalJob], now).last;
      if (h) fabric.history = Object.assign(h, { historical: true, readAt: snapshot.historicalReadAt || null });
    }
    const studio = deriveStudio(snapshot.studio, opts.studioDerive || (typeof self !== 'undefined' && self.AINationStudioDerive) || null, now);
    const evByNode = id => byId(snapshot.evidence && snapshot.evidence.nodes, 'node_id', id);
    const ev = taskEvidence(snapshot, fabric, studio, now);

    /* R0.3 truth rule L: no readable fleet snapshot is UNKNOWN, never "quiet". */
    const fleetNodes = list(nodesDoc.nodes);
    const fleet = snapshot.nodes === null || snapshot.nodes === undefined ? { evidence: 'NONE', why: snapshot.nodesError ? 'fleet read failed: ' + boundedReason(snapshot.nodesError) : 'no fleet snapshot has been read' }
      : !Array.isArray(nodesDoc.nodes) ? { evidence: 'NONE', why: 'fleet snapshot unreadable (no nodes list)' }
      : !fleetNodes.length ? { evidence: 'NONE', why: 'fleet snapshot is empty' }
      : { evidence: 'PRESENT', why: null };
    /* R0.4: a fresh read failure after a cached success stays visible; nodes then age out on their own times */
    if (fleet.evidence === 'PRESENT' && snapshot.nodesError) fleet.readError = boundedReason(snapshot.nodesError);

    const nodeViews = fleetNodes.filter(n => n && typeof n.id === 'string').map(n => {
      const hw = classifyHardware(n.machine);
      const reach = deriveReach(n, now);
      const engine = deriveEngine(n, now);
      const model = deriveServedModel(n, engine, reach);
      const memory = deriveMemory(hw, evByNode(n.id), now);
      const studioNode = studio.mounted ? studio.nodes[n.id] || null : null;
      /* Studio's own node status measures VRAM; use it only where evidence has no counter. */
      if (studioNode && studioNode.vramTotalBytes) {
        const v = memory.domains.find(d => d.kind === 'dedicated_vram' || /^VRAM/.test(d.label));
        const fr = freshness(studioNode.observedAt, now);
        if (v && !v.measured) Object.assign(v, { totalBytes: studioNode.vramTotalBytes,
          usedBytes: studioNode.vramFreeBytes !== null ? studioNode.vramTotalBytes - studioNode.vramFreeBytes : null,
          freeBytes: studioNode.vramFreeBytes, measured: true, freshness: fr.state, ageS: fr.ageS, observedAt: studioNode.observedAt, source: 'Studio node status' });
      }
      const catalog = nodeCatalog(snapshot.reinsOps, n.id);
      model.configuredContext = configuredContextOf(catalog, engine, model);
      const findings = doctor.findings.filter(f => f.anchor.node === n.id);
      const fabricRoles = [];
      if (fabric.active) fabric.active.stages.forEach(s => { if (s.node === n.id) fabricRoles.push({ letter: s.letter, role: s.role, outcome: s.outcome, running: fabric.active.running, evidence: fabric.active.evidence }); });
      /* R0.5a: one authoritative current/superseded Studio state for this machine (see
         reconcileStudioActivity). EVERY current Studio presentation below — busy lamp, sticker,
         work text, cartridge, participation — consumes only studioJob; the superseded evidence
         is carried as studioSuperseded for the historical presentation. */
      const studioRawJob = studio.mounted ? studio.active.find(a => a.node === n.id) || null : null;
      const studioRec = reconcileStudioActivity(studioRawJob,
        (((ev.confirmed.get(n.id) || {}).items) || []).filter(it => it.kind === 'studio'), reach,
        !!(n.reins && n.reins.configured !== false && n.reins.available === false));
      const studioJob = studioRec.current;
      const studioSuperseded = studioRec.superseded;
      const stale = reach.freshness === 'stale';
      const untrusted = stale || reach.word === 'UNKNOWN';
      const busy = !untrusted && (engine.busy || !!studioJob);
      const owner = deriveOwner(n, catalog, engine, stale, now);
      const residency = deriveResidency(n, reach, engine, model, memory, owner, now);
      const unhealthy = engine.healthy === false || reach.word === 'DEGRADED';

      const lamps = [];
      const lamp = (key, label, tone, why) => lamps.push({ key, label, tone, why });
      lamp('link', 'Link', reach.tone === 'off' ? 'dark' : reach.tone === 'blue' ? 'dark' : reach.tone, 'Reachability: ' + reach.word + (reach.note ? ' (' + reach.note + ')' : ''));
      lamp('engine', 'Engine', engine.tone === 'off' ? 'dark' : engine.tone, 'Engine ' + engine.state + (engine.freshness !== 'fresh' && engine.state !== 'NOT CONFIGURED' ? ' · ' + engine.freshness : ''));
      lamp('busy', 'Busy', busy ? 'blue' : engine.busyStale ? 'unknown' : 'dark', busy ? 'Work is running here (fresh)' : engine.busyStale ? 'REINS reported busy, but that report is not fresh' : 'No current work reported');
      lamp('drift', 'Drift', engine.drift ? 'amber' : 'dark', engine.drift ? 'Wanted ' + engine.desired + ' · seen ' + engine.state : 'Seen matches wanted, or wanted not recorded');
      /* LOADED (REINS profile) and SERVED (endpoint alias) may legitimately differ; that is shown as
         two fields in the inspector, not raised as an identity fault. MISMATCH comes from /api/nodes. */
      lamp('identity', 'Identity', model.identity === 'MISMATCH' ? 'amber' : (model.identity === 'UNKNOWN' && reach.word === 'ANSWERING' ? 'unknown' : 'dark'), 'Model identity ' + model.identity);
      if (engine.reserved) lamp('reserved', 'Reserved', 'amber', 'REINS reports this engine reserved: ' + engine.reservedDetail);
      const worst = findings[0];
      if (worst && worst.severity !== 'INFO') lamp('doctor', 'Doctor', worst.severity === 'HIGH' ? 'red' : 'amber', worst.title);
      if (studioNode && studioNode.restoreRequired) lamp('studio', 'Restore', 'red', studioNode.production.codeText);
      if (untrusted) lamps.forEach(l => { if (l.tone !== 'dark') l.tone = 'unknown'; l.stale = true; });

      let sticker = null;
      if (reach.word === 'UNKNOWN') sticker = { tone: 'unknown', text: reach.untimed ? 'UNKNOWN · NO OBSERVATION TIME' : 'UNKNOWN · NO TRUSTED OBSERVATION' };
      else if (stale) sticker = { tone: 'unknown', text: 'STALE · LAST SEEN ' + ageText(reach.ageS).toUpperCase() + ' AGO' };
      else if (reach.tone === 'red') sticker = { tone: 'red', text: 'NO REPLY' };
      else if (reach.word.startsWith('NO REPLY · OPTIONAL')) sticker = { tone: 'off', text: 'NOT ANSWERING · OPTIONAL NODE' };
      else if (reach.word === 'DISABLED') sticker = { tone: 'off', text: 'DISABLED IN CONFIGURATION' };
      else if (engine.drift) sticker = { tone: 'amber', text: 'ENGINE ' + engine.state + ' · WANTED ' + engine.desired };
      else if (studioNode && studioNode.restoreRequired) sticker = { tone: 'red', text: 'PRODUCTION LLM NOT RESTORED' };
      else if (studioSuperseded) sticker = { tone: 'unknown', text: 'STUDIO ACTIVITY SUPERSEDED' };
      else if (studioJob) sticker = { tone: 'blue', text: 'STUDIO ' + studioJob.mode.toUpperCase() + ' · ' + studioJob.state };
      else if (engine.reserved) sticker = { tone: 'amber', text: 'RESERVED' };
      else if (unhealthy && residency.code !== 'UNLOADED' && residency.code !== 'PAUSED') sticker = { tone: 'amber', text: reach.word === 'DEGRADED' ? 'DEGRADED' : 'ENGINE UNHEALTHY' };
      else if (fabricRoles.length) sticker = { tone: 'off', text: 'PLANNED · FABRIC ' + fabricRoles.map(r => r.letter + ' ' + r.role).join(' · ') };
      else if (engine.busy) sticker = { tone: 'blue', text: 'BUSY' + (engine.busyReason ? ' · ' + engine.busyReason : '') };

      let work;
      if (reach.word === 'UNKNOWN') work = { tone: 'unknown', head: 'UNKNOWN', text: reach.untimed ? 'This node record carries no observation time.' : 'No trusted observation of this machine.' };
      else if (stale) work = { tone: 'unknown', head: 'LAST KNOWN', text: (engine.state || 'UNKNOWN') + ' · ' + (model.display || 'no served model') + ' · ' + ageText(reach.ageS) + ' old' };
      else if (studioSuperseded) work = { tone: 'unknown', head: 'PREVIOUS STUDIO ACTIVITY', text: 'last observed ' + studioSuperseded.mode + ' ' + String(studioSuperseded.state || '').toLowerCase() + ' · superseded by ' + String(studioSuperseded.supersededBy || '').toLowerCase() };
      else if (studioJob) work = { tone: 'blue', head: 'STUDIO', text: studioJob.mode + ' ' + studioJob.state.toLowerCase() + (studioJob.progress ? ' · ' + studioJob.progress : ' · progress not reported') };
      else if (engine.reserved) work = { tone: 'amber', head: 'RESERVED', text: 'REINS reports this engine reserved' };
      else if (engine.drift) work = { tone: 'amber', head: 'STOPPED', text: 'REINS wants this engine RUNNING' };
      else if (unhealthy) work = { tone: 'amber', head: reach.word === 'DEGRADED' ? 'DEGRADED' : 'UNHEALTHY', text: 'not counted as available' };
      else if (fabricRoles.length) work = { tone: 'off', head: 'PLANNED', text: 'Fabric ' + fabricRoles.map(r => r.letter + ' ' + r.role).join(' + ') + ' · live stage not reported' };
      else if (engine.busy) work = { tone: 'blue', head: 'BUSY', text: engine.busyReason || 'reason not reported' };
      else if (reach.tone === 'red' || reach.tone === 'off') work = { tone: reach.tone, head: reach.word, text: reach.optional ? 'Optional node; not counted as a fault.' : 'Control Center got no reply.' };
      else if (reach.endpointAnswered === false) work = { tone: 'amber', head: 'NOT SERVING', text: reach.note || 'inference endpoint did not answer' };
      else if (engine.state === 'NOT CONFIGURED') work = { tone: 'dark', head: 'ANSWERING', text: (model.display ? 'endpoint serves ' + model.display : 'no served model observed') + ' · no REINS here' };
      else work = { tone: 'dark', head: engine.state === 'READY' ? 'IDLE' : engine.state, text: model.display ? 'serves ' + model.display : 'no served model observed' };
      /* Residency replaces the idle/busy/stopped words that used to stand in for it.
         Studio, drift, last-known and degraded heads stay, with the residency label beside them.
         A stopped engine REINS reports as not healthy is the normal unloaded worker, not a second fault. */
      const genericHead = work.head === 'IDLE' || work.head === 'BUSY' || work.head === 'STOPPED'
        || work.head === 'STARTING' || work.head === 'LOADING' || work.head === 'READY' || work.head === 'UNHEALTHY'
        || work.head === engine.state;
      const promote = !engine.drift && !studioJob && (
        (residency.code === 'LOADED_IDLE' && work.head === 'IDLE')
        || (residency.code === 'BUSY_GENERATING' && (work.head === 'BUSY' || work.head === 'IDLE'))
        || (residency.code === 'UNLOADED' && (work.head === 'STOPPED' || work.head === 'UNHEALTHY' || work.head === 'IDLE' || work.head === 'UNLOADED'))
        || (residency.code === 'LOADING' && genericHead)
        || (residency.code === 'RELEASING' && genericHead)
        || (residency.code === 'PAUSED' && genericHead));
      if (promote) work = { tone: residency.tone, head: residency.label, text: residency.line };
      else if (work.text.indexOf(residency.label) < 0) work = { tone: work.tone, head: work.head, text: work.text + ' · ' + residency.label };

      return {
        id: n.id, name: n.id, displayName: n.display_name || n.id, machineText: n.machine || null,
        machineLines: splitMachineText(n.machine), hw, capabilities: list(n.capabilities),
        optional: !!n.optional, enabled: n.enabled !== false, warnings: list(n.warnings),
        reach, engine, model, memory, catalog, findings, fabricRoles, studioJob, studioSuperseded, studioNode, stale, untrusted, busy, owner, unhealthy, residency,
        art: MACHINE_ART[n.id] || MACHINE_ART_FALLBACK,
        lamps, sticker, work, raw: n,
        reins: { configured: !!(n.reins && n.reins.configured !== false), available: n.reins ? n.reins.available !== false : false,
          version: n.reins && n.reins.version || null, ownership: catalog.ownership, ownershipReason: catalog.ownershipReason || null,
          glyph: !(n.reins && n.reins.configured !== false) ? null
            : (n.reins.available === false || untrusted) ? 'Unknown'
            : (engine.drift || engine.state === 'ERROR' || owner.tone === 'amber' || engine.reserved || findings.some(f => f.anchor.part === 'reins')) ? 'Attention'
            : (engine.state === 'READY' && (busy || !!model.id)) ? 'Serving' : 'Idle' },
      };
    });

    /* R2: REINS operator controls, narrowed by this view's own freshness */
    nodeViews.forEach(n => { n.ops = deriveOps(snapshot, n.id, now); });
    /* M1 adaptive node: environment presentation, after ops so it can narrow them */
    nodeViews.forEach(n => applyEnvironment(n, deriveEnvironment(snapshot, n.id, now)));
    /* Every machine is a brain. Its role is what it holds in the CURRENT task, from evidence. */
    nodeViews.forEach(n => {
      /* R0.4 negative evidence: the machine's newest reach observation decides. If it is not a fresh
         ANSWERING (NO REPLY, reachable-but-not-serving, REINS unavailable, stale, future or missing time),
         task energy is withdrawn at once. Task text growth is an observation of the JOB at the
         controller, never of this machine, so it cannot outrank the machine's own negative answer.
         Studio participation is judged by the Studio node's own status (busy requires a reachable node). */
      const raw = ev.confirmed.get(n.id);
      let c = null, withdrawn = null;
      if (raw) {
        const negative = !(n.reach.word === 'ANSWERING' && n.reach.endpointAnswered !== false && n.reach.freshness === 'fresh')
          || (n.reins.configured && n.reins.available === false);
        /* R0.5a: Studio participation is judged by the ONE reconciled current/superseded Studio state
           derived above (n.studioJob) — the tie rule (equal time: the negative wins) lives only in
           reconcileStudioActivity and is not repeated here. A NEWER explicit negative observation of the
           same machine invalidates older Studio busy evidence; a genuinely newer Studio observation
           restores it. An inference endpoint that is not serving is NOT negative: Studio displaces the
           production LLM while it generates. */
        const keep = raw.items.filter(it => it.kind === 'studio' ? !!n.studioJob : !negative);
        if (keep.length) c = { labels: [...new Set(keep.map(i => i.label))], sources: [...new Set(keep.map(i => i.source))], pulse: keep.some(i => i.pulse) };
        if (keep.length < raw.items.length) withdrawn = 'newer observation (' + n.reach.word.toLowerCase() + ') withdrew task energy';
      }
      n.participation = c; n.energyWithdrawn = withdrawn;
      const p = ev.planned.get(n.id);
      const notServing = (n.engine.state !== 'READY' && n.engine.state !== 'NOT CONFIGURED') || n.reach.endpointAnswered === false || n.unhealthy;
      n.taskRole = n.untrusted ? { state: 'UNKNOWN', labels: [], text: n.stale ? 'role unknown · observation stale' : 'role unknown · no trusted observation', short: n.stale ? 'stale' : 'unknown' }
        : (n.reach.tone === 'off' || n.reach.tone === 'red') && !c ? { state: 'OUT', labels: [], text: n.reach.word.toLowerCase() + (withdrawn ? ' · ' + withdrawn : ''), short: 'out' }
        : c ? { state: 'CONFIRMED', labels: c.labels, sources: c.sources, text: c.labels.join(' · ') + ' · confirmed', short: c.labels.length > 1 ? 'in task × ' + c.labels.length : /^studio/i.test(c.labels[0]) ? 'studio' : c.labels[0].toLowerCase() }
        : p ? { state: 'PLANNED', labels: p.labels, sources: p.sources, text: 'planned · ' + p.labels.join(' · ') + ' · not confirmed', short: 'planned ' + p.labels.map(l => l.split(' ')[0]).join('+') }
        : (n.reach.tone === 'off' || n.reach.tone === 'red') ? { state: 'OUT', labels: [], text: n.reach.word.toLowerCase(), short: 'out' }
        : n.engine.reserved ? { state: 'RESERVED', labels: [], text: 'reserved (REINS)', short: 'reserved' }
        : notServing ? { state: 'NOT SERVING', labels: [], text: n.unhealthy ? 'unhealthy · not counted as available' : n.reach.endpointAnswered === false ? 'reachable, not serving' : 'engine ' + String(n.engine.state).toLowerCase(), short: 'not serving' }
        : n.engine.busy ? { state: 'BUSY', labels: [], text: 'busy with other work (' + (n.engine.busyReason || 'reason not reported') + ')', short: 'busy' }
        /* This console's job list, fabric route and Studio jobs are not every workload.
           An empty tracked set is not proof the machine is out of all work. */
        : { state: 'NO TRACKED TASK', labels: [], text: 'no tracked task in this console', short: 'no tracked task' };
    });

    /* R0.5a: the view-level Studio activity list is the reconciled CURRENT truth. Superseded
       Studio evidence stays available as history (studio.superseded) and never appears as an
       active job. Studio evidence for a machine absent from the fleet snapshot has no machine
       observation to reconcile against, so it stays current. */
    const fleetIds = new Set(nodeViews.map(n => n.id));
    const currentStudioIds = new Set(nodeViews.filter(n => n.studioJob).map(n => n.id));
    studio.active = studio.active.filter(a => !fleetIds.has(a.node) || currentStudioIds.has(a.node));
    studio.superseded = nodeViews.filter(n => n.studioSuperseded).map(n => n.studioSuperseded);

    /* Control seat: the node that coordinates (config capability), never guessed by name. */
    const seat = nodeViews.find(n => n.capabilities.includes('coordination')) || null;
    const seatTrusted = !!seat && !seat.untrusted && seat.reach.word === 'ANSWERING';
    const links = seat ? nodeViews.filter(n => n !== seat).map(n => {
      const state = n.reach.word === 'UNKNOWN' ? 'unknown' : n.stale ? 'stale' : n.reach.word === 'ANSWERING' ? 'answering'
        : n.reach.tone === 'off' ? 'slack' : n.reach.word === 'DEGRADED' ? 'degraded' : n.reach.word === 'LOADING' ? 'answering' : 'no-reply';
      const role = n.taskRole;
      /* Energy needs a trustworthy machine AND a trustworthy control seat. */
      const energy = n.untrusted || !seatTrusted ? 'potential' : role.state === 'CONFIRMED' ? 'confirmed' : role.state === 'PLANNED' ? 'planned' : 'potential';
      const c = n.participation;
      return {
        from: seat.id, to: n.id, state, energy,
        pulse: energy === 'confirmed' && !!(c && c.pulse),
        withdrawn: n.energyWithdrawn || null,
        label: n.reach.word === 'UNKNOWN' ? (n.reach.untimed ? 'unknown · no observation time' : 'unknown')
          : n.stale ? 'last seen ' + ageText(n.reach.ageS) + ' ago'
          : n.reach.word === 'ANSWERING' ? (n.reach.latencyMs !== null ? Math.round(n.reach.latencyMs) + ' ms' : 'answering') + ' · ' + n.reach.freshness
          : n.reach.word.toLowerCase(),
        stale: n.stale,
        findings: n.findings.filter(f => f.anchor.part === 'cable'),
        active: energy === 'confirmed',
        planned: energy === 'planned',
        plannedButUntrusted: n.untrusted && (ev.planned.has(n.id) || ev.confirmed.has(n.id)),
        roles: energy === 'potential' ? [] : role.labels,
        evidence: role.sources || [],
      };
    }) : [];
    const seatC = seat ? seat.participation : null;
    const seatP = seat ? ev.planned.get(seat.id) : null;
    const anyConfirmed = links.some(l => l.energy === 'confirmed');

    /* Coverage: three facts per node (reachability, engine, memory), each with its own age. */
    const cov = { fresh: 0, stale: 0, unknown: 0 };
    nodeViews.forEach(n => {
      cov[n.reach.freshness]++;
      cov[n.engine.freshness === 'unknown' ? 'unknown' : n.engine.freshness]++;
      const measured = n.memory.domains.filter(d => d.measured);
      cov[!measured.length ? 'unknown' : measured.some(d => d.freshness === 'unknown') ? 'unknown' : measured.every(d => d.freshness === 'fresh') ? 'fresh' : 'stale']++;
    });
    cov.total = cov.fresh + cov.stale + cov.unknown;

    /* Attention: only things a person should look at. */
    const attention = [];
    if (fleet.evidence === 'NONE') attention.push({ tone: 'unknown', node: null, title: 'UNKNOWN · NO CURRENT FLEET EVIDENCE', text: fleet.why + '. The fleet is not called quiet.', select: { kind: 'none' } });
    if (fleet.readError) attention.push({ tone: 'unknown', node: null, title: 'Fleet read failed · showing last known', text: fleet.readError + '. Each machine keeps its own observation age.', select: { kind: 'none' } });
    if (studio.readState === 'UNAVAILABLE' || studio.readState === 'UNREADABLE') attention.push({ tone: 'unknown', node: null, title: 'Studio ' + studio.readState, text: studio.note, select: { kind: 'studio', id: null } });
    nodeViews.forEach(n => {
      if (n.reach.word === 'UNKNOWN') attention.push({ tone: 'unknown', node: n.id, title: n.id + ': state unknown', text: n.reach.untimed ? 'Node record has no observation time. Not called down, not called up.' : 'No trusted observation. Not called down.', select: { kind: 'node', id: n.id } });
      else if (n.stale) attention.push({ tone: 'unknown', node: n.id, title: n.id + ': observation stale', text: 'Last seen ' + ageText(n.reach.ageS) + ' ago. Showing last known values.', select: { kind: 'node', id: n.id } });
      else if (n.reach.tone === 'red') attention.push({ tone: 'red', node: n.id, title: n.id + ': no reply', text: 'Required node did not answer the last probe.', select: { kind: 'link', id: n.id } });
      if (n.engine.drift) attention.push({ tone: 'amber', node: n.id, title: n.id + ': engine ' + n.engine.state + ', wanted ' + n.engine.desired, text: 'REINS on ' + n.id + ' owns this. Act in machine details.', select: { kind: 'node', id: n.id } });
      if (n.owner.tone === 'amber' && !n.untrusted) attention.push({ tone: 'amber', node: n.id, title: n.id + ': ' + n.owner.word.toLowerCase(), text: n.owner.reason || 'REINS does not manage this process.', select: { kind: 'node', id: n.id } });
      if (n.reach.word.startsWith('NO REPLY · OPTIONAL')) attention.push({ tone: 'off', node: n.id, title: n.id + ': not answering (optional)', text: 'Optional node. Not counted as a fault.', select: { kind: 'node', id: n.id } });
    });
    if (seat && !seatTrusted) attention.push({ tone: 'unknown', node: seat.id, title: 'Control seat ' + seat.id + ' not current', text: 'No conduit is energised while the seat itself is not freshly observed.', select: { kind: 'node', id: seat.id } });
    if (studio.mounted) {
      Object.values(studio.nodes).forEach(sn => { if (sn.restoreRequired) attention.push({ tone: 'red', node: sn.node, title: sn.node + ': production LLM not restored after Studio', text: sn.production.codeText, select: { kind: 'studio', id: sn.node } }); });
      studio.jobs.filter(j => j.state === 'FAILED' && j.restoreFailed).forEach(j => attention.push({ tone: 'red', node: j.node, title: 'Studio job ' + j.id + ' left production stopped', text: j.failureText, select: { kind: 'studio', id: j.node } }));
    }
    if (doctor.state === 'MALFORMED' || doctor.state === 'UNAVAILABLE') attention.push({ tone: 'unknown', node: null, title: 'Doctor ' + doctor.state, text: doctor.why + '. Findings are unknown, not zero.', select: { kind: 'doctor' } });
    doctor.findings.filter(f => f.severity !== 'INFO').forEach(f => attention.push({ tone: f.severity === 'HIGH' ? 'red' : 'amber', node: f.anchor.node,
      title: 'Doctor: ' + f.title, text: f.owner + ' · ' + f.code, select: { kind: 'finding', id: f.id } }));
    const toneRank = { red: 0, amber: 1, unknown: 2, blue: 3, off: 4, dark: 5 };
    attention.sort((a, b) => toneRank[a.tone] - toneRank[b.tone]);

    /* Station log: only rows that carry a real timestamp from an input. */
    const log = [];
    list(snapshot.jobs).forEach(j => {
      list(j.stages).forEach(s => log.push({ at: s.at, who: j.selected_node || j.mode || 'JOB', tone: s.stage === 'FAILED' ? 'red' : s.stage === 'INTERRUPTED' ? 'amber' : TERMINAL_JOB.includes(s.stage) ? 'dark' : 'blue',
        text: (j.mode || 'job') + ' ' + s.stage.toLowerCase() + (s.detail ? ' — ' + s.detail : ''), ref: { kind: j.selected_node === 'SUPERBRAIN' || j.mode === 'SUPERBRAIN' ? 'fabric' : 'job', id: j.id } }));
      if (!list(j.stages).length && j.created) log.push({ at: j.created, who: j.selected_node || 'JOB', tone: 'dark', text: (j.mode || 'job') + ' ' + String(j.state || '').toLowerCase(), ref: { kind: 'job', id: j.id } });
    });
    if (doctor.asOf) log.push({ at: doctor.asOf, who: 'DOCTOR', tone: doctor.findings.some(f => f.severity === 'HIGH') ? 'red' : doctor.findings.some(f => f.severity === 'WARNING') ? 'amber' : 'dark',
      text: 'checkup report · ' + doctor.findings.length + ' findings · ' + (doctor.overall || ''), ref: { kind: 'doctor' } });
    if (studio.mounted) studio.jobs.forEach(j => { if (j.at) log.push({ at: j.at, who: j.node, tone: j.tone === 'dark' ? 'dark' : j.tone, text: 'Studio ' + j.mode + ' ' + j.state.toLowerCase() + (j.code ? ' · ' + j.code : ''), ref: { kind: 'studio', id: j.node } }); });
    nodeViews.forEach(n => { if (n.reach.observedAt) log.push({ at: n.reach.observedAt, who: n.id, tone: n.reach.tone === 'dark' ? 'dark' : n.reach.tone, text: 'observed ' + n.reach.word.toLowerCase() + (n.engine.state && n.engine.state !== 'NOT CONFIGURED' ? ' · engine ' + n.engine.state : ''), ref: { kind: 'node', id: n.id } }); });
    if (snapshot.provenance && snapshot.provenance.current_case) {
      const c = snapshot.provenance.current_case;
      const e = list(snapshot.provenance.recent_engineer_calls).slice(-1)[0];
      if (e && (e.at || e.started_at)) log.push({ at: e.at || e.started_at, who: 'ENGINEER', tone: 'dark', text: 'case ' + (c.case_id || '?') + ' · ' + (c.status || 'status unknown'), ref: { kind: 'engineer' } });
    }
    log.sort((a, b) => (toEpoch(b.at) || 0) - (toEpoch(a.at) || 0));
    const newest = nodeViews.map(n => toEpoch(n.reach.observedAt)).filter(x => x !== null).sort((a, b) => b - a)[0];

    return {
      schema: 'EquipmentBayViewR03', now, asOf: newest ? new Date(newest * 1000).toISOString() : null,
      source: opts.sourceLabel || 'fixture', seat: seat ? seat.id : null, seatTrusted, fleet,
      nodes: nodeViews, links, fabric, studio, doctor, coverage: cov, attention, log: log.slice(0, 40),
      shelf: deriveShelf(snapshot, nodeViews),
      engineer: snapshot.provenance ? (snapshot.provenance.current_case || null) : null,
      art: { superbrain: SUPERBRAIN_ART },
      participation: {
        active: anyConfirmed, planned: links.some(l => l.energy === 'planned') || !!seatP,
        /* R0.5: counts and summary text use the RECONCILED role, never raw evidence: a machine whose
           participation was withdrawn by newer negative evidence is not "confirmed in this task". */
        nodes: nodeViews.filter(n => n.taskRole.state === 'CONFIRMED').map(n => n.id),
        plannedNodes: nodeViews.filter(n => n.taskRole.state === 'PLANNED').map(n => n.id),
        seatRoles: seat && seatTrusted && seatC ? seatC.labels : [],
        seatPlanned: seat && seatTrusted && seatP ? seatP.labels : [],
        hubLive: !!seat && seatTrusted && (anyConfirmed || !!seatC),
      },
      futureDistributedProvider: { implemented: false, note: 'Reserved: a future distributed-model provider would draw one cartridge spanning bays. Not implemented.' },
    };
  }

  return { buildView, deriveOps, deriveEnvironment, classifyHardware, freshness, redactSecrets, boundedReason, toEpoch, ageText, gibText, normalizeDoctor, deriveFabric, fabricResult,
    deriveShelf, deriveStudio, deriveOwner, reconcileStudioActivity, strictDoctorNormalize, deriveResidency, projectLeasePhase, structuredContext,
    COMMIT_BASIS_TEXT, STALE_SECONDS, DOCTOR_ANCHOR, FABRIC_ROLES, MACHINE_ART, MACHINE_ART_FALLBACK, STUDIO_TONE };
});
