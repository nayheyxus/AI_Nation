'use strict';

/**
 * Collective Tools — LABS room demonstration over the running service.
 *
 * Six machines, one room opened with mode "labs". Each agent creates a new file in its own
 * scratch workspace with fs.write and no approval prompt, then reads another agent's published
 * artifact with artifact.read. Every record below comes from the HTTP service on 8822.
 *
 *   node scripts/labs-demo.js
 */

const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.AIN_LINK_BASE || 'http://127.0.0.1:8822/api/link';
const root = path.join(__dirname, '..');
const log = {
  base: BASE,
  startedAt: new Date().toISOString(),
  room: null,
  order: [],
  turns: [],
  artifacts: [],
  reads: [],
  approvals: [],
  errors: [],
  counts: null
};

async function api(method, apiPath, body) {
  const res = await fetch(`${BASE}${apiPath}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(310000)
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (err) {
    /* the artifact route returns bytes, not JSON */
  }
  if (!res.ok) throw new Error(`${method} ${apiPath} → ${res.status}: ${text.slice(0, 300)}`);
  return { json, text, headers: res.headers };
}

const NOTES = {
  atlas: {
    path: 'atlas-note.md',
    content:
      '# Atlas · DESKTOP\n' +
      'role: architect\n' +
      'machine: NVIDIA RTX 3080 Ti 12 GB, 48 GB RAM\n' +
      'serving: Qwen3.8 27B UD-IQ2_XXS, ctx 8192\n'
  },
  vale: {
    path: 'vale-note.md',
    content:
      '# Vale · X1\n' +
      'role: skeptic\n' +
      'machine: Ryzen AI 9 HX 370, Radeon 890M, 64 GB DDR5\n' +
      'serving: x1-local 8B, ctx 4096\n'
  },
  wren: {
    path: 'wren-note.md',
    content:
      '# Wren · MAC\n' +
      'role: proposer\n' +
      'machine: Apple M1, 16 GB unified memory, MLX / Metal\n' +
      'serving: Qwen3 4B MLX, ctx 4096\n'
  },
  scholar: {
    path: 'scholar-note.md',
    content:
      '# Scholar · FAT MAN (DELL R720xd)\n' +
      'role: analyst\n' +
      'machine: 2× Xeon E5-2660 v2, 256 GB RAM, no NVIDIA GPU\n' +
      'serving: gpt-oss-120b on CPU, ctx 8192\n'
  },
  msi: {
    path: 'msi-note.md',
    content:
      '# MSI · GP66\n' +
      'role: fleet machine call-sign\n' +
      'machine: Core i7-10870H, RTX 3080 Laptop 8 GB, 30 GiB RAM\n' +
      'serving: Qwen3.5 4B Q4_K_M, ctx 4096\n'
  },
  asus: {
    path: 'asus-note.md',
    content:
      '# ASUS · TUF Dash F15\n' +
      'role: fleet machine call-sign\n' +
      'machine: Core i7-11370H, RTX 3070 Laptop 8 GB, 14 GiB RAM\n' +
      'serving: Qwen3.5 4B Q4_K_M, ctx 4096\n'
  }
};

const ORDER = ['atlas', 'vale', 'wren', 'scholar', 'msi', 'asus'];

const sendTask = (room, agent, content) =>
  api('POST', `/conversations/${room}/messages`, { sender: 'operator', recipient: agent, type: 'TASK', content });

const runTurn = async (room, agent) => (await api('POST', `/conversations/${room}/turns`, { agent })).json;

const roomArtifacts = async (room) => (await api('GET', `/conversations/${room}`)).json.artifacts || [];

function toolsOf(result) {
  return (result && result.turn && Array.isArray(result.turn.tools) ? result.turn.tools : []).filter(Boolean);
}

function describeTools(records) {
  return records.map((t) => `${t.tool} exit ${t.exit}${t.artifacts && t.artifacts.length ? ` → ${t.artifacts.map((a) => a.name).join(', ')}` : ''}`);
}

/** One agent turn, with at most one operator nudge when the model answers without acting. */
async function act(room, agent, message, nudge, wanted) {
  await sendTask(room, agent, message);
  let result = await runTurn(room, agent);
  let record = {
    agent,
    at: new Date().toISOString(),
    status: result.status,
    tools: toolsOf(result).map((t) => ({ tool: t.tool, exit: t.exit, authorizedBy: t.authorizedBy, denied: t.denied, refused: t.refused, artifacts: t.artifacts }))
  };
  log.turns.push(record);
  if (result.status === 'awaiting-approval') {
    log.approvals.push({ agent, tool: result.approval.tool, args: result.approval.args });
    throw new Error(`${agent} unexpectedly needed approval for ${result.approval.tool}`);
  }
  if (!toolsOf(result).some(wanted)) {
    await sendTask(room, agent, nudge);
    result = await runTurn(room, agent);
    record = {
      agent,
      at: new Date().toISOString(),
      nudged: true,
      status: result.status,
      tools: toolsOf(result).map((t) => ({ tool: t.tool, exit: t.exit, authorizedBy: t.authorizedBy, denied: t.denied, refused: t.refused, artifacts: t.artifacts }))
    };
    log.turns.push(record);
    if (result.status === 'awaiting-approval') {
      log.approvals.push({ agent, tool: result.approval.tool, args: result.approval.args });
      throw new Error(`${agent} unexpectedly needed approval for ${result.approval.tool}`);
    }
  }
  return result;
}

(async () => {
  const created = await api('POST', '/conversations', {
    topic: 'LABS: six machines create and inspect shared artifacts',
    participants: ORDER,
    mode: 'labs'
  });
  const room = created.json.conversation;
  log.room = { id: room.id, topic: room.topic, mode: room.mode, labs: room.labs, participants: room.participants };
  console.log(`room ${room.id} mode=${room.mode} participants=${room.participants.join(', ')}`);

  /* Phase 1 — every agent creates a new file in its own workspace, no approval. Paths carry the
     room suffix so a repeated demonstration never collides with a file an earlier room created. */
  for (const agent of ORDER) {
    const suffix = room.id.slice(-6);
    const note = { ...NOTES[agent], path: `${agent}-note-${suffix}.md`, content: `${NOTES[agent].content}room: ${room.id}\n` };
    console.log(`${agent}: fs.write ${note.path}`);
    try {
      await act(
        room.id,
        agent,
        `Call fs.write with path "${note.path}" and exactly this content (keep every line and character):\n${note.content}\nCall the tool now; do not reply in prose first. After the tool returns, answer RESULT and do not call any other tool.`,
        `You answered without calling a tool. Call fs.write now with path "${note.path}" and exactly the content the operator gave you, then answer RESULT without calling another tool.`,
        (t) => t.tool === 'fs.write' && t.exit === 0
      );
    } catch (err) {
      log.errors.push(`${agent} create failed: ${String(err && err.message).slice(0, 300)}`);
      console.log(`  !! ${agent}: ${String(err && err.message).slice(0, 160)}`);
      continue;
    }
    const artifacts = await roomArtifacts(room.id);
    const artifact = artifacts.find((a) => a.name === note.path);
    if (!artifact) {
      log.errors.push(`${agent} produced no ${note.path} artifact`);
      console.log(`  !! no artifact for ${agent}`);
      continue;
    }
    const body = await api('GET', `/artifacts/${artifact.id}`);
    log.artifacts.push({
      agent,
      id: artifact.id,
      name: artifact.name,
      bytes: artifact.bytes,
      sha256: artifact.sha256,
      origin: artifact.origin,
      messageId: artifact.messageId,
      content: body.text
    });
    console.log(`  artifact ${artifact.id} ${artifact.bytes} B sha256 ${artifact.sha256.slice(0, 16)}… origin ${artifact.origin}`);
  }

  /* Phase 2 — every agent reads another agent's artifact. */
  for (let i = 0; i < ORDER.length; i += 1) {
    const reader = ORDER[i];
    const source = log.artifacts.find((a) => a.agent === ORDER[(i + 1) % ORDER.length]);
    if (!source) {
      log.errors.push(`${reader} had no artifact to read`);
      continue;
    }
    console.log(`${reader}: artifact.read ${source.id} (${source.agent})`);
    let result;
    try {
      result = await act(
        room.id,
        reader,
        `Call artifact.read with {"id":"${source.id}"} and then answer RESULT quoting the first line you actually read.`,
        `Call artifact.read with {"id":"${source.id}"} now, then answer RESULT with the first line the tool returned.`,
        (t) => t.tool === 'artifact.read' && t.exit === 0
      );
    } catch (err) {
      log.errors.push(`${reader} read failed: ${String(err && err.message).slice(0, 300)}`);
      console.log(`  !! ${reader}: ${String(err && err.message).slice(0, 160)}`);
      continue;
    }
    const read = toolsOf(result).find((t) => t.tool === 'artifact.read');
    const message = (result.messages && result.messages[0]) || null;
    log.reads.push({
      reader,
      source: source.agent,
      artifactId: source.id,
      ran: Boolean(read),
      exit: read ? read.exit : null,
      reply: message ? String(message.content).slice(0, 300) : null
    });
    if (!read) log.errors.push(`${reader} did not run artifact.read`);
  }

  const view = (await api('GET', `/conversations/${room.id}`)).json;
  log.approvals = view.approvals || [];
  const activity = (await api('GET', '/activity?limit=400')).json.activity || [];
  const counts = {};
  for (const a of activity.filter((x) => x.conversation === room.id)) counts[a.kind] = (counts[a.kind] || 0) + 1;
  log.counts = counts;
  log.messages = view.messages.map((m) => ({
    seq: m.seq, sender: m.sender, recipient: m.recipient, type: m.type,
    artifacts: (m.artifacts || []).map((a) => a.id), content: String(m.content).slice(0, 200)
  }));
  log.finishedAt = new Date().toISOString();

  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'EVIDENCE-LABS.json'), JSON.stringify(log, null, 2) + '\n');

  console.log('');
  console.log(`artifacts: ${log.artifacts.length}/6 · reads: ${log.reads.filter((r) => r.ran).length}/6 · approvals requested: ${log.approvals.length}`);
  console.log(`activity: ${Object.entries(counts).filter(([k]) => k.startsWith('tool')).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  console.log(`evidence docs/EVIDENCE-LABS.json`);
  if (log.errors.length) {
    console.log(`limitations: ${log.errors.join(' | ')}`);
    process.exitCode = 1;
  }
})().catch((err) => {
  log.errors.push(String(err && err.message));
  log.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'EVIDENCE-LABS.json'), JSON.stringify(log, null, 2) + '\n');
  console.error(`labs demo failed: ${err && err.message}`);
  process.exitCode = 1;
});
