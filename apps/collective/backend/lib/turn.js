'use strict';

/**
 * One bounded agent turn.
 *
 * A turn is: check budget and approvals -> render the conversation for that agent
 * -> run exactly one adapter call -> parse the reply envelope -> post the messages
 * the agent asked for. There is no loop, no sub-agent, no auto-continue: the
 * operator (or a caller such as Claude's interface) requests each turn.
 */

const fs = require('node:fs');
const path = require('node:path');
const provider = require('./provider');
const tools = require('./tools');
const { LinkError } = require('./link');
const { turnMarker } = require('./recover');
const localAdapter = require('./adapters/local');
const grokAdapter = require('./adapters/grok');
const ccTaskAdapter = require('./adapters/cc-task');
const discovery = require('./discovery');

/* Doctrine profiles ship inside this tree (handbook/), so no external checkout or environment
 * variable is required. Absent = the prompt this build already shipped, unchanged. */
let handbookModule;
function handbookFor() {
  if (handbookModule !== undefined) return handbookModule;
  try {
    handbookModule = require('../handbook/lib/handbook');
  } catch (err) {
    handbookModule = null;
  }
  return handbookModule;
}

let compactModule;
function compactFor() {
  if (compactModule !== undefined) return compactModule;
  try {
    compactModule = require('../handbook/lib/compact');
  } catch (err) {
    compactModule = null;
  }
  return compactModule;
}

const ADAPTERS = { 'local-openai': localAdapter, 'grok-cli': grokAdapter, 'cc-task': ccTaskAdapter };
const SENDABLE = ['MESSAGE', 'TASK', 'QUESTION', 'RESULT', 'ARTIFACT'];

function clip(text, n) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/* Tool output is fed back verbatim within a cap: line breaks matter to a file the agent just wrote. */
function capText(text, n) {
  const s = String(text == null ? '' : text);
  return s.length > n ? `${s.slice(0, n)}\n… [${s.length - n} characters trimmed]` : s;
}

function formatMessage(m, clipChars = 1400) {
  const bits = [`#${m.seq} ${String(m.sender).toUpperCase()} → ${String(m.recipient).toUpperCase()} ${m.type}`];
  if (m.ackOf) bits.push(`(ack of ${m.ackOf})`);
  if (m.replyTo && m.replyTo !== m.ackOf) bits.push(`(re: ${m.replyTo})`);
  let line = `${bits.join(' ')}: ${clip(m.content, clipChars)}`;
  if (Array.isArray(m.artifacts) && m.artifacts.length) {
    line += `\n   artifacts: ${m.artifacts.map((a) => `${a.id} "${a.name}" ${a.bytes}B sha256:${String(a.sha256).slice(0, 12)}`).join('; ')}`;
  }
  return line;
}

/* The room's fallback context bound: the smallest participating model.
 *
 * R3 serves every turn from its own verified model context (`contextPlanFor`). This function still
 * defines the room-wide ceiling used when an agent declares no capacity and when the operator sets
 * `limits.contextPolicy: "shared"`, which restores the old single-window mode exactly.
 * Tokens are converted with a deliberately conservative chars-per-token ratio, because this prompt
 * is dense JSON instructions rather than prose. */
function sharedContextFor({ config, conv, link }) {
  const limits = config.limits || {};
  const fallback = Number(limits.sharedContextTokens) || 4096;
  let tokens = null;
  const perParticipant = [];
  for (const id of conv.participants || []) {
    const a = link && typeof link.agentById === 'function' ? link.agentById(id) : null;
    const ctx = a && Number(a.contextLimit);
    if (ctx > 0) {
      perParticipant.push({ agent: id, contextLimit: ctx });
      tokens = tokens == null ? ctx : Math.min(tokens, ctx);
    }
  }
  const smallest = perParticipant.length
    ? perParticipant.reduce((m, p) => (p.contextLimit < m.contextLimit ? p : m))
    : null;
  /* Only participants with a declared limit constrain the room; when none does, the configured
     default applies rather than an unbounded window. */
  return { tokens: tokens || fallback, fallback, perParticipant, smallest };
}

/* Which window one turn is built for.
 *
 * There is still exactly one room transcript and one artifact store; what changes is the bounded
 * view a turn gets of them. `per-agent` (the default) uses the agent's own verified capacity, so a
 * 32K coordinator is not held to a 4K worker's window. An agent with no declared capacity falls
 * back to the room bound, and `shared` keeps the pre-R3 behaviour for a room whose capacities are
 * not known. */
function contextPolicy(config) {
  const raw = String(((config && config.limits) || {}).contextPolicy || 'per-agent').toLowerCase();
  return raw === 'shared' ? 'shared' : 'per-agent';
}

function contextPlanFor({ config, conv, link, agent }) {
  const policy = contextPolicy(config);
  const shared = sharedContextFor({ config, conv, link });
  const own = agent && Number(agent.contextLimit) > 0 ? Number(agent.contextLimit) : null;
  if (policy === 'shared') {
    return { mode: 'shared', tokens: shared.tokens, source: shared.smallest ? `shared:${shared.smallest.agent}` : 'shared:default', own, shared };
  }
  return { mode: 'per-agent', tokens: own || shared.tokens, source: own ? 'agent-context' : 'shared-fallback', own, shared };
}

/* Read-only report of the budgets a room actually runs with, for the operator and the frontend.
 * Additive: it exposes per-participant figures already computed for turns, and changes nothing. */
function contextReport({ config, conv, link }) {
  const shared = sharedContextFor({ config, conv, link });
  const participants = (conv.participants || [])
    .map((id) => (link && typeof link.agentById === 'function' ? link.agentById(id) : null))
    .filter((a) => a && Number(a.contextLimit) > 0)
    .map((a) => {
      const plan = contextPlanFor({ config, conv, link, agent: a });
      const b = promptBudget({ config, agent: a, contextTokens: plan.tokens });
      return {
        agent: a.id,
        contextLimit: plan.own,
        contextSource: plan.source,
        promptTokens: b.promptTokens,
        promptChars: b.maxPromptChars,
        outputTokens: b.outputTokens
      };
    });
  return {
    policy: contextPolicy(config),
    transcript: 'one shared transcript and artifact store; each turn gets its own bounded view',
    sharedContextTokens: shared.tokens,
    smallest: shared.smallest ? { agent: shared.smallest.agent, contextLimit: shared.smallest.contextLimit } : null,
    participants
  };
}

