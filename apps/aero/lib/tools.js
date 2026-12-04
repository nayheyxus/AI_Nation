'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ToolError, CancelledError } = require('./errors');
const { sha256, ensureDir, shortId } = require('./state');

const IGNORED_DIRS = new Set(['.harness', '__pycache__', '.git', 'node_modules', '.venv', 'venv']);
const MAX_LIST_ENTRIES = 400;

const TOOL_DEFS = {
  'fs.list': {
    authority: 'read',
    description: 'List files and directories inside the assigned workspace. Returns JSON entries with name, type and size.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path relative to the workspace root. Use "." for the root.' }
      },
      required: []
    }
  },
  'fs.read': {
    authority: 'read',
    description: 'Read a UTF-8 text file inside the workspace. Fails for binary files.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to the workspace root.' },
        max_bytes: { type: 'integer', description: 'Maximum bytes to return (default 65536).' }
      },
      required: ['path']
    }
  },
  'fs.write': {
    authority: 'write',
    description: 'Create or overwrite a UTF-8 text file inside the workspace. Parent directories are created.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to the workspace root.' },
        content: { type: 'string', description: 'Complete file content.' }
      },
      required: ['path', 'content']
    }
  },
  'shell.run': {
    authority: 'write',
    description: 'Run one command as an argv array (no shell string, no background processes) with the workspace as working directory.',
    parameters: {
      type: 'object',
      properties: {
        argv: { type: 'array', items: { type: 'string' }, description: 'Executable and arguments, e.g. ["python","script.py"].' },
        cwd: { type: 'string', description: 'Working directory relative to the workspace root.' },
        timeout_s: { type: 'integer', description: 'Timeout in seconds (default 60).' }
      },
      required: ['argv']
    }
  },
  'python.run': {
    authority: 'write',
    description: 'Run a Python script with the local interpreter, workspace as working directory. The script file is kept under .harness/ for audit.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Python source code to execute.' },
        timeout_s: { type: 'integer', description: 'Timeout in seconds (default 60).' }
      },
      required: ['code']
    }
  }
};

const ARTIFACT_KINDS = {
  '.csv': 'csv',
  '.tsv': 'tsv',
  '.md': 'markdown',
  '.txt': 'text',
  '.json': 'json',
  '.jsonl': 'jsonl',
  '.py': 'python',
  '.js': 'javascript',
  '.html': 'html',
  '.css': 'css',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.log': 'log',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  '.pdf': 'pdf'
};

function kindFor(relPath) {
  return ARTIFACT_KINDS[path.extname(relPath).toLowerCase()] || 'file';
}

function inside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Resolve a model-supplied relative path, refusing absolute paths and escapes. */
function resolveInWorkspace(workspace, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new ToolError('path must be a non-empty string');
  }
  if (relPath.includes('\0')) throw new ToolError('path contains a NUL byte');
  if (path.isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath) || relPath.startsWith('\\\\')) {
    throw new ToolError(`path must be relative to the workspace: ${relPath}`);
  }
  const root = path.resolve(workspace);
  const abs = path.resolve(root, relPath);
  // The workspace root itself is a valid directory (cwd ".", fs.list "."), but never a file target.
  if (!inside(root, abs)) {
    throw new ToolError(`path escapes the workspace: ${relPath}`);
  }
  // Follow symlinks of the existing prefix so a link cannot point outside.
  let probe = abs;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  try {
    const real = fs.realpathSync.native(probe);
    if (!inside(fs.realpathSync.native(root), real)) {
      throw new ToolError(`path resolves outside the workspace through a link: ${relPath}`);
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
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : [''];
  const dirs = (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile()) {
          if (process.platform === 'win32' && /\.(bat|cmd)$/i.test(candidate)) return null;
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
    /* best effort; the close event below reports reality */
  }
}

/**
 * Runs one child process. Output is capped, the PID is reported, and
 * cancellation/timeout kill the whole tree before resolving.
 */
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

    const cap = 1 << 20; // in-memory guard; final output is capped again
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
      finish({
        exit: typeof code === 'number' ? code : null,
        signal: sig || null,
        timedOut,
        cancelled
      });
    });
  });
}

async function listDir(workspace, rel, limits) {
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
  return {
    output: JSON.stringify({ path: rel, entries: out, truncated: entries.length > out.length }, null, 1),
    exit: 0
  };
}

async function readFile(workspace, rel, maxBytes, limits) {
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
  const capped = capText(buf, budget);
  return {
    output: capped.text + (st.size > budget ? `\n… [file is ${st.size} bytes; read ${budget}]` : ''),
    exit: 0
  };
}

