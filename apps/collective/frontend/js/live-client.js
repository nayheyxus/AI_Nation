/* AI NATION · Collective — live client for Freebuff's backends (1.7.0-collective-r2 contract).
 * One client per backend: COLLECTIVE_LIVE.at(8826) talks only to /b/8826/api/link, which serve.js passes
 * to 127.0.0.1:8826; COLLECTIVE_LIVE.at(8827) only to /b/8827/api/link (R3). A client cannot address
 * any other backend, so an action is always sent to the backend that owns the room it came from.
 * Endpoints and payloads are exactly those in HANDOFFS\COLLECTIVE-R2-BACKEND\README.md. There is no
 * fallback data: a failed call throws, and the interface says the backend did not answer. */
(function () {
  'use strict';
  class ApiError extends Error { constructor(status, body) { super((body && body.error) || `HTTP ${status}`); this.status = status; this.body = body; } }
  function make(port) {
  const BASE = `/b/${Number(port)}/api/link`;
  async function call(method, path, body) {
    const r = await fetch(BASE + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
    const text = await r.text(); let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = { error: text.slice(0, 300) }; }
    if (!r.ok && r.status !== 202) throw new ApiError(r.status, data);
    return { status: r.status, data };
  }
  const get = async (p) => (await call('GET', p)).data;
  return {
    kind: 'live', port: Number(port), base: BASE, ApiError,
    health: () => get('/health'),
    capabilities: () => get('/capabilities'),
    agents: () => get('/agents'),
    fleet: () => get('/fleet'),
    adapters: () => get('/adapters'),
    activity: (limit) => get('/activity?limit=' + (limit || 2000)),
    approvals: (q) => get('/approvals' + (q ? '?' + new URLSearchParams(q) : '')),
    conversations: () => get('/conversations'),
    conversation: (id) => get('/conversations/' + encodeURIComponent(id)),
    collaboration: (id) => get('/conversations/' + encodeURIComponent(id) + '/collaborate'),
    artifactUrl: (id) => BASE + '/artifacts/' + encodeURIComponent(id),
    async artifactText(id) { const r = await fetch(BASE + '/artifacts/' + encodeURIComponent(id), { cache: 'no-store' }); if (!r.ok) throw new ApiError(r.status, null); return { text: await r.text(), sha256: r.headers.get('x-artifact-sha256'), type: r.headers.get('content-type') }; },
    /* operator actions — each is one documented request; nothing is retried automatically */
    createConversation: (body) => call('POST', '/conversations', body),
    sendMessage: (id, body) => call('POST', '/conversations/' + encodeURIComponent(id) + '/messages', body),
    turn: (id, agent) => call('POST', '/conversations/' + encodeURIComponent(id) + '/turns', { agent }),
    cancelTurn: (id) => call('POST', '/conversations/' + encodeURIComponent(id) + '/turns/cancel'),
    collaborate: (id, body) => call('POST', '/conversations/' + encodeURIComponent(id) + '/collaborate', body),
    collabAction: (id, action) => call('POST', '/conversations/' + encodeURIComponent(id) + '/collaborate/' + action),
    decide: (approvalId, decision, note) => call('POST', '/approvals/' + encodeURIComponent(approvalId), { decision, note: note || '', grantWrites: false }),
    close: (id) => call('POST', '/conversations/' + encodeURIComponent(id) + '/close'),
  };
  }
  const cache = {};
  window.COLLECTIVE_LIVE = { ApiError, at: (port) => (cache[port] = cache[port] || make(port)) };
})();
