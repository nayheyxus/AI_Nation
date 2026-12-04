'use strict';

/**
 * Collaborative mode — the simplest working turn coordinator.
 *
 * A collaborative run is still only a sequence of ordinary bounded turns requested by the
 * operator through the API. It adds:
 *   - an order over the room's participants,
 *   - a per-round instruction (intro, then peer discussion),
 *   - a readiness probe before each agent is asked anything, so an unreachable machine is
 *     recorded as unavailable instead of being answered for,
 *   - a stop control that aborts the in-flight turn and prevents the next one,
 *   - progress the operator (or the GUI) can poll while it runs.
 *
 * `auto` is the same mechanism driven by the conversation instead of by a fixed order: the
 * operator submits one objective (or its own explicit assignments), the coordinator delegates
 * with ordinary TASK messages, and a peer-directed TASK or QUESTION schedules the recipient's
 * turn. A RESULT schedules the agent that asked for it, except the coordinator, which is woken
 * once after the work has drained to assemble the deliverable. Nothing new executes: every step
 * is runTurn, the same tool gate and the same approvals as a manual turn. The run is bounded by a
 * per-run turn budget, a per-agent budget, one task hop and a queue cap, so no agent can start a
 * run, extend the budget or recurse.
 *
 * No agent is ever answered for: an unavailable machine produces no message.
 */

const fs = require('node:fs');
const { LinkError } = require('./link');
const { promptBudget } = require('./turn');

const MODES = ['intro', 'peer', 'auto'];
const ASSEMBLY_STYLES = ['creative', 'summary', 'verbatim'];

function peersLine(agents) {
  return agents
    .map((a) => `${a.id} (${a.name} on ${a.machine || 'unknown'})`)
    .join(', ');
}

const clean = (text, n) => String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, n);

function introBrief({ agent, peers }) {
  return [
    'FLEET INTRODUCTION ROUND. Answer with ONE JSON object: {"reply":[ item1, item2 ]}.',
    'item1 = {"type":"MESSAGE","to":"operator","content":"<introduce yourself: your name, your host machine, the exact model you are served as, and one useful capability. Max 300 characters.>","artifacts":[{"name":"intro-<yourname>.md","content":"<the same introduction as 3 short markdown lines>"}]}',
    'item2 = {"type":"QUESTION","to":"<one peer id>","content":"<one specific question for that peer about how it would be useful in this fleet. Max 200 characters.>"}',
    `Peers you may question: ${peersLine(peers)}.`,
    `You are served as ${agent.model} on ${agent.machine}. State exactly that machine and model; never invent a different one.`,
    'If your endpoint can only produce one item, send item2 (the QUESTION to a peer) and begin its content with your introduction so the peer still reads who you are.',
    'Both items must be real content you wrote. Do not answer on behalf of any other agent.'
  ].join('\n');
}

function peerBrief({ agent, peers, questions }) {
  const pending = questions.find((q) => q.recipient === agent.id) || null;
  return [
    'FLEET PEER DISCUSSION ROUND. Read the introductions and the questions above.',
    pending
      ? `The newest question addressed to you is #${pending.seq} from ${pending.sender}: "${String(pending.content).slice(0, 300)}". Answer it with {"type":"RESULT","to":"${pending.sender}","content":"<answer, max 300 characters>"}.`
      : 'No question is addressed to you; reply to the most recent peer message that concerns your capability with {"type":"RESULT","to":"<that peer id>",...}.',
    'Answer with ONE JSON object: {"reply":[ answer, optionalQuestion ]}.',
    `optionalQuestion = {"type":"QUESTION","to":"<a different peer id from ${peersLine(peers)}>","content":"<one question that builds on an introduction you read. Max 200 characters.>"}`,
    'If a peer posted an artifact you need to point at, attach it by reference only: "artifacts":[{"ref":"<artifact id>"}]. Never retype its text.',
    `You are served as ${agent.model} on ${agent.machine}. Do not claim another machine or model.`
  ].join('\n');
}

/* --------------------------------------------------------------- auto briefs */

function decomposeBrief({ state, agent, peers, auto }) {
  return [
    `AUTOMATIC COLLABORATION — you are the coordinator (${agent.id}) for this project. Do not do the work yourself in this turn.`,
    `PROJECT OBJECTIVE from the operator: "${clean(state.objective, 600)}"`,
    `This project has exactly ${peers.length} peer(s). Send exactly one TASK to each of them in this reply, and no other message: {"type":"TASK","to":"<peer id>","content":"<the task>"}.`,
    `Peers: ${peersLine(peers)}.`,
    'One TASK per peer, one JSON object per line, written out at the start of your reply. Do not ask a peer to do work you gave another peer, and never assign the same file to two peers.',
    'Do not send acknowledgements: your TASK messages are the reply.',
    'Each task must be finishable in ONE turn on that machine and must name the exact file to produce. Size it to the peer\'s own context: a 4K machine needs a short file, a larger one can write a full section.',
    'Sending a TASK schedules that peer\'s turn automatically. You do not wait, and you can send your tasks in this one reply.',
    'You will be woken once, after the work is done, to assemble the final deliverable.',
    'Delegate only what that peer can do. Never claim a peer produced something it has not reported.'
  ].join('\n');
}

function taskBrief({ state, item, agent }) {
  /* A 4096-token machine spends a 450-token reply thinking before it reaches a tool call. That
     window gets four imperatives and no preamble: the call first, the envelope second. */
  if (Number(agent.contextLimit) > 0 && Number(agent.contextLimit) <= 4096) {
    return [
      `TASK from ${item.from}: "${clean(item.content, 320)}"`,
      item.phase === 'retry' ? 'Your last reply was prose, so nothing was recorded. This is the retry.' : '',
      item.missingWrite ? `You answered before calling fs.write, so ${item.missingWrite} does not exist. Call fs.write NOW, once, then reply with only the JSON envelope.` : '',
      item.alreadyWritten && item.alreadyWritten.length
        ? `Your file is ALREADY written and published (${item.alreadyWritten.join(', ')}). Do NOT call fs.write again. Reply now with only the JSON envelope.`
        : '',
      'Emit the tool call FIRST, exactly ONCE, and do not explain: {"name":"fs.write","arguments":{"path":"<file the task names>","content":"<the lines it asks for>"}}',
      `Then reply with exactly one JSON object: {"reply":{"type":"RESULT","to":"${item.from}","content":"wrote <file>"}}`,
      'No prose, no reasoning, no code fence. Never send TASK.'
    ]
      .filter(Boolean)
      .join('\n');
  }
  return [
    `AUTOMATIC COLLABORATION — your turn was scheduled by ${item.from || 'the coordinator'} (${item.kind}).`,
          item.phase === 'retry'
        ? `Your previous reply was NOT the JSON envelope, so nothing was recorded. This is the one retry: your first output must be a tool call that writes the file, and your final text must be exactly one JSON object — no prose, no reasoning, no code fence.`
        : '',
      item.missingWrite
        ? `You said you wrote ${item.missingWrite}, but no tool call was made in that turn, so the file does not exist. This is the one retry: call fs.write for ${item.missingWrite} now, then answer with the RESULT envelope. Do not claim a file you have not written.`
        : '',
    `PROJECT OBJECTIVE: "${clean(state.objective, 400)}"`,
    `What was asked of you (#${item.seq} from ${item.from}): "${clean(item.content, 700)}"`,
    'Do the work now with your own tools: write the file the task asks for with fs.write, and read a peer artifact with artifact.read if the task points at one. Files you write are published as artifacts automatically.',
    `Then answer ${item.from} with {"type":"RESULT","to":"${item.from}","content":"<what you produced, the artifact id, and, if your file is short, its exact text; under 400 characters>"}.`,
    'The coordinator assembles from the file you write, so your RESULT only needs to say what you produced and its artifact id; do not repeat the file text there.',
    'Do NOT send TASK: only the coordinator delegates in this project. If the task cannot be done on your machine, say that plainly in the RESULT instead of inventing it.',
    `You are served as ${agent.model} on ${agent.machine}; do not claim another machine or model.`
  ]
    .filter(Boolean)
    .join('\n');
}

