'use strict';

/**
 * Tool execution for Agent Link.
 *
 * The executor confines every path to the agent's private scratch workspace,
 * caps output, kills the process tree on timeout or cancellation, and refuses
 * argv-less commands. It never chooses a tool: the gate has already decided.
 *
 * Artifact readers work on the conversation's shared artifact store instead of
 * the scratch folder, so any participant can read what another participant made.
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const IGNORED_DIRS = new Set(['.harness', '__pycache__', '.git', 'node_modules', '.venv', 'venv']);
const MAX_LIST_ENTRIES = 400;

class ToolError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = 'ToolError';
    this.info = info;
  }
}

class CancelledError extends Error {
  constructor(message = 'Cancelled by Stop.') {
    super(message);
    this.name = 'CancelledError';
  }
}

const ARTIFACT_KINDS = {
  '.csv': 'csv', '.tsv': 'tsv', '.md': 'markdown', '.txt': 'text', '.json': 'json', '.jsonl': 'jsonl',
  '.py': 'python', '.js': 'javascript', '.html': 'html', '.css': 'css', '.yaml': 'yaml', '.yml': 'yaml',
  '.log': 'log', '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.pdf': 'pdf'
};

function kindFor(relPath) {
  return ARTIFACT_KINDS[path.extname(relPath).toLowerCase()] || 'file';
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function inside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Resolve a model-supplied relative path, refusing absolute paths and escapes. */
function resolveInWorkspace(workspace, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) throw new ToolError('path must be a non-empty string');
  if (relPath.includes('\0')) throw new ToolError('path contains a NUL byte');
  if (path.isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath) || relPath.startsWith('\\\\')) {
    throw new ToolError(`path must be relative to your scratch workspace: ${relPath}`);
  }
  const root = path.resolve(workspace);
  const abs = path.resolve(root, relPath);
  if (!inside(root, abs)) throw new ToolError(`path escapes your scratch workspace: ${relPath}`);
  /* Follow the symlinks of the existing prefix so a link cannot point outside. */
  let probe = abs;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  try {
    const real = fs.realpathSync.native(probe);
    if (!inside(fs.realpathSync.native(root), real)) {
      throw new ToolError(`path resolves outside your scratch workspace through a link: ${relPath}`);
    }
  } catch (err) {
    if (err instanceof ToolError) throw err;
    /* prefix resolution failed; the containment check above already passed */
  }
  return abs;
}

function capText(text, maxBytes) {
  const buf = Buffer.isBuffer(text) ? text : Buffer.from(String(text || ''), 'utf8');
  if (buf.length <= maxBytes) return { text: buf.toString('utf8'), truncated: false };
  return {
    text: `${buf.subarray(0, maxBytes).toString('utf8')}\n… [truncated ${buf.length - maxBytes} bytes]`,
    truncated: true
  };
}

function childEnv() {
  const keep = [
    'PATH', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE',
    'HOME', 'LANG', 'LC_ALL', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'APPDATA', 'LOCALAPPDATA'
  ];
  const env = {};
  for (const key of keep) if (process.env[key] != null) env[key] = process.env[key];
  env.PYTHONIOENCODING = 'utf-8';
  env.PYTHONUTF8 = '1';
  env.PYTHONUNBUFFERED = '1';
  return env;
}

function findExecutable(name) {
  if (!name) return null;
  const win = process.platform === 'win32';
  /* A fully-qualified executable is accepted; batch files never are, because they need a shell. */
  if (path.isAbsolute(name)) {
    try {
      const st = fs.statSync(name);
      if (st.isFile() && !/\\.(bat|cmd)$/i.test(name)) return name;
    } catch (err) {
      return null;
    }
    return null;
  }
  const exts = win ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const dirs = (process.env.PATH || '').split(win ? ';' : ':').filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile()) {
          if (win && /\.(bat|cmd)$/i.test(candidate)) return null;
          return candidate;
        }
      } catch (err) {
        /* keep looking */
      }
    }
  }
  return null;
}

let pythonCache;
function pythonPath(config) {
  if (config && config.python && config.python.path) return config.python.path;
  if (pythonCache !== undefined) return pythonCache;
  pythonCache = findExecutable('python') || findExecutable('python3');
  return pythonCache;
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
    /* best effort; the close event reports reality */
  }
}

