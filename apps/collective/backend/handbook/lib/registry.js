'use strict';

/**
 * Live registry reader.
 *
 * Environment metadata is *read*, never written here. The roster, model, context limit, tool
 * profile, authority and readiness all come from the Agent Link configuration plus a readiness
 * probe; this module only formats them. If a field is absent it is reported as unreported rather
 * than filled from an identity description.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
/* The handbook ships inside the Agent Link tree, so the persona roster it describes is the
   roster this process is running: handbook/../config.json. */
const DEFAULT_CONFIG = path.join(ROOT, '..', 'config.json');
const IDENTITIES_DIR = path.join(ROOT, 'identities');

function loadConfig(configPath = process.env.AIN_HANDBOOK_CONFIG || DEFAULT_CONFIG) {
  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

function agentRoster(config) {
  return (config.agents || []).filter((a) => a.kind === 'agent');
}

/** The persona ids that have a profile file, lowercase. */
function identityIds() {
  try {
    return fs
      .readdirSync(IDENTITIES_DIR)
      .filter((f) => f.endsWith('.md'))
      .map((f) => f.replace(/\.md$/, ''))
      .sort();
  } catch (err) {
    return [];
  }
}

/**
 * Resolve a persona id to its roster row. The roster id is the machine call-sign (msi, asus);
 * the persona is the name the operator assigned (Forge, Scout). Both are real registry facts,
 * which is why the lookup tries id and then name and never invents a third.
 */
function resolveAgent(config, identityId) {
  const agents = agentRoster(config);
  const wanted = String(identityId || '').toLowerCase();
  return (
    agents.find((a) => String(a.id).toLowerCase() === wanted) ||
    agents.find((a) => String(a.name || '').toLowerCase() === wanted) ||
    null
  );
}

/** Persona id for a roster row: its name when a profile exists, else its id. */
function identityOf(config, agent) {
  if (!agent) return null;
  const ids = identityIds();
  const byName = String(agent.name || '').toLowerCase();
  if (ids.includes(byName)) return byName;
  if (ids.includes(String(agent.id).toLowerCase())) return String(agent.id).toLowerCase();
  return String(agent.id).toLowerCase();
}

function readinessOf(readiness, identityId) {
  if (!readiness) return null;
  const rec =
    readiness[identityId] ||
    Object.values(readiness).find((r) => r && String(r.agent || '').toLowerCase() === String(identityId).toLowerCase());
  if (!rec) return null;
  if (rec.ok === true) return 'ready';
  const why = rec.http ? `HTTP ${rec.http}` : rec.error ? String(rec.error).slice(0, 60) : 'unreachable';
  return `unavailable (${why})`;
}

function toolList(agent) {
  return Array.isArray(agent && agent.tools) && agent.tools.length ? agent.tools.join(', ') : 'none';
}

/**
 * The environment block. Four to six lines; every fact traceable to the roster row or probe.
 * `ctx` is the served context limit the registry declares, not a guess from the model name.
 */
function environmentBlock({ config, identityId, peers = [], readiness = null, verifiedAt = null }) {
  const agent = resolveAgent(config, identityId);
  if (!agent) return `ENVIRONMENT — ${identityId} is not in the live registry. Do not state machine, model or limit facts.`;
  const id = identityOf(config, agent);
  const when = verifiedAt || agent.verifiedAt || 'unreported';
  const lines = [
    `ENVIRONMENT — live registry ${when}.`,
    /* The addressable id is the roster id (`msi`), not the persona name (`Forge`): the reply's
       "to" field and every TASK must use it. Showing both is what stops a model inventing `forge`. */
    `You: ${agent.name}, address "${agent.id}", on ${agent.machine || 'machine unreported'}. Served model: ${agent.model || 'unreported'}. Context: ${agent.contextLimit || 'unreported'} tokens. Authority: ${agent.authority || 'unreported'}.`,
    `Tools this turn: ${toolList(agent)}.`,
  ];
  const others = (peers || [])
    .map((p) => {
      const pid = typeof p === 'string' ? p : p.identity;
      const a = resolveAgent(config, pid);
      if (!a) return `${pid} (not in registry)`;
      const state = (typeof p === 'object' && p.state) || readinessOf(readiness, identityOf(config, a));
      return `${a.id} (${a.name}, ctx ${a.contextLimit || '?'}${state ? `, ${state}` : ''})`;
    })
    .filter(Boolean);
  if (others.length) lines.push(`In this room: ${others.join('; ')}.`);
  lines.push('These are the only machine, model and limit facts you may state.');
  return lines.join('\n');
}

/** Structured snapshot, used by the evidence and by tests. */
function snapshot({ config, readiness = null }) {
  return agentRoster(config).map((a) => ({
    id: a.id,
    identity: identityOf(config, a),
    name: a.name,
    machine: a.machine,
    model: a.model,
    contextLimit: a.contextLimit,
    authority: a.authority,
    tools: a.tools || [],
    verifiedAt: a.verifiedAt || null,
    readiness: readinessOf(readiness, identityOf(config, a)),
  }));
}

module.exports = { ROOT, DEFAULT_CONFIG, IDENTITIES_DIR, loadConfig, agentRoster, identityIds, resolveAgent, identityOf, environmentBlock, snapshot, readinessOf };
