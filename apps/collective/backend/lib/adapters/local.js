'use strict';

/**
 * Local agent adapter: an AI NATION model on an OpenAI-compatible endpoint.
 *
 * R1 runs one instance of this adapter per physical machine: the endpoint, the
 * wire model id and the API-key env var name are agent configuration, not code.
 * Nothing here starts, loads, unloads or substitutes a model.
 */

const fs = require('node:fs');
const provider = require('../provider');
const discovery = require('../discovery');

/**
 * The bearer for an endpoint comes from a reference, never from the roster file: an env var name
 * or a credential file path. The value is read at call time, used in the request header only, and
 * never logged, stored in a message or echoed in an API response.
 */
function credentialFor(agent) {
  if (agent.apiKeyFile) {
    try {
      const key = fs.readFileSync(agent.apiKeyFile, 'utf8').trim();
      if (key) return { key };
      return { error: `${agent.id}: credential file is empty (${agent.apiKeyFile})` };
    } catch (err) {
      return { error: `${agent.id}: credential file cannot be read (${agent.apiKeyFile}): ${err.code || 'error'}` };
    }
  }
  if (agent.apiKeyEnv) {
    const key = process.env[agent.apiKeyEnv];
    if (key) return { key };
    return { error: `${agent.apiKeyEnv} is not set for ${agent.id}` };
  }
  return { key: null };
}

function unavailable(agent) {
  const reason = agent.unavailableReason || 'no inference endpoint is registered';
  const err = new Error(`${agent.name} (${agent.machine || 'unknown machine'}) cannot take a turn: ${reason}`);
  err.status = 503;
  return err;
}

async function probe({ agent, config = null, timeoutMs = 4000 }) {
  if (!agent.endpoint || !agent.model) {
    return { ok: false, models: [], error: agent.unavailableReason || 'no inference endpoint is registered', ctx: null, configuredCtx: Number(agent.contextLimit) || null, ctxShort: false };
  }
  const cred = credentialFor(agent);
  if (cred.error) {
    return { ok: false, models: [], error: cred.error, ctx: null, configuredCtx: Number(agent.contextLimit) || null, ctxShort: false };
  }

  /* Ascension profiles: the row's wire id is a default, not the truth. Ask the engine which model it
     is actually serving, resolve that against the authorized catalog, and adopt the wire id and
     context it reports. An unidentified profile is a failed readiness check, never a reason to guess. */
  const found = await discovery.refresh({ config, agent, apiKey: cred.key, force: true, timeoutMs });
  if (found.enabled) {
    if (!found.ok) {
      return {
        ok: false,
        models: found.models || [],
        error: found.error,
        wire: found.wire || null,
        profileId: null,
        ctx: null,
        configuredCtx: Number(agent.contextLimit) || null,
        ctxShort: false,
        discovery: found
      };
    }
    const ctx = Number(found.context) || null;
    const configuredCtx = Number(agent.contextLimit) || null;
    return {
      ok: true,
      models: found.models && found.models.length ? found.models : [found.wire],
      error: null,
      wire: found.wire,
      profileId: found.profile.profileId,
      ctx,
      configuredCtx,
      ctxShort: Boolean(configuredCtx && ctx && ctx < configuredCtx),
      discovery: found
    };
  }

  const res = await provider.probeEndpoint({ endpoint: agent.endpoint, apiKey: cred.key, timeoutMs });
  /* The endpoint's own n_ctx is evidence about the shared context budget; if it is smaller than the
     roster claims, say so instead of assuming the roster is right. */
  const configuredCtx = Number(agent.contextLimit) || null;
  const ctx = res.ctx || null;
  return {
    ok: res.ok && res.models.includes(agent.model),
    models: res.models,
    error: res.ok ? (res.models.includes(agent.model) ? null : `serves ${res.models.join(', ') || 'nothing'}`) : res.error,
    ctx,
    configuredCtx,
    ctxShort: Boolean(configuredCtx && ctx && ctx < configuredCtx)
  };
}

