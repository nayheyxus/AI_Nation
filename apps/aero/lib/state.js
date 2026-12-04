'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeAtomicSync(file, data) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function writeJsonSync(file, value) {
  writeAtomicSync(file, JSON.stringify(value, null, 2) + '\n');
}

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return fallback;
  }
}

function appendJsonLineSync(file, obj) {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8');
}

/**
 * Reads JSONL without hiding damage: malformed lines are counted, a trailing
 * partial line (crash mid-append) is reported separately and never parsed.
 */
function readJsonLines(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { items: [], corrupt: 0, partial: '', missing: true };
    throw err;
  }
  const lines = raw.split('\n');
  const partial = lines.pop() || '';
  const items = [];
  let corrupt = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      items.push(JSON.parse(line));
    } catch (err) {
      corrupt += 1;
    }
  }
  return { items, corrupt, partial, missing: false };
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function nowIso() {
  return new Date().toISOString();
}

function shortId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
}

function stamp() {
  return new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
}

module.exports = {
  ensureDir,
  writeAtomicSync,
  writeJsonSync,
  readJson,
  appendJsonLineSync,
  readJsonLines,
  sha256,
  nowIso,
  shortId,
  stamp
};