/*
 * Where one agent works, for one project.
 *
 * Scratch used to be per agent only (scratch/<agent>), so a file written in one room was still
 * listed by that agent in every later room: the same folder was shared by unrelated projects.
 * A workspace is now per project (the conversation id) and per agent, so a new project starts
 * empty for everyone. Nothing is moved or deleted: the old scratch/<agent> folders stay on disk
 * exactly as they were, and `projectScratch: false` restores the old layout if ever needed.
 */
function projectKeyOf(conversation) {
  const raw = conversation && conversation.id ? String(conversation.id) : '';
  return raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'unassigned';
}

function workspaceFor({ config, workDir, agent, conversation }) {
  const toolsCfg = config.tools || {};
  const scratchRoot = path.resolve(workDir, toolsCfg.scratchRoot || 'work/scratch');
  const id = String((agent && agent.id) || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_');
  if (toolsCfg.projectScratch === false) return path.resolve(scratchRoot, id);
  return path.resolve(scratchRoot, projectKeyOf(conversation), id);
}

function promptBudget({ config, agent, contextTokens }) {
  const limits = config.limits || {};
  const adapters = config.adapters || {};
  const ctx = Number(contextTokens) || Number(limits.sharedContextTokens) || 4096;
  const requestedOutput =
    Number(agent && agent.maxTokens) ||
    Number((adapters['local-openai'] || {}).maxTokens) ||
    600;
  const overhead = Number(limits.promptOverheadTokens) || 128;
  const charsPerToken = Number(limits.charsPerToken) || 3;
  /* A profile-specific reserve (Ascension discovery) may not consume the room's window: the prompt
     keeps its 256-token floor, so a larger reserve in a smaller room is clamped here instead of
     overflowing the context the model is actually served with. */
  const output = Math.min(requestedOutput, Math.max(128, ctx - 256 - overhead));
  const promptTokens = Math.max(256, ctx - output - overhead);
  const ceiling = Number(limits.maxPromptChars) || 26000;
  const maxPromptChars = Math.min(ceiling, promptTokens * charsPerToken);
  /* How much of the one shared transcript a single turn may see, sized from that turn's own window.
     A 4K machine keeps the shipped defaults exactly; a 32K coordinator gets a longer recent history,
     longer per-message text and a larger tool result instead of the smallest participant's trim. */
  return {
    contextTokens: ctx,
    outputTokens: output,
    outputRequested: requestedOutput,
    overheadTokens: overhead,
    promptTokens,
    charsPerToken,
    maxPromptChars,
    transcriptWindow: Math.max(Number(limits.transcriptWindow) || 12, Math.min(Math.floor(maxPromptChars / 900), 32)),
    transcriptClipChars: Math.max(Number(limits.transcriptClipChars) || 480, Math.min(Math.floor(maxPromptChars / 22), 2880)),
    newestChars: Math.max(1200, Math.min(Math.floor(maxPromptChars / 8), 6000)),
    toolResultChars: Math.max(Number(limits.maxToolResultChars) || 1200, Math.min(Math.floor(maxPromptChars / 4), 8000))
  };
}

/* `contextMode` defaults to the shared wording so a direct caller that only passes `contextTokens`
 * keeps the pre-R3 advertised line; every turn from runTurn states its own mode explicitly. */
function buildPrompt({ config, conv, agent, messages, brief = null, charBudget = null, contextTokens = null, contextMode = 'shared', contextSource = null, toolNames = [], toolTrace = [], delegation = null, allowAck = true }) {
  const limits = config.limits || {};
  const others = (conv.participants || []).filter((id) => id !== agent.id);
  /* System notices (approval requests) are not conversation turns to answer. */
  const lastInbound = [...messages].reverse().find((m) => m.recipient === agent.id && m.sender !== 'link') || null;
  const artifacts = [];
  for (const m of messages) for (const a of m.artifacts || []) artifacts.push(a);
  const budgets = agent.budget || null;
  const budget = promptBudget({ config, agent, contextTokens });
  const cap = Math.min(Number(charBudget) || budget.maxPromptChars, budget.maxPromptChars);
  const sharedLine = contextTokens
    ? contextMode === 'shared'
      ? `Shared context budget for this room: ${budget.contextTokens} tokens (the smallest participating model). Your reply may use up to ${budget.outputTokens} tokens; the transcript below is already trimmed to fit.`
      : `Your context budget for this turn: ${budget.contextTokens} tokens, your own verified model window${contextSource === 'shared-fallback' ? ' (no capacity is declared for you, so the room default applies)' : ''}. Your reply may use up to ${budget.outputTokens} tokens; the room has one transcript and the view below is trimmed to fit your window.`
    : '';

  const render = (window, clipChars, traceCount) => {
    const lines = [
      'AI NATION AGENT LINK — a message bus between AI agents. You are one participant.',
      `Conversation ${conv.id}: ${conv.topic}`,
      `Participants: ${(conv.participants || []).join(', ')} (plus the human operator).`,
      `You are ${agent.name}, agent id "${agent.id}".`,
      `Your host machine: ${agent.machine || 'unknown'}; you are served as the model "${agent.model || 'unknown'}".`,
      agent.handbookBlock
        ? agent.handbookBlock
        : [
            agent.hardware ? `Verified hardware of your machine: ${agent.hardware}.` : '',
            agent.hardware ? 'Hardware facts are exactly the line above, measured by the operator on the physical machine. Never state other CPU, GPU or RAM specifications, and never repeat another agent\'s hardware claim as fact.' : '',
            `Your role: ${agent.role || ''}`,
            `Your instructions: ${agent.instructions || ''}`
          ]
            .filter(Boolean)
            .join('\n'),
      sharedLine,
      '',
      'REPLY PROTOCOL — reply with ONE JSON object and nothing else (no prose, no code fences):',
      allowAck
        ? '{"ack": true, "reply": {"type": "RESULT", "to": "<recipient id>", "content": "<what you are telling them>", "artifacts": [{"name": "example.py", "content": "<complete file text>"}]}}'
        : '{"reply": {"type": "RESULT", "to": "<recipient id>", "content": "<what you are telling them>", "artifacts": [{"name": "example.py", "content": "<complete file text>"}]}}',
      '- "type" is one of MESSAGE, TASK, QUESTION, RESULT, ARTIFACT.',
      `- "to" must be one of: ${others.join(', ')}, operator.`,
      allowAck
        ? '- "ack": true sends a one-line acknowledgement of the message you are answering, before your reply.'
        : '- Do not send an acknowledgement: your reply is the acknowledgement.',
      '- Put complete file contents inside artifacts (name + content). They are stored, hashed and referenced by id.',
      '- The reply must be valid single-line JSON: inside a string write \\n for a newline, never a raw line break.',
      '- Keep "content" under 500 characters. Describe the work; put file contents in artifacts, never in content.',
      delegation && delegation.allowed
        ? `- You are the coordinator of this project: you may send up to ${delegation.maxTasks} TASK messages, one per peer, and each one schedules that peer's turn. Do not do their work in this turn and do not chain tasks.`
        : agent.allowDelegation
          ? '- You may delegate once with type TASK when that is genuinely the right move.'
          : '- You may NOT delegate: do not send TASK, do not spawn agents or subagents.',
      agent.handbookBlock ? '' : '- Never claim another agent did something it has not reported. Never invent a result.',
      agent.handbookBlock ? '' : 'Reference an existing artifact with {"ref": "<artifact id>"} instead of repeating its content.',
      '',
      artifacts.length
        ? `Artifacts in this conversation: ${artifacts.map((a) => `${a.id} "${a.name}"`).join('; ')}`
        : 'Artifacts in this conversation: none yet.',
      '',
      toolNames.length ? `YOUR TOOLS (offered in this request's tool list): ${toolNames.join(', ')}` : '',
      toolNames.length ? 'A tool call is not a reply. Call a tool when you must inspect or change files; then answer with the JSON envelope above.' : '',
      toolNames.length ? 'If the newest message asks you to create, read or run something, your first output must be a tool call, not prose.' : '',
      toolNames.length ? 'A refused or denied tool call is a result you can read; it is not an error and never an excuse to invent the result.' : '',
      traceCount > 0 && toolTrace.length
        ? `Tool calls already run in this turn (oldest first):\n${toolTrace.slice(-traceCount).map((t) => `- ${t.tool} → ${t.status}${t.detail ? `: ${clip(t.detail, 220)}` : ''}`).join('\n')}`
        : '',
      '',
      'Conversation so far (oldest first):',
      ...(window > 0 && messages.length ? messages.slice(-window).map((m) => formatMessage(m, clipChars)) : ['(earlier messages trimmed to fit the shared context budget)']),
      '',
      lastInbound
        ? `Newest message addressed to you: #${lastInbound.seq} from ${lastInbound.sender} (${lastInbound.type}, id ${lastInbound.id}). Its text in full, so the current task is never the part that trimming removes:\n${capText(lastInbound.content, budget.newestChars)}`
        : 'No message is addressed to you yet.',
      budgets ? `Turns used by you in this conversation: ${budgets.used} of ${budgets.max}.` : '',
      brief ? `COLLABORATIVE MODE INSTRUCTION for this turn:\n${brief}` : '',
      'Your turn: emit the JSON object now.'
    ];
    return lines.filter((l) => l !== '').join('\n');
  };

  let prompt = render(budget.transcriptWindow, budget.transcriptClipChars, toolTrace.length);
  if (prompt.length <= cap) return prompt;
  /* Shrink the window first, then the per-message clip, then the oldest tool trace: the protocol
     block is never cut, so a trimmed prompt is still a prompt the agent can answer. */
  for (const [w, c, t] of [[8, 360, 3], [6, 300, 2], [4, 220, 1], [2, 160, 0], [1, 120, 0], [0, 100, 0]]) {
    prompt = render(Math.min(budget.transcriptWindow, w), Math.min(budget.transcriptClipChars, c), t);
    if (prompt.length <= cap) return prompt;
  }
  return prompt;
}

/**
 * Local models often emit literal newlines inside JSON strings, which is invalid JSON.
 * Repair control characters inside strings, then parse; nothing else is reinterpreted.
 */
function repairJson(raw) {
  const s = String(raw == null ? '' : raw);
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of s) {
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString && (ch === '\n' || ch === '\r' || ch === '\t')) {
      out += ch === '\t' ? '\\t' : ch === '\r' ? '\\r' : '\\n';
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Local models also drop or misplace the final closing brackets. Walk the text
 * outside strings, insert a closer when the stack does not match, and close what
 * is still open at the end. This only shapes punctuation; no value is invented.
 */
function balanceJson(raw) {
  const s = String(raw == null ? '' : raw);
  let out = '';
  const stack = [];
  let inString = false;
  let escaped = false;
  for (const ch of s) {
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString) {
      out += ch;
      continue;
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch);
      out += ch;
      continue;
    }
    if (ch === '}' || ch === ']') {
      const want = ch === '}' ? '{' : '[';
      let guard = 0;
      while (stack.length && stack[stack.length - 1] !== want && guard < 8) {
        out += stack[stack.length - 1] === '{' ? '}' : ']';
        stack.pop();
        guard += 1;
      }
      if (stack.length && stack[stack.length - 1] === want) {
        stack.pop();
        out += ch;
      }
      continue;
    }
    out += ch;
  }
  if (inString) out += '"';
  for (let i = stack.length - 1; i >= 0; i -= 1) out += stack[i] === '{' ? '}' : ']';
  return out;
}

