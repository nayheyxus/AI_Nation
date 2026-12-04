'use strict';
/* AI NATION Aero — Native R4 (Collective) · Agent Link bridge.
 *
 * Agent Link is Freebuff's service (AERO-AGENT-LINK-R0 on 8820, AERO-AGENT-LINK-R1 fleet on 8821). This harness
 * does not reimplement it: it serves Claude's Agent Link GUI (app/agent-link/) on its own loopback origin and
 * passes /agent-link-svc/<id>/api/link/* through, unchanged, to the configured service. No CORS, no state,
 * no logic of its own: conversations, turns, approvals, tools and artifacts stay in the service.
 *
 *   GET  /api/agent-link/services                → which configured services answer, and what they support
 *   ANY  /agent-link-svc/<id>/api/link/<rest>    → <service url>/api/link/<rest>
 *   GET  /agent-link/[index.html|css|js|assets]  → the GUI
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const DEFAULT_SERVICES = [
  { id: 'fleet', label: 'Fleet room', detail: 'Agent Link R1 · six local machines', url: 'http://127.0.0.1:8821' },
  { id: 'pair', label: 'Atlas + Grok', detail: 'Agent Link R0 · accepted pair', url: 'http://127.0.0.1:8820' }
];
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };

function createAgentLinkBridge({ root, config }) {
  const GUI = path.join(root, 'agent-link');
  const services = ((config.agentLink && config.agentLink.services) || DEFAULT_SERVICES).map((s) => {
    const u = new URL(s.url);
    if (!LOOPBACK.has(u.hostname)) throw new Error(`agentLink service ${s.id} is not loopback: ${s.url}`);
    return Object.assign({}, s, { u });
  });
  const byId = new Map(services.map((s) => [s.id, s]));

  function getJson(s, p, timeoutMs) {
    return new Promise((resolve) => {
      const req = http.get({ host: s.u.hostname, port: s.u.port || 80, path: p, timeout: timeoutMs || 2500 }, (r) => {
        let b = ''; r.setEncoding('utf8'); r.on('data', (d) => { if (b.length < 200000) b += d; });
        r.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* not json */ } resolve({ status: r.statusCode, body: j }); });
      });
      req.on('timeout', () => req.destroy(new Error('timed out')));
      req.on('error', (e) => resolve({ status: 0, error: e.code || e.message }));
    });
  }

  async function describe(s) {
    const h = await getJson(s, '/api/link/health');
    if (h.status !== 200) return { id: s.id, label: s.label, detail: s.detail, url: s.url, experimental: s.experimental === true, doctrine: s.doctrine === true, ok: false, reason: h.error ? `not answering (${h.error})` : `HTTP ${h.status}` };
    const [fleet, agents] = await Promise.all([getJson(s, '/api/link/fleet'), getJson(s, '/api/link/agents')]);
    const ag = ((agents.body && agents.body.agents) || []).filter((a) => a.kind === 'agent');
    return {
      id: s.id, label: s.label, detail: s.detail, url: s.url, ok: true, pid: h.body && h.body.pid, experimental: s.experimental === true, doctrine: s.doctrine === true,
      agents: ag.length,
      ready: fleet.status === 200 && fleet.body && Array.isArray(fleet.body.fleet) ? fleet.body.fleet.filter((f) => f.readiness === 'ready').length : ag.filter((a) => a.available !== false).length,
      fleet: fleet.status === 200,                 // R1 roster contract (machine, available, /fleet)
      collaborate: fleet.status === 200            // R1 collaborative mode ships with the fleet contract
    };
  }

  function proxy(req, res, s, rest) {
    const headers = { accept: req.headers.accept || '*/*' };
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];
    const up = http.request({ host: s.u.hostname, port: s.u.port || 80, method: req.method, path: rest, headers }, (r) => {
      const out = {};
      ['content-type', 'content-length', 'cache-control', 'x-artifact-sha256', 'content-disposition'].forEach((h) => { if (r.headers[h]) out[h] = r.headers[h]; });
      res.writeHead(r.statusCode, out);
      r.pipe(res);
    });
    up.on('error', (e) => {
      if (res.headersSent) return res.end();
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `${s.label} (${s.url}) is not answering: ${e.code || e.message}`, status: 502 }));
    });
    req.pipe(up);
  }

  function serveGui(req, res, rel) {
    if (rel === '' || rel === '/') rel = 'index.html';
    rel = rel.replace(/^\/+/, '');
    if (!(rel === 'index.html' || /^(css|js|assets)\/[A-Za-z0-9._/-]+$/.test(rel)) || rel.includes('..')) { res.writeHead(404); return res.end('not found'); }
    const abs = path.resolve(GUI, rel);
    if (!abs.startsWith(GUI + path.sep)) { res.writeHead(403); return res.end(); }
    fs.readFile(abs, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(abs)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : buf);
    });
  }

  /* returns true when the request was handled here */
  async function handle(req, res, p, url) {
    if (p === '/api/agent-link/services' && req.method === 'GET') {
      const list = await Promise.all(services.map(describe));
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ services: list }));
      return true;
    }
    let m = p.match(/^\/agent-link-svc\/([a-z0-9-]+)(\/api\/link\/.*)$/);
    if (m) {
      const s = byId.get(m[1]);
      if (!s) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"unknown Agent Link service"}'); return true; }
      proxy(req, res, s, m[2] + (url.search || ''));
      return true;
    }
    if (p === '/agent-link') { res.writeHead(302, { location: '/agent-link/' }); res.end(); return true; }
    if (p.startsWith('/agent-link/') && (req.method === 'GET' || req.method === 'HEAD')) { serveGui(req, res, p.slice('/agent-link/'.length)); return true; }
    return false;
  }

  return { handle, services: () => services.map(({ u, ...s }) => s) };
}

module.exports = { createAgentLinkBridge };
