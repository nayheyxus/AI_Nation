/* AI NATION — Equipment Bay · truth fixtures A–L (R0.3).
 *
 * FIXTURES. Every member has the shape of a real read-only endpoint body
 * (see bay-model.js header). Node names, machine descriptions, capabilities,
 * optional flags and the evidence catalog rows are copied from SOURCE
 * 2641e90 (control-center/config.json, superbrain-models.json). Runtime
 * values (latencies, memory counters, job ids, timestamps) are illustrative
 * and exist only so each truth state can be rendered and tested.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BayFixtures = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NOW = '2026-10-03T22:14:00Z';
  const NOW_S = Date.parse(NOW) / 1000;
  const ago = s => new Date((NOW_S - s) * 1000).toISOString();
  const GB = 1024 ** 3;
  const clone = o => JSON.parse(JSON.stringify(o));

  /* control-center/config.json @ 2641e90 */
  const CONFIG = {
    X1: { display_name: 'X1 Coordinator', machine: 'MINISFORUM AI X1 Pro — Ryzen AI 9 HX 370 / Radeon 890M / 64 GB DDR5', capabilities: ['coordination', 'synthesis', 'general'], optional: false },
    DESKTOP: { display_name: 'Desktop Quality Worker', machine: 'Desktop — RTX 3080 Ti 12 GB VRAM; 48 GB RAM @ 3200 MT/s; dedicated AI NATION lab node; workload-dependent availability', capabilities: ['research', 'quality'], optional: true },
    MSI: { display_name: 'MSI CUDA Worker', machine: 'MSI GP66 — RTX 3080 Laptop 8 GB', capabilities: ['coding', 'technical', 'low_latency'], optional: false },
    MAC: { display_name: 'Mac Lab Brain', machine: 'Apple M1 16 GB — direct MLX / Metal; Gemma E2B default (EXO stopped, rollback only)', capabilities: ['general', 'critique', 'alternative_perspective'], optional: false },
  };

  function node(id, over) {
    const c = CONFIG[id];
    return Object.assign({
      id, display_name: c.display_name, role: null, backend: null, endpoint: null, configured_model: null,
      machine: c.machine, capabilities: c.capabilities, optional: c.optional, shared_machine: false, enabled: true,
      models_endpoint_semantics: 'loaded', detected_model: null, detected_models: [], models_count: 0,
      models_kind: 'loaded', identity: 'UNKNOWN', model_display: null, chat_probe_ok: null, state: 'ONLINE',
      http_status: 200, latency_ms: null, warnings: [], telemetry: null, served_context: null,
      props_observation: null, last_checked: ago(6), reins: null,
    }, over);
  }
  function reins(over) {
    return Object.assign({ configured: true, available: true, version: null, engine_state: 'READY', engine_healthy: true,
      loaded_model: null, busy: false, busy_reason: null, status_observed_at: ago(6), engine_status_http: 200,
      workload_owner: null, reserved: false, last_error: null, backend_control: null, pid: null, pid_alive: null,
      unmanaged_pids: [], current_model_id: null, configured_default_model: null, detected_model_ids: [],
      desired_status_http: 200, desired_engine: { intent: 'RUNNING', stopped_by_operator: false, set_by: 'operator', set_at: '2026-09-27T07:12:00Z' } }, over);
  }
  const measured = (v, at) => ({ value: v, observed_at: at, source: 'memory_collector', provenance: 'reported', support: 'observed', freshness: 'fresh', age_s: 6, reason: null });
  const unmeasured = () => ({ value: null, observed_at: null, source: 'memory_collector', provenance: 'unknown', support: 'not_observed', freshness: 'unknown', age_s: null, reason: 'invalid_or_unavailable' });
  function memDoc(topology, domains) {
    return { schema_version: 'MemoryDomainsV1', topology: { value: topology, source: 'node_configuration', provenance: 'configured' },
      domains: domains.map(([kind, pool, total, used]) => ({ kind, physical_pool: pool,
        total_bytes: total === null ? unmeasured() : measured(total, ago(6)),
        used_bytes: used === null ? unmeasured() : measured(used, ago(6)),
        free_bytes: (total === null || used === null) ? unmeasured() : measured(total - used, ago(6)) })) };
  }

  /* superbrain-models.json @ 2641e90 (evidence catalog rows, unchanged values). */
  const CATALOG = { models: [
    { id: 'SUPERBRAIN-27B-Q4', display: 'QWEN3.8 27B Q4', path: '<local-path>\\models\\Qwen3.8-27B-UD-Q4_K_M.gguf', quantization: 'UD-Q4_K_M', architecture: 'Qwen3.8 dense', bytes: 16464440224, sha256: '322e194ff79741c7baa497c240f677f54b201b0efab44ca8e50f122b39123482', known_good: true, status: 'production' },
    { id: 'SUPERBRAIN-35B-A3B-Q4', display: 'QWEN3.5 35B A3B Q4', path: '<local-path>\\models\\phase633\\qwen35-35b-a3b-q4km\\Qwen3.5-35B-A3B-Q4_K_M.gguf', quantization: 'Q4_K_M', architecture: 'Qwen3.5 MoE A3B', bytes: 22016023168, sha256: '3b46d1066bc91cc2d613e3bc22ce691dd77e6f0d33c9060690d24ce6de494375', known_good: true, status: 'experimental' },
    { id: 'GEMMA4-26B-A4B-QAT-Q4XL', display: 'GEMMA 4 26B A4B QAT Q4XL', path: '<local-path>\\models\\audition\\gemma4-26b-a4b-qat-q4xl\\gemma-4-26B-A4B-it-qat-UD-Q4_K_XL.gguf', quantization: 'UD-Q4_K_XL (QAT)', architecture: 'Gemma 4 MoE A4B', bytes: null, sha256: 'a7c5bc715f5ff8e99a3e8901ce7d2b42b402c669bf24f7c5250747633d0f5891', known_good: false, status: 'audition' },
    { id: 'SUPERBRAIN-27B-OBLITERATED-Q4', display: 'OBLITERATUS 27B Q4', path: '<local-path>\\models\\qwen38-27b-obliterated\\Qwen3.8-27B-OBLITERATED-Q4_K_M.gguf', quantization: 'Q4_K_M', architecture: 'Qwen3.8 dense', bytes: 16810705952, sha256: '1f74330b211a8253c96f1bf586cba6eb56d37117c97ed9e6eec18c198a4e7fe5', known_good: false, status: 'experimental' },
  ] };

  /* job.fabric exactly as adapters/ask._fabric_run_summary() wrote it for live job 9224bc3194d5
     (WORK evidence SUPERBRAIN-R1-FINAL-REFINE-20261003/job-9224bc3194d5.json). */
  function fabricTerminal() {
    return { schema: 'sb.fabric-integration/v1', version: 'r1d', template: 'REFINE', caller: 'superbrain-consumer',
      accepted: true, rejection: null, state: 'COMPLETED', terminal_code: null,
      commit: { node: 'A', attempt_id: 'att_A_1', basis: 'ORIGINAL_REVISION_REJECTED', partial: false },
      warnings: ['REVISION_REJECTED'], skipped: {},
      topology: [
        { node: 'A', attempt_id: 'att_A_1', outcome: 'COMPLETED', dispatch_class: 'DISPATCHED', offer_node: 'MSI', observed_model: 'qwen3.5-9b', footprint: ['MSI'] },
        { node: 'B', attempt_id: 'att_B_1', outcome: 'COMPLETED', dispatch_class: 'DISPATCHED', offer_node: 'X1', observed_model: 'x1-local', footprint: ['X1'] },
        { node: 'C', attempt_id: 'att_C_1', outcome: 'COMPLETED', dispatch_class: 'DISPATCHED', offer_node: 'MSI', observed_model: 'qwen3.5-9b', footprint: ['MSI'] } ],
      authority: 'NONE', lifecycle_actions: 0, budget_artifact_id: 'R1J-REFINE-MSI-B11160-X1-APPROVED-20261002', offers_seen: 2,
      labels: { authority: 'NONE', content_trust: 'UNTRUSTED_MODEL_OUTPUT', execution: 'SEQUENTIAL_IN_PROCESS' } };
  }
  const SB_ANSWER = 'Layer-by-layer distributed inference across multiple machines is often slower than running the model on a single fast GPU because the time spent waiting for data to be transferred over the network between each layer outweighs the compute saved.';

  /* R2: /api/reins-ops records carry the backend's own reins / engine / controls answer
     (adapters/reins_ops._controls). Fixtures that do not state them get the answer the backend would
     give for their ownership: CONFIRMED -> READY, stop allowed; NOTHING_RUNNING -> STOPPED, start allowed. */
  function opsDecorate(s) {
    const ro = s && s.reinsOps;
    if (!ro || !Array.isArray(ro.nodes)) return s;
    ro.nodes.forEach(r => {
      const own = r.ownership && r.ownership.ownership;
      const cur = ((r.catalog && r.catalog.models) || []).find(m => m.current) || null;
      if (!r.reins) r.reins = { state: 'AUTHENTICATED', version: '6.6', auth_enabled: true };
      if (!r.engine) r.engine = own === 'CONFIRMED' ? { state: 'READY', engine_healthy: true, loaded_model: cur ? cur.id : null, configured_default_model: cur ? cur.id : null, unmanaged_pids: [] }
        : own === 'NOTHING_RUNNING' ? { state: 'STOPPED', engine_healthy: false, loaded_model: null, configured_default_model: cur ? cur.id : null, unmanaged_pids: [] }
        : { state: 'READY', engine_healthy: true, loaded_model: null, configured_default_model: cur ? cur.id : null, unmanaged_pids: [4412] };
      if (!r.controls) {
        const st = r.engine.state, why = (r.ownership && r.ownership.reason) || 'ownership not established';
        r.controls = { busy_operation: null,
          start: st === 'STOPPED' || st === 'ERROR' ? { allowed: true, reason: 'engine is not running — start is safe' } : { allowed: false, reason: 'engine is already ' + st },
          stop: own === 'CONFIRMED' ? { allowed: true, reason: 'REINS owns this process and can stop it safely' } : own === 'NOTHING_RUNNING' ? { allowed: false, reason: 'no engine is running' } : { allowed: false, reason: 'REINS does not own this process: ' + why },
          restart: { allowed: false, reason: 'not offered by the Bay' },
          switch: own === 'CONFIRMED' ? { allowed: true, reason: 'REINS owns this engine and can load a different model from its catalog' } : { allowed: false, reason: own === 'NOTHING_RUNNING' ? 'no engine is running — use START instead' : 'REINS does not own this process: ' + why } };
      }
    });
    if (!ro.direct_nodes) ro.direct_nodes = [{ node: 'MAC', display_name: 'MAC', management: 'DIRECT', presentation: 'DIRECT · OPERATOR MANAGED', reason: 'no REINS agent is deployed on this machine yet' }];
    return s;
  }

  function base() {
    return {
      now: NOW,
      nodes: { checked_at: NOW_S - 6, cached: true, nodes: [
        node('X1', { detected_models: ['x1-local'], models_count: 1, identity: 'VERIFIED', model_display: 'x1-local', latency_ms: 4.2, served_context: 8192,
          reins: reins({ loaded_model: 'x1-8b', current_model_id: 'x1-8b', configured_default_model: 'x1-8b', pid: 21844, pid_alive: true }) }),
        node('DESKTOP', { detected_models: ['desktop-quality'], models_count: 1, identity: 'VERIFIED', model_display: 'desktop-quality', latency_ms: 11.8,
          warnings: ['WORKLOAD_DEPENDENT_AVAILABILITY'], reins: reins({ loaded_model: 'desktop-quality', current_model_id: 'desktop-quality', pid: 9312, pid_alive: true }) }),
        node('MSI', { detected_models: ['qwen3.5-9b'], models_count: 1, identity: 'VERIFIED', model_display: 'qwen3.5-9b', latency_ms: 12.4, served_context: 16384,
          reins: reins({ loaded_model: 'qwen3.5-9b', current_model_id: 'qwen3.5-9b', configured_default_model: 'qwen3.5-9b', pid: 18844, pid_alive: true }) }),
        node('MAC', { detected_models: ['mlx-community/gemma-4-e2b-it-4bit'], models_count: 1, identity: 'VERIFIED', model_display: 'gemma-4-e2b-it-4bit', latency_ms: 21.0,
          models_endpoint_semantics: 'loaded', reins: { configured: false, available: false, detail: 'REINS optional on MAC (reins_absent_presentation)' } }),
      ] },
      evidence: { schema_version: 'NodeEvidenceCollectionV1', as_of: NOW, collection: 'cached_only_no_network', nodes: [
        { node_id: 'X1', memory: memDoc('shared', [['system_ram', 'host', 64 * GB, 27.4 * GB]]) },
        { node_id: 'MSI', memory: memDoc('discrete', [['system_ram', 'host', 32 * GB, 15.1 * GB], ['dedicated_vram', 'accelerator', 8 * GB, 6.6 * GB]]) },
        { node_id: 'DESKTOP', memory: memDoc('discrete', [['system_ram', 'host', null, null], ['dedicated_vram', 'accelerator', null, null]]) },
        { node_id: 'MAC', memory: memDoc('unified', [['unified_physical', 'host', null, null]]) },
      ] },
      reinsOps: { nodes: [
        { node: 'X1', machine: { state: 'ONLINE' }, probed_at: ago(6), ownership: { ownership: 'CONFIRMED', reason: 'REINS manages pid 21844' },
          catalog: { models: [
            { id: 'x1-8b', display_name: '8B', switchable: true, status: 'READY', current: true },
            { id: 'x1-14b', display_name: '14B', switchable: true, status: 'AVAILABLE' },
            { id: 'bonsai', display_name: 'Bonsai', switchable: false, status: 'UNSUPPORTED_RUNTIME', reason: 'Prism runtime required' } ] } },
        { node: 'MSI', machine: { state: 'ONLINE' }, probed_at: ago(6), ownership: { ownership: 'CONFIRMED', reason: 'REINS manages pid 18844' },
          catalog: { models: [ { id: 'qwen3.5-9b', display_name: 'Qwen3.5 9B', switchable: true, status: 'READY', current: true } ] } },
        { node: 'DESKTOP', machine: { state: 'ONLINE' }, probed_at: ago(6), ownership: { ownership: 'CONFIRMED', reason: 'REINS manages pid 9312' },
          catalog: { models: [ { id: 'desktop-quality', display_name: 'Desktop quality', switchable: true, status: 'READY', current: true } ] } },
      ] },
      catalog: CATALOG,
      jobs: [
        { id: '9224bc3194d5', mode: 'SUPERBRAIN', selected_node: 'SUPERBRAIN', state: 'COMPLETE', created: ago(1500), prompt_preview: 'Compare the two REINS desired-state drafts',
          stages: [ { stage: 'RECEIVED', at: ago(1500), detail: null },
                    { stage: 'CALLING_WORKER', at: ago(1499), detail: 'NEW_FABRIC routing — R1 REFINE graph over resident offers (MSI draft -> X1 critic -> MSI revision)' },
                    { stage: 'COMPLETE', at: ago(1431), detail: null } ],
          route_elapsed_ms: 15834.2, task_warnings: ['REVISION_REJECTED'],
          fabric: fabricTerminal(),
          result: { answer: SB_ANSWER, worker: 'SUPERBRAIN', physical_worker_reported: 'MSI', model: 'qwen3.5-9b', returned_model: 'qwen3.5-9b',
            latency_ms: null, warnings: ['REVISION_REJECTED'], possibly_truncated: false, finish_reason: 'stop' } },
        { id: '7f1c00000001', mode: 'AUTO_ROUTE', selected_node: 'MSI', state: 'COMPLETE', created: ago(2400), prompt_preview: 'Summarise the last Gauntlet run',
          stages: [ { stage: 'RECEIVED', at: ago(2400), detail: null }, { stage: 'COMPLETE', at: ago(2391), detail: null } ] },
      ],
      doctor: { schema_version: 'DoctorReportV1', read_only: true, overall: 'CHECK', as_of: ago(240),
        basis: 'Fresh fleet observation. Does not repair anything.', checks: [],
        findings: [
          { code: 'MEMORY_UNAVAILABLE', severity: 'INFO', owner: 'DESKTOP', title: 'Windows memory telemetry unavailable', facts: ['No authenticated memory sample cached for DESKTOP'], why: 'Capacity cannot be judged without counters.', recommendation: 'Leave capacity UNKNOWN.' },
          { code: 'MEMORY_UNAVAILABLE', severity: 'INFO', owner: 'MAC', title: 'Memory telemetry unavailable', facts: ['No memory sample cached for MAC'], why: 'Capacity cannot be judged without counters.', recommendation: 'Leave capacity UNKNOWN.' },
        ] },
      provenance: null,
      /* SOURCE 2641e90 has no Studio route: an explicit absence, distinct from "not read" or "unavailable" */
      studio: { absent: true },
    };
  }

  const F = {};
  /* A — normal four-node fleet */
  F.A = { title: 'A · Normal four-node fleet', snapshot: base(), ui: {} };

  /* B — MAC unreachable / UNKNOWN */
  (() => {
    const s = base();
    const mac = s.nodes.nodes.find(n => n.id === 'MAC');
    Object.assign(mac, { state: 'UNKNOWN', http_status: null, latency_ms: null, detected_models: [], identity: 'UNKNOWN', model_display: 'gemma-4-e2b-it-4bit', warnings: ['WORKER_UNAVAILABLE'] });
    s.doctor.overall = 'ATTENTION';
    s.doctor.findings.unshift({ code: 'CONTROL_UNREACHABLE', severity: 'HIGH', owner: 'MAC', title: 'Control plane unreachable',
      facts: ['No successful probe in the current snapshot', 'Last successful observation not retained'], why: 'The Control Center cannot tell whether MAC is asleep, off the network or failing.', recommendation: 'Check that the Mac is awake and on the LAN; do not infer it is down.' });
    F.B = { title: 'B · One node UNKNOWN (MAC)', snapshot: s, ui: {} };
  })();

  /* C — MSI engine stopped while REINS wants RUNNING */
  (() => {
    const s = base();
    const msi = s.nodes.nodes.find(n => n.id === 'MSI');
    Object.assign(msi, { state: 'OFFLINE', http_status: null, latency_ms: null, detected_models: [], identity: 'UNKNOWN', warnings: ['WORKER_UNAVAILABLE'] });
    Object.assign(msi.reins, { engine_state: 'STOPPED', engine_healthy: false, loaded_model: null, current_model_id: null, pid: null, pid_alive: false,
      last_error: 'engine process exited (code 3221225477)' });
    s.reinsOps.nodes.find(r => r.node === 'MSI').ownership = { ownership: 'NOTHING_RUNNING', reason: 'no engine is running — there is nothing to own' };
    s.doctor.overall = 'CHECK';
    s.doctor.findings.unshift({ code: 'ENGINE_STOPPED', severity: 'INFO', owner: 'MSI', title: 'Engine is stopped',
      facts: ['Engine state=STOPPED; engine_healthy=False', 'REINS desired intent=RUNNING'], why: 'Enabled configuration alone does not mean this engine should be running.',
      recommendation: 'Check whether a workload expects this engine and inspect its last transition.',
      remediation: { classification: 'REPAIR_AVAILABLE', id: 'REPAIR_ENGINE', node: 'MSI', fingerprint: 'fp-msi-7c1e' } });
    F.C = { title: 'C · Engine stopped, wanted RUNNING (MSI)', snapshot: s, ui: { sel: { kind: 'node', id: 'MSI' } } };
  })();

  /* D — Superbrain Fabric run in flight */
  (() => {
    const s = base();
    s.jobs.unshift({ id: '7f3000000001', mode: 'SUPERBRAIN', selected_node: 'SUPERBRAIN', state: 'CALLING_WORKER', created: ago(14),
      prompt_preview: 'Draft a rollback note for the MSI publisher change',
      stages: [ { stage: 'RECEIVED', at: ago(14), detail: null },
                { stage: 'CALLING_WORKER', at: ago(13), detail: 'NEW_FABRIC routing — R1 REFINE graph over resident offers (MSI draft -> X1 critic -> MSI revision)' } ],
      fabric: null, result: null });
    s.nodes.nodes.find(n => n.id === 'MSI').reins.busy = true;
    s.nodes.nodes.find(n => n.id === 'MSI').reins.busy_reason = 'inference';
    F.D = { title: 'D · Superbrain Fabric run active', snapshot: s, ui: { sel: { kind: 'fabric' } } };
  })();

  /* E — model selected in Shelf, fit preview */
  F.E = { title: 'E · Shelf · fit preview', snapshot: base(), ui: { view: 'shelf', shelfModel: 'SUPERBRAIN-35B-A3B-Q4', sel: { kind: 'model', id: 'SUPERBRAIN-35B-A3B-Q4' } } };

  /* F — Doctor finding selected */
  (() => {
    const s = base();
    s.doctor.overall = 'ATTENTION';
    s.doctor.findings.unshift({ code: 'EVIDENCE_CONFLICT', severity: 'WARNING', owner: 'MSI', title: 'Engine evidence disagrees',
      facts: ['Engine state=READY; engine_healthy=False'], why: 'Neither field overrides the other; Doctor cannot determine which is correct.',
      recommendation: 'Compare state and engine_healthy in the cached protected response and the next operator observation.',
      remediation: { classification: 'READ_ONLY_RECHECK' } });
    s.nodes.nodes.find(n => n.id === 'MSI').reins.engine_healthy = false;
    F.F = { title: 'F · Doctor finding selected', snapshot: s, ui: { sel: { kind: 'finding', id: 'f0-EVIDENCE_CONFLICT' } } };
  })();

  /* G — Studio IMAGE generation active on DESKTOP.
     Shapes: StudioProductStatusV1 / StudioProductJobsV1 from Studio R0 candidate e69f319
     (control-center/adapters/studio_product.py, studio/studio_node/service.py). */
  function studioStatus(desktop) {
    return { schema_version: 'StudioProductStatusV1', declared_nodes: ['DESKTOP'],
      modes: { image: { mode: 'image', state: desktop.modes.image.state, selected_node: 'DESKTOP', selection_reason: 'job in progress', compatible_nodes: [] },
               video: { mode: 'video', state: desktop.modes.video.state, selected_node: null, selection_reason: 'no declared node can run this mode now', compatible_nodes: [] } },
      nodes: [ Object.assign({ node_id: 'DESKTOP', reachable: true, schema_version: 'StudioNodeStatusV1', service: 'studio_node', gpu: 'NVIDIA GeForce RTX 3080 Ti',
        cuda_available: true, vram_total_mib: 12288, one_job_at_a_time: true, cancel_supported: false, observed_at: ago(3) }, desktop) ] };
  }
  const STUDIO_JOB = 'studio-20261003T221319Z-7c1e9a04';
  (() => {
    const s = base();
    const d = s.nodes.nodes.find(n => n.id === 'DESKTOP');
    Object.assign(d, { state: 'OFFLINE', detected_models: [], identity: 'UNKNOWN', latency_ms: null });
    Object.assign(d.reins, { engine_state: 'STOPPED', engine_healthy: false, loaded_model: null, current_model_id: null, desired_engine: null, pid: null, pid_alive: null });
    s.reinsOps.nodes.find(r => r.node === 'DESKTOP').ownership = { ownership: 'NOTHING_RUNNING', reason: 'no engine is running — there is nothing to own' };
    s.studio = {
      status: studioStatus({
        vram_free_mib: 3180,
        modes: { image: { mode: 'image', state: 'GENERATING', provider_id: 'wan21_t2i_1_3b', model: 'Wan2.1-T2V-1.3B (single frame)', runtime: 'ComfyUI (isolated Wan tree) via wan21 spine runner', code: null },
                 video: { mode: 'video', state: 'UNAVAILABLE', provider_id: 'wan21_t2v_1_3b', model: 'Wan2.1-T2V-1.3B', runtime: 'ComfyUI (isolated Wan tree) via wan21 spine runner', code: 'GPU_BUSY', detail: 'one job at a time' } },
        production: { readable: true, state: 'STOPPED', ready: false, model_id: null, code: null },
        busy: { job_id: STUDIO_JOB, mode: 'image', product_state: 'GENERATING', progress_detail: 'sampling step 12/20' } }),
      jobs: { schema_version: 'StudioProductJobsV1', errors: [], jobs: [
        { job_id: STUDIO_JOB, node_id: 'DESKTOP', mode: 'image', product_state: 'GENERATING', progress_detail: 'sampling step 12/20',
          failure_code: null, media_available: false, media_url: null, media_preserved: false,
          provenance: { prompt: 'cyborg reindeer crest, studio lighting', model: 'Wan2.1-T2V-1.3B (single frame)', provider_id: 'wan21_t2i_1_3b',
            node_id: 'DESKTOP', seed: 4242, timestamps: { queued_at: ago(44), started_at: ago(41) },
            production_displacement: { production_was_ready: true, production_model_id: 'desktop-quality', stopped: true, restored: null, production_ready_verified: null } } },
        { job_id: 'studio-20261003T214410Z-0b2d77e1', node_id: 'DESKTOP', mode: 'video', product_state: 'COMPLETE', progress_detail: null,
          failure_code: null, media_available: true, media_url: '/api/studio/r0/nodes/DESKTOP/jobs/studio-20261003T214410Z-0b2d77e1/media', media_preserved: false,
          provenance: { prompt: 'slow pan across a server rack', model: 'Wan2.1-T2V-1.3B', provider_id: 'wan21_t2v_1_3b', node_id: 'DESKTOP', seed: 7,
            sha256: '9b1f0c55e2a4d83f1e6c0a7d2b9e4f5a6c7d8e9f0a1b2c3d4e5f60718293a4b5', timestamps: { queued_at: ago(1790), started_at: ago(1788), completed_at: ago(1620) },
            production_displacement: { production_was_ready: true, production_model_id: 'desktop-quality', stopped: true, restored: true, production_ready_verified: true } } },
      ] },
    };
    /* what the Bay facade records: the progress value was seen before and then seen to change 2 s ago */
    s.studioTrack = { DESKTOP: { jobId: STUDIO_JOB, progress: 'sampling step 12/20', changedAt: ago(2) } };
    F.G = { title: 'G · Studio generation active (DESKTOP)', snapshot: s, ui: { sel: { kind: 'studio', id: 'DESKTOP' } } };
  })();

  /* Not a lettered fixture: Studio left production stopped (restore required). Used by tests only. */
  function studioRestoreRequired() {
    const s = base();
    s.studio = { status: studioStatus({ vram_free_mib: 11800,
        modes: { image: { mode: 'image', state: 'UNAVAILABLE', code: 'PRODUCTION_RESTORE_REQUIRED' }, video: { mode: 'video', state: 'UNAVAILABLE', code: 'PRODUCTION_RESTORE_REQUIRED' } },
        production: { readable: true, state: 'UNKNOWN', code: 'PRODUCTION_RESTORE_REQUIRED', detail: 'a previous Studio job stopped production and did not restore it', model_id: null },
        busy: null }),
      jobs: { schema_version: 'StudioProductJobsV1', errors: [], jobs: [] } };
    return s;
  }

  /* I — DESIGN FIXTURE: a PLANNED Fabric route naming three different brains, MAC included.
     The route note shape is the production one; this topology is illustrative (production
     REFINE today is MSI -> X1 -> MSI). R0.3: a planned route is NOT confirmed participation,
     so these conduits are dim and dashed, with no glow and no pulse. */
  (() => {
    const s = base();
    s.jobs.unshift({ id: '7f4100000001', mode: 'SUPERBRAIN', selected_node: 'SUPERBRAIN', state: 'CALLING_WORKER', created: ago(9),
      prompt_preview: 'Plan the MSI publisher rollback and check it against the REINS desired state',
      stages: [ { stage: 'RECEIVED', at: ago(9), detail: null },
                { stage: 'CALLING_WORKER', at: ago(8), detail: 'NEW_FABRIC routing — R1 REFINE graph over resident offers (MAC draft -> DESKTOP critic -> X1 revision)' } ],
      fabric: null, result: null });
    F.I = { title: 'I · Planned Fabric route MAC, DESKTOP, X1 (design fixture)', snapshot: s, ui: {} };
  })();

  /* H — stale observations (cached snapshot 7 minutes old) */
  (() => {
    const s = base();
    s.nodes.checked_at = NOW_S - 420;
    s.nodes.nodes.forEach(n => { n.last_checked = ago(420); if (n.reins && n.reins.status_observed_at) n.reins.status_observed_at = ago(420); });
    s.evidence.nodes.forEach(e => e.memory.domains.forEach(d => ['total_bytes', 'used_bytes', 'free_bytes'].forEach(k => { if (d[k].value !== null) { d[k].observed_at = ago(420); d[k].freshness = 'stale'; d[k].age_s = 420; } })));
    s.doctor.as_of = ago(900);
    s.reinsOps.nodes.forEach(r => { r.probed_at = ago(420); });
    F.H = { title: 'H · Stale observations', snapshot: s, ui: {} };
  })();

  /* J — Auto Route answer arriving on MSI: CONFIRMED participation with a live event.
     task_result shape: adapters/task_result.contract(); jobTrack is what the Bay's state facade
     records when this browser receives a changed job (observedAt) and growing text (grewAt). */
  const CONV = 'c0f1e2d3c4b5a69788796a5b4c3d2e1f';
  (() => {
    const s = base();
    s.jobs.unshift({ id: 'a1b2c3d4e5f6', mode: 'AUTO_ROUTE', selected_node: 'MSI', state: 'CALLING_WORKER', created: ago(5), conversation_id: CONV,
      prompt_preview: 'Should we use the largest model for every role?',
      stages: [ { stage: 'RECEIVED', at: ago(5), detail: null }, { stage: 'CALLING_WORKER', at: ago(4), detail: 'AUTO · GENERAL → MSI' } ],
      stream_status: 'STREAMING', stream_text: 'No. The main tradeoff is performance versus efficiency: the largest model is slower to answer and occupies',
      task_result: { selection: { node: 'MSI', model: 'qwen3.5-9b', reason: 'Resident and identity-verified; lowest current load among eligible warm models.' },
        plan: { strategy: 'SINGLE' }, conversation: { conversation_id: CONV, selected_prior_turns: ['t1'] }, sources: [], warnings: [] } });
    s.jobTrack = { a1b2c3d4e5f6: { observedAt: ago(1), grewAt: ago(1) } };
    s.ask = { conversationId: CONV, selectedMode: 'AUTO_ROUTE', modes: [{ id: 'AUTO_ROUTE', wired: true }, { id: 'QUALITY', wired: true }],
      superbrainAskable: true, conversation: { conversation_id: CONV, requirements: [], turns: [
        { turn_id: 't1', user: 'What does REINS own on the MSI?', assistant: 'REINS manages the llama.cpp engine process on the MSI (pid 18844). It does not own Studio jobs or hand-started processes.', state: 'COMPLETE', task_id: 'f0e1d2c3b4a5', family: 'GENERAL' },
        { turn_id: 't2', user: 'Should we use the largest model for every role?', assistant: null, state: 'RUNNING', task_id: 'a1b2c3d4e5f6' } ] } };
    F.J = { title: 'J · Ask: answer arriving on MSI (confirmed)', snapshot: s, ui: { dock: 'open' } };
  })();

  /* K — Superbrain terminal result (real job.fabric shape) selected; Ask dock open. */
  (() => {
    const s = base();
    s.ask = { conversationId: null, selectedMode: 'AUTO_ROUTE', modes: [{ id: 'AUTO_ROUTE', wired: true }, { id: 'QUALITY', wired: true }], superbrainAskable: true, target: 'superbrain' };
    F.K = { title: 'K · Superbrain result parity (terminal)', snapshot: s, ui: { sel: { kind: 'fabric' }, dock: 'open', target: 'superbrain' } };
  })();

  /* L — no readable fleet snapshot: UNKNOWN, never "quiet". */
  (() => {
    const s = base();
    s.nodes = null;
    s.nodesError = 'GET /api/nodes failed (HTTP 503)';
    s.evidence = null;
    F.L = { title: 'L · No current fleet evidence', snapshot: s, ui: {} };
  })();


  /* Q — R2 operator controls: X1 owned and READY (Stop allowed); DESKTOP serving a process REINS does
     not own (Stop refused, never offered as a kill); MSI stopped (Start allowed). */
  (() => {
    const s = base();
    const d = s.reinsOps.nodes.find(r => r.node === 'DESKTOP');
    d.ownership = { ownership: 'REFUSED', reason: 'the running llama-server was not started by REINS (foreign process)' };
    const msi = s.nodes.nodes.find(n => n.id === 'MSI');
    Object.assign(msi, { state: 'OFFLINE', http_status: null, latency_ms: null, detected_models: [], identity: 'UNKNOWN', warnings: ['WORKER_UNAVAILABLE'] });
    Object.assign(msi.reins, { engine_state: 'STOPPED', engine_healthy: false, loaded_model: null, current_model_id: null, pid: null, pid_alive: false });
    const m = s.reinsOps.nodes.find(r => r.node === 'MSI');
    m.ownership = { ownership: 'NOTHING_RUNNING', reason: 'no engine is running — there is nothing to own' };
    F.Q = { title: 'Q · R2 operator controls (owned / foreign / stopped)', snapshot: s, ui: {} };
  })();

  Object.values(F).forEach(f => opsDecorate(f.snapshot));

  /* M1 adaptive node R0 — the MAC card under each environment state. Kept OUT of ORDER so the
     reviewed A–Q truth fixtures are unchanged. Each is fixture A with an `environment` result
     (adapters/node_environment.effective shape) attached to MAC's /api/reins-ops row. */
  const M1 = {};
  const MAC_URL = 'http://127.0.0.1:8791', LIN_URL = 'http://127.0.0.1:8791';
  const ENVS = { macos: { label: 'MAC', platform: 'macos', endpoint: MAC_URL, dispatch: true, control_admission: 'ADMITTED', runtime: 'macOS · direct MLX / Metal' },
    linux: { label: 'OMARCHY', platform: 'linux', endpoint: LIN_URL, dispatch: false, control_admission: 'NOT_ADMITTED', runtime: 'Omarchy · Arch Linux ARM · Asahi' } };
  const LIN_FACTS = { hostname: 'omarchy', os: 'Arch Linux ARM', architecture: 'aarch64', backend: 'llama_cpp', backend_control: true, engine_state: 'STOPPED', gpu_driver: 'asahi' };
  const MAC_FACTS = { backend: 'mlx', engine_state: 'READY', loaded_model: 'mlx-community/gemma-4-e2b-it-4bit' };
  const ep = (name, verdict, reason, facts) => ({ environment: name, label: ENVS[name].label, platform: ENVS[name].platform, endpoint: ENVS[name].endpoint,
    dispatch: ENVS[name].dispatch, verdict, reason, identity_at: verdict === 'POSITIVE' ? ago(4) : null, observed_at: ago(4), facts: facts || {} });
  function envResult(state, current, endpoints, extra) {
    const cur = current ? ENVS[current] : null;
    return Object.assign({ node: 'MAC', seq: 7, state, reason: extra && extra.reason || state, active: current || null, current: current || null,
      label: cur ? cur.label : null, runtime: cur ? cur.runtime : null, control_admission: cur ? cur.control_admission : 'NOT_ADMITTED',
      routing_profile: current === 'macos' ? 'MAC' : null, identity_at: current ? ago(4) : null, identity_age_s: current ? 4 : undefined,
      round_age_s: 4, fresh_s: 30, endpoints, environments: ENVS, history: null, evaluated_at: NOW,
      physical: { label: 'M1', machine: 'Apple M1 · 16 GB unified · MacBook Pro 13" (MacBookPro17,1)' } }, extra || {});
  }
  function withEnv(env, macFirstClass) {
    const s = clone(F.A.snapshot);
    const ro = s.reinsOps;
    if (macFirstClass) {
      const rec = clone(ro.nodes.find(r => r.node === 'MSI'));
      Object.assign(rec, { node: 'MAC', display_name: 'MAC', environment: env });
      rec.controls = Object.assign({}, rec.controls, { environment_gate: { allowed: true, reason: 'MAC confirmed 4 s ago' } });
      ro.nodes.push(rec);
      ro.direct_nodes = ro.direct_nodes.filter(d => d.node !== 'MAC');
    } else {
      ro.direct_nodes.find(d => d.node === 'MAC').environment = env;
    }
    return s;
  }
  const hist = (label, env, age) => ({ environment: env, label, confirmed_at: ago(age), age_s: age });
  M1.MACOS = { title: 'M1 · macOS confirmed', snapshot: withEnv(envResult('MACOS_CONFIRMED', 'macos',
    { macos: ep('macos', 'POSITIVE', 'authenticated macos identity MAC', MAC_FACTS), linux: ep('linux', 'NEGATIVE', 'no REINS answer on this endpoint') }), true) };
  M1.OMARCHY = { title: 'M1 · Omarchy confirmed (status only)', snapshot: withEnv(envResult('LINUX_CONFIRMED', 'linux',
    { macos: ep('macos', 'NEGATIVE', 'no REINS answer on this endpoint'), linux: ep('linux', 'POSITIVE', 'authenticated linux identity MAC', LIN_FACTS) })) };
  M1.OFFLINE = { title: 'M1 · offline (history only)', snapshot: withEnv(envResult('OFFLINE', null,
    { macos: ep('macos', 'NEGATIVE', 'no REINS answer on this endpoint'), linux: ep('linux', 'NEGATIVE', 'no REINS answer on this endpoint') },
    { reason: 'no configured environment endpoint answered', history: hist('OMARCHY', 'linux', 360) })) };
  M1.UNKNOWN = { title: 'M1 · unknown (auth failure)', snapshot: withEnv(envResult('UNKNOWN', null,
    { macos: ep('macos', 'NEGATIVE', 'no REINS answer on this endpoint'), linux: ep('linux', 'UNVERIFIED', 'REINS answered but rejected our credential') },
    { reason: 'REINS answered but rejected our credential', history: hist('MAC', 'macos', 95) })) };
  M1.CONFLICT = { title: 'M1 · conflict', snapshot: withEnv(envResult('CONFLICT', null,
    { macos: ep('macos', 'POSITIVE', 'authenticated macos identity MAC', MAC_FACTS), linux: ep('linux', 'POSITIVE', 'authenticated linux identity MAC', LIN_FACTS) },
    { reason: 'more than one environment answered with valid identity in the same refresh', history: hist('MAC', 'macos', 20) })) };
  /* Server said confirmed, but the Bay's own clock has moved past the window: STALE. */
  M1.STALE = { title: 'M1 · stale (expired confirmation)', snapshot: withEnv(envResult('LINUX_CONFIRMED', 'linux',
    { macos: ep('macos', 'NEGATIVE', 'no REINS answer on this endpoint'), linux: ep('linux', 'POSITIVE', 'authenticated linux identity MAC', LIN_FACTS) },
    { identity_age_s: 29, evaluated_at: ago(10) })) };
  M1.ORDER = ['MACOS', 'OMARCHY', 'OFFLINE', 'UNKNOWN', 'CONFLICT', 'STALE'];
  return { NOW, FIXTURES: F, ORDER: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'Q'], M1, opsDecorate, clone, studioRestoreRequired, fabricTerminal, SB_ANSWER, CONV };
});
