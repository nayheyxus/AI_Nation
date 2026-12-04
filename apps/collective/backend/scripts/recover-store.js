'use strict';

/**
 * Reconcile one store directory: mark anything left mid-turn as interrupted.
 *
 *   node scripts/recover-store.js [dataDir]
 *
 * With no argument it reconciles this instance's own store. The argument exists so a store that was
 * served by a different process (for example the operator store, before this instance took over its
 * own) can be reconciled explicitly. It never replays a turn and never touches counters.
 */

const path = require('node:path');
const fs = require('node:fs');
const config = require('../config.json');
const { createStore } = require('../lib/store');
const { createLink } = require('../lib/link');
const { recoverInterruptedTurns } = require('../lib/recover');

const target = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..', config.dataDir);
if (!fs.existsSync(target)) {
  console.error(`no such store: ${target}`);
  process.exit(1);
}
const workDir = path.resolve(__dirname, '..', config.workDir || 'work');
const store = createStore({ dataDir: target });
const link = createLink({ config, store, workDir });
console.log(`store ${target}`);
const recovered = recoverInterruptedTurns({ config, store, link, log: (m) => console.log(`  ${m}`) });
for (const r of recovered) {
  console.log(`  ${r.conversation}: agent ${r.agent || '—'}${r.messageId ? ` message ${r.messageId}` : ''}${r.closedRun ? ' (run closed)' : ''}`);
}
console.log(recovered.length ? `${recovered.length} conversation(s) reconciled; nothing was replayed` : 'nothing to reconcile');