function parseJsonish(raw) {
  const source = String(raw == null ? '' : raw);
  const candidates = [source, repairJson(source)];
  candidates.push(balanceJson(candidates[1]));
  for (const text of candidates) {
    try {
      const value = JSON.parse(text);
      if (value && typeof value === 'object') return value;
    } catch (err) {
      /* try the next shape */
    }
  }
  return provider.parseJsonLenient(source) || provider.parseJsonLenient(candidates[2]);
}

/* What to record when a model answers outside the protocol. The text itself is kept (it is the
 * model's genuine output); only its label changes, so a malformed reply is never shown as a reply. */
function describeMalformed(text) {
  return {
    reason: 'reply was not the JSON envelope (no usable {reply:[...]} object)',
    characters: String(text == null ? '' : text).length,
    excerpt: clip(text, 400)
  };
}

/**
 * Every complete JSON object in a text, in order.
 *
 * Models that answer with one object per line ({"ack":true,"reply":{...}} twice, or a short list of
 * envelopes) are following the protocol's shape, not breaking it, so all of their envelopes count.
 * Fences and prose around them are ignored.
 */
function scanJsonObjects(raw) {
  const s = String(raw == null ? '' : raw);
  const out = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
      continue;
    }
    if (ch === '}') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try {
          const value = JSON.parse(s.slice(start, i + 1));
          if (value && typeof value === 'object') out.push(value);
        } catch (err) {
          /* not a whole object; keep scanning */
        }
        start = -1;
      }
      if (depth < 0) depth = 0;
    }
  }
  return out;
}

function replyItemsOf(json) {
  const reply = json && json.reply != null ? json.reply : json && json.messages != null ? json.messages : null;
  const items = [];
  if (Array.isArray(reply)) items.push(...reply);
  else if (reply && typeof reply === 'object') items.push(reply);
  else if (json && (json.type || json.content)) items.push(json);
  return { ack: Boolean(json && json.ack === true), items: items.filter((it) => it && typeof it === 'object' && (it.content != null || it.type)) };
}

