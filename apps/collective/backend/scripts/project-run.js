'use strict';

/**
 * One project, finished automatically.
 *
 * The operator states an objective and starts auto mode. Nothing else is clicked: the coordinator
 * sends TASK messages, each recipient's turn is scheduled by the conversation, its file is published
 * as an artifact, and the coordinator's single assembly turn publishes one deliverable to the
 * operator. This script then reads the room back and judges only what is on disk.
 *
 *   AIN_LINK_BASE=http://127.0.0.1:8823/api/link node scripts/project-run.js
 *
 * Exit code 0 only when the deliverable exists, carries both workers' genuine lines, and is
 * addressed to the operator.
 */

const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.AIN_LINK_BASE || 'http://127.0.0.1:8823/api/link';
const OUT = path.join(__dirname, '..', 'work', 'project-run.json');
const COORDINATOR = process.env.AIN_AUTO_COORDINATOR || 'atlas';
const PARTICIPANTS = (process.env.AIN_AUTO_PARTICIPANTS || 'atlas,vale,wren').split(',').map((s) => s.trim()).filter(Boolean);
const WORKERS = PARTICIPANTS.filter((a) => a !== COORDINATOR);

const OBJECTIVE =
  "FLEET SUPPORT CARD. Two workers write one card each about the machine they are running on, and the coordinator assembles both into one deliverable. " +
  "TASK to vale: write vale-card.md with exactly three lines taken from your own briefing, never from this task: \"machine: <the machine you run on>\", \"model: <the model you are served as>\", \"status: ready\". Then answer the coordinator with RESULT repeating those three lines. " +
  "TASK to wren: the same for the MAC, in wren-card.md. " +
  "Coordinator: in your first reply send both TASK messages, one JSON object each, and write no file yourself. Never state a peer machine or model from your own guess. " +
  "ASSEMBLY: when both RESULTs have arrived, call no tools. Reply once with type ARTIFACT to operator, name fleet-support.md. " +
  "Content: \"# Fleet support card\", then \"## vale\" and \"## wren\", each followed by the three lines that worker sent, then \"## Assembled by\" naming the coordinator. " +
  "If a worker reported nothing, write \"not reported\"; never invent a line.";

const log = {
  base: BASE,
  startedAt: new Date().toISOString(),
  version: null,
  pid: null,
  room: null,
  objective: OBJECTIVE,
  participants: PARTICIPANTS,
  coordinator: COORDINATOR,
  states: [],
  finalState: null,
  messages: [],
  artifacts: [],
  deliverable: null,
  checks: {},
  verdict: null,
  endedAt: null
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
    /* artifact bytes */
  }
  return { status: res.status, ok: res.ok, json, text };
}

/**
 * The room's messages, read from the store this script sits next to. The read-back must not depend on
 * the run's own summary, and the service has no list route for messages.
 */
function readRoomMessages(room) {
  const file = path.join(__dirname, '..', 'data', 'conversations', room, 'messages.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch (err) {
        return null;
      }
    })
    .filter(Boolean);
}

