'use strict';

/* Watches the demo room until the autonomous run stops. Writes one line per poll to demo-run.log
   so the run can be followed without holding a terminal for the whole project. */

const fs = require('node:fs');

const base = 'http://127.0.0.1:8826/api/link';
const id = fs.readFileSync('demo-room.txt', 'utf8').trim();
const log = fs.createWriteStream('demo-run.log', { flags: 'a' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function line(text) {
  const stamp = new Date().toISOString().slice(11, 19);
  log.write(`${stamp} ${text}\n`);
}

(async () => {
  for (let i = 0; i < 240; i += 1) {
    try {
      const res = await fetch(`${base}/conversations/${id}/collaborate`);
      const { collaboration: c } = await res.json();
      line(
        `${c.status} ${c.phase || '-'} turns ${c.runTurns}/${c.runTurnsBudget} current ${c.current || '-'} ` +
          `contrib ${(c.contributions || []).length} deliv ${(c.deliverables || []).length} ` +
          `queue ${(c.queued || []).length} running ${(c.running || []).length} assemblies ${c.assemblies} ` +
          `skipped ${(c.skipped || []).length} ${c.note ? `note=${c.note} ` : ''}${c.error ? `error=${c.error}` : ''}`
      );
      if (c.status !== 'running' && c.status !== 'paused') {
        line(`finished: ${c.status}${c.endedAt ? ` at ${c.endedAt}` : ''}`);
        break;
      }
    } catch (err) {
      line(`poll error: ${err.message}`);
    }
    await sleep(10000);
  }
  log.end();
})();