function parseEnvelope(raw) {
  /* More than one complete object: merge their replies rather than losing all of them. */
  const objects = scanJsonObjects(raw);
  if (objects.length > 1) {
    const items = [];
    let ack = false;
    for (const obj of objects) {
      const parsed = replyItemsOf(obj);
      ack = ack || parsed.ack;
      items.push(...parsed.items);
    }
    if (items.length) return { parse: 'json', ack, items, envelopes: objects.length };
  }
  const json = parseJsonish(raw);
  if (!json || typeof json !== 'object') return { parse: 'raw', ack: false, items: [] };
  const parsed = replyItemsOf(json);
  if (!parsed.items.length) return { parse: 'raw', ack: false, items: [] };
  return { parse: 'json', ack: parsed.ack, items: parsed.items, envelopes: 1 };
}

function normaliseType(value, agent) {
  const t = String(value || 'MESSAGE').toUpperCase();
  if (!SENDABLE.includes(t)) return 'MESSAGE';
  return t;
}

async function runTurnInner({ config, store, link, conversationId, agentId, workDir, signal, brief = null, delegation = null, taskDepth = 0, allowAck = true, onProgress = null }) {
  const conv = store.getConversation(conversationId);
  if (!conv) throw new LinkError('conversation not found', 404);
  if (conv.state !== 'open') throw new LinkError('conversation is closed', 409);

  const agent = link.agentById(agentId);
  if (!agent) throw new LinkError(`unknown agent: ${agentId}`, 400);
  if (agent.kind !== 'agent') throw new LinkError(`${agent.name} is not an agent and cannot take a turn`, 400);
  if (!(conv.participants || []).includes(agent.id)) throw new LinkError(`${agent.id} is not a participant in this conversation`, 403);

  const adapter = ADAPTERS[agent.adapter];
  if (!adapter) {
    if (agent.unavailableReason) throw new LinkError(`${agent.name} (${agent.machine}) cannot take a turn: ${agent.unavailableReason}`, 503);
    throw new LinkError(`no adapter is registered for "${agent.adapter}"`, 400);
  }

  const budget = link.budgetOf(conv);
  if (budget.turns.used >= budget.turns.max) throw new LinkError('the turn budget for this conversation is exhausted', 429);
  const perAgent = budget.perAgent[agent.id] || { used: 0, max: 3 };
  if (perAgent.used >= perAgent.max) throw new LinkError(`${agent.id} has used all ${perAgent.max} of its turns in this conversation`, 429);

  /* Consequential boundary: an agent that acts outside this computer needs one
     explicit approval per conversation before its first turn. */
  const gate = link.externalGate(conv, agent);
  if (gate.required) {
    let approval = link
      .pendingApprovals(conv.id)
      .find((a) => a.kind === 'external-agent-turn' && a.agentId === agent.id);
    if (!approval) {
      approval = link.requestApproval({
        conversation: conv.id,
        kind: 'external-agent-turn',
        agentId: agent.id,
        subject: `Run ${agent.name} (${agent.adapter}) in this conversation`,
        detail: `${agent.name} acts outside this computer through the ${agent.adapter} session and spends the owner's provider quota. Approving opens its turns in this conversation only; the per-agent turn budget still applies and every turn is recorded.`
      });
      try {
        link.send({
          conversation: conv.id,
          sender: link.SYSTEM,
          recipient: agent.id,
          type: 'APPROVAL_REQUEST',
          content: `Operator approval required before ${agent.name} may take a turn here. Approval ${approval.id}: ${approval.subject}`
        });
      } catch (err) {
        /* the approval record still exists even if the notice cannot be posted */
      }
    }
    store.appendActivity({
      kind: 'turn-gated',
      conversation: conv.id,
      agent: agent.id,
      approvalId: approval.id,
      detail: approval.subject
    });
    return { status: 'awaiting-approval', agent: agent.id, approval };
  }

  /* A profile switch can happen between turns. Resolve this agent's active wire model and its real
     context capacity before the room budget is computed, so both the request and the context
     accounting follow the model that is actually loaded. An unidentified profile sends nothing. */
  const activeProfile = await discovery.refresh({ config, agent });
  if (activeProfile.enabled && !activeProfile.ok) {
    throw new LinkError(`${agent.name} (${agent.machine}) cannot take a turn: ${activeProfile.error}`, 503);
  }

  const { messages } = store.readMessages(conv.id);
  const lastInbound = [...messages].reverse().find((m) => m.recipient === agent.id && m.sender !== 'link') || null;
  /* Doctrine profile for this room: `true` = full, 'compact' = compact, anything else = the
     shipped prompt. The block replaces the role/instructions/hardware lines rather than adding
     to them, so a profile cannot push a 4K machine over its window by itself. */
  const handbookProfile = conv.handbook === 'compact' ? 'compact' : conv.handbook === true ? 'full' : null;
  let handbookBlock = null;
  if (handbookProfile) {
    const hb = handbookProfile === 'compact' ? compactFor() : handbookFor();
    if (hb) {
      try {
        const built = hb.blockFor({ config, agent, conversation: conv, messages, brief, readiness: null });
        handbookBlock = built ? built.text : null;
        store.appendActivity({
          kind: 'handbook-composed',
          conversation: conv.id,
          agent: agent.id,
          profile: handbookProfile,
          identity: built && built.identity,
          skill: built && built.skill,
          chars: built && built.chars
        });
      } catch (err) {
        store.appendActivity({
          kind: 'handbook-error',
          conversation: conv.id,
          agent: agent.id,
          profile: handbookProfile,
          detail: String((err && err.message) || err)
        });
      }
    }
  }
  const agentForPrompt = { ...agent, budget: perAgent, handbookBlock };
  /* One transcript, one artifact store, and a view of them sized to this agent's own window. A 32K
     coordinator is no longer held to a 4K worker's trim; a 4K worker keeps exactly its old budget. */
  const plan = contextPlanFor({ config, conv, link, agent });
  const budgetInfo = promptBudget({ config, agent, contextTokens: plan.tokens });

  /* Tools are advertisement plus a bounded loop. The model may call only what its roster row
     allows, every call passes the gate, and tool output counts against the same shared budget. */
  const toolNames = tools.profileFor(agent);
  const toolDefs = tools.defsFor(toolNames);
  const maxToolSteps = Math.max(0, Number((config.limits || {}).maxToolSteps) || 0);
  const maxCallsPerStep = Math.max(1, Number((config.limits || {}).maxToolCallsPerStep) || 3);
  const workspace = workspaceFor({ config, workDir, agent, conversation: conv });
  const maxToolResultChars = budgetInfo.toolResultChars;
  const toolLimits = {
    maxWriteBytes: Number((config.limits || {}).maxWriteBytes) || 65536,
    maxArtifactPreviewBytes: Number((config.limits || {}).maxArtifactPreviewBytes) || 16384,
    defaultCommandTimeoutS: Number((config.limits || {}).defaultCommandTimeoutS) || 30,
    toolTimeoutMs: Number((config.limits || {}).toolTimeoutMs) || 120000,
    /* artifact.read clamps itself to this so its "continue at offset" trailer is never cut. */
    maxToolResultChars
  };
  const toolTrace = [];
  const toolMessages = [];
  const toolRecords = [];
  const toolArtifacts = [];
  const writtenThisTurn = new Set();
  /* Where each artifact read stopped, so an implicit re-read continues instead of repeating the
     same truncated head. */
  const artifactReads = new Map();
  let result = null;
  let renderedPromptChars = null;
  let envelope = { parse: 'raw', ack: false, items: [] };
  if (toolDefs.length) fs.mkdirSync(workspace, { recursive: true });

  link.spendTurn(conv.id, agent.id);
  const cwdForAgent = path.resolve(workDir, agent.workDir || 'work');

  for (let step = 0; ; step += 1) {
    const prompt = buildPrompt({
      config,
      conv,
      agent: agentForPrompt,
      messages,
      brief,
      contextTokens: plan.tokens,
      contextMode: plan.mode,
      contextSource: plan.source,
      toolNames,
      toolTrace,
      delegation
    });
    if (prompt.length > budgetInfo.maxPromptChars) {
      throw new LinkError(
        `rendered prompt is ${prompt.length} characters, over this turn's ${budgetInfo.maxPromptChars}-character budget ` +
          `(${plan.tokens}-token ${plan.mode} context for ${agent.id}, ${budgetInfo.outputTokens}-token reply reserve). ` +
          'The prompt construction is at fault, not the room: report it rather than opening a new conversation.',
        413
      );
    }

    /* Tool schemas and tool results are prompt too. Trim the oldest tool output until the whole
       request fits the room's shared budget, so a 4096-token machine cannot be pushed over its
       window by a large listing. */
    const toolSchemaChars = toolDefs.length ? JSON.stringify(toolDefs).length : 0;
    const toolRoom = Math.max(0, budgetInfo.maxPromptChars - prompt.length - toolSchemaChars - 400);
    const trimmedToolMessages = trimToolMessages(toolMessages, toolRoom);
    if (trimmedToolMessages) {
      store.appendActivity({ kind: 'tool-trimmed', conversation: conv.id, agent: agent.id, step, messages: trimmedToolMessages });
    }

    renderedPromptChars = prompt.length;
    store.appendActivity({
      kind: 'turn-start',
      conversation: conv.id,
      agent: agent.id,
      adapter: agent.adapter,
      model: agent.model || agent.command || null,
      /* Streaming adapters return no usage, so the rendered prompt is the one context figure
         available on every turn; it is recorded beside the turn, not estimated later. */
      promptChars: prompt.length,
      step
    });

    try {
      result = await adapter.run({
        agent,
        config,
        prompt,
        cwd: cwdForAgent,
        dataDir: path.resolve(config.dataDir),
        signal,
        tools: toolDefs,
        extraMessages: toolMessages,
        /* Progress is the provider's own stream as it arrives: the reader can see that a slow CPU
           node is reasoning, not dead, before its deadline or Stop. */
        onProgress: typeof onProgress === 'function' ? (p) => onProgress({ ...p, step, tool: toolTrace.length ? toolTrace[toolTrace.length - 1].tool : null }) : null
      });
    } catch (err) {
      store.appendActivity({
        kind: 'turn-error',
        conversation: conv.id,
        agent: agent.id,
        adapter: agent.adapter,
        step,
        error: String(err && err.message).slice(0, 400)
      });
      const body = err && err.info && err.info.body ? ` — ${capText(err.info.body, 240)}` : '';
      throw new LinkError(`turn failed for ${agent.id}: ${err && err.message}${body}`, 502);
    }

    const calls = toolDefs.length && Array.isArray(result.toolCalls) ? result.toolCalls.slice(0, maxCallsPerStep) : [];
    if (!calls.length) {
      envelope = parseEnvelope(result.text);
      break;
    }
    if (step >= maxToolSteps) {
      /* The loop is bounded: a model that keeps calling tools is stopped, and the stop is recorded
         rather than silently treated as a reply. */
      store.appendActivity({
        kind: 'tool-denied',
        conversation: conv.id,
        agent: agent.id,
        tool: calls[0].name,
        reason: `tool loop limit of ${maxToolSteps} steps reached`
      });
      toolTrace.push({ tool: calls[0].name, status: 'denied', detail: `tool loop limit of ${maxToolSteps} steps reached` });
      envelope = parseEnvelope(result.text);
      break;
    }

    toolMessages.push({
      role: 'assistant',
      content: result.text && result.text.trim() ? result.text : null,
      tool_calls: calls.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.name, arguments: toolArgumentsJson(c) }
      }))
    });

    let awaiting = null;
    /* Local models sometimes repeat one call verbatim, inside a step or across steps. Re-running a
       write would only overwrite the file it just wrote, and asking for that approval would end a
       turn that already did the work. Identical arguments are answered from the first result: for
       fs.write across the whole turn, for every other tool within the step (a command may legitimately
       be run twice and is never deduplicated across steps). */
    const ranThisStep = new Set();
    for (const call of calls) {
      let args = tools.normaliseArgs(call.args);
      const callKey = `${call.name}:${tools.argsHash(call.name, args)}`;
      if (ranThisStep.has(callKey) || (call.name === 'fs.write' && writtenThisTurn.has(callKey))) {
        toolTrace.push({ tool: call.name, status: 'duplicate', detail: 'identical call already ran in this step' });
        toolMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({ ok: true, duplicate: true, note: 'an identical call already ran in this step; its result is above and nothing was overwritten' })
        });
        continue;
      }
      const continued = advanceArtifactRead(call.name, args, artifactReads);
      if (continued.args !== args) {
        args = continued.args;
        store.appendActivity({
          kind: 'artifact-read-continued',
          conversation: conv.id,
          agent: agent.id,
          step,
          artifact: args.id,
          offset: args.offset
        });
      }
      ranThisStep.add(callKey);
      const decision = tools.decide({ agent, conversation: conv, tool: call.name, args, workspace, labs: (config.tools || {}).labs || null });

      if (decision.action === 'deny') {
        store.appendActivity({
          kind: 'tool-denied',
          conversation: conv.id,
          agent: agent.id,
          tool: call.name,
          args,
          reason: decision.reason
        });
        toolTrace.push({ tool: call.name, status: 'denied', detail: decision.reason });
        toolRecords.push({ tool: call.name, args, denied: decision.reason });
        toolMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({ ok: false, denied: true, reason: decision.reason })
        });
        continue;
      }

      if (decision.action === 'ask') {
        /* One approval, for exactly these arguments. The record carries the hash, so approving
           cannot later be replayed with different arguments. */
        const hash = tools.argsHash(call.name, args);
        const approval = link.requestApproval({
          conversation: conv.id,
          kind: 'tool-call',
          agentId: agent.id,
          requestedBy: agent.id,
          subject: `${agent.id} wants to run ${call.name}`,
          detail: JSON.stringify({ tool: call.name, args, argsHash: hash, workspace: path.relative(workDir, workspace).replace(/\\/g, '/'), reason: decision.reason }),
          tool: call.name,
          args,
          argsHash: hash
        });
        try {
          link.send({
            conversation: conv.id,
            sender: link.SYSTEM,
            recipient: agent.id,
            type: 'APPROVAL_REQUEST',
            content: `Operator approval required: ${agent.id} wants to run ${call.name}. Approval ${approval.id} (${decision.reason})`
          });
        } catch (err) {
          /* the approval record exists even when the notice cannot be posted */
        }
        store.appendActivity({
          kind: 'tool-ask',
          conversation: conv.id,
          agent: agent.id,
          tool: call.name,
          args,
          argsHash: hash,
          approvalId: approval.id,
          reason: decision.reason
        });
        awaiting = { approval, call: { name: call.name, argsHash: hash } };
        break;
      }

      if (call.name === 'fs.write') writtenThisTurn.add(callKey);
      const startedAt = Date.now();
      try {
        const res = await tools.execute(call.name, args, {
          workspace,
          limits: toolLimits,
          signal,
          config,
          store,
          conversation: conv.id,
          agent,
          createOnly: decision.createOnly === true
        });
        const durationMs = res.durationMs != null ? res.durationMs : Date.now() - startedAt;
        const artifacts = Array.isArray(res.artifacts) ? res.artifacts.filter(Boolean) : [];
        for (const a of artifacts) toolArtifacts.push(a);
        if (res.cursor && res.cursor.id) artifactReads.set(res.cursor.id, res.cursor);
        const record = {
          tool: call.name,
          args,
          continuedFrom: continued.continuedFrom || undefined,
          authorizedBy: decision.authorizedBy || decision.action,
          exit: res.exit,
          durationMs,
          artifacts: artifacts.map((a) => ({ name: a.name, bytes: a.bytes, sha256: a.sha256, kind: a.kind }))
        };
        toolRecords.push(record);
        store.appendActivity({
          kind: 'tool-call',
          conversation: conv.id,
          agent: agent.id,
          tool: call.name,
          args,
          authorizedBy: record.authorizedBy,
          exit: res.exit,
          durationMs,
          artifacts: record.artifacts
        });
        store.appendActivity({
          kind: 'tool-result',
          conversation: conv.id,
          agent: agent.id,
          tool: call.name,
          exit: res.exit,
          stdout: capText(res.output, 600),
          stderr: res.error ? capText(res.error, 400) : null
        });
        toolTrace.push({ tool: call.name, status: `exit ${res.exit}`, detail: res.error ? `${capText(res.output, 120)} ${capText(res.error, 120)}` : capText(res.output, 200) });
        toolMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({
            ok: res.exit === 0,
            exit: res.exit,
            output: capText(res.output, maxToolResultChars),
            error: res.error ? capText(res.error, 1000) : null,
            artifacts: record.artifacts.map((a) => ({ name: a.name, bytes: a.bytes }))
          })
        });
      } catch (err) {
        if (err && err.name === 'CancelledError') throw new LinkError('turn cancelled', 499);
        const reason = String(err && err.message).slice(0, 400);
        store.appendActivity({
          kind: 'tool-refused',
          conversation: conv.id,
          agent: agent.id,
          tool: call.name,
          args,
          reason
        });
        toolRecords.push({ tool: call.name, args, refused: reason });
        toolTrace.push({ tool: call.name, status: 'refused', detail: reason });
        toolMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({ ok: false, refused: true, reason })
        });
      }
    }

    if (awaiting) {
      /* Work already done in this turn is published before the turn stops: a pending approval must
         not lose the files written before it, and they are published as the agent's own artifacts. */
      const published = [];
      const specs = toolArtifacts
        .filter((a) => typeof a.content === 'string')
        .map((a) => ({ name: a.name, content: a.content, kind: a.kind }));
      if (specs.length) {
        try {
          published.push(
            link.send({
              conversation: conv.id,
              sender: agent.id,
              recipient: recipientFor(lastInbound && lastInbound.sender),
              type: 'RESULT',
              content: `Files written by ${agent.id} before the approval request: ${toolArtifacts.map((a) => a.name).join(', ')}. Approval ${awaiting.approval.id} is still pending and nothing was overwritten.`,
              artifacts: specs,
              replyTo: lastInbound ? lastInbound.id : undefined,
              via: `${agent.adapter}:tools`
            })
          );
        } catch (err) {
          /* the approval record and the files on disk remain authoritative */
        }
      }
      return {
        status: 'awaiting-approval',
        agent: agent.id,
        approval: awaiting.approval,
        tool: awaiting.call,
        steps: step + 1,
        tools: toolRecords,
        messages: published
      };
    }
  }

  const delivered = [];
  const refused = [];
  let malformed = null;
  const limitPerTurn = (config.limits && config.limits.maxMessagesPerTurn) || 2;

  const recipientFor = (claimed) => {
    const id = String(claimed || '');
    if (link.agentById(id) && (id !== agent.id) && ((conv.participants || []).includes(id) || id === 'operator' || id === 'link')) {
      return id;
    }
    if (lastInbound && lastInbound.sender !== agent.id) return lastInbound.sender;
    return ((conv.participants || []).find((p) => p !== agent.id)) || 'operator';
  };

  const post = (payload) => {
    const msg = link.send({
      conversation: conv.id,
      sender: agent.id,
      recipient: recipientFor(payload.to),
      type: normaliseType(payload.type, agent),
      content: typeof payload.content === 'string' ? payload.content : JSON.stringify(payload.content),
      artifacts: Array.isArray(payload.artifacts) ? payload.artifacts : [],
      replyTo: payload.replyTo || (lastInbound ? lastInbound.id : undefined),
      depth: normaliseType(payload.type, agent) === 'TASK' ? Math.max(0, Number(taskDepth) || 0) : undefined,
      via: agent.adapter
    });
    delivered.push(msg);
    return msg;
  };

  /* Files a tool wrote during this turn are published on the reply that carries them, so the
     artifact ids exist for every participant afterwards. */
  const toolArtifactSpecs = toolArtifacts
    .filter((a) => typeof a.content === 'string' && a.content.length >= 0)
    .map((a) => ({ name: a.name, content: a.content, kind: a.kind }));

  if (envelope.parse === 'json') {
    if (toolArtifactSpecs.length && envelope.items.length) {
      const first = envelope.items[0];
      first.artifacts = [...(Array.isArray(first.artifacts) ? first.artifacts : []), ...toolArtifactSpecs];
    }
    if (allowAck && envelope.ack && lastInbound) {
      try {
        delivered.push(
          link.send({
            conversation: conv.id,
            sender: agent.id,
            recipient: lastInbound.sender,
            type: 'MESSAGE',
            content: `Acknowledged #${lastInbound.seq} (${lastInbound.type}).`,
            replyTo: lastInbound.id,
            ackOf: lastInbound.id,
            via: agent.adapter
          })
        );
      } catch (err) {
        refused.push({ stage: 'ack', error: err.message });
      }
    }
    for (const item of envelope.items.slice(0, limitPerTurn)) {
      try {
        post(item);
      } catch (err) {
        refused.push({ stage: 'reply', error: err.message, type: item.type || null });
        store.appendActivity({
          kind: 'message-refused',
          conversation: conv.id,
          agent: agent.id,
          detail: err.message,
          attempted: clip(item.content, 240)
        });
      }
    }
  } else {
    const text = String(result.text || '').trim();
    /* A reply that is not the JSON envelope is malformed, and is reported as malformed: its text is
       still posted (it is the model's genuine output, not something Agent Link would write), but it
       is labelled, counted and surfaced instead of being silently passed off as a protocol reply. */
    malformed = describeMalformed(result.text);
    store.appendActivity({
      kind: 'turn-malformed',
      conversation: conv.id,
      agent: agent.id,
      adapter: agent.adapter,
      reason: malformed.reason,
      characters: malformed.characters,
      excerpt: malformed.excerpt
    });
    if (text) {
      try {
        delivered.push(
          link.send({
            conversation: conv.id,
            sender: agent.id,
            recipient: recipientFor(lastInbound && lastInbound.sender),
            type: 'MESSAGE',
            content: text.slice(0, (config.limits && config.limits.maxContentChars) || 12000),
            artifacts: toolArtifactSpecs,
            replyTo: lastInbound ? lastInbound.id : undefined,
            via: `${agent.adapter}:raw`
          })
        );
      } catch (err) {
        refused.push({ stage: 'raw', error: err.message });
      }
    }
  }

  /* A turn that ran tools but produced no reply still reports what it did, with the files. */
  if (!delivered.length && (toolRecords.length || toolArtifactSpecs.length)) {
    try {
      delivered.push(
        link.send({
          conversation: conv.id,
          sender: agent.id,
          recipient: recipientFor(lastInbound && lastInbound.sender),
          type: 'RESULT',
          content: `Tool run by ${agent.id}: ${toolRecords.map((t) => (t.refused ? `${t.tool} refused (${t.refused})` : t.denied ? `${t.tool} denied (${t.denied})` : `${t.tool} exit ${t.exit} in ${t.durationMs} ms`)).join('; ')}`.slice(0, (config.limits && config.limits.maxContentChars) || 12000),
          artifacts: toolArtifactSpecs,
          replyTo: lastInbound ? lastInbound.id : undefined,
          via: `${agent.adapter}:tools`
        })
      );
    } catch (err) {
      refused.push({ stage: 'tools', error: err.message });
    }
  }

  const turn = {
    agent: agent.id,
    adapter: result.adapter,
    model: result.servedModel || agent.model || null,
    endpoint: result.endpoint || null,
    sessionId: result.sessionId || null,
    usage: result.usage || null,
    reasoningChars: result.reasoningChars == null ? null : result.reasoningChars,
    costUSD: result.costUSD == null ? null : result.costUSD,
    numTurns: result.numTurns == null ? null : result.numTurns,
    durationMs: result.durationMs,
    parse: envelope.parse,
    malformed: Boolean(malformed),
    malformedReason: malformed ? malformed.reason : null,
    contextTokens: plan.tokens,
    contextPolicy: plan.mode,
    contextSource: plan.source,
    outputTokens: budgetInfo.outputTokens,
    promptChars: renderedPromptChars,
    modelProfile: agent.activeProfile || null,
    doctrine: handbookProfile || 'standard',
    toolSteps: toolRecords.length,
    tools: toolRecords,
    at: new Date().toISOString()
  };
  store.appendActivity({
    kind: 'turn',
    conversation: conv.id,
    agent: agent.id,
    ...turn,
    messages: delivered.map((m) => ({ id: m.id, type: m.type, to: m.recipient })),
    refused: refused.length ? refused : undefined
  });

  return {
    status: 'ok',
    agent: agent.id,
    turn,
    messages: delivered,
    refused,
    budget: link.budgetOf(store.getConversation(conv.id))
  };
}

