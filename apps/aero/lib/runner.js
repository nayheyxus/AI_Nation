'use strict';

const { CancelledError, ProviderError, ToolError } = require('./errors');
const provider = require('./provider');
const { toolDef, execute, killTree, TOOL_DEFS } = require('./tools');
const gate = require('./gate');
const { nowIso, shortId } = require('./state');
const { cap, ctxBudget, trimHistory, createSlotQueue } = require('./infer');

const MAX_RESULT_CHARS = 7000;

function extractJsonAction(text) {
  if (!text) return null;
  const fences = [...String(text).matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (const fence of fences) {
    try {
      const v = JSON.parse(fence[1].trim());
      const name = v && (v.tool || v.action || v.name);
      if (typeof name === 'string' && name.trim()) {
        const args = v.args || v.arguments || v.input || {};
        return { name: name.trim(), args: args && typeof args === 'object' ? args : {} };
      }
    } catch (err) {
      /* try the next fence */
    }
  }
  return null;
}

function systemPrompt(agent, meta, model, toolMode) {
  const lines = [
    agent.instructions || '',
    '',
    `Runtime: AI NATION Agents harness. Node ${model.host}, model ${model.name} (${model.wire || 'unknown wire id'}). The operator sees every tool call you request and any authorization decision.`,
    'Workspace: the current directory "." is your assigned workspace. Every path you pass to a tool is relative to it. You cannot read or write outside it.',
    'Rules:',
    '- Use tools for anything that must actually happen. Never claim a file exists, a program ran or a check passed unless a tool result says so.',
    '- Keep steps small. Write, run, then verify the real output. If a tool fails, read the error and correct the cause; you may retry.',
    '- Do not ask the operator for permission in prose. Request the tool and the harness asks when authorization is required. A denial is real: do not pretend it succeeded.',
    '- Finish with a short factual summary and the paths of the files you produced.'
  ];
  if (toolMode === 'native') {
    lines.push('', 'Use the provided function tools. Do not write tool calls as text.');
  } else if (toolMode === 'json') {
    /* The fallback dialect has to name the real tools: a model asked to guess tool names invents them. */
    const catalogue = (agent.tools || [])
      .map((name) => {
        const def = TOOL_DEFS[name];
        if (!def) return null;
        const args = Object.keys((def.parameters && def.parameters.properties) || {}).join(', ');
        return `- ${name}(${args}): ${String(def.description || '').split('. ')[0]}`;
      })
      .filter(Boolean)
      .join('\n');
    lines.push(
      '',
      'Tools available here:',
      catalogue || '(none)',
      '',
      'Tool protocol for this model: to act, answer with exactly one fenced block of the form',
      '```json',
      '{"tool":"fs.write","args":{"path":"example.txt","content":"..."}}',
      '```',
      'You will then receive a TOOL RESULT message. Continue after it. When the task is finished, answer with prose and no json block.'
    );
  } else {
    lines.push('', 'This agent profile has no tools. Answer from the conversation only.');
  }
  return lines.join('\n');
}

function createRunner({ config, sessions, registry, agents, notify }) {
  const limits = config.limits;
  const runs = new Map();
  const slots = createSlotQueue();
  const providerSlot = (key, fn) => slots.run(key, fn);

  const modelFor = (meta) => (meta && meta.modelId ? registry.snapshot().models.find((m) => m.id === meta.modelId) : null);
  const agentFor = (meta) => (meta && meta.agentId ? agents.get(meta.agentId) : null);
  const isRunnable = (model) => !!model && model.state === 'RESIDENT' && model.kind === 'chat';

  function appendArtifact(sessionId, art) {
    sessions.appendEvent(sessionId, {
      t: 'artifact',
      at: nowIso(),
      path: `workspace/${art.path}`,
      bytes: art.bytes,
      sha: art.sha,
      kind: art.kind,
      content: art.preview != null ? art.preview : '(preview unavailable)',
      binary: !!art.binary
    });
  }

  function toolResultText(name, res) {
    const parts = [`exit ${res.exit == null ? 'null' : res.exit}`];
    if (res.output) parts.push(`stdout:\n${cap(res.output, 6000)}`);
    if (res.error) parts.push(`stderr:\n${cap(res.error, 4000)}`);
    if (res.artifacts && res.artifacts.length) {
      parts.push(`files written or changed: ${res.artifacts.map((a) => `${a.path} (${a.bytes} bytes)`).join(', ')}`);
    }
    return `${name} ${parts.join('\n')}`;
  }

  async function runTool(run, meta, agent, model, call, dialect) {
    const sessionId = run.sessionId;
    const args = call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? call.args : null;
    const ev = {
      id: shortId('ev'),
      t: 'tool',
      at: nowIso(),
      tool: call.name,
      args: args || {},
      dialect,
      state: 'pending',
      toolCallId: call.id,
      modelId: model.id,
      servedModel: run.lastServedModel || null
    };
    sessions.appendEvent(sessionId, ev);
    notify(sessionId);

    const denied = (reason) => {
      sessions.putEvent(sessionId, { ...ev, state: 'denied', error: reason, durationMs: 0, decidedAt: nowIso() });
      notify(sessionId);
      return `DENIED: ${reason} The action was not executed, and you must not claim otherwise.`;
    };

    if (!args) {
      return denied(`the arguments for ${call.name} were not valid JSON (${cap(call.argsRaw || '', 200)}).`);
    }

    const decision = gate.decide({ agent, session: meta, tool: call.name, args });
    if (decision.action === 'deny') return denied(decision.reason);

    let authorizedAt = null;
    let authorizedBy = decision.authorizedBy || null;
    if (decision.action === 'ask') {
      sessions.putEvent(sessionId, { ...ev, state: 'awaiting' });
      notify(sessionId);
      const answer = await new Promise((resolve) => {
        run.awaiting.set(ev.id, resolve);
      });
      run.awaiting.delete(ev.id);
      if (run.cancelled) {
        sessions.putEvent(sessionId, { ...ev, state: 'cancelled', error: 'Cancelled by Stop before execution.' });
        throw new CancelledError();
      }
      if (!answer || !answer.approved) return denied('Denied by the operator.');
      authorizedAt = nowIso();
      authorizedBy = 'operator · approved once';
    }

    sessions.putEvent(sessionId, { ...ev, state: 'running', authorizedAt, authorizedBy });
    notify(sessionId);
    const t0 = Date.now();

    try {
      const res = await execute(call.name, args, {
        workspace: sessions.workspace(sessionId),
        limits,
        config,
        signal: run.toolAbort.signal,
        onSpawn: (child) => {
          run.children.add(child);
          child.on('close', () => run.children.delete(child));
        }
      });
      const durationMs = res.durationMs != null ? res.durationMs : Date.now() - t0;
      sessions.putEvent(sessionId, {
        ...ev,
        state: 'ok',
        exit: res.exit == null ? 0 : res.exit,
        durationMs,
        output: cap(res.output || '', limits.maxToolOutputBytes),
        error: res.error ? cap(res.error, limits.maxToolOutputBytes) : null,
        pid: res.pid || null,
        command: res.command || null,
        interpreter: res.interpreter || null,
        script: res.script || null,
        authorizedAt,
        authorizedBy
      });
      for (const art of res.artifacts || []) appendArtifact(sessionId, art);
      notify(sessionId);
      return toolResultText(call.name, res);
    } catch (err) {
      if (err instanceof CancelledError) {
        sessions.putEvent(sessionId, { ...ev, state: 'cancelled', error: 'Cancelled by Stop; the harness-owned process tree was killed.' });
        notify(sessionId);
        throw err;
      }
      const msg = err.message || String(err);
      sessions.putEvent(sessionId, {
        ...ev,
        state: 'failed',
        exit: err instanceof ToolError && err.info && err.info.pid ? null : 1,
        durationMs: Date.now() - t0,
        error: msg,
        pid: (err.info && err.info.pid) || null,
        authorizedAt,
        authorizedBy
      });
      notify(sessionId);
      return `TOOL FAILED (${call.name}): ${msg}`;
    }
  }

  async function inferenceTurn(run, sessionId, agent, model, messages, tools) {
    let ev = null;
    let text = '';
    let thinking = '';
    let thinkingStart = null;
    let lastPut = 0;
    const ctl = new AbortController();
    run.abort = ctl;

    const ensure = () => {
      if (ev) return;
      ev = {
        id: shortId('ev'),
        t: 'assistant',
        at: nowIso(),
        text: '',
        streaming: true,
        modelId: model.id,
        agentId: agent.id
      };
      sessions.appendEvent(sessionId, ev);
    };
    const flush = (force) => {
      if (!ev) return;
      const now = Date.now();
      if (!force && now - lastPut < 120) return;
      lastPut = now;
      sessions.putEvent(sessionId, {
        ...ev,
        text,
        thinking: thinking || null,
        thinkingLive: !!thinking,
        thinkMs: thinkingStart ? now - thinkingStart : null,
        streaming: true
      });
      notify(sessionId);
    };

    const res = await providerSlot(model.endpoint, () =>
      provider.chat({
        endpoint: model.endpoint,
        apiKey: require('./keys').keyFor(model),
        model: model.wire,
        transport: model.transport || null,
        messages,
        tools,
        temperature: limits.temperature,
        maxTokens: model.maxTokens || limits.maxTokens,
        timeoutMs: limits.inferenceTimeoutMs,
        signal: ctl.signal,
        onDelta: ({ text: t, thinking: th }) => {
          text = t;
          thinking = th || '';
          if (th && !thinkingStart) thinkingStart = Date.now();
          ensure();
          flush(false);
        }
      })
    );

    text = res.text || text;
    thinking = res.thinking || thinking;
    run.lastServedModel = res.servedModel || null;
    if (!ev && (text || thinking)) ensure();
    if (ev) {
      sessions.putEvent(sessionId, {
        ...ev,
        text,
        thinking: thinking || null,
        thinkingLive: false,
        thinkMs: thinkingStart ? Date.now() - thinkingStart : null,
        streaming: false,
        toolCalls: res.toolCalls.length
          ? res.toolCalls.map((c) => ({ id: c.id, name: c.name, argsRaw: c.argsRaw }))
          : undefined,
        finishReason: res.finishReason,
        servedModel: res.servedModel,
        durationMs: res.durationMs
      });
    }
    notify(sessionId);
    return res;
  }

  function finish(sessionId, turn, model) {
    const text = (turn.text || '').trim();
    if (!text) {
      if (turn.finishReason === 'length') {
        throw new ToolError('The model hit the token limit without an answer (finish_reason=length). Nothing was fabricated; raise limits.maxTokens or retry.');
      }
      throw new ToolError(`The model returned no assistant text (finish_reason=${turn.finishReason || 'none'}).`);
    }
    sessions.appendWire(sessionId, { role: 'assistant', content: turn.text });
    const tools = sessions.readEvents(sessionId).events.filter((e) => e.t === 'tool');
    sessions.appendEvent(sessionId, {
      t: 'status',
      state: 'completed',
      note: `Task complete · ${tools.length} tool call${tools.length === 1 ? '' : 's'} · ${model.name} @ ${model.host}`
    });
    sessions.patchMeta(sessionId, { state: 'completed' });
  }

  function describeError(err) {
    if (!(err instanceof ProviderError)) return err.message || String(err);
    const info = err.info || {};
    const bits = [err.message];
    if (info.endpoint) bits.push(`endpoint ${info.endpoint}`);
    if (info.model) bits.push(`model ${info.model}`);
    if (info.status) bits.push(`HTTP ${info.status}`);
    if (info.body) bits.push(info.body);
    return bits.join(' · ');
  }

  function failRun(run, sessionId, err) {
    const { events } = sessions.readEvents(sessionId);
    for (const ev of events) {
      if (ev.t === 'tool' && ['pending', 'running', 'awaiting'].includes(ev.state)) {
        sessions.putEvent(sessionId, { ...ev, state: 'cancelled', error: 'The task ended before this step finished.' });
      }
      if (ev.t === 'assistant' && (ev.streaming || ev.thinkingLive)) {
        sessions.putEvent(sessionId, { ...ev, streaming: false, thinkingLive: false, partial: true });
      }
    }
    if (err instanceof CancelledError || err.name === 'CancelledError') {
      sessions.appendEvent(sessionId, {
        t: 'status',
        state: 'stopped',
        note: 'Stopped by operator. In-flight steps were cancelled, any harness-owned process tree was killed, and the partial transcript was kept.'
      });
      sessions.patchMeta(sessionId, { state: 'stopped' });
    } else {
      sessions.appendEvent(sessionId, { t: 'status', state: 'failed', note: describeError(err) });
      sessions.patchMeta(sessionId, { state: 'failed' });
    }
  }

  async function executeRun(run, meta, agent, model) {
    const sessionId = run.sessionId;
    try {
      let toolMode = 'none';
      if (agent.tools && agent.tools.length) {
        const verdict = await registry.verifyTools(model.id, agent.tools.map(toolDef).filter(Boolean));
        toolMode = verdict === 'verified' ? 'native' : 'json';
        if (verdict !== 'verified') {
          sessions.appendEvent(sessionId, {
            t: 'status',
            state: 'note',
            note:
              verdict === 'unsupported'
                ? `The provider returned no native tool_calls in the capability probe. ${model.name} is using validated structured-JSON actions; every call is labelled with its dialect.`
                : `Native tool-call support could not be verified for ${model.name}. Using validated structured-JSON actions; every call is labelled with its dialect.`
          });
          notify(sessionId);
        }
      }

      let nativeTools = toolMode === 'native' ? agent.tools.map(toolDef).filter(Boolean) : null;
      let trimNoted = false;
      let dialectFellBack = false;

      for (;;) {
        if (run.cancelled) throw new CancelledError();
        run.step += 1;
        if (run.step > limits.maxSteps) {
          throw new ToolError(`Task-step limit reached (${limits.maxSteps}). The model was still acting; nothing further was executed.`);
        }

        const wire = sessions.readWire(sessionId);
        if (wire.corrupt > 0) {
          sessions.appendEvent(sessionId, { t: 'status', state: 'note', note: `${wire.corrupt} unreadable line(s) in wire.jsonl were skipped.` });
        }
        const trimmed = trimHistory(wire.messages, ctxBudget(limits, model));
        if (trimmed.trimmed && !trimNoted) {
          trimNoted = true;
          sessions.appendEvent(sessionId, { t: 'status', state: 'note', note: 'Older turns were dropped from the prompt to fit the model context window.' });
        }
        const messages = [{ role: 'system', content: systemPrompt(agent, meta, model, toolMode) }, ...trimmed.messages];
        if (messages[messages.length - 1].role !== 'user') messages.push({ role: 'user', content: '(continue)' });

        const turn = await inferenceTurn(run, sessionId, agent, model, messages, nativeTools);

        if (toolMode === 'json') {
          const action = extractJsonAction(turn.text);
          if (!action) {
            finish(sessionId, turn, model);
            return;
          }
          const call = { id: `json_${run.step}`, name: action.name, args: action.args, argsRaw: JSON.stringify(action.args) };
          const resultText = await runTool(run, meta, agent, model, call, 'JSON actions (fallback)');
          sessions.appendWireMany(sessionId, [
            { role: 'assistant', content: turn.text },
            { role: 'user', content: `TOOL RESULT (${call.id}): ${resultText}` }
          ]);
          continue;
        }

        if (!turn.toolCalls.length) {
          /* Some providers claim finish_reason=tool_calls (or a bare stop) and return an empty message
             while tools are offered. That is a broken native tool turn, not an answer, so use the
             validated structured-JSON dialect for the rest of this run and say so on the record. */
          if (!dialectFellBack && !String(turn.text || '').trim()) {
            dialectFellBack = true;
            toolMode = 'json';
            nativeTools = null;
            sessions.appendEvent(sessionId, {
              t: 'status',
              state: 'note',
              note: `${model.name} returned an empty native tool turn (finish_reason=${turn.finishReason || 'none'}). Switching to the validated structured-JSON dialect for the rest of this task; every call is labelled with its dialect.`
            });
            notify(sessionId);
            continue;
          }
          finish(sessionId, turn, model);
          return;
        }

        const turnWire = [
          {
            role: 'assistant',
            content: turn.text || null,
            tool_calls: turn.toolCalls.map((c) => ({
              id: c.id,
              type: 'function',
              function: { name: c.name, arguments: c.argsRaw || '{}' }
            }))
          }
        ];
        for (const call of turn.toolCalls) {
          turnWire.push({
            role: 'tool',
            tool_call_id: call.id,
            name: call.name,
            content: await runTool(run, meta, agent, model, call, 'native tools')
          });
        }
        sessions.appendWireMany(sessionId, turnWire);
      }
    } catch (err) {
      failRun(run, sessionId, err);
    } finally {
      runs.delete(sessionId);
      sessions.touch(sessionId);
      notify(sessionId);
    }
  }

  function startTask(sessionId, text) {
    const meta = sessions.getMeta(sessionId);
    if (!meta) return { ok: false, status: 404, error: 'Unknown session.' };
    if (runs.has(sessionId)) return { ok: false, status: 409, error: 'A task is already running in this session.' };
    if (meta.kind !== 'chat') return { ok: false, status: 400, error: 'Media sessions have no chat runner in R1.' };
    const agent = agentFor(meta);
    if (!agent) return { ok: false, status: 400, error: 'This session has no agent profile.' };
    const model = modelFor(meta);
    if (!isRunnable(model)) {
      const note = !model
        ? 'No model is bound to this session. Nothing was sent.'
        : `${model.name} @ ${model.host} is ${model.state}. Nothing was sent. ${model.stateNote || ''}`;
      sessions.appendEvent(sessionId, { t: 'status', state: 'unavailable', note });
      sessions.patchMeta(sessionId, { state: 'unavailable' });
      notify(sessionId);
      return { ok: false, status: 409, error: note };
    }
    /* R3: a conversation-only endpoint (e.g. the externally managed Dell) is not qualified for tools. */
    if (model.chatOnly && agent.tools && agent.tools.length) {
      const note = `${model.name} @ ${model.host} is enrolled for conversation only. ${agent.name || agent.id} uses tools, and tool use has not been independently qualified on this endpoint. Use the Operator chat, or a qualified model. Nothing was sent.`;
      sessions.appendEvent(sessionId, { t: 'status', state: 'unavailable', note });
      notify(sessionId);
      return { ok: false, status: 409, error: note };
    }
    const clean = String(text || '').trim();
    if (!clean) return { ok: false, status: 400, error: 'Empty task.' };

    sessions.appendEvent(sessionId, { t: 'user', text: clean });
    sessions.appendWire(sessionId, { role: 'user', content: clean });
    sessions.patchMeta(sessionId, {
      state: 'running',
      ...(meta.title === 'New task' ? { title: clean.replace(/\s+/g, ' ').slice(0, 64) } : {})
    });

    const run = {
      sessionId,
      cancelled: false,
      abort: null,
      toolAbort: new AbortController(),
      children: new Set(),
      awaiting: new Map(),
      startedAt: nowIso(),
      step: 0,
      lastServedModel: null
    };
    runs.set(sessionId, run);
    notify(sessionId);
    executeRun(run, meta, agent, model);
    return { ok: true, run: { sessionId, startedAt: run.startedAt } };
  }

  function stopTask(sessionId) {
    const run = runs.get(sessionId);
    if (!run) return { ok: false, status: 409, error: 'No task is running in this session.' };
    run.cancelled = true;
    try {
      if (run.abort) run.abort.abort();
    } catch (err) {
      /* already aborted */
    }
    try {
      run.toolAbort.abort();
    } catch (err) {
      /* already aborted */
    }
    for (const resolve of run.awaiting.values()) resolve({ approved: false, cancelled: true });
    run.awaiting.clear();
    for (const child of run.children) killTree(child);
    notify(sessionId);
    return { ok: true };
  }

  function authorize(sessionId, eventId, approve) {
    const run = runs.get(sessionId);
    const resolve = run && run.awaiting.get(eventId);
    if (!resolve) return { ok: false, status: 409, error: 'No live step is awaiting authorization for this event.' };
    run.awaiting.delete(eventId);
    resolve({ approved: !!approve });
    notify(sessionId);
    return { ok: true };
  }

  function running() {
    return [...runs.values()].map((r) => ({
      sessionId: r.sessionId,
      awaiting: [...r.awaiting.keys()],
      startedAt: r.startedAt,
      step: r.step
    }));
  }

  function shutdown() {
    for (const run of runs.values()) {
      run.cancelled = true;
      try {
        if (run.abort) run.abort.abort();
      } catch (err) {
        /* ignore */
      }
      try {
        run.toolAbort.abort();
      } catch (err) {
        /* ignore */
      }
      for (const child of run.children) killTree(child);
    }
  }

  return { startTask, stopTask, authorize, running, isRunning: (id) => runs.has(id), shutdown };
}

module.exports = { createRunner, trimHistory, extractJsonAction, systemPrompt };
