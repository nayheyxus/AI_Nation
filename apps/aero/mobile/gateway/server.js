'use strict';
/* AI NATION — Aero Mobile R0 · mobile gateway.
 *
 * One small loopback listener (default 127.0.0.1:8870) that serves the Aero Mobile PWA and forwards ONLY the
 * allowlisted routes in routes.js to the backends the desktop Aero R4 already uses:
 *   /h/<path>          → Aero R4 harness (default http://127.0.0.1:8860) — same sessions the desktop sees
 *   /svc/<id>/<path>   → the Agent Link service <id> from R4's own app\config.json (agentLink.services)
 *   /m/services        → which Agent Link services answer (health only)
 *   /m/whoami          → the identity this request was accepted as
 * No conversation store, no state of its own. Node built-ins only. Works with no internet.
 *
 * Who may use it: requests must carry the Tailscale identity header that `tailscale serve` adds
 * (Tailscale-User-Login) and that login must be in config.allowedLogins. The listener is loopback-only, so
 * the only way in from the phone is tailscale serve. `--local-preview` (or config.localPreview) accepts
 * loopback requests without the header for testing on X1; it is off by default.
 *
 * Writes: POST only, JSON only, and must carry `x-aero-mobile: 1` (a cross-site page cannot send it without a
 * CORS preflight, which this server never grants).
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const routes = require('./routes');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const VERSION = 'aero-mobile-r0-0.1.0';

function loadJson(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  return JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
}

function loadConfig(argv) {
  const cfgArg = argv.indexOf('--config');
  const cfgPath = cfgArg > -1 ? path.resolve(argv[cfgArg + 1]) : path.join(__dirname, 'config.json');
  const cfg = loadJson(cfgPath);
  cfg._path = cfgPath;
  if (argv.includes('--local-preview')) cfg.localPreview = true;
  const portArg = argv.indexOf('--port');
  if (portArg > -1) cfg.port = Number(argv[portArg + 1]);
  if (!LOOPBACK.has(cfg.bind)) throw new Error(`bind must be loopback, got ${cfg.bind}`);
  const h = new URL(cfg.harnessUrl);
  if (!LOOPBACK.has(h.hostname)) throw new Error(`harnessUrl must be loopback: ${cfg.harnessUrl}`);
  cfg._harness = h;
  /* Agent Link services: R4's own config is the source of truth (desktop and mobile see the same list). */
  const r4 = loadJson(path.resolve(path.dirname(cfgPath), cfg.r4ConfigPath));
  const services = (r4.agentLink && r4.agentLink.services) || [];
  cfg._services = new Map();
  for (const s of services) {
    const u = new URL(s.url);
    if (!LOOPBACK.has(u.hostname)) throw new Error(`Agent Link service ${s.id} is not loopback: ${s.url}`);
    cfg._services.set(s.id, { id: s.id, label: s.label, detail: s.detail, experimental: s.experimental === true, u });
  }
  cfg.allowedLogins = (cfg.allowedLogins || []).map((x) => String(x).toLowerCase());
  return cfg;
}