/**
 * One turn, with its marker.
 *
 * The marker lives on the conversation while the turn runs, so a process that dies mid-turn leaves
 * evidence instead of a room that looks permanently busy. It is set here, at the single choke point
 * every caller goes through, and always cleared — including when the turn throws or is cancelled.
 */
async function runTurn(args) {
  const { store, link, conversationId, agentId } = args || {};
  const conv = store && conversationId ? store.getConversation(conversationId) : null;
  const agent = conv && link ? link.agentById(agentId) : null;
  if (!conv || !agent || agent.kind !== 'agent') return runTurnInner(args);
  const marker = turnMarker(agent, { via: args.brief ? 'briefed' : 'manual' });
  store.beginTurn(conv.id, marker);
  try {
    return await runTurnInner(args);
  } finally {
    store.endTurn(conv.id, marker.id);
  }
}

/**
 * Resume exactly one approved tool call. This spends no agent turn and never opens a standing
 * permission: the arguments are re-hashed against the approval, the gate is re-asked, and the
 * result is posted as the agent's message with any file it produced.
 */
/**
 * Echo a model's tool call back as valid JSON. The call was already executed from the leniently
 * parsed arguments; some llama.cpp servers nevertheless refuse the next request when the echoed
 * arguments are empty or malformed, so valid input is kept verbatim and the rest is re-serialised.
 */
