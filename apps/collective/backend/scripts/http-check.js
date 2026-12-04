'use strict';

/**
 * HTTP surface check for the tool path — the routes Claude's panels use.
 *
 *   node scripts/http-check.js [baseUrl]
 *
 * Expects an Agent Link instance already running (default http://127.0.0.1:8899).
 * It opens a room, asks atlas for one file, approves that call through the API, then
 * fetches the artifact over HTTP. It prints what it saw; it asserts nothing about a model.
 */

const base = (process.argv[2] || 'http://127.0.0.1:8899').replace(/\/+$/, '') + '/api/link';

async function post(path, body) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function get(path) {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json().catch(() => null) };
}

(async () => {
  const created = await post('/conversations', { topic: 'HTTP tool path check', participants: ['atlas', 'vale'] });
  if (created.status !== 201) throw new Error(`create conversation: ${created.status} ${JSON.stringify(created.body)}`);
  const id = created.body.conversation.id;
  console.log(`room ${id}`);

  await post(`/conversations/${id}/messages`, {
    sender: 'operator',
    recipient: 'atlas',
    type: 'TASK',
    content: 'Call fs.write with path "http-check.txt" and content "written through the API". Call the tool now.'
  });

  const turn = await post(`/conversations/${id}/turns`, { agent: 'atlas' });
  console.log(`turn: ${turn.status} ${turn.body && turn.body.status}`);
  if (turn.status !== 202 || !turn.body.approval) {
    console.log(JSON.stringify(turn.body).slice(0, 600));
    return;
  }
  const approval = turn.body.approval;
  console.log(`approval ${approval.id}: ${approval.tool} hash ${String(approval.argsHash).slice(0, 12)}…`);

  const decided = await post(`/approvals/${approval.id}`, { decision: 'approve', grantWrites: true });
  console.log(`decision: ${decided.status} execution=${decided.body && decided.body.toolExecution ? decided.body.toolExecution.status : 'none'}`);
  const exec = decided.body && decided.body.toolExecution;
  if (exec && exec.artifacts && exec.artifacts.length) console.log(`artifacts: ${JSON.stringify(exec.artifacts)}`);

  const conv = await get(`/conversations/${id}`);
  const artifacts = (conv.body && conv.body.artifacts) || [];
  console.log(`conversation artifacts: ${artifacts.map((a) => `${a.id} ${a.name} ${a.bytes}B`).join(', ') || 'none'}`);
  if (artifacts.length) {
    const res = await fetch(`${base}/artifacts/${artifacts[0].id}`);
    const text = await res.text();
    console.log(`artifact body over HTTP: ${res.status} "${text}"`);
  }
  const activity = await get(`/activity?conversation=${id}`);
  const kinds = {};
  for (const a of (activity.body && activity.body.activity) || []) kinds[a.kind] = (kinds[a.kind] || 0) + 1;
  console.log(`activity: ${JSON.stringify(kinds)}`);
})().catch((err) => {
  console.error(`http check failed: ${err.message}`);
  process.exitCode = 1;
});
