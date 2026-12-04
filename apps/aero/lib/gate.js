'use strict';

const { TOOL_DEFS } = require('./tools');

/**
 * R1 authority rules:
 *   - a tool the agent profile does not list is refused (the model cannot grant itself tools);
 *   - read tools run;
 *   - a read-only agent never writes or executes;
 *   - commands (shell.run / python.run) always need one approval per call,
 *     even when the session toggle is on: commands are never blanket-approved;
 *   - fs.write runs after an explicit operator session grant, otherwise asks.
 */
function decide({ agent, session, tool, args }) {
  const def = TOOL_DEFS[tool];
  if (!def) return { action: 'deny', reason: `${tool} is not a harness tool.` };
  if (!agent) return { action: 'deny', reason: 'No agent profile is bound to this session.' };
  if (!Array.isArray(agent.tools) || !agent.tools.includes(tool)) {
    return { action: 'deny', reason: `${agent.name} does not include ${tool} in its tool profile.` };
  }
  if (def.authority === 'read') return { action: 'run', authorizedBy: 'read tool · no authorization needed' };

  if (agent.authority === 'read-only') {
    return {
      action: 'deny',
      reason: `${agent.name} has read-only authority; ${tool} needs write authority. Nothing was executed.`
    };
  }
  if (tool === 'shell.run' || tool === 'python.run') {
    return { action: 'ask', reason: `${tool} runs with this computer's user permissions and needs approval for each call.` };
  }
  if (session && session.authorizeWrites) {
    return { action: 'run', authorizedBy: 'session grant · operator enabled writes for this session' };
  }
  return { action: 'ask', reason: `${tool} changes the workspace and needs operator approval.` };
}

module.exports = { decide };