/* How much of the workers' output the coordinator can actually take in one turn, from the same
 * budget the turn itself is built with. A 4K coordinator keeps the old one-short-read rule; a 32K
 * coordinator may see every contribution at once, which is what the shared-window mode forbade. */
function assembleCapacity({ config, agent, contributions }) {
  const limits = (config && config.limits) || {};
  const own = Number(agent && agent.contextLimit) > 0 ? Number(agent.contextLimit) : null;
  const budget = promptBudget({ config, agent, contextTokens: own || Number(limits.sharedContextTokens) || 4096 });
  const artifactBytes = (contributions || []).reduce(
    (n, c) => n + (c.artifacts || []).reduce((m, a) => m + (Number(a.bytes) || 0), 0),
    0
  );
  return {
    promptChars: budget.maxPromptChars,
    contribChars: Math.max(120, Math.min(Math.floor(budget.maxPromptChars / 40), 700)),
    canReadMany: artifactBytes > 0 && artifactBytes <= Math.floor(budget.maxPromptChars * 0.55),
    artifactBytes
  };
}

/* Creative synthesis, summarisation and exact reproduction are different jobs. The operator's
 * request decides which one this assembly is. Only an explicit verbatim request makes copying a
 * requirement: Genesis applied that rule to a creative brief, and the coordinator spent its turn
 * debating which duplicate artifact to copy rather than writing the universe. */
function assemblyStyleOf({ objective, assembly } = {}) {
  const asked = assembly && typeof assembly === 'object' ? String(assembly.style || '') : String(assembly == null ? '' : assembly);
  const style = asked.trim().toLowerCase();
  if (style) {
    if (!ASSEMBLY_STYLES.includes(style)) {
      throw new LinkError(`unknown assembly style "${asked}"; use ${ASSEMBLY_STYLES.join(', ')}`, 400);
    }
    return style;
  }
  return /\b(verbatim|word for word|exactly as|exact copy|transcribe|reproduce each|copy each)\b/i.test(String(objective || ''))
    ? 'verbatim'
    : 'creative';
}

/* Identical content is one contribution, however many times it is republished. */
function contributionKey(c) {
  const arts = ((c && c.artifacts) || []).filter((a) => a && a.id);
  if (!arts.length) return null;
  return arts.map((a) => a.sha256 || a.id).sort().join('|');
}

function distinctContributions(contributions) {
  const seen = new Set();
  const out = [];
  for (const c of contributions || []) {
    const key = contributionKey(c);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(c);
  }
  return out;
}

/* When every contribution fits the coordinator's own window, quote it once, here. The Genesis
 * coordinator was told to read three artifacts (two of them the same file) before it could begin;
 * it answered with reasoning and no tool call. Material already in the prompt removes that loop. */
function contributionMaterials({ store, contributions, capacity }) {
  if (!store || typeof store.getArtifact !== 'function' || typeof store.artifactPath !== 'function') return null;
  const texts = [];
  const seen = new Set();
  for (const c of distinctContributions(contributions)) {
    for (const a of c.artifacts || []) {
      const key = a.sha256 || a.id;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const rec = store.getArtifact(a.id);
      if (!rec) continue;
      let text;
      try {
        text = fs.readFileSync(store.artifactPath(rec), 'utf8');
      } catch (err) {
        return null;
      }
      texts.push({
        id: rec.id,
        name: rec.name,
        agent: c.agent,
        seq: c.seq,
        bytes: Number(rec.bytes) || Buffer.byteLength(text, 'utf8'),
        sha256: rec.sha256 || a.sha256 || null,
        text
      });
    }
  }
  const total = texts.reduce((n, t) => n + t.text.length, 0);
  const capChars = Math.floor((capacity ? capacity.promptChars : 0) * 0.35);
  if (!texts.length || !capChars || total > capChars) return null;
  return { texts, total, capChars };
}

function assembleBrief({ state, agent, contributions, retry = false, capacity = null, materials = null }) {
  const distinct = distinctContributions(contributions);
  const clipChars = materials ? 100 : capacity ? capacity.contribChars : 120;
  const list = distinct
    .map((c) => {
      const arts = (c.artifacts || []).filter((a) => a && a.id);
      const label = arts.length ? `artifact ${arts.map((a) => `${a.id} "${a.name}"`).join(', ')}` : 'no artifact';
      return `- ${c.agent} ${c.type} #${c.seq} → ${label}: ${clean(c.content, clipChars)}`;
    })
    .join('\n');
  const artifactIds = [...new Set(distinct.flatMap((c) => (c.artifacts || []).map((a) => a.id).filter(Boolean)))];
  const style = state.assemblyStyle || assemblyStyleOf({ objective: state.objective, assembly: state.assembly });
  const idle = (state.order || []).filter((id) => id !== agent.id && !distinct.some((c) => c.agent === id));
  const styleLine = {
    creative:
      'ASSEMBLY STYLE — creative synthesis: write ONE new, coherent document that realises the objective, using the contributions as material. Rewrite, combine and reconcile them in your own words; do not paste the sections end to end and do not copy them verbatim.',
    summary:
      'ASSEMBLY STYLE — summary: write ONE concise document that states what the objective asked for and what the contributions establish, in your own words.',
    verbatim:
      'ASSEMBLY STYLE — exact reproduction: the operator asked for the contributions as written. Copy each contribution text exactly (same lines, same words); never add an ellipsis, a truncation note, a summary or a comment inside the deliverable.'
  }[style];
  return [
    `AUTOMATIC COLLABORATION — ASSEMBLY. You are the coordinator (${agent.id}). Do not plan or narrate: your first characters are the JSON object below.`,
    `PROJECT OBJECTIVE: "${clean(state.objective, 500)}"`,
    `Contributions received:\n${list || '- none'}`,
    idle.length
      ? `Workers with no contribution: ${idle.join(', ')}. Name what is missing; never invent their part.`
      : '',
    retry
      ? 'YOUR PREVIOUS ASSEMBLY REPLY WAS NOT ACCEPTED: it was prose, or empty. The run has one retry and this is it. Emit the ARTIFACT envelope now; do not read anything that is already quoted above.'
      : '',
    materials
      ? `The full text of every contribution is quoted below (${materials.total} characters) and already read for you. Do not call artifact.read.`
      : capacity && capacity.canReadMany
        ? `Your window is ${capacity.promptChars} characters and the contributions are ${capacity.artifactBytes} bytes, so they fit: read each artifact ${artifactIds.join(', ')} ONCE with artifact.read, then assemble. Do not read the same artifact twice; if a read reports an offset, continue from it rather than starting again.`
        : artifactIds.length
          ? 'The contributions above already name the files that exist. Do not list them and do not re-read all of them: at most ONE artifact.read, once, and only if a section you must synthesise is not already in the contribution text.'
          : 'No contribution carries an artifact; assemble from the contribution text above. Do not call artifact.read.',
    ...(materials
      ? materials.texts.map(
          (t) => `--- ${t.id} "${t.name}" by ${t.agent} (${t.bytes} bytes, sha256 ${String(t.sha256 || '').slice(0, 16)}…)\n${t.text}`
        )
      : []),
    styleLine,
    state.assemblyInstructions ? `Operator note on the assembly: ${clean(state.assemblyInstructions, 300)}` : '',
    'Publish it as your reply, addressed to the OPERATOR and to nobody else: {"reply":{"type":"ARTIFACT","to":"operator","content":"<one paragraph: what the deliverable is and what is missing>","artifacts":[{"name":"deliverable.md","content":"<the full assembled markdown>"}]}}',
    'Your reply MUST be that ARTIFACT envelope. A MESSAGE, a RESULT, prose, an apology or an empty reply is a failed assembly, not a deliverable: there is no human here to assemble it afterwards.',
    'Use only what the contributions actually contain. Where something is missing, say it is missing; never invent a peer contribution and do not smooth over a disagreement.'
  ]
    .filter(Boolean)
    .join('\n');
}

