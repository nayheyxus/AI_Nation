'use strict';
/* AI NATION — Aero Mobile R0 · route allowlist (the whole remote surface).
 *
 * Every request the phone can make is listed here, with its method and its body shape. Anything else is a 404
 * before any upstream is contacted. Bodies are rebuilt from the listed keys only; nothing is passed through raw.
 *
 *   target 'harness' → the running Aero R4 harness (Agent Workspace sessions, registry, fleet status)
 *   target 'link'    → one of R4's configured Agent Link services (tools 8822, fleet 8821, pair 8820, auto 8823)
 *
 * Not reachable from here, on purpose: REINS lifecycle (/api/fleet/<node>/start|stop|switch), agent edits
 * (PUT /api/agents/*), registry refresh, session write-grants (PATCH /api/sessions/:id), Commons exclusion,
 * Control Center, raw inference endpoints, Agent Link static consoles, /api/link/adapters.
 */

const ID = '[A-Za-z0-9_.-]{1,80}';

const str = (max) => (v) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const oneOf = (...xs) => (v) => (xs.includes(v) ? v : undefined);
const ids = (max) => (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(x)).slice(0, max) : undefined);

/* body schemas: key → sanitiser. Missing/invalid keys are dropped. `fixed` keys are forced. */
const BODY = {
  none: { keys: {} },
  sessionCreate: { keys: { title: str(200), agentId: str(80), modelId: str(120), kind: oneOf('chat') } },
  sessionTask: { keys: { text: str(20000) }, require: ['text'] },
  sessionAuthorize: { keys: { eventId: str(80), approve: bool }, require: ['eventId', 'approve'] },
  /* grantWrites (a standing write grant) is deliberately not accepted from the phone: one approval = one call. */
  approval: { keys: { decision: oneOf('approve', 'deny'), note: str(2000) }, require: ['decision'] },
  convCreate: { keys: { topic: str(200), participants: ids(12), mode: oneOf('labs') }, require: ['participants'] },
  /* The operator speaks as the operator. A phone cannot post as an agent or as the link. */
  message: { keys: { recipient: str(80), type: oneOf('MESSAGE', 'TASK', 'QUESTION'), content: str(20000), replyTo: str(80) }, fixed: { sender: 'operator' }, require: ['recipient', 'content'] },
  turn: { keys: { agent: str(80) }, require: ['agent'] },
  collaborate: { keys: { mode: oneOf('intro', 'peer', 'auto'), agents: ids(12), objective: str(1600), coordinator: str(80) } },
  execute: { keys: { artifactId: str(80) }, require: ['artifactId'] }
};

/* [method, regex, target, body, opts] — regex matched against the path AFTER the gateway prefix. */
const HARNESS = [
  ['GET', '/api/health', 'none'],
  ['GET', '/api/state', 'none', { query: ['sessionId'] }],
  ['GET', '/api/agents', 'none'],
  ['GET', '/api/registry', 'none'],
  ['GET', '/api/fleet', 'none', { query: ['force'] }],
  ['GET', `/api/sessions/${ID}`, 'none'],
  ['GET', `/api/sessions/${ID}/artifacts/.+`, 'none', { artifact: true }],
  ['POST', '/api/sessions', 'sessionCreate'],
  ['POST', `/api/sessions/${ID}/tasks`, 'sessionTask', { long: true }],
  ['POST', `/api/sessions/${ID}/stop`, 'none'],
  ['POST', `/api/sessions/${ID}/authorize`, 'sessionAuthorize']
];

const LINK = [
  ['GET', '/api/link/health', 'none'],
  ['GET', '/api/link/agents', 'none'],
  ['GET', '/api/link/fleet', 'none'],
  ['GET', '/api/link/activity', 'none', { query: ['limit'] }],
  ['GET', '/api/link/approvals', 'none', { query: ['conversation'] }],
  ['GET', `/api/link/artifacts/${ID}`, 'none', { artifact: true }],
  ['GET', '/api/link/conversations', 'none'],
  ['GET', `/api/link/conversations/${ID}`, 'none'],
  ['GET', `/api/link/conversations/${ID}/collaborate`, 'none'],
  ['POST', `/api/link/approvals/${ID}`, 'approval', { long: true }],
  ['POST', '/api/link/conversations', 'convCreate'],
  ['POST', `/api/link/conversations/${ID}/messages`, 'message'],
  ['POST', `/api/link/conversations/${ID}/turns`, 'turn', { long: true }],
  ['POST', `/api/link/conversations/${ID}/turns/cancel`, 'none'],
  ['POST', `/api/link/conversations/${ID}/collaborate`, 'collaborate'],
  ['POST', `/api/link/conversations/${ID}/collaborate/(stop|pause|resume)`, 'none'],
  /* execute only ever creates an approval request: the gateway refuses it when the service does not gate it */
  ['POST', `/api/link/conversations/${ID}/execute`, 'execute', { needsExecutionGate: true }],
  ['POST', `/api/link/conversations/${ID}/close`, 'none']
];

function compile(list) {
  return list.map(([method, re, body, opts]) => ({ method, re: new RegExp(`^${re}$`), body, opts: opts || {} }));
}
const TABLE = { harness: compile(HARNESS), link: compile(LINK) };

function match(target, method, p) {
  const rows = TABLE[target] || [];
  const hit = rows.find((r) => r.method === method && r.re.test(p));
  if (hit) return { ok: true, row: hit };
  const pathKnown = rows.some((r) => r.re.test(p));
  return { ok: false, status: pathKnown ? 405 : 404 };
}

function sanitize(schemaName, input) {
  const schema = BODY[schemaName];
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const out = {};
  for (const [k, fn] of Object.entries(schema.keys)) {
    if (!(k in src)) continue;
    const v = fn(src[k]);
    if (v !== undefined) out[k] = v;
  }
  Object.assign(out, schema.fixed || {});
  const missing = (schema.require || []).filter((k) => !(k in out) || out[k] === '');
  return missing.length ? { ok: false, error: `missing or invalid field(s): ${missing.join(', ')}` } : { ok: true, body: out };
}

function filterQuery(row, search) {
  const allowed = row.opts.query || [];
  const q = new URLSearchParams();
  for (const k of allowed) {
    const v = search.get(k);
    if (v != null && /^[A-Za-z0-9_.-]{0,80}$/.test(v)) q.set(k, v);
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

module.exports = { match, sanitize, filterQuery, TABLE };
