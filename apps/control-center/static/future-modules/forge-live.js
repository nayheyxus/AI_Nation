/* AI NATION LABS — MODEL FORGE · MODULE API view (R0 final).
 * Renders the module's own projects, jobs, line stages, artifacts, provenance, evaluation and approvals,
 * read through the Control Center bridge. Stage/state mapping from Deep 73a047f (labs-live-adapters.js).
 * Everything Model Forge R0 runs is the deterministic fixture worker: TRAINING etc. are labelled SIMULATED,
 * and no real GPU training or Homebrew provider exists. The module's authority seam decides every start:
 * only FIXTURE authority runs; anything else is REQUIRES APPROVAL (requested, never self-granted).
 */
(function (root) {
  'use strict';
  const L = root.AINationLabs;
  if (!L) return;
  const { esc, chip, panel, btn, fmt } = L;
  const NOT_R0 = 'NOT SUPPORTED IN R0. The Model Forge module exposes no separate step for this; its fixture worker runs the whole line on START, and listing in a model library needs a HUMAN GO that R0 does not have.';
  const ACTIVE_WORD = { train: 'TRAINING · SIM', merge: 'MERGING · SIM', convert: 'CONVERTING · SIM', quantize: 'QUANTIZING · SIM', qualify: 'QUALIFYING · SIM', dataset: 'PREPARING · SIM', base: 'PREPARING · SIM' };
  const short = (v, n) => (v ? String(v).slice(0, n || 12) : '—');
  const isFixtureAuth = (a) => String(a || '').toUpperCase() === 'FIXTURE';

  function authorityChip(job) {
    if (!job) return '';
    return isFixtureAuth(job.authority)
      ? '<span class="st t-sim"><i aria-hidden="true">◫</i>FIXTURE AUTHORITY · fixture worker · simulated</span>'
      : chip('REQUIRES_APPROVAL', 'AUTHORITY ' + String(job.authority) + ' · REQUIRES APPROVAL');
  }
  /* Worker reality from module data: REAL / FIXTURE / WORKER UNAVAILABLE. */
  function workerPlate(s, sel) {
    const mode = sel ? sel.worker_mode : (s.worker && s.worker.mode);
    const pin = s.worker && s.worker.real_pin;
    const words = { REAL: 'REAL WORKER · ' + (pin ? pin.op : 'gguf_inspect_dryrun_q4km'), FIXTURE: 'FIXTURE WORKER · SIMULATED', WORKER_UNAVAILABLE: 'WORKER UNAVAILABLE · nothing will run · fixture not substituted' };
    const why = mode === 'REAL' ? 'pinned executable verified by digest before every spawn · dry-run inspection writes no artifact'
      : mode === 'FIXTURE' ? 'deterministic offline fixture worker · no real execution'
      : (s.worker && s.worker.real_availability && s.worker.real_availability.reason) || 'no worker available';
    return `<div class="fl-worker">${L.modePlate(mode || 'UNKNOWN', words[mode] || mode)}<span class="faint mono">${esc(why)}</span></div>`;
  }
  /* F5: real-worker availability line from module data; never hard-coded. */
  function workerAvailability(s) {
    const w = (s && s.worker) || {};
    const av = w.real_availability || {};
    const mode = av.available ? 'REAL' : 'WORKER_UNAVAILABLE';
    return `<div class="fl-worker">${L.modePlate(mode, av.available ? 'REAL AVAILABLE' : 'WORKER UNAVAILABLE')}<span class="faint mono">${esc(av.reason || (av.available ? 'pinned executable verified by digest' : 'no real-worker availability reported'))}</span></div>`;
  }
  /* Bounded run sheet: module data only — no invented percent / ETA / quality score. */
  function runSheet(sel) {
    const rs = sel.run_sheet;
    if (!rs) return '';
    const modeWord = { REAL: 'REAL WORKER JOB · MODULE FIELDS ONLY', FIXTURE: 'FIXTURE WORKER JOB · MODULE FIELDS ONLY', WORKER_UNAVAILABLE: 'WORKER UNAVAILABLE · NO EXECUTION' };
    const rows = [['WORKER', rs.worker ? `${rs.worker.kind} · ${rs.worker.build || rs.worker.worker_id || ''}` : '—'],
      ['OP', rs.op || '—'], ['INPUT DIGEST', rs.input_digest || '—'], ['CONFIG DIGEST', rs.config_digest || '—'],
      ['STARTED', rs.started_at || '—'], ['ENDED', rs.ended_at || '—'], ['DURATION', rs.duration_ms == null ? '—' : rs.duration_ms + ' ms'],
      ['EXIT CODE', rs.exit_code == null ? '—' : rs.exit_code], ['OUTPUT', rs.output && rs.output.expected ? rs.output.expected : '—']]
      .map(([k, v]) => `<div class="sc-x-row"><dt>${k}</dt><dd class="mono">${esc(String(v))}</dd></div>`).join('');
    const argv = rs.argv && rs.argv.length ? `<details class="evc-raw"><summary>masked argv (worker-generated)</summary><pre class="ro">${esc(rs.argv.join(' '))}</pre></details>` : '';
    const logs = `<p class="silk">BOUNDED LOG TAIL</p>
      <div class="fl-logs" tabindex="0" aria-label="worker log tail (bounded; truncation marked)">${rs.stdout_truncated ? '<span class="trunc">… stdout truncated (bounded capture) …</span>\n' : ''}<span class="faint">stdout ${rs.stdout_bytes}B · stderr ${rs.stderr_bytes}B${rs.stderr_truncated ? ' · stderr truncated' : ''}</span></div>`;
    return panel({ id: 'runsheet', title: 'Run sheet', aside: modeWord[sel.worker_mode] || 'WORKER RUN · MODULE FIELDS ONLY' },
      `<div class="sc-x">${rows}</div>${argv}${logs}`);
  }

  function renderJobs(s, ui) {
    const sel = s.selected;
    const tabs = s.jobs.length ? s.jobs.map((j) => {
      const on = sel && sel.job.job_id === j.job_id;
      return `<button type="button" role="tab" class="case fl-job" aria-selected="${!!on}" tabindex="${on ? 0 : -1}" data-act="job" data-arg="${esc(j.job_id)}">
        <span class="silk">${esc(j.job_id)}</span><span class="case-s mono">${chip(j.state === 'COMPLETE' ? 'COMPLETE' : j.state === 'FAILED' ? 'FAILED' : j.state === 'CANCELLED' ? 'CANCELLED' : j.state === 'QUEUED' ? 'QUEUED' : 'UNKNOWN', String(j.state))}</span>
        <span class="case-n mono faint">recipe ${esc(j.recipe_id || '—')} · ${esc(j.authority)}</span></button>`;
    }).join('') : '<p class="faint mono">The module has no jobs yet.</p>';
    const projOpts = s.projects.map((p) => `<option value="${esc(p.id)}"${ui.project === p.id ? ' selected' : ''}>${esc(p.name)} · ${esc(p.id)}</option>`).join('');
    const recOpts = s.recipes.map((r) => `<option value="${esc(r.recipe_id)}">${esc(r.recipe_id)} · ${esc(r.base_model)} · ${esc(r.method)} · ${esc(r.status)}</option>`).join('');
    const canJob = s.projects.length && s.recipes.length;
    const realAvailable = !!(s.worker && s.worker.real_availability && s.worker.real_availability.available);
    /* F5: no real-run option is offered while the real worker is unavailable. */
    const authOpts = realAvailable
      ? '<option value="FIXTURE">FIXTURE — fixture worker, simulated</option><option value="HUMAN_GO">HUMAN_GO — real run, needs approval</option>'
      : '<option value="FIXTURE">FIXTURE — fixture worker, simulated</option>';
    const authNote = realAvailable ? '' : '<span class="faint mono">real worker unavailable — no real-run option is offered</span>';
    return panel({ id: 'project', title: 'Projects & jobs', aside: `MODULE · ${s.projects.length} PROJECTS · ${s.jobs.length} JOBS`, cls: 'f-project fl-jobs' },
      `${workerAvailability(s)}<div class="cases" role="tablist" aria-label="Model Forge jobs" id="jobs">${tabs}</div>
      <div class="fl-forms">
        <form class="fl-form" data-form="project" aria-labelledby="np-h"><span class="silk" id="np-h">NEW PROJECT</span>
          <input name="name" maxlength="200" required placeholder="name" aria-label="Project name">
          <input name="goal" maxlength="2000" required placeholder="goal" aria-label="Project goal">
          <select name="modality" aria-label="Modality"><option>text</option><option>code</option><option>vision</option></select>
          <input name="base_model_intent" maxlength="256" required placeholder="base model intent" aria-label="Base model intent">
          ${btn({ label: 'Create project', act: 'create-project' })}</form>
        <form class="fl-form" data-form="job" aria-labelledby="nj-h"><span class="silk" id="nj-h">NEW JOB</span>
          <select name="project_id" aria-label="Project"${s.projects.length ? '' : ' disabled'}>${projOpts || '<option value="">no projects</option>'}</select>
          <select name="recipe_id" aria-label="Recipe"${s.recipes.length ? '' : ' disabled'}>${recOpts || '<option value="">no recipes in the module</option>'}</select>
          <select name="authority" aria-label="Authority">${authOpts}</select>${authNote}
          ${btn({ label: 'Create job', act: 'create-job', disabled: !canJob, lock: '⊘ n/a', why: s.recipes.length ? 'Create a project first.' : 'The module has no recipes. Recipe registration is not bridged in Labs R0; recipes come from the module itself.' })}</form>
      </div>`);
  }

  function renderLine(s, ui) {
    const sel = s.selected;
    if (!sel) return panel({ id: 'line', title: 'Training line', aside: 'DATASET → BASE → TRAIN → MERGE → CONVERT → QUANTIZE → QUALIFY', cls: 'f-line' },
      '<div class="ro is-unknown"><b>No job selected.</b> The line shows a job read from the module; there is none to show.</div>');
    const items = sel.stations.map((st, i) => {
      const on = ui.station === st.id;
      const word = st.state === 'ACTIVE' ? (ACTIVE_WORD[st.id] || 'ACTIVE · SIM') : null;
      const cls = st.state === 'CANCELLED' ? 'failed' : st.state.toLowerCase();
      return `<li class="stn s-${cls}${on ? ' is-sel' : ''}" data-stage="${esc(st.id)}">
        <button type="button" class="stn-b" data-act="station" data-arg="${esc(st.id)}" aria-pressed="${on}" tabindex="${on ? 0 : -1}" aria-label="Station ${esc(st.n)} ${esc(st.label)}: ${esc(st.name)}. ${esc(word || st.state.toLowerCase())}.">
          <span class="stn-top"><span class="stn-n">${esc(st.n)}</span><span class="stn-lamp" aria-hidden="true"></span></span>
          <span class="stn-l silk">${esc(st.label)}</span><span class="stn-name">${esc(st.name)}</span>
          <span class="stn-st">${chip(st.state === 'ACTIVE' ? 'ACTIVE' : st.state, word)}</span>
          <span class="stn-out mono">${st.artifact ? `${fmt.n(st.artifact.bytes)} B · ${esc(short(st.artifact.sha256, 11))}` : st.state === 'FAILED' ? 'no output' : '—'}</span></button>${i < sel.stations.length - 1 ? `<span class="rail r-${cls}" aria-hidden="true"></span>` : ''}</li>`;
    }).join('');
    const st = sel.stations.find((x) => x.id === ui.station) || sel.stations[0];
    const a = st.artifact;
    const readout = `<div class="ro f-readout" id="readout" aria-live="polite"><span class="silk">STATION ${esc(st.n)} · ${esc(st.label)} · module stage ${esc(st.stage)}</span>
      <span>${st.note ? esc(st.note) : '<span class="faint">no stage note from the module</span>'}</span>
      <span>OUT <b>${a ? esc(a.kind) + ' · ' + esc(a.artifact_id) : st.state === 'FAILED' ? 'none — failed' : 'not produced'}</b>${a ? ` · ${esc(short(a.sha256, 15))}… · ${a.fixture ? 'FIXTURE ARTIFACT' : 'artifact'}` : ''}</span></div>`;
    const j = sel.job;
    const fault = j.state === 'FAILED' || j.error || j.refusal_code ? `<div class="f-fault" role="alert"><span class="st t-fail"><i aria-hidden="true">✕</i>FAULT · ${esc(j.refusal_code || j.state)}</span>
      <div><p class="mono f-fault-msg">${esc(j.error || 'the module recorded a failure')}</p><p class="muted">Recorded by the module; shown verbatim.</p></div></div>` : '';
    return panel({ id: 'line', title: 'Training line', aside: 'DATASET → BASE → TRAIN → MERGE → CONVERT → QUANTIZE → QUALIFY', cls: 'f-line' },
      `${workerPlate(s, sel)}<div class="fl-jobhead">${chip(sel.line.code, sel.line.word)} ${authorityChip(j)} <span class="mono faint">job ${esc(j.job_id)} · stage ${esc(j.stage)} · updated ${esc(j.updated_at || '—')}</span></div>
      <ol class="stns" id="stns" aria-label="Training line stations">${items}</ol>${readout}${fault}`);
  }

  function renderRecipe(s) {
    const sel = s.selected, r = sel && sel.recipe, d = sel && sel.dataset, p = sel && sel.project;
    if (!sel) return panel({ id: 'recipe', title: 'Recipe & inputs', aside: 'AS RECORDED BY THE MODULE' }, '<p class="faint">No job selected.</p>');
    const rows = (pairs) => pairs.filter((x) => x[1] != null && x[1] !== '').map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
    return panel({ id: 'recipe', title: 'Recipe & inputs', aside: 'AS RECORDED BY THE MODULE' },
      (p ? `<dl class="kv">${rows([['PROJECT', p.name + ' · ' + p.id], ['GOAL', p.goal], ['MODALITY', p.modality], ['BASE INTENT', p.base_model_intent], ['STATUS', p.status]])}</dl>` : '') +
      (r ? `<dl class="kv f-recipe">${rows([['RECIPE', r.recipe_id], ['BASE MODEL', r.base_model], ['FAMILY', r.family], ['METHOD', r.method], ['OBJECTIVE', r.objective], ['SEQUENCE', r.max_seq_len + ' tokens'], ['EPOCHS', r.epochs], ['STEPS', r.steps], ['STATUS', r.status], ['PROVIDER', r.provider], ['VALIDATED BY', r.validated_by || 'not validated']])}</dl>`
        : '<div class="ro is-unknown"><b>Recipe not reported.</b></div>') +
      (d ? `<dl class="kv">${rows([['DATASET', d.name + ' · ' + d.dataset_id + ' v' + d.version], ['RECORDS', fmt.n(d.record_count)], ['LICENSE', d.license], ['PRIVACY', d.privacy_classification], ['SYNTHETIC', d.synthetic ? 'yes' : 'no'], ['SHA-256', short(d.sha256, 23) + '…']])}</dl>`
        : r && r.dataset_id ? `<div class="ro is-unknown"><b>Dataset ${esc(r.dataset_id)} not found in the module.</b></div>` : ''));
  }

  function renderEval(s) {
    const sel = s.selected;
    const q = (sel && sel.quality) || { code: 'NOT_EVALUATED', word: 'NOT EVALUATED' };
    const produced = sel && sel.artifacts && sel.artifacts.length ? 'PRODUCED' : 'NOT_PRODUCED';
    const rails = `<dl class="f-rail"><dt>PRODUCED</dt><dd>${chip(produced, produced === 'PRODUCED' ? 'PRODUCED · artifacts exist (not quality)' : 'NOT PRODUCED')}</dd>
      <dt>QUALITY</dt><dd>${chip(q.code || 'NOT_EVALUATED', q.word || 'NOT EVALUATED')} <span class="faint mono">${esc(q.note || 'evaluation records are evidence, not an overall quality verdict')}</span></dd></dl>`;
    const e = sel && sel.evaluation;
    if (!e) return panel({ id: 'eval', title: 'Evaluation', aside: 'PRODUCED ≠ QUALITY' }, rails);
    const arts = ['BASE', 'MERGED', 'GGUF_F16', 'GGUF_Q4_K_M'];
    const rows = arts.map((k) => {
      const sc = (e.scores || {})[k], v = (e.verdicts || {})[k] || (sc && sc.verdict) || 'UNKNOWN';
      const nums = sc && sc.scores ? Object.entries(sc.scores).map(([n, x]) => `${esc(n)} ${esc(typeof x === 'number' ? +x.toFixed(4) : x)}`).join(' · ') : '<span class="faint">no scores</span>';
      return `<tr><th scope="row"><span class="f-evl">${esc(k)}</span></th><td class="mono">${nums}</td><td>${chip(v === 'PASS' ? 'FINISHED' : v === 'FAIL' ? 'FAILED' : 'UNKNOWN', v === 'PASS' ? 'PASS · recorded' : v === 'FAIL' ? 'FAIL · recorded' : String(v))}</td></tr>`;
    }).join('');
    return panel({ id: 'eval', title: 'Evaluation', aside: 'PRODUCED ≠ QUALITY · EVALUATION IS EVIDENCE' },
      `${rails}<p>${chip('IN_MODULE', 'EVALUATION RECORDED · NOT AN OVERALL QUALITY VERDICT')} <span class="mono faint">${esc(e.eval_id || '')} · ${esc(e.created_at || '')}</span></p>
      <table class="f-eval"><caption class="sr">Per-artifact evaluation verdicts as recorded by the module — evidence, never an overall quality PASS</caption><thead><tr><th scope="col">Artifact</th><th scope="col">Scores</th><th scope="col">Verdict</th></tr></thead><tbody>${rows}</tbody></table>
      ${e.note ? `<p class="faint mono">${esc(e.note)}</p>` : ''}`);
  }

  function renderProvenance(s) {
    const sel = s.selected;
    if (!sel) return '';
    const recs = sel.provenance;
    return panel({ id: 'prov', title: 'Provenance', aside: 'HASH-CHAINED · MODULE LEDGER' },
      `<p>${sel.chain_ok === true ? chip('PASS', 'CHAIN VERIFIED BY MODULE') : sel.chain_ok === false ? chip('FAIL', 'CHAIN BROKEN') : chip('UNKNOWN', 'CHAIN NOT REPORTED')} <span class="mono faint">${recs.length} records</span></p>
      ${recs.length ? `<ol class="f-prov">${recs.map((x) => `<li><span class="silk">${esc(x.kind)}</span><b class="mono">${esc(x.prov_id)}</b><code title="${esc(x.hash)}">${esc(short(x.hash, 16))}…</code><span class="faint mono">prev ${esc(short(x.prev_hash, 10))}</span></li>`).join('')}</ol>` : '<div class="ro is-unknown"><b>No provenance records for this job yet.</b></div>'}
      <div class="acts">${btn({ label: 'View manifest', act: 'manifest', disabled: !sel.manifest, lock: '⊘ n/a', why: 'The module has no model manifest for this job.' })}</div>`);
  }

  function renderApprovals(s) {
    const list = s.approvals;
    return panel({ id: 'approvals', title: 'Approvals', aside: 'REQUESTED · NEVER SELF-GRANTED' },
      list.length ? `<ul class="fl-appr">${list.slice(0, 12).map((x) => `<li>${chip(x.status === 'GRANTED' ? 'DONE' : x.status === 'REFUSED' ? 'FAILED' : 'REQUIRES_APPROVAL', String(x.status))}<span class="mono">${esc(x.operation)}</span><span class="faint mono">${esc(x.approval_id)} · ${esc(x.requested_at)}</span></li>`).join('')}</ul>${list.length > 12 ? `<p class="faint mono">${list.length - 12} more</p>` : ''}`
        : '<p class="faint">No approval requests recorded by the module.</p>');
  }

  function renderActions(s, note) {
    const j = s.selected && s.selected.job;
    const st = j ? j.state : null;
    const terminal = !j || s.selected.terminal;
    const startWhy = !j ? 'No job selected.' : st !== 'QUEUED' ? `The module starts a QUEUED job; this one is ${st}.` : '';
    return `<section class="fp f-acts" aria-labelledby="acts-h">${L.screws()}<div class="fp-h"><h2 id="acts-h">Line controls</h2><span class="silk">MODULE API · AUTHORITY DECIDED BY THE MODULE</span></div>
      <div class="acts">${btn({ label: 'Start job', act: 'start', disabled: st !== 'QUEUED', lock: '⊘ ' + (st || 'none'), why: startWhy })}
      ${btn({ label: 'Cancel job', act: 'cancel', disabled: terminal, lock: '⊘ ' + (st || 'none'), why: 'Only a job that is not COMPLETE, FAILED or CANCELLED can be cancelled.' })}
      ${btn({ label: 'Run conversion', disabled: true, lock: '⊘ R0', why: NOT_R0 })}${btn({ label: 'Quantize', disabled: true, lock: '⊘ R0', why: NOT_R0 })}
      ${btn({ label: 'Submit for qualification', disabled: true, lock: '⊘ R0', why: NOT_R0 })}${btn({ label: 'List in Model Library', disabled: true, lock: '⊘ R0', why: NOT_R0 })}${btn({ label: 'Refresh', act: 'refresh' })}</div>
      <p class="sc-actnote" role="status" aria-live="polite" id="fl-note">${note ? esc(note) : ''}</p>
      <p class="demo-why">START runs the module's deterministic fixture worker (simulated — no GPU, no real training). A job whose authority is not FIXTURE is refused by the module as REQUIRES APPROVAL; an approval is requested and never self-granted.</p></section>`;
  }

  function renderPage(F, ui, note) {
    const s = F.scene();
    const sel = s.selected;
    return `${renderJobs(s, ui)}${renderLine(s, ui)}${sel && sel.run_sheet ? runSheet(sel) : ''}
      <div class="grid f-cols"><div class="f-col">${renderRecipe(s)}</div><div class="f-col">${renderEval(s)}${renderProvenance(s)}</div><div class="f-col">${renderApprovals(s)}</div></div>
      ${renderActions(s, note)}`;
  }

  function manifestBody(m) {
    return `<p class="muted">Model manifest as built by the module (fixture pipeline). Nothing is listed anywhere in R0.</p><pre class="ro f-pre">${esc(JSON.stringify(m, null, 2))}</pre>`;
  }

  function mount(F, ctx) {
    const main = document.getElementById('main');
    const tr = F.truth();
    const scene = F.scene();
    const w = scene.worker || {};
    const footerWorker = w.real_availability && w.real_availability.available
      ? `Real worker AVAILABLE (${(w.real_pin && w.real_pin.op) || 'gguf_inspect_dryrun_q4km'}, digest-verified). Fixture worker available (simulated).`
      : `Real worker UNAVAILABLE — ${(w.real_availability && w.real_availability.reason) || 'no availability reported'}. Fixture worker available (simulated); no fixture is substituted for the real worker.`;
    document.getElementById('lfoot').innerHTML = `MODULE API — Model Forge ${esc(F.identity().stage)} · read through ${esc(tr.provenance.source)}. ${esc(tr.provenance.note)} ${esc(footerWorker)}`;
    const ui = { station: null, project: null };
    let note = '', busy = false;
    const pick = () => { const sel = F.scene().selected; if (!sel) { ui.station = null; return; }
      const want = L.params.get('station');
      ui.station = sel.stations.some((x) => x.id === ui.station) ? ui.station : sel.stations.some((x) => x.id === want) ? want
        : (sel.stations.find((x) => ['ACTIVE', 'FAILED'].includes(x.state)) || sel.stations.filter((x) => x.state === 'FINISHED').pop() || sel.stations[0]).id; };
    function draw(focusSel) {
      pick();
      main.innerHTML = renderPage(F, ui, note);
      const sel = F.scene().selected;
      L.params.set({ job: sel ? sel.job.job_id : null, station: ui.station });
      L.roving(document.getElementById('stns'), '.stn-b', { orientation: 'horizontal', activate: true });
      L.roving(document.getElementById('jobs'), '[role="tab"]', { orientation: 'horizontal', activate: true });
      if (focusSel) { const el = main.querySelector(focusSel); if (el) el.focus(); }
    }
    const say = (r, ok) => {
      if (r.ok) return ok;
      const b = r.body || {};
      if (r.by === 'module' && (b.requires_approval || (b.approval && b.approval.status))) return `REQUIRES APPROVAL — the module refused to run without approval and recorded request ${b.approval ? b.approval.approval_id : ''} (${b.approval ? b.approval.status : 'REQUESTED'}). Nothing was self-granted.`;
      const who = r.by === 'bridge' ? 'BRIDGE REFUSED' : r.by === 'module' ? 'MODULE REFUSED' : r.by === 'client' ? 'PAGE REFUSED' : 'NOT SENT';
      const d = r.detail == null || r.detail === '' ? '' : ' — ' + (typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail));
      return `${who} — HTTP ${r.status} · ${r.error}${d}`;
    };
    async function run(call, ok, focus, select, wait) {
      if (busy) return; busy = true; note = wait || 'Talking to the module…'; draw();
      let r; try { r = await call(); } finally { busy = false; }
      note = say(r, typeof ok === 'function' ? ok(r) : ok);
      if (select && r.ok) ctx.adapter.select(select(r));
      if (!(await ctx.reload())) return;
      draw(focus);
    }
    const form = (name) => { const f = main.querySelector(`form[data-form="${name}"]`); return f ? Object.fromEntries(new FormData(f).entries()) : {}; };
    main.addEventListener('submit', (ev) => ev.preventDefault());
    main.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-act]');
      if (!b || b.disabled) return;
      ev.preventDefault();
      const a = b.dataset.act, arg = b.dataset.arg, sel = F.scene().selected;
      if (a === 'station') { ui.station = arg; draw(`[data-act="station"][data-arg="${arg}"]`); }
      else if (a === 'job') { if (busy) return; ctx.adapter.select(arg); ui.station = null; busy = true; ctx.reload().then((ok) => { busy = false; if (ok) draw(`[data-act="job"][data-arg="${arg}"]`); }); }
      else if (a === 'manifest' && sel && sel.manifest) L.openInspector('Model manifest · ' + sel.job.job_id, manifestBody(sel.manifest), b, 'manifest');
      else if (a === 'refresh') run(async () => ({ ok: true }), 'Re-read from the module.', '[data-act="refresh"]');
      else if (a === 'create-project') { const p = form('project'); run(() => ctx.adapter.actions.createProject({ name: (p.name || '').trim(), goal: (p.goal || '').trim(), modality: p.modality || 'text', base_model_intent: (p.base_model_intent || '').trim() }), (r) => `Created project ${r.body && r.body.project ? r.body.project.id : ''}.`, '#fl-note'); }
      else if (a === 'create-job') { const p = form('job'); ui.project = p.project_id; run(() => ctx.adapter.actions.createJob(p.project_id, p.recipe_id, p.authority), (r) => `Created job ${r.body && r.body.job ? r.body.job.job_id : ''} · QUEUED · authority ${p.authority}.`, '#fl-note', (r) => r.body && r.body.job && r.body.job.job_id); }
      else if ((a === 'start' || a === 'cancel') && sel) {
        const id = sel.job.job_id;
        if (a === 'start') note = 'Running the module’s fixture pipeline (simulated)…';
        run(() => (a === 'start' ? ctx.adapter.actions.start(id) : ctx.adapter.actions.cancel(id)), a === 'start' ? `Fixture pipeline finished for ${id} (simulated — no real training).` : `Cancelled ${id}.`, '#fl-note');
      }
    });
    const want = L.params.get('job');
    if (want && want !== ctx.adapter.selected()) { ctx.adapter.select(want); ctx.reload().then((ok) => { if (ok) draw(); }); } else draw();
  }

  root.AINationForgeLive = Object.freeze({ renderPage, mount, authorityChip, workerPlate, workerAvailability, runSheet, renderJobs, renderEval, NOT_R0 });
})(typeof window !== 'undefined' ? window : globalThis);
