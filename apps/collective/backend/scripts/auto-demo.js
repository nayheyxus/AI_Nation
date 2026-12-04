'use strict';

/**
 * Automatic collaboration — live project over the running service.
 *
 * One operator objective, one LABS project room, no manual turn clicks: the coordinator delegates
 * with TASK messages, the recipients' turns are scheduled by the conversation itself, their files
 * become shared artifacts, and the coordinator assembles the deliverable.
 *
 * The script also exercises the boundaries a real operator needs:
 *   - a manual turn is refused while the automatic run is live (manual is an alternative, not a
 *     second driver),
 *   - pause holds the run and resume continues the same project,
 *   - nothing executable is approved: the run records approvals it will not take.
 *
 *   node scripts/auto-demo.js
 */

const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.AIN_LINK_BASE || 'http://127.0.0.1:8822/api/link';
const root = path.join(__dirname, '..');
const OUT = path.join(root, 'work', 'auto-run.json');

const COORDINATOR = process.env.AIN_AUTO_COORDINATOR || 'atlas';
const PARTICIPANTS = (process.env.AIN_AUTO_PARTICIPANTS || 'atlas,vale,msi').split(',').map((s) => s.trim()).filter(Boolean);
const OBJECTIVE =
  process.env.AIN_AUTO_OBJECTIVE ||
  'FLEET NOTE PROJECT, two workers and one coordinator. In your first reply send exactly two TASK messages and write no files yourself: ' +
    'TASK to vale — "write vale.md, one markdown line: role and machine of the X1"; ' +
    'TASK to msi — "write msi.md, one markdown line: role and machine of the MSI GP66". ' +
    'Both workers must call fs.write and then answer you with type RESULT. Then assemble both files into deliverable.md for the operator.';

const log = {
  base: BASE,
  startedAt: new Date().toISOString(),
  version: null,
  room: null,
  objective: OBJECTIVE,
  participants: PARTICIPANTS,
  coordinator: COORDINATOR,
  manualTurnDuringRun: null,
  pause: null,
  resume: null,
  states: [],
  final: null,
  messages: [],
  artifacts: [],
  counts: null,
  errors: [],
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
    /* the artifact route returns bytes */
  }
  return { status: res.status, ok: res.ok, json, text };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function state(room) {
  const res = await api('GET', `/conversations/${room}/collaborate`);
  if (!res.ok) throw new Error(`GET collaborate → ${res.status}: ${res.text.slice(0, 200)}`);
  return res.json.collaboration;
}

async function waitFor(room, predicate, { timeoutMs = 900000, everyMs = 4000 } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await state(room);
    log.states.push({
      at: new Date().toISOString(),
      status: last.status,
      phase: last.phase,
      runTurns: last.runTurns,
      queued: (last.queued || []).map((q) => q.agent),
      running: last.running || []
    });
    if (predicate(last)) return last;
    await sleep(everyMs);
  }
  return last;
}

