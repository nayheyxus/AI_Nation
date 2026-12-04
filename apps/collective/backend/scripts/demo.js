'use strict';

/**
 * Physical demonstration driver.
 *
 * Two real agents — Atlas (local, X1 loopback Qwen3 8B) and Grok (Grok CLI,
 * headless) — exchange a task, an acknowledgement, a result and an artifact
 * through Agent Link. This script only calls the public HTTP API. The approval
 * calls it makes are the operator's approve clicks (the console has the same
 * gate), and every decision is recorded in the transcript.
 *
 *   node scripts/demo.js [baseUrl]
 */

const { exportTranscript } = require('./export-transcript');

const BASE = process.argv[2] || 'http://127.0.0.1:8820';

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

async function post(conversation, sender, recipient, type, content) {
  const r = await api('POST', `/api/link/conversations/${conversation}/messages`, { sender, recipient, type, content });
  if (r.status !== 201) throw new Error(`message failed: ${r.json.error}`);
  console.log(`  [${r.json.message.type}] ${sender} → ${recipient}`);
  return r.json.message;
}

async function approve(approvalId, note) {
  const r = await api('POST', `/api/link/approvals/${approvalId}`, { decision: 'approve', note });
  if (r.status !== 200) throw new Error(`approval failed: ${r.json.error}`);
  console.log(`  operator approved ${approvalId} (${r.json.approval.kind})`);
  return r.json;
}

async function turn(conversation, agent) {
  let r = await api('POST', `/api/link/conversations/${conversation}/turns`, { agent });
  if (r.status === 202) {
    console.log(`  gate: approval ${r.json.approval.id} required for ${agent}; no model call was made`);
    await approve(r.json.approval.id, 'Operator authorises this agent turn for the WORK-only demonstration.');
    r = await api('POST', `/api/link/conversations/${conversation}/turns`, { agent });
  }
  if (r.status !== 200) throw new Error(`${agent} turn failed: ${r.json.error}`);
  const out = r.json;
  console.log(
    `  ${agent}: ${out.turn.adapter} · ${out.turn.model} · ${Math.round(out.turn.durationMs / 1000)} s · parse ${out.turn.parse}` +
      (out.turn.costUSD != null ? ` · $${out.turn.costUSD}` : '')
  );
  for (const m of out.messages) {
    console.log(`  [${m.type}] ${m.sender} → ${m.recipient} ${m.id}`);
    console.log(
      m.content
        .split('\n')
        .map((l) => `      ${l}`)
        .join('\n')
    );
    for (const a of m.artifacts) console.log(`      artifact ${a.id} "${a.name}" ${a.bytes}B sha256 ${a.sha256.slice(0, 16)}…`);
  }
  return out;
}

(async () => {
  const health = await api('GET', '/api/link/health');
  if (!health.json.ok) throw new Error('Agent Link is not running');
  log('service', `${BASE} pid ${health.json.pid} v${health.json.version}`);

  const created = await api('POST', '/api/link/conversations', {
    topic: 'Slug helper — bounded WORK task',
    participants: ['atlas', 'grok']
  });
  const conversation = created.json.conversation.id;
  log('conversation created', conversation);

  log('operator brief');
  await post(
    conversation,
    'operator',
    'atlas',
    'MESSAGE',
    'Atlas: coordinate one small task for the WORK folder. Goal: a Python function slugify(text) that lowercases, trims, replaces each run of non-alphanumeric characters with a single hyphen and strips leading/trailing hyphens. Deliverable: slug.py exposing slugify() plus a __main__ block that prints slugify("  Hello, World!  "). Delegate exactly that to Grok as a TASK, naming slug.py, then wait for its result.'
  );

  log('turn 1 — Atlas plans and delegates');
  await turn(conversation, 'atlas');

  log('turn 2 — Grok receives the task');
  await turn(conversation, 'grok');

  log('turn 3 — Atlas answers Grok');
  await turn(conversation, 'atlas');

  log('turn 4 — Grok responds to Atlas');
  await turn(conversation, 'grok');

  log('turn 5 — Atlas receives the result');
  await turn(conversation, 'atlas');

  /* The artifact that matters is the newest one in the conversation, whichever
     message carried it: Grok may reference the file it already delivered. */
  const view = await api('GET', `/api/link/conversations/${conversation}`);
  const carrier = [...view.json.messages].reverse().find((m) => m.artifacts.length);
  let execution = null;
  if (carrier) {
    const artifact = carrier.artifacts[0];
    log('artifact exchange', `${artifact.id} "${artifact.name}" carried by ${carrier.sender}`);
    const gate = await api('POST', `/api/link/conversations/${conversation}/execute`, { artifactId: artifact.id });
    if (gate.status === 202) {
      console.log(`  gate: execution approval ${gate.json.approval.id} required`);
      const approved = await approve(gate.json.approval.id, 'Operator authorises executing the generated file once.');
      execution = approved.execution || null;
      if (execution) {
        console.log(`  executed ${execution.name}: exit ${execution.exit} in ${execution.durationMs} ms`);
        console.log(`  stdout: ${JSON.stringify((execution.stdout || '').trim())}`);
        if ((execution.stderr || '').trim()) console.log(`  stderr: ${JSON.stringify(execution.stderr.trim())}`);
      }
    } else if (gate.status === 200) {
      execution = gate.json.execution;
    }
  }

  const exported = exportTranscript(conversation);
  console.log(`\nconversation ${conversation}: ${JSON.stringify(exported.totals)}`);
  console.log('wrote docs/TRANSCRIPT.md and docs/evidence/demo-transcript.json');
})().catch((err) => {
  console.error('\nDEMO FAILED:', err.message);
  process.exit(1);
});