function runProcess({ file, args, cwd, timeoutMs, signal, onSpawn }) {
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
      reject(new ToolError(`could not start ${file}: ${err.message}`));
      return;
    }
    if (onSpawn) onSpawn(child);

    const cap = 1 << 20;
    child.stdout.on('data', (b) => { if (stdout.length < cap) stdout += b.toString('utf8'); });
    child.stderr.on('data', (b) => { if (stderr.length < cap) stderr += b.toString('utf8'); });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ ...result, stdout, stderr, durationMs: Date.now() - started, pid: child.pid });
    };

    const abort = () => {
      cancelled = true;
      killTree(child);
    };
    const onAbort = () => abort();
    if (signal) {
      if (signal.aborted) {
        killTree(child);
        cancelled = true;
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, Math.max(1000, timeoutMs));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(new ToolError(`could not run ${path.basename(file)}: ${err.message}`));
    });
    child.on('close', (code, sig) => {
      finish({ exit: typeof code === 'number' ? code : null, signal: sig || null, timedOut, cancelled });
    });
  });
}

async function listDir(workspace, rel) {
  const abs = resolveInWorkspace(workspace, rel);
  let entries;
  try {
    entries = await fsp.readdir(abs, { withFileTypes: true });
  } catch (err) {
    throw new ToolError(`fs.list failed for ${rel}: ${err.code || err.message}`);
  }
  const out = [];
  for (const ent of entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))) {
    if (out.length >= MAX_LIST_ENTRIES) break;
    const row = { name: ent.name, type: ent.isDirectory() ? 'dir' : ent.isFile() ? 'file' : 'other' };
    if (ent.isFile()) {
      try {
        row.bytes = (await fsp.stat(path.join(abs, ent.name))).size;
      } catch (err) {
        /* size is best effort */
      }
    }
    out.push(row);
  }
  return { output: JSON.stringify({ path: rel, entries: out, truncated: entries.length > out.length }), exit: 0, artifacts: [] };
}

async function readFile(workspace, rel, maxBytes) {
  const abs = resolveInWorkspace(workspace, rel);
  let st;
  try {
    st = await fsp.stat(abs);
  } catch (err) {
    throw new ToolError(`fs.read failed for ${rel}: ${err.code || err.message}`);
  }
  if (!st.isFile()) throw new ToolError(`fs.read: ${rel} is not a file`);
  const budget = Math.min(Number(maxBytes) > 0 ? Number(maxBytes) : 65536, st.size, 262144);
  const handle = await fsp.open(abs, 'r');
  const buf = Buffer.alloc(budget);
  await handle.read(buf, 0, budget, 0);
  await handle.close();
  if (buf.subarray(0, 8192).includes(0)) throw new ToolError(`fs.read: ${rel} looks binary`);
  return {
    output: buf.toString('utf8') + (st.size > budget ? `\n… [file is ${st.size} bytes; read ${budget}]` : ''),
    exit: 0,
    artifacts: []
  };
}

