'use strict';

/**
 * R1 compact profile: the same five parts as the full handbook, sized for a 4K window.
 *
 * It replaces, rather than adds to, the shipped role/instructions/hardware lines. Each part is one
 * short paragraph: identity, four rules, live peer capabilities, one example of the selected skill.
 * Nothing Agent Link's prompt already states (the agent's own model, limit, tools, participants,
 * assignment) is repeated here — that duplication is what made the full block cost 27% of a 4K
 * window.
 */

const fs = require('node:fs');
const path = require('node:path');
const registry = require('./registry');
const skills = require('./skills');
const { parseProfile } = require('./handbook');

const DOCTRINE = path.join(registry.ROOT, 'doctrine', 'DOCTRINE.md');

/** The four operative rules, read from the doctrine file so there is still one source. */
function rules() {
  const lines = fs.readFileSync(DOCTRINE, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => /^## Compact rules/.test(l));
  if (start === -1) throw new Error('doctrine has no "## Compact rules" section');
  const end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  /* Only the numbered rules go into the turn: the paragraph under them explains the profile to a
     human reader and is not worth its tokens in a 4K window. */
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .filter((l) => /^\d+\. /.test(l))
    .join('\n')
    .trim();
}

/** One line per persona: `prompt_compact:` from the identity file. */
function identityLine(identityId) {
  const file = path.join(registry.IDENTITIES_DIR, `${identityId}.md`);
  if (!fs.existsSync(file)) return null;
  const { meta, body } = parseProfile(fs.readFileSync(file, 'utf8'));
  const text = String(meta.prompt_compact || body.split('\n\n')[0] || '').trim();
  if (!text) return null;
  return { id: identityId, name: meta.name || identityId, defaultSkill: meta.default_skill || null, text };
}

/* Only capabilities another agent would delegate against; the peer's read tools are implied. */
const PEER_CAPS = ['fs.write', 'shell.run', 'python.run'];

function peersBlock({ config, peers = [], readiness = null }) {
  const rows = [];
  for (const p of peers || []) {
    const pid = typeof p === 'string' ? p : p.identity;
    const a = registry.resolveAgent(config, pid);
    if (!a) continue;
    const caps = (a.tools || []).filter((t) => PEER_CAPS.includes(t));
    const state = (typeof p === 'object' && p.state) || registry.readinessOf(readiness, registry.identityOf(config, a));
    rows.push(
      `${a.id} (${a.name}, ctx ${a.contextLimit || '?'}, ${state || 'state unreported'}${caps.length ? `, can ${caps.join('/')}` : ''})`
    );
  }
  return rows.length ? `PEERS — ${rows.join('; ')}.` : '';
}

function exampleFor(skill) {
  const text = String(skill.compact || '').trim();
  return text ? `EXAMPLE (${skill.id}) — ${text}` : '';
}

/**
 * Compose the compact block for one turn.
 * @returns {{text:string, identity:string, skill:string, skillReason:string, chars:number, tokensAt3:number, profile:string}}
 */
function compose({ identityId, assignment = '', skillOverride = null, config = null, peers = [], readiness = null } = {}) {
  const identity = identityLine(identityId);
  if (!identity) throw new Error(`no identity profile for ${identityId}`);
  const skill = skills.selectSkill(assignment, { defaultSkill: identity.defaultSkill, override: skillOverride });
  const cfg = config || registry.loadConfig();
  const text = [
    identity.text,
    `RULES\n${rules()}`,
    peersBlock({ config: cfg, peers, readiness }),
    exampleFor(skill),
  ]
    .filter(Boolean)
    .join('\n');
  return {
    text,
    identity: identity.id,
    skill: skill.id,
    skillReason: skill.reason,
    chars: text.length,
    tokensAt3: Math.ceil(text.length / 3),
    profile: 'compact',
  };
}

/** Same contract as the full profile's `blockFor`, so the turn code can swap one call. */
function blockFor({ config, agent, conversation, messages, brief = null, readiness = null, skillOverride = null }) {
  const identityId = registry.identityOf(config, agent);
  if (!identityLine(identityId)) return null;
  const lastInbound = [...(messages || [])].reverse().find((m) => m.recipient === agent.id && m.sender !== 'link');
  const assignment = [lastInbound ? lastInbound.content : '', brief || ''].filter(Boolean).join('\n');
  const peers = (conversation.participants || []).filter((id) => id !== agent.id);
  return compose({
    identityId,
    assignment,
    config,
    peers,
    readiness,
    skillOverride: conversation.skill || skillOverride,
  });
}

module.exports = { DOCTRINE, rules, identityLine, peersBlock, exampleFor, compose, blockFor };