/* One artifact can be larger than one turn's window. artifact.read pages, and an implicit repeat of
 * the same read continues from where the last one stopped instead of returning the same head again —
 * the loop the Future Horizons room recorded, where a truncated read was retried verbatim and
 * produced the same truncated head every time. An explicit offset is always honoured as given. */
function advanceArtifactRead(name, args, cursors) {
  if (name !== 'artifact.read' || !args || args.id == null) return { args, continuedFrom: null };
  const cursor = cursors.get(String(args.id));
  if (!cursor || !cursor.nextOffset) return { args, continuedFrom: null };
  if (args.offset != null) return { args, continuedFrom: null };
  return { args: { ...args, offset: cursor.nextOffset }, continuedFrom: cursor.nextOffset };
}

function trimToolMessages(messages, availableChars) {
  const placeholder = JSON.stringify({
    ok: false,
    trimmed: true,
    reason: "tool output trimmed to stay inside this room's prompt budget; ask for a narrower slice if you need the detail"
  });
  const used = () =>
    messages.reduce((n, m) => n + (m.role === 'tool' && typeof m.content === 'string' ? m.content.length : 0), 0);
  let trimmed = 0;
  for (const m of messages) {
    if (used() <= availableChars) break;
    if (m.role !== 'tool' || typeof m.content !== 'string' || m.content === placeholder) continue;
    m.content = placeholder;
    trimmed += 1;
  }
  return trimmed;
}

