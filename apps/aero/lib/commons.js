'use strict';

/* AI NATION COMMONS R0 — bounded multi-model conversation.
 *
 * A room is a shared conversation between the operator and real, separately served local models.
 * This module can only do two things with a model: read its catalog page (GET /v1/models) and ask it
 * for prose (POST /v1/chat/completions with no tools). It never imports tools.js, gate.js or
 * runner.js, so a persuasive message from one model cannot become a filesystem write or a command.
 *
 * Presence is probed, never inherited: a cached registry line saying RESIDENT is not evidence that
 * an endpoint is serving that model right now.
 */

const provider = require('./provider');
const { keyFor } = require('./keys');
const { cap, ctxBudget, createSlotQueue } = require('./infer');
const { createRoomStore } = require('./rooms');
const { readJson, writeJsonSync, nowIso, shortId } = require('./state');
const { CancelledError, ProviderError } = require('./errors');

const DEFAULT_PROFILES = {
  'desktop-qwen3.8-27b': {
    name: 'Atlas',
    role: 'Architect — pushes for the smallest mechanism that survives real hardware limits.'
  },
  /* R3b: Atlas is the DESKTOP identity; it keeps its name whichever Desktop model is actually served. */
  'desktop-inkling-2-mini-sq-10': {
    name: 'Atlas',
    role: 'Architect — pushes for the smallest mechanism that survives real hardware limits.'
  },
  'x1-qwen3-8b': {
    name: 'Vale',
    role: 'Skeptic — asks what evidence would change the conclusion.'
  },
  'mac-qwen3-4b-mlx': {
    name: 'Wren',
    role: 'Proposer — offers an alternative reading of the problem.'
  }
};

const TEAM = {
  system(name) {
    return [
      `You are ${name}, a participant in THE COMMONS — a shared conversation room on the AI NATION local fleet.`,
      `Machine: {host}. The model actually serving you is {model} ({wire}).`,
      'This is a conversation, not a task. You have no tools, no shell, no filesystem and no authority to act.',
      'Nothing you write can execute anything. Never claim an action was taken, a file was written or a command ran.',
      'You are {name} and nobody else. Address the operator and the other models by their names.',
      'Each turn add something new: agreement with a reason, a correction, a clarification, an alternative, or a concrete next step.',
      'Disagreement is welcome when you can justify it; never manufacture it.',
      'Write 2–5 sentences of plain prose. Do not prefix your name and do not repeat the transcript.',
      'If you truly have nothing useful to add, reply with exactly PASS.'
    ].join('\n');
  }
};

function clamp(n, lo, hi, fallback) {
  if (n == null || n === '') return fallback;
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(hi, Math.max(lo, Math.trunc(v)));
}

function loadProfiles(dataDir) {
  const file = require('node:path').join(dataDir, 'commons-participants.json');
  const cur = readJson(file, null);
  if (!cur || typeof cur !== 'object' || Array.isArray(cur)) {
    writeJsonSync(file, DEFAULT_PROFILES);
    return { ...DEFAULT_PROFILES };
  }
  return { ...DEFAULT_PROFILES, ...cur };
}

function resolveMentions(text, participants) {
  const names = new Map();
  for (const p of participants) {
    names.set(p.name.toLowerCase(), p);
    names.set(p.id.toLowerCase(), p);
    names.set(p.host.toLowerCase(), p);
  }
  const found = [];
  for (const m of String(text || '').matchAll(/@([A-Za-z0-9._-]+)/g)) {
    const p = names.get(m[1].toLowerCase());
    if (p && !found.includes(p)) found.push(p);
  }
  return found;
}