async function writeFile(workspace, rel, content, limits) {
  if (typeof content !== 'string') throw new ToolError('fs.write: content must be a string');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > limits.maxWriteBytes) {
    throw new ToolError(`fs.write: content is ${bytes} bytes, over the ${limits.maxWriteBytes} byte limit`);
  }
  const abs = resolveInWorkspace(workspace, rel);
  if (abs === path.resolve(workspace)) throw new ToolError('fs.write: path must name a file inside the workspace');
  ensureDir(path.dirname(abs));
  const tmp = `${abs}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  await fsp.writeFile(tmp, content, 'utf8');
  await fsp.rename(tmp, abs);
  const digest = sha256(Buffer.from(content, 'utf8'));
  return {
    output: `wrote ${bytes} bytes to ${rel} (sha256 ${digest.slice(0, 16)}…)`,
    exit: 0,
    artifacts: [{ path: rel, abs, bytes, sha: digest, kind: kindFor(rel), preview: content.slice(0, limits.maxArtifactPreviewBytes) }]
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
      if (ent.isDirectory()) {
        await walk(abs, rel, depth + 1);
      } else if (ent.isFile()) {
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

async function artifactFrom(root, rel, limits, onlyIfChanged) {
  const abs = path.join(root, rel);
  const st = await fsp.stat(abs);
  if (onlyIfChanged && onlyIfChanged.size === st.size && Math.abs(onlyIfChanged.mtimeMs - st.mtimeMs) < 1) return null;
  const buf = await fsp.readFile(abs);
  const binary = buf.subarray(0, 8192).includes(0);
  let preview;
  if (!binary && buf.length <= limits.maxArtifactPreviewBytes) preview = buf.toString('utf8');
  else if (!binary) preview = `${buf.subarray(0, limits.maxArtifactPreviewBytes).toString('utf8')}\n… [preview truncated]`;
  return { path: rel, abs, bytes: st.size, sha: sha256(buf), kind: kindFor(rel), preview, binary };
}

function commandArtifacts(before, after, root, limits) {
  const out = [];
  for (const [rel, info] of after) {
    const prev = before.get(rel);
    if (!prev || prev.size !== info.size || Math.abs(prev.mtimeMs - info.mtimeMs) > 1) {
      out.push(artifactFrom(root, rel, limits, null));
    }
  }
  return out;
}

async function execute(name, args, ctx) {
  const { workspace, limits, signal, onSpawn, config } = ctx;
  const a = args && typeof args === 'object' ? args : {};
  if (!TOOL_DEFS[name]) throw new ToolError(`unknown tool: ${name}`);
  const timeoutMs = Math.min(
    Math.max(1000, Number(a.timeout_s) > 0 ? Number(a.timeout_s) * 1000 : limits.defaultCommandTimeoutS * 1000),
    limits.toolTimeoutMs
  );

  if (name === 'fs.list') {
    return listDir(workspace, a.path == null ? '.' : String(a.path), limits);
  }
  if (name === 'fs.read') {
    return readFile(workspace, a.path, a.max_bytes, limits);
  }
  if (name === 'fs.write') {
    return writeFile(workspace, a.path, a.content, limits);
  }
  if (name === 'shell.run') {
    if (!Array.isArray(a.argv) || !a.argv.length) throw new ToolError('shell.run: argv must be a non-empty array');
    if (a.argv.length > 64) throw new ToolError('shell.run: too many arguments');
    const argv = a.argv.map((x) => String(x));
    if (argv.some((x) => !x || x.length > 8192)) throw new ToolError('shell.run: empty or oversized argument');
    const cwd = resolveInWorkspace(workspace, a.cwd ? String(a.cwd) : '.');
    const real = findExecutable(argv[0]);
    if (!real) {
      throw new ToolError(`shell.run: "${argv[0]}" is not an executable on PATH (shell scripts and batch files are not supported)`);
    }
    const before = await snapshotTree(workspace);
    const res = await runProcess({ file: real, args: argv.slice(1), cwd, timeoutMs, signal, onSpawn });
    if (res.cancelled) throw new CancelledError();
    if (res.timedOut) throw new ToolError(`shell.run timed out after ${Math.round(timeoutMs / 1000)} s; the process tree was killed`, { pid: res.pid });
    const after = await snapshotTree(workspace);
    const artifacts = (await Promise.all(commandArtifacts(before, after, workspace, limits))).filter(Boolean);
    return { output: res.stdout, error: res.stderr || null, exit: res.exit, durationMs: res.durationMs, pid: res.pid, artifacts, command: argv };
  }
  if (name === 'python.run') {
    if (typeof a.code !== 'string' || !a.code.trim()) throw new ToolError('python.run: code must be a non-empty string');
    if (a.code.length > 200000) throw new ToolError('python.run: code is too large');
    const interpreter = pythonPath(config);
    if (!interpreter) throw new ToolError('python.run: no Python interpreter found on PATH (set config.python.path)');
    const runId = shortId('py');
    const rel = `.harness/runs/${runId}.py`;
    const abs = path.join(workspace, rel);
    ensureDir(path.dirname(abs));
    await fsp.writeFile(abs, a.code, 'utf8');
    const before = await snapshotTree(workspace);
    const res = await runProcess({ file: interpreter, args: [abs], cwd: path.resolve(workspace), timeoutMs, signal, onSpawn });
    if (res.cancelled) throw new CancelledError();
    if (res.timedOut) throw new ToolError(`python.run timed out after ${Math.round(timeoutMs / 1000)} s; the process tree was killed`, { pid: res.pid });
    const after = await snapshotTree(workspace);
    const artifacts = (await Promise.all(commandArtifacts(before, after, workspace, limits))).filter(Boolean);
    return {
      output: res.stdout,
      error: res.stderr || null,
      exit: res.exit,
      durationMs: res.durationMs,
      pid: res.pid,
      artifacts,
      interpreter,
      script: rel
    };
  }
  throw new ToolError(`tool not implemented: ${name}`);
}

function toolDef(name) {
  const def = TOOL_DEFS[name];
  if (!def) return null;
  return { type: 'function', function: { name, description: def.description, parameters: def.parameters } };
}

module.exports = {
  TOOL_DEFS,
  toolDef,
  execute,
  resolveInWorkspace,
  findExecutable,
  pythonPath,
  killTree,
  kindFor,
  capText
};
