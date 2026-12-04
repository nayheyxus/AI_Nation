'use strict';

/**
 * Agent Link R0 protocol.
 *
 * One message:
 *   { id, conversation, seq, sender, recipient, type, content, artifacts[], at,
 *     replyTo?, ackOf?, via? }
 *
 * Types: MESSAGE, TASK, QUESTION, RESULT, ARTIFACT, APPROVAL_REQUEST.
 *
 * The link owns identity, addressing and limits. It never talks to a model and
 * never runs an agent: adapters do that, one bounded turn at a time.
 */

const fs = require('node:fs');
const path = require('node:path');
const { nowIso, shortId } = require('./state');

const TYPES = ['MESSAGE', 'TASK', 'QUESTION', 'RESULT', 'ARTIFACT', 'APPROVAL_REQUEST'];
const OPERATOR = 'operator';
const SYSTEM = 'link';

class LinkError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'LinkError';
    this.status = status;
  }
}

function createLink({ config, store, workDir }) {
  const agents = Array.isArray(config.agents) ? config.agents : [];
  const byId = new Map(agents.map((a) => [a.id, a]));
  const limits = config.limits || {};
  const approvalsCfg = config.approvals || {};

  const agentById = (id) => byId.get(String(id || '')) || null;
  const agentsPublic = () =>
    agents.map((a) => ({
      id: a.id,
      name: a.name,
      kind: a.kind,
      glyph: a.glyph || a.id.slice(0, 2).toUpperCase(),
      adapter: a.adapter || null,
      model: a.model || null,
      wire: a.wire || null,
      profileId: a.profileId || null,
      contextLimit: Number(a.contextLimit) || null,
      maxTokens: Number(a.maxTokens) || null,
      activeProfile: a.activeProfile || null,
      machine: a.machine || null,
      hardware: a.hardware || null,
      endpoint: a.endpoint || null,
      transport: a.transport || null,
      alternateModel: a.alternateModel || null,
      available: Boolean(a.adapter && (a.endpoint || a.transport) && a.model) && a.held !== true,
      held: a.held === true,
      unavailableReason: a.unavailableReason || null,
      identitySource: a.identitySource || null,
      endpointSource: a.endpointSource || null,
      verifiedAt: a.verifiedAt || null,
      allowDelegation: a.allowDelegation === true,
      /* Identity is above; these are the assignments that may change beside it. */
      authority: a.authority || null,
      tools: Array.isArray(a.tools) ? a.tools : [],
      toolProtocol: a.toolProtocol || null,
      modelStatus: (a.modelAssignment && a.modelAssignment.active && a.modelAssignment.active.status) || null,
      preferredModel: (a.modelAssignment && a.modelAssignment.intendedDefault && a.modelAssignment.intendedDefault.name) || null,
      hardwareStatus: a.hardwareStatus || null,
      hardwareNote: a.hardwareNote || null,
      role: a.role || ''
    }));

  function budgetOf(conv) {
    const c = store.countersOf(conv);
    const perAgent = {};
    for (const a of agents) {
      if (a.kind !== 'agent') continue;
      perAgent[a.id] = { used: c.perAgent[a.id] || 0, max: limits.maxTurnsPerAgent || 3 };
    }
    return {
      messages: { used: c.messages, max: limits.maxMessagesPerConversation || 60 },
      turns: { used: c.turns, max: limits.maxTurnsPerConversation || 8 },
      perAgent
    };
  }

  function spendTurn(convId, agentId) {
    const conv = store.getConversation(convId);
    if (!conv) throw new LinkError('conversation not found', 404);
    const c = store.countersOf(conv);
    c.turns += 1;
    c.perAgent[agentId] = (c.perAgent[agentId] || 0) + 1;
    return store.patchConversation(convId, { counters: c });
  }

  function resolveArtifactSpecs({ conversation, messageId, sender, artifacts }) {
    const out = [];
    for (const spec of artifacts || []) {
      if (!spec || typeof spec !== 'object') continue;
      if (spec.ref) {
        const art = store.getArtifact(String(spec.ref));
        if (!art) throw new LinkError(`artifact reference ${spec.ref} is unknown`, 400);
        if (art.conversation !== conversation) {
          throw new LinkError(`artifact ${spec.ref} belongs to another conversation`, 403);
        }
        out.push(art);
        continue;
      }
      if (spec.path) {
        const agent = agentById(sender);
        const base = path.resolve(workDir, (agent && agent.workDir) || 'work');
        const rel = String(spec.path);
        if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.includes('..')) {
          throw new LinkError(`artifact path must stay inside the sender's work folder: ${rel}`, 403);
        }
        const abs = path.resolve(base, rel);
        if (!abs.startsWith(base + path.sep) && abs !== base) {
          throw new LinkError(`artifact path escapes the sender's work folder: ${rel}`, 403);
        }
        let st;
        try {
          st = fs.statSync(abs);
        } catch (err) {
          throw new LinkError(`artifact file not found: ${rel}`, 400);
        }
        if (!st.isFile()) throw new LinkError(`artifact path is not a file: ${rel}`, 400);
        if (st.size > (limits.maxArtifactBytes || 262144)) {
          throw new LinkError(`artifact ${rel} is ${st.size} bytes, over the limit`, 413);
        }
        out.push(
          store.writeArtifact({
            conversation,
            messageId,
            name: path.basename(abs),
            content: fs.readFileSync(abs),
            kind: 'work-file',
            origin: `work:${sender}`
          })
        );
        continue;
      }
      if (typeof spec.content === 'string') {
        const bytes = Buffer.byteLength(spec.content, 'utf8');
        if (bytes > (limits.maxArtifactBytes || 262144)) {
          throw new LinkError(`artifact ${spec.name || 'inline'} is ${bytes} bytes, over the limit`, 413);
        }
        out.push(
          store.writeArtifact({
            conversation,
            messageId,
            name: spec.name || 'artifact.txt',
            content: spec.content,
            kind: spec.kind || 'text',
            origin: `agent:${sender}`
          })
        );
        continue;
      }
    }
    /* One file is one artifact on the message too: a reply whose tool already wrote the file and
       whose envelope repeated it must not advertise two ids for the same bytes. */
    const unique = new Map();
    for (const art of out) if (art && !unique.has(art.id)) unique.set(art.id, art);
    return [...unique.values()];
  }

  function send(input) {
    const conv = store.getConversation(input.conversation);
    if (!conv) throw new LinkError('conversation not found', 404);
    if (conv.state !== 'open') throw new LinkError('conversation is closed', 409);

    const sender = String(input.sender || '');
    const recipient = String(input.recipient || '');
    if (!agentById(sender)) throw new LinkError(`unknown sender: ${sender || '(none)'}`, 400);
    if (!agentById(recipient)) throw new LinkError(`unknown recipient: ${recipient || '(none)'}`, 400);
    if (sender === recipient) throw new LinkError('sender and recipient are the same agent', 400);

    const participants = new Set(conv.participants || []);
    if (sender !== OPERATOR && sender !== SYSTEM && !participants.has(sender)) {
      throw new LinkError(`${sender} is not a participant in this conversation`, 403);
    }
    if (recipient !== OPERATOR && recipient !== SYSTEM && !participants.has(recipient)) {
      throw new LinkError(`${recipient} is not a participant in this conversation`, 403);
    }

    const type = String(input.type || 'MESSAGE').toUpperCase();
    if (!TYPES.includes(type)) throw new LinkError(`unsupported message type: ${type}`, 400);

    const content = typeof input.content === 'string' ? input.content : JSON.stringify(input.content == null ? '' : input.content);
    if (!content.trim()) throw new LinkError('content is empty', 400);
    if (content.length > (limits.maxContentChars || 12000)) {
      throw new LinkError(`content is ${content.length} characters, over the limit`, 413);
    }

    const counters = store.countersOf(conv);
    if (counters.messages >= (limits.maxMessagesPerConversation || 60)) {
      throw new LinkError('message budget for this conversation is exhausted', 429);
    }

    /* Recursive delegation and agent spawning are refused at the protocol layer: an agent may
       send TASK only when its roster allows delegation, or inside a conversation the operator
       opened for automatic collaboration. That second case is written once, on the conversation,
       by the operator's own start request, and it is closed again when the run ends. It never
       allows a chain: a task carries its depth, and a task sent from a task is refused. */
    const depth = Number.isInteger(input.depth) ? input.depth : 0;
    if (type === 'TASK' && sender !== OPERATOR && sender !== SYSTEM) {
      const agent = agentById(sender);
      const auto =
        conv.autoCollab && conv.autoCollab.policy === 'peer-scheduled' && !conv.autoCollab.closedAt
          ? conv.autoCollab
          : null;
      const autoDepth = auto ? Number(auto.maxTaskDepth) || 1 : null;
      if (!agent || (agent.allowDelegation !== true && autoDepth == null)) {
        throw new LinkError(`${sender} may not delegate tasks in this prototype`, 403);
      }
      const limit = autoDepth != null ? autoDepth : limits.maxDelegationDepth || 1;
      if (depth >= limit) {
        throw new LinkError(`delegation depth ${depth} exceeds the limit of ${limit}`, 403);
      }
    }

    const messageId = shortId('msg');
    let artifacts = [];
    try {
      artifacts = resolveArtifactSpecs({ conversation: conv.id, messageId, sender, artifacts: input.artifacts });
    } catch (err) {
      /* nothing is written to the transcript when an artifact spec is invalid */
      throw err;
    }

    const msg = {
      id: messageId,
      conversation: conv.id,
      seq: counters.messages + 1,
      sender,
      recipient,
      type,
      content,
      artifacts: artifacts.map((a) => ({
        id: a.id,
        name: a.name,
        bytes: a.bytes,
        sha256: a.sha256,
        kind: a.kind
      })),
      at: nowIso()
    };
    if (input.replyTo) msg.replyTo = String(input.replyTo);
    if (input.ackOf) msg.ackOf = String(input.ackOf);
    if (input.via) msg.via = String(input.via);
    if (input.interrupted === true) msg.interrupted = true;
    if (input.interruptedTurn) msg.interruptedTurn = String(input.interruptedTurn);

    store.appendMessage(conv.id, msg);
    store.appendActivity({
      at: msg.at,
      kind: 'message',
      conversation: conv.id,
      messageId: msg.id,
      sender,
      recipient,
      type,
      summary: content.replace(/\s+/g, ' ').slice(0, 160)
    });
    return msg;
  }

  function acknowledge({ conversation, sender, recipient, taskId, content }) {
    return send({
      conversation,
      sender,
      recipient,
      type: 'MESSAGE',
      content: content || `Acknowledged ${taskId}.`,
      replyTo: taskId,
      ackOf: taskId
    });
  }

  /**
   * External agents act outside this computer and spend the owner's provider quota,
   * so their first turn in every conversation needs one explicit operator approval.
   */
  function externalGate(conv, agent) {
    if (approvalsCfg.externalAgentFirstTurn === false) return { required: false };
    if (!agent || !agent.adapter || agent.adapter === 'local-openai') return { required: false };
    const gate = (conv.gates || {})[agent.id];
    if (gate && gate.externalTurn === 'approved') {
      return { required: false, approvedBy: gate.approvalId || null, at: gate.at || null };
    }
    return { required: true };
  }

  function grantGate(convId, agentId, approvalId) {
    const conv = store.getConversation(convId);
    if (!conv) throw new LinkError('conversation not found', 404);
    const gates = { ...(conv.gates || {}) };
    gates[agentId] = { externalTurn: 'approved', approvalId, at: nowIso() };
    return store.patchConversation(convId, { gates });
  }

  /* Writes are granted per conversation and per agent, by approving one write call. Commands are
     never covered by this grant: shell.run and python.run ask every time. */
  function grantToolWrites(convId, agentId, approvalId) {
    const conv = store.getConversation(convId);
    if (!conv) throw new LinkError('conversation not found', 404);
    const gates = { ...(conv.gates || {}) };
    const tools = { ...(gates.tools || {}) };
    tools[agentId] = { write: true, approvalId, at: nowIso() };
    gates.tools = tools;
    return store.patchConversation(convId, { gates });
  }

  function grantedWrites(convId, agentId) {
    const conv = store.getConversation(convId);
    const tools = (conv && conv.gates && conv.gates.tools) || {};
    return tools[agentId] || { write: false };
  }

  function requestApproval({ conversation, kind, subject, detail, requestedBy, agentId, artifactId, tool, args, argsHash }) {
    const approval = {
      id: shortId('apr'),
      conversation,
      kind,
      agentId: agentId || null,
      artifactId: artifactId || null,
      ...(tool ? { tool: String(tool) } : {}),
      ...(args ? { args } : {}),
      ...(argsHash ? { argsHash: String(argsHash) } : {}),
      subject: String(subject || '').slice(0, 200),
      detail: String(detail || '').slice(0, 2000),
      requestedBy: requestedBy || SYSTEM,
      decision: 'pending',
      at: nowIso()
    };
    store.appendApproval(approval);
    const conv = store.getConversation(conversation);
    if (conv) {
      const counters = store.countersOf(conv);
      counters.approvals += 1;
      store.patchConversation(conversation, { counters });
    }
    store.appendActivity({
      at: approval.at,
      kind: 'approval-request',
      conversation,
      approvalId: approval.id,
      subject: approval.subject,
      detail: approval.detail
    });
    return approval;
  }

  function pendingApprovals(conversation = null) {
    return store
      .readApprovals()
      .filter((a) => a.decision === 'pending' && (!conversation || a.conversation === conversation));
  }

  function decideApproval(id, decision, note = '') {
    const approval = store.getApproval(id);
    if (!approval) throw new LinkError('approval not found', 404);
    if (approval.decision !== 'pending') throw new LinkError(`approval is already ${approval.decision}`, 409);
    const verdict = decision === 'approve' ? 'approved' : 'denied';
    const rec = { ...approval, decision: verdict, decidedAt: nowIso(), note: String(note || '').slice(0, 1000) };
    store.appendApproval(rec);
    store.appendActivity({
      at: rec.decidedAt,
      kind: 'approval-decision',
      conversation: approval.conversation,
      approvalId: approval.id,
      decision: verdict,
      subject: approval.subject,
      note: rec.note
    });
    return rec;
  }

  function artifactById(id) {
    return store.getArtifact(String(id || ''));
  }

  return {
    TYPES,
    OPERATOR,
    SYSTEM,
    agentById,
    agentsPublic,
    budgetOf,
    spendTurn,
    send,
    acknowledge,
    externalGate,
    grantGate,
    grantToolWrites,
    grantedWrites,
    requestApproval,
    pendingApprovals,
    decideApproval,
    artifactById
  };
}

module.exports = { createLink, LinkError, TYPES };