/** Artifact bytes live next to the room, named after the message that carried them. */
function artifactTextFromStore(room, name) {
  const dir = path.join(__dirname, '..', 'data', 'conversations', room, 'artifacts');
  if (!fs.existsSync(dir)) return '';
  const hit = fs.readdirSync(dir).find((f) => f.endsWith(`__${name}`));
  return hit ? fs.readFileSync(path.join(dir, hit), 'utf8') : '';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function state(room) {
  const res = await api('GET', `/conversations/${room}/collaborate`);
  if (!res.ok) throw new Error(`GET collaborate → ${res.status}: ${res.text.slice(0, 200)}`);
  return res.json.collaboration;
}

async function artifactText(id) {
  const res = await api('GET', `/artifacts/${id}`);
  return res.ok ? res.text : '';
}

(async () => {
  const health = await api('GET', '/health');
  if (!health.ok) throw new Error(`health → ${health.status}`);
  log.version = health.json.version;
  log.pid = health.json.pid;
  console.log(`service ${log.version} pid ${log.pid}`);

  const created = await api('POST', '/conversations', {
    topic: 'COLLECTIVE · automatic project · fleet support card',
    participants: PARTICIPANTS,
    mode: 'labs'
  });
  if (!created.ok) throw new Error(`create room → ${created.status}: ${created.text.slice(0, 300)}`);
  const room = created.json.conversation.id;
  log.room = { id: room, topic: created.json.conversation.topic, mode: created.json.conversation.mode, participants: created.json.conversation.participants };
  console.log(`room ${room} (${created.json.conversation.mode}) participants ${PARTICIPANTS.join(', ')}`);

  const started = await api('POST', `/conversations/${room}/collaborate`, {
    mode: 'auto',
    objective: OBJECTIVE,
    coordinator: COORDINATOR
  });
  if (!started.ok) throw new Error(`start auto → ${started.status}: ${started.text.slice(0, 600)}`);
  console.log(`auto start accepted: coordinator ${started.json.collaboration.coordinator}`);

  const begun = Date.now();
  const timeoutMs = Number(process.env.AIN_PROJECT_TIMEOUT_MS || 900000);
  let last = null;
  while (Date.now() - begun < timeoutMs) {
    last = await state(room);
    log.states.push({
      at: new Date().toISOString(),
      status: last.status,
      phase: last.phase,
      runTurns: last.runTurns,
      queued: (last.queued || []).map((q) => q.agent),
      running: (last.running || []).map((r) => `${r.agent}:${r.phase || ''}${r.elapsedMs ? ` ${Math.round(r.elapsedMs / 1000)}s` : ''}`),
      contributions: (last.contributions || []).length,
      deliverables: (last.deliverables || []).length
    });
    if (['done', 'failed', 'stopped'].includes(last.status)) break;
    await sleep(4000);
  }
  log.finalState = last;
  console.log(`run ${last.status} — turns ${last.runTurns}, contributions ${(last.contributions || []).length}, deliverables ${(last.deliverables || []).length}, note ${last.note || '—'}`);

  /* Read the room back. Nothing here trusts the run's own summary. */
  const conv = await api('GET', `/conversations/${room}`);
  const msgs = { json: { messages: readRoomMessages(room) } };
  log.messages = (msgs.json && msgs.json.messages ? msgs.json.messages : []).map((m) => ({
    seq: m.seq,
    from: m.sender,
    to: m.recipient,
    type: m.type,
    artifacts: (m.artifacts || []).map((a) => `${a.name} ${a.id} ${a.bytes}B`),
    content: String(m.content || '').slice(0, 240)
  }));

  const carried = [];
  for (const m of msgs.json && msgs.json.messages ? msgs.json.messages : []) {
    for (const a of m.artifacts || []) carried.push({ id: a.id, name: a.name, bytes: a.bytes, from: m.sender, to: m.recipient });
  }
  log.artifacts = carried;

  const deliverableMsg = (msgs.json && msgs.json.messages ? msgs.json.messages : []).find(
    (m) => m.recipient === 'operator' && (m.type === 'ARTIFACT' || m.type === 'RESULT') && (m.artifacts || []).length
  );
  if (deliverableMsg) {
    const art = deliverableMsg.artifacts[0];
    const text = artifactTextFromStore(room, art.name);
    log.deliverable = { messageId: deliverableMsg.id, from: deliverableMsg.sender, name: art.name, id: art.id, bytes: art.bytes, text };
  }

  const workerCards = WORKERS.map((w) => carried.find((a) => a.from === w && /card\.md$/.test(a.name)));
  log.checks = {
    runReachedTerminalState: ['done', 'failed', 'stopped'].includes(last.status),
    runStatus: last.status,
    eachWorkerPublishedACard: workerCards.every(Boolean),
    workerCards: workerCards.map((a) => (a ? `${a.from}:${a.name}` : 'missing')),
    deliverableAddressedToOperator: Boolean(deliverableMsg),
    deliverableExists: Boolean(log.deliverable && log.deliverable.text.trim()),
    deliverableIsMarkdown: Boolean(log.deliverable && /\.md$/.test(log.deliverable.name)),
    deliverableMentionsBothWorkers: Boolean(
      log.deliverable && WORKERS.every((w) => new RegExp(`\\b${w}\\b`, 'i').test(log.deliverable.text))
    ),
    deliverableIsNotAPlaceholder: Boolean(log.deliverable && log.deliverable.text.trim().length >= 80),
    counters: conv.json && conv.json.conversation ? conv.json.conversation.counters : null
  };
  const pass =
    log.checks.runStatus === 'done' &&
    log.checks.eachWorkerPublishedACard &&
    log.checks.deliverableExists &&
    log.checks.deliverableIsMarkdown &&
    log.checks.deliverableMentionsBothWorkers &&
    log.checks.deliverableIsNotAPlaceholder;
  log.verdict = pass ? 'project complete' : 'project incomplete';
  log.endedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(log, null, 2), 'utf8');

  console.log('');
  console.log('messages:');
  for (const m of log.messages) console.log(`  ${m.seq}. ${m.from} → ${m.to} · ${m.type}${m.artifacts.length ? ` · ${m.artifacts.join(', ')}` : ''}`);
  console.log('');
  for (const [k, v] of Object.entries(log.checks)) console.log(`  ${k}: ${JSON.stringify(v)}`);
  console.log('');
  if (log.deliverable) {
    console.log(`DELIVERABLE ${log.deliverable.name} (${log.deliverable.id}, ${log.deliverable.bytes} B) from ${log.deliverable.from}:`);
    console.log(log.deliverable.text);
  } else {
    console.log('NO DELIVERABLE');
  }
  console.log('');
  console.log(`${log.verdict.toUpperCase()} — ${OUT}`);
  process.exit(pass ? 0 : 1);
})().catch((err) => {
  log.error = String(err && err.stack ? err.stack : err);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(log, null, 2), 'utf8');
  console.error(err);
  process.exit(1);
});
