'use strict';

/**
 * Persistent store for Agent Link R0.
 *
 * Layout (all under dataDir):
 *   conversations/<cnv_id>/meta.json        conversation, participants, counters, gates
 *   conversations/<cnv_id>/messages.jsonl   append-only message log
 *   conversations/<cnv_id>/artifacts/       artifact payloads, one file per artifact
 *   artifacts.jsonl                         artifact index (id, sha256, bytes, owner message)
 *   approvals.jsonl                         approval log (folded by id: request then decision)
 *   activity.jsonl                          operator-visible activity feed
 *
 * JSONL is append-only: a crash can leave a partial last line, which readJsonLines
 * reports separately instead of parsing. No message is ever rewritten.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  ensureDir,
  writeJsonSync,
  readJson,
  appendJsonLineSync,
  readJsonLines,
  sha256,
  nowIso,
  shortId
} = require('./state');

const CONV_ID = /^cnv_[a-z0-9]+$/;

function createStore({ dataDir }) {
  const convRoot = path.join(dataDir, 'conversations');
  const activityFile = path.join(dataDir, 'activity.jsonl');
  const approvalFile = path.join(dataDir, 'approvals.jsonl');
  const artifactFile = path.join(dataDir, 'artifacts.jsonl');
  ensureDir(convRoot);

  const convDir = (id) => path.join(convRoot, id);
  const metaPath = (id) => path.join(convDir(id), 'meta.json');
  const msgPath = (id) => path.join(convDir(id), 'messages.jsonl');
  const artDir = (id) => path.join(convDir(id), 'artifacts');

  function listConversations() {
    let names = [];
    try {
      names = fs
        .readdirSync(convRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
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

  function getConversation(id) {
    if (!CONV_ID.test(String(id || ''))) return null;
    const meta = readJson(metaPath(id), null);
    return meta && meta.id === id ? meta : null;
  }

  function createConversation({ topic, participants, createdBy = 'operator', mode = null, handbook = false, skill = null }) {
    const id = shortId('cnv');
    const now = nowIso();
    const meta = {
      id,
      topic: String(topic || 'Untitled conversation').slice(0, 200),
      participants: [...new Set((participants || []).map(String))],
      createdBy,
      state: 'open',
      created: now,
      updated: now,
      counters: { messages: 0, turns: 0, perAgent: {}, approvals: 0 },
      gates: {}
    };
    /* Only an explicit operator action opens a LABS room; the mode is written once, here, and
       never inferred from a topic, a participant or a later patch. */
    if (mode === 'labs') {
      meta.mode = 'labs';
      meta.labs = { authorizedBy: createdBy, at: now, policy: 'new-file-creation' };
    }
    /* Doctrine is opt-in per room and written once, by the operator's create call. `true` selects
       the full profile, 'compact' the compact one. Absent or anything else keeps the shipped
       prompt, so a room can never end up running a profile the caller did not name. */
    if (handbook === true) meta.handbook = true;
    else if (handbook === 'compact') meta.handbook = 'compact';
    if (skill) meta.skill = String(skill).toUpperCase();
    ensureDir(convDir(id));
    ensureDir(artDir(id));
    writeJsonSync(metaPath(id), meta);
    return meta;
  }

  const META_KEYS = new Set(['topic', 'state', 'gates', 'counters', 'mode', 'labs', 'autoCollab', 'turns', 'interrupted', 'handbook', 'skill']);

  function patchConversation(id, patch) {
    const meta = getConversation(id);
    if (!meta) return null;
    for (const [key, value] of Object.entries(patch || {})) {
      if (META_KEYS.has(key)) meta[key] = value;
    }
    meta.updated = nowIso();
    writeJsonSync(metaPath(id), meta);
    return meta;
  }

  function appendMessage(id, msg) {
    const meta = getConversation(id);
    if (!meta) throw new Error(`unknown conversation ${id}`);
    ensureDir(convDir(id));
    appendJsonLineSync(msgPath(id), msg);
    meta.counters = meta.counters || {};
    meta.counters.messages = (meta.counters.messages || 0) + 1;
    meta.updated = msg.at || nowIso();
    writeJsonSync(metaPath(id), meta);
    return msg;
  }

  function readMessages(id) {
    const { items, corrupt, partial } = readJsonLines(msgPath(id));
    return { messages: items.filter((m) => m && m.id), corrupt, partial };
  }

  function appendActivity(ev) {
    appendJsonLineSync(activityFile, { at: ev.at || nowIso(), ...ev });
    return ev;
  }

  function readActivity(limit = 120) {
    const { items } = readJsonLines(activityFile);
    return items.slice(-Math.max(1, Math.min(1000, Number(limit) || 120)));
  }

  function appendApproval(rec) {
    appendJsonLineSync(approvalFile, rec);
    return rec;
  }

  /** Approvals are an event log: request first, decision later, folded by id. */
  function readApprovals() {
    const { items } = readJsonLines(approvalFile);
    const map = new Map();
    for (const item of items) {
      if (!item || !item.id) continue;
      map.set(item.id, { ...(map.get(item.id) || {}), ...item });
    }
    return [...map.values()].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  }

  function getApproval(id) {
    return readApprovals().find((a) => a.id === id) || null;
  }

  function recordArtifact(rec) {
    appendJsonLineSync(artifactFile, rec);
    return rec;
  }

  function readArtifacts() {
    return readJsonLines(artifactFile).items.filter((a) => a && a.id);
  }

  function getArtifact(id) {
    return readArtifacts().find((a) => a.id === id) || null;
  }

  /** Write an artifact payload next to its message and index it by content hash. */
  function writeArtifact({ conversation, messageId, name, content, kind, origin }) {
    const safe =
      String(name || 'artifact.txt')
        .replace(/[^A-Za-z0-9._-]/g, '_')
        .slice(0, 80) || 'artifact.txt';
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content == null ? '' : content), 'utf8');
    const sha = sha256(buf);
    /* One file is one artifact. A reply that carries the same file twice (its tool wrote it and the
       envelope repeated it) used to record two identities with one hash, so the coordinator saw
       duplicate contributions. The second reference now resolves to the record that already exists. */
    const same = readArtifacts().find(
      (a) => a.conversation === conversation && a.messageId === messageId && a.name === safe && a.sha256 === sha
    );
    if (same) return same;
    /* Content-addressed ids collided when one turn carried two identical files: a deliverable
       then listed two names against one artifact. The hash stays the prefix, a suffix keeps
       every record addressable on its own. */
    const base = `art_${sha.slice(0, 12)}`;
    const taken = new Set(readArtifacts().map((a) => a.id));
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    const file = `${messageId}__${safe}`;
    ensureDir(artDir(conversation));
    fs.writeFileSync(path.join(artDir(conversation), file), buf);
    const rec = {
      id,
      conversation,
      messageId,
      name: safe,
      bytes: buf.length,
      sha256: sha,
      kind: kind || 'text',
      file,
      origin: origin || 'agent',
      at: nowIso()
    };
    recordArtifact(rec);
    return rec;
  }

  function artifactPath(rec) {
    return path.join(artDir(rec.conversation), rec.file);
  }

  /**
   * Turn markers: one per turn in flight on this conversation, removed when the turn ends. A marker
   * that survives a restart is the only evidence that a turn was killed mid-flight.
   */
  function beginTurn(id, marker) {
    const meta = getConversation(id);
    if (!meta || !marker || !marker.id) return null;
    const turns = { ...(meta.turns || {}), [marker.id]: marker };
    return patchConversation(id, { turns });
  }

  function endTurn(id, turnId) {
    const meta = getConversation(id);
    if (!meta || !turnId) return null;
    const turns = { ...(meta.turns || {}) };
    if (!turns[turnId]) return meta;
    delete turns[turnId];
    return patchConversation(id, { turns });
  }

  function countersOf(meta) {
    return {
      messages: (meta && meta.counters && meta.counters.messages) || 0,
      turns: (meta && meta.counters && meta.counters.turns) || 0,
      perAgent: { ...((meta && meta.counters && meta.counters.perAgent) || {}) },
      approvals: (meta && meta.counters && meta.counters.approvals) || 0
    };
  }

  return {
    convRoot,
    activityFile,
    listConversations,
    getConversation,
    createConversation,
    patchConversation,
    appendMessage,
    readMessages,
    appendActivity,
    readActivity,
    appendApproval,
    readApprovals,
    getApproval,
    writeArtifact,
    readArtifacts,
    getArtifact,
    artifactPath,
    countersOf,
    beginTurn,
    endTurn
  };
}

module.exports = { createStore, CONV_ID };
