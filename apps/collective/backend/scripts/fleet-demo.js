'use strict';

/**
 * Fleet demonstration driver.
 *
 * Opens one shared room with all six registered machine agents, posts the
 * operator's opening statement, then asks the collaborative coordinator for the
 * introduction round and one peer discussion round. Every turn is a real call to
 * that machine's own inference endpoint; an unavailable machine is skipped and
 * reported, never answered for.
 *
 *   node scripts/fleet-demo.js [baseUrl]
 */

const BASE = process.argv[2] || 'http://127.0.0.1:8821';
const ROUND_TIMEOUT_MS = Number(process.env.FLEET_ROUND_TIMEOUT_MS || 900000);

async function api(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const log = (label, detail) => console.log(`\n— ${label} —${detail ? ` ${detail}` : ''}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitRound(conversation, mode) {
  const started = Date.now();
  let last = null;
  for (;;) {
    const r = await api('GET', `/api/link/conversations/${conversation}/collaborate`);
    const s = r.json.collaboration;
    if (s) {
      const progress = `completed ${s.completed.length}/${s.order.length} · turns ${s.turnsUsed}/${s.turnsBudget}`;
      if (progress !== last) {
        console.log(`  ${mode}: ${progress}${s.current ? ` · now ${s.current}` : ''}`);
        last = progress;
      }
      if (s.status !== 'running') return s;
    }
    if (Date.now() - started > ROUND_TIMEOUT_MS) throw new Error(`${mode} round did not finish within ${ROUND_TIMEOUT_MS} ms`);
    await sleep(2500);
  }
}

async function round(conversation, mode) {
  const r = await api('POST', `/api/link/conversations/${conversation}/collaborate`, { mode });
  if (r.status !== 202) throw new Error(`${mode} round refused: ${r.json.error}`);
  console.log(`  ${mode} round accepted for ${r.json.collaboration.order.join(', ')}`);
  const done = await waitRound(conversation, mode);
  console.log(`  ${mode} round ${done.status}: completed ${done.completed.map((c) => c.agent).join(', ') || 'none'}`);
  for (const skip of done.skipped) console.log(`  skipped ${skip.agent}: ${skip.reason}`);
  return done;
}

(async () => {
  const health = await api('GET', '/api/link/health');
  if (!health.json.ok) throw new Error('Agent Link R1 is not running');
  log('service', `${BASE} pid ${health.json.pid} v${health.json.version}`);

  const fleet = await api('GET', '/api/link/fleet');
  log('fleet roster');
  for (const m of fleet.json.fleet) {
    console.log(`  ${String(m.machine).padEnd(8)} ${String(m.agentName || '—').padEnd(8)} ${String(m.model || '—').padEnd(34)} ${m.readiness.padEnd(12)} ${m.detail || ''}`);
  }

  const created = await api('POST', '/api/link/conversations', {
    topic: 'Fleet introduction — six local machines, no external model',
    participants: ['atlas', 'vale', 'wren', 'scholar', 'msi', 'asus']
  });
  if (created.status !== 201) throw new Error(`room creation failed: ${created.json.error}`);
  const conversation = created.json.conversation.id;
  log('shared room created', conversation);

  log('operator opening statement');
  const opening = await api('POST', `/api/link/conversations/${conversation}/messages`, {
    sender: 'operator',
    recipient: 'vale',
    type: 'MESSAGE',
    content:
      'Fleet room open. Every machine on the roster was invited: atlas on DESKTOP, vale on X1, wren on MAC, scholar on FAT MAN, plus msi and asus, which have no inference endpoint today. ' +
      'Round one: each of you introduces itself — name, host machine, the model you are actually served as, and one useful capability — then asks one peer a question. ' +
      'Round two: answer the question addressed to you. This is a bounded conversation: two rounds, manual turn selection, no delegation and no execution. Machines that cannot answer are recorded as unavailable, not spoken for.'
  });
  if (opening.status !== 201) throw new Error(`opening message failed: ${opening.json.error}`);
  console.log(`  [${opening.json.message.type}] operator → vale`);

  log('round 1 — fleet introduction');
  await round(conversation, 'intro');

  log('round 2 — peer discussion');
  await round(conversation, 'peer');

  const view = await api('GET', `/api/link/conversations/${conversation}`);
  const messages = view.json.messages || [];
  const turns = (view.json.activity || []).filter((a) => a.kind === 'turn');
  const perAgent = {};
  for (const t of turns) {
    perAgent[t.agent] = perAgent[t.agent] || [];
    perAgent[t.agent].push(`${t.model} ${Math.round(t.durationMs / 1000)}s ${t.parse}`);
  }
  console.log(`\nconversation ${conversation}: ${messages.length} messages, ${view.json.artifacts.length} artifacts, budget ${JSON.stringify(view.json.budget.turns)}`);
  for (const [agent, rows] of Object.entries(perAgent)) console.log(`  ${agent}: ${rows.join(' | ')}`);
  const skipped = [];
  for (const m of messages) if (m.type === 'APPROVAL_REQUEST') skipped.push(m.id);
  console.log(`  approvals: ${ skipped.length }`);

  console.log('\nnext: node scripts/export-transcript.js ' + conversation);
})().catch((err) => {
  console.error('\nFLEET DEMO FAILED:', err.message);
  process.exit(1);
});
