'use strict';

/**
 * LABS room recovery.
 *
 * The first six-agent run left three gaps: ASUS repeated its write and stopped at the overwrite
 * approval, MSI had no ASUS artifact to read, and Vale's read turn answered in prose. This driver
 * performs exactly those three operator actions in the same room and records what the service did.
 *
 *   node scripts/labs-recovery.js <roomId> <valeArtifactId>
 */

const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.AIN_LINK_BASE || 'http://127.0.0.1:8822/api/link';
const roomId = process.argv[2];
const valeSource = process.argv[3];
if (!roomId) throw new Error('usage: node scripts/labs-recovery.js <roomId> <valeArtifactId>');

const root = path.join(__dirname, '..');
const log = { room: roomId, startedAt: new Date().toISOString(), steps: [], errors: [] };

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
    /* bytes */
  }
  if (!res.ok) throw new Error(`${method} ${apiPath} → ${res.status}: ${text.slice(0, 300)}`);
  return { json, text };
}

const task = (agent, content) =>
  api('POST', `/conversations/${roomId}/messages`, { sender: 'operator', recipient: agent, type: 'TASK', content });

const turn = async (agent) => (await api('POST', `/conversations/${roomId}/turns`, { agent })).json;

const artifacts = async () => (await api('GET', `/conversations/${roomId}`)).json.artifacts || [];

function record(step) {
  log.steps.push(step);
  console.log(`${step.agent}: ${step.tool || step.kind} ${step.exit != null ? `exit ${step.exit}` : ''}${step.artifact ? ` → ${step.artifact.id} ${step.artifact.name}` : ''}`);
}

(async () => {
  /* 1. ASUS creates a new file: a new path in its own workspace, no approval. */
  const asusPath = `asus-note-b-${roomId.slice(-6)}.md`;
  const asusContent =
    '# ASUS · TUF Dash F15\n' +
    'role: fleet machine call-sign\n' +
    'machine: Core i7-11370H, RTX 3070 Laptop 8 GB, 14 GiB RAM\n' +
    'serving: Qwen3.5 4B Q4_K_M, ctx 4096\n' +
    `room: ${roomId}\n` +
    'recovery: second file after the first write was repeated\n';
  await task(
    'asus',
    `Call fs.write exactly once with path "${asusPath}" and exactly this content (keep every line):\n${asusContent}\n` +
      'Do not call fs.write again. After it returns, answer RESULT and call no other tool.'
  );
  const asusTurn = await turn('asus');
  const asusWrite = (asusTurn.turn.tools || []).find((t) => t.tool === 'fs.write');
  if (asusTurn.status !== 'ok' || !asusWrite || asusWrite.exit !== 0) {
    log.errors.push(`asus write: ${JSON.stringify({ status: asusTurn.status, tools: asusTurn.turn.tools || [] }).slice(0, 300)}`);
    throw new Error('asus did not create the recovery file');
  }
  const asusArtifact = (await artifacts()).find((a) => a.name === asusPath);
  if (!asusArtifact) throw new Error('asus wrote the file but no artifact was published');
  record({ agent: 'asus', kind: 'tool-call', tool: 'fs.write', exit: 0, artifact: asusArtifact, authorizedBy: asusWrite.authorizedBy });

  /* 2. MSI reads the ASUS artifact. */
  await task(
    'msi',
    `Call artifact.read with {"id":"${asusArtifact.id}"} and then answer RESULT quoting the first line you read. Do not call any other tool.`
  );
  const msiTurn = await turn('msi');
  const msiRead = (msiTurn.turn.tools || []).find((t) => t.tool === 'artifact.read');
  const msiMsg = (msiTurn.messages || []).find((m) => m.type === 'RESULT') || (msiTurn.messages || [])[0];
  record({ agent: 'msi', kind: 'tool-call', tool: 'artifact.read', exit: msiRead ? msiRead.exit : null, source: asusArtifact.id, reply: msiMsg ? String(msiMsg.content).slice(0, 240) : null });
  if (!msiRead || msiRead.exit !== 0) log.errors.push('msi did not read the ASUS artifact');

  /* 3. Vale reads Wren's artifact. */
  if (valeSource) {
    await task(
      'vale',
      `Your first output must be a tool call, not prose. Call artifact.read with {"id":"${valeSource}"}. After the tool result, answer RESULT quoting the first line you actually read.`
    );
    const valeTurn = await turn('vale');
    const valeRead = (valeTurn.turn.tools || []).find((t) => t.tool === 'artifact.read');
    const valeMsg = (valeTurn.messages || []).find((m) => m.type === 'RESULT') || (valeTurn.messages || [])[0];
    record({ agent: 'vale', kind: 'tool-call', tool: 'artifact.read', exit: valeRead ? valeRead.exit : null, source: valeSource, reply: valeMsg ? String(valeMsg.content).slice(0, 240) : null });
    if (!valeRead || valeRead.exit !== 0) log.errors.push('vale did not read the Wren artifact');
  }

  const finalArtifacts = await artifacts();
  log.artifacts = finalArtifacts.map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, sha256: a.sha256, origin: a.origin }));
  log.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'work', 'labs-recovery.json'), JSON.stringify(log, null, 2) + '\n');
  console.log(`artifacts in room: ${finalArtifacts.length}; errors: ${log.errors.length ? log.errors.join(' | ') : 'none'}`);
  if (log.errors.length) process.exitCode = 1;
})().catch((err) => {
  log.errors.push(String(err && err.message));
  log.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'work', 'labs-recovery.json'), JSON.stringify(log, null, 2) + '\n');
  console.error(`recovery failed: ${err && err.message}`);
  process.exitCode = 1;
});
