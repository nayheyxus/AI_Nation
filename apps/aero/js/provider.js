'use strict';

const { CancelledError, ProviderError } = require('./errors');

function endpointBase(endpoint) {
  return String(endpoint || '').replace(/\/+$/, '');
}

function snippet(text, n = 400) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, n);
}

function parseJsonLenient(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (err) {
    /* fall through to extraction */
  }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const v = JSON.parse(raw.slice(start, end + 1));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (err) {
      /* unparseable */
    }
  }
  return null;
}

async function probeEndpoint({ endpoint, apiKey, timeoutMs = 4000 }) {
  const url = `${endpointBase(endpoint)}/models`;
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        authRequired: res.status === 401 || res.status === 403,
        error: `HTTP ${res.status}${text ? ` — ${snippet(text)}` : ''}`,
        models: [],
        ctx: null
      };
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch (err) {
      return { ok: false, status: res.status, authRequired: false, error: 'response was not JSON', models: [], ctx: null };
    }
    const arr = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
    const models = arr.map((m) => m && (m.id || m.name || m.model)).filter(Boolean);
    /* llama.cpp reports n_ctx under meta; OpenAI-style catalogs advertise context_length.
       Both are the endpoint's own claim, so either one is evidence. */
    const ctxOf = (m) => (m && ((m.meta && Number(m.meta.n_ctx)) || Number(m.context_length))) || null;
    const withCtx = arr.find(ctxOf);
    return { ok: true, status: res.status, models, ctx: withCtx ? ctxOf(withCtx) : null };
  } catch (err) {
    const code = (err && err.cause && (err.cause.code || err.cause.message)) || err.name || err.message;
    return {
      ok: false,
      status: 0,
      authRequired: false,
      error: err.name === 'TimeoutError' ? `endpoint timed out after ${timeoutMs} ms` : String(code || 'unreachable'),
      models: [],
      ctx: null
    };
  }
}

function collectToolCalls(map) {
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, c]) => ({
      id: c.id || `call_${index}`,
      name: c.name || '',
      argsRaw: c.argsRaw || '',
      args: parseJsonLenient(c.argsRaw)
    }));
}

function readStream(res, { onDelta, started, model }) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let thinking = '';
  let finishReason = null;
  let usage = null;
  let servedModel = model;
  const calls = new Map();

  const consume = (line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':')) return;
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let json;
    try {
      json = JSON.parse(payload);
    } catch (err) {
      return;
    }
    if (json.model) servedModel = json.model;
    if (json.usage) usage = json.usage;
    const choices = json.choices || [];
    for (const choice of choices) {
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta || choice.message || {};
      let changed = false;
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        thinking += delta.reasoning_content;
        changed = true;
      } else if (typeof delta.reasoning === 'string' && delta.reasoning) {
        thinking += delta.reasoning;
        changed = true;
      }
      if (typeof delta.content === 'string' && delta.content) {
        text += delta.content;
        changed = true;
      }
      for (const tc of delta.tool_calls || []) {
        const index = Number.isInteger(tc.index) ? tc.index : calls.size;
        const cur = calls.get(index) || { id: null, name: '', argsRaw: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function && tc.function.name) cur.name = tc.function.name;
        if (tc.function && tc.function.arguments) cur.argsRaw += tc.function.arguments;
        calls.set(index, cur);
      }
      if (changed && typeof onDelta === 'function') onDelta({ text, thinking });
    }
  };

  return (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        consume(line);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) consume(buffer);
    return {
      text,
      thinking,
      toolCalls: collectToolCalls(calls),
      finishReason,
      usage,
      servedModel,
      durationMs: Date.now() - started
    };
  })();
}

function readFull(json, started, model) {
  const choice = (json.choices || [])[0] || {};
  const message = choice.message || {};
  const calls = new Map();
  (message.tool_calls || []).forEach((tc, i) => {
    calls.set(i, {
      id: tc.id,
      name: (tc.function && tc.function.name) || '',
      argsRaw: (tc.function && tc.function.arguments) || ''
    });
  });
  return {
    text: typeof message.content === 'string' ? message.content : '',
    thinking: message.reasoning_content || message.reasoning || '',
    toolCalls: collectToolCalls(calls),
    finishReason: choice.finish_reason || null,
    usage: json.usage || null,
    servedModel: json.model || model,
    durationMs: Date.now() - started
  };
}

/* R3b: Control Center task transport (POST /api/tasks DIRECT -> poll /api/jobs/{id}).
 * Used for a model that is only reachable through Control Center (Desktop Inkling). Conversation only:
 * there is no tools field, so a tool-bearing request is refused before anything is sent. The answer is
 * accepted only when Control Center attributes it to the expected node AND model; anything else is an
 * error, never a silent substitute. One job at a time is enforced by the caller's endpoint slot queue. */
