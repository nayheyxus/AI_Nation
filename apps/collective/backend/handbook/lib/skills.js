'use strict';

/**
 * Procedural skill files and the simplest practical loader.
 *
 * One skill per turn, chosen by deterministic keyword scoring over the assignment text. No
 * embeddings, no vector store, no model call: the same assignment always selects the same skill,
 * and an explicit override always wins. The identity's default skill breaks ties, and COMPLETE is
 * the fallback, so a turn is never without one.
 */

const fs = require('node:fs');
const path = require('node:path');

const SKILLS_DIR = path.join(__dirname, '..', 'skills');

const KEYWORDS = {
  DELEGATE: ['delegate', 'delegat', 'assign', 'coordinator', 'hand off', 'split the work', 'one task', 'task to'],
  /* `artifact` belongs to INVESTIGATE, not here: reading one is looking, not producing. Measured in
     iteration 1, where ARTIFACTS won a read-only task and pushed the model into a tool loop. */
  ARTIFACTS: ['share', 'publish', 'file', 'document', 'wrote', 'write'],
  IMPLEMENT: ['implement', 'build', 'code', 'script', 'fix', 'function', 'program', 'compile'],
  INVESTIGATE: ['investigate', 'find', 'check', 'probe', 'verify', 'research', 'which', 'why', 'inspect', 'look', 'artifact'],
  ASSEMBLE: ['assemble', 'combine', 'merge', 'deliverable', 'synthesi', 'stitch', 'collate'],
  RECOVER: ['unavailable', 'offline', 'failed', 'failure', 'retry', 'recover', 'timeout', 'refused', 'denied', '401', '500'],
  COMMUNICATE: ['message', 'reply', 'explain', 'summar', 'tell', 'ask', 'report', 'answer'],
  COMPLETE: ['done', 'finish', 'complete', 'final'],
};

/** Parse a skill file: frontmatter (`id`, `applies`) plus the body the prompt uses. */
function parseSkill(raw, file) {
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
        /* R1: the compact example is a block scalar, like the identity profiles. */
        const block = [];
        for (let j = i + 1; j < lines.length && /^\s{2,}/.test(lines[j]); j += 1) block.push(lines[j].trim());
        meta[m[1]] = block.join('\n');
        i += block.length;
      } else {
        meta[m[1]] = m[2].trim();
      }
    }
    body = match[2];
  }
  return { id: meta.id || file.replace(/\.md$/, ''), applies: meta.applies || '', compact: meta.compact || '', body: body.trim(), file };
}

function loadSkills(dir = SKILLS_DIR) {
  const out = new Map();
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
    const skill = parseSkill(fs.readFileSync(path.join(dir, file), 'utf8'), file);
    out.set(skill.id, skill);
  }
  return out;
}

/** Score every skill once; return the winner. At most one skill, always one. */
function selectSkill(assignmentText, { defaultSkill = null, override = null, dir = SKILLS_DIR } = {}) {
  const skills = loadSkills(dir);
  if (override && skills.has(String(override).toUpperCase())) {
    return { ...skills.get(String(override).toUpperCase()), reason: 'explicit override' };
  }
  const text = String(assignmentText || '').toLowerCase();
  let best = null;
  for (const [id, skill] of skills) {
    let score = 0;
    for (const kw of KEYWORDS[id] || []) if (text.includes(kw)) score += 1;
    if (skill.applies && text.includes(String(skill.applies).toLowerCase().split(' ')[0])) score += 0;
    if (defaultSkill && id === String(defaultSkill).toUpperCase()) score += 0.5; // tie-break only
    if (!best || score > best.score) best = { id, score };
  }
  const chosen = best && best.score > 0.5 ? best.id : String(defaultSkill || 'COMPLETE').toUpperCase();
  const skill = skills.get(chosen) || skills.get('COMPLETE');
  return { ...skill, reason: `keyword score ${best ? best.score : 0}${chosen === (defaultSkill || '').toUpperCase() ? ' (identity default)' : ''}` };
}

module.exports = { SKILLS_DIR, KEYWORDS, loadSkills, selectSkill, parseSkill };
