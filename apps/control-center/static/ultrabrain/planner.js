/* Pure research calculations. No network, storage, clocks or execution authority. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.UltraBrainPlanner = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const GIB = 1024 ** 3;
  const ORDER = ['desktop', 'msi', 'mac', 'x1'];
  const MODELS = {
    m8: {label: '8B-class · Q4', layers: 32, w: 4.9, kv8k: 1, d: 4096},
    m27: {label: '27B-class · Q4', layers: 62, w: 16.5, kv8k: 2.9, d: 5376},
    m70: {label: '70B-class · Q4', layers: 80, w: 40.5, kv8k: 2.5, d: 8192}
  };
  const BUDGETS = {desktop: 10.5, msi: 6.6, x1: 24, mac: 10};
  const RESERVES = {desktop: 1, msi: 1, x1: 8, mac: 4};
  const finite = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const escape = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function cell(raw, now, dataClass = 'OBSERVED') {
    const r = raw || {}, stamp = Date.parse(r.observed_at), age = (now - stamp) / 1000;
    const freshness = !Number.isFinite(age) || age < 0 ? 'UNKNOWN' : age > 30 ? 'STALE' : 'FRESH';
    const declared = r.support === 'configured' || r.provenance === 'configured';
    const valid = r.value !== null && r.value !== undefined;
    const status = !valid ? 'UNKNOWN' : declared ? 'DECLARED' :
      r.support === 'observed' && freshness !== 'UNKNOWN' ? (dataClass === 'SYNTHETIC' ? 'ILLUSTRATIVE' : 'OBSERVED') : 'UNKNOWN';
    return {value: valid ? r.value : null, status, freshness: declared ? 'N/A' : freshness,
      source: r.source || 'not_observed', observed_at: r.observed_at || null,
      current: valid && !declared && freshness === 'FRESH' && status !== 'UNKNOWN',
      synthetic: dataClass === 'SYNTHETIC'};
  }

  function observations(snapshot, now) {
    const out = {};
    for (const id of ORDER) {
      const raw = (snapshot?.nodes || []).find(n => n.id === id.toUpperCase()) || {};
      const e = raw.evidence || {}, mem = e.memory || {}, live = e.liveness || {};
      const cv = r => cell(r, now, snapshot?.data_class);
      const engine = cv(live.engine), control = cv(live.control_plane);
      const resident = cv(e.model_readiness?.identity);
      if (!engine.current || engine.value !== 'reachable') { resident.current = false; }
      const domains = (mem.domains || []).map(d => ({kind: d.kind, pool: d.physical_pool,
        total: cv(d.total_bytes), free: cv(d.free_bytes), used: cv(d.used_bytes)}));
      const topology = cv(mem.topology);
      const pool = domains.find(d => d.kind === 'dedicated_vram') ||
        domains.find(d => d.kind === 'unified_physical' || d.kind === 'system_ram');
      const device = mem.sample_node_id === id.toUpperCase() ? mem.sample_device_identity : null;
      out[id] = {engine, control, resident, domains, topology, pool, device,
        backend: cv(raw.runtime_backend), context: cv(raw.served_context),
        declared: Object.fromEntries(Object.entries(raw.declared || {}).map(([k,v]) => [k,cv(v)])),
        availability: control.current && control.value === 'unreachable' ? 'UNAVAILABLE' :
          !engine.current ? (engine.freshness === 'STALE' ? 'STALE' : 'UNKNOWN') :
          engine.value === 'reachable' ? 'AVAILABLE' : 'UNAVAILABLE',
        synthetic: snapshot?.data_class === 'SYNTHETIC'};
    }
    return out;
  }

  function allocation(state) {
    const model = MODELS[state.model], ps = ORDER.filter(k => state.parts?.[k]);
    const out = {parts: ps, stages: [], per: {}, errors: [], warnings: []};
    if (!model || !['indep','shard','pipe'].includes(state.mode) || ![4,8,16,32].includes(state.ctx) || ![1,2,4].includes(state.concurrency)) {
      out.errors.push('Invalid model, mode, context or concurrency.'); return out;
    }
    if (!ps.length) { out.errors.push('Select at least one participant.'); return out; }
    if (state.mode !== 'indep' && ps.length < 2) out.warnings.push('One selected node: no cross-machine boundary exists.');
    let counts = state.counts;
    if (state.mode !== 'indep' && counts !== null && counts !== undefined &&
        (!ps.every(k => Number.isInteger(counts[k]) && counts[k] > 0) || ps.reduce((s,k) => s + counts[k],0) !== model.layers)) {
      out.errors.push(`Layer counts must be positive whole numbers totaling ${model.layers}.`); return out;
    }
    if (!counts) {
      counts = {}; let remain = model.layers;
      ps.forEach((k,i) => { counts[k] = Math.ceil(remain / (ps.length-i)); remain -= counts[k]; });
    }
    let start = 0;
    for (const [i,k] of ps.entries()) {
      const n = state.mode === 'indep' ? model.layers : counts[k], frac = n / model.layers;
      // Conservative planning envelope: every participating instance/stage may
      // retain all C request caches. This is an illustration, not a capacity claim.
      const w = model.w * frac, kv = model.kv8k * state.ctx / 8 * frac * state.concurrency;
      const reserve = state.reserves?.[k] ?? RESERVES[k], budget = state.budgets?.[k] ?? BUDGETS[k];
      if (!finite(reserve) || !finite(budget) || budget <= 0 || budget > 1024 || reserve > 1024) {
        out.errors.push(`${k.toUpperCase()}: budget and reserve must be valid GiB values.`); continue;
      }
      const used = w + kv + reserve;
      const declaredTotal = {desktop:12,msi:8,x1:64,mac:16}[k];
      if (budget > declaredTotal) out.warnings.push(`${k.toUpperCase()}: illustrative budget exceeds the Phase A declared physical memory. This does not create extra capacity.`);
      if (used > declaredTotal) out.warnings.push(`${k.toUpperCase()}: known illustrative subtotal also exceeds its declared physical memory.`);
      out.per[k] = {n, layers: [state.mode === 'indep' ? 0 : start, state.mode === 'indep' ? n-1 : start+n-1],
        role: state.mode === 'indep' ? 'FULL COPY' : `STAGE ${i+1}`, w, kv, reserve, budget,
        runtime: null, activations: null, knownSubtotal: used, fits: used <= budget,
        verdict: used > budget ? 'EXCEEDS ILLUSTRATIVE BUDGET' : 'WITHIN KNOWN SUBTOTAL · TOTAL UNKNOWN'};
      if (used > budget) out.warnings.push(`${k.toUpperCase()}: illustrative weights + KV + reserved headroom exceed its planning budget.`);
      if (state.mode !== 'indep') { out.stages.push(k); start += n; }
    }
    out.warnings.push('Runtime overhead and activation buffers are UNKNOWN. No executable fit is established.');
    return out;
  }

  function schedule(state, plan, slots = 16) {
    const rows = state.mode === 'indep' ? plan.parts : plan.stages, S = rows.length;
    const occupied = new Map();
    // Discrete illustrative schedule: each request waits for its previous stage,
    // including the last-stage -> next-token dependency. No timings are inferred.
    const ready = Array.from({length:state.concurrency}, (_,r) => ({r,stage:0,token:1,after:0}));
    for (let t=0;t<slots;t++) {
      const moved = new Set();
      for (let s=S-1;s>=0;s--) {
        const job = ready.find(j => !moved.has(j.r) && j.stage === s && j.after <= t && (state.mode !== 'shard' || j.r === 0));
        if (job) { occupied.set(`${s}:${t}`, `R${job.r+1}·t${job.token}`); moved.add(job.r);
          job.stage = (s+1)%S; if (job.stage === 0) job.token++; job.after = t+1; }
      }
    }
    return rows.map((k,s) => ({id:k, cells:Array.from({length:slots},(_,t) =>
      state.mode === 'indep' ? (s < state.concurrency ? `R${s+1}·t${t+1}` : '') : occupied.get(`${s}:${t}`) || '')}));
  }

  const SCENARIOS = {A:['desktop_local','independent_pair','pipeline'], B:['single_large','distributed_capacity','local_alternative']};
  const REQUIRED = ['id','source','date','experiment','scenario','model_id','model_sha256','quantization','runtime','backend',
    'context','concurrency','machines','workload_id','prompt_sha256','input_tokens','output_tokens','cache_policy','measurement_status','outcome'];
  const METRICS = ['ttft_ms','decode_tokens_s','total_ms','throughput_tokens_s','network_bytes','network_ms'];
  function parseEvidence(text) {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > 262144) throw new Error('Evidence is limited to 256 KiB.');
    let doc; try { doc = JSON.parse(text); } catch (_) { throw new Error('Evidence must be valid JSON.'); }
    if (doc?.schema_version !== 'UltraBrainEvidenceV1' || !Array.isArray(doc.records) || doc.records.length < 1 || doc.records.length > 50)
      throw new Error('Expected UltraBrainEvidenceV1 with 1–50 records.');
    const ids = new Set();
    return doc.records.map((r,index) => {
      const fail = why => { throw new Error(`Record ${index+1}: ${why}`); };
      if (!r || typeof r !== 'object' || REQUIRED.some(k => r[k] === undefined)) fail('required identity, configuration or provenance field missing.');
      for (const k of REQUIRED.filter(k => !['context','concurrency','machines','input_tokens','output_tokens'].includes(k)))
        if (typeof r[k] !== 'string' || !r[k].trim() || r[k].length > 400) fail(`invalid ${k}.`);
      if (ids.has(r.id)) fail('duplicate id.'); ids.add(r.id);
      if (!SCENARIOS[r.experiment]?.includes(r.scenario)) fail('invalid experiment/scenario.');
      if (!['MEASURED','NOT_MEASURED','SYNTHETIC'].includes(r.measurement_status)) fail('invalid measurement_status.');
      if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(r.date) || !Number.isFinite(Date.parse(r.date))) fail('date must include timezone.');
      for (const k of ['model_sha256','prompt_sha256']) if (!/^[a-f0-9]{64}$/i.test(r[k])) fail(`${k} must be a SHA-256 identity.`);
      if (![1,2,4].includes(r.concurrency) || !Number.isInteger(r.context) || r.context < 1 || r.context > 1048576) fail('invalid context/concurrency.');
      if (!Array.isArray(r.machines) || !r.machines.length || r.machines.length > 4 || r.machines.some(k => typeof k !== 'string' || !ORDER.includes(k.toLowerCase())) || new Set(r.machines.map(k=>k.toUpperCase())).size !== r.machines.length) fail('invalid machines.');
      for (const k of ['input_tokens','output_tokens']) if (!Number.isSafeInteger(r[k]) || r[k] < 0) fail(`invalid ${k}.`);
      const clean = Object.fromEntries(REQUIRED.map(k => [k,r[k]]));
      clean.machines = r.machines.map(k => k.toUpperCase());
      if (['desktop_local','single_large'].includes(r.scenario) && (clean.machines.length !== 1 || clean.machines[0] !== 'DESKTOP')) fail('local baseline must identify DESKTOP.');
      if (['independent_pair','pipeline'].includes(r.scenario) && [...clean.machines].sort().join(',') !== 'DESKTOP,MSI') fail('Experiment A pair must identify DESKTOP and MSI.');
      clean.metrics = {};
      for (const k of METRICS) {
        const v = r.metrics?.[k] ?? null;
        if (v !== null && (!finite(v) || v > Number.MAX_SAFE_INTEGER)) fail(`invalid metric ${k}.`);
        if (r.measurement_status === 'NOT_MEASURED' && v !== null) fail('NOT_MEASURED cannot contain numeric metrics.');
        clean.metrics[k] = v;
      }
      for (const k of ['quality','network_notes']) {
        if (r[k] != null && (typeof r[k] !== 'string' || r[k].length > 2000)) fail(`invalid ${k}.`);
        clean[k] = r[k] || null;
      }
      clean.memory = [];
      if (r.memory != null && (!Array.isArray(r.memory) || r.memory.length > 4)) fail('memory must contain at most four node records.');
      const memoryIds = new Set();
      for (const m of r.memory || []) {
        if (!m || !clean.machines.includes(m.node) || memoryIds.has(m.node)) fail('invalid or duplicate memory node.');
        memoryIds.add(m.node);
        const row = {node:m.node};
        for (const k of ['weights_gib','kv_gib','runtime_gib','activations_gib','reserved_gib']) {
          const v = m[k] ?? null; if (v !== null && (!finite(v) || v > 1024)) fail(`invalid ${k}.`); row[k] = v;
        }
        clean.memory.push(row);
      }
      return clean;
    });
  }
  function comparisonKey(r) {
    if (['model_id','quantization','runtime','backend','workload_id','cache_policy'].some(k => /^(unknown|not measured|unverified)$/i.test(r[k]))) return `unmatched:${r.id}`;
    return JSON.stringify(['model_id','model_sha256','quantization','runtime','backend','context','concurrency',
      'workload_id','prompt_sha256','input_tokens','output_tokens','cache_policy','measurement_status'].map(k => r[k]));
  }
  return {GIB,ORDER,MODELS,BUDGETS,RESERVES,escape,cell,observations,allocation,schedule,parseEvidence,comparisonKey,SCENARIOS,METRICS};
});
