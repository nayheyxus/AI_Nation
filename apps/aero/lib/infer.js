'use strict';

/* AI NATION COMMONS R0 — pure inference helpers shared by the tool runner and the Commons room.
 *
 * Nothing here can execute anything: these are the budget/queue primitives that keep a small local
 * context window and a single-request endpoint honest. lib/commons.js imports this module and
 * provider.js only, so a model reply can never reach a filesystem write or a command.
 */

function cap(text, max) {
  const s = String(text == null ? '' : text);
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n… [truncated ${s.length - max} chars]`;
}

/**
 * maxCtxChars is a ceiling, not a target: a model that declares a small context cannot absorb that
 * much history. Budget from what the endpoint actually serves, leaving room for the system prompt,
 * the reply and the reserved overhead.
 */
function ctxBudget(limits, model, reserveTokens = 900, charsPerToken = 2.8) {
  const ctx = model && Number(model.ctx);
  if (!ctx) return limits.maxCtxChars;
  const reply = Number(model.maxTokens) || limits.maxTokens;
  const usableTokens = Math.max(256, ctx - reply - reserveTokens);
  return Math.min(limits.maxCtxChars, Math.floor(usableTokens * charsPerToken));
}

/**
 * Keeps the newest whole turns that fit the character budget so a small context window cannot be
 * silently overrun. Turns start at a user message.
 */
function trimHistory(messages, maxChars) {
  const size = (arr) => arr.reduce((n, m) => n + JSON.stringify(m).length, 0);
  if (size(messages) <= maxChars) return { messages, trimmed: false };
  const segments = [];
  let cur = null;
  for (const m of messages) {
    if (!cur || m.role === 'user') {
      cur = [];
      segments.push(cur);
    }
    cur.push(m);
  }
  const kept = segments.slice();
  while (kept.length > 1 && size(kept.flat()) > maxChars) kept.shift();
  return { messages: kept.flat(), trimmed: kept.length !== segments.length };
}

/**
 * One generation at a time per endpoint. Local nodes answer 429/503 when a second request arrives
 * mid-generation; serialising per endpoint prevents the Commons room from manufacturing that state.
 */
function createSlotQueue() {
  const queues = new Map();
  function run(key, fn) {
    const prev = queues.get(key) || Promise.resolve();
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    queues.set(key, prev.then(() => held));
    return prev
      .catch(() => {})
      .then(fn)
      .finally(() => {
        release();
        if (queues.get(key) === prev.then) queues.delete(key);
      });
  }
  return { run, size: () => queues.size };
}

module.exports = { cap, ctxBudget, trimHistory, createSlotQueue };
