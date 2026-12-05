'use strict';

/**
 * AI NATION · AERO AGENT LINK R0 — communication backend.
 *
 * Local-only, dependency-free HTTP service. It owns identity, conversations,
 * persistence, bounded agent turns and approval boundaries. Claude owns the
 * visual presentation; this serves a plain operator console and a JSON API.
 *
 * Nothing here starts an inference engine, installs a service, or talks to LIVE.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { createStore } = require('./lib/store');
const { createLink, LinkError, TYPES } = require('./lib/link');
const { runTurn, runApprovedToolCall, contextReport, contextPolicy } = require('./lib/turn');
const { createCollab } = require('./lib/collab');
const { recoverInterruptedTurns } = require('./lib/recover');
const { acquireInstanceLock } = require('./lib/lock');
const localAdapter = require('./lib/adapters/local');
const discovery = require('./lib/discovery');
const grokAdapter = require('./lib/adapters/grok');
const { ensureDir, nowIso } = require('./lib/state');

const ROOT = __dirname;
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
if (!config.bind) config.bind = '127.0.0.1';   // loopback unless the operator states otherwise
/* The authorized Ascension catalog travels with the roster; discovery reads it and never writes it. */
discovery.use(config);
const dataDir = path.resolve(ROOT, config.dataDir);
const workDir = path.resolve(ROOT, config.workDir);
const publicDir = path.join(ROOT, 'public');

ensureDir(dataDir);
for (const agent of config.agents) {
  if (agent.workDir) ensureDir(path.resolve(workDir, agent.workDir));
}

const store = createStore({ dataDir });
const link = createLink({ config, store, workDir });
const busy = new Set();
/* One cancellable controller per conversation for a manual turn, so the operator can stop a turn
   that is still waiting on a slow endpoint without closing the room. */
const manualTurns = new Map();
let storeLock = null;
const collab = createCollab({
  config,
  store,
  link,
  runTurn,
  workDir,
  probe: (args) => localAdapter.probe(args),
  isBusy: (conversationId) => busy.has(conversationId)
});

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req, limit = 1 << 20) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new LinkError('request body is too large', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new LinkError('request body is not JSON', 400));
      }
    });
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ adapters */

async function adapterStatus() {
  const out = [];
  for (const agent of config.agents.filter((a) => a.kind === 'agent')) {
    if (agent.adapter === 'local-openai') {
      const probe = await localAdapter.probe({ agent, config });
      out.push({
        agent: agent.id,
        adapter: agent.adapter,
        ok: probe.ok,
        model: agent.model,
        wire: probe.wire || agent.wire || null,
        profileId: probe.profileId || agent.profileId || null,
        maxTokens: Number(agent.maxTokens) || null,
        activeProfile: agent.activeProfile || null,
        endpoint: agent.endpoint,
        contextLimit: probe.configuredCtx || null,
        ctx: probe.ctx || null,
        ctxShort: Boolean(probe.ctxShort),
        detail: probe.ok
          ? `serves ${probe.wire || agent.model}${probe.profileId ? ` as ${probe.profileId}` : ''} at ${agent.endpoint} (n_ctx ${probe.ctx || 'unreported'})`
          : probe.error
      });
    } else if (agent.adapter === 'grok-cli') {
      const probe = await grokAdapter.probe({ agent, config });
      out.push({
        agent: agent.id,
        adapter: agent.adapter,
        ok: probe.ok,
        version: probe.version || null,
        detail: probe.error || probe.version
      });
    } else {
      out.push({
        agent: agent.id,
        adapter: null,
        ok: false,
        model: null,
        endpoint: null,
        detail: agent.unavailableReason || 'no inference endpoint registered'
      });
    }
  }
  return out;
}

/* ---------------------------------------------------------------- execution */

function pythonCommand() {
  return (config.execution && config.execution.python) || 'python';
}

function killTree(child) {
  try {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  } catch (err) {
    /* best effort */
  }
}