function createCollab({ config, store, link, runTurn, probe, workDir = null, isBusy = null }) {
  const runs = new Map();
  const cfg = config.collaborative || {};
  const autoCfg = () => ({
    enabled: true,
    requiresLabsRoom: true,
    maxTurnsPerRun: 10,
    maxTurnsPerAgentPerRun: 4,
    maxTasksPerCoordinatorTurn: 4,
    maxTaskDepth: 1,
    maxQueue: 8,
    concurrency: 2,
    maxCoordinatorAssemblies: 1,
    maxRetriesPerAgentPerRun: 1,
    maxTurnWallMs: 300000,
    maxObjectiveChars: 1600,
    ...(cfg.auto || {})
  });

  function stateOf(conversationId) {
    return runs.get(conversationId) || null;
  }

  function publicState(state) {
    if (!state) return null;
    const base = {
      conversation: state.conversation,
      mode: state.mode,
      status: state.status,
      order: state.order,
      completed: state.completed,
      skipped: state.skipped,
      malformed: state.malformed || [],
      current: state.current,
      turnsUsed: state.turnsUsed,
      turnsBudget: state.turnsBudget,
      startedAt: state.startedAt,
      endedAt: state.endedAt,
      stopRequested: state.stopRequested,
      error: state.error
    };
    if (state.mode !== 'auto') return base;
    return {
      ...base,
      objective: state.objective,
      assignments: (state.assignments || []).map((a) => ({ agent: a.agent, task: a.task })),
      assemblyStyle: state.assemblyStyle || null,
      coordinator: state.coordinator,
      phase: state.phase,
      pauseRequested: state.pauseRequested,
      queued: state.queue.map((q) => ({ agent: q.agent, reason: q.reason, kind: q.kind })),
      /* A running turn reports which machine it is, how long it has been going and, when the
         endpoint streams, what it is doing (reasoning or writing) — a slow CPU node is visibly
         working, not indistinguishable from a dead one. */
      running: [...state.inflight.values()].map((i) => ({
        agent: i.agent,
        reason: i.reason,
        phase: i.phase,
        startedAt: i.startedAt,
        elapsedMs: Date.now() - i.startedMs,
        progress: i.progress
      })),
      runTurns: state.runTurns,
      runTurnsBudget: autoCfg().maxTurnsPerRun,
      perAgent: state.perAgent,
      contributions: state.contributions,
      deliverables: state.deliverables,
      approvals: state.approvals,
      retries: state.retries,
      assemblies: state.assemblies,
      note: state.note || null
    };
  }

  function assertStartable(conversationId) {
    const conv = store.getConversation(conversationId);
    if (!conv) throw new LinkError('conversation not found', 404);
    if (conv.state !== 'open') throw new LinkError('conversation is closed', 409);
    const running = runs.get(conversationId);
    if (running && running.status === 'running') throw new LinkError('a collaborative run is already in progress here', 409);
    if (running && running.status === 'paused') throw new LinkError('a paused collaborative run is waiting here; resume or stop it', 409);
    if (typeof isBusy === 'function' && isBusy(conversationId)) {
      throw new LinkError('a manual turn is running in this conversation', 409);
    }
    return conv;
  }

  function participantOrder(conv, agents) {
    const wanted = Array.isArray(agents) && agents.length ? agents.map(String) : conv.participants || [];
    const order = [];
    for (const id of wanted) {
      const agent = link.agentById(id);
      if (!agent || agent.kind !== 'agent') continue;
      if (!order.includes(id)) order.push(id);
    }
    return order;
  }

  function start({ conversationId, mode = 'intro', agents = null, objective = null, coordinator = null, assignments = null, assembly = null }) {
    if (!MODES.includes(mode)) throw new LinkError(`collaborative mode must be one of: ${MODES.join(', ')}`, 400);
    if (mode === 'auto') return startAuto({ conversationId, objective, coordinator, assignments, assembly });
    const conv = assertStartable(conversationId);
    const order = participantOrder(conv, agents);
    if (!order.length) throw new LinkError('no agent participants to run', 400);
    if (order.length > (cfg.maxParticipantsPerRun || 6)) {
      throw new LinkError(`a collaborative run is limited to ${cfg.maxParticipantsPerRun || 6} agents`, 400);
    }

    const budget = link.budgetOf(conv);
    const state = {
      conversation: conversationId,
      mode,
      status: 'running',
      order,
      completed: [],
      skipped: [],
      malformed: [],
      current: null,
      turnsUsed: budget.turns.used,
      turnsBudget: budget.turns.max,
      startedAt: new Date().toISOString(),
      endedAt: null,
      stopRequested: false,
      controller: new AbortController(),
      error: null
    };
    runs.set(conversationId, state);

    store.appendActivity({
      kind: 'collab-start',
      conversation: conversationId,
      mode,
      order,
      turnsUsed: state.turnsUsed,
      turnsBudget: state.turnsBudget
    });

    setImmediate(() => {
      runAll(state).catch((err) => {
        state.status = 'error';
        state.error = String(err && err.message).slice(0, 400);
        state.endedAt = new Date().toISOString();
        store.appendActivity({
          kind: 'collab-error',
          conversation: state.conversation,
          mode: state.mode,
          error: state.error
        });
      });
    });

    return publicState(state);
  }

  /* ------------------------------------------------------------ auto: start */

  function startAuto({ conversationId, objective, coordinator, assignments = null, assembly = null }) {
    const auto = autoCfg();
    if (auto.enabled !== true) throw new LinkError('automatic collaboration is disabled in this build', 409);
    const conv = assertStartable(conversationId);
    /* Automatic execution is a capability: it needs the room the operator already authorized for
       ordinary artifact creation, so it inherits exactly that authority and nothing more. */
    if (auto.requiresLabsRoom !== false && conv.mode !== 'labs') {
      throw new LinkError('automatic collaboration runs in a LABS room; open the project with mode "labs" first', 409);
    }
    const order = participantOrder(conv, null);
    if (!order.length) throw new LinkError('no agent participants to run', 400);
    if (order.length > (cfg.maxParticipantsPerRun || 6)) {
      throw new LinkError(`a collaborative run is limited to ${cfg.maxParticipantsPerRun || 6} agents`, 400);
    }
    const wanted = coordinator ? String(coordinator) : order[0];
    if (!order.includes(wanted)) throw new LinkError(`${wanted} is not an agent participant in this conversation`, 400);

    const text = String(objective == null ? '' : objective).replace(/\s+/g, ' ').trim();
    if (text.length < 12) throw new LinkError('a project objective of at least 12 characters is required', 400);
    if (text.length > auto.maxObjectiveChars) {
      throw new LinkError(`the objective is ${text.length} characters; the limit is ${auto.maxObjectiveChars}`, 413);
    }

    /* The operator may assign the work itself. Those assignments are the plan: they are recorded as
       the operator's own TASK messages and scheduled directly, so a coordinator turn cannot replace
       them with its own choice of recipients. */
    const assigned = [];
    if (assignments != null) {
      if (!Array.isArray(assignments)) throw new LinkError('assignments must be an array of {agent, task}', 400);
      for (const raw of assignments) {
        const agentId = String((raw && raw.agent) || '').trim();
        const assignment = String((raw && raw.task) || '').replace(/\s+/g, ' ').trim();
        if (!order.includes(agentId)) {
          throw new LinkError(`assigned worker "${agentId || '(none)'}" is not an agent participant in this conversation`, 400);
        }
        if (assignment.length < 8) throw new LinkError(`the assignment for ${agentId} needs a task of at least 8 characters`, 400);
        if (assignment.length > 600) throw new LinkError(`the assignment for ${agentId} is ${assignment.length} characters; the limit is 600`, 413);
        if (assigned.some((a) => a.agent === agentId)) throw new LinkError(`${agentId} is assigned twice; give each worker one job`, 400);
        assigned.push({ agent: agentId, task: assignment });
      }
    }
    const assemblyStyle = assemblyStyleOf({ objective: text, assembly });
    const assemblyInstructions =
      assembly && typeof assembly === 'object' && assembly.instructions
        ? String(assembly.instructions).replace(/\s+/g, ' ').trim().slice(0, 300)
        : null;

    const budget = link.budgetOf(conv);
    const state = {
      conversation: conversationId,
      mode: 'auto',
      status: 'running',
      order,
      coordinator: wanted,
      objective: text,
      assignments: assigned,
      assemblyStyle,
      assemblyInstructions,
      phase: assigned.length ? 'work' : 'decompose',
      config: auto,
      queue: [],
      inflight: new Map(),
      perAgent: {},
      runTurns: 0,
      queueNoticed: 0,
      contributions: [],
      deliverables: [],
      approvals: [],
      retries: [],
      retryQueue: [],
      assemblies: 0,
      completed: [],
      skipped: [],
      malformed: [],
      current: null,
      scanSeq: 0,
      looping: false,
      turnsUsed: budget.turns.used,
      turnsBudget: budget.turns.max,
      startedAt: new Date().toISOString(),
      endedAt: null,
      stopRequested: false,
      pauseRequested: false,
      note: null,
      controller: new AbortController(),
      error: null
    };
    runs.set(conversationId, state);

    /* The operator's start request is the authorization for peer-scheduled tasks. It is written on
       the conversation, closed when the run ends, and it never survives into a manual turn. */
    store.patchConversation(conversationId, {
      autoCollab: {
        authorizedBy: 'operator',
        at: state.startedAt,
        coordinator: wanted,
        policy: 'peer-scheduled',
        maxTaskDepth: auto.maxTaskDepth
      }
    });

    /* The objective travels as an ordinary operator TASK, so it is in the transcript every
       participant already reads. No new message type, no side channel. */
    const objectiveMessage = link.send({
      conversation: conversationId,
      sender: link.OPERATOR,
      recipient: wanted,
      type: 'TASK',
      content: text,
      via: 'operator'
    });
    state.scanSeq = objectiveMessage.seq;
    if (assigned.length) {
      /* No decompose turn: the operator's plan is already the plan. Each assignment enters the room
         as an ordinary operator TASK and is scheduled at once, so every assigned worker runs even if
         the coordinator never speaks. The coordinator is still the one that assembles at the end. */
      for (const a of assigned) {
        const assignmentMessage = link.send({
          conversation: conversationId,
          sender: link.OPERATOR,
          recipient: a.agent,
          type: 'TASK',
          content: a.task,
          via: 'operator'
        });
        state.scanSeq = Math.max(state.scanSeq, assignmentMessage.seq);
        schedule(state, {
          agent: a.agent,
          reason: `operator assignment #${assignmentMessage.seq}`,
          kind: 'TASK',
          from: link.OPERATOR,
          seq: assignmentMessage.seq,
          content: a.task,
          phase: 'work'
        });
      }
      store.appendActivity({
        kind: 'collab-assignments',
        conversation: conversationId,
        mode: 'auto',
        assignments: assigned.map((a) => a.agent),
        assemblyStyle
      });
    } else {
      schedule(state, {
        agent: wanted,
        reason: 'project objective',
        kind: 'objective',
        from: link.OPERATOR,
        seq: objectiveMessage.seq,
        content: text,
        phase: 'decompose'
      });
    }

    store.appendActivity({
      kind: 'collab-start',
      conversation: conversationId,
      mode: 'auto',
      coordinator: wanted,
      order,
      objective: text,
      runTurnsBudget: auto.maxTurnsPerRun,
      turnsUsed: state.turnsUsed,
      turnsBudget: state.turnsBudget
    });

    setImmediate(() => {
      runAuto(state).catch((err) => {
        state.status = 'error';
        state.error = String(err && err.message).slice(0, 400);
        state.endedAt = new Date().toISOString();
        finalise(state);
        store.appendActivity({ kind: 'collab-error', conversation: state.conversation, mode: 'auto', error: state.error });
      });
    });

    return publicState(state);
  }

  /* ------------------------------------------------------ auto: the scheduler */

  const isAgentParticipant = (state, id) => state.order.includes(String(id || ''));

  function schedule(state, item) {
    const auto = state.config || autoCfg();
    if (!item || !item.agent) return false;
    if (!isAgentParticipant(state, item.agent)) return false;
    if (state.queue.some((q) => q.agent === item.agent)) return false;
    if ([...state.inflight.values()].some((i) => i.agent === item.agent)) return false;
    /* The coordinator keeps one turn in reserve for the assembly, so being woken by every
       contribution cannot consume the turn that has to compile the deliverable. */
    const cap = auto.maxTurnsPerAgentPerRun - (item.agent === state.coordinator ? 1 : 0);
    if ((state.perAgent[item.agent] || 0) >= cap) {
      state.queueNoticed += 1;
      return false;
    }
    if (state.queue.length >= auto.maxQueue) {
      state.skipped.push({ agent: item.agent, reason: `scheduled-turn queue is full (${auto.maxQueue}); not scheduled`, at: new Date().toISOString() });
      return false;
    }
    /* Never schedule more work than the run is allowed to execute. */
    if (state.runTurns + state.queue.length + state.inflight.size >= auto.maxTurnsPerRun) return false;
    state.queue.push({ ...item, scheduledAt: new Date().toISOString() });
    return true;
  }

  /* A file that arrived is material for the assembly, whether its author sent it to the
     coordinator or straight to the operator (an operator assignment asks the worker to report to
     the operator). The same file republished is one contribution, not two required sections. */
  function noteContribution(state, m, carried, seq) {
    /* The coordinator's own deliverable is the assembly's output, not material for it. */
    if (m.sender === state.coordinator) return;
    const key = contributionKey({ type: m.type, content: m.content, artifacts: carried });
    if (key && state.contributions.some((c) => contributionKey(c) === key)) return;
    state.contributions.push({
      agent: m.sender,
      messageId: m.id,
      type: m.type,
      seq,
      content: m.content,
      artifacts: carried,
      at: m.at
    });
  }

  /* Read only the messages that are new to this run and turn them into scheduled turns. This is
     the whole "autonomy": the conversation is the work queue. */
  function scanNewMessages(state) {
    const { messages } = store.readMessages(state.conversation);
    const byId = new Map(messages.map((m) => [m.id, m]));
    for (const m of messages) {
      const seq = Number(m.seq) || 0;
      if (seq <= state.scanSeq) continue;
      state.scanSeq = Math.max(state.scanSeq, seq);

      /* An acknowledgement is not work. Scheduling it spent a turn on a line that only said the
         message had been seen (Genesis spent five of fifteen messages that way), so it neither
         schedules a turn nor becomes a contribution. */
      if (m.ackOf) continue;

      const senderIsAgent = isAgentParticipant(state, m.sender);
      const recipientIsAgent = isAgentParticipant(state, m.recipient);

      /* The operator stays a participant: anything it addresses to an agent wakes that agent. */
      if (m.sender === link.OPERATOR && recipientIsAgent && m.type !== 'APPROVAL_REQUEST') {
        schedule(state, {
          agent: m.recipient,
          reason: `operator ${String(m.type).toLowerCase()} #${seq}`,
          kind: m.type,
          from: link.OPERATOR,
          seq,
          content: m.content,
          phase: 'work'
        });
        continue;
      }
      if (!senderIsAgent) continue;

      if (!recipientIsAgent) {
        const carried = Array.isArray(m.artifacts) ? m.artifacts.map((a) => ({ id: a.id, name: a.name, bytes: a.bytes })) : [];
        /* A worker's section sent to the operator is material, not the assembled deliverable: only
           the coordinator's own message (or an explicit ARTIFACT) counts as one, so a failed
           assembly is still visible as a missing deliverable and can take its one retry. */
        const finalDeliverable = m.sender === state.coordinator || m.type === 'ARTIFACT';
        if (carried.length && finalDeliverable && (m.recipient === link.OPERATOR || m.recipient === link.SYSTEM)) {
          state.deliverables.push({
            agent: m.sender,
            messageId: m.id,
            type: m.type,
            artifacts: carried.map((a) => ({ id: a.id, name: a.name, bytes: a.bytes })),
            at: m.at
          });
        }
        if (carried.length) noteContribution(state, m, carried, seq);
        continue;
      }

      if (m.type === 'TASK' || m.type === 'QUESTION') {
        schedule(state, {
          agent: m.recipient,
          reason: `${String(m.type).toLowerCase()} #${seq} from ${m.sender}`,
          kind: m.type,
          from: m.sender,
          seq,
          content: m.content,
          phase: 'work'
        });
        continue;
      }

      if (m.type === 'RESULT' || m.type === 'ARTIFACT' || m.type === 'MESSAGE') {
        const parent = m.replyTo ? byId.get(m.replyTo) : null;
        const requester = parent ? parent.sender : null;
        const carried = Array.isArray(m.artifacts) ? m.artifacts.map((a) => ({ id: a.id, name: a.name, bytes: a.bytes })) : [];
        /* A completed contribution returns to the coordinator that will assemble the deliverable.
           A plain MESSAGE only counts when it carries a file; prose is not a contribution, but it
           still wakes the agent that asked, so a model that answered outside the envelope does not
           silently end the run. */
        if ((m.type !== 'MESSAGE' || carried.length) && (m.recipient === state.coordinator || carried.length)) {
          noteContribution(state, m, carried, seq);
        }
        /* ...and to the agent that asked, so it can judge the contribution it requested — except
           the coordinator. The coordinator is woken once, after every worker has finished, to
           assemble; waking it on each contribution spent its turns and its reasoning on protocol
           (the Genesis run used four coordinator turns and still produced no deliverable). */
        if (requester && isAgentParticipant(state, requester) && requester !== m.sender && requester !== state.coordinator) {
          schedule(state, {
            agent: requester,
            reason: `result #${seq} from ${m.sender}`,
            kind: 'RESULT',
            from: m.sender,
            seq,
            content: m.content,
            phase: 'work'
          });
        }
      }
    }
  }

  async function runAutoTurn(state, item, opts = {}) {
    const auto = state.config || autoCfg();
    const signal = opts.signal || state.controller.signal;
    const live = opts.live || null;
    const abandoned = () => Boolean(live && live.timedOut);
    const conv = store.getConversation(state.conversation);
    if (!conv || conv.state !== 'open') return;
    const agent = link.agentById(item.agent);
    if (!agent) return;

    const budget = link.budgetOf(conv);
    const per = budget.perAgent[item.agent] || { used: 0, max: 0 };
    if (budget.turns.used >= budget.turns.max) {
      state.status = 'budget-exhausted';
      state.note = `conversation turn budget exhausted (${budget.turns.used}/${budget.turns.max})`;
      state.queue.length = 0;
      return;
    }
    if (per.used >= per.max) {
      state.skipped.push({ agent: item.agent, reason: `agent turn budget exhausted (${per.used}/${per.max})`, at: new Date().toISOString() });
      return;
    }

    if (typeof probe === 'function') {
      let ready = { ok: false, error: 'probe unavailable' };
      try {
        ready = await probe({ agent });
      } catch (err) {
        ready = { ok: false, error: String(err && err.message) };
      }
      if (!ready.ok) {
        const reason = `endpoint not serving ${agent.model} at ${agent.endpoint}: ${ready.error}`;
        state.skipped.push({ agent: item.agent, reason, at: new Date().toISOString() });
        store.appendActivity({ kind: 'collab-skip', conversation: state.conversation, mode: 'auto', agent: item.agent, reason });
        return;
      }
    }
    if (state.stopRequested || state.pauseRequested) return;

    const peers = state.order
      .filter((id) => id !== agent.id)
      .map((id) => link.agentById(id))
      .filter(Boolean)
      .map((a) => ({ id: a.id, name: a.name, machine: a.machine || null }));

    let brief;
    if (item.phase === 'decompose') brief = decomposeBrief({ state, agent, peers, auto });
    else if (item.phase === 'assemble' || item.phase === 'assemble-retry') {
      const assemblyCapacity = assembleCapacity({ config, agent, contributions: state.contributions });
      brief = assembleBrief({
        state,
        agent,
        contributions: state.contributions,
        retry: item.phase === 'assemble-retry',
        capacity: assemblyCapacity,
        materials: contributionMaterials({ store, contributions: state.contributions, capacity: assemblyCapacity })
      });
    }
    else brief = taskBrief({ state, item, agent });

    /* Only the coordinator may delegate, and it delegates one hop: its own turn runs at depth 0,
       every other automatic turn runs at the depth limit, so a TASK it sends is refused. */
    const isCoordinator = agent.id === state.coordinator;
    const delegation = item.phase === 'decompose' && isCoordinator ? { allowed: true, maxTasks: auto.maxTasksPerCoordinatorTurn } : null;
    const taskDepth = isCoordinator ? 0 : auto.maxTaskDepth;

    const attempt = state.perAgent[item.agent] || 0;
    state.perAgent[item.agent] = attempt + 1;
    state.runTurns += 1;
    state.current = agent.id;
    store.appendActivity({
      kind: 'collab-turn-start',
      conversation: state.conversation,
      mode: 'auto',
      agent: agent.id,
      phase: item.phase,
      reason: item.reason,
      runTurns: state.runTurns,
      runTurnsBudget: auto.maxTurnsPerRun,
      turnsUsed: budget.turns.used,
      turnsBudget: budget.turns.max
    });

    try {
      const out = await runTurn({
        config,
        store,
        link,
        conversationId: state.conversation,
        agentId: agent.id,
        workDir,
        brief,
        delegation,
        taskDepth,
        allowAck: false,
        signal,
        onProgress: live ? (p) => { live.progress = { ...p, at: new Date().toISOString() }; } : null
      });
      /* The wall clock already gave up on this turn: its late answer must not mutate run state. */
      if (abandoned()) return;

      /* A gated call is never approved by the run: it is surfaced to the operator and the run
         continues without it. Nothing executable is ever executed automatically. */
      if (out.status === 'awaiting-approval') {
        const record = {
          agent: agent.id,
          approvalId: out.approval.id,
          subject: out.approval.subject,
          at: new Date().toISOString()
        };
        state.approvals.push(record);
        state.skipped.push({ agent: agent.id, reason: `operator approval required (${out.approval.id}); nothing was executed`, at: record.at });
        store.appendActivity({ kind: 'collab-approval-wait', conversation: state.conversation, mode: 'auto', agent: agent.id, approvalId: out.approval.id, subject: out.approval.subject });
        return;
      }

      const after = link.budgetOf(store.getConversation(state.conversation));
      state.turnsUsed = after.turns.used;
      state.turnsBudget = after.turns.max;
      state.completed.push({
        agent: agent.id,
        phase: item.phase,
        reason: item.reason,
        messages: (out.messages || []).map((m) => ({ id: m.id, type: m.type, to: m.recipient })),
        malformed: Boolean(out.turn && out.turn.malformed),
        at: new Date().toISOString()
      });
      if (out.turn && out.turn.malformed) {
        state.malformed.push({ agent: agent.id, reason: out.turn.malformedReason || 'reply was not the JSON envelope', at: new Date().toISOString() });
        /* One bounded second chance for a model whose prose broke the envelope. It is a normal turn
           of the same agent: same budget, same gate, same approvals. Never more than one. */
        /* A file the agent already wrote in the attempt that broke the envelope is published: the
           retry must not write it again (that would be an overwrite asking for approval) — it only
           has to say what it produced. */
        const alreadyWritten = (out.turn.tools || [])
          .flatMap((t) => (Array.isArray(t.artifacts) ? t.artifacts : []))
          .map((a) => a.name)
          .filter(Boolean);
        if (item.phase !== 'retry' && attempt === 0 && auto.maxRetriesPerAgentPerRun !== 0) {
          state.retryQueue.push({
            alreadyWritten,
            agent: agent.id,
            reason: `retry after a reply outside the envelope (${item.reason})`,
            kind: item.kind,
            from: item.from,
            seq: item.seq,
            content: item.content,
            /* An assembly retry keeps the assembly brief and says why it is being asked again; a
               worker retry gets the worker brief. Both are one bounded second chance. */
            phase: item.phase === 'assemble' ? 'assemble-retry' : 'retry'
          });
          state.retries.push({
            agent: agent.id,
            reason: `reply was not the JSON envelope on the first attempt (${item.reason})`,
            at: new Date().toISOString()
          });
          store.appendActivity({ kind: 'collab-retry', conversation: state.conversation, mode: 'auto', agent: agent.id, reason: item.reason });
        }
      }
      /* A worker that answers "wrote X" without a tool call has written nothing. That is not a
         contribution and must not reach the coordinator as one: it gets the same single retry, with
         the missing file named. Nothing executable is involved; this is only the report. */
      const wroteSomething = (out.turn && Array.isArray(out.turn.tools) ? out.turn.tools : []).some(
        (t) => Array.isArray(t.artifacts) && t.artifacts.length
      );
      const askedFor = String(item.content || '').match(/[A-Za-z0-9_.-]+\.(?:md|txt|json|csv|py|sh)\b/);
      const missingWrite = !wroteSomething && askedFor ? askedFor[0] : null;
      const malformedTurn = Boolean(out.turn && out.turn.malformed);
      /* A malformed reply already queued its one retry; it must not be queued twice. */
      if (missingWrite && !malformedTurn && !isCoordinator && item.phase !== 'retry' && attempt === 0 && auto.maxRetriesPerAgentPerRun !== 0) {
        state.retryQueue.push({
          missingWrite,
          agent: agent.id,
          reason: `retry after claiming ${missingWrite} without a tool call (${item.reason})`,
          kind: item.kind,
          from: item.from,
          seq: item.seq,
          content: item.content,
          phase: 'retry'
        });
        state.retries.push({
          agent: agent.id,
          reason: `claimed ${missingWrite} but made no tool call (${item.reason})`,
          at: new Date().toISOString()
        });
        store.appendActivity({
          kind: 'collab-claim-unverified',
          conversation: state.conversation,
          mode: 'auto',
          agent: agent.id,
          file: missingWrite,
          reason: item.reason
        });
      }
      store.appendActivity({
        kind: 'collab-turn',
        conversation: state.conversation,
        mode: 'auto',
        agent: agent.id,
        phase: item.phase,
        messages: (out.messages || []).map((m) => ({ id: m.id, type: m.type, to: m.recipient })),
        runTurns: state.runTurns,
        turnsUsed: state.turnsUsed,
        turnsBudget: state.turnsBudget
      });
      scanNewMessages(state);
    } catch (err) {
      if (abandoned()) return;
      const reason = String((err && err.message) || err).slice(0, 400);
      if (!state.stopRequested && !state.pauseRequested) {
        state.skipped.push({ agent: agent.id, reason, at: new Date().toISOString() });
        store.appendActivity({ kind: 'collab-turn-error', conversation: state.conversation, mode: 'auto', agent: agent.id, reason });
      }
    } finally {
      state.current = null;
    }
  }

  /**
   * Run one turn with its own deadline.
   *
   * A CPU-hosted 120B may legitimately need many minutes while a CUDA 4B answers in seconds, so the
   * deadline is a run setting (`maxTurnWallMs`) and the per-request deadline is per node
   * (`agent.requestTimeoutMs`). When the wall clock expires the turn is cancelled and recorded, and
   * the scheduler moves on: one slow machine never holds the rest of the fleet.
   */
  function launch(state, item) {
    const auto = state.config || autoCfg();
    state.launched = (state.launched || 0) + 1;
    const key = `${item.agent}:${state.launched}`;
    /* 0 means "no extra wall clock": the node's own request timeout (agent.requestTimeoutMs) is the
       bound, which is what a deliberately slow CPU node needs. Any positive value is a hard stop. */
    const wallMs = Number(auto.maxTurnWallMs) > 0 ? Math.max(250, Number(auto.maxTurnWallMs)) : 0;
    const ctl = new AbortController();
    const onStop = () => {
      try {
        ctl.abort();
      } catch (err) {
        /* best effort */
      }
    };
    state.controller.signal.addEventListener('abort', onStop, { once: true });

    const live = {
      agent: item.agent,
      reason: item.reason,
      phase: item.phase,
      startedAt: new Date().toISOString(),
      startedMs: Date.now(),
      progress: null,
      timedOut: false,
      promise: null
    };

    const wall = !wallMs
      ? new Promise(() => {})
      : new Promise((resolve) => {
      live.timer = setTimeout(() => {
        live.timedOut = true;
        onStop();
        state.skipped.push({
          agent: item.agent,
          reason: `turn exceeded the ${Math.round(wallMs / 1000)} s wall clock and was cancelled; the run continued without it`,
          at: new Date().toISOString()
        });
        store.appendActivity({ kind: 'collab-turn-timeout', conversation: state.conversation, mode: 'auto', agent: item.agent, wallMs });
        resolve({ timedOut: true });
      }, wallMs);
      });

    const turnPromise = runAutoTurn(state, item, { signal: ctl.signal, live }).catch((err) => {
      if (live.timedOut) return;
      state.skipped.push({ agent: item.agent, reason: String((err && err.message) || err).slice(0, 400), at: new Date().toISOString() });
    });

    /* `promise` settles on whichever happens first: the turn or its wall clock. */
    live.promise = Promise.race([turnPromise, wall]).finally(() => {
      if (live.timer) clearTimeout(live.timer);
      state.controller.signal.removeEventListener('abort', onStop);
      state.inflight.delete(key);
    });
    state.inflight.set(key, live);
    state.current = item.agent;
    return live.promise;
  }

  async function assemble(state) {
    const auto = state.config || autoCfg();
    if (state.stopRequested || state.pauseRequested) return;
    if (!state.contributions.length) {
      state.note = state.note || 'no contribution was received, so there was nothing to assemble';
      return;
    }
    if (state.assemblies >= auto.maxCoordinatorAssemblies) return;
    if (state.runTurns >= auto.maxTurnsPerRun) {
      state.note = `run budget of ${auto.maxTurnsPerRun} turns reached before assembly`;
      return;
    }
    const conv = store.getConversation(state.conversation);
    if (!conv || conv.state !== 'open') return;
    const budget = link.budgetOf(conv);
    const per = budget.perAgent[state.coordinator] || { used: 0, max: 0 };
    if (budget.turns.used >= budget.turns.max || per.used >= per.max) {
      state.note = `the coordinator has no turn left to assemble (${per.used}/${per.max})`;
      state.skipped.push({ agent: state.coordinator, reason: state.note, at: new Date().toISOString() });
      return;
    }
    state.assemblies += 1;
    state.phase = 'assemble';
    await launch(state, {
      agent: state.coordinator,
      reason: 'assemble the project deliverable',
      kind: 'ASSEMBLY',
      from: link.OPERATOR,
      seq: state.scanSeq,
      content: state.objective,
      phase: 'assemble'
    });
  }

  async function runAuto(state) {
    if (state.looping) return publicState(state);
    state.looping = true;
    const auto = state.config || autoCfg();
    const concurrency = Math.max(1, Math.min(3, Number(auto.concurrency) || 1));
    try {
      while (!state.stopRequested && !state.pauseRequested) {
        const conv = store.getConversation(state.conversation);
        if (!conv || conv.state !== 'open') {
          state.note = 'the room is no longer open';
          break;
        }
        if (state.runTurns >= auto.maxTurnsPerRun) {
          state.status = 'budget-exhausted';
          state.note = `run budget of ${auto.maxTurnsPerRun} turns reached`;
          state.queue.length = 0;
          break;
        }
        while (state.retryQueue.length) schedule(state, state.retryQueue.shift());
        scanNewMessages(state);

        while (
          !state.stopRequested &&
          !state.pauseRequested &&
          state.inflight.size < concurrency &&
          state.queue.length &&
          state.runTurns + state.inflight.size < auto.maxTurnsPerRun
        ) {
          const item = state.queue.shift();
          launch(state, item);
        }

        if (!state.inflight.size) break; /* nothing scheduled and nothing running: the work is done */
        await Promise.race([...state.inflight.values()].map((i) => i.promise));
      }

      /* Let anything still running finish before deciding the run is over. */
      if (state.inflight.size) {
        await Promise.allSettled([...state.inflight.values()].map((i) => i.promise));
      }

      if (!state.stopRequested && !state.pauseRequested) {
        while (state.retryQueue.length) schedule(state, state.retryQueue.shift());
        scanNewMessages(state);
        await assemble(state);
        if (state.inflight.size) await Promise.allSettled([...state.inflight.values()].map((i) => i.promise));
        /* The assembly turn can break the envelope like any other. The loop above has already
           ended, so the retry it queued would otherwise be dropped: run that one bounded retry
           here, with the assembly brief, and only while no deliverable exists. */
        if (!state.stopRequested && !state.pauseRequested && !state.deliverables.length && state.retryQueue.length) {
          const retry = state.retryQueue.shift();
          await launch(state, retry);
          if (state.inflight.size) await Promise.allSettled([...state.inflight.values()].map((i) => i.promise));
        }
        if (!state.deliverables.length && !state.note) {
          state.note = 'the coordinator produced no deliverable artifact';
        }
      }
    } finally {
      state.looping = false;
    }

    if (state.stopRequested) state.status = 'stopped';
    else if (state.pauseRequested) state.status = 'paused';
    else if (state.status === 'running') state.status = 'done';
    if (state.current) state.current = null;
    /* A pause is not an end: the room keeps its run authorization so resume can continue the
       same project, and only a terminal status closes it. */
    if (state.status !== 'paused') {
      state.endedAt = new Date().toISOString();
      finalise(state);
    }
    store.appendActivity({
      kind: 'collab-end',
      conversation: state.conversation,
      mode: 'auto',
      status: state.status,
      phase: state.phase,
      completed: state.completed.map((c) => c.agent),
      skipped: state.skipped,
      contributions: state.contributions.length,
      deliverables: state.deliverables.map((d) => d.artifacts.map((a) => a.id)).flat(),
      runTurns: state.runTurns,
      turnsUsed: state.turnsUsed,
      turnsBudget: state.turnsBudget,
      note: state.note
    });
    return publicState(state);
  }

  /* The peer-scheduled authorization exists only for the run that the operator started. */
  function finalise(state) {
    if (state.mode !== 'auto') return;
    const conv = store.getConversation(state.conversation);
    if (!conv || !conv.autoCollab || conv.autoCollab.closedAt) return;
    try {
      store.patchConversation(state.conversation, {
        autoCollab: { ...conv.autoCollab, closedAt: state.endedAt || new Date().toISOString(), status: state.status }
      });
    } catch (err) {
      /* the run's own record is authoritative; a failed close only means TASK stays open in this room */
    }
  }

  function pause(conversationId) {
    const state = runs.get(conversationId);
    if (!state || state.mode !== 'auto') return null;
    if (state.status !== 'running') return publicState(state);
    state.pauseRequested = true;
    store.appendActivity({ kind: 'collab-pause', conversation: conversationId, mode: 'auto', runTurns: state.runTurns });
    return publicState(state);
  }

  function resume(conversationId) {
    const state = runs.get(conversationId);
    if (!state || state.mode !== 'auto') return null;
    if (state.status !== 'paused') return publicState(state);
    state.pauseRequested = false;
    state.stopRequested = false;
    state.status = 'running';
    state.endedAt = null;
    store.appendActivity({ kind: 'collab-resume', conversation: conversationId, mode: 'auto', runTurns: state.runTurns });
    setImmediate(() => {
      runAuto(state).catch((err) => {
        state.status = 'error';
        state.error = String(err && err.message).slice(0, 400);
        state.endedAt = new Date().toISOString();
        finalise(state);
      });
    });
    return publicState(state);
  }

  function stop(conversationId) {
    const state = runs.get(conversationId);
    if (!state) return null;
    if (state.status !== 'running' && state.status !== 'paused') return publicState(state);
    state.stopRequested = true;
    try {
      state.controller.abort();
    } catch (err) {
      /* best effort */
    }
    if (state.mode === 'auto') {
      state.status = 'stopped';
      state.endedAt = new Date().toISOString();
      state.queue.length = 0;
      finalise(state);
    }
    store.appendActivity({ kind: 'collab-stop', conversation: conversationId, mode: state.mode });
    return publicState(state);
  }

  /* ------------------------------------------------- legacy ordered runs (intro/peer) */

  async function runAll(state) {
    const conv0 = store.getConversation(state.conversation);
    const participants = state.order
      .map((id) => link.agentById(id))
      .filter(Boolean)
      .map((a) => ({ id: a.id, name: a.name, machine: a.machine || null }));

    for (const agentId of state.order) {
      if (state.stopRequested) {
        state.status = 'stopped';
        break;
      }
      const agent = link.agentById(agentId);
      const conv = store.getConversation(state.conversation);
      if (!conv || conv.state !== 'open') {
        state.skipped.push({ agent: agentId, reason: 'conversation is no longer open' });
        break;
      }
      const budget = link.budgetOf(conv);
      const perAgent = budget.perAgent[agentId] || { used: 0, max: 0 };
      if (budget.turns.used >= budget.turns.max) {
        state.skipped.push({ agent: agentId, reason: `conversation turn budget exhausted (${budget.turns.used}/${budget.turns.max})` });
        state.status = 'budget-exhausted';
        break;
      }
      if (perAgent.used >= perAgent.max) {
        state.skipped.push({ agent: agentId, reason: `agent turn budget exhausted (${perAgent.used}/${perAgent.max})` });
        continue;
      }
      if (!agent) {
        state.skipped.push({ agent: agentId, reason: 'unknown agent' });
        continue;
      }

      /* A machine with no inference adapter is reported, never answered for. */
      if (!agent.adapter) {
        const reason = agent.unavailableReason || 'no inference endpoint registered';
        state.skipped.push({ agent: agentId, reason });
        store.appendActivity({
          kind: 'collab-skip',
          conversation: state.conversation,
          mode: state.mode,
          agent: agentId,
          reason
        });
        continue;
      }

      state.current = agentId;
      if (typeof probe === 'function') {
        let ready = { ok: false, error: 'probe unavailable' };
        try {
          ready = await probe({ agent });
        } catch (err) {
          ready = { ok: false, error: String(err && err.message) };
        }
        if (!ready.ok) {
          const reason = `endpoint not serving ${agent.model} at ${agent.endpoint}: ${ready.error}`;
          state.skipped.push({ agent: agentId, reason });
          store.appendActivity({
            kind: 'collab-skip',
            conversation: state.conversation,
            mode: state.mode,
            agent: agentId,
            reason
          });
          continue;
        }
      }

      const { messages } = store.readMessages(conv.id);
      const peers = participants.filter((p) => p.id !== agentId);
      const questions = messages.filter((m) => m.type === 'QUESTION');
      const brief =
        state.mode === 'intro'
          ? introBrief({ agent, peers })
          : peerBrief({ agent, peers, questions });

      store.appendActivity({
        kind: 'collab-turn-start',
        conversation: state.conversation,
        mode: state.mode,
        agent: agentId,
        turnsUsed: budget.turns.used,
        turnsBudget: budget.turns.max
      });

      try {
        const out = await runTurn({
          config,
          store,
          link,
          conversationId: conv.id,
          agentId,
          workDir,
          brief,
          signal: state.controller.signal
        });
        const after = link.budgetOf(store.getConversation(conv.id));
        state.turnsUsed = after.turns.used;
        state.turnsBudget = after.turns.max;
        state.completed.push({
          agent: agentId,
          messages: (out.messages || []).map((m) => ({ id: m.id, type: m.type, to: m.recipient })),
          malformed: Boolean(out.turn && out.turn.malformed),
          at: new Date().toISOString()
        });
        /* A reply outside the JSON envelope is surfaced as malformed, never smoothed over. */
        if (out.turn && out.turn.malformed) {
          state.malformed.push({
            agent: agentId,
            reason: out.turn.malformedReason || 'reply was not the JSON envelope',
            at: new Date().toISOString()
          });
        }
        store.appendActivity({
          kind: 'collab-turn',
          conversation: state.conversation,
          mode: state.mode,
          agent: agentId,
          messages: (out.messages || []).map((m) => ({ id: m.id, type: m.type, to: m.recipient })),
          turnsUsed: state.turnsUsed,
          turnsBudget: state.turnsBudget
        });
      } catch (err) {
        const reason = String((err && err.message) || err).slice(0, 400);
        if (state.stopRequested) {
          state.status = 'stopped';
          break;
        }
        state.skipped.push({ agent: agentId, reason });
        store.appendActivity({
          kind: 'collab-turn-error',
          conversation: state.conversation,
          mode: state.mode,
          agent: agentId,
          reason
        });
      }
      state.current = null;
      if (state.stopRequested) {
        state.status = 'stopped';
        break;
      }
    }

    if (state.status === 'running') state.status = 'done';
    if (state.current) state.current = null;
    state.endedAt = new Date().toISOString();
    store.appendActivity({
      kind: 'collab-end',
      conversation: state.conversation,
      mode: state.mode,
      status: state.status,
      completed: state.completed.map((c) => c.agent),
      skipped: state.skipped,
      turnsUsed: state.turnsUsed,
      turnsBudget: state.turnsBudget
    });
    return publicState(state);
  }

  return {
    MODES,
    start,
    stop,
    pause,
    resume,
    stateOf: (id) => publicState(stateOf(id)),
    isRunning: (id) => {
      const state = runs.get(id);
      return Boolean(state && (state.status === 'running' || state.status === 'paused'));
    },
    briefs: {
      introBrief,
      peerBrief,
      decomposeBrief,
      taskBrief,
      assembleBrief,
      assembleCapacity,
      assemblyStyleOf,
      contributionMaterials,
      distinctContributions
    }
  };
}

module.exports = { createCollab, MODES };
