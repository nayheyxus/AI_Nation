/* Studio R0.1 workflow derivations. No DOM, no fetch. */
(function (root) {
  'use strict';

  const MODES = ['image', 'video'];
  const LIFECYCLE = ['QUEUED', 'RUNNING', 'COMPLETE', 'FAILED', 'CANCELLED'];
  const KINDS = ['real', 'fixture', 'unavailable'];
  const APPROVED = {image: 'wan21_t2i_1_3b', video: 'wan21_t2v_1_3b'};
  const ASPECTS = {image: ['16:9', '9:16', '1:1'], video: ['16:9', '9:16']};
  const DURATIONS = ['1.5s', '3s', '5s'];
  // Studio G1: GenLab execution (pinned explicitly; never substituted for the Wan2.1 providers above).
  const GENLAB = {image: 'genlab_sdxl_base_1_0', video: 'genlab_wan22_ti2v_5b'};
  const ENGINES = ['wan21', 'genlab'];
  const GENLAB_WORKERS = ['auto', 'desktop', 'msi', 'asus'];
  const STAGE_TEXT = {
    QUEUED: 'Waiting in the GenLab queue.',
    RESERVING: 'Requesting the GPU reservation (no worker starts until it is held).',
    STARTING_WORKERS: 'Reservation held; starting the GenLab worker.',
    ADMITTING: 'GenLab is checking fresh GPU telemetry on the reserved worker.',
    RUNNING_ON_WORKER: 'Generating on a GenLab worker.',
    ASSEMBLING_ON_MAC: 'Assembling clips on the Mac with ffmpeg.',
    COMPLETE: 'Output verified (sha256) and stored.',
    FAILED: 'Failed.',
    CANCELLED: 'Cancelled while queued.',
  };
  const TONE = {QUEUED: 'info', RUNNING: 'busy', COMPLETE: 'ok', FAILED: 'bad', CANCELLED: 'dim'};
  const SENTENCE = {
    QUEUED: 'Queued. Generation has not started.',
    RUNNING: 'Running.',
    COMPLETE: 'Done.',
    FAILED: 'Failed.',
    CANCELLED: 'Cancelled before generation started.',
  };
  const CODE_TEXT = {
    PRODUCTION_MODEL_HELD: 'The production model is running. This workflow will not stop it.',
    FIXTURE_REFUSED: 'Fixture providers are listed and refused for production jobs.',
    PROVIDER_PIN_REFUSED: 'That provider is not the approved one for this mode, so nothing else was substituted.',
    CANCEL_UNSUPPORTED: 'Generation has started. It cannot be cancelled.',
    JOB_NOT_CANCELLABLE: 'This job is already finished.',
    GPU_BUSY: 'Another Studio job is already running on that node.',
    VRAM_INSUFFICIENT: 'Not enough free GPU memory, and this workflow will not stop another model to free it.',
    WEIGHTS_MISSING: 'The approved model files are not available on the node.',
    NO_COMPATIBLE_NODE: 'No declared node can run this mode now.',
    NODE_OFFLINE: 'The Studio node service did not answer.',
    INVALID_PARAMS: 'The request was rejected as invalid.',
    GENERATION_FAILED: 'The generation back end reported an error.',
    OUTPUT_MISSING: 'The artifact is missing or its digest does not match.',
    CANCELLED: 'Cancelled before generation started.',
    GPU_OOM: 'The GenLab worker ran out of GPU memory. Nothing was retried.',
    NOT_ADMITTED: 'GenLab did not admit the job (telemetry, reservation, or memory check).',
    UNSCHEDULABLE: 'No single GenLab worker can hold this job. GPU memory is never combined.',
    MODEL_UNAVAILABLE: 'The model is not available on any eligible GenLab worker.',
    WORKER_UNAVAILABLE: 'No GenLab worker could be started.',
    OUTPUT_NOT_VERIFIED: 'The output did not match its sha256 after collection.',
    ASSEMBLY_FAILED: 'Mac ffmpeg assembly failed.',
    RESERVATION_UNAVAILABLE: 'The reservation authority is unavailable, so GenLab did not dispatch.',
    GENLAB_DISPATCH_HELD: 'GenLab dispatch is held by configuration. Nothing was queued.',
    PRESET_NOT_ALLOWED_ON_WORKER: 'That preset is not allowed on the chosen worker.',
    TIMEOUT: 'The job exceeded its execution time limit.',
  };

  function codeText(code, detail) {
    if (!code) return detail || '';
    const known = CODE_TEXT[code];
    return known ? known : `${code}${detail ? ' — ' + detail : ''}`;
  }

  function kindOf(row) {
    return row && KINDS.indexOf(row.kind) >= 0 ? row.kind : 'unavailable';
  }

  function genlabView(payload, mode) {
    const nodes = payload && Array.isArray(payload.nodes) ? payload.nodes : [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node || !node.reachable || !node.genlab) continue;
      const rows = Array.isArray(node.providers) ? node.providers : [];
      const row = rows.filter(function (r) { return r && r.provider_id === GENLAB[mode] && r.media_type === mode; })[0];
      if (!row) continue;
      const catalog = (node.genlab.catalog || {})[mode] || {};
      const workers = Array.isArray(node.genlab.workers) ? node.genlab.workers : [];
      return {
        engine: 'genlab', mode: mode, node: node.node_id, providerId: GENLAB[mode], model: row.model || null,
        kind: kindOf(row), available: !!row.available, reason: row.reason || '', productionHeld: false, productionModel: null,
        canGenerate: !!row.production_usable && kindOf(row) === 'real',
        catalog: catalog, workers: workers, modelFiles: Array.isArray(row.model_files) ? row.model_files : [],
        dispatch: node.genlab.dispatch || null, admission: node.genlab.admission || null,
        providers: [{node: node.node_id, providerId: row.provider_id, model: row.model || null, kind: kindOf(row),
          available: !!row.available, productionUsable: !!row.production_usable, approved: !!row.approved_for_production,
          reason: row.reason || ''}],
        sentence: row.production_usable ? 'GenLab is ready. It places each job on one GPU after fresh telemetry and a reservation.'
          : (row.reason || 'GenLab is not usable right now.'),
      };
    }
    return {engine: 'genlab', mode: mode, node: null, providerId: GENLAB[mode], model: null, kind: 'unavailable', available: false,
      reason: 'GenLab is not in the inventory.', productionHeld: false, productionModel: null, canGenerate: false,
      catalog: {}, workers: [], modelFiles: [], providers: [], sentence: 'GenLab is not in the inventory.'};
  }

  function inventoryView(payload, mode, engine) {
    if (MODES.indexOf(mode) < 0) throw new Error('unknown mode');
    if (engine === 'genlab') return genlabView(payload, mode);
    const nodes = payload && Array.isArray(payload.nodes) ? payload.nodes : [];
    const providers = [];
    let chosen = null;
    let held = null;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node || !node.reachable) continue;
      const rows = Array.isArray(node.providers) ? node.providers : [];
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        if (!row || row.media_type !== mode) continue;
        providers.push({
          node: node.node_id,
          providerId: row.provider_id,
          model: row.model || null,
          kind: kindOf(row),
          available: !!row.available,
          productionUsable: !!row.production_usable,
          approved: !!row.approved_for_production,
          reason: row.reason || '',
        });
        if (!chosen && row.provider_id === APPROVED[mode] && row.production_usable && !(node.production && node.production.ready)) {
          chosen = {node: node.node_id, providerId: row.provider_id, model: row.model || null, kind: 'real'};
        }
      }
      if (node.production && node.production.ready && !held && !node.genlab) {
        held = {node: node.node_id, model: node.production.model_id || null};
      }
    }
    const approvedRow = providers.filter(function (row) { return row.providerId === APPROVED[mode]; })[0] || null;
    const productionHeld = !chosen && !!held;
    return {
      engine: 'wan21',
      mode: mode,
      node: chosen ? chosen.node : (held ? held.node : null),
      providerId: APPROVED[mode],
      model: chosen ? chosen.model : (approvedRow ? approvedRow.model : null),
      kind: approvedRow ? approvedRow.kind : 'unavailable',
      available: !!(approvedRow && approvedRow.available),
      reason: approvedRow ? approvedRow.reason : 'Approved provider is not in the inventory.',
      productionHeld: productionHeld,
      productionModel: held ? held.model : null,
      canGenerate: !!chosen && !productionHeld,
      providers: providers,
      sentence: productionHeld
        ? CODE_TEXT.PRODUCTION_MODEL_HELD
        : (chosen ? 'Approved local provider is ready for one job.' : (approvedRow && approvedRow.reason) || 'Approved provider is not usable.'),
    };
  }

  function buildRequest(form, view) {
    const mode = view && view.mode;
    if (MODES.indexOf(mode) < 0) return {error: 'Unknown mode.'};
    const prompt = String(form.prompt || '').trim();
    if (!prompt) return {error: 'Write a prompt first.'};
    if (prompt.length > 2000) return {error: 'Prompt is longer than 2000 characters.'};
    const negative = String(form.negative_prompt || '').trim();
    if (negative.length > 1000) return {error: 'Negative prompt is longer than 1000 characters.'};
    if (view.engine === 'genlab') return buildGenlab(form, view, mode, prompt, negative);
    if (view.productionHeld) return {error: CODE_TEXT.PRODUCTION_MODEL_HELD};
    if (!view.canGenerate) return {error: view.sentence || 'This mode cannot generate right now.'};
    if (view.kind !== 'real' || view.providerId !== APPROVED[mode]) return {error: CODE_TEXT.PROVIDER_PIN_REFUSED};
    const aspect = ASPECTS[mode].indexOf(form.aspect) >= 0 ? form.aspect : '16:9';
    const body = {mode: mode, prompt: prompt, aspect: aspect, provider_id: APPROVED[mode]};
    if (view.node) body.node = view.node;
    if (negative) body.negative_prompt = negative;
    if (mode === 'video') body.duration = DURATIONS.indexOf(form.duration) >= 0 ? form.duration : '1.5s';
    const seedText = String(form.seed == null ? '' : form.seed).trim();
    if (seedText) {
      if (!/^\d{1,10}$/.test(seedText) || Number(seedText) > 2147483647) return {error: 'Seed must be a whole number from 0 to 2147483647.'};
      body.seed = Number(seedText);
    }
    return {body: body};
  }

  function seedOf(form) {
    const seedText = String(form.seed == null ? '' : form.seed).trim();
    if (!seedText) return {};
    if (!/^\d{1,10}$/.test(seedText) || Number(seedText) > 2147483647) return {error: 'Seed must be a whole number from 0 to 2147483647.'};
    return {seed: Number(seedText)};
  }

  function buildGenlab(form, view, mode, prompt, negative) {
    if (!view.canGenerate) return {error: view.sentence || 'GenLab cannot generate right now.'};
    if (view.providerId !== GENLAB[mode]) return {error: CODE_TEXT.PROVIDER_PIN_REFUSED};
    const worker = GENLAB_WORKERS.indexOf(form.worker) >= 0 ? form.worker : 'auto';
    const body = {mode: mode, prompt: prompt, provider_id: GENLAB[mode], worker: worker};
    if (view.node) body.node = view.node;
    if (negative) body.negative_prompt = negative;
    const seed = seedOf(form);
    if (seed.error) return {error: seed.error};
    if (seed.seed !== undefined) body.seed = seed.seed;
    const catalog = view.catalog || {};
    if (mode === 'image') {
      const resolutions = (catalog.resolutions || []).map(function (r) { return r.id; });
      body.resolution = resolutions.indexOf(form.resolution) >= 0 ? form.resolution : '1024x1024';
      const count = Number(String(form.count == null ? '1' : form.count).trim() || '1');
      const max = catalog.max_count || 4;
      if (!Number.isInteger(count) || count < 1 || count > max) return {error: 'Count must be a whole number from 1 to ' + max + '.'};
      body.count = count;
    } else {
      const presets = catalog.presets || [];
      const preset = presets.filter(function (p) { return p.id === form.preset; })[0] || presets[0] || {id: 'P0', allowed_workers: GENLAB_WORKERS.slice(1)};
      if (worker !== 'auto' && (preset.allowed_workers || []).indexOf(worker) < 0) {
        return {error: preset.id + ' runs only on ' + (preset.allowed_workers || []).join(', ') + '.'};
      }
      body.preset = preset.id;
      const shots = String(form.shots || '').split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
      const maxShots = catalog.max_shots || 3;
      if (shots.length > maxShots) return {error: 'At most ' + maxShots + ' shots (one per line).'};
      if (shots.some(function (line) { return line.length > 1000; })) return {error: 'Each shot is limited to 1000 characters.'};
      if (shots.length) body.shots = shots;
    }
    return {body: body};
  }

  function refusal(payload, httpStatus) {
    const detail = payload && payload.detail;
    if (detail && typeof detail === 'object' && detail.code) {
      return {code: detail.code, text: codeText(detail.code, detail.detail), detail: detail.detail || ''};
    }
    return {code: 'HTTP_' + (httpStatus || 0), text: 'Request failed (HTTP ' + (httpStatus || 0) + ').', detail: ''};
  }

  function jobView(job) {
    if (!job || typeof job !== 'object' || !job.job_id) return null;
    const lifecycle = LIFECYCLE.indexOf(job.lifecycle) >= 0 ? job.lifecycle : 'FAILED';
    const provenance = job.provenance || {};
    const artifact = job.artifact || null;
    const params = job.parameters || {};
    const stageInfo = job.execution && typeof job.execution === 'object' ? job.execution : null;
    const rows = [
      ['Prompt', provenance.prompt],
      ['Negative prompt', provenance.negative_prompt],
      ['Model', job.model || provenance.model],
      ['Provider', job.provider_id],
      ['Kind', job.provider_kind],
      ['Back end', provenance.backend],
      ['Node', job.node_id],
      ['Worker', job.worker],
      ['Seed', provenance.seed],
      ['Resolution', params.resolution || (params.width && params.height ? params.width + '×' + params.height : null)],
      ['Preset', params.preset ? params.preset + ' · ' + params.frames + ' frames @ ' + params.fps + ' fps' : null],
      ['Shots', Array.isArray(params.shots) && params.shots.length > 1 ? params.shots.length : null],
      ['Duration (s)', provenance.duration_s],
      ['Wall time (s)', provenance.wall_s],
      ['Model files', modelFiles(provenance.model_files)],
      ['SHA-256', artifact ? artifact.sha256 : provenance.sha256],
      ['Bytes', artifact ? artifact.bytes : provenance.bytes],
      ['Output', artifact ? artifact.relative_path : provenance.output_location],
      ['Production model displaced', provenance.production_model_displaced === true ? 'yes' : 'no'],
    ];
    return {
      jobId: job.job_id,
      node: job.node_id,
      mode: job.mode,
      lifecycle: lifecycle,
      tone: TONE[lifecycle] || 'dim',
      sentence: SENTENCE[lifecycle] || '',
      terminal: lifecycle === 'COMPLETE' || lifecycle === 'FAILED' || lifecycle === 'CANCELLED',
      cancellable: lifecycle === 'QUEUED',
      code: job.failure_code || null,
      failureText: job.failure_code ? codeText(job.failure_code, job.failure_detail) : '',
      mediaUrl: job.media_url || null,
      mediaKind: job.mode === 'video' ? 'video' : 'image',
      worker: job.worker || null,
      stage: stageInfo ? stageInfo.stage || null : null,
      stageText: stageInfo ? (stageInfo.detail || STAGE_TEXT[stageInfo.stage] || '') : '',
      engine: GENLAB[job.mode] === job.provider_id ? 'genlab' : 'wan21',
      provenance: rows.filter(function (row) { return row[1] !== null && row[1] !== undefined && row[1] !== ''; }),
    };
  }

  function modelFiles(files) {
    if (!Array.isArray(files) || !files.length) return null;
    return files.map(function (f) { return f.file + ' sha256 ' + String(f.sha256 || '').slice(0, 12) + '…'; }).join('; ');
  }

  function reuseForm(settings) {
    if (!settings || settings.submits !== false) return {error: 'Reuse settings did not load.'};
    return {
      mode: settings.mode,
      prompt: settings.prompt || '',
      negative_prompt: settings.negative_prompt || '',
      aspect: settings.aspect || '16:9',
      duration: settings.duration || '1.5s',
      seed: settings.seed == null ? '' : String(settings.seed),
      provider_id: settings.provider_id,
      engine: GENLAB[settings.mode] === settings.provider_id ? 'genlab' : 'wan21',
      resolution: settings.resolution || '1024x1024',
      preset: settings.preset || 'P0',
      worker: settings.worker || 'auto',
      shots: Array.isArray(settings.shots) ? settings.shots.join('\n') : '',
    };
  }

  function hasProgressPercent(value) {
    const keys = [];
    (function walk(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      Object.keys(node).forEach(function (key) {
        keys.push(key);
        walk(node[key]);
      });
    })(value);
    return keys.some(function (key) { return key.toLowerCase().indexOf('percent') >= 0 || key === 'progress'; });
  }

  const api = {
    MODES: MODES, LIFECYCLE: LIFECYCLE, KINDS: KINDS, APPROVED: APPROVED, ASPECTS: ASPECTS, DURATIONS: DURATIONS,
    GENLAB: GENLAB, ENGINES: ENGINES, GENLAB_WORKERS: GENLAB_WORKERS, STAGE_TEXT: STAGE_TEXT,
    TONE: TONE, CODE_TEXT: CODE_TEXT, codeText: codeText, inventoryView: inventoryView, buildRequest: buildRequest,
    refusal: refusal, jobView: jobView, reuseForm: reuseForm, hasProgressPercent: hasProgressPercent,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AINationStudioR01Derive = api;
})(globalThis);
