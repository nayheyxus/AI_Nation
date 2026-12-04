/* Studio R2 creative workspace — pure derivations. No DOM, no fetch, no timers.
   Builds on the accepted Studio R0.1/G1 derivations (studio-r01-derive.js); it never re-implements
   request validation, provider pinning or refusal text. Nothing here starts, stops or loads a model. */
(function (root) {
  'use strict';
  const D = root.AINationStudioR01Derive || (typeof require === 'function' ? require('./studio-r01-derive.js') : null);

  const WORKSPACES = [
    {id: 'quick', label: 'Quick Create', hint: 'One prompt, one result'},
    {id: 'fleet', label: 'Fleet Render', hint: 'Same idea, several GPUs'},
    {id: 'story', label: 'Storyboard', hint: 'Scenes in order'},
    {id: 'video', label: 'Video', hint: 'Shots and clips'},
    {id: 'library', label: 'Library', hint: 'Everything you made'},
    {id: 'workers', label: 'Render Fleet', hint: 'GPUs and models'},
  ];

  /* ------------------------------------------------------------ worker cards */
  // Display states. READY is only ever taken from the worker lifecycle GenLab reports, never from reachability.
  const STATES = ['OFF', 'STARTING', 'READY', 'BUSY', 'STOPPING', 'ERROR', 'UNKNOWN'];
  const LIFECYCLE_TO_STATE = {
    STOPPED: 'OFF', EXITED_CONFIRMED: 'OFF',
    STARTING: 'STARTING', STARTUP_UNKNOWN: 'STARTING',
    READY: 'READY',
    STOPPING: 'STOPPING',
    NOT_READY: 'ERROR', REFUSED: 'ERROR', LOST: 'ERROR', STOP_UNCONFIRMED: 'ERROR', UNUSABLE: 'ERROR',
  };
  const STATE_TONE = {OFF: 'dim', STARTING: 'busy', READY: 'ok', BUSY: 'busy', STOPPING: 'busy', ERROR: 'bad', UNKNOWN: 'dim'};
  const STATE_TEXT = {
    OFF: 'Not running. It starts only when you send it work.',
    STARTING: 'Starting for a submitted job.',
    READY: 'Running and ready (reported by GenLab).',
    BUSY: 'Rendering a job.',
    STOPPING: 'Releasing its GPU.',
    ERROR: 'Needs attention.',
    UNKNOWN: 'State not reported.',
  };
  // Lifecycle controls Studio wants but the backend does not offer yet (see STUDIO-R2-BACKEND-CONTRACT.md §2).
  const LIFECYCLE_PENDING = 'Not available yet: GenLab has no warm-up/unload endpoint. A worker starts only when a job is submitted to it, after a reservation.';

  function workerState(row, busyNodes) {
    if (!row || typeof row !== 'object') return 'UNKNOWN';
    if (busyNodes && busyNodes.indexOf(row.node) >= 0) return 'BUSY';
    if (row.state === null || row.state === undefined || row.state === '') return 'OFF';
    return LIFECYCLE_TO_STATE[row.state] || 'UNKNOWN';
  }

  function capabilities(node, catalog) {
    const out = [];
    const img = (catalog && catalog.image) || {};
    const vid = (catalog && catalog.video) || {};
    const res = (img.resolutions || []);
    if (res.length) {
      const qualified = res.filter(function (r) { return (r.qualified_on || []).indexOf(node) >= 0; });
      out.push({kind: 'image', label: 'Images · SDXL',
        detail: qualified.length ? qualified.map(function (r) { return r.width + '×' + r.height; }).join(', ') + ' qualified'
          : 'no resolution qualified on this worker yet (first run is a probe)', qualified: qualified.length > 0});
    }
    const presets = (vid.presets || []).filter(function (p) { return (p.qualified_on || p.allowed_workers || []).indexOf(node) >= 0; });
    out.push({kind: 'video', label: 'Video · Wan2.2 TI2V 5B',
      detail: presets.length ? presets.map(function (p) { return p.id + ' ' + p.width + '×' + p.height + ' ' + p.duration_s + 's'; }).join(', ') + ' qualified' : 'no video preset qualified on this worker yet',
      qualified: presets.length > 0});
    return out;
  }

  function workerCard(row, opts) {
    opts = opts || {};
    const state = workerState(row, opts.busyNodes || []);
    const fresh = row && row.observed === 'fresh';
    const free = fresh && typeof row.free_mib === 'number' ? row.free_mib : null;
    const total = row && typeof row.vram_total_mib === 'number' ? row.vram_total_mib : null;
    const why = state === 'ERROR' ? (row.detail || 'GenLab reported ' + row.state)
      : (!fresh ? (row && row.observation) || 'No fresh GPU telemetry.' : '');
    return {
      node: row && row.node || '?',
      gpu: row && row.gpu || 'GPU not reported',
      vramTotalMib: total, freeMib: free,
      memoryText: free !== null ? Math.round(free).toLocaleString('en-US') + ' MiB free' + (total ? ' of ' + Math.round(total).toLocaleString('en-US') : '')
        : 'memory not reported',
      memoryPct: free !== null && total ? Math.max(0, Math.min(100, Math.round(100 * (total - free) / total))) : null,
      telemetry: fresh ? 'fresh' : 'none',
      state: state, tone: STATE_TONE[state], stateText: STATE_TEXT[state], why: why,
      lifecycle: row && row.state || null,
      modelSets: row && Array.isArray(row.model_sets) ? row.model_sets.slice() : [],
      capabilities: capabilities(row && row.node, opts.catalog || {}),
      owner: row && row.owner ? String(row.owner) : null,   // not reported by GenLab today; shown as "not reported"
      selectable: !!(row && fresh && state !== 'ERROR'),
      selectWhy: !row ? 'unknown worker' : (state === 'ERROR' ? why : (!fresh ? 'No fresh GPU telemetry, so it cannot be offered work.' : '')),
      warmUp: {enabled: false, why: LIFECYCLE_PENDING},
      unload: {enabled: false, why: LIFECYCLE_PENDING},
      idleUnload: {enabled: false, why: LIFECYCLE_PENDING},
    };
  }

  function busyNodesFrom(jobs) {
    const out = [];
    (jobs || []).forEach(function (j) {
      const v = j && j.lifecycle ? j : null;
      if (v && v.lifecycle === 'RUNNING' && v.worker && out.indexOf(v.worker) < 0) out.push(v.worker);
    });
    return out;
  }

  // Full GenLab catalog ({image, video}) as reported by the node inventory; the per-mode view catalog lacks the other mode.
  function genlabCatalog(inventory) {
    const nodes = (inventory && inventory.nodes) || [];
    for (let i = 0; i < nodes.length; i++) { const g = nodes[i] && nodes[i].genlab; if (g && g.catalog && (g.catalog.image || g.catalog.video)) return g.catalog; }
    return null;
  }

  function fleetView(inventory, jobs) {
    const gen = D.inventoryView(inventory, 'image', 'genlab');
    const busy = busyNodesFrom(jobs);
    const rows = gen.workers || [];
    return {
      present: !!gen.node, node: gen.node, dispatch: gen.dispatch, canGenerate: gen.canGenerate, sentence: gen.sentence,
      held: gen.dispatch && gen.dispatch !== 'enabled',
      cards: rows.map(function (r) { return workerCard(r, {busyNodes: busy, catalog: genlabCatalog(inventory) || gen.catalog}); }),
      note: 'Only GenLab-declared workers are listed. A REINS machine is not a Studio worker unless GenLab declares and qualifies it.',
    };
  }

  /* ------------------------------------------------------------ fleet render */
  // One independent job per selected worker. GenLab still places, reserves and admits each job; nothing is combined.
  function fleetRequests(form, view, selected, perWorker) {
    const workers = (selected || []).filter(function (w, i, a) { return D.GENLAB_WORKERS.indexOf(w) > 0 && a.indexOf(w) === i; });
    if (!workers.length) return {error: 'Select at least one worker.'};
    const out = [];
    for (let i = 0; i < workers.length; i++) {
      const w = workers[i];
      const prompt = perWorker ? String((form.prompts || {})[w] || '').trim() : form.prompt;
      const built = D.buildRequest(Object.assign({}, form, {prompt: prompt, worker: w}), view);
      if (built.error) return {error: w + ': ' + built.error};
      out.push({worker: w, body: built.body});
    }
    return {requests: out};
  }

  /* ------------------------------------------------------------ storyboard */
  let seq = 0;
  function uid(prefix, now) { seq += 1; return prefix + '-' + (now || Date.now()).toString(36) + '-' + seq.toString(36); }

  function newScene(fields, now) {
    fields = fields || {};
    return {
      id: fields.id || uid('sc', now), title: String(fields.title || '').slice(0, 120), prompt: String(fields.prompt || '').slice(0, 1000),
      characterIds: Array.isArray(fields.characterIds) ? fields.characterIds.slice() : [],
      refs: Array.isArray(fields.refs) ? fields.refs.slice(0, 4) : [], worker: fields.worker || 'auto',
      mode: fields.mode === 'video' ? 'video' : 'image', output: fields.output || null,
    };
  }

  function newProject(fields, now) {
    fields = fields || {};
    return {
      schema: 'aination.studio.storyboard/1', id: fields.id || uid('sb', now), title: String(fields.title || 'Untitled storyboard').slice(0, 120),
      narrative: String(fields.narrative || ''), style: String(fields.style || ''),
      characters: Array.isArray(fields.characters) ? fields.characters.slice() : [],
      scenes: Array.isArray(fields.scenes) ? fields.scenes.map(function (s) { return newScene(s, now); }) : [],
      updated: now || Date.now(),
    };
  }

  // Deterministic, no AI: split a narrative into clause-sized scene drafts. The user edits the result.
  function splitNarrative(text) {
    return String(text || '')
      .split(/(?:[.!?;]+\s*|,\s*(?:and|then)\s+|,\s*|\s+(?:and then|then|and)\s+)/i)
      .map(function (s) { return s.replace(/^\s*(?:and|then)\s+/i, '').trim(); })
      .filter(function (s) { return s.length > 1; })
      .slice(0, 24);
  }

  function scenesFromNarrative(project, now) {
    const parts = splitNarrative(project.narrative);
    return Object.assign({}, project, {
      scenes: parts.map(function (p, i) { return newScene({title: 'Scene ' + (i + 1), prompt: p}, now); }), updated: now || Date.now(),
    });
  }

  function moveScene(project, id, delta) {
    const scenes = project.scenes.slice();
    const i = scenes.findIndex(function (s) { return s.id === id; });
    const j = i + delta;
    if (i < 0 || j < 0 || j >= scenes.length) return project;
    const tmp = scenes[i]; scenes[i] = scenes[j]; scenes[j] = tmp;
    return Object.assign({}, project, {scenes: scenes, updated: Date.now()});
  }

  function moveSceneTo(project, id, index) {
    const scenes = project.scenes.slice();
    const i = scenes.findIndex(function (s) { return s.id === id; });
    if (i < 0) return project;
    const item = scenes.splice(i, 1)[0];
    scenes.splice(Math.max(0, Math.min(scenes.length, index)), 0, item);
    return Object.assign({}, project, {scenes: scenes, updated: Date.now()});
  }

  function updateScene(project, id, patch) {
    return Object.assign({}, project, {updated: Date.now(), scenes: project.scenes.map(function (s) {
      return s.id === id ? newScene(Object.assign({}, s, patch)) : s;
    })});
  }

  function removeScene(project, id) {
    return Object.assign({}, project, {updated: Date.now(), scenes: project.scenes.filter(function (s) { return s.id !== id; })});
  }

  function insertScene(project, afterId, fields) {
    const scenes = project.scenes.slice();
    const i = afterId ? scenes.findIndex(function (s) { return s.id === afterId; }) : scenes.length - 1;
    scenes.splice(i + 1, 0, newScene(fields || {title: 'Scene ' + (scenes.length + 1)}));
    return Object.assign({}, project, {scenes: scenes, updated: Date.now()});
  }

  // Continuity: recurring characters and the project style are appended to every scene that uses them.
  function composePrompt(project, scene) {
    const chars = (project.characters || []).filter(function (c) { return scene.characterIds.indexOf(c.id) >= 0 && c.description; });
    const parts = [String(scene.prompt || '').trim()];
    chars.forEach(function (c) { parts.push(c.name + ': ' + c.description.trim()); });
    if (String(project.style || '').trim()) parts.push(String(project.style).trim());
    return parts.filter(Boolean).join('. ').slice(0, 2000);
  }

  function sceneRequest(project, scene, view, extra) {
    const prompt = composePrompt(project, scene);
    if (!String(scene.prompt || '').trim()) return {error: 'Write this scene\'s prompt first.'};
    return D.buildRequest(Object.assign({}, extra || {}, {prompt: prompt, worker: scene.worker || 'auto'}), view);
  }

  function readProjects(raw) {
    let list;
    try { list = JSON.parse(raw || '[]'); } catch (_e) { return []; }
    if (!Array.isArray(list)) return [];
    return list.filter(function (p) { return p && p.schema === 'aination.studio.storyboard/1' && typeof p.id === 'string'; })
      .map(function (p) { return newProject(p, p.updated); });
  }

  /* ------------------------------------------------------------ video */
  function videoRequest(form, view) {
    const shots = (form.shots || []).map(function (s) { return String(s || '').trim(); }).filter(Boolean);
    const prompt = String(form.prompt || '').trim() || shots[0] || '';
    return D.buildRequest({prompt: prompt, negative_prompt: form.negative_prompt, preset: form.preset, worker: form.worker,
      seed: form.seed, shots: shots.join('\n')}, view);
  }

  function clipsOf(job) {
    const prov = (job && job.provenance) || {};
    const clips = Array.isArray(prov.clips) ? prov.clips : [];
    return clips.map(function (c, i) {
      return {index: i + 1, worker: c.worker || null, seconds: c.duration_s || c.wall_s || null, sha256: c.sha256 || null, prompt: c.prompt || null};
    });
  }

  /* ------------------------------------------------------------ library */
  function libraryItem(job) {
    const v = D.jobView(job);
    if (!v) return null;
    const prov = job.provenance || {};
    return {
      key: v.node + '/' + v.jobId, node: v.node, jobId: v.jobId, mode: v.mode, lifecycle: v.lifecycle, tone: v.tone,
      mediaUrl: v.mediaUrl, mediaKind: v.mediaKind, worker: v.worker, engine: v.engine,
      prompt: prov.prompt || '', wallS: typeof prov.wall_s === 'number' ? prov.wall_s : null,
      created: job.created_at || job.submitted_at || null, group: job.group || null,
      clips: clipsOf(job), failure: v.failureText, details: v.provenance,
    };
  }

  function libraryView(payload, filter) {
    const jobs = payload && Array.isArray(payload.jobs) ? payload.jobs : [];
    const errors = payload && Array.isArray(payload.errors) ? payload.errors : [];
    const items = jobs.map(libraryItem).filter(Boolean);
    const f = filter || {};
    const shown = items.filter(function (it) {
      if (f.mode && f.mode !== 'all' && it.mode !== f.mode) return false;
      if (f.done && it.lifecycle !== 'COMPLETE') return false;
      if (f.q && (it.prompt + ' ' + (it.worker || '')).toLowerCase().indexOf(String(f.q).toLowerCase()) < 0) return false;
      return true;
    });
    return {items: shown, total: items.length, errors: errors};
  }

  function fleetResults(jobs, groupWorkers) {
    // side-by-side tiles for a fleet render: one per worker, in the order the user picked them
    return (groupWorkers || []).map(function (entry) {
      const job = (jobs || []).filter(function (j) { return j && j.job_id === entry.jobId; })[0] || null;
      const v = job ? D.jobView(job) : null;
      const prov = job ? job.provenance || {} : {};
      const params = job ? job.parameters || {} : {};
      return {
        worker: entry.worker, jobId: entry.jobId, node: entry.node, refused: entry.refused || null,
        lifecycle: v ? v.lifecycle : (entry.refused ? 'REFUSED' : 'QUEUED'), tone: v ? v.tone : (entry.refused ? 'bad' : 'info'),
        stageText: v ? v.stageText : '', mediaUrl: v ? v.mediaUrl : null, mediaKind: v ? v.mediaKind : 'image',
        wallS: typeof prov.wall_s === 'number' ? prov.wall_s : null,
        settings: [params.resolution, prov.seed !== undefined && prov.seed !== null ? 'seed ' + prov.seed : null, job && job.model].filter(Boolean).join(' · '),
        failure: v ? v.failureText : (entry.refused || ''),
      };
    });
  }

  const api = {
    WORKSPACES: WORKSPACES, STATES: STATES, LIFECYCLE_TO_STATE: LIFECYCLE_TO_STATE, LIFECYCLE_PENDING: LIFECYCLE_PENDING,
    workerState: workerState, workerCard: workerCard, fleetView: fleetView, busyNodesFrom: busyNodesFrom,
    fleetRequests: fleetRequests, fleetResults: fleetResults,
    newProject: newProject, newScene: newScene, splitNarrative: splitNarrative, scenesFromNarrative: scenesFromNarrative,
    moveScene: moveScene, moveSceneTo: moveSceneTo, updateScene: updateScene, removeScene: removeScene, insertScene: insertScene,
    composePrompt: composePrompt, sceneRequest: sceneRequest, readProjects: readProjects,
    videoRequest: videoRequest, clipsOf: clipsOf, libraryItem: libraryItem, libraryView: libraryView,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AINationStudioR2Derive = api;
})(globalThis);
