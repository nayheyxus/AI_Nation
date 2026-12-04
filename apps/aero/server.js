'use strict';

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { URL } = require('node:url');

const { createSessionStore } = require('./lib/sessions');
const { createCommons } = require('./lib/commons');
const { createRegistry } = require('./lib/registry');
const { createFleet } = require('./lib/fleet');   // R3: Control Center REINS-ops client (no lifecycle of its own)
const { createRunner } = require('./lib/runner');
const { TOOL_DEFS, resolveInWorkspace } = require('./lib/tools');
const { createAgentLinkBridge } = require('./lib/agent-link-bridge');   // R4: Freebuff's Agent Link, passed through (no second backend)
const { readJson, writeJsonSync, ensureDir, nowIso } = require('./lib/state');

const ROOT = __dirname;
const STARTED = nowIso();
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

/* R2 manual launch: `node server.js --port 8816` (or AIN_AGENTS_PORT=8816) picks the port without
   editing config.json, so this candidate can run beside R1. The bind address stays loopback. */
if (!['127.0.0.1', 'localhost', '::1'].includes(config.bind)) {
  console.error(`[harness] bind "${config.bind}" is not loopback — this harness is loopback-only by design.`);
  process.exit(1);
}
{
  const i = process.argv.indexOf('--port');
  const raw = (i > -1 ? process.argv[i + 1] : undefined) ?? process.env.AIN_AGENTS_PORT ?? null;
  if (raw != null) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      console.error(`[harness] invalid port "${raw}" (expected 1-65535). Nothing was started.`);
      process.exit(1);
    }
    config.port = n;
  }
}

const DATA = path.resolve(ROOT, config.dataDir);
ensureDir(DATA);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

function mimeFor(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store'
  });
  res.end(body);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(Object.assign(new Error('request body is not valid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

const AGENTS_FILE = path.join(DATA, 'agents.json');
function loadAgents() {
  if (!fs.existsSync(AGENTS_FILE)) writeJsonSync(AGENTS_FILE, config.agents || []);
  const list = readJson(AGENTS_FILE, config.agents || []);
  return Array.isArray(list) ? list : [];
}

let agentList = loadAgents();
const agentsApi = {
  list: () => agentList.map((a) => ({ ...a })),
  get: (id) => agentList.find((a) => a.id === id) || null,
  update(id, patch) {
    const agent = agentList.find((a) => a.id === id);
    if (!agent) return null;
    if (typeof patch.name === 'string' && patch.name.trim()) agent.name = patch.name.trim().slice(0, 24);
    if (typeof patch.role === 'string') agent.role = patch.role.slice(0, 200);
    if (typeof patch.instructions === 'string') agent.instructions = patch.instructions.slice(0, 8000);
    if (typeof patch.workspace === 'string' && patch.workspace.trim()) agent.workspace = patch.workspace.trim().slice(0, 200);
    if (typeof patch.modelId === 'string') agent.modelId = patch.modelId;
    if (['read-only', 'gated', 'write'].includes(patch.authority)) agent.authority = patch.authority;
    if (Array.isArray(patch.tools)) agent.tools = patch.tools.filter((t) => TOOL_DEFS[t]);
    writeJsonSync(AGENTS_FILE, agentList);
    return agent;
  }
};

function probePortFree(port, host) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    const done = (free) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(free);
    };
    socket.setTimeout(600);
    socket.once('connect', () => done(false));
    socket.once('timeout', () => done(true));
    socket.once('error', () => done(true));
  });
}

