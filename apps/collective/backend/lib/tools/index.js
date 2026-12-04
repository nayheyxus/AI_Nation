'use strict';

/**
 * Public surface of the Agent Link tool layer: the registry, the authority gate,
 * the executor and the small helpers a turn needs to record what happened.
 */

const crypto = require('node:crypto');
const registry = require('./registry');
const gate = require('./gate');
const executor = require('./execute');

/** A stable digest of the exact arguments an operator approved. */
function argsHash(tool, args) {
  const canonical = (value) => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') {
      return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value === undefined ? null : value);
  };
  return crypto.createHash('sha256').update(`${tool}\n${canonical(args || {})}`).digest('hex');
}

function normaliseArgs(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  return {};
}

/** One line for the activity log and the model's own context. */
function summarise(tool, result) {
  if (!result) return `${tool}: no result`;
  const bits = [`exit ${result.exit}`];
  if (result.error) bits.push(`stderr ${String(result.error).trim().split('\n')[0].slice(0, 120)}`);
  if (result.durationMs != null) bits.push(`${result.durationMs} ms`);
  if (Array.isArray(result.artifacts) && result.artifacts.length) bits.push(`${result.artifacts.length} artifact(s)`);
  return `${tool}: ${bits.join(', ')}`;
}

module.exports = {
  TOOL_DEFS: registry.TOOL_DEFS,
  TOOL_IDS: registry.TOOL_IDS,
  profileFor: registry.profileFor,
  defsFor: registry.defsFor,
  defOf: registry.defOf,
  describe: registry.describe,
  decide: gate.decide,
  COMMAND_TOOLS: gate.COMMAND_TOOLS,
  execute: executor.execute,
  ToolError: executor.ToolError,
  CancelledError: executor.CancelledError,
  argsHash,
  normaliseArgs,
  summarise
};
