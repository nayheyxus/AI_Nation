'use strict';
/**
 * AERO NATIVE R3 · fleet lifecycle client.
 *
 * Aero has NO lifecycle mechanism of its own. Every observation and every action goes to the
 * Control Center's existing, authorised REINS operations API, which holds the REINS credential,
 * refuses anything REINS does not positively own, and verifies outcomes by re-probing:
 *   GET  /api/reins-ops                                  per-node machine / REINS / engine / ownership / controls
 *   GET  /api/nodes/{node}/reins/model-selection         approved profiles + transition phase
 *   POST /api/reins-ops/nodes/{node}/engine/{action}     start | stop | switch(model_id)  -> 202 + operation id
 *   GET  /api/reins-ops/operations/{id}                  operation progress and verification checks
 * Aero never signals a process, never talks to REINS directly and never stores a credential.
 */
const ACTIONS = new Set(['start', 'stop', 'switch']);
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'REFUSED', 'UNVERIFIED', 'ERROR', 'TIMED_OUT', 'COMPLETE', 'COMPLETED']);

function createFleet({ config }) {
  const cc = String((config.controlCenter || {}).url || 'http://127.0.0.1:8787').replace(/\/+$/, '');
  const fleetCfg = config.fleet || {};
  const cacheMs = Number(fleetCfg.cacheMs) || 8000;
  let cache = null;
  let inFlight = null;

  async function call(path, { method = 'GET', body = null, timeoutMs = 20000 } = {}) {
    try {
      const res = await fetch(cc + path, {
        method,
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs)
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (e) { json = { detail: text.slice(0, 300) }; }
      return { ok: res.ok, status: res.status, body: json };
    } catch (err) {
      return { ok: false, status: 0, body: { detail: err.name === 'TimeoutError' ? 'Control Center timed out' : String(err.message || err) } };
    }
  }

  function summarise(n) {
    const eng = n.engine || {};
    const reins = n.reins || {};
    const own = n.ownership || {};
    const ctl = n.controls || {};
    const pick = (k) => (ctl[k] ? { allowed: !!ctl[k].allowed, reason: ctl[k].reason || null } : { allowed: false, reason: 'not offered' });
    return {
      node: n.node,
      management: 'REINS',
      machine: (n.machine || {}).state || 'UNKNOWN',
      reins: reins.state || 'UNKNOWN',
      reinsDetail: reins.detail || null,
      engine: eng.state || 'UNKNOWN',
      busy: eng.busy === true,
      busyReason: eng.busy_reason || null,
      pid: eng.pid || null,
      loadedModel: eng.loaded_model || null,
      loadedModelDisplay: eng.loaded_model_display || null,
      defaultModel: eng.configured_default_model || null,
      servedIds: eng.detected_model_ids || [],
      endpoint: eng.endpoint || null,
      ownership: own.ownership || 'UNKNOWN',
      ownershipReason: own.reason || null,
      busyOperation: ctl.busy_operation || null,
      controls: { start: pick('start'), stop: pick('stop'), switch: pick('switch') },
      stateSince: eng.state_since || null
    };
  }

  async function status({ force = false } = {}) {
    if (!force && cache && Date.now() - cache.t < cacheMs) return cache.v;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const r = await call('/api/reins-ops' + (force ? '?force=true' : ''), { timeoutMs: 30000 });
      const v = { ok: r.ok, at: new Date().toISOString(), error: r.ok ? null : `Control Center: ${(r.body && r.body.detail) || 'HTTP ' + r.status}`, nodes: {}, direct: {} };
      if (r.ok && r.body) {
        for (const n of r.body.nodes || []) v.nodes[n.node] = summarise(n);
        for (const d of r.body.direct_nodes || []) {
          v.direct[d.node] = { node: d.node, management: d.management || 'DIRECT', presentation: d.presentation || null, reason: d.reason || null };
        }
      }
      cache = { t: Date.now(), v };
      return v;
    })();
    try { return await inFlight; } finally { inFlight = null; }
  }

  async function profiles(node) {
    const r = await call(`/api/nodes/${encodeURIComponent(node)}/reins/model-selection`);
    if (!r.ok) return { ok: false, error: (r.body && r.body.detail) || `HTTP ${r.status}`, profiles: [] };
    const b = r.body || {};
    return {
      ok: true,
      supported: !!b.supported,
      selected: (b.selected_profile || {}).profile_id || null,
      transition: (b.transition || {}).phase || null,
      profiles: (b.profiles || []).map((p) => ({
        id: p.profile_id, name: p.display_name, context: p.context, selectable: !!p.selectable,
        current: !!p.current, qualification: p.qualification_state || null, reason: p.reason || null
      }))
    };
  }

  async function request(node, action, modelId) {
    if (!ACTIONS.has(action)) return { ok: false, status: 400, body: { detail: `Aero does not offer ${action}.` } };
    const body = action === 'switch' ? { model_id: modelId } : null;
    const r = await call(`/api/reins-ops/nodes/${encodeURIComponent(node)}/engine/${action}`, { method: 'POST', body, timeoutMs: 30000 });
    cache = null;
    return r;
  }

  async function operation(id) {
    return call(`/api/reins-ops/operations/${encodeURIComponent(id)}`);
  }

  const isTerminal = (op) => !!op && (TERMINAL.has(String(op.state || '').toUpperCase()) || op.finished_at || op.completed_at);

  return { status, profiles, request, operation, isTerminal, invalidate: () => { cache = null; } };
}

module.exports = { createFleet, ACTIONS };
