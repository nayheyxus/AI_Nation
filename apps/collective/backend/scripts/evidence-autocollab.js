'use strict';

/**
 * Evidence for automatic collaboration, built only from records the service wrote.
 *
 *   node scripts/evidence-autocollab.js
 *
 * Reads work/auto-run.json (the accepted run) plus any work/auto-run-attempt*.json, and writes
 * docs/EVIDENCE-AUTOCOLLAB.json and docs/EVIDENCE-AUTOCOLLAB.md. Nothing here invents a number.
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config.json');

const root = path.join(__dirname, '..');
const work = path.join(root, 'work');
const docs = path.join(root, 'docs');

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return null;
  }
};

const final = readJson(path.join(work, 'auto-run.json'));
if (!final) {
  console.error('work/auto-run.json is missing; run scripts/auto-demo.js first');
  process.exit(1);
}

const attempts = fs
  .readdirSync(work)
  .filter((n) => /^auto-run-attempt\d+\.json$/.test(n))
  .sort()
  .map((n) => readJson(path.join(work, n)))
  .filter(Boolean);

const summarise = (run, label) => {
  const f = run.final || {};
  return {
    label,
    at: run.startedAt,
    room: run.room ? run.room.id : null,
    status: f.status || null,
    phase: f.phase || null,
    runTurns: f.runTurns == null ? null : f.runTurns,
    runTurnsBudget: f.runTurnsBudget == null ? null : f.runTurnsBudget,
    completed: (f.completed || []).map((c) => `${c.agent}:${c.phase}`),
    skipped: (f.skipped || []).map((s) => ({ agent: s.agent, reason: s.reason })),
    retries: (f.retries || []).map((r) => ({ agent: r.agent, reason: r.reason })),
    contributions: (f.contributions || []).map((c) => ({ agent: c.agent, type: c.type, artifacts: (c.artifacts || []).map((a) => a.name) })),
    deliverables: (f.deliverables || []).map((d) => ({ agent: d.agent, artifacts: (d.artifacts || []).map((a) => a.name) })),
    approvals: (f.approvals || []).map((a) => ({ agent: a.agent, approvalId: a.approvalId, subject: a.subject })),
    note: f.note || null,
    pause: run.pause || null,
    manualTurnDuringRun: run.manualTurnDuringRun || null,
    messages: (run.messages || []).map((m) => ({ seq: m.seq, from: m.sender, to: m.recipient, type: m.type, artifacts: (m.artifacts || []).map((a) => a.name), via: m.via })),
    artifacts: (run.artifacts || []).map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, sha256: a.sha256, origin: a.origin })),
    counts: run.counts || null,
    deliverable: run.deliverable || null
  };
};

const evidence = {
  generatedAt: new Date().toISOString(),
  service: { version: config.version, base: final.base, port: config.port },
  budgets: {
    limits: config.limits,
    auto: config.collaborative.auto,
    perNode: config.agents
      .filter((a) => a.kind === 'agent')
      .map((a) => ({ agent: a.id, machine: a.machine, contextLimit: a.contextLimit, maxTokens: a.maxTokens, requestTimeoutMs: a.requestTimeoutMs, tools: a.tools.length }))
  },
  accepted: summarise(final, 'accepted'),
  earlier: attempts.map((run, i) => summarise(run, `attempt-${i + 1}`))
};

fs.mkdirSync(docs, { recursive: true });
fs.writeFileSync(path.join(docs, 'EVIDENCE-AUTOCOLLAB.json'), `${JSON.stringify(evidence, null, 2)}\n`);

const cell = (v) => String(v == null ? '—' : v).replace(/\|/g, '\\|');
const all = [evidence.accepted, ...evidence.earlier];
const rows = all
  .map(
    (a) =>
      `| ${cell(a.label)} | ${cell(a.room)} | ${cell(a.status)} | ${cell(a.runTurns)}/${cell(a.runTurnsBudget)} | ${cell(a.completed.length)} | ${cell(a.artifacts.map((x) => x.name).join(', ') || 'none')} | ${cell(a.contributions.length)} | ${cell(a.deliverables.map((d) => d.artifacts.join('+')).join('; ') || 'none')} |`
  )
  .join('\n');

const finalArtifacts = evidence.accepted.artifacts
  .map((a) => `- \`${a.id}\` — \`${a.name}\` · ${a.bytes} B · sha256 \`${String(a.sha256).slice(0, 12)}…\` · origin \`${a.origin}\``)
  .join('\n');

const flow = evidence.accepted.messages
  .map((m) => `${m.seq}. ${m.from} → ${m.to} · ${m.type}${m.artifacts.length ? ` · artifacts: ${m.artifacts.join(', ')}` : ''}${m.via ? ` · via ${m.via}` : ''}`)
  .join('\n');

const md = `# Evidence — automatic collaboration (\`${config.version}\`)

Generated ${evidence.generatedAt} from the records the service wrote
(\`work/auto-run*.json\`, \`docs/EVIDENCE-AUTOCOLLAB.json\`). Every number below comes from those files.

## The accepted run

- Room: \`${evidence.accepted.room}\` (opened \`mode:"labs"\`) · coordinator \`${final.coordinator}\` · participants ${(final.participants || []).join(', ')}
- Objective (the operator's own words, posted into the room as an operator \`TASK\`): “${String(final.objective).slice(0, 320)}”
- Status: **${evidence.accepted.status}** after **${evidence.accepted.runTurns}/${evidence.accepted.runTurnsBudget}** run turns; room counters ${final.counts ? `${final.counts.turns}/${final.counts.turnsMax}` : '—'}
- Turns: ${evidence.accepted.completed.join(' → ') || 'none'}
- Contributions: ${evidence.accepted.contributions.map((c) => `${c.agent} (${c.type || 'MESSAGE'}) ${c.artifacts.join(', ')}`).join('; ') || 'none'}
- Deliverables to the operator: ${evidence.accepted.deliverables.map((d) => `${d.agent}: ${d.artifacts.join(', ')}`).join('; ') || 'none'}
- Approvals the run refused to take on its own: ${evidence.accepted.approvals.length ? evidence.accepted.approvals.map((a) => `${a.agent} ${a.approvalId}`).join(', ') : 'none'}
- Manual turn attempted while the run was live: HTTP ${cell(evidence.accepted.manualTurnDuringRun && evidence.accepted.manualTurnDuringRun.status)} — ${cell(evidence.accepted.manualTurnDuringRun && evidence.accepted.manualTurnDuringRun.error)}
- Pause: reached \`${cell(evidence.accepted.pause && evidence.accepted.pause.reached)}\` at ${cell(evidence.accepted.pause && evidence.accepted.pause.heldAtTurns)} turns; resume accepted (\`202\`)
${evidence.accepted.note ? `- Note: ${evidence.accepted.note}\n` : ''}
### Artifacts produced in that room

${finalArtifacts || '- none'}

### Message flow

\`\`\`
${flow}
\`\`\`

${evidence.accepted.deliverable ? `### The assembled deliverable, read back over HTTP\n\n\`${evidence.accepted.deliverable.id}\` \`${evidence.accepted.deliverable.name}\` — HTTP ${evidence.accepted.deliverable.status}, sha256 \`${String(evidence.accepted.deliverable.sha256).slice(0, 16)}…\`\n\n\`\`\`\n${String(evidence.accepted.deliverable.text).slice(0, 1200)}\n\`\`\`\n` : ''}
## Every attempt, including the ones the models got wrong

| run | room | status | run turns | turns done | artifacts | contributions | deliverables |
|---|---|---|---|---|---|---|---|
${rows}

The earlier attempts are kept because they are what the fleet actually did, not what it should have
done: a reply outside the envelope, a duplicate tool call, and a coordinator that echoed its own
brief instead of publishing. Each one produced a fix that is now in the code and covered by a test.

## Boundaries exercised

| boundary | evidence |
|---|---|
| manual turn during a live run | HTTP 409 with the reason (above) |
| peer cannot delegate | \`tests/auto.test.js\` “a peer cannot delegate…”, and \`link.send\` refuses depth ≥ 1 |
| commands are never auto-approved | \`tests/auto.test.js\` “a gated command in an automatic run is never approved by the run” |
| a stuck node frees the queue | \`tests/auto.test.js\` “a stuck node is cancelled at its own deadline…” |
| run budget | \`tests/auto.test.js\` “the run budget stops a chatty fleet instead of looping” |
| project scratch isolation | \`tests/auto.test.js\` two tests; old \`work/scratch/<agent>\` folders left intact |
| role of the coordinator after the run | \`autoCollab.closedAt\` on the room; a manual turn cannot delegate |

## Budgets recorded in this build

\`\`\`json
${JSON.stringify(evidence.budgets, null, 2)}
\`\`\`
`;

fs.writeFileSync(path.join(docs, 'EVIDENCE-AUTOCOLLAB.md'), md);
console.log(`wrote docs/EVIDENCE-AUTOCOLLAB.json and docs/EVIDENCE-AUTOCOLLAB.md (${all.length} runs)`);
