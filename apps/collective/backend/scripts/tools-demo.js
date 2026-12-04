'use strict';

/**
 * Collective Tools — physical demonstration.
 *
 * One room on the real fleet. Atlas (DESKTOP, 27B) writes a file with fs.write, the operator
 * approves that exact call, atlas runs an approved command over it, and vale (X1, 4B, read-only)
 * reads atlas's published artifact with artifact.read from a different machine.
 *
 * Nothing is invented: every tool call here is a structured call returned by a serving endpoint,
 * and every number in the evidence comes from the records this run wrote.
 *
 *   node scripts/tools-demo.js
 */

const fs = require('node:fs');
const path = require('node:path');
const { createStore } = require('../lib/store');
const { createLink } = require('../lib/link');
const { runTurn, runApprovedToolCall } = require('../lib/turn');

const root = path.join(__dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
const workDir = path.resolve(root, config.workDir || 'work');
const dataDir = path.resolve(root, config.dataDir || 'data');

const store = createStore({ dataDir });
const link = createLink({ config, store, workDir });
const sixIds = config.agents.filter((a) => a.kind === 'agent').map((a) => a.id);
const log = { at: new Date().toISOString(), steps: [], approvals: [], artifacts: [], reads: [], errors: [] };

const say = (line) => console.log(line);

function record(step) {
  log.steps.push(step);
  say(
    `  ${step.step}. ${step.agent} ${step.kind}` +
      (step.tool ? ` ${step.tool}` : '') +
      (step.decision ? ` [${step.decision}]` : '') +
      (step.exit != null ? ` exit ${step.exit}` : '') +
      (step.durationMs != null ? ` ${step.durationMs} ms` : '') +
      (step.note ? ` — ${step.note}` : '')
  );
}

/** Drive one agent until it answers; approve each tool call the operator would approve. */
async function drive(agentId, { message, nudge, maxRounds = 4, stopAfterApproval = false } = {}) {
  if (message) link.send({ conversation: conv.id, sender: 'operator', recipient: agentId, type: 'TASK', content: message });
  let nudged = false;
  for (let round = 0; round < maxRounds; round += 1) {
    const res = await runTurn({ config, store, link, conversationId: conv.id, agentId, workDir });
    if (res.status === 'ok') {
      const ran = res.turn.tools || [];
      for (const t of ran) {
        record({
          step: log.steps.length + 1,
          agent: agentId,
          kind: t.refused ? 'tool-refused' : t.denied ? 'tool-denied' : 'tool-call',
          tool: t.tool,
          decision: t.authorizedBy || (t.denied ? 'deny' : t.refused ? 'refused' : undefined),
          exit: t.exit,
          durationMs: t.durationMs,
          artifacts: t.artifacts,
          note: t.denied || t.refused || undefined
        });
      }
      if (ran.length || !nudge) return res;
      if (nudged) {
        log.errors.push(`${agentId} answered without calling a tool twice; that turn is recorded as it was`);
        return res;
      }
      nudged = true;
      link.send({ conversation: conv.id, sender: 'operator', recipient: agentId, type: 'TASK', content: nudge });
      say(`  · ${agentId} answered without a tool call; the operator repeated the instruction once`);
      continue;
    }
    if (res.status !== 'awaiting-approval') throw new Error(`unexpected turn status ${res.status}`);

    const approval = res.approval;
    log.approvals.push({ id: approval.id, tool: approval.tool, args: approval.args, argsHash: approval.argsHash, decision: 'approved' });
    say(`  · approval ${approval.id}: ${approval.tool} by ${agentId} (hash ${String(approval.argsHash).slice(0, 12)}…)`);
    const decided = link.decideApproval(approval.id, 'approve', 'operator approved in the Collective Tools demonstration');
    const run = await runApprovedToolCall({
      config, store, link, approval: decided, workDir,
      grantWrites: approval.tool === 'fs.write'
    });
    record({
      step: log.steps.length + 1,
      agent: agentId,
      kind: 'approved-execution',
      tool: run.tool,
      decision: `approved ${approval.id}`,
      exit: run.exit,
      durationMs: run.durationMs,
      artifacts: run.artifacts
    });
    if (stopAfterApproval) return { status: 'executed', toolRun: run, approval };
  }
  throw new Error(`${agentId} did not finish within ${maxRounds} rounds`);
}

const conv = store.createConversation({
  topic: 'Collective tools: approved execution and a shared artifact',
  participants: sixIds
});
say(`room ${conv.id} · participants ${sixIds.join(', ')}`);

const CSV =
  'machine,agent,model\n' +
  'DESKTOP,atlas,Qwen3.8-27B-UD-IQ2_XXS.gguf\n' +
  'X1,vale,x1-local\n' +
  'MAC,wren,ai-nation-qwen3-4b-mlx\n' +
  'FAT MAN,scholar,gpt-oss-120b\n' +
  'MSI,msi,msi-qwen3.5-4b\n' +
  'ASUS,asus,Qwen3.5-4B-Q4_K_M.gguf\n';

(async () => {
  /* 1. atlas writes a file with its own tool call. */
  say('atlas (DESKTOP, 27B) — fs.write');
  await drive('atlas', {
    stopAfterApproval: true,
    message:
      'Call fs.write with path "fleet.csv" and exactly this content (7 lines, no changes):\n' + CSV + '\nCall the tool now. Do not reply in prose first.',
    nudge: 'You answered without calling a tool. Call fs.write now with path "fleet.csv" and the seven lines the operator gave you.'
  });

  const produced = store.readArtifacts().filter((a) => a.conversation === conv.id);
  const csv = produced.find((a) => a.name === 'fleet.csv');
  if (!csv) {
    log.errors.push('atlas produced no fleet.csv artifact; the command and read phases were skipped');
    throw new Error('no fleet.csv artifact was produced');
  }
  const csvBytes = fs.readFileSync(store.artifactPath(csv));
  log.artifacts.push({
    id: csv.id, name: csv.name, bytes: csv.bytes, sha256: csv.sha256,
    origin: csv.origin, messageId: csv.messageId, path: store.artifactPath(csv),
    content: csvBytes.toString('utf8')
  });
  say(`  artifact ${csv.id} "${csv.name}" ${csv.bytes} B sha256 ${csv.sha256.slice(0, 16)}… origin ${csv.origin}`);

  /* 2. atlas runs code over that file — a second, separate approval. */
  say('atlas (DESKTOP, 27B) — python.run');
  const commandRun = await drive('atlas', {
    stopAfterApproval: true,
    message:
      'Now call python.run with exactly this code: print(len(open("fleet.csv").read().strip().splitlines())) ' +
      'It counts the lines in the fleet.csv you just wrote. Call the tool now.',
    nudge: 'Call python.run now with code print(len(open("fleet.csv").read().strip().splitlines())) and nothing else.'
  });
  say(`  python.run exit ${commandRun.toolRun ? commandRun.toolRun.exit : 'n/a'}`);

  /* 3. vale, read-only on another machine, reads atlas's artifact. */
  say('vale (X1, 4B, read-only) — artifact.read');
  const valeTurn = await drive('vale', {
    message:
      `Atlas published ${csv.id} "${csv.name}" in this room. Call artifact.read with {"id":"${csv.id}"} and then answer RESULT ` +
      'quoting the header line and the number of data rows you actually read.',
    nudge: `Call artifact.read with {"id":"${csv.id}"} now, then answer RESULT with what the tool returned.`
  });

  const valeRead = (valeTurn.turn.tools || []).find((t) => t.tool === 'artifact.read');
  log.reads.push({
    reader: 'vale',
    producer: 'atlas',
    artifactId: csv.id,
    ran: Boolean(valeRead),
    exit: valeRead ? valeRead.exit : null,
    reply: String((valeTurn.messages[0] || {}).content || '')
  });

  /* 4. Evidence. */
  const activity = store.readActivity(400);
  const counts = {};
  for (const a of activity) counts[a.kind] = (counts[a.kind] || 0) + 1;
  log.counts = counts;
  log.messages = store.readMessages(conv.id).messages.map((m) => ({
    seq: m.seq, sender: m.sender, recipient: m.recipient, type: m.type,
    artifacts: (m.artifacts || []).map((a) => a.id), via: m.via || null,
    content: String(m.content).slice(0, 400)
  }));
  log.conversation = conv.id;
  log.finishedAt = new Date().toISOString();

  const outDir = path.join(root, 'docs');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'EVIDENCE-TOOLS.json'), JSON.stringify(log, null, 2) + '\n');

  say('');
  say(`tool activity: ${Object.entries(counts).filter(([k]) => k.startsWith('tool')).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  say(`cross-agent read: ${valeRead ? `yes — ${csv.id} read by vale (X1)` : 'NO'}`);
  say(`conversation ${conv.id}, ${log.messages.length} messages, evidence docs/EVIDENCE-TOOLS.json`);
})().catch((err) => {
  log.errors.push(String(err && err.message));
  log.finishedAt = new Date().toISOString();
  const outDir = path.join(root, 'docs');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'EVIDENCE-TOOLS.json'), JSON.stringify(log, null, 2) + '\n');
  console.error(`demo failed: ${err && err.message}`);
  process.exitCode = 1;
});