async function writeFile(workspace, rel, content, limits, options = {}) {
  if (typeof content !== 'string') throw new ToolError('fs.write: content must be a string');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > limits.maxWriteBytes) throw new ToolError(`fs.write: content is ${bytes} bytes, over the ${limits.maxWriteBytes} byte limit`);
  const abs = resolveInWorkspace(workspace, rel);
  if (abs === path.resolve(workspace)) throw new ToolError('fs.write: path must name a file inside your scratch workspace');
  ensureDir(path.dirname(abs));
  if (options.createOnly === true) {
    /* A LABS room authorizes creation, not replacement. The exclusive create is atomic, so a
       file that appeared after the gate's check is refused rather than silently overwritten. */
    try {
      await fsp.writeFile(abs, content, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        throw new ToolError(`fs.write: ${rel} already exists; overwriting needs operator approval. Nothing was written.`);
      }
      throw err;
    }
  } else {
    const tmp = `${abs}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
    await fsp.writeFile(tmp, content, 'utf8');
    await fsp.rename(tmp, abs);
  }
  const digest = sha256(Buffer.from(content, 'utf8'));
  return {
    output: `wrote ${bytes} bytes to ${rel} (sha256 ${digest.slice(0, 16)}…)`,
    exit: 0,
    artifacts: [{ name: path.basename(rel), rel, bytes, sha256: digest, kind: kindFor(rel), content: content.slice(0, limits.maxArtifactPreviewBytes) }]
  };
}

async function snapshotTree(root) {
  const map = new Map();
  const walk = async (dir, relBase, depth) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
      return;
    }
    for (const ent of entries) {
      if (IGNORED_DIRS.has(ent.name)) continue;
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) await walk(abs, rel, depth + 1);
      else if (ent.isFile()) {
        try {
          const st = await fsp.stat(abs);
          map.set(rel, { size: st.size, mtimeMs: st.mtimeMs });
        } catch (err) {
          /* skip */
        }
      }
      if (map.size > 2000) return;
    }
  };
  await walk(root, '', 0);
  return map;
}

async function artifactFrom(root, rel, limits) {
  const abs = path.join(root, rel);
  const st = await fsp.stat(abs);
  const buf = await fsp.readFile(abs);
  const binary = buf.subarray(0, 8192).includes(0);
  const content = binary ? null : buf.toString('utf8').slice(0, limits.maxArtifactPreviewBytes);
  return { name: path.basename(rel), rel, bytes: st.size, sha256: sha256(buf), kind: kindFor(rel), content };
}

async function commandArtifacts(before, after, root, limits) {
  const out = [];
  for (const [rel, info] of after) {
    const prev = before.get(rel);
    if (!prev || prev.size !== info.size || Math.abs(prev.mtimeMs - info.mtimeMs) > 1) {
      out.push(await artifactFrom(root, rel, limits));
    }
  }
  return out;
}

function artifactStore(ctx) {
  const { store, conversation } = ctx;
  if (!store || !conversation) throw new ToolError('artifacts are unavailable: no conversation is bound to this call');
  return store.readArtifacts().filter((a) => a.conversation === conversation);
}

async function execute(name, args, ctx) {
  const { workspace, limits, signal, onSpawn, config } = ctx;
  const a = args && typeof args === 'object' ? args : {};
  const timeoutMs = Math.min(
    Math.max(1000, Number(a.timeout_s) > 0 ? Number(a.timeout_s) * 1000 : limits.defaultCommandTimeoutS * 1000),
    limits.toolTimeoutMs
  );

  if (name === 'fs.list') return listDir(workspace, a.path == null ? '.' : String(a.path));
  if (name === 'fs.read') return readFile(workspace, a.path, a.max_bytes);
  if (name === 'fs.write') return writeFile(workspace, a.path, a.content, limits, { createOnly: ctx.createOnly === true });

  if (name === 'artifact.list') {
    const rows = artifactStore(ctx).map((art) => ({
      id: art.id, name: art.name, bytes: art.bytes, sha256: art.sha256, kind: art.kind,
      origin: art.origin || null, messageId: art.messageId || null
    }));
    return { output: JSON.stringify({ artifacts: rows }), exit: 0, artifacts: [] };
  }

  if (name === 'artifact.read') {
    const id = String(a.id || '');
    const art = artifactStore(ctx).find((x) => x.id === id);
    if (!art) throw new ToolError(`artifact.read: ${id || '(none)'} is not an artifact of this conversation`);
    let buf;
    try {
      buf = await fsp.readFile(ctx.store.artifactPath(art));
    } catch (err) {
      throw new ToolError(`artifact.read: payload for ${id} is missing from disk`);
    }
    if (buf.subarray(0, 8192).includes(0)) throw new ToolError(`artifact.read: ${art.name} is binary`);
    const stored = buf.toString('utf8').slice(0, limits.maxArtifactPreviewBytes);
    const totalChars = stored.length;
    /* The slice is bounded by the CALLING agent's prompt, not by one flat cap: a 32K coordinator can
       take a whole worker section in one call, while a 4K worker gets a small slice and the exact
       character to continue from. The result cap leaves room for the header and the trailer. */
    const resultCap = Math.max(600, (Number(limits.maxToolResultChars) || 1200) - 320);
    const asked = Number(a.max_chars) > 0 ? Number(a.max_chars) : Number(a.max_bytes);
    const maxChars = Math.max(200, Math.min(asked > 0 ? Math.floor(asked) : resultCap, resultCap));
    const offset = Math.max(0, Math.min(Number(a.offset) > 0 ? Math.floor(Number(a.offset)) : 0, totalChars));
    const end = Math.min(totalChars, offset + maxChars);
    const more = end < totalChars;
    const head = `artifact ${art.id} "${art.name}" (${art.bytes} bytes, ${totalChars} characters, sha256 ${String(art.sha256).slice(0, 16)}…, origin ${art.origin || 'agent'}):\n`;
    const foot = more
      ? `\n… [characters ${offset}–${end} of ${totalChars}; continue with artifact.read {"id":"${art.id}","offset":${end}} — do not read it again from the start]`
      : offset > 0
        ? `\n[end of ${art.name} at character ${end} of ${totalChars}]`
        : '';
    return {
      output: `${head}${stored.slice(offset, end)}${foot}`,
      exit: 0,
      artifacts: [],
      cursor: { id: art.id, totalChars, nextOffset: more ? end : null }
    };
  }

  if (name === 'shell.run') {
    if (!Array.isArray(a.argv) || !a.argv.length) throw new ToolError('shell.run: argv must be a non-empty array');
    if (a.argv.length > 64) throw new ToolError('shell.run: too many arguments');
    const argv = a.argv.map((x) => String(x));
    if (argv.some((x) => !x || x.length > 8192)) throw new ToolError('shell.run: empty or oversized argument');
    const cwd = resolveInWorkspace(workspace, a.cwd ? String(a.cwd) : '.');
    const real = findExecutable(argv[0]);
    if (!real) throw new ToolError(`shell.run: "${argv[0]}" is not an executable on PATH (shell scripts and batch files are not supported)`);
    const before = await snapshotTree(workspace);
    const res = await runProcess({ file: real, args: argv.slice(1), cwd, timeoutMs, signal, onSpawn });
    if (res.cancelled) throw new CancelledError();
    if (res.timedOut) throw new ToolError(`shell.run timed out after ${Math.round(timeoutMs / 1000)} s; the process tree was killed`, { pid: res.pid });
    const after = await snapshotTree(workspace);
    const artifacts = await commandArtifacts(before, after, workspace, limits);
    return { output: res.stdout, error: res.stderr || null, exit: res.exit, durationMs: res.durationMs, pid: res.pid, artifacts, command: argv };
  }

  if (name === 'python.run') {
    if (typeof a.code !== 'string' || !a.code.trim()) throw new ToolError('python.run: code must be a non-empty string');
    if (a.code.length > 200000) throw new ToolError('python.run: code is too large');
    const interpreter = pythonPath(config);
    if (!interpreter) throw new ToolError('python.run: no Python interpreter found on PATH (set config.python.path)');
    const runId = `py_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    const rel = `.harness/runs/${runId}.py`;
    const abs = path.join(workspace, rel);
    ensureDir(path.dirname(abs));
    await fsp.writeFile(abs, a.code, 'utf8');
    const before = await snapshotTree(workspace);
    const res = await runProcess({ file: interpreter, args: [abs], cwd: path.resolve(workspace), timeoutMs, signal, onSpawn });
    if (res.cancelled) throw new CancelledError();
    if (res.timedOut) throw new ToolError(`python.run timed out after ${Math.round(timeoutMs / 1000)} s; the process tree was killed`, { pid: res.pid });
    const after = await snapshotTree(workspace);
    const artifacts = await commandArtifacts(before, after, workspace, limits);
    return { output: res.stdout, error: res.stderr || null, exit: res.exit, durationMs: res.durationMs, pid: res.pid, artifacts, interpreter, script: rel };
  }

  throw new ToolError(`tool not implemented: ${name}`);
}

module.exports = {
  execute,
  ToolError,
  CancelledError,
  resolveInWorkspace,
  findExecutable,
  pythonPath,
  killTree,
  kindFor,
  capText,
  sha256,
  ensureDir
};
