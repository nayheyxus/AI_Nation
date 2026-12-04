/* Studio R0 — pure derivations. No DOM, no fetch. Tested by tests/studio_r0.test.mjs. */
(function (root) {
  'use strict';

  const MODES = ['image', 'video'];
  const STATES = ['AVAILABLE', 'UNAVAILABLE', 'STARTING', 'READY', 'GENERATING', 'COMPLETE', 'FAILED', 'UNKNOWN'];
  const TONE = {
    READY: 'ok', COMPLETE: 'ok', AVAILABLE: 'info', STARTING: 'busy', GENERATING: 'busy',
    UNAVAILABLE: 'bad', FAILED: 'bad', UNKNOWN: 'dim',
  };
  const STATE_SENTENCE = {
    READY: 'Runtime is up and answering.',
    AVAILABLE: 'Runtime is stopped. It starts when you press GENERATE.',
    STARTING: 'Preparing the GPU and loading the model.',
    GENERATING: 'Generating.',
    COMPLETE: 'Done.',
    FAILED: 'Failed.',
    UNAVAILABLE: 'Cannot run on any declared node right now.',
    UNKNOWN: 'State could not be read.',
  };
  // Honest operator words for node/back-end codes. Unknown codes are shown verbatim.
  const CODE_TEXT = {
    NODE_OFFLINE: 'The Studio node service did not answer.',
    NODE_NOT_DECLARED: 'That node declares no Studio service.',
    NO_COMPATIBLE_NODE: 'No declared node can run this mode now.',
    REINS_AUTH_REFUSED: 'The node rejected the Control Center credential.',
    GPU_BUSY: 'Another Studio job is already running on that node.',
    DISPLACEMENT_CONFIRMATION_REQUIRED: 'The production LLM is running on that GPU. Confirm stopping it for this job.',
    VRAM_INSUFFICIENT: 'Not enough free GPU memory.',
    CUDA_REQUIRED: 'This node has no NVIDIA CUDA GPU.',
    WEIGHTS_MISSING: 'Model files are missing on the node.',
    VENV_MISSING: 'The Wan runtime environment is missing on the node.',
    RUNNER_MISSING: 'The Wan runner script is missing on the node.',
    TIMEOUT: 'Generation timed out.',
    GENERATION_FAILED: 'The generation back end reported an error.',
    BACKEND_ERROR: 'The Studio back end raised an error.',
    OUTPUT_MISSING: 'The job finished but its output file is missing.',
    JOB_INTERRUPTED: 'The node restarted while this job was running. Its outcome is unknown.',
    PRODUCTION_RESTORE_REQUIRED: 'A previous Studio job stopped the production LLM and did not restore it. Operator recovery is required on the node.',
    MEDIA_GENERATED_PRODUCTION_RESTORE_FAILED: 'Media was generated, but the production LLM was not restored. Check the node.',
    REINS_STOP_FAILED: 'REINS refused to stop the production LLM.',
    REINS_RESTORE_FAILED: 'The production LLM did not come back after the job.',
    REINS_RESTORE_TIMEOUT: 'The production LLM did not report READY in time after the job.',
    RESOURCE_PREFLIGHT_FAILED: 'The node could not read its production engine state, so it refused to touch the GPU.',
    WAN_RESOURCE_LEASE_HELD: 'Another Wan job holds the GPU lease on that node.',
    WAN_CLEANUP_UNVERIFIED: 'GPU memory release could not be verified after the job.',
    INVALID_PARAMS: 'The request was rejected as invalid.',
    CANCELLED: 'Cancelled.',
  };

  function codeText(code, detail) {
    if (!code) return detail || '';
    const known = CODE_TEXT[code];
    return known ? known : `${code}${detail ? ' — ' + detail : ''}`;
  }

  function safeState(s) { return STATES.includes(s) ? s : 'UNKNOWN'; }

  function nodeById(status, id) {
    return (status && Array.isArray(status.nodes) ? status.nodes : []).find(n => n && n.node_id === id) || null;
  }

  function modeView(status, mode, chosenNode) {
    if (!MODES.includes(mode)) throw new Error('unknown mode');
    const agg = status && status.modes && status.modes[mode];
    if (!agg) return {mode, state: 'UNKNOWN', tone: TONE.UNKNOWN, sentence: STATE_SENTENCE.UNKNOWN, node: null, canGenerate: false, compatible: [], displacement: null, options: null};
    const compatible = Array.isArray(agg.compatible_nodes) ? agg.compatible_nodes : [];
    const nodeId = chosenNode && compatible.includes(chosenNode) ? chosenNode : agg.selected_node;
    const node = nodeId ? nodeById(status, nodeId) : null;
    const entry = node && node.modes ? node.modes[mode] : null;
    const state = safeState(entry ? entry.state : agg.state);
    const prod = node && node.production ? node.production : null;
    const displacement = prod && prod.ready ? {node: nodeId, model_id: prod.model_id || null} : null;
    const blockingProd = prod && prod.code ? prod.code : null;
    return {
      mode,
      state,
      tone: TONE[state],
      sentence: STATE_SENTENCE[state],
      node: nodeId || null,
      nodeReason: agg.selection_reason || '',
      compatible,
      model: entry && entry.model || null,
      runtime: entry && entry.runtime || null,
      code: entry && entry.code || null,
      detail: entry && entry.detail || agg.selection_reason || '',
      gpu: node ? {name: node.gpu || null, total: node.vram_total_mib ?? null, free: node.vram_free_mib ?? null} : null,
      production: prod,
      displacement,
      blockingCode: blockingProd,
      canGenerate: (state === 'READY' || state === 'AVAILABLE') && !blockingProd,
      options: node && node.options ? node.options : null,
    };
  }

  const ASPECTS = {image: ['16:9', '9:16', '1:1'], video: ['16:9', '9:16']};
  const DURATIONS = ['1.5s', '3s', '5s'];

  function buildRequest(form, mode, view) {
    const prompt = String(form.prompt || '').trim();
    if (!prompt) return {error: 'Write a prompt first.'};
    if (prompt.length > 2000) return {error: 'Prompt is longer than 2000 characters.'};
    const neg = String(form.negative_prompt || '').trim();
    if (neg.length > 1000) return {error: 'Negative prompt is longer than 1000 characters.'};
    const aspect = ASPECTS[mode].includes(form.aspect) ? form.aspect : '16:9';
    const body = {mode, prompt, aspect};
    if (view && view.node) body.node = view.node;
    if (neg) body.negative_prompt = neg;
    if (mode === 'video') body.duration = DURATIONS.includes(form.duration) ? form.duration : '1.5s';
    const seedText = String(form.seed ?? '').trim();
    if (seedText) {
      if (!/^\d{1,10}$/.test(seedText) || Number(seedText) > 2147483647) return {error: 'Seed must be a whole number from 0 to 2147483647.'};
      body.seed = Number(seedText);
    }
    if (view && view.displacement) {
      if (form.confirmDisplacement !== true) return {error: `Confirm stopping ${view.displacement.model_id || 'the production LLM'} on ${view.displacement.node} first.`};
      body.displacement = {confirm: true, production_model_id: view.displacement.model_id};
    }
    return {body};
  }

  function refusal(payload, httpStatus) {
    const d = payload && payload.detail;
    if (d && typeof d === 'object' && d.code) return {code: d.code, text: codeText(d.code, d.detail), detail: d.detail || '', extra: d};
    if (Array.isArray(d)) return {code: 'INVALID_PARAMS', text: codeText('INVALID_PARAMS'), detail: d.map(x => x && x.msg).filter(Boolean).join('; ')};
    return {code: `HTTP_${httpStatus || 0}`, text: `Request failed (HTTP ${httpStatus || 0}).`, detail: typeof d === 'string' ? d : ''};
  }

  function jobView(job) {
    if (!job || typeof job !== 'object' || !job.job_id) return null;
    const state = safeState(job.product_state);
    const terminal = state === 'COMPLETE' || state === 'FAILED' || (state === 'UNKNOWN' && job.failure_code === 'JOB_INTERRUPTED');
    const p = job.provenance || {};
    const params = p.params || {};
    const rows = [
      ['Prompt', p.prompt],
      ['Negative prompt', p.negative_prompt],
      ['Model', p.model],
      ['Provider', p.provider_id],
      ['Back end', p.backend],
      ['Node', p.node_id],
      ['Hardware', p.hardware],
      ['Seed', p.seed],
      ['Size', p.dimensions ? `${p.dimensions.width}×${p.dimensions.height}` : (params.width ? `${params.width}×${params.height}` : null)],
      ['Frames', p.frame_count ?? params.frames],
      ['Duration', p.duration_s != null ? `${p.duration_s}s @ ${p.fps} fps` : null],
      ['Steps / CFG', params.steps != null ? `${params.steps} / ${params.cfg}` : null],
      ['Duration proven on node', params.duration_proven === false ? 'no — first runs at this length' : (params.duration_proven === true ? 'yes' : null)],
      ['Started', p.timestamps && (p.timestamps.started_at || p.timestamps.queued_at)],
      ['Finished', p.timestamps && (p.timestamps.completed_at || p.timestamps.failed_at)],
      ['Output', p.output_location ? `${p.output_location} (${p.output_root})` : null],
      ['SHA-256', p.sha256],
    ];
    const disp = p.production_displacement;
    if (disp && disp.production_was_ready) {
      rows.push(['Production LLM', `${disp.production_model_id || 'unknown'} · stopped ${fmtBool(disp.stopped)} · restored ${fmtBool(disp.restored)}`]);
    }
    return {
      jobId: job.job_id,
      node: job.node_id,
      mode: job.mode,
      state,
      tone: TONE[state],
      terminal,
      progress: job.progress_detail || '',
      code: job.failure_code || null,
      failureText: job.failure_code ? codeText(job.failure_code, job.failure_detail) : '',
      failureDetail: job.failure_detail || '',
      mediaUrl: job.media_url || null,
      mediaKind: job.mode === 'video' ? 'video' : 'image',
      mediaPreserved: !!job.media_preserved,
      provenance: rows.filter(r => r[1] !== null && r[1] !== undefined && r[1] !== ''),
    };
  }

  function fmtBool(v) { return v === true ? 'yes' : v === false ? 'NO' : 'n/a'; }

  const api = {MODES, STATES, TONE, CODE_TEXT, codeText, modeView, buildRequest, refusal, jobView, ASPECTS, DURATIONS};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AINationStudioDerive = api;
})(globalThis);
