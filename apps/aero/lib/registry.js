'use strict';

const path = require('node:path');
const provider = require('./provider');
const { keyFor } = require('./keys');
const { readJson, writeJsonSync, nowIso } = require('./state');

function displayAddr(endpoint) {
  return String(endpoint || '').replace(/^https?:\/\//, '').replace(/\/v1\/?$/, '');
}

function localLabel(iso) {
  try {
    return new Date(iso).toLocaleString([], { hour12: false });
  } catch (err) {
    return iso;
  }
}

/**
 * Builds the model registry from read-only sources only:
 *   Control Center /api/nodes  — node identity, role, advertised state
 *   provider GET /v1/models    — actual served model ids (proof of an endpoint)
 *   data/capabilities.json     — cached result of a real tool-call probe
 * It never starts, stops, loads or unloads anything.
 */
/* R3: plain-language availability, one vocabulary for Quick Start, Workspace and Commons. */
function availabilityOf(m, life) {
  if (m.kind !== 'chat') return { availability: 'unverified', machine: 'unknown' };
  if (m.managed === 'external') {
    return { availability: m.state === 'RESIDENT' ? 'resident' : m.authRequired ? 'auth required' : 'endpoint unavailable', machine: m.state === 'RESIDENT' ? 'online' : 'unknown' };
  }
  if (life) {
    const machine = life.machine === 'ONLINE' ? 'online' : life.machine === 'OFFLINE' ? 'offline' : 'unknown';
    if (machine === 'offline') return { availability: 'endpoint unavailable', machine };
    if (life.engine === 'STOPPED') return { availability: 'model stopped', machine };
    if (life.engine === 'STARTING' || life.engine === 'LOADING') return { availability: 'loading', machine };
    if (life.engine === 'READY' && m.state === 'RESIDENT') return { availability: life.busy ? 'busy' : 'resident', machine };
    if (m.authRequired) return { availability: 'auth required', machine };
    if (m.state === 'RESIDENT') return { availability: 'resident', machine };
    return { availability: m.state === 'UNVERIFIED' ? 'unverified' : 'endpoint unavailable', machine };
  }
  if (m.state === 'RESIDENT') return { availability: 'resident', machine: 'online' };
  if (m.authRequired) return { availability: 'auth required', machine: 'online' };
  if (m.state === 'OFFLINE') return { availability: 'endpoint unavailable', machine: 'unknown' };
  return { availability: 'unverified', machine: 'unknown' };
}

function createRegistry({ config, dataDir, notify, fleet = null }) {
  const capFile = path.join(dataDir, 'capabilities.json');
  const observedFile = path.join(dataDir, 'registry-observed.json');
  const hours = Number(config.capabilityCacheHours) || 6;

  let snap = {
    hosts: [],
    models: [],
    meta: {
      observed: null,
      observedLabel: null,
      source: 'not probed',
      providers: [],
      controlCenter: { ok: false, error: 'not probed' },
      capabilities: {}
    }
  };
  let inFlight = null;
  const verifying = new Map();

  function modelById(id) {
    return snap.models.find((m) => m.id === id) || null;
  }

  async function fetchControlCenter() {
    const cc = config.controlCenter || {};
    if (!cc.url) return { ok: false, error: 'not configured', nodes: [] };
    try {
      const res = await fetch(`${String(cc.url).replace(/\/+$/, '')}/api/nodes`, {
        signal: AbortSignal.timeout(cc.timeoutMs || 4000)
      });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, nodes: [] };
      const json = await res.json();
      return { ok: true, error: null, nodes: Array.isArray(json.nodes) ? json.nodes : [] };
    } catch (err) {
      const code = (err && err.cause && (err.cause.code || err.cause.message)) || err.name || err.message;
      return { ok: false, error: err.name === 'TimeoutError' ? 'timed out' : String(code), nodes: [] };
    }
  }

  function cachedCapability(model) {
    const cache = readJson(capFile, {}) || {};
    const entry = cache[model.id];
    if (!entry || entry.wire !== model.wire) return { tools: 'unverified', note: 'native tool calls not probed yet' };
    const age = Date.now() - Date.parse(entry.observed || 0);
    if (!(age >= 0 && age < hours * 3600e3)) {
      return { tools: 'unverified', note: `last probe ${entry.observed} is stale`, observed: entry.observed };
    }
    return { tools: entry.tools, note: entry.note, observed: entry.observed, servedModel: entry.servedModel };
  }

  async function refresh() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const cc = await fetchControlCenter();
      /* R3: lifecycle facts from Control Center's REINS operations view (read-only). */
      const life = fleet ? await fleet.status().catch(() => null) : null;
      /* R3: commons.standaloneEndpoints (Freebuff's accepted Dell enrolment) is reused for ordinary
         conversation. One config entry, one probe path; it is NOT a REINS or Control Center enrolment. */
      const standalone = new Map();
      for (const e of ((config.commons || {}).standaloneEndpoints || [])) {
        if (!e || !e.id || e.enabled === false || !e.endpoint) continue;
        const apiKey = keyFor(e);
        const probe = await provider.probeEndpoint({ endpoint: e.endpoint, apiKey, timeoutMs: (config.controlCenter && config.controlCenter.timeoutMs) || 4000 });
        standalone.set(e.id, { e, probe });
      }
      const nodes = cc.nodes || [];
      const nodeById = new Map(nodes.map((n) => [n.id, n]));
      const observed = nowIso();

      const probes = await Promise.all(
        (config.providers || []).map(async (p) => {
          const apiKey = keyFor(p);
          const probe = await provider.probeEndpoint({
            endpoint: p.endpoint,
            apiKey,
            timeoutMs: (config.controlCenter && config.controlCenter.timeoutMs) || 4000
          });
          return { p, probe, apiKeyPresent: !!apiKey };
        })
      );

      const hosts = [];
      const models = [];
      const providerSummary = [];

      for (const { p, probe, apiKeyPresent } of probes) {
        const node = nodeById.get(p.host) || null;
        const hostNote = node
          ? `Control Center: ${node.state}${node.served_context ? ` · ${node.served_context} ctx` : ''}${node.chat_probe_ok ? ' · chat probe ok' : ''}`
          : 'Not present in Control Center /api/nodes';
        const host = {
          id: p.host,
          name: (node && node.display_name) || p.host,
          role: (node && node.role) || p.role || '—',
          addr: displayAddr(p.endpoint),
          note: hostNote
        };
        hosts.push(host);

        let hostState = 'UNVERIFIED';
        for (const pm of p.models || []) {
          let state;
          let stateNote;
          if (pm.transport && pm.transport.kind === 'cc-task') {
            /* R3b: reachable only through Control Center; resident = REINS reports this exact model loaded. */
            const rs = (node && node.reins) || {};
            const ids = [rs.current_model_id, rs.loaded_model, ...(rs.detected_model_ids || [])].filter(Boolean);
            const loaded = rs.engine_state === 'READY' && (ids.includes(pm.id) || ids.includes(pm.wire));
            state = loaded ? 'RESIDENT' : 'OFFLINE';
            stateNote = loaded
              ? `Loaded on ${p.host} (REINS ${rs.engine_state}, ${rs.current_model_id || rs.loaded_model}) · reached through Control Center /api/tasks · conversation only · observed ${localLabel(observed)}.`
              : `Not loaded on ${p.host} (REINS: ${rs.engine_state || 'no answer'}, loaded ${rs.current_model_id || rs.loaded_model || 'nothing'}). Aero does not switch models.`;
            const ccUrl = (config.controlCenter && config.controlCenter.url) || 'http://127.0.0.1:8787';
            models.push({
              id: pm.id, host: p.host, name: pm.name, detail: pm.detail || '', kind: 'chat', caps: ['chat'],
              ctx: Number(pm.ctx) || null, tools: 'unverified', toolsNote: 'Conversation only: Control Center /api/tasks has no tool interface (model_tools disabled).',
              state, stateNote, wire: pm.wire, maxTokens: Number(pm.maxOutputTokens) || null, authRequired: false,
              managed: life && life.nodes && life.nodes[p.host] ? 'reins' : 'direct', chatOnly: true,
              endpoint: ccUrl + '/api/tasks#' + p.host, transport: { ...pm.transport, ccUrl },
              evidence: { source: 'Control Center /api/nodes reins', observed, served: ids }
            });
            if (state === 'RESIDENT') hostState = 'RESIDENT';
            continue;
          }
          if (!probe.ok) {
            if (probe.authRequired) {
              state = 'UNVERIFIED';
              stateNote = `Endpoint requires an API key (${p.apiKeyEnv || 'bearer token'}${apiKeyPresent ? ', and the configured key was rejected' : ' is not set'}). No inference was attempted.`;
            } else {
              state = 'OFFLINE';
              stateNote = `Endpoint unreachable: ${probe.error}.`;
            }
          } else if (!probe.models.includes(pm.wire)) {
            state = 'OFFLINE';
            stateNote = `Endpoint answered but does not serve this model. Served: ${probe.models.length ? probe.models.join(', ') : '(none listed)'}.`;
          } else {
            state = 'RESIDENT';
            stateNote = `Served at ${displayAddr(p.endpoint)} · GET /v1/models observed ${localLabel(observed)}.`;
          }
          const cap = cachedCapability({ id: pm.id, wire: pm.wire });
          models.push({
            id: pm.id,
            host: p.host,
            name: pm.name,
            detail: pm.detail || '',
            kind: 'chat',
            caps: pm.caps || ['chat'],
            ctx: probe.ok ? probe.ctx : null,
            tools: cap.tools,
            toolsNote: cap.note,
            toolsObserved: cap.observed || null,
            state,
            stateNote,
            wire: pm.wire,
            /* per-endpoint reply budget when the provider enforces its own generation limit */
            maxTokens: Number(pm.maxOutputTokens) || null,
            authRequired: !probe.ok && !!probe.authRequired,
            managed: life && life.nodes && life.nodes[p.host] ? 'reins' : 'direct',
            endpoint: p.endpoint,
            apiKeyEnv: p.apiKeyEnv || null, apiKeyFile: p.apiKeyFile || null,
            evidence: {
              source: probe.ok ? 'GET /v1/models' : 'provider probe',
              observed,
              served: probe.ok ? probe.models : []
            }
          });
          if (state === 'RESIDENT') hostState = 'RESIDENT';
          else if (state === 'OFFLINE' && hostState !== 'RESIDENT') hostState = 'OFFLINE';
        }
        providerSummary.push({
          host: p.host,
          dot: hostState,
          note: `${hostState} · ${displayAddr(p.endpoint)}`
        });
      }

      for (const extra of config.extraModels || []) {
        if (!hosts.some((h) => h.id === extra.host)) continue;
        models.push({
          id: extra.id,
          host: extra.host,
          name: extra.name,
          detail: extra.detail || '',
          kind: extra.kind === 'media' ? 'media' : 'chat',
          caps: extra.caps || ['chat'],
          ctx: null,
          tools: 'unverified',
          toolsNote: 'media capability',
          state: extra.state || 'UNVERIFIED',
          stateNote: extra.stateNote || 'No endpoint characterised.',
          evidence: { source: 'static configuration', observed }
        });
      }

      for (const group of config.unverifiedHosts || []) {
        const enrolled = (group.models || []).filter((m) => standalone.has(m.id));
        if (!hosts.some((h) => h.id === group.host.id)) {
          const host = { ...group.host };
          if (enrolled.length) {
            const { e } = standalone.get(enrolled[0].id);
            host.role = 'STANDALONE · EXTERNALLY MANAGED';
            host.addr = displayAddr(e.endpoint);
            host.note = (e.detail || 'Externally managed endpoint') + ' · conversation only, no Start/Stop from Aero.';
          }
          hosts.push(host);
        }
        for (const m of group.models || []) {
          if (standalone.has(m.id)) {
            const { e, probe } = standalone.get(m.id);
            const served = probe.ok && probe.models.includes(e.wire);
            const state = served ? 'RESIDENT' : probe.authRequired ? 'UNVERIFIED' : 'OFFLINE';
            const cap = cachedCapability({ id: m.id, wire: e.wire });
            models.push({
              id: m.id, host: group.host.id, name: m.name,
              detail: `${displayAddr(e.endpoint)} · externally managed · conversation only`,
              kind: 'chat', caps: ['chat'],
              ctx: Number(e.ctx) || (probe.ok ? probe.ctx : null),
              tools: cap.tools === 'verified' ? cap.tools : 'unverified', toolsNote: 'Tool use is not independently qualified for this endpoint (conversation only).',
              state,
              stateNote: served
                ? `Served at ${displayAddr(e.endpoint)} · GET /v1/models observed ${localLabel(observed)} · externally managed, not REINS.`
                : probe.ok ? `Endpoint answered but does not serve ${e.wire}. Served: ${probe.models.join(', ') || '(none)'}.` : `Endpoint unreachable: ${probe.error}.`,
              wire: e.wire, maxTokens: Number(e.maxTokens) || null,
              endpoint: e.endpoint, apiKeyEnv: e.apiKeyEnv || null, apiKeyFile: e.apiKeyFile || null,
              authRequired: !probe.ok && !!probe.authRequired,
              managed: 'external', chatOnly: true,
              evidence: { source: probe.ok ? 'GET /v1/models (commons.standaloneEndpoints)' : 'provider probe', observed, served: probe.ok ? probe.models : [] }
            });
            continue;
          }
          models.push({
            id: m.id,
            host: group.host.id,
            name: m.name,
            detail: m.detail || '',
            kind: 'chat',
            caps: m.caps || ['chat'],
            ctx: null,
            tools: 'unverified',
            toolsNote: 'no usable endpoint',
            state: 'UNVERIFIED',
            stateNote: m.stateNote || group.host.note || 'No endpoint configured. Model files on disk are not an inference endpoint.',
            evidence: { source: 'static configuration', observed }
          });
        }
      }

      for (const m of models) Object.assign(m, availabilityOf(m, life && life.nodes ? life.nodes[m.host] : null));
      const capabilities = {};
      for (const m of models) {
        if (m.tools && m.tools !== 'unverified') {
          capabilities[m.id] = { tools: m.tools, note: m.toolsNote, observed: m.toolsObserved };
        }
      }

      snap = {
        hosts,
        models,
        meta: {
          observed,
          observedLabel: localLabel(observed),
          source: 'Control Center /api/nodes + provider GET /v1/models',
          providers: providerSummary,
          controlCenter: { ok: cc.ok, error: cc.error, url: (config.controlCenter || {}).url || null, nodes: nodes.length },
          lifecycle: life ? { ok: life.ok, at: life.at, error: life.error } : null,
          capabilities
        }
      };

      try {
        writeJsonSync(observedFile, snap);
      } catch (err) {
        /* observation snapshot is evidence, not state */
      }
      if (notify) notify(null);
      return snap;
    })();

    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  /**
   * A real capability probe. 'verified' means the endpoint returned a native
   * tool_calls turn for this exact wire model; anything else is reported as
   * unverified/unsupported and the runner falls back to structured JSON.
   */
  async function verifyTools(modelId, toolDefs = null) {
    const model = modelById(modelId);
    if (!model || model.kind !== 'chat') return 'unverified';
    if (model.chatOnly) return 'unverified';   // R3: conversation-only endpoint, no tool probe
    if ((model.apiKeyEnv || model.apiKeyFile) && !keyFor(model)) return 'unverified';

    /* Probe with the tools the agent will really use. A one-tool probe can pass while a provider
       silently drops tool_calls for a wider schema, which would label a run "native" that is not. */
    const defs = Array.isArray(toolDefs) && toolDefs.length ? toolDefs : null;
    const probeKey = defs ? defs.map((d) => d.function.name).sort().join(',') : 'harness_probe';

    const cache = readJson(capFile, {}) || {};
    const entry = cache[model.id];
    if (
      entry &&
      entry.wire === model.wire &&
      entry.probeTools === probeKey &&
      entry.tools &&
      entry.tools !== 'unverified' &&
      Date.now() - Date.parse(entry.observed || 0) < hours * 3600e3
    ) {
      return entry.tools;
    }
    if (verifying.has(model.id)) return verifying.get(model.id);

    const job = (async () => {
      let result;
      try {
        const res = await provider.chat({
          endpoint: model.endpoint,
          apiKey: keyFor(model),
          model: model.wire,
          messages: defs
            ? [
                { role: 'system', content: 'Capability probe. Follow the instruction exactly.' },
                { role: 'user', content: 'Write the file probe.txt containing ok, using one of the tools. Call exactly one tool and reply with nothing else.' }
              ]
            : [
                { role: 'system', content: 'Capability probe. Follow the instruction exactly.' },
                { role: 'user', content: 'Call the harness_probe tool exactly once with value "ok". Reply with nothing else.' }
              ],
          tools: defs || [
            {
              type: 'function',
              function: {
                name: 'harness_probe',
                description: 'Capability probe.',
                parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] }
              }
            }
          ],
          maxTokens: 256,
          temperature: 0,
          timeoutMs: 90000
        });
        const called = res.toolCalls.length > 0;
        result = {
          tools: called ? 'verified' : 'unsupported',
          note: called
            ? `native tool_calls returned by ${res.servedModel || model.wire}`
            : `no native tool_calls (finish_reason=${res.finishReason || 'none'})`,
          servedModel: res.servedModel || null,
          observed: nowIso(),
          wire: model.wire,
          probeTools: probeKey
        };
      } catch (err) {
        result = {
          tools: 'unverified',
          note: `probe failed: ${err.message}`.slice(0, 240),
          observed: nowIso(),
          wire: model.wire
        };
      }
      cache[model.id] = result;
      try {
        writeJsonSync(capFile, cache);
      } catch (err) {
        /* cache write is best effort */
      }
      const target = modelById(model.id);
      if (target) {
        target.tools = result.tools;
        target.toolsNote = result.note;
        target.toolsObserved = result.observed;
        snap.meta.capabilities[model.id] = { tools: result.tools, note: result.note, observed: result.observed };
      }
      if (notify) notify(null);
      return result.tools;
    })();

    verifying.set(model.id, job);
    try {
      return await job;
    } finally {
      verifying.delete(model.id);
    }
  }

  return {
    refresh,
    verifyTools,
    snapshot: () => snap,
    modelById
  };
}

module.exports = { createRegistry };
