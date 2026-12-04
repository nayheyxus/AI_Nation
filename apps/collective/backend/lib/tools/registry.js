'use strict';

/**
 * The tool registry: the vocabulary a fleet agent can act with.
 *
 * Every tool is declared once here — name, authority and JSON schema — and an
 * agent may only use what its roster row lists. The model never grants itself a
 * tool: an unknown name or a name outside the agent profile is refused.
 */

const TOOL_DEFS = {
  'fs.list': {
    authority: 'read',
    summary: 'List files and directories in your private scratch workspace.',
    description: 'List files and directories in your private scratch workspace. Returns JSON entries with name, type and size.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory relative to your scratch root. Use "." for the root.' }
      },
      required: []
    }
  },
  'fs.read': {
    authority: 'read',
    summary: 'Read a UTF-8 text file from your scratch workspace.',
    description: 'Read a UTF-8 text file inside your private scratch workspace. Fails for binary files.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to your scratch root.' },
        max_bytes: { type: 'integer', description: 'Maximum bytes to return (default 65536).' }
      },
      required: ['path']
    }
  },
  'fs.write': {
    authority: 'write',
    summary: 'Write a text file into your scratch workspace; the file becomes a shared artifact.',
    description: 'Create or overwrite a UTF-8 text file in your private scratch workspace. Parent directories are created. The written file is published to the conversation as an artifact other agents can read.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to your scratch root.' },
        content: { type: 'string', description: 'Complete file content.' }
      },
      required: ['path', 'content']
    }
  },
  'shell.run': {
    authority: 'write',
    summary: 'Run one command as an argv array in your scratch workspace.',
    description: 'Run one command as an argv array (no shell string, no background processes) with your scratch workspace as the working directory. Needs operator approval for every call.',
    parameters: {
      type: 'object',
      properties: {
        argv: { type: 'array', items: { type: 'string' }, description: 'Executable and arguments, e.g. ["python","script.py"].' },
        cwd: { type: 'string', description: 'Working directory relative to your scratch root.' },
        timeout_s: { type: 'integer', description: 'Timeout in seconds (default 30).' }
      },
      required: ['argv']
    }
  },
  'python.run': {
    authority: 'write',
    summary: 'Run a Python script in your scratch workspace.',
    description: 'Run a Python script with the local interpreter, your scratch workspace as the working directory. The script is kept under .harness/ for audit. Needs operator approval for every call.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Python source code to execute.' },
        timeout_s: { type: 'integer', description: 'Timeout in seconds (default 30).' }
      },
      required: ['code']
    }
  },
  'artifact.list': {
    authority: 'read',
    summary: 'List the shared artifacts of this conversation, whoever produced them.',
    description: 'List every artifact published in this conversation, from any agent or the operator, with id, name, bytes, sha256 and kind.',
    parameters: { type: 'object', properties: {}, required: [] }
  },
  'artifact.read': {
    authority: 'read',
    summary: 'Read a shared artifact produced by any participant.',
    description: 'Read the text of a shared artifact in this conversation by its art_… id, including artifacts another agent produced.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Artifact id, for example art_1a2b3c4d5e6f.' },
        offset: { type: 'integer', description: 'Character to start at (default 0). Use the offset the previous read reported to continue a long artifact.' },
        max_chars: { type: 'integer', description: 'Maximum characters to return; clamped to this agent\'s own prompt budget.' },
        max_bytes: { type: 'integer', description: 'Deprecated alias for max_chars; kept so existing calls still work.' }
      },
      required: ['id']
    }
  }
};

const TOOL_IDS = Object.keys(TOOL_DEFS);

/** An agent's tool profile, filtered to names the registry actually implements. */
function profileFor(agent) {
  const listed = agent && Array.isArray(agent.tools) ? agent.tools.map(String) : [];
  return listed.filter((name) => TOOL_DEFS[name]);
}

function defOf(name) {
  const def = TOOL_DEFS[name];
  if (!def) return null;
  return { type: 'function', function: { name, description: def.description, parameters: def.parameters } };
}

function defsFor(names) {
  return (names || []).map(defOf).filter(Boolean);
}

function describe(names) {
  return (names || []).map((name) => {
    const def = TOOL_DEFS[name];
    return def ? `- ${name} (${def.authority}): ${def.summary}` : `- ${name} (not available)`;
  });
}

module.exports = { TOOL_DEFS, TOOL_IDS, profileFor, defOf, defsFor, describe };
