'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  ensureDir,
  writeJsonSync,
  readJson,
  appendJsonLineSync,
  readJsonLines,
  nowIso,
  shortId
} = require('./state');

const VALID_STATES = new Set(['idle', 'running', 'completed', 'interrupted', 'stopped', 'failed', 'unavailable']);

function foldEvents(items) {
  const order = [];
  const map = new Map();
  for (const item of items) {
    const ev = item && item.event ? item.event : item;
    if (!ev || !ev.id) continue;
    if (!map.has(ev.id)) order.push(ev.id);
    map.set(ev.id, { ...(map.get(ev.id) || {}), ...ev });
  }
  return order.map((id) => map.get(id));
}

function createSessionStore({ dataDir }) {
  const root = path.join(dataDir, 'sessions');
  ensureDir(root);

  const dirFor = (id) => path.join(root, id);
  const metaPath = (id) => path.join(dirFor(id), 'meta.json');
  const eventsPath = (id) => path.join(dirFor(id), 'events.jsonl');
  const wirePath = (id) => path.join(dirFor(id), 'wire.jsonl');

  function listMetas() {
    let names = [];
    try {
      names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch (err) {
      return [];
    }
    const out = [];
    for (const id of names) {
      const meta = readJson(metaPath(id), null);
      if (meta && meta.id) out.push(meta);
    }
    return out.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));
  }

  function getMeta(id) {
    const meta = readJson(metaPath(id), null);
    return meta && meta.id === id ? meta : null;
  }

  function create(partial = {}) {
    const id = partial.id && /^ses_[a-zA-Z0-9]+$/.test(partial.id) ? partial.id : shortId('ses');
    if (fs.existsSync(dirFor(id))) {
      const existing = getMeta(id);
      if (existing) return existing;
    }
    const now = nowIso();
    const meta = {
      id,
      title: partial.title || 'New task',
      kind: partial.kind === 'media' ? 'media' : 'chat',
      agentId: partial.agentId || null,
      modelId: partial.modelId || null,
      state: 'idle',
      authorizeWrites: false,
      created: partial.created || now,
      updated: now
    };
    ensureDir(dirFor(id));
    ensureDir(path.join(dirFor(id), 'workspace'));
    writeJsonSync(metaPath(id), meta);
    return meta;
  }

  const META_KEYS = new Set(['title', 'agentId', 'modelId', 'state', 'authorizeWrites', 'kind']);

  function patchMeta(id, patch) {
    const meta = getMeta(id);
    if (!meta) return null;
    for (const [key, value] of Object.entries(patch || {})) {
      if (!META_KEYS.has(key)) continue;
      if (key === 'state' && !VALID_STATES.has(value)) continue;
      if (key === 'kind' && value !== 'chat' && value !== 'media') continue;
      meta[key] = value;
    }
    meta.updated = nowIso();
    writeJsonSync(metaPath(id), meta);
    return meta;
  }

  function touch(id) {
    const meta = getMeta(id);
    if (!meta) return null;
    meta.updated = nowIso();
    writeJsonSync(metaPath(id), meta);
    return meta;
  }

  function appendEvent(id, event) {
    const ev = { id: event.id || shortId('ev'), at: event.at || nowIso(), ...event };
    ev.id = event.id || ev.id;
    ev.at = event.at || ev.at;
    ensureDir(dirFor(id));
    appendJsonLineSync(eventsPath(id), { op: 'put', event: ev });
    touch(id);
    return ev;
  }

  function putEvent(id, event) {
    return appendEvent(id, event);
  }

  function readEvents(id) {
    const { items, corrupt, partial } = readJsonLines(eventsPath(id));
    return { events: foldEvents(items), corrupt, partial };
  }

  function findAllEvent(id, evId) {
    return readEvents(id).events.find((e) => e.id === evId) || null;
  }

  function appendWire(id, message) {
    ensureDir(dirFor(id));
    appendJsonLineSync(wirePath(id), message);
  }

  function appendWireMany(id, messages) {
    for (const m of messages || []) appendWire(id, m);
  }

  function readWire(id) {
    const { items, corrupt, partial } = readJsonLines(wirePath(id));
    const valid = items.filter((m) => m && typeof m === 'object' && m.role);
    return { messages: valid, corrupt, partial };
  }

  function workspace(id) {
    const dir = path.join(dirFor(id), 'workspace');
    ensureDir(dir);
    return dir;
  }

  /**
   * A restart must never leave a dead task looking alive:
   * running -> interrupted, open tool steps -> cancelled, streams -> partial.
   */
  function normalizeAtBoot() {
    const report = [];
    for (const meta of listMetas()) {
      const { events } = readEvents(meta.id);
      let changed = 0;
      if (meta.state === 'running') {
        for (const ev of events) {
          if (ev.t === 'tool' && ['pending', 'running', 'awaiting'].includes(ev.state)) {
            putEvent(meta.id, { ...ev, state: 'cancelled', error: 'Interrupted by harness restart. Nothing was resumed.' });
            changed += 1;
          }
          if (ev.t === 'assistant' && (ev.streaming || ev.thinkingLive)) {
            putEvent(meta.id, { ...ev, streaming: false, thinkingLive: false, partial: true });
            changed += 1;
          }
        }
        appendEvent(meta.id, {
          t: 'status',
          state: 'interrupted',
          note: 'The harness restarted while this task was running. No terminal status was recorded; nothing was resumed. Send a message to continue the session.'
        });
        patchMeta(meta.id, { state: 'interrupted' });
        report.push({ id: meta.id, from: 'running', to: 'interrupted', steps: changed });
      } else {
        for (const ev of events) {
          if (ev.t === 'tool' && ['pending', 'running', 'awaiting'].includes(ev.state)) {
            putEvent(meta.id, { ...ev, state: 'cancelled', error: `Session is ${meta.state}; this step was not executed.` });
            changed += 1;
          }
        }
        if (changed) report.push({ id: meta.id, from: meta.state, to: meta.state, steps: changed });
      }
    }
    return report;
  }

  return {
    root,
    dirFor,
    listMetas,
    getMeta,
    create,
    patchMeta,
    touch,
    appendEvent,
    putEvent,
    readEvents,
    findAllEvent,
    appendWire,
    appendWireMany,
    readWire,
    workspace,
    normalizeAtBoot
  };
}

module.exports = { createSessionStore, foldEvents };
