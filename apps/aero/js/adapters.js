/* AI NATION AGENTS R1 — LIVE ADAPTERS
 *
 * Same four seams the prototype defined, now backed by the local harness:
 *   registry  ← GET /api/state (Control Center + provider /v1/models)
 *   agents    ← data/agents.json via /api/agents
 *   store     ← data/sessions/<id>/events.jsonl via /api/sessions
 *   runner    ← POST /tasks, /stop, /authorize + SSE /api/stream
 *
 * Nothing is simulated. Caches are refreshed from the server; every mutation
 * is a request. The UI (app.js) is unchanged apart from the documented hooks.
 */
(function () {
  'use strict';
  const A = (window.AINA = window.AINA || {});

  const state = {
    hosts: [], models: [], meta: { label: 'LIVE', connected: false }, agents: [], sessions: [],
    loaded: new Map(), current: null, loading: null, running: new Map(), connected: false, error: null
  };
  const listeners = new Set();
  const changeHandlers = new Set();
  let timer = null;

  function emit() {
    listeners.forEach((fn) => { try { fn(); } catch (err) { console.error(err); } });
    changeHandlers.forEach((fn) => { try { fn(); } catch (err) { console.error(err); } });
  }

  async function api(path, options) {
    const opts = Object.assign({ headers: { 'content-type': 'application/json' } }, options || {});
    const res = await fetch(path, opts);
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch (err) { body = { error: text }; }
    if (!res.ok) throw Object.assign(new Error((body && body.error) || `HTTP ${res.status}`), { status: res.status, body });
    return body;
  }

  function applyState(payload) {
    state.hosts = payload.registry.hosts || [];
    state.models = payload.registry.models || [];
    state.meta = Object.assign({ label: 'LIVE' }, payload.registry.meta || {}, { connected: state.connected });
    state.agents = payload.agents || [];
    state.sessions = payload.sessions || [];
    state.running = new Map((payload.running || []).map((r) => [r.sessionId, r]));
    if (payload.session && payload.session.meta) {
      state.loaded.set(payload.session.meta.id, payload.session.events || []);
      state.integrity = state.integrity || {};
      state.integrity[payload.session.meta.id] = payload.session.integrity || null;
    }
    state.error = null;
  }

  async function refresh() {
    const q = state.current ? `?sessionId=${encodeURIComponent(state.current)}` : '';
    const payload = await api(`/api/state${q}`);
    applyState(payload);
    emit();
    return payload;
  }

  function queueRefresh() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      refresh().catch((err) => {
        state.connected = false;
        state.error = err.message;
        emit();
      });
    }, 120);
  }

  async function loadSession(id) {
    if (!id || state.loading === id) return;
    state.loading = id;
    try {
      const payload = await api(`/api/sessions/${encodeURIComponent(id)}`);
      state.loaded.set(id, payload.events || []);
      state.integrity = state.integrity || {};
      state.integrity[id] = payload.integrity || null;
      const meta = state.sessions.find((s) => s.id === id);
      if (meta && payload.meta) Object.assign(meta, payload.meta);
      if (id === state.current) emit();
    } catch (err) {
      state.error = err.message;
    } finally {
      state.loading = null;
    }
  }

  function connectStream() {
    const es = new EventSource('/api/stream');
    es.addEventListener('hello', () => { state.connected = true; emit(); });
    es.addEventListener('changed', (ev) => {
      let payload = null;
      try { payload = JSON.parse(ev.data); } catch (err) { payload = null; }
      if (payload && payload.sessionId && payload.sessionId !== state.current && !state.loaded.has(payload.sessionId)) {
        // the session list still changed; a state refresh covers it
      }
      queueRefresh();
    });
    es.onerror = () => { state.connected = false; emit(); };
  }

  /* ---------------- REGISTRY ---------------- */
  const registry = {
    source: 'live',
    get meta() { return state.meta; },
    get scenario() { return 'live'; },
    setScenario() { queueRefresh(); },
    listHosts() { return state.hosts; },
    listModels() { return state.models; },
    getModel(id) { return state.models.find((m) => m.id === id) || null; },
    isRunnable(m) { return !!m && m.state === 'RESIDENT' && m.kind === 'chat'; },
    refresh() { return api('/api/registry/refresh', { method: 'POST' }).then(refresh); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  };

  /* ---------------- AGENTS ---------------- */
  const agents = {
    list() { return state.agents; },
    get(id) { return state.agents.find((a) => a.id === id) || null; },
    update(id, patch) {
      const agent = agents.get(id);
      if (agent) Object.assign(agent, patch);
      emit();
      api(`/api/agents/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(patch) })
        .then(() => queueRefresh())
        .catch((err) => { state.error = err.message; emit(); });
    },
    reset() { queueRefresh(); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  };

  /* ---------------- SESSIONS ---------------- */
  function tempId() {
    return `ses_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }

  const store = {
    list() {
      return state.sessions
        .slice()
        .sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')))
        .map((meta) => Object.assign({}, meta, { events: state.loaded.get(meta.id) || [] }));
    },
    get(id) {
      const meta = state.sessions.find((s) => s.id === id);
      if (!meta) return null;
      state.current = id;
      if (!state.loaded.has(id) && state.loading !== id) loadSession(id);
      return Object.assign({}, meta, { events: state.loaded.get(id) || [] });
    },
    create(partial) {
      const now = new Date().toISOString();
      const meta = Object.assign({
        id: tempId(), title: 'New task', kind: 'chat', agentId: null, modelId: null,
        state: 'idle', authorizeWrites: false, created: now, updated: now
      }, partial || {});
      meta.id = (partial && partial.id) || meta.id;
      state.sessions.push(meta);
      state.loaded.set(meta.id, []);
      emit();
      api('/api/sessions', { method: 'POST', body: JSON.stringify(meta) })
        .then((payload) => {
          const idx = state.sessions.findIndex((s) => s.id === meta.id);
          if (idx >= 0 && payload.meta) Object.assign(state.sessions[idx], payload.meta);
          queueRefresh();
        })
        .catch((err) => { state.error = err.message; emit(); });
      return Object.assign({}, meta, { events: [] });
    },
    update(id, patch) {
      const meta = state.sessions.find((s) => s.id === id);
      if (meta) Object.assign(meta, patch, { updated: new Date().toISOString() });
      emit();
      api(`/api/sessions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) })
        .then(() => queueRefresh())
        .catch((err) => { state.error = err.message; emit(); });
    },
    append(id, event) {
      const ev = Object.assign({ id: `ev_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: new Date().toISOString() }, event);
      const list = state.loaded.get(id);
      if (list) list.push(ev);
      emit();
      if (ev.t === 'status' && ev.state === 'note') {
        api(`/api/sessions/${encodeURIComponent(id)}/events`, {
          method: 'POST', body: JSON.stringify({ t: 'status', state: 'note', note: ev.note })
        }).then(() => queueRefresh()).catch((err) => { state.error = err.message; emit(); });
      }
      return ev;
    },
    patchEvent(id, evId, patch) {
      const list = state.loaded.get(id) || [];
      const ev = list.find((e) => e.id === evId);
      if (ev) { Object.assign(ev, patch); emit(); }
    },
    integrity(id) { return (state.integrity && state.integrity[id]) || null; },
    reset() { queueRefresh(); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  };

  /* ---------------- RUNNER ---------------- */
  const runner = {
    kind: 'live',
    subscribe(fn) { changeHandlers.add(fn); return () => changeHandlers.delete(fn); },
    isRunning(sessionId) { return state.running.has(sessionId); },
    isAwaiting(sessionId, eventId) {
      const run = state.running.get(sessionId);
      return !!(run && Array.isArray(run.awaiting) && run.awaiting.includes(eventId));
    },
    start(sessionId, text) {
      api(`/api/sessions/${encodeURIComponent(sessionId)}/tasks`, { method: 'POST', body: JSON.stringify({ text }) })
        .then(() => queueRefresh())
        .catch((err) => { state.error = err.message; queueRefresh(); });
    },
    stop(sessionId) {
      api(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, { method: 'POST' })
        .then(() => queueRefresh())
        .catch((err) => { state.error = err.message; emit(); });
    },
    authorize(sessionId, eventId, approve) {
      api(`/api/sessions/${encodeURIComponent(sessionId)}/authorize`, {
        method: 'POST', body: JSON.stringify({ eventId, approve: !!approve })
      }).then(() => queueRefresh()).catch((err) => { state.error = err.message; emit(); });
    },
    adoptLive() { queueRefresh(); },
    get error() { return state.error; }
  };

  A.util = A.util || {
    now: () => new Date().toISOString(),
    uid: (p) => `${p}-${Date.now().toString(36)}`,
    clone: (o) => JSON.parse(JSON.stringify(o))
  };

  A.createRuntime = function createRuntime() {
    const ready = (async () => {
      const payload = await api('/api/state');
      applyState(payload);
      const first = state.sessions[0];
      if (first) {
        state.current = first.id;
        await loadSession(first.id);
      }
      emit();
      connectStream();
      return payload;
    })();
    return {
      registry, agents, store, runner, ready,
      refresh: () => refresh(),
      state
    };
  };

  /* Kept for the prototype's console handles. */
  A.app = A.app || {};
})();