function flattenForTask(messages) {
  const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const rest = messages.filter((m) => m.role !== 'system');
  const last = rest.length ? rest[rest.length - 1] : null;
  const prior = rest.slice(0, -1).map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`);
  return [sys ? '[Instructions for this reply]\n' + sys : '', prior.length ? '[Conversation so far]\n' + prior.join('\n') : '', last ? (prior.length || sys ? '[Latest message]\n' : '') + (typeof last.content === 'string' ? last.content : JSON.stringify(last.content)) : '']
    .filter(Boolean).join('\n\n');
}
const TERMINAL = /^(COMPLETE|COMPLETED|DONE|SUCCEEDED|FAILED|FAILURE|ERROR|CANCELLED|CANCELED|REJECTED|TIMEOUT|TIMED_OUT|ABORTED)$/i;
/* R3d (t1608u): Commons output budget for a Control Center task model (Desktop Inkling).
 * Control Center's /api/tasks accepts output_reserve 128..2048 (default 512) and uses it as the worker's
 * max_tokens; Inkling's hidden reasoning tokens count inside that same completion budget, so the reserve
 * must cover reasoning AND the visible reply. Requested only when the transport declares
 * commonsOutputReserve and the turn is a Commons turn; every other call keeps the CC default (field omitted).
 * Control Center refuses a stage when prompt bytes + system bytes + reserve + 256 exceed the served context,
 * so the reserve is lowered (never below the 512 default) to stay inside that existing limit. */
const CC_RESERVE_MIN = 128, CC_RESERVE_MAX = 2048, CC_RESERVE_DEFAULT = 512, CC_ENVELOPE_BYTES = 2048;
function ccOutputReserve(transport, purpose, prompt, ctx) {
  const want = Number(transport && transport.commonsOutputReserve);
  if (purpose !== 'commons' || !Number.isFinite(want) || want <= CC_RESERVE_DEFAULT) return null;
  const cap = Number(ctx) || 8192;
  // CC wraps the prompt in its own task envelope and system text; budget them conservatively in bytes.
  const room = cap - Buffer.byteLength(prompt, 'utf8') - CC_ENVELOPE_BYTES - 256;
  const reserve = Math.min(Math.round(want), CC_RESERVE_MAX, room);
  return reserve > CC_RESERVE_DEFAULT ? Math.max(CC_RESERVE_MIN, reserve) : null;
}
async function ccTaskChat({ transport, model, messages, tools, timeoutMs, signal, onDelta, purpose = null, ctx = null }) {
  if (tools && tools.length) throw new ProviderError('This model is reachable only through Control Center /api/tasks, which has no tool interface. Conversation only; nothing was sent.', { endpoint: transport.ccUrl, model });
  const base = String(transport.ccUrl || 'http://127.0.0.1:8787').replace(/\/$/, '');
  const limit = Math.max(Number(timeoutMs) || 0, Number(transport.timeoutMs) || 300000);
  const started = Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  if (signal && signal.aborted) throw new CancelledError();
  const prompt = flattenForTask(messages);
  const taskBody = { strategy: 'DIRECT', node: transport.node, prompt };
  const reserve = ccOutputReserve(transport, purpose, prompt, ctx);
  if (reserve) taskBody.output_reserve = reserve;
  let res;
  try {
    res = await fetch(base + '/api/tasks', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(taskBody), signal });
  } catch (err) { if (signal && signal.aborted) throw new CancelledError(); throw new ProviderError('Control Center task request failed: ' + (err.message || err), { endpoint: base, model }); }
  const raw = await res.text().catch(() => '');
  if (!res.ok) throw new ProviderError(`Control Center /api/tasks returned HTTP ${res.status}`, { endpoint: base, model, status: res.status, body: snippet(raw, 600) });
  const acc = parseJsonLenient(raw);
  const jobId = acc.job_id || acc.id || (acc.job && acc.job.id);
  if (!jobId) throw new ProviderError('Control Center accepted the task but returned no job id', { endpoint: base, model, body: snippet(raw, 400) });
  let job = null; let lastPartial = '';
  while (true) {
    if (signal && signal.aborted) throw new CancelledError();
    if (Date.now() - started > limit) throw new ProviderError(`Control Center job ${jobId} did not finish within ${Math.round(limit / 1000)} s`, { endpoint: base, model });
    await sleep(1500);
    try {
      const r = await fetch(base + '/api/jobs/' + encodeURIComponent(jobId), { signal });
      if (r.ok) job = await r.json();
    } catch (err) { if (signal && signal.aborted) throw new CancelledError(); }
    if (!job) continue;
    const tr = job.task_result || {};
    const st = String(tr.state || job.state || '');
    const partial = job.stream_partial_text || '';
    if (onDelta) {
      if (partial && partial !== lastPartial) { lastPartial = partial; onDelta({ text: partial, thinking: '' }); }
      else if (!partial) onDelta({ text: '', thinking: `Waiting on Control Center job ${jobId} · ${job.stream_status || st || 'queued'} · ${Math.round((Date.now() - started) / 1000)} s` });
    }
    if (TERMINAL.test(st) || TERMINAL.test(String(job.state || ''))) break;
  }
  const tr = job.task_result || {};
  const fa = tr.final_answer || {};
  const text = (typeof fa === 'string' ? fa : fa.text) || job.stream_text || '';
  const served = (fa && fa.model) || (tr.selection && tr.selection.model) || null;
  const node = (fa && fa.node) || (tr.selection && tr.selection.node) || job.selected_node || null;
  const st = String(tr.state || job.state || '');
  if (!/^COMPLETE/i.test(st) || !text) {
    const why = (tr.failure && (tr.failure.message || tr.failure.reason || JSON.stringify(tr.failure))) || job.error || tr.degradation_reason || st;
    throw new ProviderError(`Control Center job ${jobId} ended ${st || 'without an answer'}: ${snippet(String(why || ''), 300)}`, { endpoint: base, model });
  }
  if (served !== model || (transport.node && node && node !== transport.node)) {
    throw new ProviderError(`Control Center job ${jobId} was answered by ${served || 'an unreported model'} on ${node || 'an unreported node'}, not ${model} on ${transport.node}. The answer was discarded (no silent substitution).`, { endpoint: base, model });
  }
  return { text, thinking: '', toolCalls: [], finishReason: (job.stream_metrics && job.stream_metrics.finish_reason) || 'stop', usage: job.stream_metrics || null,
    servedModel: served, servedNode: node, ccJobId: jobId, durationMs: Date.now() - started, outputReserve: reserve || CC_RESERVE_DEFAULT };
}

/**
 * One inference turn. Streaming is used unless the server answers with JSON.
 * Cancellation aborts the request; timeouts are reported as provider errors.
 */
async function chat({
  endpoint,
  apiKey,
  model,
  messages,
  tools = null,
  temperature = 0.2,
  maxTokens = 1536,
  timeoutMs = 300000,
  signal = null,
  onDelta = null,
  stream = true,
  transport = null,
  purpose = null,
  ctx = null
}) {
  if (transport && transport.kind === 'cc-task') return ccTaskChat({ transport, model, messages, tools, timeoutMs, signal, onDelta, purpose, ctx });
  const url = `${endpointBase(endpoint)}/chat/completions`;
  const body = { model, messages, temperature, max_tokens: maxTokens, stream };
  if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const ctl = new AbortController();
  let cancelled = false;
  let timedOut = false;
  const onAbort = () => {
    cancelled = true;
    ctl.abort();
  };
  if (signal) {
    if (signal.aborted) throw new CancelledError();
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, timeoutMs);
  const started = Date.now();

  try {
    let res = null;
    for (let attempt = 1; ; attempt += 1) {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify(body),
        signal: ctl.signal
      });
      if (res.ok) break;
      /* A single-request node answers 429/503 "busy" while another generation is running. Wait and
         retry a bounded number of times rather than failing the task on a transient queue state. */
      if ((res.status === 429 || res.status === 503) && attempt < 6) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(8000, 1200 * attempt)));
        if (cancelled) throw new CancelledError();
        continue;
      }
      const text = await res.text().catch(() => '');
      throw new ProviderError(`Inference endpoint returned HTTP ${res.status}`, {
        endpoint,
        model,
        status: res.status,
        body: snippet(text, 800)
      });
    }
    const contentType = res.headers.get('content-type') || '';
    if (!stream || contentType.includes('application/json')) {
      return readFull(await res.json(), started, model);
    }
    return await readStream(res, { onDelta, started, model });
  } catch (err) {
    if (err instanceof ProviderError || err instanceof CancelledError) throw err;
    if (cancelled) throw new CancelledError();
    if (timedOut) {
      throw new ProviderError(`Inference timed out after ${Math.round(timeoutMs / 1000)} s`, { endpoint, model });
    }
    const code = (err && err.cause && (err.cause.code || err.cause.message)) || err.message || String(err);
    throw new ProviderError(`Inference request failed: ${code}`, { endpoint, model });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

module.exports = { chat, probeEndpoint, parseJsonLenient, endpointBase };
