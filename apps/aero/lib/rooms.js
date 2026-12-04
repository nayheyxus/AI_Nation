'use strict';

/* AI NATION COMMONS R0 — room persistence.
 *
 * A room is its own directory, separate from agent sessions so the R2 harness and its acceptance
 * tests are untouched:
 *   data/commons/<roomId>/meta.json        room identity, settings, state
 *   data/commons/<roomId>/events.jsonl     append-only, folded by event id (streamed text updates)
 *   data/commons/<roomId>/wire/<pid>.jsonl the exact prompt each participant received
 *
 * Nothing in this module can execute a command or write outside data/commons.
 */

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

function createRoomStore({ dataDir }) {
  const root = path.join(dataDir, 'commons');
  ensureDir(root);

  const dirFor = (id) => path.join(root, id);
  const metaPath = (id) => path.join(dirFor(id), 'meta.json');
  const eventsPath = (id) => path.join(dirFor(id), 'events.jsonl');
  const wireDir = (id) => path.join(dirFor(id), 'wire');
  const wirePath = (id, participantId) => path.join(wireDir(id), `${String(participantId).replace(/[^A-Za-z0-9._-]/g, '_')}.jsonl`);

  function listRooms() {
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
    const id = partial.id && /^room_[A-Za-z0-9]+$/.test(partial.id) ? partial.id : shortId('room');
    const existing = getMeta(id);
    if (existing) return existing;
    const now = nowIso();
    const meta = {
      id,
      title: String(partial.title || 'The Commons').slice(0, 80),
      state: 'idle',
      participantIds: Array.isArray(partial.participantIds) ? partial.participantIds : [],
      settings: {
        rounds: Number(partial.rounds) || null,
        budget: Number(partial.budget) || null
      },
      attempts: 0,
      roundsRun: 0,
      probes: null,
      created: now,
      updated: now
    };
    ensureDir(dirFor(id));
    ensureDir(wireDir(id));
    writeJsonSync(metaPath(id), meta);
    return meta;
  }

  const META_KEYS = new Set(['title', 'state', 'participantIds', 'settings', 'attempts', 'roundsRun', 'probes']);
  const STATES = new Set(['idle', 'discussing', 'paused', 'stopped', 'completed', 'interrupted']);

  function patchMeta(id, patch) {
    const meta = getMeta(id);
    if (!meta) return null;
    for (const [key, value] of Object.entries(patch || {})) {
      if (!META_KEYS.has(key)) continue;
      if (key === 'state' && !STATES.has(value)) continue;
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

  const putEvent = (id, event) => appendEvent(id, event);

  function readEvents(id) {
    const { items, corrupt, partial } = readJsonLines(eventsPath(id));
    return { events: foldEvents(items), corrupt, partial: !!partial };
  }

  function appendWire(id, participantId, message) {
    ensureDir(wireDir(id));
    appendJsonLineSync(wirePath(id, participantId), message);
  }

  function readWire(id, participantId) {
    const { items, corrupt, partial } = readJsonLines(wirePath(id, participantId));
    return { messages: items, corrupt, partial: !!partial };
  }

  function destroyUnused() {
    /* rooms are never deleted automatically; persisted transcripts are the operator's record */
  }

  return {
    root,
    dirFor,
    listRooms,
    getMeta,
    create,
    patchMeta,
    touch,
    appendEvent,
    putEvent,
    readEvents,
    appendWire,
    readWire,
    destroyUnused
  };
}

module.exports = { createRoomStore, foldEvents };
