'use strict';

/**
 * Authority decisions for one tool call.
 *
 *   run  — the call may be executed now;
 *   ask  — one operator approval is required before exactly this call;
 *   deny — refused, as a tool result the model can read. Never an exception.
 *
 * Rules, in order:
 *   - the tool must exist and be listed by the agent's roster row;
 *   - read tools run;
 *   - a read-only agent never writes or executes;
 *   - commands (shell.run, python.run) need one approval per call, always;
 *   - inside an operator-authorized LABS room, creating a NEW file in the agent's own scratch
 *     workspace runs without a prompt. The decision carries createOnly, so the executor refuses
 *     to replace a file that appeared between this check and the write. Overwriting an existing
 *     file still asks, and a previous write grant does not skip that question;
 *   - outside a LABS room fs.write runs after an explicit operator grant for this conversation,
 *     otherwise it asks.
 *
 * The gate has no side effects: it may stat the target to tell a new path from an existing one,
 * but it never writes, renames or deletes.
 */

const fs = require('node:fs');
const { TOOL_DEFS } = require('./registry');
const { resolveInWorkspace } = require('./execute');

const COMMAND_TOOLS = new Set(['shell.run', 'python.run']);

/** New or existing? Reuses the executor's containment check so the gate cannot drift from it. */
function targetState(workspace, relPath) {
  if (!workspace) return { error: 'no scratch workspace is bound to this call' };
  try {
    const abs = resolveInWorkspace(workspace, relPath);
    return { abs, exists: fs.existsSync(abs) };
  } catch (err) {
    return { error: String((err && err.message) || err) };
  }
}

function decide({ agent, conversation, tool, args, workspace, labs }) {
  const def = TOOL_DEFS[tool];
  if (!def) return { action: 'deny', reason: `${tool} is not a registry tool.` };
  if (!agent) return { action: 'deny', reason: 'No agent profile is bound to this call.' };
  if (!Array.isArray(agent.tools) || !agent.tools.includes(tool)) {
    return { action: 'deny', reason: `${agent.name || agent.id} does not include ${tool} in its tool profile.` };
  }
  if (def.authority === 'read') return { action: 'run', authorizedBy: 'read tool · no authorization needed' };

  if (agent.authority === 'read-only') {
    return {
      action: 'deny',
      reason: `${agent.name || agent.id} has read-only authority; ${tool} needs write authority. Nothing was executed.`
    };
  }
  if (COMMAND_TOOLS.has(tool)) {
    return { action: 'ask', reason: `${tool} runs with this computer's user permissions and needs approval for every call.` };
  }

  const policy = labs || {};
  const labsRoom =
    policy.enabled === true &&
    policy.autoCreateInScratch === true &&
    Boolean(conversation && conversation.mode === 'labs');

  if (tool === 'fs.write') {
    if (labsRoom) {
      const target = targetState(workspace, args && args.path);
      if (target.error) {
        return { action: 'deny', reason: `fs.write refused: ${target.error}` };
      }
      if (!target.exists) {
        return {
          action: 'run',
          createOnly: true,
          authorizedBy: `LABS room ${conversation.id || ''} · new file in ${agent.id}'s own workspace`.replace('  ', ' ')
        };
      }
      return {
        action: 'ask',
        reason: 'that path already exists in your workspace; overwriting it needs operator approval for this call.'
      };
    }
    const grant = conversation && conversation.gates && conversation.gates.tools && conversation.gates.tools[agent.id];
    if (grant && grant.write === true) {
      return { action: 'run', authorizedBy: `operator grant ${grant.approvalId || ''} · writes enabled for ${agent.id}`.trim() };
    }
    return { action: 'ask', reason: `${tool} writes into the workspace and needs operator approval.` };
  }

  const grant = conversation && conversation.gates && conversation.gates.tools && conversation.gates.tools[agent.id];
  if (grant && grant.write === true) {
    return { action: 'run', authorizedBy: `operator grant ${grant.approvalId || ''} · writes enabled for ${agent.id}`.trim() };
  }
  return { action: 'ask', reason: `${tool} writes into the workspace and needs operator approval.` };
}

module.exports = { decide, COMMAND_TOOLS };