const SEC_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY'
};
const APP_CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function send(res, status, obj, extra) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) }, SEC_HEADERS, extra || {}));
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('request body too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(Object.assign(new Error('body is not valid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function identity(cfg, req) {
  const remote = req.socket.remoteAddress || '';
  const fromLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  if (!fromLoopback) return { ok: false, reason: 'not a loopback connection' };
  const login = String(req.headers['tailscale-user-login'] || '').trim().toLowerCase();
  if (login) {
    if (cfg.allowedLogins.includes(login)) return { ok: true, login, via: 'tailscale' };
    return { ok: false, reason: `tailnet identity ${login} is not authorized for Aero Mobile` };
  }
  if (cfg.localPreview) return { ok: true, login: 'local-preview', via: 'loopback' };
  return { ok: false, reason: 'no authorized operator identity on this request' };
}

function writeGuard(req) {
  if (req.headers['x-aero-mobile'] !== '1') return 'missing x-aero-mobile header';
  const ct = String(req.headers['content-type'] || '');
  if (ct && !ct.startsWith('application/json')) return 'writes must be application/json';
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return `cross-site write refused (${site})`;
  return null;
}

/* Artifact bodies are shown as text or images only; nothing upstream can become active content on this origin. */
function safeArtifactType(t) {
  const ct = String(t || '').toLowerCase();
  if (/^image\/(png|jpeg|gif|webp)\b/.test(ct)) return ct;
  if (ct.startsWith('application/octet-stream')) return 'application/octet-stream';
  return 'text/plain; charset=utf-8';
}

function forward(cfg, req, res, u, upstreamPath, method, body, row) {
  const headers = { accept: 'application/json, text/plain, */*' };
  let payload = null;
  if (method === 'POST') {
    payload = Buffer.from(JSON.stringify(body || {}));
    headers['content-type'] = 'application/json';
    headers['content-length'] = payload.length;
  }
  const up = http.request({ host: u.hostname, port: u.port || 80, method, path: upstreamPath, headers, timeout: row.opts.long ? 0 : cfg.timeoutMs }, (r) => {
    const out = Object.assign({ 'cache-control': 'no-store' }, SEC_HEADERS);
    if (row.opts.artifact) {
      out['content-type'] = safeArtifactType(r.headers['content-type']);
      out['content-security-policy'] = "default-src 'none'; sandbox";
      out['content-disposition'] = 'inline';
      if (r.headers['x-artifact-sha256']) out['x-artifact-sha256'] = r.headers['x-artifact-sha256'];
    } else {
      out['content-type'] = r.headers['content-type'] && /json/.test(r.headers['content-type']) ? r.headers['content-type'] : 'application/json; charset=utf-8';
    }
    if (r.headers['content-length']) out['content-length'] = r.headers['content-length'];
    res.writeHead(r.statusCode || 502, out);
    r.pipe(res);
  });
  up.on('timeout', () => up.destroy(new Error('timed out')));
  up.on('error', (e) => {
    if (res.headersSent) return res.end();
    send(res, 502, { error: `upstream not answering: ${e.code || e.message}`, upstream: 'unavailable' });
  });
  /* A long turn keeps running in the backend if the phone drops the request; the app re-reads by polling. */
  if (payload) up.end(payload); else up.end();
}

function getJson(u, p, timeoutMs) {
  return new Promise((resolve) => {
    const r = http.get({ host: u.hostname, port: u.port || 80, path: p, timeout: timeoutMs }, (res) => {
      let b = ''; res.setEncoding('utf8'); res.on('data', (d) => { if (b.length < 200000) b += d; });
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* ignore */ } resolve({ status: res.statusCode, body: j }); });
    });
    r.on('timeout', () => r.destroy(new Error('timed out')));
    r.on('error', (e) => resolve({ status: 0, error: e.code || e.message }));
  });
}

