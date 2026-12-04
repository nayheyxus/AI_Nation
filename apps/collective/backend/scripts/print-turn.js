'use strict';

/** Pretty-print an Agent Link turn/message API response from stdin. */
let raw = '';
process.stdin.on('data', (d) => {
  raw += d;
});
process.stdin.on('end', () => {
  let r;
  try {
    r = JSON.parse(raw);
  } catch (err) {
    console.log('RAW:', raw.slice(0, 4000));
    return;
  }
  if (r.error) {
    console.log('ERROR', r.status || '', r.error);
    return;
  }
  if (r.status) console.log('status', r.status);
  if (r.turn) {
    console.log(
      `  adapter ${r.turn.adapter} | model ${r.turn.model} | ${r.turn.durationMs} ms | parse ${r.turn.parse}` +
        (r.turn.costUSD != null ? ` | cost $${r.turn.costUSD}` : '') +
        (r.turn.numTurns != null ? ` | cli turns ${r.turn.numTurns}` : '')
    );
    if (r.turn.usage) console.log('  usage', JSON.stringify(r.turn.usage));
  }
  if (r.approval) console.log(`  approval ${r.approval.id} | ${r.approval.kind} | ${r.approval.subject}`);
  for (const m of r.messages || []) {
    const arts = (m.artifacts || []).map((a) => `${a.id} "${a.name}" ${a.bytes}B sha256:${String(a.sha256).slice(0, 12)}`).join('; ');
    console.log(`  [${m.type}] ${m.sender} → ${m.recipient} | ${m.id}${arts ? ` | ${arts}` : ''}`);
    console.log(
      String(m.content)
        .split('\n')
        .map((l) => `    ${l}`)
        .join('\n')
    );
  }
  if (r.refused && r.refused.length) console.log('  refused', JSON.stringify(r.refused));
  if (r.budget) console.log('  budget', JSON.stringify(r.budget));
  if (r.execution) console.log('  execution', JSON.stringify(r.execution));
});
