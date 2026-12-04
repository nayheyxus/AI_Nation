'use strict';

/**
 * Render one persisted conversation into docs/TRANSCRIPT.md and
 * docs/evidence/demo-transcript.json. Reads only the store: it never calls an
 * agent, so the transcript can be regenerated at any time, for any conversation.
 *
 *   node scripts/export-transcript.js            # latest conversation
 *   node scripts/export-transcript.js <cnv_id>
 */

const fs = require('node:fs');
const path = require('node:path');
const { createStore } = require('../lib/store');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');

function artifactPayload(store, message, artifact) {
  const rec = store.getArtifact(artifact.id);
  if (!rec) return '(payload missing)';
  try {
    return fs.readFileSync(store.artifactPath(rec), 'utf8');
  } catch (err) {
    return '(payload missing)';
  }
}

function exportTranscript(conversationId = null) {
  const store = createStore({ dataDir: DATA });
  const conversations = store.listConversations();
  const conv = conversationId ? store.getConversation(conversationId) : conversations[0];
  if (!conv) throw new Error('no conversation to export');
  const { messages, corrupt, partial } = store.readMessages(conv.id);
  const artifacts = store.readArtifacts().filter((a) => a.conversation === conv.id);
  const approvals = store.readApprovals().filter((a) => a.conversation === conv.id);
  const activity = store.readActivity(1000).filter((a) => a.conversation === conv.id);
  const turnActivity = activity.filter((a) => a.kind === 'turn');

  const executions = messages.filter((m) => m.sender === 'operator' && m.type === 'RESULT');

  const evidence = {
    generatedAt: new Date().toISOString(),
    conversation: conv,
    messages,
    artifacts,
    approvals,
    activity,
    turns: turnActivity,
    integrity: { corruptLines: corrupt, partialTrailingLine: !!partial },
    agentTurns: turnActivity.map((t) => ({
      agent: t.agent,
      adapter: t.adapter,
      model: t.model,
      durationMs: t.durationMs,
      parse: t.parse,
      costUSD: t.costUSD == null ? null : t.costUSD,
      usage: t.usage || null,
      refused: t.refused || null
    })),
    totals: {
      messages: messages.length,
      artifacts: artifacts.length,
      approvals: approvals.length,
      turns: turnActivity.length,
      externalCostUSD: Number(
        turnActivity.reduce((sum, t) => sum + (typeof t.costUSD === 'number' ? t.costUSD : 0), 0).toFixed(8)
      )
    }
  };

  const lines = [
    '# Agent Link R1 — physical fleet transcript',
    '',
    `Conversation **${conv.id}** — ${conv.topic}  `,
    `Participants: ${conv.participants.join(', ')} | state: ${conv.state}  `,
    `Generated ${evidence.generatedAt} from the append-only store by \`node scripts/export-transcript.js\`.`,
    '',
    '## Summary',
    '',
    `- ${evidence.totals.messages} messages, ${evidence.totals.artifacts} artifacts, ${evidence.totals.approvals} approvals, ${evidence.totals.turns} agent turns`,
    `- adapter cost recorded by the CLI/endpoint: $${evidence.totals.externalCostUSD}`,
    `- integrity: ${corrupt} corrupt lines, trailing partial line: ${partial ? 'yes' : 'no'}`,
    '',
    '| # | sender → recipient | type | via | at |',
    '|---|---|---|---|---|',
    ...messages.map((m) => `| ${m.seq} | ${m.sender} → ${m.recipient} | ${m.type} | ${m.via || '—'} | ${m.at} |`),
    '',
    '## Turns',
    '',
    '| agent | adapter | model | duration | parse | cost |',
    '|---|---|---|---|---|---|'
  ];
  for (const t of evidence.agentTurns) {
    lines.push(
      `| ${t.agent} | ${t.adapter} | ${t.model || '—'} | ${Math.round((t.durationMs || 0) / 1000)} s | ${t.parse} | ${t.costUSD == null ? '—' : `$${t.costUSD}`} |`
    );
  }
  lines.push('', '## Messages', '');
  for (const m of messages) {
    lines.push(`### ${m.seq}. ${m.type} · ${m.sender} → ${m.recipient}`);
    lines.push('');
    lines.push(
      `*id* \`${m.id}\`${m.ackOf ? ` · *ack of* \`${m.ackOf}\`` : ''}${m.replyTo ? ` · *reply to* \`${m.replyTo}\`` : ''} · ${m.at}`
    );
    lines.push('');
    lines.push('```');
    lines.push(m.content);
    lines.push('```');
    for (const a of m.artifacts) {
      lines.push('');
      lines.push(`Artifact \`${a.id}\` — \`${a.name}\`, ${a.bytes} bytes, sha256 \`${a.sha256}\``);
      lines.push('');
      lines.push('```');
      lines.push(artifactPayload(store, m, a));
      lines.push('```');
    }
    lines.push('');
  }
  lines.push('## Approvals', '');
  for (const a of approvals) {
    lines.push(
      `- \`${a.id}\` ${a.kind} (${a.subject}) — **${a.decision}**${a.decidedAt ? ` at ${a.decidedAt}` : ''}${a.note ? ` — ${a.note}` : ''}`
    );
  }
  if (executions.length) {
    lines.push('', '## Operator-approved execution', '');
    for (const m of executions) {
      lines.push('```');
      lines.push(m.content);
      lines.push('```');
      lines.push('');
    }
  }

  fs.mkdirSync(path.join(ROOT, 'docs', 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'docs', 'evidence', 'demo-transcript.json'), JSON.stringify(evidence, null, 2));
  fs.writeFileSync(path.join(ROOT, 'docs', 'TRANSCRIPT.md'), `${lines.join('\n')}\n`);
  return { conversation: conv.id, totals: evidence.totals };
}

if (require.main === module) {
  const result = exportTranscript(process.argv[2] || null);
  console.log(`exported ${result.conversation}: ${JSON.stringify(result.totals)}`);
}

module.exports = { exportTranscript };
