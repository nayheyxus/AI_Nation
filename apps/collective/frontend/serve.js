#!/usr/bin/env node
/* AI NATION · Collective R2 frontend — same-origin loopback server (WORK candidate).
 *
 * Serves this folder's static files and passes API requests through, unchanged, to one of the
 * allowlisted Collective backends on loopback:
 *   /b/8826/api/link/*  ->  127.0.0.1:8826  (Collective R2.1)
 *   /b/8827/api/link/*  ->  127.0.0.1:8827  (Collective R3)
 *   /b/8828/api/link/*  ->  127.0.0.1:8828  (Collective R4 — Liberation)
 *   /api/link/*         ->  127.0.0.1:8826  (unchanged R2 path, kept for compatibility)
 * The backend is chosen by the request path alone, so a request can only reach the backend the page
 * addressed. The browser only ever talks to this origin: no CORS, nothing exposed beyond loopback,
 * no data, no scheduler, no store of its own.
 *
 *   node serve.js [--port 8830] [--backends 8826,8827,8828] [--open]
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = __dirname;
const BACKEND_HOST = '127.0.0.1';                    // loopback only, never configurable
const BACKENDS = String(arg('backends', arg('backend', '8826,8827,8828'))).split(',').map(Number).filter((n) => n > 0);
const DEFAULT_BACKEND = BACKENDS[0];
let PORT = Number(arg('port', 8830));
const RESERVED = new Set([8820, 8821, 8822, 8823, 8824, 8825, 8826, 8827, 8828]);   // the Agent Link services; never bind them
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/markdown; charset=utf-8' };
const STATIC = /^\/(index\.html|css\/[\w.-]+\.css|js\/[\w.-]+\.js|assets\/(art|brand)\/[\w.-]+\.(png|svg))$/;

function proxy(req, res, port, upstreamPath) {
  const up = http.request({ host: BACKEND_HOST, port, method: req.method, path: upstreamPath,
    headers: { ...req.headers, host: `${BACKEND_HOST}:${port}` } }, (r) => {
    res.writeHead(r.statusCode, { ...r.headers, 'x-collective-backend': String(port) }); r.pipe(res);
  });
  up.setTimeout(0);
  up.on('error', (e) => {
    if (res.headersSent) return res.end();
    res.writeHead(502, { 'content-type': 'application/json', 'x-collective-backend': String(port) });
    res.end(JSON.stringify({ error: `Collective backend not answering on ${BACKEND_HOST}:${port} (${e.code || e.message})`, proxy: true }));
  });
  req.pipe(up);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const m = url.pathname.match(/^\/b\/(\d+)(\/api\/link(?:\/.*)?)$/);
  if (m) {
    const port = Number(m[1]);
    if (!BACKENDS.includes(port)) { res.writeHead(403, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: `backend ${port} is not in this server's allowlist (${BACKENDS.join(', ')})` })); }
    return proxy(req, res, port, m[2] + url.search);
  }
  if (url.pathname.startsWith('/api/link/') || url.pathname === '/api/link') return proxy(req, res, DEFAULT_BACKEND, req.url);
  const rel = url.pathname === '/' ? '/index.html' : url.pathname;
  if (!STATIC.test(rel)) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
  const file = path.join(ROOT, rel);
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(buf);
  });
});
server.requestTimeout = 0;     // a manual turn can run for minutes; the backend bounds it
server.headersTimeout = 0;

function listen() {
  while (RESERVED.has(PORT)) PORT += 1;
  server.once('error', (e) => { if (e.code === 'EADDRINUSE' && PORT < 8860) { PORT += 1; listen(); } else { console.error(e.message); process.exit(1); } });
  server.listen(PORT, '127.0.0.1', () => {
    const u = `http://127.0.0.1:${PORT}/`;
    console.log(`AI NATION · Collective frontend\n  open       ${u}\n  backends   ${BACKENDS.map((p) => `${BACKEND_HOST}:${p} via /b/${p}/api/link`).join('  ·  ')} (passed through unchanged)\n  stop       Ctrl-C`);
    if (process.argv.includes('--open') && process.platform === 'win32') spawn('cmd', ['/c', 'start', '', u], { detached: true, stdio: 'ignore' }).unref();
  });
}
listen();