function toolArgumentsJson(call) {
  const raw = call && typeof call.argsRaw === 'string' ? call.argsRaw.trim() : '';
  if (raw) {
    try {
      JSON.parse(raw);
      return raw;
    } catch (err) {
      /* fall through to the parsed value */
    }
  }
  return JSON.stringify((call && call.args) || {});
}

async function runApprovedToolCall({ config, store, link, approval, workDir, signal, grantWrites = false }) {
  if (!approval || approval.kind !== 'tool-call') throw new LinkError('that approval is not a tool call', 400);
  if (approval.decision !== 'approved') throw new LinkError(`approval is ${approval.decision}, not approved`, 409);
  const conv = store.getConversation(approval.conversation);
  if (!conv) throw new LinkError('conversation not found', 404);
  if (conv.state !== 'open') throw new LinkError('conversation is closed', 409);
  const agent = link.agentById(approval.agentId);
  if (!agent) throw new LinkError(`unknown agent: ${approval.agentId}`, 400);

  const tool = String(approval.tool || '');
  const args = tools.normaliseArgs(approval.args);
  const hash = tools.argsHash(tool, args);
  if (approval.argsHash && approval.argsHash !== hash) {
    throw new LinkError('the approved arguments no longer match the approval; nothing was executed', 409);
  }
  const workspace = workspaceFor({ config, workDir, agent, conversation: conv });
  const decision = tools.decide({ agent, conversation: conv, tool, args, workspace, labs: (config.tools || {}).labs || null });
  if (decision.action === 'deny') {
    store.appendActivity({ kind: 'tool-denied', conversation: conv.id, agent: agent.id, tool, args, reason: decision.reason, approvalId: approval.id });
    return { status: 'denied', reason: decision.reason, approval };
  }

  fs.mkdirSync(workspace, { recursive: true });
  const toolLimits = {
    maxWriteBytes: Number((config.limits || {}).maxWriteBytes) || 65536,
    maxArtifactPreviewBytes: Number((config.limits || {}).maxArtifactPreviewBytes) || 16384,
    defaultCommandTimeoutS: Number((config.limits || {}).defaultCommandTimeoutS) || 30,
    toolTimeoutMs: Number((config.limits || {}).toolTimeoutMs) || 120000
  };

  const startedAt = Date.now();
  const res = await tools.execute(tool, args, { workspace, limits: toolLimits, signal, config, store, conversation: conv.id, agent });
  const durationMs = res.durationMs != null ? res.durationMs : Date.now() - startedAt;
  const artifacts = Array.isArray(res.artifacts) ? res.artifacts.filter(Boolean) : [];

  if (grantWrites && tool === 'fs.write' && agent.authority !== 'read-only') {
    link.grantToolWrites(conv.id, agent.id, approval.id);
  }

  const { messages } = store.readMessages(conv.id);
  const lastInbound = [...messages].reverse().find((m) => m.recipient === agent.id && m.sender !== 'link') || null;
  const msg = link.send({
    conversation: conv.id,
    sender: agent.id,
    recipient: lastInbound && lastInbound.sender !== agent.id ? lastInbound.sender : 'operator',
    type: 'RESULT',
    content: `Approved ${tool} run by ${agent.id} (approval ${approval.id}): exit ${res.exit} in ${durationMs} ms.\n${capText(res.output, 1200)}${res.error ? `\nstderr:\n${capText(res.error, 400)}` : ''}`,
    artifacts: artifacts.map((a) => ({ name: a.name, content: a.content, kind: a.kind })).filter((a) => typeof a.content === 'string'),
    replyTo: lastInbound ? lastInbound.id : undefined,
    via: 'operator-approved'
  });

  /* The agent is told what its approved call did, so its next turn reasons from the result rather
     than repeating the call it never saw finish. */
  try {
    link.send({
      conversation: conv.id,
      sender: link.SYSTEM,
      recipient: agent.id,
      type: 'RESULT',
      content: `Your approved ${tool} call ran (approval ${approval.id}): exit ${res.exit} in ${durationMs} ms.\n${capText(res.output, 600)}${res.error ? `\nstderr:\n${capText(res.error, 300)}` : ''}`
    });
  } catch (err) {
    /* the execution record below is authoritative even if the notice cannot be posted */
  }

  store.appendActivity({
    kind: 'tool-call',
    conversation: conv.id,
    agent: agent.id,
    tool,
    args,
    approvalId: approval.id,
    approved: true,
    exit: res.exit,
    durationMs,
    artifacts: artifacts.map((a) => ({ name: a.name, bytes: a.bytes, sha256: a.sha256 }))
  });
  store.appendActivity({ kind: 'tool-result', conversation: conv.id, agent: agent.id, tool, exit: res.exit, stdout: capText(res.output, 600), stderr: res.error ? capText(res.error, 400) : null });

  return { status: 'executed', approval, tool, exit: res.exit, durationMs, artifacts: artifacts.map((a) => ({ name: a.name, bytes: a.bytes })), message: msg };
}

module.exports = {
  runTurn,
  runApprovedToolCall,
  workspaceFor,
  projectKeyOf,
  buildPrompt,
  parseEnvelope,
  repairJson,
  balanceJson,
  sharedContextFor,
  contextPolicy,
  contextPlanFor,
  contextReport,
  promptBudget,
  advanceArtifactRead,
  describeMalformed,
  ADAPTERS
};
