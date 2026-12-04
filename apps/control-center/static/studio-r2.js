/* Studio R2 creative workspace UI. Lives inside the existing Studio R0.1 dialog (same button, same dialog).
   Talks only to the existing /api/studio/r0.1/* routes. Opening Studio or switching workspaces never starts,
   loads or stops a model: the only writes are the job submissions the user presses Generate for.
   Quick Create IS the accepted R0.1/G1 form, untouched and still driven by studio-r01.js. */
(function (root) {
  'use strict';
  const D = root.AINationStudioR01Derive || (typeof require === 'function' ? require('./studio-r01-derive.js') : null);
  const R2 = root.AINationStudioR2Derive || (typeof require === 'function' ? require('./studio-r2-derive.js') : null);
  const API = '/api/studio/r0.1';
  const STORE_KEY = 'aination.studio.r2.storyboards';
  const POLL_MS = 2000;
  const esc = function (v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]; });
  };
  const chip = function (label, tone) { return '<span class="studio-chip studio-' + esc(tone) + '">' + esc(label) + '</span>'; };
  const secs = function (s) { return typeof s === 'number' ? (s < 60 ? s.toFixed(1) + ' s' : Math.floor(s / 60) + ' min ' + Math.round(s % 60) + ' s') : ''; };
  function media(url, kind, cls, controls) {
    if (!url) return '<div class="r2-media-empty ' + esc(cls || '') + '"><span>No output yet</span></div>';
    return kind === 'video'
      ? '<video class="' + esc(cls || '') + '" src="' + esc(url) + '" preload="metadata" playsinline muted' + (controls ? ' controls' : '') + '></video>'
      : '<img class="' + esc(cls || '') + '" src="' + esc(url) + '" alt="" loading="lazy">';
  }
  function opts(list, current) {
    return list.map(function (o) {
      const v = typeof o === 'string' ? o : o.value; const l = typeof o === 'string' ? o : o.label;
      return '<option value="' + esc(v) + '"' + (v === current ? ' selected' : '') + (o.disabled ? ' disabled' : '') + '>' + esc(l) + '</option>';
    }).join('');
  }

  function mount(doc, fetchFn, storage) {
    const $ = function (id) { return doc.getElementById(id); };
    const dialog = $('studio-r01-dialog');
    const rail = $('studio-r2-rail');
    if (!dialog || !rail || !D || !R2) return null;
    const store = storage || (function () { try { return root.localStorage; } catch (_e) { return null; } })();
    const S = {
      ws: 'quick', inventory: null, jobs: null, timers: {}, fleet: {selected: [], perWorker: false, mode: 'image', group: []},
      projects: [], projectId: null, video: {shots: ['', ''], result: null}, libFilter: {mode: 'all', done: false, q: ''}, libOpen: null,
    };

    function sget(k) { try { return store ? store.getItem(k) : null; } catch (_e) { return null; } }
    function sset(k, v) { try { if (store) store.setItem(k, v); } catch (_e) { /* per-viewer convenience only */ } }
    async function getJson(url, init) {
      const r = await fetchFn(url, Object.assign({cache: 'no-store'}, init || {}));
      let body = null; try { body = await r.json(); } catch (_e) { body = null; }
      return {ok: r.ok, status: r.status, body: body};
    }
    async function postJob(body) {
      return getJson(API + '/jobs', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    }
    async function readInventory() {
      try { const r = await getJson(API + '/inventory'); if (r.ok && r.body) S.inventory = r.body; } catch (_e) { /* shown as unavailable */ }
    }
    async function readJobs(limit) {
      try { const r = await getJson(API + '/jobs?limit=' + (limit || 50)); if (r.ok && r.body) S.jobs = r.body; } catch (_e) { /* optional */ }
    }
    function genView(mode) { return D.inventoryView(S.inventory, mode, 'genlab'); }
    function stopTimers() { Object.keys(S.timers).forEach(function (k) { clearTimeout(S.timers[k]); }); S.timers = {}; }
    function poll(node, jobId, onUpdate) {
      const key = node + '/' + jobId;
      clearTimeout(S.timers[key]);
      (async function tick() {
        let job = null;
        try {
          const r = await getJson(API + '/nodes/' + encodeURIComponent(node) + '/jobs/' + encodeURIComponent(jobId));
          if (r.ok && r.body && r.body.job_id) job = r.body;
        } catch (_e) { /* retry on the next tick */ }
        if (job) onUpdate(job);
        const v = job ? D.jobView(job) : null;
        if (!v || !v.terminal) { if (dialog.open) S.timers[key] = setTimeout(tick, POLL_MS); }
        else delete S.timers[key];
      })();
    }
    function say(id, text, tone) { const el = $(id); if (el) { el.textContent = text || ''; el.className = 'r2-status' + (tone ? ' studio-' + tone : ''); } }

    /* ------------------------------------------------------------ navigation */
    function show(ws) {
      if (!R2.WORKSPACES.some(function (w) { return w.id === ws; })) ws = 'quick';
      S.ws = ws;
      R2.WORKSPACES.forEach(function (w) {
        const b = $('studio-r2-tab-' + w.id); const p = $('studio-r2-panel-' + w.id);
        if (b) b.setAttribute('aria-selected', String(w.id === ws));
        if (p) p.hidden = w.id !== ws;
      });
      if (ws === 'fleet') loadFleet();
      else if (ws === 'workers') loadWorkers();
      else if (ws === 'library') loadLibrary();
      else if (ws === 'story') renderStory();
      else if (ws === 'video') loadVideo();
    }
    rail.addEventListener('click', function (e) {
      const b = e.target.closest('[data-ws]'); if (b) show(b.dataset.ws);
    });

    /* ------------------------------------------------------------ render fleet (worker cards) */
    function workerCardHtml(c, compact) {
      const bar = c.memoryPct === null ? '<div class="r2-mem r2-mem-unknown"><i></i></div>'
        : '<div class="r2-mem" title="' + esc(c.memoryText) + '"><i style="width:' + c.memoryPct + '%"></i></div>';
      const caps = c.capabilities.map(function (k) {
        return '<li>' + chip(k.qualified ? 'QUALIFIED' : 'NOT QUALIFIED', k.qualified ? 'ok' : 'dim') + ' <b>' + esc(k.label) + '</b> <span>' + esc(k.detail) + '</span></li>';
      }).join('');
      const head = '<header><div><div class="r2-wname">' + esc(c.node.toUpperCase()) + '</div><div class="r2-wgpu">' + esc(c.gpu) + '</div></div>' +
        chip(c.state, c.tone) + '</header>' + bar + '<div class="r2-wmem">' + esc(c.memoryText) +
        (c.telemetry === 'fresh' ? '' : ' · <span class="studio-dim">no fresh telemetry</span>') + '</div>';
      if (compact) return head;
      return head + '<p class="r2-wstate">' + esc(c.stateText) + (c.why ? ' <span class="studio-busy">' + esc(c.why) + '</span>' : '') + '</p>' +
        '<ul class="r2-caps">' + caps + '</ul>' +
        '<dl class="r2-wfacts"><dt>Model sets</dt><dd>' + esc(c.modelSets.join(', ') || 'not reported') + '</dd>' +
        '<dt>GPU owner</dt><dd>' + esc(c.owner || 'not reported by GenLab') + '</dd>' +
        '<dt>Lifecycle</dt><dd>' + esc(c.lifecycle || 'none (not started)') + '</dd></dl>' +
        '<div class="r2-wactions"><button type="button" class="btn" disabled title="' + esc(c.warmUp.why) + '">WARM UP</button>' +
        '<button type="button" class="btn" disabled title="' + esc(c.unload.why) + '">UNLOAD</button>' +
        '<label class="r2-toggle" title="' + esc(c.idleUnload.why) + '"><input type="checkbox" disabled> Auto-unload when idle</label></div>' +
        '<p class="r2-fine">' + esc(c.warmUp.why) + '</p>';
    }
    async function loadWorkers() {
      say('studio-r2-workers-status', 'Reading the render fleet…');
      await Promise.all([readInventory(), readJobs(20)]);
      renderWorkers();
    }
    function renderWorkers() {
      const fv = R2.fleetView(S.inventory, S.jobs && S.jobs.jobs);
      const grid = $('studio-r2-workers-grid');
      if (!fv.present) { grid.innerHTML = ''; say('studio-r2-workers-status', 'GenLab is not in the Studio inventory, so no render workers are listed.', 'dim'); return; }
      grid.innerHTML = fv.cards.map(function (c) { return '<article class="r2-worker r2-state-' + esc(c.state.toLowerCase()) + '">' + workerCardHtml(c, false) + '</article>'; }).join('') ||
        '<p class="studio-sentence">GenLab reported no workers.</p>';
      say('studio-r2-workers-status', (fv.held ? 'Dispatch is HELD by configuration: jobs are refused and no worker starts. ' : '') + fv.note, fv.held ? 'busy' : '');
    }

    /* ------------------------------------------------------------ fleet render */
    async function loadFleet() {
      say('studio-r2-fleet-status', 'Reading workers…');
      await Promise.all([readInventory(), readJobs(20)]);
      renderFleet();
    }
    function renderFleet() {
      const fv = R2.fleetView(S.inventory, S.jobs && S.jobs.jobs);
      const view = genView(S.fleet.mode);
      const cat = view.catalog || {};
      $('studio-r2-fleet-mode-image').setAttribute('aria-pressed', String(S.fleet.mode === 'image'));
      $('studio-r2-fleet-mode-video').setAttribute('aria-pressed', String(S.fleet.mode === 'video'));
      const size = $('studio-r2-fleet-size');
      size.innerHTML = S.fleet.mode === 'image'
        ? opts((cat.resolutions || []).map(function (r) { return {value: r.id, label: r.width + '×' + r.height}; }), size.value || '1024x1024')
        : opts((cat.presets || []).map(function (p) { return {value: p.id, label: p.id + ' · ' + p.width + '×' + p.height + ' · ' + p.duration_s + ' s'}; }), size.value || 'P0');
      $('studio-r2-fleet-size-label').firstChild.nodeValue = S.fleet.mode === 'image' ? 'Size' : 'Clip preset';
      $('studio-r2-fleet-per').checked = S.fleet.perWorker;
      $('studio-r2-fleet-prompt-wrap').hidden = S.fleet.perWorker;
      const picks = $('studio-r2-fleet-workers');
      picks.innerHTML = fv.cards.map(function (c) {
        const on = S.fleet.selected.indexOf(c.node) >= 0;
        return '<label class="r2-pick' + (on ? ' on' : '') + (c.selectable ? '' : ' off') + '" title="' + esc(c.selectWhy) + '">' +
          '<input type="checkbox" data-worker="' + esc(c.node) + '"' + (on ? ' checked' : '') + (c.selectable ? '' : ' disabled') + '>' +
          workerCardHtml(c, true) + (c.selectable ? '' : '<p class="r2-fine">' + esc(c.selectWhy) + '</p>') +
          (S.fleet.perWorker && on ? '<textarea class="r2-perprompt" data-prompt-for="' + esc(c.node) + '" rows="3" maxlength="2000" placeholder="Prompt for ' + esc(c.node) + '">' +
            esc((S.fleet.prompts || {})[c.node] || '') + '</textarea>' : '') + '</label>';
      }).join('') || '<p class="studio-sentence">No GenLab render workers are declared.</p>';
      const n = S.fleet.selected.length;
      const go = $('studio-r2-fleet-go');
      go.disabled = !n || !view.canGenerate;
      go.textContent = n ? 'RENDER ON ' + n + ' WORKER' + (n > 1 ? 'S' : '') : 'SELECT WORKERS';
      say('studio-r2-fleet-status', !fv.present ? 'GenLab is not in the Studio inventory.' : (view.canGenerate
        ? 'Nothing runs until you press Render. Each selected worker gets its own independent job; GPUs are never combined.'
        : view.sentence), view.canGenerate ? '' : 'busy');
      renderFleetResults();
    }
    function renderFleetResults() {
      const box = $('studio-r2-fleet-results');
      const tiles = R2.fleetResults(S.fleet.jobs || [], S.fleet.group);
      box.innerHTML = tiles.map(function (t) {
        return '<figure class="r2-tile">' + media(t.mediaUrl, t.mediaKind, 'r2-tile-media', t.mediaKind === 'video') +
          '<figcaption><div class="r2-tile-top"><b>' + esc(t.worker.toUpperCase()) + '</b>' + chip(t.lifecycle, t.tone) + '</div>' +
          '<div class="r2-fine">' + esc([t.wallS !== null ? secs(t.wallS) : '', t.settings].filter(Boolean).join(' · ') || t.stageText) + '</div>' +
          (t.failure ? '<div class="studio-bad r2-fine">' + esc(t.failure) + '</div>' : '') + '</figcaption></figure>';
      }).join('');
      box.hidden = !tiles.length;
    }
    async function fleetGo() {
      const view = genView(S.fleet.mode);
      const form = {prompt: $('studio-r2-fleet-prompt').value, prompts: S.fleet.prompts || {}, seed: $('studio-r2-fleet-seed').value,
        resolution: S.fleet.mode === 'image' ? $('studio-r2-fleet-size').value : undefined, count: '1',
        preset: S.fleet.mode === 'video' ? $('studio-r2-fleet-size').value : undefined};
      const built = R2.fleetRequests(form, view, S.fleet.selected, S.fleet.perWorker);
      if (built.error) { say('studio-r2-fleet-status', built.error, 'bad'); return; }
      $('studio-r2-fleet-go').disabled = true;
      S.fleet.group = []; S.fleet.jobs = [];
      say('studio-r2-fleet-status', 'Submitting ' + built.requests.length + ' independent job(s)…');
      for (let i = 0; i < built.requests.length; i++) {
        const rq = built.requests[i];
        let r = null;
        try { r = await postJob(rq.body); } catch (_e) { r = {ok: false, status: 0, body: null}; }
        if (r.body && r.body.job_id && r.body.lifecycle) {
          S.fleet.group.push({worker: rq.worker, jobId: r.body.job_id, node: r.body.node_id});
          S.fleet.jobs.push(r.body);
          poll(r.body.node_id, r.body.job_id, function (job) {
            S.fleet.jobs = S.fleet.jobs.filter(function (j) { return j.job_id !== job.job_id; }).concat([job]);
            renderFleetResults();
          });
        } else {
          S.fleet.group.push({worker: rq.worker, jobId: null, refused: D.refusal(r.body, r.status).text});
        }
      }
      renderFleetResults();
      const refused = S.fleet.group.filter(function (g) { return g.refused; }).length;
      say('studio-r2-fleet-status', refused ? refused + ' of ' + built.requests.length + ' request(s) were refused; see the tiles.' : 'Submitted. GenLab reserves and admits each job before its worker starts.', refused ? 'busy' : '');
      $('studio-r2-fleet-go').disabled = false;
    }
    $('studio-r2-panel-fleet').addEventListener('change', function (e) {
      const t = e.target;
      if (t.dataset.worker) {
        const w = t.dataset.worker; const i = S.fleet.selected.indexOf(w);
        if (t.checked && i < 0) S.fleet.selected.push(w); else if (!t.checked && i >= 0) S.fleet.selected.splice(i, 1);
        renderFleet();
      } else if (t.id === 'studio-r2-fleet-per') { S.fleet.perWorker = t.checked; renderFleet(); }
    });
    $('studio-r2-panel-fleet').addEventListener('input', function (e) {
      const w = e.target.dataset && e.target.dataset.promptFor;
      if (w) { S.fleet.prompts = S.fleet.prompts || {}; S.fleet.prompts[w] = e.target.value; }
    });
    $('studio-r2-panel-fleet').addEventListener('click', function (e) {
      const m = e.target.closest('[data-fleet-mode]');
      if (m) { S.fleet.mode = m.dataset.fleetMode; $('studio-r2-fleet-size').value = ''; renderFleet(); }
      if (e.target.id === 'studio-r2-fleet-go') fleetGo();
    });

    /* ------------------------------------------------------------ storyboard */
    function saveProjects() { sset(STORE_KEY, JSON.stringify(S.projects)); }
    function current() { return S.projects.filter(function (p) { return p.id === S.projectId; })[0] || null; }
    function setCurrent(p) {
      S.projects = S.projects.map(function (x) { return x.id === p.id ? p : x; });
      saveProjects();
    }
    function ensureProject() {
      if (!S.projects.length) S.projects = R2.readProjects(sget(STORE_KEY));
      if (!S.projects.length) {
        const p = R2.newProject({title: 'First storyboard', narrative: 'Dog walks to the store, buys gum, and pays the cashier.',
          characters: [{id: 'ch-dog', name: 'Dog', description: 'a scruffy brown terrier with a red collar'}], style: 'warm afternoon light, storybook illustration'});
        S.projects = [R2.scenesFromNarrative(p)];
        S.projects[0].scenes = S.projects[0].scenes.map(function (s) { return Object.assign(s, {characterIds: ['ch-dog']}); });
        saveProjects();
      }
      if (!current()) S.projectId = S.projects[0].id;
    }
    function renderStory() {
      ensureProject();
      if (!S.inventory) readInventory().then(renderStory);
      const p = current();
      const view = genView('image');
      const planning = (genView('video').catalog || {}).planning || {};
      const size = $('studio-r2-story-size');
      size.innerHTML = opts(((view.catalog || {}).resolutions || []).map(function (r) { return {value: r.id, label: r.width + '×' + r.height}; }), size.value || '1024x1024');
      const planWhy = 'AI shot planning is not available: the planner is ' + (planning.qwen || 'not declared') +
        ' in the GenLab catalog. It will run only when you ask, never in the background.';
      $('studio-r2-story-project').innerHTML = opts(S.projects.map(function (x) { return {value: x.id, label: x.title}; }), p.id);
      $('studio-r2-story-title').value = p.title;
      $('studio-r2-story-narrative').value = p.narrative;
      $('studio-r2-story-style').value = p.style;
      $('studio-r2-story-plan').title = planWhy;
      $('studio-r2-story-plan-why').textContent = planWhy;
      $('studio-r2-story-chars').innerHTML = p.characters.map(function (c) {
        return '<li><input data-char-name="' + esc(c.id) + '" value="' + esc(c.name) + '" maxlength="40" aria-label="Character name">' +
          '<input data-char-desc="' + esc(c.id) + '" value="' + esc(c.description) + '" maxlength="300" aria-label="Character look">' +
          '<button type="button" class="btn ghost" data-char-del="' + esc(c.id) + '" aria-label="Remove character">✕</button></li>';
      }).join('');
      const workers = [{value: 'auto', label: 'Auto'}].concat(((view.workers) || []).map(function (w) { return {value: w.node, label: w.node + (w.gpu ? ' · ' + w.gpu : '')}; }));
      $('studio-r2-story-scenes').innerHTML = p.scenes.map(function (s, i) {
        const chars = p.characters.map(function (c) {
          const on = s.characterIds.indexOf(c.id) >= 0;
          return '<button type="button" class="r2-tag' + (on ? ' on' : '') + '" data-scene-char="' + esc(s.id) + '|' + esc(c.id) + '" aria-pressed="' + on + '">' + esc(c.name) + '</button>';
        }).join('');
        const refs = s.refs.map(function (r) { return '<img class="r2-ref" src="' + esc(r.mediaUrl) + '" alt="reference" title="Visual reference for you only. It is not sent to the model (no image-input API yet).">'; }).join('');
        const out = s.output || {};
        return '<article class="r2-scene" draggable="true" data-scene="' + esc(s.id) + '">' +
          '<header><span class="r2-num">' + (i + 1) + '</span><input class="r2-scene-title" data-scene-title="' + esc(s.id) + '" value="' + esc(s.title) + '" maxlength="120" aria-label="Scene title">' +
          '<span class="r2-scene-move"><button type="button" class="btn ghost" data-move="' + esc(s.id) + '|-1" aria-label="Move earlier"' + (i ? '' : ' disabled') + '>←</button>' +
          '<button type="button" class="btn ghost" data-move="' + esc(s.id) + '|1" aria-label="Move later"' + (i < p.scenes.length - 1 ? '' : ' disabled') + '>→</button></span></header>' +
          '<div class="r2-scene-frame">' + media(out.mediaUrl, 'image', 'r2-scene-media') +
          (out.lifecycle && out.lifecycle !== 'COMPLETE' ? '<div class="r2-scene-badge">' + chip(out.lifecycle, out.tone || 'info') + '</div>' : '') + '</div>' +
          (out.failure ? '<p class="studio-bad r2-fine">' + esc(out.failure) + '</p>' : '') +
          '<textarea data-scene-prompt="' + esc(s.id) + '" rows="3" maxlength="1000" placeholder="What happens in this shot?">' + esc(s.prompt) + '</textarea>' +
          '<div class="r2-tags">' + chars + '</div>' + (refs ? '<div class="r2-refs">' + refs + '</div>' : '') +
          '<details class="r2-composed"><summary>Prompt sent</summary><p>' + esc(R2.composePrompt(p, s)) + '</p></details>' +
          '<footer><select data-scene-worker="' + esc(s.id) + '" aria-label="Worker">' + opts(workers, s.worker) + '</select>' +
          '<button type="button" class="btn primary" data-scene-go="' + esc(s.id) + '"' + (view.canGenerate ? '' : ' disabled title="' + esc(view.sentence) + '"') + '>' + (out.jobId ? 'RE-RENDER' : 'RENDER') + '</button>' +
          '<button type="button" class="btn ghost" data-scene-add="' + esc(s.id) + '" aria-label="Add scene after">＋</button>' +
          '<button type="button" class="btn ghost" data-scene-del="' + esc(s.id) + '" aria-label="Remove scene">✕</button></footer></article>';
      }).join('') + '<button type="button" class="r2-scene-add" data-scene-add="">＋ Add scene</button>';
      say('studio-r2-story-status', view.canGenerate ? 'Scenes render one at a time, only when you press Render. Your storyboard is saved in this browser.'
        : 'Editing works now. Rendering: ' + view.sentence, view.canGenerate ? '' : 'busy');
    }
    async function renderScene(id) {
      const p = current(); const s = p.scenes.filter(function (x) { return x.id === id; })[0];
      const built = R2.sceneRequest(p, s, genView('image'), {resolution: $('studio-r2-story-size').value || '1024x1024', count: '1'});
      if (built.error) { say('studio-r2-story-status', built.error, 'bad'); return; }
      let r = null;
      try { r = await postJob(built.body); } catch (_e) { r = {ok: false, status: 0, body: null}; }
      if (r.body && r.body.job_id && r.body.lifecycle) {
        const node = r.body.node_id, jobId = r.body.job_id;
        const apply = function (job) {
          const v = D.jobView(job);
          setCurrent(R2.updateScene(current(), id, {output: {node: node, jobId: jobId, mediaUrl: v.mediaUrl, lifecycle: v.lifecycle, tone: v.tone, failure: v.failureText}}));
          if (S.ws === 'story') renderStory();
        };
        apply(r.body); poll(node, jobId, apply);
      } else {
        setCurrent(R2.updateScene(current(), id, {output: Object.assign({}, s.output || {}, {failure: D.refusal(r.body, r.status).text})}));
        renderStory();
      }
    }
    const story = $('studio-r2-panel-story');
    story.addEventListener('change', function (e) {
      const t = e.target; let p = current();
      if (t.id === 'studio-r2-story-project') { S.projectId = t.value; renderStory(); return; }
      if (t.id === 'studio-r2-story-title') p = Object.assign({}, p, {title: t.value || 'Untitled storyboard'});
      else if (t.id === 'studio-r2-story-narrative') p = Object.assign({}, p, {narrative: t.value});
      else if (t.id === 'studio-r2-story-style') p = Object.assign({}, p, {style: t.value});
      else if (t.dataset.sceneTitle) p = R2.updateScene(p, t.dataset.sceneTitle, {title: t.value});
      else if (t.dataset.scenePrompt) p = R2.updateScene(p, t.dataset.scenePrompt, {prompt: t.value});
      else if (t.dataset.sceneWorker) p = R2.updateScene(p, t.dataset.sceneWorker, {worker: t.value});
      else if (t.dataset.charName || t.dataset.charDesc) {
        const id = t.dataset.charName || t.dataset.charDesc;
        p = Object.assign({}, p, {characters: p.characters.map(function (c) {
          return c.id !== id ? c : Object.assign({}, c, t.dataset.charName ? {name: t.value} : {description: t.value});
        })});
      } else return;
      setCurrent(p);
      if (t.id === 'studio-r2-story-title' || t.dataset.charName || t.dataset.charDesc || t.id === 'studio-r2-story-style') renderStory();
    });
    story.addEventListener('click', function (e) {
      const b = e.target.closest('button'); if (!b) return;
      let p = current();
      if (b.id === 'studio-r2-story-new') {
        const np = R2.newProject({title: 'Storyboard ' + (S.projects.length + 1)});
        S.projects.push(np); S.projectId = np.id; saveProjects(); renderStory(); return;
      }
      if (b.id === 'studio-r2-story-delete') {
        if (S.projects.length < 2) { say('studio-r2-story-status', 'Keep at least one storyboard.', 'busy'); return; }
        S.projects = S.projects.filter(function (x) { return x.id !== p.id; }); S.projectId = S.projects[0].id; saveProjects(); renderStory(); return;
      }
      if (b.id === 'studio-r2-story-split') {
        p = Object.assign({}, p, {narrative: $('studio-r2-story-narrative').value});
        if (p.scenes.some(function (s) { return s.output; }) && !b.dataset.armed) {
          b.dataset.armed = '1'; b.textContent = 'REPLACE RENDERED SCENES?'; say('studio-r2-story-status', 'Splitting again replaces the current scenes. Press again to go ahead.', 'busy'); return;
        }
        delete b.dataset.armed; b.textContent = 'SPLIT INTO SCENES';
        const ids = p.characters.map(function (c) { return c.id; });
        p = R2.scenesFromNarrative(p); p.scenes = p.scenes.map(function (s) { return Object.assign(s, {characterIds: ids.slice()}); });
      } else if (b.id === 'studio-r2-story-char-add') {
        p = Object.assign({}, p, {characters: p.characters.concat([{id: 'ch-' + Date.now().toString(36), name: 'New character', description: ''}])});
      } else if (b.dataset.charDel) {
        const id = b.dataset.charDel;
        p = Object.assign({}, p, {characters: p.characters.filter(function (c) { return c.id !== id; }),
          scenes: p.scenes.map(function (s) { return Object.assign({}, s, {characterIds: s.characterIds.filter(function (x) { return x !== id; })}); })});
      } else if (b.dataset.move) {
        const m = b.dataset.move.split('|'); p = R2.moveScene(p, m[0], Number(m[1]));
      } else if (b.dataset.sceneAdd !== undefined) {
        p = R2.insertScene(p, b.dataset.sceneAdd || null, {title: 'Scene ' + (p.scenes.length + 1), characterIds: p.characters.map(function (c) { return c.id; })});
      } else if (b.dataset.sceneDel) {
        p = R2.removeScene(p, b.dataset.sceneDel);
      } else if (b.dataset.sceneChar) {
        const m = b.dataset.sceneChar.split('|'); const s = p.scenes.filter(function (x) { return x.id === m[0]; })[0];
        const ids = s.characterIds.indexOf(m[1]) >= 0 ? s.characterIds.filter(function (x) { return x !== m[1]; }) : s.characterIds.concat([m[1]]);
        p = R2.updateScene(p, m[0], {characterIds: ids});
      } else if (b.dataset.sceneGo) { renderScene(b.dataset.sceneGo); return; }
      else if (b.id === 'studio-r2-story-to-video') { storyToVideo(); return; }
      else return;
      setCurrent(p); renderStory();
    });
    // drag a scene card onto another to reorder
    let dragId = null;
    story.addEventListener('dragstart', function (e) { const c = e.target.closest('[data-scene]'); if (c) { dragId = c.dataset.scene; c.classList.add('dragging'); } });
    story.addEventListener('dragend', function (e) { const c = e.target.closest('[data-scene]'); if (c) c.classList.remove('dragging'); dragId = null; });
    story.addEventListener('dragover', function (e) { if (dragId && e.target.closest('[data-scene]')) e.preventDefault(); });
    story.addEventListener('drop', function (e) {
      const c = e.target.closest('[data-scene]'); if (!c || !dragId) return; e.preventDefault();
      const p = current(); const to = p.scenes.findIndex(function (s) { return s.id === c.dataset.scene; });
      setCurrent(R2.moveSceneTo(p, dragId, to)); dragId = null; renderStory();
    });
    function storyToVideo() {
      const p = current(); const max = ((genView('video').catalog || {}).max_shots) || 3;
      S.video.shots = p.scenes.map(function (s) { return R2.composePrompt(p, s); }).slice(0, max);
      S.video.prompt = p.title;
      show('video');
      if (p.scenes.length > max) say('studio-r2-video-status', 'Only the first ' + max + ' scenes fit one clip sequence today (GenLab limit).', 'busy');
    }

    /* ------------------------------------------------------------ video */
    async function loadVideo() { if (!S.inventory) await readInventory(); renderVideo(); }
    function renderVideo() {
      const view = genView('video'); const cat = view.catalog || {}; const max = cat.max_shots || 3;
      $('studio-r2-video-prompt').value = S.video.prompt || $('studio-r2-video-prompt').value;
      const preset = $('studio-r2-video-preset');
      preset.innerHTML = opts((cat.presets || []).map(function (p) {
        return {value: p.id, label: p.id + ' · ' + p.width + '×' + p.height + ' · ' + p.frames + ' frames (' + p.duration_s + ' s)' +
          (p.allowed_workers && p.allowed_workers.length === 1 ? ' · ' + p.allowed_workers[0] + ' only' : '')};
      }), preset.value || 'P0');
      $('studio-r2-video-worker').innerHTML = opts([{value: 'auto', label: 'Auto (GenLab places it)'}].concat((view.workers || []).map(function (w) {
        return {value: w.node, label: w.node + (w.gpu ? ' · ' + w.gpu : '')};
      })), $('studio-r2-video-worker').value || 'auto');
      $('studio-r2-video-shots').innerHTML = S.video.shots.map(function (s, i) {
        return '<li class="r2-shot"><span class="r2-num">' + (i + 1) + '</span><textarea data-shot="' + i + '" rows="2" maxlength="1000" placeholder="Shot ' + (i + 1) + '">' + esc(s) + '</textarea>' +
          '<span><button type="button" class="btn ghost" data-shot-move="' + i + '|-1"' + (i ? '' : ' disabled') + ' aria-label="Earlier">↑</button>' +
          '<button type="button" class="btn ghost" data-shot-move="' + i + '|1"' + (i < S.video.shots.length - 1 ? '' : ' disabled') + ' aria-label="Later">↓</button>' +
          '<button type="button" class="btn ghost" data-shot-del="' + i + '" aria-label="Remove shot">✕</button></span></li>';
      }).join('');
      $('studio-r2-video-add').disabled = S.video.shots.length >= max;
      $('studio-r2-video-add').textContent = S.video.shots.length >= max ? 'MAX ' + max + ' SHOTS PER SEQUENCE' : '＋ ADD SHOT';
      $('studio-r2-video-go').disabled = !view.canGenerate;
      if (!$('studio-r2-video-status').textContent) say('studio-r2-video-status', view.canGenerate
        ? 'Each shot renders as its own clip on one GPU; more than one shot is assembled on the Mac into a single video.' : view.sentence, view.canGenerate ? '' : 'busy');
      renderVideoResult();
    }
    function renderVideoResult() {
      const box = $('studio-r2-video-result'); const job = S.video.result;
      if (!job) { box.innerHTML = '<div class="r2-media-empty r2-video-stage"><span>Your assembled video appears here</span></div>'; return; }
      const v = D.jobView(job); const clips = R2.clipsOf(job);
      box.innerHTML = '<div class="r2-video-top">' + chip(v.lifecycle, v.tone) + ' <span class="r2-fine">' + esc(v.stageText || v.sentence) + '</span></div>' +
        media(v.mediaUrl, 'video', 'r2-video-stage', true) +
        (v.failureText ? '<p class="studio-bad">' + esc(v.failureText) + '</p>' : '') +
        '<p class="studio-eyebrow">INDIVIDUAL CLIPS (RENDERED SEPARATELY)</p>' +
        (clips.length ? '<ol class="r2-clips">' + clips.map(function (c) {
          return '<li>' + chip('CLIP ' + c.index, 'info') + ' ' + esc(c.worker || '') + (c.seconds ? ' · ' + esc(secs(c.seconds)) : '') + (c.sha256 ? ' · <span class="studio-mono">' + esc(String(c.sha256).slice(0, 12)) + '…</span>' : '') + '</li>';
        }).join('') + '</ol>' : '<p class="r2-fine">Single-shot clip, or the clip list was not reported.</p>');
    }
    async function videoGo() {
      const built = R2.videoRequest({prompt: $('studio-r2-video-prompt').value, preset: $('studio-r2-video-preset').value,
        worker: $('studio-r2-video-worker').value, shots: S.video.shots}, genView('video'));
      if (built.error) { say('studio-r2-video-status', built.error, 'bad'); return; }
      $('studio-r2-video-go').disabled = true;
      let r = null;
      try { r = await postJob(built.body); } catch (_e) { r = {ok: false, status: 0, body: null}; }
      if (r.body && r.body.job_id && r.body.lifecycle) {
        S.video.result = r.body; renderVideoResult();
        poll(r.body.node_id, r.body.job_id, function (job) { S.video.result = job; renderVideoResult(); });
        say('studio-r2-video-status', 'Submitted as one job.');
      } else say('studio-r2-video-status', D.refusal(r.body, r.status).text, 'bad');
      $('studio-r2-video-go').disabled = false;
    }
    const vid = $('studio-r2-panel-video');
    vid.addEventListener('input', function (e) {
      if (e.target.dataset.shot !== undefined) S.video.shots[Number(e.target.dataset.shot)] = e.target.value;
      if (e.target.id === 'studio-r2-video-prompt') S.video.prompt = e.target.value;
    });
    vid.addEventListener('click', function (e) {
      const b = e.target.closest('button'); if (!b) return;
      if (b.id === 'studio-r2-video-add') { S.video.shots.push(''); renderVideo(); }
      else if (b.dataset.shotDel !== undefined) { S.video.shots.splice(Number(b.dataset.shotDel), 1); renderVideo(); }
      else if (b.dataset.shotMove) {
        const m = b.dataset.shotMove.split('|').map(Number); const j = m[0] + m[1];
        const t = S.video.shots[m[0]]; S.video.shots[m[0]] = S.video.shots[j]; S.video.shots[j] = t; renderVideo();
      } else if (b.id === 'studio-r2-video-go') videoGo();
    });

    /* ------------------------------------------------------------ library */
    async function loadLibrary() {
      say('studio-r2-library-status', 'Reading saved work…');
      await readJobs(50);
      renderLibrary();
    }
    function renderLibrary() {
      const lv = R2.libraryView(S.jobs, S.libFilter);
      $('studio-r2-library-grid').innerHTML = lv.items.map(function (it) {
        return '<button type="button" class="r2-lib' + (S.libOpen === it.key ? ' on' : '') + '" data-lib="' + esc(it.key) + '">' +
          media(it.mediaUrl, it.mediaKind, 'r2-lib-media') +
          '<span class="r2-lib-cap"><span class="r2-lib-top">' + chip(it.mode === 'video' ? 'VIDEO' : 'IMAGE', 'info') + (it.lifecycle !== 'COMPLETE' ? chip(it.lifecycle, it.tone) : '') +
          (it.worker ? '<span class="r2-fine">' + esc(it.worker) + '</span>' : '') + '</span>' +
          '<span class="r2-lib-prompt">' + esc(it.prompt || it.jobId) + '</span></span></button>';
      }).join('') || '<p class="studio-sentence">' + (lv.total ? 'Nothing matches the filter.' : 'Nothing saved yet. Finished work from every workspace appears here.') + '</p>';
      say('studio-r2-library-status', lv.items.length + ' of ' + lv.total + ' item(s)' + (lv.errors.length ? ' · ' + lv.errors.length + ' node(s) did not answer' : ''), lv.errors.length ? 'busy' : '');
      renderLibraryDetail();
    }
    function libItem(key) { return R2.libraryView(S.jobs, {}).items.filter(function (i) { return i.key === key; })[0] || null; }
    function renderLibraryDetail() {
      const box = $('studio-r2-library-detail'); const it = S.libOpen ? libItem(S.libOpen) : null;
      box.hidden = !it;
      if (!it) return;
      box.innerHTML = media(it.mediaUrl, it.mediaKind, 'r2-detail-media', true) +
        '<div class="r2-detail-actions"><button type="button" class="btn primary" data-lib-reuse="' + esc(it.key) + '">REUSE IN QUICK CREATE</button>' +
        '<button type="button" class="btn" data-lib-scene="' + esc(it.key) + '">ADD TO STORYBOARD</button>' +
        (it.mediaUrl ? '<a class="btn ghost" href="' + esc(it.mediaUrl) + '" target="_blank" rel="noopener">OPEN FILE</a>' : '') +
        '<button type="button" class="btn ghost" data-lib-close="1" aria-label="Close details">✕</button></div>' +
        '<dl class="studio-facts">' + it.details.map(function (r) { return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>'; }).join('') + '</dl>';
    }
    async function reuse(it) {
      const r = await getJson(API + '/nodes/' + encodeURIComponent(it.node) + '/jobs/' + encodeURIComponent(it.jobId) + '/reuse');
      const f = D.reuseForm(r.ok ? r.body : null);
      if (f.error) { say('studio-r2-library-status', f.error, 'bad'); return; }
      show('quick');
      // drive the accepted R0.1 controls exactly as a user would (its own handlers re-render the form)
      const tab = $('studio-r01-tab-' + f.mode); if (tab) tab.click();
      const eng = $('studio-r01-engine'); if (eng) { eng.value = f.engine; eng.dispatchEvent(new root.Event('change', {bubbles: true})); }
      const set = function (id, v) { const el = $(id); if (el && v !== undefined) el.value = v; };
      set('studio-r01-prompt', f.prompt); set('studio-r01-negative', f.negative_prompt); set('studio-r01-seed', f.seed);
      set('studio-r01-aspect', f.aspect); if (f.mode === 'video') set('studio-r01-duration', f.duration);
      if (f.engine === 'genlab') { if (f.mode === 'image') set('studio-r01-resolution', f.resolution); else { set('studio-r01-preset', f.preset); set('studio-r01-shots', f.shots); } set('studio-r01-worker', f.worker); }
      const live = $('studio-r01-live'); if (live) live.textContent = 'Settings copied from the Library into the form. Nothing was submitted.';
    }
    const lib = $('studio-r2-panel-library');
    lib.addEventListener('click', function (e) {
      const t = e.target.closest('[data-lib],[data-lib-reuse],[data-lib-scene],[data-lib-close],[data-lib-mode]'); if (!t) return;
      if (t.dataset.libMode) { S.libFilter.mode = t.dataset.libMode; lib.querySelectorAll('[data-lib-mode]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === t)); }); renderLibrary(); return; }
      if (t.dataset.libClose) { S.libOpen = null; renderLibrary(); return; }
      if (t.dataset.lib) { S.libOpen = t.dataset.lib; renderLibrary(); return; }
      const it = libItem(t.dataset.libReuse || t.dataset.libScene); if (!it) return;
      if (t.dataset.libReuse) { reuse(it); return; }
      ensureProject();
      const p = current();
      const ref = it.mediaKind === 'image' && it.mediaUrl ? [{node: it.node, jobId: it.jobId, mediaUrl: it.mediaUrl}] : [];
      setCurrent(R2.insertScene(p, null, {title: 'Scene ' + (p.scenes.length + 1), prompt: it.prompt, refs: ref,
        output: it.mediaKind === 'image' && it.mediaUrl ? {node: it.node, jobId: it.jobId, mediaUrl: it.mediaUrl, lifecycle: 'COMPLETE', tone: 'ok'} : null}));
      say('studio-r2-library-status', 'Added to "' + p.title + '" as a new scene.', 'ok');
    });
    lib.addEventListener('input', function (e) {
      if (e.target.id === 'studio-r2-library-q') { S.libFilter.q = e.target.value; renderLibrary(); }
      if (e.target.id === 'studio-r2-library-done') { S.libFilter.done = e.target.checked; renderLibrary(); }
    });
    $('studio-r2-library-refresh').addEventListener('click', loadLibrary);
    $('studio-r2-workers-refresh').addEventListener('click', loadWorkers);

    /* ------------------------------------------------------------ open / close */
    dialog.classList.add('studio-r2');
    dialog.addEventListener('close', stopTimers);
    const opener = $('btn-studio-r01');
    // Always open on Quick Create: Bay handoffs (job/mode scope) drive the R0.1 controls that live there.
    if (opener) opener.addEventListener('click', function () { show('quick'); });
    show('quick');
    return {show: show, state: S};
  }

  const api = {mount: mount};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.AINationStudioR2 = api;
    if (root.document && root.document.getElementById('studio-r2-rail')) mount(root.document, function () { return fetch.apply(null, arguments); });
  }
})(globalThis);
