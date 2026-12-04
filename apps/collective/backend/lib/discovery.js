'use strict';

/**
 * Active-model discovery for a stable identity whose serving assignment moves.
 *
 * Vale keeps one identity (`vale` / Vale) across the REINS Ascension profiles, but the engine
 * behind that identity serves a different wire model id — and sometimes a different context
 * capacity — on each profile. Editing the roster row after every switch would chase the wire id
 * and invite relabelling the agent, so the assignment is discovered instead, from what the
 * running engine already says about itself:
 *
 *   GET {endpoint}/models  -> data[].id (wire id), data[].meta.n_ctx (served context)
 *   GET {endpoint}/props   -> default_generation_settings.n_ctx (the same number, corroboration)
 *
 * The wire id is then resolved against the authorized profile catalog declared in `config.json`
 * (`ascensionProfiles`, copied from the ASCENSION-PROFILES-20261128 discovery contract). A wire
 * alias shared by more than one profile — `x1-local` is both `x1-8b` at 32768 and `x1-8b-8k` at
 * 8192 — is resolved by context, and never by guessing: if the endpoint's own numbers do not
 * single out exactly one row, the profile stays unidentified and the caller skips the turn.
 *
 * This module only reads. It never selects, starts, stops or switches a profile, never writes
 * `config.json`, and never calls REINS, Aero or Control Center model selection.
 */

const provider = require('./provider');

const DEFAULTS = { timeoutMs: 4000, refreshMs: 3000 };

/* The catalog lives beside the roster in config.json. A module-level reference lets a readiness
   probe answer without every caller threading the whole config through. */
let bootConfig = null;

function use(config) {
  if (config && typeof config === 'object' && Array.isArray(config.agents)) bootConfig = config;
  return bootConfig;
}

function catalogFor(agent, config = null) {
  if (!agent || !agent.discovery) return null;
  const cfg = config || bootConfig;
  const catalog = cfg && cfg.ascensionProfiles;
  const rows = catalog && Array.isArray(catalog.rows) ? catalog.rows : [];
  const usable = rows.filter((r) => r && r.profileId && r.wire);
  if (!usable.length) return null;
  return {
    catalogId: catalog.catalogId || 'ascension-profiles',
    source: catalog.source || null,
    rows: usable
  };
}

/** True when this agent's serving assignment is discovered rather than pinned in the roster. */
function enabledFor(agent, config = null) {
  return Boolean(catalogFor(agent, config));
}

function networkCode(err) {
  return String((err && err.cause && (err.cause.code || err.cause.message)) || err.name || err.message || 'unreachable');
}

function entryOf(m) {
  if (!m) return null;
  const id = m.id || m.name || m.model;
  if (!id) return null;
  const raw = Number((m.meta && m.meta.n_ctx) || m.context_length);
  return { id: String(id), ctx: Number.isFinite(raw) && raw > 0 ? raw : null };
}