(async () => {
  const health = await api('GET', '/health');
  if (!health.ok) throw new Error(`health → ${health.status}`);
  log.version = health.json.version;
  console.log(`service ${health.json.version} pid ${health.json.pid}`);

  const created = await api('POST', '/conversations', {
    topic: 'COLLECTIVE · automatic collaboration · fleet note',
    participants: PARTICIPANTS,
    mode: 'labs'
  });
  if (!created.ok) throw new Error(`create room → ${created.status}: ${created.text.slice(0, 300)}`);
  const room = created.json.conversation.id;
  log.room = { id: room, topic: created.json.conversation.topic, mode: created.json.conversation.mode, participants: created.json.conversation.participants };
  console.log(`room ${room} (${created.json.conversation.mode})`);

  const started = await api('POST', `/conversations/${room}/collaborate`, {
    mode: 'auto',
    objective: OBJECTIVE,
    coordinator: COORDINATOR
  });
  if (!started.ok) throw new Error(`start auto → ${started.status}: ${started.text.slice(0, 600)}`);
  console.log(`auto run started: coordinator ${started.json.collaboration.coordinator}, budget ${started.json.collaboration.runTurnsBudget} turns`);

  /* Manual turns are an alternative, never a second driver on top of a live run. */
  const manual = await api('POST', `/conversations/${room}/turns`, { agent: PARTICIPANTS.find((p) => p !== COORDINATOR) || 'vale' });
  if (manual.status !== 409) log.errors.push(`manual turn during a live run returned ${manual.status}, expected 409`);
  log.manualTurnDuringRun = { status: manual.status, error: manual.json && manual.json.error ? manual.json.error : null };
  console.log(`manual turn during run → ${manual.status} ${log.manualTurnDuringRun.error || ''}`);

  /* Pause and resume the same project. */
  await sleep(2500);
  const paused = await api('POST', `/conversations/${room}/collaborate/pause`);
  log.pause = { status: paused.status, reached: null, atTurns: paused.json && paused.json.collaboration ? paused.json.collaboration.runTurns : null };
  const held = await waitFor(room, (s) => s.status !== 'running', { timeoutMs: 120000, everyMs: 1000 });
  log.pause.reached = held ? held.status : 'no answer';
  log.pause.heldAtTurns = held ? held.runTurns : null;
  console.log(`pause → ${log.pause.reached} at ${log.pause.heldAtTurns} turns`);

  const resumed = await api('POST', `/conversations/${room}/collaborate/resume`);
  log.resume = { status: resumed.status };
  console.log(`resume → ${resumed.status}`);

  const final = await waitFor(room, (s) => s.status !== 'running' && s.status !== 'paused');
  log.final = final;
  console.log(`final: ${final.status} · runTurns ${final.runTurns}/${final.runTurnsBudget} · phase ${final.phase}`);
  if (final.note) console.log(`note: ${final.note}`);
  for (const s of final.skipped || []) console.log(`  skipped ${s.agent}: ${String(s.reason).slice(0, 200)}`);
  for (const c of final.completed || []) console.log(`  turn ${c.agent} (${c.phase}) → ${c.messages.map((m) => `${m.type}>${m.to}`).join(', ')}`);

  const view = await api('GET', `/conversations/${room}`);
  if (!view.ok) throw new Error(`view → ${view.status}`);
  log.messages = (view.json.messages || []).map((m) => ({
    seq: m.seq,
    sender: m.sender,
    recipient: m.recipient,
    type: m.type,
    content: String(m.content).slice(0, 600),
    artifacts: (m.artifacts || []).map((a) => ({ id: a.id, name: a.name, bytes: a.bytes })),
    via: m.via || null,
    depth: m.depth == null ? null : m.depth
  }));
  log.artifacts = (view.json.artifacts || []).map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, sha256: a.sha256, origin: a.origin, messageId: a.messageId }));
  log.counts = {
    messages: log.messages.length,
    artifacts: log.artifacts.length,
    turns: view.json.budget.turns.used,
    turnsMax: view.json.budget.turns.max,
    contributors: [...new Set(log.messages.filter((m) => m.sender !== 'operator').map((m) => m.sender))]
  };

  /* Read the assembled deliverable back over HTTP, so the evidence is the artifact a reader sees. */
  const deliverable = log.artifacts.find((a) => /deliverable/i.test(a.name));
  if (deliverable) {
    const bytes = await api('GET', `/artifacts/${deliverable.id}`);
    log.deliverable = { id: deliverable.id, name: deliverable.name, status: bytes.status, sha256: bytes.headers.get('x-artifact-sha256'), text: bytes.text.slice(0, 2000) };
    console.log(`deliverable ${deliverable.id} "${deliverable.name}" ${deliverable.bytes} B sha256 ${String(deliverable.sha256).slice(0, 12)}`);
  }

  log.endedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `${JSON.stringify(log, null, 2)}\n`);
  console.log(`record → ${OUT}`);
  console.log(
    `summary: ${log.counts.messages} messages, ${log.counts.artifacts} artifacts, ${log.counts.turns}/${log.counts.turnsMax} turns, contributors ${log.counts.contributors.join(', ')}`
  );
})().catch((err) => {
  log.errors.push(String(err && err.message));
  log.endedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `${JSON.stringify(log, null, 2)}\n`);
  console.error(`FAILED: ${err && err.message}`);
  process.exit(1);
});