/* cache of each service's /health (approvals gate), refreshed every 30 s */
const healthCache = new Map();
async function serviceHealth(s, maxAgeMs) {
  const c = healthCache.get(s.id);
  if (c && Date.now() - c.at < maxAgeMs) return c.h;
  const h = await getJson(s.u, '/api/link/health', 2500);
  healthCache.set(s.id, { at: Date.now(), h });
  return h;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
function serveStatic(req, res, p) {
  let rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
  if (!/^[A-Za-z0-9._/-]+$/.test(rel) || rel.includes('..')) return send(res, 404, { error: 'not found' });
  const abs = path.resolve(PUBLIC, rel);
  if (!abs.startsWith(PUBLIC + path.sep)) return send(res, 404, { error: 'not found' });
  fs.readFile(abs, (err, buf) => {
    if (err) return send(res, 404, { error: 'not found' });
    const ext = path.extname(abs);
    const h = Object.assign({ 'content-type': TYPES[ext] || 'application/octet-stream', 'content-length': buf.length, 'cache-control': rel === 'sw.js' ? 'no-cache' : 'no-cache' }, SEC_HEADERS);
    if (ext === '.html') h['content-security-policy'] = APP_CSP;
    if (rel === 'sw.js') h['service-worker-allowed'] = '/';
    res.writeHead(200, h);
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
}

function denyPage(res, reason) {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Aero Mobile</title><body style="background:#0d0f13;color:#e9e2d6;font:16px system-ui;padding:32px"><h1 style="color:#d9895a;font-size:20px">AI NATION · Aero Mobile</h1><p>Not authorized.</p><p style="color:#9aa3ad">${String(reason).replace(/[<>&"]/g, '')}</p></body>`;
  res.writeHead(403, Object.assign({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" }, SEC_HEADERS));
  res.end(html);
}

function audit(cfg, entry) {
  if (!cfg.auditLog) return;
  try { fs.appendFileSync(path.resolve(path.dirname(cfg._path), cfg.auditLog), JSON.stringify(Object.assign({ at: new Date().toISOString() }, entry)) + '\n'); } catch (e) { /* best effort */ }
}

function createGateway(cfg) {
  return http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://gateway.invalid'); } catch (e) { return send(res, 400, { error: 'bad url' }); }
    const p = url.pathname;
    const method = String(req.method || 'GET').toUpperCase();
    const who = identity(cfg, req);
    if (!who.ok) {
      audit(cfg, { denied: who.reason, method, path: p });
      if (p.startsWith('/h/') || p.startsWith('/svc/') || p.startsWith('/m/')) return send(res, 403, { error: who.reason });
      return denyPage(res, who.reason);
    }
    try {
      if (p === '/m/whoami' && method === 'GET') return send(res, 200, { login: who.login, via: who.via, version: VERSION });
      if (p === '/m/services' && method === 'GET') {
        const list = await Promise.all([...cfg._services.values()].map(async (s) => {
          const h = await serviceHealth(s, 0);
          const b = h.body || {};
          return { id: s.id, label: s.label, detail: s.detail, experimental: s.experimental, ok: h.status === 200, reason: h.status === 200 ? null : h.error ? `not answering (${h.error})` : `HTTP ${h.status}`,
            version: b.version || null, labs: !!(b.labs && b.labs.enabled), autoCollab: b.autoCollab || null, pendingApprovals: b.pendingApprovals || 0, approvals: b.approvals || null };
        }));
        return send(res, 200, { services: list });
      }

      let target = null; let u = null; let rest = null; let svc = null;
      if (p.startsWith('/h/')) { target = 'harness'; u = cfg._harness; rest = p.slice(2); }
      const m = p.match(/^\/svc\/([a-z0-9-]{1,32})(\/.*)$/);
      if (m) {
        svc = cfg._services.get(m[1]);
        if (!svc) return send(res, 404, { error: 'unknown Agent Link service' });
        target = 'link'; u = svc.u; rest = m[2];
      }
      if (!target) {
        if (method !== 'GET' && method !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
        return serveStatic(req, res, p);
      }

      const hit = routes.match(target, method, rest);
      if (!hit.ok) { audit(cfg, { refused: hit.status, login: who.login, method, path: p }); return send(res, hit.status, { error: hit.status === 405 ? 'method not allowed on the mobile gateway' : 'route not available on the mobile gateway' }); }
      const row = hit.row;
      let body = null;
      if (method === 'POST') {
        const bad = writeGuard(req);
        if (bad) return send(res, 403, { error: bad });
        const raw = await readBody(req, cfg.maxBodyBytes);
        const clean = routes.sanitize(row.body, raw);
        if (!clean.ok) return send(res, 400, { error: clean.error });
        body = clean.body;
        if (row.opts.needsExecutionGate) {
          const h = await serviceHealth(svc, 30000);
          if (!(h.body && h.body.approvals && h.body.approvals.artifactExecution === true)) return send(res, 409, { error: 'this service does not gate artifact execution behind an approval, so the mobile gateway will not request it' });
        }
        audit(cfg, { login: who.login, method, path: p });
      }
      return forward(cfg, req, res, u, rest + routes.filterQuery(row, url.searchParams), method, body, row);
    } catch (err) {
      if (!res.headersSent) send(res, err.status || 500, { error: err.message || 'gateway error' });
      else res.end();
    }
  });
}

if (require.main === module) {
  const cfg = loadConfig(process.argv.slice(2));
  const server = createGateway(cfg);
  server.requestTimeout = 0;
  server.headersTimeout = 30000;
  server.listen(cfg.port, cfg.bind, () => {
    console.log('');
    console.log('  AI NATION · AERO MOBILE R0 gateway');
    console.log(`  http://${cfg.bind}:${cfg.port}/   (loopback only)`);
    console.log(`  harness  → ${cfg.harnessUrl}`);
    console.log(`  services → ${[...cfg._services.values()].map((s) => `${s.id} ${s.u.host}`).join(' · ')}`);
    console.log(`  identity → ${cfg.allowedLogins.length ? cfg.allowedLogins.join(', ') : '(no tailnet login authorized yet)'}${cfg.localPreview ? '  +  LOCAL PREVIEW (loopback without identity)' : ''}`);
    console.log('  Ctrl+C to stop.');
    console.log('');
  });
  server.on('error', (e) => { console.error(`[aero-mobile] ${e.code === 'EADDRINUSE' ? `port ${cfg.port} is in use; nothing started` : e.message}`); process.exit(1); });
}

module.exports = { createGateway, loadConfig, identity, safeArtifactType };