function runPython(file, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child;
    try {
      child = spawn(pythonCommand(), ['-X', 'utf8', file], {
        cwd: path.dirname(file),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
      });
    } catch (err) {
      resolve({ exit: null, error: err.message, stdout: '', stderr: '', durationMs: 0 });
      return;
    }
    const done = (exit, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exit,
        error: error || null,
        stdout: stdout.slice(0, 8000),
        stderr: stderr.slice(0, 8000),
        durationMs: Date.now() - started,
        pid: child.pid
      });
    };
    const timer = setTimeout(() => {
      killTree(child);
      done(null, `timed out after ${Math.round(timeoutMs / 1000)} s; process tree killed`);
    }, timeoutMs);
    child.stdout.on('data', (b) => {
      if (stdout.length < 200000) stdout += b.toString('utf8');
    });
    child.stderr.on('data', (b) => {
      if (stderr.length < 200000) stderr += b.toString('utf8');
    });
    child.on('error', (err) => done(null, err.message));
    child.on('close', (code) => done(code, null));
  });
}

async function executeArtifact(artifact) {
  const source = store.artifactPath(artifact);
  const dir = path.join(dataDir, 'executions', artifact.id);
  ensureDir(dir);
  const file = path.join(dir, path.basename(artifact.file));
  fs.copyFileSync(source, file);
  const run = await runPython(file, (config.execution && config.execution.timeoutMs) || 20000);
  return { artifact: artifact.id, name: artifact.name, sha256: artifact.sha256, dir, file, ...run };
}

/* -------------------------------------------------------------------- routes */

/* Read-only echo of what this room is actually running: mode, doctrine profile, skill and the
   automatic collaboration state. Operator visibility only; nothing here changes the room. */
function conversationSettings(conv) {
  return {
    mode: conv.mode || 'standard',
    doctrine: conv.handbook === 'compact' ? 'compact' : conv.handbook === true ? 'full' : 'standard',
    doctrineProfiles: ['standard', 'compact', 'full'],
    contextPolicy: contextPolicy(config),
    skill: conv.skill || null,
    autoCollab: conv.autoCollab || null
  };
}

