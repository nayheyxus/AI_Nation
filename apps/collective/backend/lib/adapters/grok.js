'use strict';

/**
 * Grok CLI adapter: one headless single-turn session per Agent Link turn.
 *
 * The CLI owns its own authenticated session in ~/.grok. Agent Link never reads,
 * copies or logs those credentials, and never passes --always-approve: the agent
 * runs with the CLI's normal permission rules, in a bounded working folder, with
 * subagents disabled, a turn cap, and web tools off. Output is the CLI's own
 * JSON result (text, session id, usage, cost).
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { ensureDir, shortId } = require('../state');

function childEnv() {
  const keep = [
    'PATH', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'COMSPEC', 'TEMP', 'TMP',
    'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'LANG', 'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE', 'USERNAME', 'USERDOMAIN'
  ];
  const env = {};
  for (const key of keep) if (process.env[key] != null) env[key] = process.env[key];
  env.GROK_DISABLE_TELEMETRY = process.env.GROK_DISABLE_TELEMETRY || '1';
  return env;
}

function killTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      const k = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('error', () => {});
    } else {
      child.kill('SIGKILL');
    }
  } catch (err) {
    /* the close handler reports reality */
  }
}

function runProcess({ file, args, cwd, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let cancelled = false;

    let child;
    try {
      child = spawn(file, args, { cwd, env: childEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      reject(new Error(`could not start ${path.basename(file)}: ${err.message}`));
      return;
    }

    child.stdout.on('data', (b) => {
      if (stdout.length < 4 << 20) stdout += b.toString('utf8');
    });
    child.stderr.on('data', (b) => {
      if (stderr.length < 1 << 20) stderr += b.toString('utf8');
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, Math.max(5000, timeoutMs));
    const onAbort = () => {
      cancelled = true;
      killTree(child);
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const finish = (code, sig) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({
        exit: typeof code === 'number' ? code : null,
        signal: sig || null,
        stdout,
        stderr,
        timedOut,
        cancelled,
        durationMs: Date.now() - started,
        pid: child.pid
      });
    };

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(new Error(`could not run ${path.basename(file)}: ${err.message}`));
    });
    child.on('close', finish);
  });
}

function commandFor(agent) {
  const configured = agent.command;
  if (configured && fs.existsSync(configured)) return configured;
  return null;
}

async function probe({ agent, config }) {
  const file = commandFor(agent);
  if (!file) return { ok: false, error: `grok CLI not found at ${agent.command}` };
  const timeoutMs = 30000;
  const res = await runProcess({ file, args: ['--version'], cwd: os.tmpdir(), timeoutMs });
  const version = (res.stdout || res.stderr || '').trim().split('\n')[0];
  return { ok: res.exit === 0, version, error: res.exit === 0 ? null : version };
}

async function run({ agent, config, prompt, cwd, signal, dataDir }) {
  const file = commandFor(agent);
  if (!file) {
    const err = new Error(`grok CLI not found at ${agent.command}`);
    err.status = 503;
    throw err;
  }
  const cfg = (config.adapters && config.adapters['grok-cli']) || {};
  const tmpDir = path.join(dataDir, 'tmp');
  ensureDir(tmpDir);
  const promptFile = path.join(tmpDir, `prompt-${shortId('prm')}.txt`);
  fs.writeFileSync(promptFile, prompt, 'utf8');

  const workdir = path.resolve(cwd);
  ensureDir(workdir);

  /* Structured output: the CLI is asked to answer inside the reply schema, so its
     output is the envelope Agent Link expects rather than free narration. */
  /* --json-schema takes the schema inline, not a path. */
  const schemaFile = path.resolve(__dirname, '..', '..', 'schema', 'reply.schema.json');
  let schemaArgs = [];
  try {
    const schema = JSON.parse(fs.readFileSync(schemaFile, 'utf8'));
    schemaArgs = ['--json-schema', JSON.stringify(schema)];
  } catch (err) {
    schemaArgs = [];
  }
  const args = [
    '--prompt-file',
    promptFile,
    '--cwd',
    workdir,
    ...schemaArgs,
    ...(cfg.args || ['--max-turns', '2', '--no-subagents', '--disable-web-search', '--no-memory', '--output-format', 'json'])
  ];
  const timeoutMs = Number(config.limits && config.limits.turnTimeoutMs) || 180000;
  const res = await runProcess({ file, args, cwd: workdir, timeoutMs, signal });
  if (res.cancelled) {
    const err = new Error('turn cancelled');
    err.status = 499;
    throw err;
  }
  if (res.timedOut) throw new Error(`grok CLI timed out after ${Math.round(timeoutMs / 1000)} s; the process tree was killed`);

  let parsed = null;
  try {
    parsed = JSON.parse(res.stdout.trim());
  } catch (err) {
    parsed = null;
  }
  /* With --json-schema the CLI returns the parsed object as structuredOutput;
     that is the authoritative reply, prefer it over the raw text field. */
  const text =
    parsed && parsed.structuredOutput && typeof parsed.structuredOutput === 'object'
      ? JSON.stringify(parsed.structuredOutput)
      : parsed && typeof parsed.text === 'string'
        ? parsed.text
        : res.stdout;
  if (res.exit !== 0 && !text.trim()) {
    throw new Error(`grok CLI exited ${res.exit}: ${(res.stderr || '').trim().slice(0, 400) || 'no output'}`);
  }
  return {
    adapter: 'grok-cli',
    text,
    servedModel: parsed && parsed.modelUsage ? Object.keys(parsed.modelUsage)[0] : null,
    sessionId: parsed ? parsed.sessionId || null : null,
    usage: parsed ? parsed.usage || null : null,
    costUSD: parsed && typeof parsed.total_cost_usd === 'number' ? parsed.total_cost_usd : null,
    numTurns: parsed ? parsed.num_turns || null : null,
    exit: res.exit,
    stderr: (res.stderr || '').trim().slice(0, 400) || null,
    promptFile,
    durationMs: res.durationMs
  };
}

module.exports = { run, probe, kind: 'grok-cli' };
