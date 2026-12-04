'use strict';

/**
 * Probe one inference call per fleet agent to see whether that endpoint returns structured tool
 * calls for the registry schemas. No model is started, stopped or switched: this only asks a
 * serving endpoint what it can do.
 *
 *   node scripts/tool-probe.js [agentId ...]
 */

const fs = require('node:fs');
const path = require('node:path');
const provider = require('../lib/provider');
const tools = require('../lib/tools');

const configPath = path.join(__dirname, '..', 'config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const wanted = process.argv.slice(2);

const agents = config.agents.filter((a) => a.kind === 'agent' && (wanted.length ? wanted.includes(a.id) : true));
const PROBE_TOOLS = ['fs.list', 'fs.write'];
const prompt =
  'Your scratch workspace contains a subfolder named inbox. List the root of your scratch workspace by calling the fs.list tool with path ".". Do not answer in prose: call the tool.';

(async () => {
  const rows = [];
  for (const agent of agents) {
    const apiKey = agent.apiKeyEnv ? process.env[agent.apiKeyEnv] || null : null;
    const started = Date.now();
    let row = { agent: agent.id, machine: agent.machine, endpoint: agent.endpoint, model: agent.model };
    try {
      const res = await provider.chat({
        endpoint: agent.endpoint,
        apiKey,
        model: agent.model,
        messages: [
          { role: 'system', content: 'You are an AI NATION agent. Use the tools you are given.' },
          { role: 'user', content: prompt }
        ],
        tools: tools.defsFor(PROBE_TOOLS),
        temperature: 0.2,
        maxTokens: 220,
        timeoutMs: 180000,
        stream: false
      });
      row = {
        ...row,
        ok: true,
        toolCalls: (res.toolCalls || []).map((c) => ({ name: c.name, args: c.args })),
        finishReason: res.finishReason || null,
        text: String(res.text || '').replace(/\s+/g, ' ').slice(0, 220),
        usage: res.usage || null
      };
    } catch (err) {
      row = { ...row, ok: false, error: String(err && err.message).slice(0, 300) };
    }
    row.durationMs = Date.now() - started;
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  const out = path.join(__dirname, '..', 'work', 'tool-probe.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), probes: rows }, null, 2) + '\n');
  const yes = rows.filter((r) => r.ok && r.toolCalls && r.toolCalls.length).map((r) => r.agent);
  console.log(`\nagents returning structured tool calls: ${yes.length}/${rows.length}${yes.length ? ` (${yes.join(', ')})` : ''}`);
})();