function createCommons({ config, dataDir, registry, notify = () => {}, chat = provider.chat, probe = provider.probeEndpoint }) {
  const cfg = config.commons || {};
  const limits = config.limits;
  const rooms = createRoomStore({ dataDir });
  const profiles = loadProfiles(dataDir);
  const slots = createSlotQueue();
  const runs = new Map();
  const promises = new Map();
  const presence = new Map();
  /* R3: operator include/exclude, independent of any engine. Persisted per app. */
  const exclFile = require('node:path').join(dataDir, 'commons-exclusions.json');
  const excluded = new Set(readJson(exclFile, []) || []);
  function setExcluded(id, on) {
    if (!catalog().some((d) => d.id === id)) return { ok: false, status: 404, error: 'Unknown participant.' };
    if (on) excluded.add(id); else excluded.delete(id);
    writeJsonSync(exclFile, [...excluded]);
    return { ok: true, id, excluded: excluded.has(id) };
  }
  let lastProbe = null;
  let probeInFlight = null;

  const MAX_ROUNDS = clamp(cfg.maxRounds, 1, 8, 4);
  const MAX_BUDGET = clamp(cfg.maxResponseBudget, 1, 24, 12);
  const MAX_RESPONSE_CHARS = clamp(cfg.maxResponseChars, 400, 8000, 2600);

  /* Commons R0.1 recovery (Freebuff, AERO-COMMONS-R0.1-RECOVERY, integrated into R3b).
     A room outlives the process; its execution does not. The active run lives only in this process,
     so a harness that is closed or crashes mid-discussion never reaches execute()'s finally block and
     the room would keep saying "discussing" while nothing owns it. Before the server accepts a
     request, every such room is settled against what actually happened: the reply that was in flight
     becomes a partial with an honest state, the attempt it already spent is counted, and nothing is
     resumed — no inference request is sent on boot. */
  function recoverAtBoot() {
    const report = [];
    for (const meta of rooms.listRooms()) {
      const read = rooms.readEvents(meta.id);
      const inFlight = read.events.filter(
        (e) => e.t === 'model' && (e.state === 'thinking' || e.state === 'streaming')
      );
      const stranded = meta.state === 'discussing' || (meta.state === 'paused' && inFlight.length > 0);
      if (!stranded) continue;

      for (const ev of inFlight) {
        rooms.putEvent(meta.id, {
          ...ev,
          state: 'interrupted',
          partial: true,
          note: 'The harness stopped while this reply was being generated. The partial text is kept; it was not completed, retried or resumed.'
        });
      }
      const attempts = read.events.filter((e) => e.t === 'model').length;
      const replies = read.events.filter((e) => e.t === 'model' && e.state === 'done').length;
      rooms.appendEvent(meta.id, {
        t: 'status',
        state: 'interrupted',
        note: [
          'The harness stopped during this discussion' +
            (inFlight.length ? ` with ${inFlight.length} reply in flight` : '') +
            '. Nothing was resumed on restart and no inference request was sent.',
          `${replies} completed repl${replies === 1 ? 'y' : 'ies'} and ${attempts} inference attempt${attempts === 1 ? '' : 's'} are kept.`,
          'Continue starts one more bounded round from this transcript.'
        ].join(' '),
        attempts,
        partials: inFlight.length
      });
      rooms.patchMeta(meta.id, {
        state: 'interrupted',
        attempts: Math.max(Number(meta.attempts) || 0, attempts)
      });
      report.push({ id: meta.id, from: meta.state, to: 'interrupted', attempts, partials: inFlight.length });
    }
    return report;
  }

  const recovered = recoverAtBoot();

  function catalog() {
    const snap = registry.snapshot();
    const defs = [];
    const seen = new Set();
    for (const m of snap.models || []) {
      /* A media engine is not a conversational LLM: it never becomes a participant. */
      if (m.kind !== 'chat') continue;
      const prof = profiles[m.id] || {};
      defs.push({
        id: m.id,
        name: prof.name || m.name,
        role: prof.role || '',
        host: m.host || '—',
        modelName: m.name,
        wire: m.wire || null,
        ctx: Number(m.ctx) || null,
        maxTokens: Number(m.maxTokens) || null,
        endpoint: m.endpoint || null,
        apiKeyEnv: m.apiKeyEnv || null, apiKeyFile: m.apiKeyFile || null,
        transport: m.transport || null, registryState: m.state, registryNote: m.stateNote || '',
        detail: m.detail || '',
        enabled: true
      });
      seen.add(m.id);
    }
    for (const e of cfg.standaloneEndpoints || []) {
      if (!e || !e.id) continue;
      const known = defs.find((d) => d.id === e.id);
      if (known) {
        /* A standalone endpoint enriches the model discovery already found on disk: the registry
           knows the weights, this entry is the address that serves them now. No second registry. */
        known.host = e.host || known.host;
        known.wire = e.wire || known.wire;
        known.endpoint = e.endpoint || known.endpoint;
        known.ctx = Number(e.ctx) || known.ctx;
        known.maxTokens = Number(e.maxTokens) || known.maxTokens;
        known.apiKeyEnv = e.apiKeyEnv || known.apiKeyEnv; known.apiKeyFile = e.apiKeyFile || known.apiKeyFile || null;
        known.detail = e.detail || known.detail;
        known.enabled = e.enabled !== false;
        continue;
      }
      if (seen.has(e.id)) continue;
      const prof = profiles[e.id] || {};
      defs.push({
        id: e.id,
        name: prof.name || e.name || e.id,
        role: prof.role || e.role || '',
        host: e.host || '—',
        modelName: e.name || e.wire || e.id,
        wire: e.wire || null,
        ctx: Number(e.ctx) || null,
        maxTokens: Number(e.maxTokens) || null,
        endpoint: e.endpoint || null,
        apiKeyEnv: e.apiKeyEnv || null, apiKeyFile: e.apiKeyFile || null,
        detail: e.detail || 'standalone endpoint',
        enabled: e.enabled !== false
      });
      seen.add(e.id);
    }
    return defs;
  }

  function displayAddr(endpoint) {
    return String(endpoint || '').replace(/^https?:\/\//, '').replace(/\/v1\/?$/, '');
  }

  async function probeAll({ maxAgeMs = 4000 } = {}) {
    if (probeInFlight) return probeInFlight;
    if (lastProbe && Date.now() - Date.parse(lastProbe.at) < maxAgeMs) return lastProbe;
    probeInFlight = (async () => {
      const defs = catalog();
      const endpoints = [...new Set(defs.filter((d) => d.endpoint && d.enabled && !d.transport).map((d) => d.endpoint))];
      const answers = await Promise.all(
        endpoints.map(async (endpoint) => {
          const def = defs.find((d) => d.endpoint === endpoint);
          const apiKey = keyFor(def);
          let res;
          try {
            res = await probe({ endpoint, apiKey, timeoutMs: clamp(cfg.probeTimeoutMs, 500, 15000, 3500) });
          } catch (err) {
            res = { ok: false, status: 0, error: err.message || String(err), models: [] };
          }
          return [endpoint, { ...res, keyPresent: !!apiKey }];
        })
      );
      const byEndpoint = new Map(answers);
      const at = nowIso();
      const results = [];
      for (const d of defs) {
        let state;
        let note;
        if (d.transport) {   /* R3b: Control Center transport: presence is the registry's CC/REINS observation, no direct probe */
          state = d.registryState === 'RESIDENT' ? 'reachable' : 'unavailable';
          note = d.registryNote || 'Reached through Control Center /api/tasks.';
        } else if (!d.endpoint) {
          state = 'configured';
          note = 'Configured, but no endpoint. Model files on disk are not an inference endpoint.';
        } else if (!d.enabled) {
          state = 'configured';
          note = 'Endpoint configured but disabled in config.json. It was not contacted.';
        } else {
          const p = byEndpoint.get(d.endpoint);
          if (!p) {
            state = 'configured';
            note = 'Endpoint configured, not probed in this pass.';
          } else if (!p.ok) {
            state = 'unavailable';
            note = p.authRequired
              ? `Endpoint requires ${d.apiKeyEnv || 'a bearer token'}${p.keyPresent ? ' and the configured key was rejected' : ' and it is not set'}. No inference request was sent.`
              : `Endpoint unreachable: ${p.error}. No inference request was sent.`;
          } else if (!d.wire || !p.models.includes(d.wire)) {
            state = 'unavailable';
            note = `Endpoint answered but does not serve ${d.wire || 'the configured model'}. Served: ${p.models.length ? p.models.join(', ') : '(none listed)'}. No inference request was sent.`;
          } else {
            state = 'reachable';
            note = `Authenticated catalog probe at ${displayAddr(d.endpoint)} listed ${d.wire}.`;
          }
        }
        presence.set(d.id, { state, note, at });
        results.push({ id: d.id, name: d.name, host: d.host, presence: state, note, at });
      }
      lastProbe = { at, results };
      return lastProbe;
    })();
    try {
      return await probeInFlight;
    } finally {
      probeInFlight = null;
    }
  }

  function participants() {
    return catalog().map((d) => {
      const p = presence.get(d.id) || { state: 'configured', note: 'Not probed yet.', at: null };
      return {
        id: d.id,
        name: d.name,
        role: d.role,
        host: d.host,
        modelId: d.id,
        modelName: d.modelName,
        wire: d.wire,
        ctx: d.ctx,
        maxTokens: d.maxTokens,
        detail: d.detail,
        endpoint: d.endpoint ? displayAddr(d.endpoint) : null,
        available: p.state === 'reachable' && !excluded.has(d.id),
        excluded: excluded.has(d.id),
        presence: p.state,
        presenceNote: p.note,
        probedAt: p.at
      };
    });
  }

  function roomPayload(id) {
    const meta = rooms.getMeta(id);
    if (!meta) return null;
    const run = runs.get(id);
    const read = rooms.readEvents(id);
    return {
      room: meta,
      events: read.events,
      integrity: { corrupt: read.corrupt, partial: read.partial },
      participants: participants().map((p) => ({
        ...p,
        participating: !!(run && run.active && run.participantIds.includes(p.id)),
        busy: !!(run && run.busy && run.busy.has(p.id))
      })),
      running: !!(run && run.active),
      presence: lastProbe ? { at: lastProbe.at, results: lastProbe.results } : null
    };
  }

  function listRooms() {
    return rooms.listRooms().map((meta) => {
      const read = rooms.readEvents(meta.id);
      const last = [...read.events].reverse().find((e) => e.text);
      return {
        ...meta,
        preview: last ? `${last.t === 'operator' ? 'Operator' : last.name || 'Model'}: ${String(last.text).replace(/\s+/g, ' ').slice(0, 96)}` : '',
        replies: read.events.filter((e) => e.t === 'model' && e.state === 'done').length
      };
    });
  }

  function pickReplyTarget(events, selfId, mentionedIds) {
    const done = events.filter((e) => e.t === 'model' && e.state === 'done' && e.participantId !== selfId);
    if (mentionedIds && mentionedIds.length) {
      const byMention = done.filter((e) => mentionedIds.includes(e.participantId));
      if (byMention.length) return byMention[byMention.length - 1];
    }
    return done.length ? done[done.length - 1] : null;
  }

  function buildPrompt({ def, events, replyTo, roster }) {
    const budget = Math.min(
      ctxBudget(limits, { ctx: def.ctx, maxTokens: def.maxTokens }, 1100, 2.8),
      clamp(cfg.maxTranscriptChars, 1200, 60000, 9000)
    );
    // R3d (t1608u): failed / interrupted turns stay in the transcript with their real status, so nobody is
    // led to answer a reply that does not exist. Only completed turns are shown as contributions.
    const entries = events.filter((e) => (e.t === 'operator' && e.text) || (e.t === 'model' && e.state === 'done' && e.text)
      || (e.t === 'model' && (e.state === 'failed' || e.state === 'interrupted')));
    const lastOpIdx = entries.map((e) => e.t === 'operator').lastIndexOf(true);
    const size = (from) => entries.slice(from).reduce((n, e) => n + Math.min(String(e.text).length, MAX_RESPONSE_CHARS) + 120, 0);
    let start = 0;
    while (start < entries.length - 1 && size(start) > budget && start !== lastOpIdx) start += 1;
    const kept = entries.slice(start);
    const lines = kept.map((e) => {
      if (e.t === 'operator') return `Operator: ${cap(e.text, MAX_RESPONSE_CHARS)}`;
      const tag = `${e.name} (${e.host} · ${e.modelName})${e.replyToName ? ` → replying to ${e.replyToName}` : ''}`;
      if (e.state === 'failed' || (e.state === 'interrupted' && !e.text)) return `${tag}: [NO REPLY — this turn failed; ${e.name} said nothing]`;
      if (e.state === 'interrupted') return `${tag} [INCOMPLETE — interrupted, not a finished reply]: ${cap(e.text, MAX_RESPONSE_CHARS)}`;
      return `${tag}: ${cap(e.text, MAX_RESPONSE_CHARS)}`;
    });
    const others = roster.filter((p) => p.id !== def.id).map((p) => `${p.name} (${p.host} · ${p.modelName})`);
    const system = [
      TEAM.system(def.name)
        .replace('{host}', def.host)
        .replace('{model}', def.modelName)
        .replace('{wire}', def.wire || 'unknown wire id')
        .replace('{name}', def.name),
      others.length ? `Other participants in this room: ${others.join(', ')}.` : 'You are the only participant selected for this round.'
    ].join('\n\n');
    const user = [
      'SHARED ROOM TRANSCRIPT' + (start > 0 ? ` (${start} older message${start === 1 ? '' : 's'} dropped to fit your context window)` : ''),
      '',
      lines.join('\n\n') || '(no messages yet)',
      '',
      `YOUR TURN — ${def.name} (${def.host} · ${def.modelName})`,
      replyTo
        ? `Reply to ${replyTo.name}'s last contribution above. Add something that was not said yet.`
        : "Respond to the operator's message above. Add something that was not said yet.",
      'Respond only to messages that actually appear above. A participant marked NO REPLY said nothing: you may say they did not respond, but never describe, quote or guess what they would have said — continue on your own.',
      'Write only your message.'
    ].join('\n');
    return { messages: [{ role: 'system', content: system }, { role: 'user', content: user }], dropped: start, budget };
  }

  function pauseGate(run) {
    if (!run.paused || run.cancelled) return Promise.resolve();
    return new Promise((resolve) => {
      run.resume = resolve;
    });
  }

  async function turn(run, def, round) {
    const roomId = run.roomId;
    const read = rooms.readEvents(roomId);
    const replyTo = pickReplyTarget(read.events, def.id, run.mentionedIds);
    const built = buildPrompt({ def, events: read.events, replyTo, roster: run.roster });
    const ev = {
      id: shortId('ev'),
      t: 'model',
      at: nowIso(),
      participantId: def.id,
      name: def.name,
      role: def.role,
      host: def.host,
      modelId: def.id,
      modelName: def.modelName,
      endpoint: def.endpoint ? displayAddr(def.endpoint) : null,
      wire: def.wire,
      ctx: def.ctx,
      round,
      attempt: run.attempts + 1,
      replyTo: replyTo ? replyTo.id : null,
      replyToName: replyTo ? replyTo.name : null,
      state: 'thinking',
      text: ''
    };
    rooms.appendEvent(roomId, ev);
    rooms.appendWire(roomId, def.id, {
      kind: 'prompt',
      at: nowIso(),
      round,
      attempt: run.attempts + 1,
      replyTo: ev.replyTo,
      replyToName: ev.replyToName,
      dropped: built.dropped,
      budgetChars: built.budget,
      messages: built.messages
    });
    notify(roomId);

    run.attempts += 1;
    const ctl = new AbortController();
    run.abort = ctl;
    let text = '';
    let thinking = '';
    let lastPut = 0;
    const flush = (force) => {
      const now = Date.now();
      if (!force && now - lastPut < 150) return;
      lastPut = now;
      rooms.putEvent(roomId, {
        ...ev,
        state: 'streaming',
        text: cap(text, MAX_RESPONSE_CHARS),
        thinking: thinking ? cap(thinking, 1500) : null
      });
      notify(roomId);
    };

    try {
      const res = await slots.run(def.endpoint, () =>
        chat({
          endpoint: def.endpoint,
          apiKey: keyFor(def),
          model: def.wire,
          transport: def.transport || null,
          messages: built.messages,
          tools: null,
          temperature: Number(cfg.temperature) || 0.45,
          maxTokens: def.maxTokens || limits.maxTokens,
          purpose: 'commons',
          ctx: def.ctx || null,
          timeoutMs: clamp(cfg.turnTimeoutMs, 5000, 600000, 120000),
          signal: ctl.signal,
          onDelta: ({ text: t, thinking: th }) => {
            text = t;
            thinking = th || '';
            flush(false);
          }
        })
      );
      text = res.text || text;
      thinking = res.thinking || thinking;

      if (run.cancelled) {
        rooms.putEvent(roomId, {
          ...ev,
          state: 'cancelled',
          text: cap(text, MAX_RESPONSE_CHARS),
          note: 'Stopped by the operator before this turn completed. The partial text is kept.'
        });
        return;
      }
      const trimmed = String(text || '').trim();
      if (!trimmed) {
        run.passes += 1;
        rooms.putEvent(roomId, {
          ...ev,
          state: 'passed',
          passed: true,
          note: `Returned no prose (finish_reason=${res.finishReason || 'none'}). Nothing was invented to fill the gap.`,
          servedModel: res.servedModel || null
        });
        return;
      }
      if (/^PASS\b[\s.!]*$/i.test(trimmed)) {
        run.passes += 1;
        rooms.putEvent(roomId, { ...ev, state: 'passed', passed: true, note: 'Passed — nothing useful to add.', servedModel: res.servedModel || null });
        return;
      }
      run.messages += 1;
      rooms.putEvent(roomId, {
        ...ev,
        state: 'done',
        text: cap(trimmed, MAX_RESPONSE_CHARS),
        chars: trimmed.length,
        thinking: thinking ? cap(thinking, 1500) : null,
        servedModel: res.servedModel || null,
        usage: res.usage || null,
        finishReason: res.finishReason || null,
        durationMs: res.durationMs || null,
        dropped: built.dropped
      });
    } catch (err) {
      if (run.cancelled || err instanceof CancelledError || err.name === 'CancelledError') {
        rooms.putEvent(roomId, {
          ...ev,
          state: 'cancelled',
          text: cap(text, MAX_RESPONSE_CHARS),
          note: 'Stopped by the operator. The in-flight request was aborted.'
        });
        return;
      }
      const status = err instanceof ProviderError && err.info ? err.info.status : null;
      if (status === 429 || status === 503) {
        run.failures += 1;
        run.busy.add(def.id);
        presence.set(def.id, {
          state: 'busy',
          note: `Endpoint answered HTTP ${status} while another generation was in flight. This turn was skipped, not retried.`,
          at: nowIso()
        });
        rooms.putEvent(roomId, { ...ev, state: 'busy', note: `${def.name} is busy (HTTP ${status}). The remaining participants continued.` });
        return;
      }
      run.failures += 1;
      if (!status) presence.set(def.id, { state: 'unavailable', note: `Inference failed: ${err.message}`, at: nowIso() });
      rooms.putEvent(roomId, {
        ...ev,
        state: 'failed',
        error: err.message || String(err),
        note: `${def.name} did not answer; the discussion continued without this turn.`
      });
    } finally {
      if (run.abort === ctl) run.abort = null;
      notify(roomId);
    }
  }

  async function execute(run) {
    const roomId = run.roomId;
    let stoppedByBudget = false;
    let roundsRun = 0;
    try {
      outer: for (let round = 1; round <= run.rounds; round += 1) {
        roundsRun = round;
        for (const def of run.roster) {
          if (run.cancelled) break outer;
          if (run.attempts >= run.budget) {
            stoppedByBudget = true;
            break outer;
          }
          await pauseGate(run);
          if (run.cancelled) break outer;
          if (excluded.has(def.id)) {   // R3: excluded mid-discussion: skipped, transcript kept, others continue
            rooms.appendEvent(roomId, { t: 'presence', participantId: def.id, name: def.name, host: def.host, state: 'excluded', note: 'Excluded by the operator. Its engine was not touched.', round });
            notify(roomId);
            continue;
          }
          const p = presence.get(def.id);
          if (!p || p.state !== 'reachable') {
            rooms.appendEvent(roomId, {
              t: 'presence',
              participantId: def.id,
              name: def.name,
              host: def.host,
              state: p ? p.state : 'configured',
              note: p ? p.note : 'Not reachable.',
              round
            });
            notify(roomId);
            continue;
          }
          await turn(run, def, round);
        }
      }
    } catch (err) {
      rooms.appendEvent(roomId, { t: 'status', state: 'failed', note: err.message || String(err) });
    } finally {
      run.active = false;
      runs.delete(roomId);
      promises.delete(roomId);
      if (!run.cancelled && !run.paused) {
        const note = `Discussion ended · round ${roundsRun || run.rounds}/${run.rounds} · ${run.messages} repl${run.messages === 1 ? 'y' : 'ies'} · ${run.passes} pass${run.passes === 1 ? '' : 'es'} · ${run.failures} failed · ${run.attempts}/${run.budget} inference attempts${stoppedByBudget ? ' (response budget reached)' : ''}`;
        rooms.appendEvent(roomId, {
          t: 'status',
          state: 'completed',
          note,
          attempts: run.attempts,
          budget: run.budget,
          rounds: roundsRun,
          continuesFrom: run.priorAttempts
        });
        rooms.patchMeta(roomId, { state: 'completed', attempts: run.priorAttempts + run.attempts, roundsRun });
      } else if (run.paused) {
        rooms.patchMeta(roomId, { state: 'paused', attempts: run.priorAttempts + run.attempts, roundsRun });
      }
      notify(roomId);
    }
  }

  async function launch(roomId, { text = null, participantIds = null, rounds = null, budget = null } = {}) {
    const meta = rooms.getMeta(roomId);
    if (!meta) return { ok: false, status: 404, error: 'Unknown room.' };
    if (runs.has(roomId)) return { ok: false, status: 409, error: 'A discussion is already running in this room.' };
    const clean = text == null ? null : String(text).trim();
    if (text != null && !clean) return { ok: false, status: 400, error: 'Empty message. Nothing was sent.' };

    await probeAll({ maxAgeMs: 0 });
    const all = participants();
    const mentioned = clean ? resolveMentions(clean, all) : [];

    let ids;
    if (Array.isArray(participantIds) && participantIds.length) {
      const known = new Set(all.map((p) => p.id));
      const unknown = participantIds.filter((id) => !known.has(id));
      if (unknown.length) return { ok: false, status: 400, error: `Unknown participant: ${unknown.join(', ')}` };
      ids = [...new Set(participantIds)];
    } else if (mentioned.length) {
      ids = mentioned.map((p) => p.id);
    } else {
      ids = all.filter((p) => p.presence === 'reachable').map((p) => p.id);
    }
    ids = ids.filter((id) => !excluded.has(id));   // R3: excluded participants receive no request

    if (!ids.length) {
      if (clean) rooms.appendEvent(roomId, { t: 'operator', text: clean, mentions: mentioned.map((p) => p.id) });
      const note = "No participant is reachable right now, so nothing was sent. Check the participant strip for each endpoint's probe result.";
      rooms.appendEvent(roomId, { t: 'status', state: 'unavailable', note });
      rooms.patchMeta(roomId, { state: 'idle' });
      notify(roomId);
      return { ok: false, status: 409, error: note };
    }

    const defs = catalog();
    const roster = ids.map((id) => defs.find((d) => d.id === id)).filter(Boolean);
    const roundsWanted = clamp(
      rounds == null ? meta.settings && meta.settings.rounds : rounds,
      1,
      MAX_ROUNDS,
      clamp(cfg.rounds, 1, MAX_ROUNDS, 2)
    );
    const budgetWanted = clamp(
      budget == null ? meta.settings && meta.settings.budget : budget,
      1,
      MAX_BUDGET,
      clamp(cfg.responseBudget, 1, MAX_BUDGET, 6)
    );

    if (clean) {
      rooms.appendEvent(roomId, {
        t: 'operator',
        text: clean,
        mentions: mentioned.map((p) => p.id),
        mentionedNames: mentioned.map((p) => p.name)
      });
      if (meta.title === 'The Commons' || !meta.title) rooms.patchMeta(roomId, { title: clean.replace(/\s+/g, ' ').slice(0, 64) });
    }

    const run = {
      roomId,
      participantIds: ids,
      roster,
      mentionedIds: mentioned.map((p) => p.id),
      rounds: roundsWanted,
      budget: budgetWanted,
      priorAttempts: Number(meta.attempts) || 0,
      attempts: 0,
      messages: 0,
      passes: 0,
      failures: 0,
      cancelled: false,
      paused: false,
      active: true,
      abort: null,
      resume: null,
      busy: new Set(),
      startedAt: nowIso()
    };
    runs.set(roomId, run);
    const metaPatch = { state: 'discussing', participantIds: ids, roundsRun: 0 };
    /* Continue must not rewrite the room's preferred settings; only a new operator message does. */
    if (clean) metaPatch.settings = { rounds: roundsWanted, budget: budgetWanted };
    rooms.patchMeta(roomId, metaPatch);
    notify(roomId);
    const finished = execute(run);
    promises.set(roomId, finished);
    return { ok: true, room: rooms.getMeta(roomId), run: { participants: ids, rounds: roundsWanted, budget: budgetWanted } };
  }

  const startDiscussion = (roomId, opts) => launch(roomId, opts || {});

  async function continueDiscussion(roomId) {
    const meta = rooms.getMeta(roomId);
    if (!meta) return { ok: false, status: 404, error: 'Unknown room.' };
    const run = runs.get(roomId);
    if (run) {
      if (!run.paused) return { ok: false, status: 409, error: 'The discussion is still running.' };
      run.paused = false;
      rooms.patchMeta(roomId, { state: 'discussing' });
      const resume = run.resume;
      run.resume = null;
      if (resume) resume();
      notify(roomId);
      return { ok: true, resumed: true };
    }
    return launch(roomId, { rounds: 1, budget: meta.settings && meta.settings.budget });
  }

  function stopDiscussion(roomId) {
    const meta = rooms.getMeta(roomId);
    if (!meta) return { ok: false, status: 404, error: 'Unknown room.' };
    const run = runs.get(roomId);
    if (!run || !run.active) return { ok: false, status: 409, error: 'No discussion is running in this room.' };
    run.cancelled = true;
    run.paused = false;
    try {
      if (run.abort) run.abort.abort();
    } catch (err) {
      /* already aborted */
    }
    const resume = run.resume;
    run.resume = null;
    if (resume) resume();
    rooms.appendEvent(roomId, {
      t: 'status',
      state: 'stopped',
      note: 'Stopped by the operator. The in-flight request was aborted and no further participant will be called.'
    });
    /* A stopped run still spent the attempt that was in flight; record it. */
    rooms.patchMeta(roomId, { state: 'stopped', attempts: (Number(meta.attempts) || 0) + run.attempts });
    notify(roomId);
    return { ok: true };
  }

  function pauseDiscussion(roomId) {
    const meta = rooms.getMeta(roomId);
    if (!meta) return { ok: false, status: 404, error: 'Unknown room.' };
    const run = runs.get(roomId);
    if (!run || !run.active) return { ok: false, status: 409, error: 'No discussion is running in this room.' };
    run.paused = true;
    rooms.appendEvent(roomId, {
      t: 'status',
      state: 'paused',
      note: 'Paused by the operator. The current turn finishes; no new turn starts until Continue.'
    });
    rooms.patchMeta(roomId, { state: 'paused' });
    notify(roomId);
    return { ok: true };
  }

  function wire(roomId, participantId) {
    if (!rooms.getMeta(roomId)) return null;
    return rooms.readWire(roomId, participantId);
  }

  function whenIdle(roomId) {
    return promises.get(roomId) || Promise.resolve();
  }

  function shutdown() {
    for (const run of runs.values()) {
      run.cancelled = true;
      try {
        if (run.abort) run.abort.abort();
      } catch (err) {
        /* ignore */
      }
      const resume = run.resume;
      run.resume = null;
      if (resume) resume();
    }
  }

  /* R3: which rooms are discussing, and with whom (for active-work protection). */
  function activeRuns() {
    return [...runs.values()].filter((r) => r.active).map((r) => ({ roomId: r.roomId, participantIds: [...r.participantIds], hosts: [...new Set(r.roster.map((d) => d.host))] }));
  }
  function markHostUnavailable(host, note) {
    for (const d of catalog()) if (d.host === host) presence.set(d.id, { state: 'unavailable', note, at: nowIso() });
  }
  return {
    setExcluded,
    activeRuns,
    markHostUnavailable,
    probeAll,
    participants,
    listRooms,
    createRoom: (opts) => {
      const meta = rooms.create(opts || {});
      notify(meta.id);
      return meta;
    },
    roomPayload,
    startDiscussion,
    continueDiscussion,
    pauseDiscussion,
    stopDiscussion,
    wire,
    whenIdle,
    shutdown,
    presenceMeta: () => lastProbe,
    store: rooms,
    recoverAtBoot,
    recovery: recovered,
    _catalog: catalog
  };
}

module.exports = { createCommons, resolveMentions, DEFAULT_PROFILES };
