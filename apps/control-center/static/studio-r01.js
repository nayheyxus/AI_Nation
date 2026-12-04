/* Studio R0.1 workflow UI. Talks only to /api/studio/r0.1/*. It does not stop a production model.
   Studio G1: the same dialog can pin GenLab (SDXL / Wan2.2 TI2V 5B). GenLab places each job; this UI only shows it. */
(function (root) {
  'use strict';
  const D = root.AINationStudioR01Derive || (typeof require === 'function' ? require('./studio-r01-derive.js') : null);
  const esc = function (value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch];
    });
  };
  const LAST_JOB_KEY = 'aination.studio.r01.lastJob';
  const POLL_MS = 2000;

  function chip(label, tone) {
    return '<span class="studio-chip studio-' + esc(tone) + '">' + esc(label) + '</span>';
  }

  function mount(doc, fetchFn, storage) {
    const $ = function (id) { return doc.getElementById(id); };
    const dialog = $('studio-r01-dialog');
    const open = $('btn-studio-r01');
    if (!dialog || !open) return null;
    const state = {mode: 'image', engine: null, inventory: null, job: null, timer: null};

    function storeGet() {
      try { return JSON.parse((storage || root.localStorage).getItem(LAST_JOB_KEY) || 'null'); }
      catch (_err) { return null; }
    }
    function storeSet(value) {
      try { (storage || root.localStorage).setItem(LAST_JOB_KEY, JSON.stringify(value)); }
      catch (_err) { /* per-viewer convenience only */ }
    }

    async function getJson(url, init) {
      const response = await fetchFn(url, Object.assign({cache: 'no-store'}, init || {}));
      let body = null;
      try { body = await response.json(); } catch (_err) { body = null; }
      return {ok: response.ok, status: response.status, body: body};
    }

    function chooseEngine() {
      if (state.engine) return;
      const wan = D.inventoryView(state.inventory, state.mode, 'wan21');
      const gen = D.inventoryView(state.inventory, state.mode, 'genlab');
      state.engine = !wan.canGenerate && gen.node ? 'genlab' : 'wan21';
    }

    function view() { return D.inventoryView(state.inventory, state.mode, state.engine || 'wan21'); }

    function options(list, current) {
      return list.map(function (item) {
        const value = typeof item === 'string' ? item : item.value;
        const label = typeof item === 'string' ? item : item.label;
        return '<option value="' + esc(value) + '"' + (value === current ? ' selected' : '') + '>' + esc(label) + '</option>';
      }).join('');
    }

    function renderGenlab(current) {
      const box = $('studio-r01-genlab');
      if (!box) return;
      const on = current.engine === 'genlab';
      box.classList.toggle('hidden', !on);
      $('studio-r01-aspect-wrap').classList.toggle('hidden', on);
      if (on) $('studio-r01-duration-wrap').classList.add('hidden');
      if (!on) return;
      const catalog = current.catalog || {};
      const image = state.mode === 'image';
      $('studio-r01-resolution-wrap').classList.toggle('hidden', !image);
      $('studio-r01-count-wrap').classList.toggle('hidden', !image);
      $('studio-r01-preset-wrap').classList.toggle('hidden', image);
      $('studio-r01-shots-wrap').classList.toggle('hidden', image);
      const res = $('studio-r01-resolution');
      res.innerHTML = options((catalog.resolutions || []).map(function (r) {
        return {value: r.id, label: r.width + '×' + r.height + (r.qualified_on && r.qualified_on.length ? '' : ' (unqualified: first run is a probe)')};
      }), res.value || '1024x1024');
      const preset = $('studio-r01-preset');
      preset.innerHTML = options((catalog.presets || []).map(function (p) {
        return {value: p.id, label: p.id + ' · ' + p.width + '×' + p.height + ' · ' + p.frames + ' frames (' + p.duration_s + ' s)' +
          (p.allowed_workers && p.allowed_workers.length === 1 ? ' · ' + p.allowed_workers[0] + ' only' : '')};
      }), preset.value || 'P0');
      const worker = $('studio-r01-worker');
      const rows = current.workers || [];
      worker.innerHTML = options(D.GENLAB_WORKERS.map(function (w) {
        if (w === 'auto') return {value: 'auto', label: 'Auto (GenLab places it)'};
        const row = rows.filter(function (r) { return r.node === w; })[0] || {};
        return {value: w, label: w + (row.gpu ? ' · ' + row.gpu : '') + (row.observed === 'fresh' ? '' : ' · no fresh telemetry')};
      }), worker.value || 'auto');
      $('studio-r01-workers').innerHTML = rows.map(function (r) {
        const tone = r.state === 'UNUSABLE' ? 'bad' : (r.observed === 'fresh' ? 'ok' : 'dim');
        return '<li>' + chip(r.node, tone) + ' ' + esc(r.gpu || '') + ' · ' +
          esc(r.observed === 'fresh' ? Math.round(r.free_mib) + ' MiB free' : (r.observation || 'no telemetry')) +
          ' · ' + esc(r.state || '') + (r.detail && r.state === 'UNUSABLE' ? ' · ' + esc(r.detail) : '') + '</li>';
      }).join('') || '<li>No GenLab workers reported.</li>';
      const planning = (catalog.planning || {});
      $('studio-r01-planning').textContent = image ? '' : (planning.detail || '');
    }

    function renderForm() {
      chooseEngine();
      const current = view();
      const engineSelect = $('studio-r01-engine');
      if (engineSelect) engineSelect.value = state.engine || 'wan21';
      D.MODES.forEach(function (mode) {
        const tab = $('studio-r01-tab-' + mode);
        if (tab) tab.setAttribute('aria-selected', String(mode === state.mode));
      });
      const aspect = $('studio-r01-aspect');
      const previous = aspect.value;
      aspect.innerHTML = D.ASPECTS[state.mode].map(function (item) {
        return '<option value="' + item + '">' + item + '</option>';
      }).join('');
      if (D.ASPECTS[state.mode].indexOf(previous) >= 0) aspect.value = previous;
      $('studio-r01-duration-wrap').classList.toggle('hidden', state.mode !== 'video');
      const rows = current.providers.map(function (row) {
        return '<li>' + chip(row.kind, row.kind === 'real' ? 'ok' : (row.kind === 'fixture' ? 'busy' : 'dim')) +
          ' <span class="studio-mono">' + esc(row.providerId) + '</span> ' + esc(row.model || '') +
          (row.productionUsable ? '' : ' · ' + esc(row.reason || 'not usable')) + '</li>';
      }).join('');
      $('studio-r01-inventory').innerHTML =
        '<div class="studio-runtime-top">' + chip(current.kind, current.kind === 'real' ? 'ok' : 'dim') +
        '<span class="studio-node">' + esc(current.node || 'no node') + '</span></div>' +
        '<p class="studio-sentence">' + esc(current.sentence) + '</p>' +
        '<ul class="studio-recent">' + (rows || '<li>No image or video providers reported.</li>') + '</ul>';
      renderGenlab(current);
      const running = state.job && !state.job.terminal && state.job.engine !== 'genlab';
      $('studio-r01-generate').disabled = !current.canGenerate || !!running;
    }

    function renderJob() {
      const job = state.job;
      if (!job) { $('studio-r01-job').innerHTML = ''; $('studio-r01-result').innerHTML = ''; return; }
      const cancel = job.cancellable ? '<button type="button" id="studio-r01-cancel" class="btn">CANCEL QUEUED JOB</button>' : '';
      const reuse = '<button type="button" id="studio-r01-reuse" class="btn">REUSE SETTINGS</button>';
      $('studio-r01-job').innerHTML =
        '<div class="studio-job-top">' + chip(job.lifecycle, job.tone) +
        '<span class="studio-mono">' + esc(job.jobId) + '</span></div>' +
        '<p class="studio-sentence">' + esc(job.sentence) + '</p>' +
        (job.stage ? '<p class="studio-sentence">' + chip(job.stage, job.tone) + (job.worker ? ' ' + chip(job.worker, 'info') : '') +
          ' ' + esc(job.stageText) + '</p>' : '') +
        (job.failureText ? '<p class="studio-error">' + esc(job.failureText) + '</p>' : '') + cancel;
      const facts = '<dl class="studio-facts">' + job.provenance.map(function (row) {
        return '<dt>' + esc(row[0]) + '</dt><dd>' + esc(row[1]) + '</dd>';
      }).join('') + '</dl>';
      const media = job.mediaUrl
        ? (job.mediaKind === 'video'
          ? '<video class="studio-media" src="' + esc(job.mediaUrl) + '" controls playsinline></video>'
          : '<img class="studio-media" src="' + esc(job.mediaUrl) + '" alt="Generated image">')
        : '';
      const download = job.mediaUrl ? '<a class="btn" id="studio-r01-download" href="' + esc(job.mediaUrl) + '" download>DOWNLOAD</a> ' : '';
      $('studio-r01-result').innerHTML = media + facts + download + reuse;
      const cancelButton = $('studio-r01-cancel');
      if (cancelButton) cancelButton.addEventListener('click', function () { cancelJob(job); });
      const reuseButton = $('studio-r01-reuse');
      if (reuseButton) reuseButton.addEventListener('click', function () { reuseJob(job); });
    }

    async function readInventory() {
      $('studio-r01-live').textContent = 'Reading provider inventory…';
      try {
        const response = await getJson('/api/studio/r0.1/inventory');
        state.inventory = response.ok ? response.body : null;
        $('studio-r01-live').textContent = response.ok ? 'Inventory read.' : 'Inventory unavailable (HTTP ' + response.status + ').';
      } catch (_err) {
        state.inventory = null;
        $('studio-r01-live').textContent = 'Inventory could not be read.';
      }
      renderForm();
    }

    async function poll(node, jobId) {
      clearTimeout(state.timer);
      try {
        const response = await getJson('/api/studio/r0.1/nodes/' + encodeURIComponent(node) + '/jobs/' + encodeURIComponent(jobId));
        if (response.ok) state.job = D.jobView(response.body);
        else $('studio-r01-live').textContent = D.refusal(response.body, response.status).text;
      } catch (_err) {
        $('studio-r01-live').textContent = 'Could not read the job. Retrying.';
      }
      renderJob();
      renderForm();
      if (state.job && !state.job.terminal && dialog.open) {
        state.timer = setTimeout(function () { poll(node, jobId); }, POLL_MS);
      } else if (state.job && state.job.terminal) {
        readRecent();
      }
    }

    async function readRecent() {
      try {
        const response = await getJson('/api/studio/r0.1/jobs?limit=8');
        if (!response.ok || !response.body) return;
        const rows = (response.body.jobs || []).map(D.jobView).filter(Boolean);
        $('studio-r01-recent').innerHTML = rows.length
          ? '<ul class="studio-recent">' + rows.map(function (job) {
            const thumb = job.mediaUrl
              ? (job.mediaKind === 'video'
                ? '<video class="studio-thumb" src="' + esc(job.mediaUrl) + '" preload="metadata" muted playsinline></video>'
                : '<img class="studio-thumb" src="' + esc(job.mediaUrl) + '" alt="" loading="lazy">')
              : '';
            return '<li><button type="button" class="studio-link" data-node="' + esc(job.node) + '" data-job="' + esc(job.jobId) + '">' +
              thumb + chip(job.lifecycle, job.tone) + ' ' + esc(String(job.mode || '').toUpperCase()) +
              (job.worker ? ' · ' + esc(job.worker) : '') +
              ' · <span class="studio-mono">' + esc(job.jobId) + '</span></button></li>';
          }).join('') + '</ul>'
          : '<p class="studio-sentence">No workflow jobs yet.</p>';
        const buttons = $('studio-r01-recent').querySelectorAll('button[data-job]');
        for (let i = 0; i < buttons.length; i++) {
          buttons[i].addEventListener('click', function (event) {
            const button = event.currentTarget;
            storeSet({node: button.dataset.node, job_id: button.dataset.job});
            poll(button.dataset.node, button.dataset.job);
          });
        }
      } catch (_err) { /* recent list is optional */ }
    }

    async function generate(event) {
      event.preventDefault();
      $('studio-r01-error').textContent = '';
      const built = D.buildRequest({
        prompt: $('studio-r01-prompt').value,
        negative_prompt: $('studio-r01-negative').value,
        aspect: $('studio-r01-aspect').value,
        duration: $('studio-r01-duration').value,
        seed: $('studio-r01-seed').value,
        resolution: $('studio-r01-resolution') ? $('studio-r01-resolution').value : undefined,
        count: $('studio-r01-count') ? $('studio-r01-count').value : undefined,
        preset: $('studio-r01-preset') ? $('studio-r01-preset').value : undefined,
        worker: $('studio-r01-worker') ? $('studio-r01-worker').value : undefined,
        shots: $('studio-r01-shots') ? $('studio-r01-shots').value : undefined,
      }, view());
      if (built.error) { $('studio-r01-error').textContent = built.error; return; }
      $('studio-r01-generate').disabled = true;
      $('studio-r01-live').textContent = 'Submitting job…';
      try {
        const response = await getJson('/api/studio/r0.1/jobs', {
          method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(built.body),
        });
        if (response.body && response.body.job_id && response.body.lifecycle) {
          storeSet({node: response.body.node_id, job_id: response.body.job_id});
          state.job = D.jobView(response.body);
          renderJob();
          if (state.job && !state.job.terminal) poll(response.body.node_id, response.body.job_id);
          else readRecent();
        } else {
          $('studio-r01-error').textContent = D.refusal(response.body, response.status).text;
        }
      } catch (_err) {
        $('studio-r01-error').textContent = 'The Control Center did not answer the job request.';
      }
      renderForm();
    }

    async function cancelJob(job) {
      const response = await getJson('/api/studio/r0.1/nodes/' + encodeURIComponent(job.node) + '/jobs/' + encodeURIComponent(job.jobId) + '/cancel', {method: 'POST'});
      if (response.ok && response.body) state.job = D.jobView(response.body);
      else $('studio-r01-error').textContent = D.refusal(response.body, response.status).text;
      renderJob();
      renderForm();
    }

    async function reuseJob(job) {
      const response = await getJson('/api/studio/r0.1/nodes/' + encodeURIComponent(job.node) + '/jobs/' + encodeURIComponent(job.jobId) + '/reuse');
      const form = D.reuseForm(response.ok ? response.body : null);
      if (form.error) { $('studio-r01-error').textContent = form.error; return; }
      state.mode = form.mode;
      state.engine = form.engine;
      $('studio-r01-prompt').value = form.prompt;
      $('studio-r01-negative').value = form.negative_prompt;
      renderForm();
      $('studio-r01-aspect').value = form.aspect;
      if (form.mode === 'video') $('studio-r01-duration').value = form.duration;
      $('studio-r01-seed').value = form.seed;
      if (form.engine === 'genlab') {
        if (form.mode === 'image') $('studio-r01-resolution').value = form.resolution;
        else { $('studio-r01-preset').value = form.preset; $('studio-r01-shots').value = form.shots; }
        $('studio-r01-worker').value = form.worker;
      }
      $('studio-r01-live').textContent = 'Settings copied into the form. Nothing was submitted.';
    }

    D.MODES.forEach(function (mode) {
      const tab = $('studio-r01-tab-' + mode);
      if (tab) tab.addEventListener('click', function () { state.mode = mode; renderForm(); });
    });
    const engineSelect = $('studio-r01-engine');
    if (engineSelect) engineSelect.addEventListener('change', function () { state.engine = engineSelect.value; renderForm(); });
    $('studio-r01-form').addEventListener('submit', generate);
    $('studio-r01-refresh').addEventListener('click', function () { readInventory(); readRecent(); });
    $('studio-r01-close').addEventListener('click', function () { dialog.close(); });
    dialog.addEventListener('close', function () { clearTimeout(state.timer); open.focus(); });
    open.addEventListener('click', function () {
      if (!dialog.open) dialog.showModal();
      readInventory();
      readRecent();
      const last = storeGet();
      if (last && last.node && last.job_id) poll(last.node, last.job_id);
    });
    return {state: state};
  }

  const api = {mount: mount};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.AINationStudioR01 = api;
    if (root.document && root.document.getElementById('btn-studio-r01')) mount(root.document, function () { return fetch.apply(null, arguments); });
  }
})(globalThis);
