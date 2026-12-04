/* AI NATION LABS — FutureModuleFacade (R0 final).
 *
 * A presentation seam, nothing more. Pages read a module through six read-only questions —
 * identity, health, capabilities, jobs, evidence, artifacts — plus `scene`, the page-specific
 * view data, from one of two sources:
 *
 *   MODULE API (default)  live adapters in labs-live-adapters.js, which read the module through the
 *                         Control Center same-origin bridge only (labs-bridge.js → /api/labs/r0/...).
 *   FIXTURE               local recorded/authored fixtures — demonstration and replay only, selected
 *                         explicitly (?source=fixture, or a module set to 'fixture' in labs-adapters.js).
 *
 * A module in MODULE API mode that cannot be read resolves to NOT CONNECTED / UNAVAILABLE and shows no
 * data. It NEVER falls back to fixture data. This is NOT the Provider SDK: no generic RPC, no command
 * channel, no shell, no lifecycle (start / stop / install), and no network code in this file.
 */
(function (root) {
  'use strict';

  const READ_KINDS = Object.freeze(['identity', 'health', 'capabilities', 'jobs', 'evidence', 'artifacts', 'scene']);

  /* Truth contract: these words claim a present, connected reality. A fixture may only show them
   * when the fixture itself marks the value as simulated; otherwise they are refused. */
  const CLAIMS_REALITY = Object.freeze(['LIVE', 'CONNECTED', 'RUNNING', 'ONLINE', 'HEALTHY', 'SERVING']);

  /* Current module identities (R0.3 accepted candidates). Shown in both data sources; never the older builds. */
  const MODULE_IDENTITY = Object.freeze({
    'nation-scout': Object.freeze({ version: '0.2.0', sha: '9b94bb2', persistence: 'DURABLE', note: 'R0.2 theHarvester passive ct crtsh seam; provider defaults to PREPARED; real execution requires explicit operator configuration' }),
    'model-forge': Object.freeze({ version: '0.2.0', sha: 'e677e47f', persistence: 'DURABLE', note: 'R0.1 ONE bounded pinned real worker op (gguf_inspect_dryrun_q4km) + deterministic fixture worker; no GPU, no Homebrew' }),
    're-lab': Object.freeze({ version: null, sha: '8bec2dd', persistence: 'DURABLE', dynamic: 'DISABLED_R0', note: 'TIER 0 static capabilities only; DYNAMIC DISABLED_R0' }),
    'war-room': Object.freeze({ version: null, sha: 'faccaca', persistence: 'EPHEMERAL_R0', note: 'games live in module memory; a module restart clears them' })
  });
  function identityLine(id) {
    const m = MODULE_IDENTITY[id];
    if (!m) return '';
    return [m.version ? m.version : null, m.sha, m.persistence, m.dynamic ? 'DYNAMIC ' + m.dynamic : null].filter(Boolean).join(' · ');
  }

  /* Integration seams — documentation as data: the same-origin bridge routes each page reads. */
  const SEAMS = Object.freeze({
    'nation-scout': {
      adapter: 'NationScoutBridgeAdapter', transport: 'Control Center same-origin bridge /api/labs/r0/scout',
      map: { identity: 'MODULE_IDENTITY (current build)', health: 'GET /api/labs/r0/scout/health', capabilities: 'GET /api/labs/r0/scout/capabilities',
        jobs: 'GET /api/labs/r0/scout/investigations', evidence: 'GET /api/labs/r0/scout/investigations/{id}/evidence',
        artifacts: 'GET /api/labs/r0/scout/investigations/{id}/report', scene: 'GET /api/labs/r0/scout/investigations/{id} + /graph' }
    },
    'war-room': {
      adapter: 'WarRoomBridgeAdapter', transport: 'Control Center same-origin bridge /api/labs/r0/war-room',
      map: { identity: 'MODULE_IDENTITY (current build)', health: 'GET /api/labs/r0/war-room/health', capabilities: 'module manifest',
        jobs: 'GET /api/labs/r0/war-room/games/{id}', evidence: '— (n/a)', artifacts: 'GET /api/labs/r0/war-room/games/{id}/gm/after-action (GM seat only)',
        scene: 'actor seat: GET /games/{id}/actors/{WEST|EAST|MERIDIANA}/view (server-filtered) · GM seat: GET /games/{id}/gm/view + /gm/timeline + /state' }
    },
    'model-forge': {
      adapter: 'ModelForgeBridgeAdapter', transport: 'Control Center same-origin bridge /api/labs/r0/forge',
      map: { identity: 'MODULE_IDENTITY (current build)', health: 'GET /api/labs/r0/forge/health', capabilities: 'GET /api/labs/r0/forge/capabilities',
        jobs: 'GET /api/labs/r0/forge/jobs · /jobs/{id}', evidence: 'GET /api/labs/r0/forge/jobs/{id}/evaluation', artifacts: 'GET /api/labs/r0/forge/jobs/{id}/artifacts + /provenance · /models/{id}/manifest',
        scene: 'GET /api/labs/r0/forge/projects/{id} + /recipes/{id} + /datasets/{id} + /approvals' }
    },
    're-lab': {
      adapter: 'RELabBridgeAdapter', transport: 'Control Center same-origin bridge /api/labs/r0/re-lab',
      map: { identity: 'MODULE_IDENTITY (current build)', health: 'GET /api/labs/r0/re-lab/health', capabilities: 'GET /api/labs/r0/re-lab/capabilities',
        jobs: 'GET /api/labs/r0/re-lab/investigations/{id}', evidence: 'GET /api/labs/r0/re-lab/investigations/{id}/evidence', artifacts: 'GET /reconstructions/{id} · GET /comparisons/{id}',
        scene: 'GET /api/labs/r0/re-lab/targets/{id} + /investigations/{id}/unknowns (no call-graph route: graph renders UNAVAILABLE)' }
    }
  });

  const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; };
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  /* Display state for anything a module reports about itself. */
  function displayState(raw) {
    const r = typeof raw === 'string' ? { state: raw } : (raw || {});
    const code = String(r.state || 'UNKNOWN').toUpperCase();
    if (CLAIMS_REALITY.includes(code)) {
      if (r.simulated === true) return { code, word: 'SIMULATED · ' + code, simulated: true, refused: false };
      return { code: 'UNKNOWN', word: 'UNKNOWN', simulated: false, refused: true, note: `fixture claimed ${code} without simulated:true` };
    }
    return { code, word: r.word || code.replace(/_/g, ' '), simulated: !!r.simulated, refused: false };
  }

  function validateFixture(f) {
    const errs = [];
    if (!f || typeof f !== 'object') return ['fixture missing'];
    if (f.schema !== 'ain-labs-fixture/1') errs.push('schema must be ain-labs-fixture/1');
    if (f.data_class !== 'FIXTURE') errs.push('data_class must be FIXTURE');
    if (!f.provenance || !f.provenance.kind || !f.provenance.label) errs.push('provenance.kind and provenance.label required');
    if (!f.identity || !f.identity.id) errs.push('identity.id required');
    for (const k of READ_KINDS) if (!(k in f)) errs.push('missing ' + k);
    return errs;
  }

  /* The only adapter in R0. Synchronous, read-only, returns deep-frozen copies. */
  function FixtureAdapter(fixture) {
    const errs = validateFixture(fixture);
    if (errs.length) throw new Error('invalid fixture: ' + errs.join('; '));
    const data = deepFreeze(clone(fixture));
    return Object.freeze({
      kind: 'fixture',
      truth: Object.freeze({ data_class: 'FIXTURE', label: 'PREVIEW DATA', provenance: data.provenance }),
      read(kind) {
        if (!READ_KINDS.includes(kind)) throw new Error('not a readable kind: ' + kind);
        return data[kind];
      }
    });
  }

  function FutureModuleFacade(adapter) {
    if (!adapter || typeof adapter.read !== 'function') throw new Error('adapter required');
    const id = adapter.read('identity').id;
    return Object.freeze({
      id,
      adapterKind: adapter.kind,
      truth: () => adapter.truth,
      identity: () => adapter.read('identity'),
      health: () => { const h = adapter.read('health'); return Object.assign({}, h, { display: displayState(h) }); },
      capabilities: () => adapter.read('capabilities'),
      jobs: () => adapter.read('jobs'),
      evidence: () => adapter.read('evidence'),
      artifacts: () => adapter.read('artifacts'),
      scene: () => adapter.read('scene'),
      seam: () => SEAMS[id] || null
    });
  }
  FutureModuleFacade.fromFixture = function (id) {
    const all = root.AINationLabsFixtures || {};
    if (!all[id]) throw new Error('no fixture loaded for ' + id);
    return FutureModuleFacade(FixtureAdapter(all[id]));
  };
  FutureModuleFacade.READ_KINDS = READ_KINDS;
  FutureModuleFacade.CLAIMS_REALITY = CLAIMS_REALITY;
  FutureModuleFacade.SEAMS = SEAMS;
  FutureModuleFacade.MODULE_IDENTITY = MODULE_IDENTITY;
  FutureModuleFacade.identityLine = identityLine;
  FutureModuleFacade.displayState = displayState;
  FutureModuleFacade.validateFixture = validateFixture;
  FutureModuleFacade.FixtureAdapter = FixtureAdapter;

  /* ---------------- data source ----------------
   * Default: MODULE API ('api'). FIXTURE ('fixture') only when chosen explicitly — ?source=fixture for this
   * view (the page's source switch sets it), or a module set to 'fixture' in labs-adapters.js. ?adapter= is
   * accepted as an alias. Nothing else (no storage, no inference) changes the source. */
  const ADAPTER_KINDS = Object.freeze(['fixture', 'api']);
  const apiFactories = {};
  /* A live adapter factory returns { kind: 'api', truth: { data_class: 'LIVE', label, provenance },
   * load(): Promise<void> (rejects with a { state, message, detail } error), read(kind), actions }. */
  function registerApiAdapter(moduleId, factory) {
    if (typeof factory !== 'function') throw new Error('factory required');
    apiFactories[moduleId] = factory;
  }
  function urlSource() {
    try {
      const q = new URLSearchParams(root.location ? root.location.search : '');
      const v = q.get('source') || q.get('adapter');
      return v ? (v === 'module' ? 'api' : v) : null;
    } catch (e) { return null; }
  }
  function adapterConfig(moduleId) {
    const cfg = (root.AINationLabsAdapterConfig || {})[moduleId];
    let adapter = typeof cfg === 'string' ? cfg : (cfg && cfg.adapter) || 'api';
    let source = 'default (MODULE API)';
    if (cfg) source = 'labs-adapters.js';
    const q = urlSource();
    if (q && ADAPTER_KINDS.includes(q)) { adapter = q; source = '?source= (this view only)'; }
    if (!ADAPTER_KINDS.includes(adapter)) return { adapter: String(adapter), source, invalid: true };
    return { adapter, source, explicit: adapter === 'fixture' };
  }
  /* Resolve a module to { status: FIXTURE | LIVE | NOT_CONNECTED, facade, adapter, config, reason }. */
  function forModule(moduleId) {
    const config = adapterConfig(moduleId);
    const base = { moduleId, config, seam: SEAMS[moduleId] || null };
    if (config.invalid) return Object.assign(base, { status: 'NOT_CONNECTED', state: 'INCOMPATIBLE', facade: null, reason: `Unknown data source "${config.adapter}" selected for ${moduleId}.` });
    if (config.adapter === 'api') {
      const f = apiFactories[moduleId];
      if (!f) return Object.assign(base, { status: 'NOT_CONNECTED', state: 'NOT_INSTALLED', facade: null, reason: `MODULE API is selected for ${moduleId}, but its bridge adapter is not loaded on this page.` });
      let a;
      try { a = f(); } catch (e) { return Object.assign(base, { status: 'NOT_CONNECTED', state: 'INCOMPATIBLE', facade: null, reason: 'Module adapter could not start: ' + e.message }); }
      if (!a || a.kind !== 'api' || !a.truth || a.truth.data_class !== 'LIVE') return Object.assign(base, { status: 'NOT_CONNECTED', state: 'INCOMPATIBLE', facade: null, reason: 'Module adapter did not declare module data; refusing to show it as module data.' });
      return Object.assign(base, { status: 'LIVE', adapter: a, facade: FutureModuleFacade(a) });
    }
    const all = root.AINationLabsFixtures || {};
    if (!all[moduleId]) return Object.assign(base, { status: 'NOT_CONNECTED', state: 'NOT_INSTALLED', facade: null, reason: 'No fixture loaded for ' + moduleId + '.' });
    const a = FixtureAdapter(all[moduleId]);
    return Object.assign(base, { status: 'FIXTURE', adapter: a, facade: FutureModuleFacade(a) });
  }
  FutureModuleFacade.ADAPTER_KINDS = ADAPTER_KINDS;
  FutureModuleFacade.registerApiAdapter = registerApiAdapter;
  FutureModuleFacade.adapterConfig = adapterConfig;
  FutureModuleFacade.forModule = forModule;

  root.FutureModuleFacade = Object.freeze(FutureModuleFacade);
})(typeof window !== 'undefined' ? window : globalThis);