function conversationView(id) {
  const conv = store.getConversation(id);
  if (!conv) throw new LinkError('conversation not found', 404);
  const { messages, corrupt, partial } = store.readMessages(id);
  return {
    conversation: conv,
    settings: conversationSettings(conv),
    messages,
    artifacts: store.readArtifacts().filter((a) => a.conversation === id),
    approvals: store.readApprovals().filter((a) => a.conversation === id),
    budget: link.budgetOf(conv),
    /* Additive in R3: the per-participant prompt budgets this room actually runs with, so a client
       can show each intelligence's own window without recomputing the accounting. */
    context: contextReport({ config, conv, link }),
    integrity: { corruptLines: corrupt, partialTrailingLine: !!partial }
  };
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean).slice(2); // after /api/link
  const method = req.method.toUpperCase();

  if (parts[0] === 'health') {
    const conversations = store.listConversations();
    sendJson(res, 200, {
      ok: true,
      service: 'aero-agent-link',
      version: config.version,
      pid: process.pid,
      startedAt: STARTED_AT,
      bind: `${config.bind}:${config.port}`,
      agents: config.agents.length,
      conversations: conversations.length,
      messages: conversations.reduce((n, c) => n + ((c.counters && c.counters.messages) || 0), 0),
      pendingApprovals: store.readApprovals().filter((a) => a.decision === 'pending').length,
      types: TYPES,
      approvals: config.approvals,
      labs: (config.tools && config.tools.labs) || null,
      instance: {
        port: config.port,
        dataDir,
        workDir,
        note: config.workInstance || config.operatorNote || null,
        lock: storeLock ? { pid: storeLock.record.pid, startedAt: storeLock.record.startedAt } : null
      },
      autoCollab: (config.collaborative && config.collaborative.auto) || null,
      limits: config.limits,
      now: nowIso()
    });
    return true;
  }

  if (parts[0] === 'agents' && method === 'GET') {
    sendJson(res, 200, { agents: link.agentsPublic() });
    return true;
  }

  /* What this instance can actually do, read from the same config the turn path uses. It is a
     description, not a control surface: no field here enables anything. */
  if (parts[0] === 'capabilities' && parts.length === 1 && method === 'GET') {
    const caps = config.capabilities || {};
    const roster = config.agents.filter((a) => a.kind === 'agent');
    sendJson(res, 200, {
      capabilities: {
        autonomy: {
          ...(caps.autonomy || {}),
          configured: (config.collaborative && config.collaborative.auto) || null,
          endpoints: ['POST /api/link/conversations/:id/collaborate', 'POST …/collaborate/pause', 'POST …/collaborate/resume', 'POST …/collaborate/stop']
        },
        tools: {
          ...(caps.tools || {}),
          available: [...new Set(roster.flatMap((a) => a.tools || []))].sort(),
          labs: (config.tools && config.tools.labs) || null,
          approvalKinds: ['tool-call', 'external-agent-turn', 'artifact-execution'],
          stepLimit: (config.limits && config.limits.maxToolSteps) || 0
        },
        doctrine: {
          ...(caps.doctrine || {}),
          requestField: 'handbook',
          activityKinds: ['handbook-composed', 'handbook-error']
        },
        discovery: {
          ...(caps.discovery || {}),
          catalogId: (config.ascensionProfiles && config.ascensionProfiles.catalogId) || null,
          enabledFor: roster.filter((a) => a.discovery).map((a) => a.id)
        },
        roster: roster.map((a) => ({
          id: a.id,
          name: a.name,
          machine: a.machine,
          adapter: a.adapter,
          authority: a.authority || null,
          tools: a.tools || [],
          contextLimit: Number(a.contextLimit) || null,
          maxTokens: Number(a.maxTokens) || null,
          discovery: Boolean(a.discovery)
        })),
        limits: config.limits || null
      },
      at: nowIso()
    });
    return true;
  }

  if (parts[0] === 'adapters' && method === 'GET') {
    sendJson(res, 200, { adapters: await adapterStatus(), at: nowIso() });
    return true;
  }

  if (parts[0] === 'fleet' && method === 'GET') {
    const adapters = await adapterStatus();
    const byAgent = new Map(adapters.map((a) => [a.agent, a]));
    sendJson(res, 200, {
      fleet: (config.fleet || []).map((m) => {
        const agent = link.agentById(m.agent);
        const status = byAgent.get(m.agent) || null;
        return {
          machine: m.machine,
          name: m.name,
          addr: m.addr,
          role: m.role,
          hardware: m.hardware || (agent ? agent.hardware || null : null),
          inference: m.inference,
          agent: m.agent || null,
          agentName: agent ? agent.name : null,
          model: agent ? agent.model : null,
          wire: agent ? agent.wire || null : null,
          profileId: agent ? agent.profileId || null : null,
          activeProfile: agent ? agent.activeProfile || null : null,
          contextLimit: agent ? Number(agent.contextLimit) || null : null,
          authority: agent ? agent.authority || null : null,
          tools: agent && Array.isArray(agent.tools) ? agent.tools : [],
          toolProtocol: agent ? agent.toolProtocol || null : null,
          modelStatus: agent && agent.modelAssignment && agent.modelAssignment.active ? agent.modelAssignment.active.status : null,
          preferredModel:
            agent && agent.modelAssignment && agent.modelAssignment.intendedDefault
              ? agent.modelAssignment.intendedDefault.name || null
              : null,
          hardwareStatus: agent ? agent.hardwareStatus || null : null,
          hardwareNote: agent ? agent.hardwareNote || null : null,
          ctx: status ? status.ctx || null : null,
          ctxShort: Boolean(status && status.ctxShort),
          transport: agent ? agent.transport || null : null,
          state: m.state || null,
          stateNote: m.stateNote || null,
          verifiedAt: m.verifiedAt || (agent ? agent.verifiedAt || null : null),
          readiness: status ? (status.ok ? 'ready' : 'unavailable') : 'unregistered',
          detail: status ? status.detail : agent ? agent.unavailableReason : 'no agent registered for this machine'
        };
      }),
      at: nowIso()
    });
    return true;
  }

  if (parts[0] === 'activity' && method === 'GET') {
    sendJson(res, 200, {
      activity: store.readActivity(Number(url.searchParams.get('limit')) || 120),
      at: nowIso()
    });
    return true;
  }

  if (parts[0] === 'approvals' && parts.length === 1 && method === 'GET') {
    const conversation = url.searchParams.get('conversation');
    const state = url.searchParams.get('state');
    const all = store.readApprovals();
    const pending = all.filter((a) => a.decision === 'pending');
    /* No conversation filter means every room: an operator watching one screen sees all gates. */
    const approvals = all.filter(
      (a) => (conversation ? a.conversation === conversation : true) && (state ? a.decision === state : true)
    );
    sendJson(res, 200, {
      approvals,
      pending: pending.map((a) => ({
        id: a.id,
        conversation: a.conversation,
        kind: a.kind,
        agentId: a.agentId || null,
        subject: a.subject,
        at: a.at || a.requestedAt || null
      })),
      pendingCount: pending.length
    });
    return true;
  }

  if (parts[0] === 'approvals' && parts.length === 2 && method === 'POST') {
    const body = await readBody(req);
    const decision = String(body.decision || '').toLowerCase();
    if (!['approve', 'deny'].includes(decision)) throw new LinkError('decision must be "approve" or "deny"', 400);
    const approval = link.decideApproval(parts[1], decision, body.note || '');
    let gate = null;
    let execution = null;
    let toolExecution = null;
    if (approval.decision === 'approved' && approval.kind === 'tool-call') {
      /* Exactly one tool call, with the arguments that were approved. No model turn is spent and
         no standing permission is created (writes only, and only when the operator asked). */
      toolExecution = await runApprovedToolCall({
        config,
        store,
        link,
        approval,
        workDir,
        grantWrites: body.grantWrites === true
      }).catch((err) => ({
        status: 'failed',
        error: err instanceof LinkError ? err.message : String(err && err.message)
      }));
    }
    if (approval.decision === 'approved') {
      if (approval.kind === 'external-agent-turn' && approval.agentId) {
        gate = link.grantGate(approval.conversation, approval.agentId, approval.id);
      }
      if (approval.kind === 'artifact-execution' && approval.artifactId) {
        const artifact = store.getArtifact(approval.artifactId);
        if (!artifact) throw new LinkError('artifact no longer exists', 404);
        execution = await executeArtifact(artifact);
        const summary = [
          `Operator executed ${artifact.name} (${artifact.id}) after approval ${approval.id}.`,
          `exit ${execution.exit}${execution.error ? ` — ${execution.error}` : ''} in ${execution.durationMs} ms.`,
          execution.stdout ? `stdout:\n${execution.stdout.trim()}` : 'stdout: (empty)',
          execution.stderr ? `stderr:\n${execution.stderr.trim()}` : ''
        ]
          .filter(Boolean)
          .join('\n');
        link.send({
          conversation: approval.conversation,
          sender: 'operator',
          recipient: approval.agentId || (link.agentById(approval.requestedBy) && approval.requestedBy !== 'link' ? approval.requestedBy : 'operator'),
          type: 'RESULT',
          content: summary,
          replyTo: artifact.messageId,
          artifacts: []
        });
      }
    }
    sendJson(res, 200, { approval, gate, execution, toolExecution });
    return true;
  }

  if (parts[0] === 'artifacts' && parts.length === 2 && method === 'GET') {
    const artifact = store.getArtifact(parts[1]);
    if (!artifact) throw new LinkError('artifact not found', 404);
    const file = store.artifactPath(artifact);
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch (err) {
      throw new LinkError('artifact payload is missing from disk', 410);
    }
    const textual = /^(text|json|python|javascript|markdown|csv|work-file)/.test(String(artifact.kind));
    res.writeHead(200, {
      'content-type': textual ? 'text/plain; charset=utf-8' : 'application/octet-stream',
      'cache-control': 'no-store',
      'x-artifact-sha256': artifact.sha256,
      'content-length': buf.length
    });
    res.end(buf);
    return true;
  }

  if (parts[0] === 'conversations' && parts.length === 1) {
    if (method === 'GET') {
      sendJson(res, 200, { conversations: store.listConversations() });
      return true;
    }
    if (method === 'POST') {
      const body = await readBody(req);
      const participants = Array.isArray(body.participants) ? body.participants.map(String) : [];
      if (participants.length < 2) throw new LinkError('a conversation needs at least two agent participants', 400);
      for (const id of participants) {
        const agent = link.agentById(id);
        if (!agent || agent.kind !== 'agent') throw new LinkError(`${id} is not an agent identity`, 400);
      }
      const mode = body.mode == null ? null : String(body.mode);
      if (mode !== null && mode !== 'labs') throw new LinkError('the only supported conversation mode is "labs"', 400);
      if (mode === 'labs' && !(config.tools && config.tools.labs && config.tools.labs.enabled === true)) {
        throw new LinkError('LABS rooms are disabled in this build', 409);
      }
      const conv = store.createConversation({
        topic: body.topic || 'Untitled conversation',
        participants,
        createdBy: 'operator',
        mode,
        /* Three selectable profiles, written once per room: absent/"standard" keeps the shipped
           prompt, true/"full" selects the full doctrine, "compact" the compact one. Any other
           value falls back to the shipped prompt. */
        handbook: body.handbook === 'compact' ? 'compact' : body.handbook === true || body.handbook === 'full',
        skill: body.skill ? String(body.skill) : null
      });
      store.appendActivity({
        kind: 'conversation-created',
        conversation: conv.id,
        topic: conv.topic,
        mode: conv.mode || null,
        participants: conv.participants
      });
      sendJson(res, 201, { conversation: conv, settings: conversationSettings(conv) });
      return true;
    }
  }

  if (parts[0] === 'conversations' && parts.length >= 2) {
    const id = parts[1];
    if (parts.length === 2 && method === 'GET') {
      sendJson(res, 200, conversationView(id));
      return true;
    }

    if (parts.length === 3 && parts[2] === 'messages' && method === 'POST') {
      const body = await readBody(req);
      const msg = link.send({
        conversation: id,
        sender: body.sender,
        recipient: body.recipient,
        type: body.type,
        content: body.content,
        artifacts: body.artifacts,
        replyTo: body.replyTo,
        ackOf: body.ackOf,
        depth: Number.isInteger(body.depth) ? body.depth : undefined,
        via: 'api'
      });
      sendJson(res, 201, { message: msg, budget: link.budgetOf(store.getConversation(id)) });
      return true;
    }

    if (parts.length === 4 && parts[2] === 'turns' && parts[3] === 'cancel' && method === 'POST') {
      const ctl = manualTurns.get(id);
      if (!ctl) throw new LinkError('no manual turn is running in this conversation', 404);
      ctl.abort();
      store.appendActivity({ kind: 'turn-cancel', conversation: id });
      sendJson(res, 200, { cancelled: true, conversation: id });
      return true;
    }

    if (parts.length === 3 && parts[2] === 'turns' && method === 'POST') {
      const body = await readBody(req);
      const agentId = String(body.agent || '');
      if (busy.has(id)) throw new LinkError('a turn is already running in this conversation', 409);
      /* Manual turns stay available; they simply do not run on top of an automatic run. */
      if (collab.isRunning(id)) throw new LinkError('an automatic collaboration is active in this conversation; pause or stop it before taking a manual turn', 409);
      busy.add(id);
      const ctl = new AbortController();
      manualTurns.set(id, ctl);
      try {
        const result = await runTurn({ config, store, link, conversationId: id, agentId, workDir, signal: ctl.signal });
        sendJson(res, result.status === 'awaiting-approval' ? 202 : 200, result);
      } finally {
        manualTurns.delete(id);
        busy.delete(id);
      }
      return true;
    }

    if (parts.length === 3 && parts[2] === 'execute' && method === 'POST') {
      const body = await readBody(req);
      const artifact = store.getArtifact(String(body.artifactId || ''));
      if (!artifact) throw new LinkError('artifact not found', 404);
      if (artifact.conversation !== id) throw new LinkError('artifact belongs to another conversation', 403);
      if (config.approvals && config.approvals.artifactExecution) {
        const existing = store
          .readApprovals()
          .find((a) => a.kind === 'artifact-execution' && a.artifactId === artifact.id && a.decision === 'pending');
        const sourceMessage = store.readMessages(id).messages.find((m) => m.id === artifact.messageId) || null;
        const producedBy = sourceMessage && sourceMessage.sender !== 'operator' ? sourceMessage.sender : null;
        const approval =
          existing ||
          link.requestApproval({
            conversation: id,
            kind: 'artifact-execution',
            agentId: producedBy,
            artifactId: artifact.id,
            requestedBy: producedBy || 'operator',
            subject: `Execute ${artifact.name} (${artifact.id})`,
            detail: `Running generated code is a consequential operation. Approving executes ${artifact.name} once with the local Python interpreter, in an isolated folder, with a ${Math.round(((config.execution && config.execution.timeoutMs) || 20000) / 1000)} s timeout.`
          });
        sendJson(res, 202, { status: 'awaiting-approval', approval, artifact: { id: artifact.id, name: artifact.name } });
        return true;
      }
      const execution = await executeArtifact(artifact);
      sendJson(res, 200, { status: 'executed', execution });
      return true;
    }

    if (parts.length === 3 && parts[2] === 'collaborate') {
      if (method === 'GET') {
        sendJson(res, 200, { collaboration: collab.stateOf(id) });
        return true;
      }
      if (method === 'POST') {
        const body = await readBody(req);
        const started = collab.start({
          conversationId: id,
          mode: body.mode || 'intro',
          agents: Array.isArray(body.agents) ? body.agents : null,
          objective: body.objective == null ? null : body.objective,
          coordinator: body.coordinator == null ? null : body.coordinator,
          assignments: body.assignments == null ? null : body.assignments,
          assembly: body.assembly == null ? null : body.assembly
        });
        sendJson(res, 202, { collaboration: started });
        return true;
      }
    }

    if (parts.length === 4 && parts[2] === 'collaborate' && method === 'POST') {
      const action = parts[3];
      if (action === 'stop') {
        const stopped = collab.stop(id);
        if (!stopped) throw new LinkError('no collaborative run exists in this conversation', 404);
        sendJson(res, 200, { collaboration: stopped });
        return true;
      }
      if (action === 'pause') {
        const paused = collab.pause(id);
        if (!paused) throw new LinkError('no automatic collaboration exists in this conversation', 404);
        sendJson(res, 200, { collaboration: paused });
        return true;
      }
      if (action === 'resume') {
        const resumed = collab.resume(id);
        if (!resumed) throw new LinkError('no automatic collaboration exists in this conversation', 404);
        sendJson(res, 202, { collaboration: resumed });
        return true;
      }
    }

    if (parts.length === 3 && parts[2] === 'close' && method === 'POST') {
      const conv = store.patchConversation(id, { state: 'closed' });
      if (!conv) throw new LinkError('conversation not found', 404);
      store.appendActivity({ kind: 'conversation-closed', conversation: id, topic: conv.topic });
      sendJson(res, 200, { conversation: conv });
      return true;
    }
  }

  return false;
}

