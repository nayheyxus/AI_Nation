'use strict';

/**
 * One store, one serving process.
 *
 * The store is plain files (JSONL message logs, `meta.json` rewrites, artifact directories). Two
 * processes pointed at the same directory would interleave appends and lose rewrites, so a start
 * takes `data/.instance.json` and refuses to continue while a live process holds it. A lock left by
 * a dead process is taken over; that is how a crash is recovered without manual cleanup.
 */

const fs = require('node:fs');
const path = require('node:path');

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function lockPath(dataDir) {
  return path.join(dataDir, '.instance.json');
}

function readLock(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(lockPath(dataDir), 'utf8'));
  } catch (err) {
    return null;
  }
}

/**
 * Take the store's lock, or throw with the holder's details. Returns the release function.
 */
function acquireInstanceLock(dataDir, info = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const held = readLock(dataDir);
  if (held && held.pid !== process.pid && alive(held.pid)) {
    const err = new Error(
      `data directory ${dataDir} is already served by pid ${held.pid} (port ${held.port || '?'}, ${held.version || '?'})`
    );
    err.code = 'ESTORELOCKED';
    err.holder = held;
    throw err;
  }
  const record = {
    pid: process.pid,
    port: info.port || null,
    version: info.version || null,
    startedAt: new Date().toISOString(),
    host: info.host || null
  };
  fs.writeFileSync(lockPath(dataDir), JSON.stringify(record), 'utf8');
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const current = readLock(dataDir);
    if (current && current.pid === process.pid) {
      try {
        fs.unlinkSync(lockPath(dataDir));
      } catch (err) {
        /* nothing to clean up */
      }
    }
  };
  return { record, release };
}

module.exports = { acquireInstanceLock, readLock, lockPath, alive };