(async () => {
  const free = await probePortFree(config.port, config.bind);
  if (!free) {
    console.error(`[harness] port ${config.port} is already in use on ${config.bind}. Stop that process first (the harness does not take over another service's port).`);
    process.exit(1);
  }

  const sessions = createSessionStore({ dataDir: DATA });
  const interrupts = sessions.normalizeAtBoot();
  const clients = new Set();

  function broadcast(payload) {
    const frame = `event: changed\ndata: ${JSON.stringify({ ...payload, at: nowIso() })}\n\n`;
    for (const client of clients) {
      try {
        client.write(frame);
      } catch (err) {
        clients.delete(client);
      }
    }
  }

  const fleet = createFleet({ config });
  const registry = createRegistry({ config, dataDir: DATA, fleet, notify: (sessionId) => broadcast({ sessionId }) });
  const runner = createRunner({ config, sessions, registry, agents: agentsApi, notify: (sessionId) => broadcast({ sessionId }) });
  const commons = createCommons({ config, dataDir: DATA, registry, notify: (roomId) => broadcast({ roomId }) });
  const commonsRecovered = commons.recovery || [];

  await registry.refresh();

  /* ---------------- R3 fleet helpers ---------------- */
  const FOREIGN = 'Aero cannot see work started by other apps on this model (for example another Aero copy, the Commons R0 harness, Control Center chat or a script). REINS busy state is shown when REINS reports it.';
  async function fleetView(force) {
    const life = await fleet.status({ force });
    if (!(Date.now() - Date.parse(registry.snapshot().meta.observed || 0) < 20000)) await registry.refresh().catch(() => {});
    const snap = registry.snapshot();
    const hosts = snap.hosts.map((h) => {
      const ms = snap.models.filter((m) => m.host === h.id && m.kind === 'chat');
      const n = life.nodes[h.id];
      const external = ms.some((m) => m.managed === 'external');
      let management; let limitation = null;
      const fnote = ((config.fleetNotes || {})[h.id]) || null; /* R3b: operator-verified host fact overrides a stale lifecycle reason */
      /* R3b: an externally managed endpoint on a host whose REINS is not authenticated gets no lifecycle surface at all. */
      const reinsOwned = !!n && (n.reins === 'AUTHENTICATED' || !external);
      if (reinsOwned) { management = 'reins'; if (n.reins !== 'AUTHENTICATED') limitation = 'REINS ' + String(n.reins).toLowerCase() + ': ' + (n.reinsDetail || 'no answer') + '. No control path right now.' + (h.note ? ' ' + h.note : ''); }
      else if (external) { management = 'external'; limitation = 'Externally managed: a manually launched server outside REINS (' + (h.note || '') + '). Aero can talk to it but has no Start/Stop authority; lifecycle enrolment is separate.'; }
      else if (life.direct[h.id]) { management = 'direct'; limitation = fnote || life.direct[h.id].reason || 'Operator-managed; no REINS lifecycle interface.'; }
      else { management = 'none'; limitation = h.note || 'No verified inference endpoint and no lifecycle interface.'; }
      const best = ms.find((m) => m.state === 'RESIDENT') || ms[0] || null;
      return {
        host: h.id, name: h.name, management, limitation, hostNote: fnote,
        availability: best ? best.availability : 'unverified', machine: best ? best.machine : 'unknown',
        models: ms.map((m) => ({ id: m.id, name: m.name, state: m.state, availability: m.availability, managed: m.managed || null, chatOnly: !!m.chatOnly })),
        lifecycle: reinsOwned ? n : null,
        activeWork: activeWorkFor(h.id)
      };
    });
    return { at: life.at, controlCenter: { ok: life.ok, error: life.error }, hosts, foreignWorkNote: FOREIGN };
  }
  function activeWorkFor(host) {
    const snap = registry.snapshot();
    const work = [];
    for (const r of runner.running()) {
      const meta = sessions.getMeta(r.sessionId);
      const m = meta && snap.models.find((x) => x.id === meta.modelId);
      if (m && m.host === host) work.push({ kind: 'workspace', id: r.sessionId, note: `Agent Workspace task running on ${m.name}` });
    }
    for (const r of commons.activeRuns()) {
      if (r.hosts.includes(host)) work.push({ kind: 'commons', id: r.roomId, note: 'Commons discussion in progress with this machine' });
    }
    return work;
  }
  async function fleetPreflight(node, action, modelId) {
    const life = await fleet.status({ force: true });
    const n = life.nodes[node];
    const base = { node, action, activeWork: activeWorkFor(node), foreignWorkNote: FOREIGN };
    if (!life.ok) return { ...base, supported: false, allowed: false, reason: life.error || 'Control Center is not answering — no control path.' };
    if (!n) return { ...base, supported: false, allowed: false, reason: 'This machine has no REINS lifecycle interface. Aero offers no Start/Stop for it.' };
    if (n.reins !== 'AUTHENTICATED' && registry.snapshot().models.some((m) => m.host === node && m.managed === 'external'))
      return { ...base, supported: false, allowed: false, reason: 'Externally managed endpoint: Aero has no Start/Stop/Switch authority for this machine.' };
    const c = (n.controls || {})[action];
    if (!c) return { ...base, supported: false, allowed: false, reason: `${action} is not offered.` };
    if (n.busy) base.activeWork.push({ kind: 'reins', id: node, note: `REINS reports the node busy: ${n.busyReason || 'reason not given'}` });
    return { ...base, supported: true, allowed: c.allowed, reason: c.reason, engine: n.engine, loadedModel: n.loadedModel, pid: n.pid, ownership: n.ownership, modelId: modelId || null };
  }
  function followOperation(node, opId) {
    const t0 = Date.now();
    const tick = async () => {
      let done = !opId;
      if (opId) {
        const r = await fleet.operation(opId).catch(() => null);
        done = !r || !r.ok || fleet.isTerminal(r.body);
      }
      if (done || Date.now() - t0 > 10 * 60e3) {
        fleet.invalidate();
        await registry.refresh().catch(() => {});
        await commons.probeAll({ maxAgeMs: 0 }).catch(() => {});
        broadcast({ fleet: node, done: true });
        return;
      }
      broadcast({ fleet: node });
      setTimeout(tick, 2500);
    };
    setTimeout(tick, 1500);
  }

  function statePayload(sessionId) {
    const snap = registry.snapshot();
    let session = null;
    if (sessionId) {
      const meta = sessions.getMeta(sessionId);
      if (meta) {
        const read = sessions.readEvents(sessionId);
        session = { meta, events: read.events, integrity: { corrupt: read.corrupt, partial: !!read.partial } };
      }
    }
    return {
      server: {
        version: config.version,
        mode: 'live',
        pid: process.pid,
        startedAt: STARTED,
        dataDir: DATA,
        url: `http://${config.bind}:${config.port}`,
        interrupts
      },
      registry: { ...snap, meta: { ...snap.meta, connected: true } },
      agents: agentsApi.list(),
      sessions: sessions.listMetas(),
      running: runner.running(),
      session
    };
  }

  async function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const allowed = rel === 'index.html' || rel === 'commons.html' || /^(css|js|assets|docs)\/[A-Za-z0-9._/-]+$/.test(rel);
    if (!allowed || rel.includes('..')) return json(res, 404, { error: 'not found' });
    const abs = path.resolve(ROOT, rel);
    const rootResolved = path.resolve(ROOT);
    if (!abs.startsWith(`${rootResolved}${path.sep}`)) return json(res, 403, { error: 'forbidden' });
    try {
      const st = await fsp.stat(abs);
      if (!st.isFile()) return json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': mimeFor(abs), 'content-length': st.size, 'cache-control': 'no-store' });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(abs).pipe(res);
    } catch (err) {
      json(res, 404, { error: 'not found' });
    }
  }

  async function serveArtifact(res, sessionId, relEncoded) {
    const meta = sessions.getMeta(sessionId);
    if (!meta) return json(res, 404, { error: 'unknown session' });
    let abs;
    try {
      abs = resolveInWorkspace(sessions.workspace(sessionId), decodeURIComponent(relEncoded));
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
    try {
      const st = await fsp.stat(abs);
      if (!st.isFile()) return json(res, 404, { error: 'not a file' });
      res.writeHead(200, {
        'content-type': mimeFor(abs),
        'content-length': st.size,
        'cache-control': 'no-store',
        'content-disposition': `inline; filename="${path.basename(abs).replace(/"/g, '')}"`
      });
      fs.createReadStream(abs).pipe(res);
    } catch (err) {
      json(res, 404, { error: 'artifact not found' });
    }
  }

  const agentLink = createAgentLinkBridge({ root: ROOT, config });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || `${config.bind}:${config.port}`}`);
    const p = url.pathname;
    try {
      if (await agentLink.handle(req, res, p, url)) return;   // R4: /agent-link/ GUI + /agent-link-svc/<id>/api/link/* pass-through
      if (p === '/api/health') {
        return json(res, 200, {
          ok: true,
          product: config.product || null,   // NATIVE: lets AINation.exe recognise its own harness
          version: config.version,
          pid: process.pid,
          startedAt: STARTED,
          sessions: sessions.listMetas().length,
          running: runner.running().length,
          registryObserved: registry.snapshot().meta.observed,
          rooms: commons.listRooms().length,
          commonsRecovered: commonsRecovered.length,
          interrupts
        });
      }
      if (p === '/api/state' && req.method === 'GET') {
        return json(res, 200, statePayload(url.searchParams.get('sessionId')));
      }
      if (p === '/api/stream' && req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-store',
          connection: 'keep-alive',
          'x-accel-buffering': 'no'
        });
        res.write('retry: 2000\n\n');
        res.write(`event: hello\ndata: ${JSON.stringify({ at: nowIso(), pid: process.pid })}\n\n`);
        clients.add(res);
        const heartbeat = setInterval(() => {
          try {
            res.write(': hb\n\n');
          } catch (err) {
            /* close handler cleans up */
          }
        }, 20000);
        req.on('close', () => {
          clearInterval(heartbeat);
          clients.delete(res);
        });
        return;
      }
      if (p === '/api/registry' && req.method === 'GET') {
        return json(res, 200, registry.snapshot());
      }
      if (p === '/api/registry/refresh' && req.method === 'POST') {
        const snap = await registry.refresh();
        broadcast({ sessionId: null });
        return json(res, 200, snap);
      }
      if (p === '/api/agents' && req.method === 'GET') {
        return json(res, 200, { agents: agentsApi.list() });
      }
      if (p.startsWith('/api/agents/') && req.method === 'PUT') {
        const id = decodeURIComponent(p.slice('/api/agents/'.length));
        const body = await readBody(req);
        const updated = agentsApi.update(id, body || {});
        if (!updated) return json(res, 404, { error: 'unknown agent' });
        broadcast({ sessionId: null });
        return json(res, 200, { agent: updated });
      }
      /* ---------------- R3 FLEET: lifecycle through Control Center's REINS operations API only ----------------
         Operator-only: these routes need the x-aero-operator header (a cross-site page cannot send it without a
         CORS preflight this server never grants). No tool, agent or Commons message can reach them. */
      if (p === '/api/fleet' && req.method === 'GET') {
        return json(res, 200, await fleetView(url.searchParams.get('force') === '1'));
      }
      const fleetOp = p.match(/^\/api\/fleet\/operations\/([A-Za-z0-9]{1,32})$/);
      if (fleetOp && req.method === 'GET') {
        const r = await fleet.operation(fleetOp[1]);
        return json(res, r.ok ? 200 : (r.status || 502), r.body || {});
      }
      const fleetMatch = p.match(/^\/api\/fleet\/([A-Za-z0-9]{1,32})\/(profiles|preflight|start|stop|switch)$/);
      if (fleetMatch) {
        const node = fleetMatch[1].toUpperCase();
        const what = fleetMatch[2];
        if (what === 'profiles' && req.method === 'GET') return json(res, 200, await fleet.profiles(node));
        if (what === 'preflight' && req.method === 'GET') return json(res, 200, await fleetPreflight(node, url.searchParams.get('action') || 'stop'));
        if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
        if (req.headers['x-aero-operator'] !== '1') return json(res, 403, { error: 'Lifecycle actions are operator-only (Aero interface).' });
        const body = (await readBody(req)) || {};
        if (body.confirm !== true) return json(res, 400, { error: 'Explicit operator confirmation is required.' });
        const pre = await fleetPreflight(node, what, body.modelId);
        if (!pre.supported) return json(res, 409, { error: pre.reason, preflight: pre });
        if (!pre.allowed) return json(res, 409, { error: pre.reason, preflight: pre });
        if (pre.activeWork.length && body.acknowledgeActiveWork !== true) {
          return json(res, 409, { error: 'Active work would be interrupted. Confirm again to proceed.', needsAcknowledge: true, preflight: pre });
        }
        if (what === 'switch' && !body.modelId) return json(res, 400, { error: 'Choose a profile to switch to.' });
        const r = await fleet.request(node, what, body.modelId);
        if (!r.ok) return json(res, r.status || 502, { error: (r.body && r.body.detail) || 'Control Center refused the request.', controlCenter: r.body });
        const opId = r.body && (r.body.operation_id || r.body.id || (r.body.operation && r.body.operation.id));
        if (what === 'stop') commons.markHostUnavailable(node, 'Engine stop requested from Aero. No new requests until it is available again.');
        followOperation(node, opId);
        broadcast({ fleet: node });
        return json(res, 202, { ok: true, operation: r.body, operationId: opId || null });
      }
      const exclMatch = p.match(/^\/api\/commons\/participants\/([^/]+)\/exclude$/);
      if (exclMatch && req.method === 'POST') {
        if (req.headers['x-aero-operator'] !== '1') return json(res, 403, { error: 'operator-only' });
        const body = (await readBody(req)) || {};
        const r = commons.setExcluded(decodeURIComponent(exclMatch[1]), body.excluded !== false);
        if (!r.ok) return json(res, r.status || 400, { error: r.error });
        broadcast({ roomId: null, commons: 'participants' });
        return json(res, 200, r);
      }
      /* ---------------- COMMONS: one shared room, no execution path ---------------- */
      if (p === '/api/commons/participants' && req.method === 'GET') {
        const presence = await commons.probeAll();
        return json(res, 200, { participants: commons.participants(), presence, defaults: { rounds: config.commons.rounds, budget: config.commons.responseBudget } });
      }
      if (p === '/api/commons/rooms' && req.method === 'GET') {
        return json(res, 200, { rooms: commons.listRooms() });
      }
      if (p === '/api/commons/rooms' && req.method === 'POST') {
        const body = await readBody(req);
        return json(res, 201, { room: commons.createRoom(body || {}) });
      }
      const roomMatch = p.match(/^\/api\/commons\/rooms\/([^/]+)(\/.*)?$/);
      if (roomMatch) {
        const roomId = decodeURIComponent(roomMatch[1]);
        const rest = roomMatch[2] || '';
        if (!commons.roomPayload(roomId)) return json(res, 404, { error: 'unknown room' });
        if (rest === '' && req.method === 'GET') return json(res, 200, commons.roomPayload(roomId));
        if (rest === '/messages' && req.method === 'POST') {
          const result = await commons.startDiscussion(roomId, (await readBody(req)) || {});
          if (!result.ok) return json(res, result.status || 400, { error: result.error });
          return json(res, 202, { ok: true, room: result.room, run: result.run });
        }
        if (rest === '/stop' && req.method === 'POST') {
          const result = commons.stopDiscussion(roomId);
          if (!result.ok) return json(res, result.status || 409, { error: result.error });
          return json(res, 202, { ok: true });
        }
        if (rest === '/pause' && req.method === 'POST') {
          const result = commons.pauseDiscussion(roomId);
          if (!result.ok) return json(res, result.status || 409, { error: result.error });
          return json(res, 202, { ok: true });
        }
        if (rest === '/continue' && req.method === 'POST') {
          const result = await commons.continueDiscussion(roomId);
          if (!result.ok) return json(res, result.status || 409, { error: result.error });
          return json(res, 202, { ok: true, resumed: !!result.resumed });
        }
        if (rest.startsWith('/wire/') && req.method === 'GET') {
          const pid = decodeURIComponent(rest.slice('/wire/'.length));
          const read = commons.wire(roomId, pid);
          if (!read) return json(res, 404, { error: 'unknown participant' });
          return json(res, 200, read);
        }
        return json(res, 404, { error: 'unknown room route' });
      }

      if (p === '/api/sessions' && req.method === 'POST') {
        const body = await readBody(req);
        const meta = sessions.create(body || {});
        broadcast({ sessionId: meta.id });
        return json(res, 201, { meta });
      }

      const match = p.match(/^\/api\/sessions\/([^/]+)(\/.*)?$/);
      if (match) {
        const id = decodeURIComponent(match[1]);
        const rest = match[2] || '';
        const meta = sessions.getMeta(id);
        if (!meta) return json(res, 404, { error: 'unknown session' });

        if (rest === '' && req.method === 'GET') {
          const read = sessions.readEvents(id);
          return json(res, 200, {
            meta,
            events: read.events,
            integrity: { corrupt: read.corrupt, partial: !!read.partial }
          });
        }
        if (rest === '' && req.method === 'PATCH') {
          const body = await readBody(req);
          if ('authorizeWrites' in (body || {}) && !!body.authorizeWrites !== !!meta.authorizeWrites) {
            sessions.appendEvent(id, {
              t: 'status',
              state: 'note',
              note: body.authorizeWrites
                ? 'Operator enabled write authorization for this session. fs.write may now run; shell.run and python.run still need per-call approval.'
                : 'Operator disabled write authorization for this session.'
            });
          }
          const updated = sessions.patchMeta(id, body || {});
          broadcast({ sessionId: id });
          return json(res, 200, { meta: updated });
        }
        if (rest === '/events' && req.method === 'POST') {
          const body = await readBody(req);
          if (!body || body.t !== 'status' || body.state !== 'note' || typeof body.note !== 'string') {
            return json(res, 400, { error: 'only {t:"status", state:"note", note} events are accepted from the interface' });
          }
          const ev = sessions.appendEvent(id, { t: 'status', state: 'note', note: body.note.slice(0, 500) });
          broadcast({ sessionId: id });
          return json(res, 201, { event: ev });
        }
        if (rest === '/tasks' && req.method === 'POST') {
          const body = await readBody(req);
          const result = runner.startTask(id, body && body.text);
          if (!result.ok) return json(res, result.status || 400, { error: result.error });
          return json(res, 202, { ok: true, run: result.run });
        }
        if (rest === '/stop' && req.method === 'POST') {
          const result = runner.stopTask(id);
          if (!result.ok) return json(res, result.status || 409, { error: result.error });
          return json(res, 202, { ok: true });
        }
        if (rest === '/authorize' && req.method === 'POST') {
          const body = await readBody(req);
          const result = runner.authorize(id, body && body.eventId, body && body.approve);
          if (!result.ok) return json(res, result.status || 409, { error: result.error });
          return json(res, 200, { ok: true });
        }
        if (rest.startsWith('/artifacts/') && req.method === 'GET') {
          return serveArtifact(res, id, rest.slice('/artifacts/'.length));
        }
        return json(res, 404, { error: 'unknown session route' });
      }

      return serveStatic(req, res, p);
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) console.error('[harness]', err);
      if (!res.headersSent) json(res, status, { error: err.message || 'internal error' });
      else res.end();
    }
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[harness] port ${config.port} became unavailable while binding. Nothing was started.`);
    } else {
      console.error('[harness] server error:', err.message);
    }
    process.exit(1);
  });

  server.requestTimeout = 0;   // R4: Agent Link turns run inside one request (minutes on slow machines)
  server.listen(config.port, config.bind, () => {
    const snap = registry.snapshot();
    console.log('');
    console.log('  AI NATION AGENTS · R2 AERO (live harness)');
    console.log(`  http://${config.bind}:${config.port}`);
    console.log(`  data: ${DATA}`);
    console.log('  shells: expanded workspace + compact Quick Start share one session');
    console.log(`  commons: http://${config.bind}:${config.port}/commons.html`)
    console.log(`  agent link: http://${config.bind}:${config.port}/agent-link/  →  ${agentLink.services().map((x) => `${x.id} ${x.url}`).join(' · ')}`);
    console.log(`  registry observed ${snap.meta.observedLabel || '—'}`);
    /* List every configured model with its real state — an OFFLINE model must not vanish from the
       operator's view just because it is not resident. */
    for (const m of snap.models.filter((x) => x.kind === 'chat' || x.kind === 'media')) {
      console.log(`   · ${m.host.padEnd(8)} ${m.name} — ${m.state}${m.ctx ? ` · ${m.ctx} ctx` : ''} · tools ${m.tools}`);
    }
    if (interrupts.length) {
      console.log(`  interrupted sessions recovered: ${interrupts.map((i) => i.id).join(', ')}`);
    }
    if (commonsRecovered.length) {
      console.log(`  commons rooms recovered: ${commonsRecovered.map((r) => `${r.id} (${r.attempts} attempts, ${r.partials} partial)`).join(', ')}`);
    }
    console.log('  Ctrl+C to stop. Nothing outside this directory was changed.');
    console.log('');
  });

  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    console.log(`\n[harness] ${signal}: stopping harness-owned processes and closing.`);
    runner.shutdown();
    commons.shutdown();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (err) => {
    console.error('[harness] unhandled rejection:', err && err.message);
  });
})().catch((err) => {
  console.error('[harness] failed to start:', err);
  process.exit(1);
});
