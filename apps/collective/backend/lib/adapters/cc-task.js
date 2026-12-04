'use strict';

/**
 * Control Center task adapter (DESKTOP / Inkling).
 *
 * Desktop's selected profile is Inkling 2 Mini, which Control Center serves as a DIRECT task
 * (POST /api/tasks, poll /api/jobs/{id}) rather than an OpenAI /v1 endpoint. This adapter reuses
 * provider.ccTaskChat, which refuses an answer attributed to a different node or model.
 *
 * It never starts, loads or switches a model. The probe only reads Control Center /api/nodes:
 * a stopped or differently-loaded engine is reported, not repaired.
 */

const provider = require('../provider');

function unavailable(agent) {
  const reason = agent.unavailableReason || 'no Control Center task transport is registered';
  const err = new Error(`${agent.name} (${agent.machine || 'unknown machine'}) cannot take a turn: ${reason}`);
  err.status = 503;
  return err;
}

function ccBase(agent) {
  return String((agent.transport && agent.transport.ccUrl) || 'http://127.0.0.1:8787').replace(/\/+$/, '');
}

async function probe({ agent, timeoutMs = 4000 }) {
  if (!agent.model || !agent.transport) {
    return { ok: false, models: [], error: agent.unavailableReason || 'no Control Center task transport is registered', ctx: null };
  }
  const node = agent.transport.node;
  let res;
  try {
    res = await fetch(`${ccBase(agent)}/api/nodes`, { signal: AbortSignal.timeout(Number(timeoutMs) || 4000) });
  } catch (err) {
    return { ok: false, models: [], error: `Control Center unreachable at ${ccBase(agent)}: ${err.message || err}`, ctx: null };
  }
  if (!res.ok) return { ok: false, models: [], error: `Control Center /api/nodes returned HTTP ${res.status}`, ctx: null };
  const body = await res.json().catch(() => ({}));
  const entry = (body.nodes || []).find((n) => n.id === node);
  if (!entry) return { ok: false, models: [], error: `${node} is not listed by Control Center`, ctx: null };
  const reins = entry.reins || {};
  const loaded = reins.current_model_id || null;
  const detected = Array.isArray(reins.detected_model_ids) ? reins.detected_model_ids : [];
  const models = detected.length ? detected : loaded ? [loaded] : [];
  const stopped = String((reins.desired_engine || {}).intent || '').toUpperCase() === 'STOPPED' && !reins.engine_healthy;
  if (loaded !== agent.model) {
    return {
      ok: false,
      models,
      error: `${node} reports ${loaded ? `"${loaded}"` : 'no loaded model'}${stopped ? ' (engine stopped)' : ''}, not "${agent.model}"`,
      ctx: null
    };
  }
  if (reins.engine_healthy === false) {
    return { ok: false, models, error: `${node} is loaded with ${agent.model} but its engine is not healthy`, ctx: null };
  }
  return { ok: true, models, error: null, ctx: null };
}

async function run({ agent, config, prompt, signal }) {
  if (!agent.model || !agent.transport) throw unavailable(agent);
  const cfg = (config.adapters && config.adapters['cc-task']) || {};
  const started = Date.now();
  const res = await provider.chat({
    transport: agent.transport,
    model: agent.model,
    messages: [
      { role: 'system', content: 'You are an AI NATION agent on a message bus. Follow the reply protocol exactly.' },
      { role: 'user', content: prompt }
    ],
    maxTokens: Number(agent.maxTokens) || Number(cfg.maxTokens) || 600,
    timeoutMs: Number(cfg.timeoutMs) || Number(agent.transport.timeoutMs) || 300000,
    signal,
    outputReserve: Number(agent.maxTokens) || null
  });
  return {
    adapter: 'cc-task',
    text: res.text,
    servedModel: res.servedModel || agent.model,
    servedNode: res.servedNode || agent.transport.node,
    ccJobId: res.ccJobId || null,
    endpoint: `${ccBase(agent)}/api/tasks#${agent.transport.node}`,
    machine: agent.machine || null,
    usage: res.usage || null,
    finishReason: res.finishReason || null,
    costUSD: null,
    durationMs: Date.now() - started
  };
}

module.exports = { run, probe, kind: 'cc-task' };
