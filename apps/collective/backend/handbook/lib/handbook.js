'use strict';

/**
 * Handbook composition: persistent identity + shared doctrine + live environment + one skill.
 *
 * The current assignment is *not* repeated here — Agent Link already puts the newest message and
 * the collaborative brief in the turn prompt, and duplicating them is what pushes 4K machines over
 * their window. This module returns the block that replaces the old role/instructions/hardware
 * lines in that prompt, so the handbook adds procedure without adding a second copy of the task.
 */

const fs = require('node:fs');
const path = require('node:path');
const registry = require('./registry');
const skills = require('./skills');

const ROOT = registry.ROOT;
const DOCTRINE = path.join(ROOT, 'doctrine', 'DOCTRINE.md');

function parseProfile(raw) {
  const text = String(raw).replace(/\r\n/g, '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta = {};
  let body = text;
  if (match) {
    const lines = match[1].split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^([A-Za-z_]+):\s*(.*)$/);
      if (!m) continue;
      if (m[2] === '|') {
        const block = [];
        for (let j = i + 1; j < lines.length && /^\s{2,}/.test(lines[j]); j += 1) block.push(lines[j].trim());
        meta[m[1]] = block.join('\n');
      } else {
        meta[m[1]] = m[2].trim();
      }
    }
    body = match[2];
  }
  return { meta, body: body.trim() };
}

/** The compact identity line(s) the prompt gets: the `prompt:` frontmatter field when present. */
function identityBlock(identityId) {
  const file = path.join(registry.IDENTITIES_DIR, `${identityId}.md`);
  if (!fs.existsSync(file)) return null;
  const { meta, body } = parseProfile(fs.readFileSync(file, 'utf8'));
  const block = meta.prompt || body;
  return { id: identityId, name: meta.name || identityId, specialty: meta.specialty || '', defaultSkill: meta.default_skill || null, text: block };
}

/** The doctrine's operative section only — the rationale and the boundary note are for humans. */
function doctrineBlock() {
  const raw = fs.readFileSync(DOCTRINE, 'utf8').replace(/\r\n/g, '\n');
  const lines = raw.split('\n');
  const start = lines.findIndex((l) => /^## Nine rules/.test(l));
  const end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  const rules = lines.slice(start + 1, end === -1 ? undefined : end).join('\n').trim();
  return `DOCTRINE — nine rules, in order:\n${rules}\nCapability-first: a working result beats a plan you cannot show. The runtime, not this text, grants authority.`;
}

/* The prompt drops the file's H1 (the header repeats the id) and its `**When.**` paragraph (the
 * header states when). The file keeps both for people reading it; the turn pays for neither. */
function skillPromptBody(skill) {
  return String(skill.body || '')
    .split('\n')
    .filter((line, i) => !(i === 0 && /^# /.test(line)))
    .join('\n')
    .replace(/\*\*When\.\*\*[\s\S]*?\n\n/, '')
    .trim();
}

function skillBlock(skill) {
  const why = String(skill.applies || 'the procedure applies').replace(/\.$/, '');
  const short = why.length > 46 ? `${why.slice(0, 46).replace(/\s+\S*$/, '')}` : why;
  return `SKILL — ${skill.id} · when ${short}.\n${skillPromptBody(skill)}`;
}

/**
 * Compose the block for one turn.
 * @returns {{text:string, identity:string, skill:string, skillReason:string, chars:number, tokensAt3:number}}
 */
function compose({ identityId, assignment = '', skillOverride = null, config = null, peers = [], readiness = null, verifiedAt = null, withDoctrine = true } = {}) {
  const identity = identityBlock(identityId);
  if (!identity) throw new Error(`no identity profile for ${identityId}`);
  const skill = skills.selectSkill(assignment, { defaultSkill: identity.defaultSkill, override: skillOverride });
  const parts = [identity.text, withDoctrine ? doctrineBlock() : '', ''];
  const cfg = config || registry.loadConfig();
  parts.push(registry.environmentBlock({ config: cfg, identityId, peers, readiness, verifiedAt }));
  parts.push(skillBlock(skill));
  const text = parts.filter((p) => p !== null && p !== '').join('\n\n');
  return {
    text,
    identity: identity.id,
    skill: skill.id,
    skillReason: skill.reason,
    chars: text.length,
    tokensAt3: Math.ceil(text.length / 3),
  };
}

/** Convenience for the Agent Link integration: derive identity, peers and assignment from a room. */
function blockFor({ config, agent, conversation, messages, brief = null, readiness = null, skillOverride = null }) {
  const identityId = registry.identityOf(config, agent);
  if (!identityBlock(identityId)) return null;
  const lastInbound = [...(messages || [])].reverse().find((m) => m.recipient === agent.id && m.sender !== 'link');
  const assignment = [lastInbound ? lastInbound.content : '', brief || ''].filter(Boolean).join('\n');
  const peers = (conversation.participants || []).filter((id) => id !== agent.id);
  return compose({
    identityId,
    assignment,
    config,
    peers,
    readiness,
    verifiedAt: agent.verifiedAt,
    skillOverride: conversation.skill || skillOverride,
  });
}

module.exports = { ROOT, DOCTRINE, parseProfile, identityBlock, doctrineBlock, skillBlock, compose, blockFor };