async function run({ agent, config, prompt, signal, tools: toolDefs = null, extraMessages = [], onProgress = null }) {
  if (!agent.endpoint || !agent.model) throw unavailable(agent);
  const cred = credentialFor(agent);
  if (cred.error) {
    const err = new Error(cred.error);
    err.status = 503;
    throw err;
  }
  const apiKey = cred.key;
  /* The serving assignment can have changed since the roster was read. Send the request to the model
     the engine is actually serving; if that cannot be identified, send nothing. */
  const found = await discovery.refresh({ config, agent, apiKey });
  if (found.enabled && !found.ok) {
    const err = new Error(`${agent.name} (${agent.machine || 'unknown machine'}) cannot take a turn: ${found.error}`);
    err.status = 503;
    throw err;
  }
  const cfg = (config.adapters && config.adapters['local-openai']) || {};
  const started = Date.now();
  /* Per-node request timeout: a CPU 120B and a CUDA 4B do not deserve the same deadline. */
  const timeoutMs = Number(agent.requestTimeoutMs) || Number(cfg.timeoutMs) || 150000;
  /* The provider already streams. When someone is watching, the arriving text is progress; when
     nobody is, the request stays one response and nothing about the answer changes. */
  const watching = typeof onProgress === 'function';
  let lastEmit = 0;
  const onDelta = watching
    ? ({ text, thinking }) => {
        const now = Date.now();
        if (now - lastEmit < 900) return;
        lastEmit = now;
        onProgress({
          phase: String(text || '').trim() ? 'writing' : 'reasoning',
          outputChars: String(text || '').length,
          reasoningChars: String(thinking || '').length,
          elapsedMs: now - started
        });
      }
    : null;
  const request = (opts) => provider.chat({
    endpoint: agent.endpoint,
    apiKey,
    model: agent.model,
    messages: [
      {
        role: 'system',
        content:
          Array.isArray(toolDefs) && toolDefs.length
            ? 'You are an AI NATION agent on a message bus. When the task needs a file, a directory or a command, your first output must be a tool call. When you answer in text, follow the reply protocol exactly.'
            : 'You are an AI NATION agent on a message bus. Follow the reply protocol exactly.'
      },
      { role: 'user', content: prompt },
      ...(Array.isArray(extraMessages) ? extraMessages : [])
    ],
    tools: Array.isArray(toolDefs) && toolDefs.length ? toolDefs : null,
    temperature: agent.temperature != null ? Number(agent.temperature) : Number(cfg.temperature) || 0.3,
    maxTokens: Number(agent.maxTokens) || Number(cfg.maxTokens) || 800,
    timeoutMs,
    signal,
    ...opts
  });
  let res;
  try {
    res = await request(watching ? { stream: true, onDelta } : { stream: false });
  } catch (err) {
    /* A node that cannot stream (or streams an unparseable answer) gets exactly one plain request,
       and the fallback is reported rather than hidden. */
    const streamRefused = watching && err && err.name === 'ProviderError' && !(signal && signal.aborted) && !/timed out/i.test(String(err.message));
    if (!streamRefused) throw err;
    if (typeof onProgress === 'function') {
      onProgress({ phase: 'unstreamed', note: 'the endpoint did not stream; the request was repeated without streaming', elapsedMs: Date.now() - started });
    }
    res = await request({ stream: false });
  }
  /* A reasoning model can spend the whole budget in reasoning_content and return an
     empty content field; the text it produced is still the answer, so use it. */
  const text = res.text && res.text.trim() ? res.text : res.thinking && res.thinking.trim() ? res.thinking : res.text;
  return {
    adapter: 'local-openai',
    text,
    servedModel: res.servedModel || agent.model,
    endpoint: agent.endpoint,
    machine: agent.machine || null,
    usage: res.usage || null,
    /* How much of the reply the draft occupied before the answer: the evidence a profile-specific
       output budget exists for. Additive; nothing in the reply path reads it. */
    reasoningChars: String(res.thinking || '').length,
    finishReason: res.finishReason || null,
    costUSD: null,
    toolCalls: Array.isArray(res.toolCalls) ? res.toolCalls : [],
    durationMs: Date.now() - started
  };
}

module.exports = { run, probe, kind: 'local-openai' };