/** Read the endpoint's own claim about which model it serves and at what context. */
async function readEngine({ endpoint, apiKey = null, timeoutMs = DEFAULTS.timeoutMs }) {
  const base = provider.endpointBase(endpoint);
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};

  let res;
  try {
    res = await fetch(`${base}/models`, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return { ok: false, models: [], props: null, error: `endpoint unreachable (${networkCode(err)})` };
  }
  const raw = await res.text().catch(() => '');
  if (!res.ok) return { ok: false, models: [], props: null, error: `GET /models returned HTTP ${res.status}` };
  const json = provider.parseJsonLenient(raw);
  const arr = json && Array.isArray(json.data) ? json.data : json && Array.isArray(json.models) ? json.models : null;
  if (!arr) return { ok: false, models: [], props: null, error: 'GET /models did not return a model list' };
  const models = arr.map(entryOf).filter(Boolean);
  if (!models.length) return { ok: false, models: [], props: null, error: 'GET /models lists no model' };

  /* /props carries the same n_ctx. It is corroboration, not a requirement: an endpoint that is not
     llama.cpp simply has no /props, and /models alone is then the evidence. llama.cpp answers /props
     at the API root rather than under /v1, so both roots are tried. */
  let props = null;
  for (const root of [...new Set([base, base.replace(/\/v\d+$/, '')])]) {
    if (props) break;
    try {
      const p = await fetch(`${root}/props`, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (!p.ok) continue;
      const pj = provider.parseJsonLenient(await p.text());
      const gen = (pj && pj.default_generation_settings) || {};
      const n = Number(gen.n_ctx);
      props = {
        nCtx: Number.isFinite(n) && n > 0 ? n : null,
        modelPath: pj && pj.model_path ? String(pj.model_path) : null,
        alias: pj && pj.model_alias ? String(pj.model_alias) : null,
        root
      };
    } catch (err) {
      /* try the next root */
    }
  }
  return { ok: true, models, props, error: null };
}

function publicRow(row) {
  return {
    profileId: String(row.profileId),
    displayName: row.displayName ? String(row.displayName) : String(row.profileId),
    wire: String(row.wire),
    context: Number(row.context) || null,
    maxTokens: Number(row.maxTokens) || null
  };
}

/**
 * Resolve one served wire id + context to exactly one authorized catalog row.
 * Anything short of exactly one row is a failure to identify, never a best guess.
 */
function resolveProfile({ catalog, models, props }) {
  const aliases = new Set(catalog.rows.map((r) => String(r.wire)));
  const servedIds = models.map((m) => m.id);
  const authorized = models.filter((m) => aliases.has(m.id));

  if (!authorized.length) {
    return {
      ok: false,
      wire: servedIds[0] || null,
      models: servedIds,
      error: `serves ${servedIds.join(', ')}; none of those is an authorized Ascension profile alias`
    };
  }

  const ids = [...new Set(authorized.map((m) => m.id))];
  if (ids.length > 1) {
    return {
      ok: false,
      ambiguous: true,
      models: servedIds,
      error: `serves ${ids.length} authorized profile aliases (${ids.join(', ')}); the active one cannot be identified`
    };
  }

  const wire = ids[0];
  const entry = authorized.find((m) => m.id === wire);
  const fromModels = entry ? entry.ctx : null;
  const fromProps = props && props.nCtx ? props.nCtx : null;

  if (fromModels && fromProps && Number(fromModels) !== Number(fromProps)) {
    return {
      ok: false,
      wire,
      ambiguous: true,
      models: servedIds,
      error: `context disagrees on ${wire}: /models says ${fromModels}, /props says ${fromProps}`
    };
  }

  const ctx = fromModels || fromProps || null;
  const rows = catalog.rows.filter((r) => String(r.wire) === wire);

  if (!ctx) {
    if (rows.length === 1) {
      const row = rows[0];
      return {
        ok: true,
        wire,
        context: Number(row.context) || null,
        ctxSource: 'catalog',
        profile: publicRow(row),
        note: `${wire} reported no context; the catalog value for ${row.profileId} was used`
      };
    }
    return {
      ok: false,
      wire,
      ambiguous: true,
      models: servedIds,
      candidates: rows.map(publicRow),
      error: `${rows.length} profiles serve ${wire} and the endpoint reported no context to tell them apart`
    };
  }

  const exact = rows.filter((r) => Number(r.context) === Number(ctx));
  if (exact.length === 1) {
    return {
      ok: true,
      wire,
      context: Number(ctx),
      ctxSource: fromModels ? 'models' : 'props',
      profile: publicRow(exact[0]),
      note: null
    };
  }
  if (!exact.length) {
    return {
      ok: false,
      wire,
      ambiguous: true,
      models: servedIds,
      candidates: rows.map(publicRow),
      error: `${wire} reports context ${ctx}, which no catalog row declares (${rows.map((r) => `${r.profileId}:${r.context}`).join(', ')})`
    };
  }
  return {
    ok: false,
    wire,
    ambiguous: true,
    models: servedIds,
    candidates: exact.map(publicRow),
    error: `${wire} at context ${ctx} matches ${exact.length} catalog rows (${exact.map((r) => r.profileId).join(', ')})`
  };
}

function assignmentOf(agent) {
  return {
    model: agent.model || null,
    wire: agent.wire || null,
    profileId: agent.profileId || null,
    contextLimit: Number(agent.contextLimit) || null,
    maxTokens: Number(agent.maxTokens) || null
  };
}

/**
 * Write the discovered assignment onto the in-memory roster row. Identity fields (id, name, role,
 * instructions, tools, authority) are untouched; only the assignable serving fields move, and only
 * here — `config.json` keeps the pin it shipped with.
 */
function apply(agent, resolved) {
  const before = assignmentOf(agent);
  const context = Number(resolved.context) || Number(resolved.profile && resolved.profile.context) || null;
  const active = {
    agent: agent.id,
    profileId: resolved.profile ? resolved.profile.profileId : null,
    displayName: resolved.profile ? resolved.profile.displayName : null,
    wire: resolved.wire,
    context,
    contextLimit: context || before.contextLimit,
    catalogId: resolved.catalogId || null,
    ctxSource: resolved.ctxSource || null,
    checkedAt: resolved.checkedAt || null,
    changed: false
  };

  /* A profile may declare its own reply reserve: Rapid needs more than 600 because its draft is
     spent in reasoning_content before the answer. The roster row's value is the baseline, kept on
     the row so a profile that declares nothing gets it back instead of ratcheting upward. */
  const baseline = Number(agent.maxTokensDefault) || Number(agent.maxTokens) || null;
  if (baseline) agent.maxTokensDefault = baseline;
  const profileMax = Number(resolved.profile && resolved.profile.maxTokens) || null;
  const maxTokens = profileMax || baseline;
  active.maxTokens = maxTokens;
  active.outputSource = profileMax ? 'profile' : baseline ? 'roster' : null;

  active.changed =
    before.model !== active.wire ||
    before.profileId !== active.profileId ||
    before.contextLimit !== active.contextLimit ||
    before.maxTokens !== active.maxTokens;

  agent.model = active.wire;
  agent.wire = active.wire;
  if (active.profileId) agent.profileId = active.profileId;
  if (active.contextLimit) agent.contextLimit = active.contextLimit;
  if (maxTokens) agent.maxTokens = maxTokens;
  agent.activeProfile = active;
  return active;
}

/* A success is cached for refreshMs so one turn does not probe twice (readiness probe, then the
   request). A failure is never cached: the next call must see a profile switch or a recovery. */
const cache = new Map();

function resetCache() {
  cache.clear();
}

/**
 * Discover the agent's active profile and put it on the roster row.
 * Returns `{ enabled: false }` for an agent whose assignment is pinned, so callers keep their
 * existing behavior exactly.
 */
async function refresh({
  config = null,
  agent = null,
  apiKey = null,
  force = false,
  timeoutMs = DEFAULTS.timeoutMs,
  now = Date.now()
} = {}) {
  if (config) use(config);
  const catalog = catalogFor(agent);
  if (!catalog) return { enabled: false, ok: true };
  if (!agent.endpoint) {
    return {
      enabled: true,
      ok: false,
      agent: agent.id,
      error: 'active profile not identified: no inference endpoint is registered'
    };
  }

  const ttl = Math.max(0, Number((agent.discovery && agent.discovery.refreshMs) || DEFAULTS.refreshMs));
  const cached = cache.get(agent.id);
  if (!force && cached && now - cached.at <= ttl) {
    const active = apply(agent, { ...cached.result, catalogId: catalog.catalogId });
    return { ...cached.result, active, enabled: true };
  }

  const engine = await readEngine({ endpoint: agent.endpoint, apiKey, timeoutMs });
  const checkedAt = new Date(now).toISOString();
  if (!engine.ok) {
    return {
      enabled: true,
      ok: false,
      agent: agent.id,
      endpoint: agent.endpoint,
      error: `active profile not identified: ${engine.error}`,
      models: [],
      checkedAt,
      catalogId: catalog.catalogId
    };
  }

  const resolved = resolveProfile({ catalog, models: engine.models, props: engine.props });
  if (!resolved.ok) {
    return {
      enabled: true,
      ok: false,
      agent: agent.id,
      endpoint: agent.endpoint,
      error: `active profile not identified: ${resolved.error}`,
      wire: resolved.wire || null,
      models: resolved.models || engine.models.map((m) => m.id),
      candidates: resolved.candidates || null,
      ambiguous: Boolean(resolved.ambiguous),
      checkedAt,
      catalogId: catalog.catalogId
    };
  }

  const result = {
    enabled: true,
    ok: true,
    agent: agent.id,
    endpoint: agent.endpoint,
    wire: resolved.wire,
    context: resolved.context,
    ctxSource: resolved.ctxSource,
    profile: resolved.profile,
    models: engine.models.map((m) => m.id),
    catalogId: catalog.catalogId,
    checkedAt,
    note: resolved.note || null,
    enginePath: engine.props ? engine.props.modelPath : null
  };
  cache.set(agent.id, { at: now, result });
  result.active = apply(agent, result);
  result.maxTokens = result.active.maxTokens;
  return result;
}

module.exports = {
  DEFAULTS,
  use,
  enabledFor,
  catalogFor,
  readEngine,
  resolveProfile,
  assignmentOf,
  apply,
  refresh,
  resetCache
};