function serveStatic(req, res, url) {
  const rel = url.pathname === '/' ? 'console.html' : url.pathname.replace(/^\/+/, '');
  const file = path.resolve(publicDir, rel);
  if (!file.startsWith(publicDir + path.sep)) {
    sendJson(res, 403, { error: 'forbidden' });
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const type =
      ext === '.html' ? 'text/html; charset=utf-8' : ext === '.js' ? 'text/javascript; charset=utf-8' : ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-length': buf.length });
    res.end(buf);
  });
}

const STARTED_AT = nowIso();

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  if (!url.pathname.startsWith('/api/')) {
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url);
    return sendJson(res, 405, { error: 'method not allowed' });
  }
  handleApi(req, res, url)
    .then((handled) => {
      if (!handled) sendJson(res, 404, { error: 'unknown endpoint' });
    })
    .catch((err) => {
      const status = err instanceof LinkError ? err.status : 500;
      sendJson(res, status, { error: err.message, status });
    });
});

function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, config.bind);
  });
}

(async () => {
  const free = await portFree(config.port);
  if (!free) {
    console.error(`port ${config.port} on ${config.bind} is already in use; Agent Link will not take over another process's port.`);
    process.exit(1);
  }
  /* One store, one serving process: refuse to start next to a live instance on the same data. */
  try {
    const { record, release } = acquireInstanceLock(dataDir, { port: config.port, version: config.version, host: config.bind });
    process.on('exit', release);
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.on(signal, () => {
        release();
        process.exit(0);
      });
    }
    storeLock = { record, release };
  } catch (err) {
    if (err.code !== 'ESTORELOCKED') throw err;
    console.error(`refusing to start: ${err.message}`);
    console.error('stop that process first, or give this instance its own dataDir');
    process.exit(1);
  }

  /* Anything a previous process left mid-turn is recorded as interrupted before this one serves. */
  const recovered = recoverInterruptedTurns({ config, store, link, log: (m) => console.log(m) });
  if (recovered.length) console.log(`startup recovery: ${recovered.length} conversation(s) reconciled; nothing was replayed`);
  server.listen(config.port, config.bind, async () => {
    console.log(`AI NATION · AERO AGENT LINK R1 — FLEET  v${config.version}`);
    console.log(`listening on http://${config.bind}:${config.port}   pid ${process.pid}`);
    console.log(`data ${dataDir}`);
    console.log(`work ${workDir}`);
    console.log('agents:');
    for (const a of config.agents) {
      console.log(`  ${String(a.id).padEnd(9)} ${String(a.kind).padEnd(7)} ${String(a.machine || '').padEnd(9)} ${a.adapter || '—'}`);
    }
    console.log(`fleet: ${(config.fleet || []).map((m) => m.machine).join(', ')}`);
    console.log(`approvals: externalAgentFirstTurn=${config.approvals.externalAgentFirstTurn} artifactExecution=${config.approvals.artifactExecution}`);
    console.log(`budgets: ${config.limits.maxTurnsPerAgent} turns/agent, ${config.limits.maxTurnsPerConversation} turns/conversation, ${config.limits.maxMessagesPerConversation} messages, delegation depth ${config.limits.maxDelegationDepth}`);
    const autoCollab = (config.collaborative && config.collaborative.auto) || {};
    console.log(`auto collaborate: ${autoCollab.enabled ? 'enabled' : 'disabled'} — ${autoCollab.maxTurnsPerRun} turns/run, ${autoCollab.maxTurnsPerAgentPerRun}/agent, ${autoCollab.concurrency} concurrent, task depth ${autoCollab.maxTaskDepth}`);
    const conversations = store.listConversations();
    console.log(`conversations on disk: ${conversations.length}; no agent runs automatically.`);
    const statuses = await adapterStatus();
    for (const s of statuses) console.log(`adapter ${s.agent}: ${s.ok ? 'ready' : 'unavailable'} — ${s.detail || ''}`);
  });
})();

function shutdown(signal) {
  console.log(`${signal}: closing Agent Link (no agent turns are resumed on restart).`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
