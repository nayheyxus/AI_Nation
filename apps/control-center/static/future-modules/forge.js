/* AI NATION LABS — MODEL FORGE (R0 final).
 * A model foundry drawn as a production line. MODULE API (default) renders the module's own jobs via
 * forge-live.js. FIXTURE (explicit) shows six authored snapshots (NOT STARTED … FAILED), switched locally;
 * in FIXTURE no control calls anything. Reads only through FutureModuleFacade.
 */
(function (root) {
  'use strict';
  const L = root.AINationLabs, FMF = root.FutureModuleFacade;
  const { esc, chip, panel, btn, fmt } = L;

  const ACTIVE_WORD = { train: 'TRAINING · SIM', convert: 'CONVERTING · SIM', quantize: 'QUANTIZING · SIM', qualify: 'QUALIFYING · SIM' };
  const RUN_CHIP = { NOT_STARTED: ['NOT_STARTED', 'TRAINING NOT STARTED'], TRAINING: ['TRAINING', 'TRAINING · SIMULATED'], CONVERTING: ['CONVERTING', 'CONVERTING · SIMULATED'],
    QUALIFYING: ['QUALIFYING', 'QUALIFYING · SIMULATED'], COMPLETE: ['COMPLETE', 'COMPLETE'], FAILED: ['FAILED', 'FAILED'], QUEUED: ['QUEUED', 'QUEUED'],
    CANCELLED: ['CANCELLED', 'CANCELLED'], REQUIRES_APPROVAL: ['REQUIRES_APPROVAL', 'REQUIRES APPROVAL'], REAL_COMPLETE: ['COMPLETE', 'COMPLETE · INSPECTED (real worker)'], REAL_FAILED: ['FAILED', 'FAILED · REAL WORKER'], WORKER_UNAVAILABLE: ['WORKER_UNAVAILABLE', 'WORKER UNAVAILABLE'], RUNNING: ['RUNNING', 'IN PROGRESS · FIXTURE PIPELINE (simulated)'] };
  const DEMO_WHY = 'FIXTURE data is selected (authored, simulated). Nothing can be scheduled, converted or listed from a fixture; switch SOURCE to MODULE API to use the module.';

  function stageChip(stage, st) {
    if (st === 'ACTIVE') return chip('ACTIVE', ACTIVE_WORD[stage.id] || 'ACTIVE · SIM');
    if (st === 'DONE') return chip('FINISHED', 'FINISHED');
    return chip(st);
  }
  /* Worker reality plate: REAL solid · FIXTURE/SIM stripes · UNAVAILABLE dashed. Never colour alone. */
  function workerPlate(run) {
    const mode = run.worker_mode || 'FIXTURE';
    const words = { REAL: 'REAL WORKER · gguf_inspect_dryrun_q4km', FIXTURE: 'FIXTURE WORKER · SIMULATED', WORKER_UNAVAILABLE: 'WORKER UNAVAILABLE · nothing will run' };
    return `<div class="fl-worker">${L.modePlate(mode, words[mode] || mode)}<span class="faint mono">${esc(run.worker_note || (mode === 'FIXTURE' ? 'deterministic offline fixture; no real execution' : mode === 'REAL' ? 'digest-verified pinned local worker (recorded run)' : 'fixture not substituted'))}</span></div>`;
  }
  /* PRODUCED ≠ QUALITY: rails kept apart. Quality default is NOT EVALUATED. */
  function producedQuality(run) {
    const q = run.quality || { code: 'NOT_EVALUATED', word: 'NOT EVALUATED' };
    const produced = (run.artifacts || []).filter((a) => a.stage === 'quantize').length ? 'PRODUCED' : 'NOT_PRODUCED';
    return `<dl class="f-rail"><dt>PRODUCED</dt><dd>${chip(produced, produced === 'PRODUCED' ? 'PRODUCED · artifact exists (not quality)' : 'NOT PRODUCED')}</dd>
      <dt>QUALITY</dt><dd>${chip(q.code || 'NOT_EVALUATED', q.word || 'NOT EVALUATED')} <span class="faint mono">${esc(q.note || (q.code === 'NOT_EVALUATED' ? 'no evaluation exists — produced is not quality' : ''))}</span></dd></dl>`;
  }

  /* F1/F2: a real-worker fixture run shows ONLY the real inspection job facts.
   * No borrowed training stations, evaluation, finished model or library story. */
  function realWorkerSheet(s, run) {
    const rw = run.real_run || {};
    /* F2: the jobhead chip follows the actual terminal outcome, never the worker_mode alone.
     * COMPLETE requires a clean exit with the GGUF parsed; anything else is FAILED. */
    const complete = !run.failure && rw.exit_code === 0 && rw.gguf !== false;
    const headChip = complete ? chip('COMPLETE', RUN_CHIP.REAL_COMPLETE[1]) : chip('FAILED', RUN_CHIP.REAL_FAILED[1]);
    const rows = [
      ['WORKER', rw.tool ? `${rw.tool} · build ${rw.build || '—'}` : 'pinned local worker'],
      ['OP', rw.op || 'gguf_inspect_dryrun_q4km'],
      ['DRY-RUN', rw.dry_run === false ? 'no' : 'yes — inspection writes no artifact'],
      ['INPUT DIGEST', rw.input_digest || '—'], ['CONFIG DIGEST', rw.config_digest || '—'],
      ['STARTED', rw.started_at || '—'], ['ENDED', rw.ended_at || '—'],
      ['DURATION', rw.duration_ms == null ? '—' : `${rw.duration_ms} ms`],
      ['EXIT CODE', rw.exit_code == null ? '—' : rw.exit_code],
      ['GGUF', rw.gguf === false ? 'not parsed' : 'parsed · inspected'],
      ['OUTPUT', run.artifacts && run.artifacts.length ? 'artifact materialized (unexpected)' : complete ? 'none — dry-run inspection materialized no artifact' : 'none — no artifact materialized (run failed)']
    ].map(([k, v]) => `<div class="sc-x-row"><dt>${k}</dt><dd class="mono">${esc(String(v))}</dd></div>`).join('');
    const logs = rw.logs ? `<p class="silk">BOUNDED LOG TAIL</p><div class="fl-logs" tabindex="0" aria-label="worker log tail (bounded; truncation marked)">${rw.logs.stdout_truncated ? '<span class="trunc">… stdout truncated (bounded capture) …</span>\n' : ''}<span class="faint">stdout ${rw.logs.stdout_bytes || 0}B · stderr ${rw.logs.stderr_bytes || 0}B${rw.logs.stderr_truncated ? ' · stderr truncated' : ''}</span></div>` : '';
    const fault = run.failure ? renderFault(run.failure) : '';
    const successNote = complete
      ? '<p class="faint mono">COMPLETE means the pinned real worker executed, the GGUF parsed and the dry-run inspection completed. It does NOT mean a model was converted or that any model is good.</p>'
      : '';
    return panel({ id: 'line', title: 'Real worker run', aside: 'REAL WORKER · gguf_inspect_dryrun_q4km · NO MODEL CONVERTED', cls: 'f-line' },
      `${workerPlate(run)}<div class="fl-jobhead">${headChip}</div>
      <div class="sc-x">${rows}</div>${logs}${producedQuality(run)}${fault}${successNote}`);
  }

  /* F4: an unavailable real worker is not a failed fixture job. */
  function workerUnavailableSheet(run) {
    return panel({ id: 'line', title: 'Real worker', aside: 'WORKER UNAVAILABLE', cls: 'f-line' },
      `${workerPlate(run)}<div class="ro is-unknown"><b>Nothing executed.</b> The pinned real worker is unavailable; no fixture was substituted and no job was created.</div>
      <dl class="kv"><dt>REASON</dt><dd class="mono">${esc((run.real_run && run.real_run.reason) || run.worker_note || 'pinned executable missing or identity mismatch')}</dd></dl>
      ${producedQuality(run)}`);
  }

  function renderProject(s, run, ui) {
    const states = s.run_order.map((k) => `<button type="button" role="radio" aria-checked="${k === ui.state}" data-act="state" data-arg="${k}" tabindex="${k === ui.state ? 0 : -1}">${esc(s.runs[k].label)}</button>`).join('');
    const rc = RUN_CHIP[ui.state];
    return panel({ id: 'project', title: 'Project', aside: 'FORGE · LINE 1', cls: 'f-project' },
      `<div class="f-proj">
        <div class="f-proj-id"><span class="big">${esc(s.project.name)}</span><p class="muted">${esc(s.project.purpose)}</p></div>
        <dl class="kv"><dt>PROJECT</dt><dd>${esc(s.project.id)}</dd><dt>TARGET</dt><dd>${esc(s.project.target)}</dd><dt>CREATED</dt><dd>${esc(s.project.created)}</dd></dl>
        <div class="f-runstate"><span class="silk">LINE STATE</span>${chip(rc[0], rc[1])}<p class="faint mono">${esc(run.note)}</p></div>
      </div>
      <div class="f-states"><span class="silk" id="fx-state-l">FIXTURE STATE</span><div class="seg" role="radiogroup" aria-labelledby="fx-state-l" id="state-seg">${states}</div>
        <span class="faint mono">switches between recorded fixture snapshots · <kbd>[</kbd> <kbd>]</kbd></span></div>`);
  }

  function renderLine(s, run, ui) {
    const items = s.stages.map((st, i) => {
      const state = run.stages[st.id];
      const art = run.artifacts.find((a) => a.stage === st.id);
      const sel = ui.station === st.id;
      return `<li class="stn s-${state.toLowerCase()}${sel ? ' is-sel' : ''}" data-stage="${esc(st.id)}">
        <button type="button" class="stn-b" data-act="station" data-arg="${esc(st.id)}" aria-pressed="${sel}" tabindex="${sel ? 0 : -1}"
          aria-label="Station ${esc(st.n)} ${esc(st.label)}: ${esc(st.name)}. ${esc(state === 'ACTIVE' ? (ACTIVE_WORD[st.id] || 'active') : state.toLowerCase())}.">
          <span class="stn-top"><span class="stn-n">${esc(st.n)}</span><span class="stn-lamp" aria-hidden="true"></span></span>
          <span class="stn-l silk">${esc(st.label)}</span>
          <span class="stn-name">${esc(st.name)}</span>
          <span class="stn-st">${stageChip(st, state)}</span>
          <span class="stn-out mono">${art ? `${esc(art.size)} · ${esc(fmt.short(art.digest, 11))}` : state === 'FAILED' ? 'no output' : '—'}</span>
        </button>${i < s.stages.length - 1 ? `<span class="rail r-${state.toLowerCase()}" aria-hidden="true"></span>` : ''}</li>`;
    }).join('');
    return panel({ id: 'line', title: 'Training line', aside: 'DATASET → BASE → TRAIN → MERGE → CONVERT → QUANTIZE → QUALIFY', cls: 'f-line' },
      `${workerPlate(run)}<ol class="stns" id="stns" aria-label="Training line stations">${items}</ol>${renderReadout(s, run, ui)}${run.failure ? renderFault(run.failure) : ''}`);
  }

  function renderReadout(s, run, ui) {
    const i = s.stages.findIndex((x) => x.id === ui.station);
    const st = s.stages[i] || s.stages[0];
    const prev = s.stages[i - 1];
    const art = run.artifacts.find((a) => a.stage === st.id);
    const state = run.stages[st.id];
    let what = '';
    if (st.id === 'convert') what = `Tool <b>${esc(s.recipe.converter.name)}</b> · ${esc(s.recipe.converter.script)} → ${esc(s.recipe.converter.out_type)}`;
    else if (st.id === 'quantize') what = `Tool <b>${esc(s.recipe.converter.quantizer)}</b> → ${esc(s.recipe.converter.quant)}`;
    else if (st.id === 'train') what = `<b>${esc(s.recipe.method)}</b> · r ${s.recipe.lora.r} · seq ${s.recipe.seq_len} · ${s.recipe.epochs} epochs`;
    else if (st.id === 'qualify') what = `<b>${run.qual.filter((q) => q.state === 'PASS').length} of ${run.qual.length}</b> fixture checks finished (simulated) — not a quality evaluation`;
    else if (st.id === 'dataset') what = `<b>${fmt.n(s.datasets[0].records)}</b> records · ${fmt.n(s.datasets[0].train)} train / ${fmt.n(s.datasets[0].eval)} eval`;
    else if (st.id === 'base') what = `<b>${esc(s.recipe.base.name)}</b> · ${esc(s.recipe.base.precision)}`;
    else if (st.id === 'merge') what = 'adapter folded into the base weights';
    return `<div class="ro f-readout" id="readout" aria-live="polite"><span class="silk">STATION ${esc(st.n)} · ${esc(st.label)}</span>
      <span>IN <b>${prev ? esc((run.artifacts.find((a) => a.stage === prev.id) || {}).name || prev.name) : 'operator dataset'}</b></span>
      <span>${what}</span>
      <span>OUT <b>${art ? esc(art.name) : state === 'FAILED' ? 'none — refused' : 'not produced yet'}</b>${art ? ` · ${esc(fmt.short(art.digest, 15))}…` : ''}</span></div>`;
  }

  function renderFault(f) {
    return `<div class="f-fault" role="alert"><span class="st t-fail"><i aria-hidden="true">✕</i>FAULT · ${esc(f.code)}</span>
      <div><p class="mono f-fault-msg">${esc(f.message)}</p><p>${esc(f.meaning)}</p><p class="muted"><span class="silk">NEXT</span> ${esc(f.next)}</p></div></div>`;
  }

  function renderDatasets(s) {
    return panel({ id: 'datasets', title: 'Datasets', aside: s.datasets.length + ' attached' },
      s.datasets.map((d) => `<article class="f-ds">
        <div class="f-ds-h"><h3>${esc(d.name)}</h3><span class="faint mono">${esc(d.role)}</span></div>
        <div class="f-ds-num"><span class="big">${fmt.n(d.records)}</span><span class="silk">RECORDS</span></div>
        <div class="f-split" aria-label="${fmt.n(d.train)} train, ${fmt.n(d.eval)} eval">
          <span style="flex:${d.train || 0.0001}" class="tr"></span><span style="flex:${d.eval}" class="ev"></span></div>
        <dl class="kv"><dt>SPLIT</dt><dd>${fmt.n(d.train)} train · ${fmt.n(d.eval)} eval</dd><dt>DEDUPED</dt><dd>${fmt.n(d.removed_dupes)} removed</dd>
          <dt>FORMAT</dt><dd>${esc(d.format)}</dd><dt>TOKENS</dt><dd>p50 ${d.tokens_p50} · p95 ${d.tokens_p95}</dd><dt>SOURCE</dt><dd>${esc(d.license)}</dd></dl>
        <div class="acts">${btn({ label: 'View dataset', act: 'dataset', arg: d.id })}</div></article>`).join(''));
  }

  function lossChart(job, steps) {
    if (!job.loss || !job.loss.length) return `<div class="f-chart-empty is-unknown"><span class="silk">NO LOSS CURVE</span><span class="faint mono">training has not started</span></div>`;
    const X = (st) => 30 + (st / steps) * 280, Y = (l) => 104 - ((Math.min(l, 3) - 0.5) / 2.5) * 92;
    const pts = job.loss.map((p) => `${X(p.step).toFixed(1)},${Y(p.loss).toFixed(1)}`).join(' ');
    const ev = (job.eval_loss || []).map((p) => `<rect x="${(X(p.step) - 3).toFixed(1)}" y="${(Y(p.loss) - 3).toFixed(1)}" width="6" height="6" class="evpt"><title>epoch ${p.epoch} eval loss ${p.loss}</title></rect>`).join('');
    const last = job.loss[job.loss.length - 1];
    const ticks = [0.5, 1, 1.5, 2, 2.5, 3].map((v) => `<line x1="30" x2="310" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="24" y="${Y(v) + 3}" class="ax" text-anchor="end">${v}</text>`).join('');
    const ep = [1, 2].map((e) => `<line x1="${X(e * steps / 3)}" x2="${X(e * steps / 3)}" y1="10" y2="104" class="epl"/>`).join('');
    return `<figure class="f-chart"><svg viewBox="0 0 320 122" role="img" aria-labelledby="lc-t"><title id="lc-t">Train loss ${job.loss[0].loss} to ${last.loss} over ${last.step} steps; ${(job.eval_loss || []).length} eval points</title>
      ${ticks}${ep}<polyline points="${pts}" class="trl"/>${ev}<text x="310" y="118" class="ax" text-anchor="end">step ${steps}</text><text x="30" y="118" class="ax">0</text></svg>
      <figcaption class="mono faint"><span class="lg trl-k" aria-hidden="true"></span>train loss <span class="lg ev-k" aria-hidden="true"></span>eval loss (per epoch)</figcaption></figure>`;
  }

  function renderRecipe(s, run, ui) {
    const r = s.recipe, j = run.job;
    const pct = j.steps ? j.step / j.steps : 0;
    const jobChip = j.state === 'TRAINING' ? chip('TRAINING', 'TRAINING · SIMULATED') : chip(j.state === 'COMPLETE' ? 'FINISHED' : j.state, j.state === 'COMPLETE' ? 'FINISHED · SIMULATED' : null);
    const fits = r.gpu_estimate.fits.map((f) => `<li><b>${esc(f.node)}</b> ${esc(f.gpu)} <span class="${/TIGHT/.test(f.verdict) ? 'warn' : ''}">${esc(f.verdict)}</span></li>`).join('');
    return panel({ id: 'recipe', title: 'Recipe', aside: 'SFT · QLoRA' },
      `<dl class="kv f-recipe"><dt>BASE MODEL</dt><dd>${esc(r.base.name)} · ${esc(r.base.precision)}</dd><dt>METHOD</dt><dd>${esc(r.method)}</dd>
        <dt>LORA</dt><dd>r ${r.lora.r} · α ${r.lora.alpha} · dropout ${r.lora.dropout}<br><span class="faint">${esc(r.lora.targets)}</span></dd>
        <dt>SEQUENCE</dt><dd>${r.seq_len} tokens</dd><dt>SCHEDULE</dt><dd>${r.epochs} epochs · ${esc(r.lr)}</dd><dt>BATCH</dt><dd>${esc(r.batch)} · ${r.steps} steps</dd></dl>
      <div class="f-gpu"><div><span class="silk">GPU ESTIMATE</span><span class="big">${r.gpu_estimate.peak_vram_gb}<small> GB</small></span><span class="faint mono">peak VRAM · ${esc(r.gpu_estimate.basis)}</span></div>
        <ul class="f-fits">${fits}</ul><span class="st t-wait"><i aria-hidden="true">◌</i>${esc(r.gpu_estimate.placement)}</span></div>
      <div class="acts">${btn({ label: 'Preview recipe', act: 'recipe' })}</div>`) +
      panel({ id: 'job', title: 'Training job', aside: 'forge-job · fixture' },
      `<div class="f-job-h">${jobChip}<span class="mono">epoch <b>${j.epoch}</b> / ${j.epochs}</span><span class="mono">step <b>${j.step}</b> / ${j.steps}</span>${j.tok_s ? `<span class="mono faint">${fmt.n(j.tok_s)} tok/s (sim)</span>` : ''}${j.eta ? `<span class="mono faint">ETA ${esc(j.eta)}</span>` : ''}</div>
      <div class="f-prog" role="progressbar" aria-label="Training progress (simulated)" aria-valuemin="0" aria-valuemax="${j.steps}" aria-valuenow="${j.step}" aria-valuetext="step ${j.step} of ${j.steps}">
        <span class="f-prog-fill${j.state === 'TRAINING' ? ' moving' : ''}" style="width:${(pct * 100).toFixed(1)}%"></span>${[1, 2].map((e) => `<span class="f-prog-ep" style="left:${(e / 3 * 100).toFixed(2)}%"></span>`).join('')}</div>
      ${lossChart(j, j.steps)}`);
  }

  function evalBar(e) {
    if (e.unit === 'pf') return `<span class="mono">${esc(e.base)} → ${e.tuned == null ? '—' : esc(e.tuned)}</span>`;
    const w = (v) => (v == null ? 0 : v * 100).toFixed(0);
    return `<span class="f-bars" aria-hidden="true"><span class="b base" style="width:${w(e.base)}%"></span>${e.tuned == null ? '' : `<span class="b tuned" style="width:${w(e.tuned)}%"></span>`}<span class="floor" style="left:${w(e.floor)}%"></span></span>
      <span class="mono f-evnum">${fmt.pct(e.base)} → ${e.tuned == null ? '<span class="faint">pending</span>' : `<b>${fmt.pct(e.tuned)}</b>`} <span class="faint">floor ${fmt.pct(e.floor)}</span></span>`;
  }
  function renderEval(run) {
    const word = { PASS: 'FINISHED · SIMULATED', PENDING: 'WAITING', ACTIVE: 'CHECKING · SIM', FAIL: 'FAILED' };
    const rows = run.evals.map((e) => `<tr><th scope="row"><span class="f-evl">${esc(e.label)}</span><span class="faint mono">${esc(e.detail)}</span></th>
      <td>${evalBar(e)}</td><td>${chip(e.state === 'PASS' ? 'FINISHED' : e.state, word[e.state] || e.state)}</td></tr>`).join('');
    return panel({ id: 'eval', title: 'Evaluation', aside: 'FIXTURE EVALUATION · RECORDED, NOT MODEL QUALITY' },
      `<table class="f-eval"><caption class="sr">Fixture evaluation: base prompt-only vs tuned, against the floor. Recorded as fixture output; never an overall quality verdict.</caption><thead><tr><th scope="col">Metric</th><th scope="col">Base → tuned</th><th scope="col">Result</th></tr></thead><tbody>${rows}</tbody></table>`);
  }

  function renderFinished(s, run) {
    const done = run.stages.quantize === 'DONE';
    const f = s.finished;
    const qWord = { PASS: 'FINISHED · SIMULATED', ACTIVE: 'CHECKING · SIM', PENDING: 'WAITING' };
    const q = run.qual.map((c) => `<li>${chip(c.state === 'PASS' ? 'FINISHED' : c.state, qWord[c.state] || c.state)}<span>${esc(c.label)}</span></li>`).join('');
    const cart = done
      ? `<div class="f-cart"><span class="f-cart-notch" aria-hidden="true"></span><span class="mono f-cart-n">${esc(f.name)}</span>
          <span class="f-cart-meta mono">${esc(f.quant)} · ${esc(f.size)} · ${esc(f.family)} · ctx ${f.ctx}</span><span class="f-cart-d mono">${esc(fmt.short(f.digest, 23))}…</span>
          <span class="f-plate">PRODUCED · NOT A QUALITY VERDICT</span></div>`
      : `<div class="f-cart empty"><span class="silk">EMPTY SLOT</span><span class="mono faint">${run.stages.convert === 'FAILED' ? 'no model — conversion refused' : 'no finished model in this state'}</span></div>`;
    return panel({ id: 'finished', title: 'Finished model', aside: 'PRODUCED ≠ QUALITY · LIBRARY NEVER IMPLIED' },
      `${cart}<ul class="f-qual" aria-label="Fixture checks (simulated)">${q}</ul>${producedQuality(run)}
      <div class="acts">${btn({ label: 'View model', act: 'model' })}${btn({ label: 'View provenance', act: 'provenance' })}</div>`);
  }

  function renderActions() {
    return `<section class="fp f-acts" aria-labelledby="acts-h">${L.screws()}<div class="fp-h"><h2 id="acts-h">Line controls</h2><span class="silk">FIXTURE · ACTIONS NEED MODULE API</span></div>
      <div class="acts">${btn({ label: 'Start training', disabled: true, why: DEMO_WHY })}${btn({ label: 'Run conversion', disabled: true, why: DEMO_WHY })}${btn({ label: 'Quantize', disabled: true, why: DEMO_WHY })}
      ${btn({ label: 'Submit for qualification', disabled: true, why: DEMO_WHY })}${btn({ label: 'List in Model Library', disabled: true, why: DEMO_WHY })}</div>
      <p class="demo-why">${esc(DEMO_WHY)}</p></section>`;
  }

  function renderPage(F, ui) {
    const s = F.scene(), run = s.runs[ui.state];
    if (run.worker_mode === 'WORKER_UNAVAILABLE') {
      return `${renderProject(s, run, ui)}${workerUnavailableSheet(run)}
        <div class="grid f-cols"><div class="f-col"></div><div class="f-col"></div><div class="f-col"></div></div>
        ${renderActions()}`;
    }
    if (run.worker_mode === 'REAL') {
      return `${renderProject(s, run, ui)}${realWorkerSheet(s, run)}
        <div class="grid f-cols"><div class="f-col"></div><div class="f-col"></div><div class="f-col"></div></div>
        ${renderActions()}`;
    }
    return `${renderProject(s, run, ui)}${renderLine(s, run, ui)}
      <div class="grid f-cols">${'<div class="f-col">' + renderDatasets(s) + '</div>'}<div class="f-col">${renderRecipe(s, run, ui)}</div><div class="f-col">${renderEval(run)}${renderFinished(s, run)}</div></div>
      ${renderActions()}`;
  }

  /* ---------------- inspector bodies ---------------- */
  function recipeBody(s) {
    const r = s.recipe;
    const y = [`project: ${s.project.id}`, `base: ${r.base.name}  # ${r.base.precision}`, `method: sft-qlora`, `quant_base: nf4`,
      `lora: { r: ${r.lora.r}, alpha: ${r.lora.alpha}, dropout: ${r.lora.dropout} }`, `targets: [${r.lora.targets.split(' ').join(', ')}]`,
      `seq_len: ${r.seq_len}`, `epochs: ${r.epochs}`, `lr: ${r.lr}`, `batch: ${r.batch}`, `datasets: [${s.datasets.map((d) => d.id).join(', ')}]`,
      `export: { converter: llama.cpp-pinned, out: ${r.converter.out_type}, quant: ${r.converter.quant} }`].join('\n');
    return `<p class="muted">Read-only recipe preview. Nothing is submitted; Model Forge is not connected to AI Nation.</p><pre class="ro f-pre">${esc(y)}</pre>
      <dl class="kv"><dt>PEAK VRAM</dt><dd>${r.gpu_estimate.peak_vram_gb} GB (estimate)</dd><dt>PLACEMENT</dt><dd>${esc(r.gpu_estimate.placement)}</dd></dl>`;
  }
  function datasetBody(d) {
    return `<dl class="kv"><dt>DATASET</dt><dd>${esc(d.name)}</dd><dt>ROLE</dt><dd>${esc(d.role)}</dd><dt>RECORDS</dt><dd>${fmt.n(d.records)}</dd><dt>FORMAT</dt><dd>${esc(d.format)}</dd>
      <dt>DIGEST</dt><dd>${esc(d.digest)}</dd></dl><p class="faint mono">fx: digests are fixture placeholders, not real artifacts.</p>` +
      (d.samples.length ? `<span class="silk">SAMPLE RECORDS (fictional funds)</span>` + d.samples.map((x, i) => `<div class="f-sample"><span class="silk dim">#${i + 1} USER</span><p>${esc(x.user)}</p><span class="silk dim">ASSISTANT</span><p>${esc(x.assistant)}</p></div>`).join('')
        : `<div class="ro is-unknown"><b>No samples in fixture</b> holdout terms are not shown.</div>`);
  }
  function provenanceBody(s, run) {
    const chain = [{ stage: 'dataset', name: s.datasets[0].name, digest: s.datasets[0].digest }, { stage: 'base', name: s.recipe.base.name, digest: s.recipe.base.digest }]
      .concat(run.artifacts.filter((a) => !['dataset', 'base'].includes(a.stage)).map((a) => ({ stage: a.stage, name: a.name, digest: a.digest, tool: a.tool })));
    const missing = s.stages.filter((st) => !chain.find((c) => c.stage === st.id) && st.id !== 'qualify');
    return `<p class="muted">Every finished model must be traceable to its exact inputs and tools. fx: digests are fixture placeholders.</p>
      <ol class="f-prov">${chain.map((c) => `<li><span class="silk">${esc(c.stage)}</span><b>${esc(c.name)}</b><code>${esc(c.digest)}</code>${c.tool ? `<span class="faint mono">tool · ${esc(c.tool)}</span>` : ''}</li>`).join('')}
      ${missing.map((m) => `<li class="miss"><span class="silk">${esc(m.id)}</span>${chip(run.stages[m.id] === 'FAILED' ? 'FAILED' : 'WAITING', run.stages[m.id] === 'FAILED' ? 'NOT PRODUCED · REFUSED' : 'NOT PRODUCED YET')}</li>`).join('')}</ol>
      <dl class="kv"><dt>CONVERTER</dt><dd>${esc(s.recipe.converter.name)} · ${esc(s.recipe.converter.script)}</dd><dt>PIN</dt><dd>${esc(s.recipe.converter.pin)}</dd>
      <dt>QUANTIZER</dt><dd>${esc(s.recipe.converter.quantizer)}</dd></dl>`;
  }
  function modelBody(s, run) {
    if (run.stages.quantize !== 'DONE') return `<div class="ro is-unknown"><b>No finished model.</b> In the ${esc(run.label)} state the line has not produced a quantized model.</div>`;
    const f = s.finished;
    return `<dl class="kv"><dt>NAME</dt><dd>${esc(f.name)}</dd><dt>QUANT</dt><dd>${esc(f.quant)}</dd><dt>SIZE</dt><dd>${esc(f.size)}</dd><dt>FAMILY</dt><dd>${esc(f.family)}</dd><dt>CONTEXT</dt><dd>${f.ctx}</dd>
      <dt>DIGEST</dt><dd>${esc(f.digest)}</dd><dt>LIBRARY</dt><dd>${run.qualified ? 'fixture checks finished (simulated) — not listed anywhere in R0; produced artifact is not a quality verdict' : 'not listed · HUMAN GO'}</dd></dl>
      <ul class="f-qual">${run.qual.map((c) => `<li>${chip(c.state === 'PASS' ? 'FINISHED' : c.state, c.state === 'PASS' ? 'FINISHED · SIMULATED' : c.state)}<span>${esc(c.label)}</span></li>`).join('')}</ul>`;
  }

  /* ---------------- mount ---------------- */
  function initialUi(s) {
    const st = (L.params.get('state') || '').toUpperCase();
    const station = L.params.get('station');
    const ui = { state: s.run_order.includes(st) ? st : 'TRAINING', station: null };
    const run = s.runs[ui.state];
    ui.station = s.stages.some((x) => x.id === station) ? station
      : (s.stages.find((x) => ['ACTIVE', 'FAILED'].includes(run.stages[x.id])) || s.stages[s.stages.length - 1]).id;
    return ui;
  }

  function mount() {
    L.boot('model-forge', { current: 'model-forge', title: 'MODEL FORGE', provenance: (tr) => tr.provenance.label + ' · ' + tr.provenance.note,
      keys: [['← →', 'Move along the line (station focused)'], ['[ ]', 'Previous / next fixture state'], ['Enter', 'Select station'], ['Esc', 'Close inspector'], ['?', 'This list']] }, (F, tr0, ctx) => {
    if (ctx && ctx.live) { root.AINationForgeLive.mount(F, ctx); return; }
    const s = F.scene();
    const tr = F.truth();
    document.getElementById('lfoot').innerHTML = `${esc(tr.provenance.label)} — ${esc(tr.provenance.source)}. ${esc(tr.provenance.note)} Selected explicitly; MODULE API (${esc(F.seam().transport)}) is the default source.`;
    const ui = initialUi(s);
    const main = document.getElementById('main');
    function draw(focusSel) {
      main.innerHTML = renderPage(F, ui);
      L.params.set({ state: ui.state, station: ui.station });
      L.roving(document.getElementById('stns'), '.stn-b', { orientation: 'horizontal', activate: true });
      L.roving(document.getElementById('state-seg'), '[role="radio"]', { orientation: 'horizontal', activate: true });
      if (focusSel) { const el = main.querySelector(focusSel); if (el) el.focus(); }
    }
    function inspect(kind, arg, opener) {
      const run = s.runs[ui.state];
      if (kind === 'recipe') L.openInspector('Recipe preview', recipeBody(s), opener, 'recipe');
      else if (kind === 'dataset') { const d = s.datasets.find((x) => x.id === arg) || s.datasets[0]; L.openInspector('Dataset · ' + d.name, datasetBody(d), opener, 'dataset:' + d.id); }
      else if (kind === 'provenance') L.openInspector('Artifact provenance', provenanceBody(s, run), opener, 'provenance');
      else if (kind === 'model') L.openInspector('Finished model', modelBody(s, run), opener, 'model');
    }
    main.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-act]');
      if (!b || b.disabled) return;
      const act = b.dataset.act, arg = b.dataset.arg;
      if (act === 'state') { ui.state = arg; const run = s.runs[arg]; ui.station = (s.stages.find((x) => ['ACTIVE', 'FAILED'].includes(run.stages[x.id])) || s.stages[s.stages.length - 1]).id; draw(`[data-act="state"][data-arg="${arg}"]`); }
      else if (act === 'station') { ui.station = arg; draw(`[data-act="station"][data-arg="${arg}"]`); }
      else inspect(act, arg, b);
    });
    document.addEventListener('keydown', (ev) => {
      if (L.typing(ev) || L.inspectorOpen() || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (ev.key === '[' || ev.key === ']') {
        const i = s.run_order.indexOf(ui.state) + (ev.key === ']' ? 1 : -1);
        if (i >= 0 && i < s.run_order.length) { const b = document.createElement('button'); b.dataset.act = 'state'; b.dataset.arg = s.run_order[i]; main.appendChild(b); b.click(); b.remove(); }
      }
    });
    draw();
    const insp = L.params.get('inspect');
    if (insp) { const [k, a] = insp.split(':'); inspect(k, a, document.querySelector('[data-act="' + k + '"]')); }
  
    });
  }

  root.AINationForge = Object.freeze({ renderPage, initialUi, recipeBody, datasetBody, provenanceBody, modelBody });
  if (typeof document !== 'undefined' && document.getElementById('lbar')) mount();
})(typeof window !== 'undefined' ? window : globalThis);
