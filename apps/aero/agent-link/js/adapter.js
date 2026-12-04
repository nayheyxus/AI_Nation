/* AI NATION LABS · AERO AGENT LINK GUI R0 — ADAPTER SEAM
 *
 * The UI (app.js) talks only to an object with this shape. Swap the fixture adapter for an HTTP one
 * (Freebuff's backend) without touching the UI.
 *
 *   source                      'fixture' | 'live'
 *   init()                      → Promise<void>
 *   agents()                    → Agent[]            { id, name, kind: human|agent|system, color, portrait?, host?, model?, adapter?, availability: { state, note } }
 *   conversations()             → Conversation[]     { id, kind: room|direct, title, topic, participants[] }
 *   messages(conversationId)    → Message[]
 *   artifact(id)                → Artifact | null    { id, name, kind, bytes, sha, from, content? }
 *   send(draft)                 → Promise<Message>   draft = { conversationId, recipients[], type, content, artifacts[], task?, inReplyTo? }
 *   answer(questionId, text)    → Promise<Message>   operator reply to a QUESTION (sent as MESSAGE, inReplyTo)
 *   decide(approvalId, approve) → Promise<void>      operator decision on an APPROVAL_REQUEST
 *   subscribe(fn)               → unsubscribe        fn({ kind: 'message'|'update'|'typing'|'state', conversationId, ... })
 *   scenario (fixture only)     { state(), play(), pause(), step(), reset() }
 *   live only (R1):             createConversation(topic, participants) · turn(cid, agent) · execute(cid, artifactId)
 *                               ops(cid) · activity() · budget(cid) · busy(cid) · artifactContent(id) · artifactUrl(id) · setCurrent(cid)
 *
 * Message (wire contract):
 *   { id, conversationId, sender, recipients: [id…], type, content, artifacts: [artifactId…], timestamp,
 *     source: 'fixture'|'live', simulated: bool,
 *     taskId?, inReplyTo?,
 *     task?:     { title, expects, acceptance[], status }        (TASK)
 *     question?: { options[], forwardedFrom?, answer?, answeredBy?, answeredAt? }   (QUESTION)
 *     result?:   { status: DELIVERED|VERIFIED|UNVERIFIED|FAILED } (RESULT)
 *     approval?: { id, action, detail, risk, state: pending|approved|denied, decidedBy?, decidedAt? }  (APPROVAL_REQUEST)
 *   }
 *   type ∈ MESSAGE | TASK | QUESTION | RESULT | ARTIFACT | APPROVAL_REQUEST
 */
(function () {
  'use strict';
  const L = (window.LINK = window.LINK || {});
  const TYPES = ['MESSAGE', 'TASK', 'QUESTION', 'RESULT', 'ARTIFACT', 'APPROVAL_REQUEST'];
  L.TYPES = TYPES;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  let seq = 0;
  const uid = (p) => `${p}-${Date.now().toString(36)}${(seq++).toString(36)}`;
  const now = () => new Date().toISOString();

  /* Normalise anything that comes in (fixture or backend) to the wire contract above. */
  function normalise(m, source) {
    const out = Object.assign({ artifacts: [], recipients: [] }, m);
    if (!out.recipients.length && m.recipient) out.recipients = [].concat(m.recipient);
    if (!TYPES.includes(out.type)) out.type = 'MESSAGE';
    out.source = out.source || source;
    out.simulated = source !== 'live';
    return out;
  }

  /* ================================================================== FIXTURE ADAPTER */
  L.createFixtureAdapter = function (F) {
    const KEY = 'aina.link.r0';
    const listeners = new Set();
    const emit = (e) => listeners.forEach((f) => { try { f(e); } catch (err) { console.error(err); } });
    let db;

    function seed() {
      db = { messages: F.messages.map((m) => normalise(m, 'fixture')), artifacts: clone(F.artifacts), scenario: { index: 0, waiting: null, done: false, answer: null }, agents: clone(F.agents) };
    }
    function save() { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* in-memory only */ } }
    function load() {
      try { const raw = localStorage.getItem(KEY); if (raw) { db = JSON.parse(raw); return; } } catch (e) { /* ignore */ }
      seed();
    }

    /* ---------------- scenario engine ---------------- */
    const S = F.scenario;
    let timer = null;
    let playing = false;
    const scen = () => db.scenario;

    function setTask(status) {
      db.messages.forEach((m) => { if (m.type === 'TASK' && m.taskId === S.taskId && m.task) m.task.status = status; });
      emit({ kind: 'update', conversationId: S.conversationId });
    }
    function setAvail(id, state, note) {
      const a = db.agents.find((x) => x.id === id);
      const base = (F.agents.find((x) => x.id === id) || {}).availability || {};
      if (a) { a.availability = { state, note: note || (state === 'IDLE' ? base.note : a.availability.note) }; emit({ kind: 'state' }); }
    }
    function post(msg, extra) {
      const m = normalise(Object.assign({ id: uid('m'), conversationId: S.conversationId, timestamp: now() }, clone(msg), extra || {}), 'fixture');
      if (m.content && scen().answer) m.content = m.content.replace('{answer}', scen().answer);
      if (msg.artifact) { db.artifacts.push(Object.assign({ conversationId: S.conversationId, from: msg.sender }, clone(msg.artifact))); delete m.artifact; }
      if (m.approval) m.approval.state = 'pending';
      delete m.gate; delete m.onDeny;
      db.messages.push(m);
      save();
      emit({ kind: 'message', conversationId: m.conversationId, message: m });
      return m;
    }
    function runStep() {
      const st = scen();
      if (st.done || st.waiting) return;
      const step = S.steps[st.index];
      if (!step) { st.done = true; playing = false; ['atlas', 'grok'].forEach((a) => setAvail(a, 'IDLE')); save(); emit({ kind: 'state' }); return; }
      const fire = () => {
        timer = null;
        emit({ kind: 'typing', conversationId: S.conversationId, who: null });
        if (step.taskStatus) setTask(step.taskStatus);
        const m = post(step.msg);
        if (step.msg.sender === 'atlas' || step.msg.sender === 'grok') setAvail(step.msg.sender, step.progress ? 'BUSY' : 'IDLE', step.progress ? 'Working on T-102' : null);
        if (step.msg.type === 'TASK') setAvail('grok', 'BUSY', 'Working on T-102');
        st.index += 1;
        if (step.msg.gate) { st.waiting = { gate: step.msg.gate, messageId: m.id, step: st.index - 1 }; playing = false; }
        save();
        emit({ kind: 'state' });
        if (playing) schedule();
      };
      if (step.typing) { emit({ kind: 'typing', conversationId: S.conversationId, who: step.typing }); setAvail(step.typing, 'BUSY', 'Typing…'); }
      timer = setTimeout(fire, step.delay || 800);
    }
    function schedule() { if (!timer) runStep(); }

    const api = {
      source: 'fixture',
      label: F.meta.note,
      live: false,
      init() { load(); return Promise.resolve(); },
      agents: () => db.agents,
      conversations: () => F.conversations,
      messages: (cid) => db.messages.filter((m) => m.conversationId === cid),
      artifact: (id) => db.artifacts.find((a) => a.id === id) || null,
      artifactsIn: (cid) => db.artifacts.filter((a) => a.conversationId === cid),
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

      send(draft) {
        const m = post({ sender: 'operator', recipients: draft.recipients || [], type: draft.type || 'MESSAGE', content: draft.content || '',
          artifacts: draft.artifacts || [], task: draft.task, taskId: draft.taskId, inReplyTo: draft.inReplyTo }, { conversationId: draft.conversationId });
        /* Honest fixture behaviour: no agent answers free-form messages. */
        if (!(F.conversations.find((c) => c.id === draft.conversationId) || {}).scenario || scen().done) {
          setTimeout(() => post({ sender: 'link', recipients: ['operator'], type: 'MESSAGE', notice: true,
            content: 'Fixture mode: this message was stored locally. No agent received it — Freebuff’s Agent Link backend is not connected.' }, { conversationId: draft.conversationId }), 350);
        }
        return Promise.resolve(m);
      },
      answer(questionId, text) {
        const q = db.messages.find((m) => m.id === questionId);
        if (!q) return Promise.reject(new Error('unknown question'));
        q.question = Object.assign({}, q.question, { answer: text, answeredBy: 'operator', answeredAt: now() });
        const m = post({ sender: 'operator', recipients: [q.sender], type: 'MESSAGE', content: text, inReplyTo: q.id, taskId: q.taskId }, { conversationId: q.conversationId });
        const st = scen();
        if (st.waiting && st.waiting.messageId === questionId) { st.answer = text; st.waiting = null; playing = true; save(); schedule(); }
        else if (q.conversationId !== S.conversationId) {
          setTimeout(() => post({ sender: 'link', recipients: ['operator'], type: 'MESSAGE', notice: true,
            content: 'Fixture mode: answer stored. Atlas will not act on it until the real backend is connected.' }, { conversationId: q.conversationId }), 350);
        }
        emit({ kind: 'update', conversationId: q.conversationId });
        return Promise.resolve(m);
      },
      decide(approvalId, approve) {
        const m = db.messages.find((x) => x.approval && x.approval.id === approvalId);
        if (!m || m.approval.state !== 'pending') return Promise.resolve();
        Object.assign(m.approval, { state: approve ? 'approved' : 'denied', decidedBy: 'operator', decidedAt: now() });
        save();
        emit({ kind: 'update', conversationId: m.conversationId });
        const st = scen();
        if (st.waiting && st.waiting.messageId === m.id) {
          const step = S.steps[st.waiting.step];
          st.waiting = null;
          if (!approve && step.onDeny) {
            if (step.onDeny.taskStatus) setTask(step.onDeny.taskStatus);
            post(step.onDeny);
            st.done = true; playing = false;
            ['atlas', 'grok'].forEach((a) => setAvail(a, 'IDLE'));
          } else { playing = true; schedule(); }
          save(); emit({ kind: 'state' });
        }
        return Promise.resolve();
      },

      /* R1 interface members (live-only capabilities are absent in the fixture) */
      ops: () => [],
      activity: () => [],
      budget: () => null,
      busy: () => null,
      setCurrent() {},
      artifactContent: (id) => Promise.resolve((db.artifacts.find((a) => a.id === id) || {}).content || ''),
      scenario: {
        conversationId: S.conversationId,
        state() { const s = scen(); return { playing, waiting: s.waiting, done: s.done, index: s.index, total: S.steps.length }; },
        play() { if (scen().done || scen().waiting) return; playing = true; schedule(); emit({ kind: 'state' }); },
        pause() { playing = false; if (timer) { clearTimeout(timer); timer = null; emit({ kind: 'typing', conversationId: S.conversationId, who: null }); } emit({ kind: 'state' }); },
        step() { if (scen().done || scen().waiting || timer) return; playing = false; runStep(); emit({ kind: 'state' }); },
        reset() { api.scenario.pause(); seed(); save(); emit({ kind: 'reset' }); }
      }
    };
    return api;
  };

  /* ================================================================== LIVE ADAPTER — Freebuff's Agent Link R0
   * Implements AERO-AGENT-LINK-R0/docs/INTERFACE.md. Same-origin: serve.js serves this GUI and passes
   * /api/link/* through to the service (default http://127.0.0.1:8820). No CORS, no state of its own.
   * Polls like the bundled console (2.5 s). Everything shown as LIVE comes from these endpoints.
   */
  L.createLiveAdapter = function (base) {
    let root = (base || '').replace(/\/+$/, '');
    let hosted = null;                       // { services, current } when served by the Aero harness bridge
    const listeners = new Set();
    const emit = (e) => listeners.forEach((f) => { try { f(e); } catch (err) { console.error(err); } });
    const st = { executions: new Map(), fleet: null, collab: new Map(), agents: [], ready: new Map(), health: null, list: [], views: new Map(), activity: [], current: null, inflight: new Map(), content: new Map(), lastHash: '' };

    async function call(path, opts) {
      const r = await fetch(root + path, Object.assign({ headers: { 'content-type': 'application/json' }, cache: 'no-store' }, opts || {}));
      const text = await r.text();
      let body = null;
      try { body = text ? JSON.parse(text) : null; } catch (e) { body = { error: text }; }
      return { status: r.status, ok: r.ok, body: body || {} };
    }
    async function get(path) {
      const r = await call(path);
      if (!r.ok) throw new Error((r.body && r.body.error) || `HTTP ${r.status} ${path}`);
      return r.body;
    }
    const fail = (r, what) => { const e = new Error(`${what}: ${(r.body && r.body.error) || 'HTTP ' + r.status}`); e.status = r.status; return e; };

    /* ---------------- identities ---------------- */
    const LOOK = {
      operator: { color: '#ff8a4c', portrait: null },
      link: { color: '#9fb0c4', portrait: 'assets/mark.svg' },
      atlas: { color: '#7fd6ff', portrait: 'assets/art/orchestrator-96.png' },
      grok: { color: '#b190ff', portrait: 'assets/art/mode-coding-96.png' }
    };
    const SPARE = [{ color: '#e7b84a', portrait: 'assets/art/deer1-96.png' }, { color: '#46c99c', portrait: 'assets/art/mode-auto-96.png' }];
    /* Fleet agents take their machine's brand art (equipment-bay MACHINE_ART): X1 frost · DESKTOP gold · MSI copper · MAC amethyst · DELL steel · ASUS jade */
    const MACHINE_LOOK = {
      'X1': { color: '#7fd6ff', portrait: 'assets/art/orchestrator-96.png' },
      'DESKTOP': { color: '#e7b84a', portrait: 'assets/art/deer1-96.png' },
      'MSI': { color: '#d9895a', portrait: 'assets/art/forge-96.png' },     // Forge — operator art (worker2.png, MSI helmet)
      'MAC': { color: '#b190ff', portrait: 'assets/art/deer3-96.png' },
      'FAT MAN': { color: '#9fb7c9', portrait: 'assets/art/deer4-96.png' },
      'DELL': { color: '#9fb7c9', portrait: 'assets/art/deer4-96.png' },
      'ASUS': { color: '#46c99c', portrait: 'assets/art/scout-96.png' }     // Scout — operator art (worker2.png, ASUS helmet)
    };
    function busyAgent(cid) {
      if (st.inflight.has(cid)) return st.inflight.get(cid).agent;
      const co = st.collab.get(cid);
      if (co && co.status === 'running' && co.current) return co.current;
      if (co && co.status === 'running' && Array.isArray(co.running) && co.running.length) return co.running[0].agent;
      /* a turn-start in the feed with no later turn / turn-error / turn-gated for that agent = running */
      const open = new Map();
      st.activity.filter((e) => e.conversation === cid).forEach((e) => {
        if (e.kind === 'turn-start') open.set(e.agent, e);
        if (e.kind === 'turn' || e.kind === 'turn-error' || e.kind === 'turn-gated') open.delete(e.agent);
      });
      const first = [...open.values()].pop();
      return first ? first.agent : null;
    }
    function busyAnywhere(agentId) {
      for (const c of st.list) if (busyAgent(c.id) === agentId) return c;
      return null;
    }
    /* Operator-approved identities (2026-11-27). Display only: agent ids, machine ids, endpoints, models and permissions
       are untouched. Applied only while the service still reports the old machine call-sign; once Agent Link itself
       returns the new name, the service's own name and role are shown. */
    const IDENTITY = {
      msi: { from: ['MSI'], name: 'Forge', role: 'Forge — rapid development, building and execution.', hardware: 'MSI GP66' },
      asus: { from: ['ASUS'], name: 'Scout', role: 'Scout — exploration, investigation and testing.', hardware: 'ASUS TUF F15' }
    };
    function withIdentity(a) {
      const idn = IDENTITY[a.id];
      if (!idn) return a;
      const stale = !a.name || idn.from.includes(a.name);
      return Object.assign({}, a, stale ? { name: idn.name, role: idn.role } : {}, { device: idn.hardware });
    }
    function mapAgent(a0, i) {
      const a = withIdentity(a0);
      const look = (a.machine && MACHINE_LOOK[a.machine]) || LOOK[a.id] || SPARE[i % SPARE.length];
      const fl = st.fleet && a.machine ? st.fleet.find((f) => f.agent === a.id || f.machine === a.machine) : null;
      const r = st.ready.get(a.id);
      let availability;
      if (a.kind === 'human') availability = { state: 'ONLINE', note: 'You · this window' };
      else if (a.kind === 'system') availability = st.health ? { state: 'ONLINE', note: 'Agent Link service' } : { state: 'OFFLINE', note: 'Service not answering' };
      else {
        const b = busyAnywhere(a.id);
        if (b) availability = { state: 'BUSY', note: `Taking a turn · ${b.topic}` };
        else if (a.available === false) availability = { state: 'OFFLINE', note: a.unavailableReason || 'No inference endpoint' };
        else if (fl && fl.readiness && fl.readiness !== 'ready') availability = { state: 'OFFLINE', note: fl.detail || fl.readiness };
        else if (!r) availability = { state: 'UNVERIFIED', note: 'Readiness not reported' };
        else availability = r.ok ? { state: 'IDLE', note: `Ready · ${a.adapter}${r.version ? ' ' + r.version : ''}` } : { state: 'OFFLINE', note: r.detail || 'Adapter not ready' };
      }
      const host = a.machine ? a.machine : a.adapter === 'grok-cli' ? 'External' : a.endpoint && /127\.0\.0\.1|localhost/.test(a.endpoint) ? 'X1 · local' : a.endpoint ? a.endpoint.replace(/^https?:\/\//, '') : '';
      return Object.assign({}, a, { color: look.color, portrait: look.portrait, host: a.device ? `${host} · ${a.device}` : host, model: a.model || (a.adapter || ''), availability, readiness: r || null, fleetRow: fl || null });
    }

    /* ---------------- conversations ---------------- */
    const mapConvMeta = (c) => ({ handbook: c.handbook === 'compact' ? 'compact' : c.handbook === true ? 'full' : 'standard', skill: c.skill || null,
      mode: c.mode === 'labs' ? 'labs' : 'standard', id: c.id, kind: 'room', title: c.topic || c.id, topic: `${c.state === 'closed' ? 'Closed · ' : ''}${(c.counters && c.counters.messages) || 0} messages · ${(c.counters && c.counters.turns) || 0} turns`,
      participants: ['operator'].concat(c.participants || []), state: c.state, counters: c.counters || {}, gates: c.gates || {}, created: c.created, updated: c.updated, live: true });

    /* What actually ran, from structured records only (approval records, tool activity, message via, execution
       responses) — never from what a message says. Shared by the timeline, the task cards, the Tools and Artifacts tabs. */
    function evidence(cid) {
      const v = st.views.get(cid) || {};
      const msgs = v.messages || [];
      const approvals = v.approvals || [];
      const arts = v.artifacts || [];
      const acts = st.activity.filter((e) => e.conversation === cid);
      const execMsg = new Map();       // messageId → { approval, exit, durationMs, tool, agent }
      const toolArt = new Map();       // sha256 → { tool, agent, at, approvalId, exit }
      /* tool calls that wrote files (COLLECTIVE TOOLS activity: tool-call … artifacts[{name,bytes,sha256}]) */
      acts.filter((e) => e.kind === 'tool-call' && Array.isArray(e.artifacts)).forEach((e) => e.artifacts.forEach((a) => {
        const sha = typeof a === 'object' && a ? a.sha256 : null;
        if (sha) toolArt.set(sha, { tool: e.tool, agent: e.agent, at: e.at, approvalId: e.approvalId || null, exit: e.exit });
      }));
      /* approved tool calls: the service posts their summary with via "operator-approved" */
      const toolApprovals = approvals.filter((a) => a.kind === 'tool-call' && a.decision === 'approved');
      msgs.filter((m) => m.via === 'operator-approved').forEach((m) => {
        const a = toolApprovals.filter((x) => x.agentId === m.sender && String(x.decidedAt || x.at) <= m.at).sort((x, y) => String(y.decidedAt).localeCompare(String(x.decidedAt)))[0] || null;
        const call = a && acts.find((e) => e.kind === 'tool-call' && e.approvalId === a.id);
        const rec = a && st.executions.get(a.id);
        execMsg.set(m.id, { kind: 'tool', approval: a, tool: (call && call.tool) || (a && a.tool) || null, agent: m.sender,
          exit: call && call.exit != null ? call.exit : rec && rec.exit != null ? rec.exit : null, durationMs: call ? call.durationMs : rec ? rec.durationMs : null });
        (m.artifacts || []).forEach((r) => { if (r.sha256 && !toolArt.has(r.sha256)) toolArt.set(r.sha256, { tool: call && call.tool, agent: m.sender, at: m.at, approvalId: a && a.id, exit: call && call.exit }); });
      });
      /* operator-approved artifact runs (R0/R1 execute path): the service answers the approval with an operator RESULT
         replying to the artifact's carrying message, right after the decision */
      approvals.filter((a) => a.kind === 'artifact-execution' && a.decision === 'approved').forEach((a) => {
        const art = arts.find((x) => x.id === a.artifactId);
        const t0 = new Date(a.decidedAt || a.at).getTime();
        const m = art && msgs.find((y) => y.sender === 'operator' && y.type === 'RESULT' && y.replyTo === art.messageId && !execMsg.has(y.id)
          && new Date(y.at).getTime() >= t0 && new Date(y.at).getTime() - t0 <= 120000);
        const rec = st.executions.get(a.id);
        if (m) execMsg.set(m.id, { kind: 'artifact-run', approval: a, tool: 'Run artifact', agent: a.requestedBy || a.agentId, artifactId: a.artifactId,
          exit: rec && rec.exit != null ? rec.exit : null, durationMs: rec ? rec.durationMs : null });
      });
      const ran = new Map();           // artifactId → approval + result message of an approved run
      execMsg.forEach((x, id) => { if (x.kind === 'artifact-run') ran.set(x.artifactId, Object.assign({ messageId: id }, x)); });
      const oldest = st.activity.length ? st.activity[0].at : null;
      return { execMsg, toolArt, ran, covers: (at) => !!(oldest && at && String(oldest) <= String(at)) };
    }

    function deriveMessages(cid) {
      const v = st.views.get(cid);
      if (!v) return [];
      const raw = (v.messages || []).slice().sort((a, b) => (a.seq || 0) - (b.seq || 0));
      const approvals = new Map((v.approvals || []).map((a) => [a.id, a]));
      const byId = new Map(raw.map((m) => [m.id, m]));
      const taskOf = new Map();
      const tasks = [];
      const out = [];
      const busy = busyAgent(cid);
      const ev = evidence(cid);
      raw.forEach((m) => {
        let tid = null;
        if (m.type === 'TASK') { tid = m.id; tasks.push(m); }
        else {
          const ref = m.replyTo || m.ackOf;
          if (ref && taskOf.get(ref)) tid = taskOf.get(ref);
          else {
            const t = [...tasks].reverse().find((t) => (t.sender === m.sender && t.recipient === m.recipient) || (t.sender === m.recipient && t.recipient === m.sender) || (t.sender === m.sender && m.recipient === 'operator'));
            if (t) tid = t.id;
          }
        }
        if (tid) taskOf.set(m.id, tid);
      });
      raw.forEach((m) => {
        const x = {
          id: m.id, conversationId: m.conversation, seq: m.seq, sender: m.sender, recipients: [m.recipient], type: m.type, content: m.content || '',
          artifacts: (m.artifacts || []).map((a) => a.id), timestamp: m.at, source: 'live', simulated: false,
          inReplyTo: m.replyTo || null, ackOf: m.ackOf || null, via: m.via || null, raw: /:raw$/.test(m.via || ''), taskId: taskOf.get(m.id) || null
        };
        if (m.ackOf && /^Acknowledged #\d+/.test(x.content)) x.ack = true;
        /* what kind of thing this is: words a model generated, an action someone asked for, or what actually ran */
        const exe = ev.execMsg.get(m.id);
        if (exe) x.execution = { tool: exe.tool, agent: exe.agent, approvalId: exe.approval ? exe.approval.id : null, exit: exe.exit, durationMs: exe.durationMs };
        x.nature = m.type === 'APPROVAL_REQUEST' ? 'request'
          : exe ? 'execution'
          : m.sender === 'operator' ? 'operator' : m.sender === 'link' ? 'system' : 'generated';
        if (m.type === 'TASK') {
          const thread = raw.filter((y) => taskOf.get(y.id) === m.id && y.id !== m.id);
          const execs = thread.filter((y) => ev.execMsg.has(y.id));
          const lastExec = execs.length ? ev.execMsg.get(execs[execs.length - 1].id) : null;
          let status = 'DELEGATED';
          if (thread.some((y) => y.ackOf === m.id && y.sender === m.recipient)) status = 'ACCEPTED';
          if (busy === m.recipient) status = 'IN_PROGRESS';
          if (thread.some((y) => y.sender === m.recipient && (y.type === 'RESULT' || y.type === 'ARTIFACT'))) status = 'DELIVERED';
          if (lastExec) status = lastExec.exit != null && lastExec.exit !== 0 ? 'FAILED' : 'EXECUTED';
          const title = (m.content.split(/(?<=[.!?])\s|\n/)[0] || 'Task').slice(0, 80);
          x.task = { title, expects: (m.artifacts || []).map((a) => a.name).join(', ') || null, acceptance: [], status };
        }
        if (m.type === 'QUESTION') {
          const ans = raw.find((y) => y.replyTo === m.id && y.sender !== m.sender);
          x.question = { options: [], answer: ans ? ans.content : null, answeredBy: ans ? ans.sender : null, answeredAt: ans ? ans.at : null };
        }
        if (m.type === 'RESULT') {
          const exe = ev.execMsg.get(m.id);
          x.result = { status: exe ? (exe.exit != null && exe.exit !== 0 ? 'FAILED' : 'EXECUTED') : m.recipient === 'operator' ? 'REPORTED' : 'DELIVERED' };
        }
        if (m.type === 'APPROVAL_REQUEST') {
          const id = (m.content.match(/apr_[a-z0-9]+/i) || [])[0];
          const a = id && approvals.get(id);
          x.approval = a ? mapApproval(a) : { id, action: 'Approval requested', detail: m.content, state: 'pending' };
          if (a) approvals.delete(id);
        }
        out.push(x);
      });
      /* approval records with no notice message (e.g. execution requests) still need a card */
      approvals.forEach((a) => out.push({ nature: 'request', id: 'apv-' + a.id, conversationId: cid, sender: 'link', recipients: ['operator'], type: 'APPROVAL_REQUEST',
        content: a.detail || a.subject, artifacts: a.artifactId ? [a.artifactId] : [], timestamp: a.at, source: 'live', simulated: false, approval: mapApproval(a),
        taskId: a.artifactId ? (out.find((o) => o.artifacts.includes(a.artifactId)) || {}).taskId || null : null }));
      return out.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || (a.seq || 0) - (b.seq || 0));
    }
    function mapApproval(a) {
      return { id: a.id, kind: a.kind, agentId: a.agentId, artifactId: a.artifactId || null, action: a.subject, detail: a.detail,
        risk: a.kind === 'external-agent-turn' ? 'external turn' : a.kind === 'artifact-execution' ? 'runs code' : a.kind,
        state: a.decision, decidedBy: a.decision === 'pending' ? null : 'operator', decidedAt: a.decidedAt || null, note: a.note || null };
    }

    /* ---------------- polling ---------------- */
    async function refreshAgents() {
      const [ag, ad, fl] = await Promise.all([get('/api/link/agents'), get('/api/link/adapters').catch(() => ({ adapters: [] })),
        api.fleetContract ? get('/api/link/fleet').catch(() => null) : Promise.resolve(null)]);
      st.fleet = fl && fl.fleet ? fl.fleet : null;
      st.agents = ag.agents || [];
      st.ready = new Map((ad.adapters || []).map((x) => [x.agent, x]));
    }
    async function refreshConv(cid) { if (cid) st.views.set(cid, await get(`/api/link/conversations/${encodeURIComponent(cid)}`)); }
    async function poll() {
      try {
        const [list, act] = await Promise.all([get('/api/link/conversations'), get('/api/link/activity?limit=1000')]);
        st.list = list.conversations || [];
        st.activity = act.activity || [];
        await refreshConv(st.current);
        if (api.collaborative && st.current) {
          const co = await get(`/api/link/conversations/${encodeURIComponent(st.current)}/collaborate`).catch(() => null);
          if (co) st.collab.set(st.current, co.collaboration);
        }
        st.health = st.health || true;
        st.error = null;
      } catch (e) { st.error = e.message; }
      const hash = JSON.stringify([st.list.map((c) => c.updated + c.state), st.activity.length && st.activity[st.activity.length - 1].at, st.current && (st.views.get(st.current) || {}).messages && st.views.get(st.current).messages.length,
        st.current && JSON.stringify(((st.views.get(st.current) || {}).approvals || []).map((a) => a.decision)), [...st.inflight.keys()], st.error,
        st.current && JSON.stringify(st.collab.get(st.current) || null)]);
      if (hash !== st.lastHash) { st.lastHash = hash; emit({ kind: 'update', conversationId: st.current }); }
    }

    const api = {
      source: 'live',
      live: true,
      get label() { return `Live · ${hosted && hosted.current ? hosted.current.label : 'Agent Link'}${st.healthInfo ? ' · pid ' + st.healthInfo.pid : ''}`; },
      fleetContract: false,
      collaborative: false,
      services: () => (hosted ? hosted.services : null),
      service: () => (hosted ? hosted.current : null),
      useService(id) { try { localStorage.setItem('aina.link.svc', id); } catch (e) { /* storage off */ } const u = new URL(location.href); u.searchParams.set('svc', id); u.searchParams.delete('conv'); location.href = u.href; },
      fleet: () => st.fleet,
      collab: (cid) => st.collab.get(cid) || null,
      async collaborate(cid, mode, agents) {
        const r = await call(`/api/link/conversations/${encodeURIComponent(cid)}/collaborate`, { method: 'POST', body: JSON.stringify(agents && agents.length ? { mode, agents } : { mode }) });
        if (r.status !== 202 && r.status !== 200) throw fail(r, mode === 'intro' ? 'Introductions round' : 'Peer round');
        st.collab.set(cid, r.body.collaboration);
        await poll();
        return r.body.collaboration;
      },
      /* Autonomous collaboration (Agent Link 1.6.0-auto, docs/CLAUDE-AUTO-COLLAB.md): offered only when /health says so.
         The GUI never sets budgets, concurrency or depth; it starts, pauses, resumes and stops, and shows what the run reports. */
      autoCollab: () => (st.healthInfo && st.healthInfo.autoCollab && st.healthInfo.autoCollab.enabled === true ? st.healthInfo.autoCollab : null),
      autoLive: (cid) => { const co = st.collab.get(cid); return !!(co && co.mode === 'auto' && (co.status === 'running' || co.status === 'paused')); },
      async startAuto(cid, objective, coordinator) {
        const r = await call(`/api/link/conversations/${encodeURIComponent(cid)}/collaborate`, { method: 'POST', body: JSON.stringify({ mode: 'auto', objective, coordinator }) });
        if (r.status !== 202 && r.status !== 200) throw fail(r, 'Start automatic collaboration');
        st.collab.set(cid, r.body.collaboration); await poll(); return r.body.collaboration;
      },
      async pauseCollab(cid) {
        const r = await call(`/api/link/conversations/${encodeURIComponent(cid)}/collaborate/pause`, { method: 'POST', body: '{}' });
        if (!r.ok) throw fail(r, 'Pause');
        st.collab.set(cid, r.body.collaboration); await poll(); return r.body.collaboration;
      },
      async resumeCollab(cid) {
        const r = await call(`/api/link/conversations/${encodeURIComponent(cid)}/collaborate/resume`, { method: 'POST', body: '{}' });
        if (r.status !== 202 && r.status !== 200) throw fail(r, 'Resume');
        st.collab.set(cid, r.body.collaboration); await poll(); return r.body.collaboration;
      },
      async stopCollab(cid) {
        const r = await call(`/api/link/conversations/${encodeURIComponent(cid)}/collaborate/stop`, { method: 'POST', body: '{}' });
        if (!r.ok) throw fail(r, 'Stop');
        st.collab.set(cid, r.body.collaboration);
        await poll();
        return r.body.collaboration;
      },
      /* Tool activity as the service reports it. Agent tool calls use the COLLECTIVE-TOOLS contract activity kinds
         (tool-call / tool-result / tool-refused / tool-denied, approvals kind "tool-call"); operator-approved
         artifact runs come from R0/R1's own execution path. Nothing is inferred from message text alone. */
      toolEvents(cid) {
        const v = st.views.get(cid) || {};
        const out = [];
        const byApproval = new Map();
        const shaToId = new Map((v.artifacts || []).map((a) => [a.sha256, a.id]));
        const row = (e, extra) => { const r = Object.assign({ key: e.approvalId || `${e.at}|${e.agent}|${e.tool}`, source: 'agent-tool', agent: e.agent, tool: e.tool, args: e.args, at: e.at,
          state: 'running', where: e.where || e.host || e.machine || e.workspace || null, artifacts: [], approvalId: e.approvalId || null }, extra || {}); out.push(r); if (r.approvalId) byApproval.set(r.approvalId, r); return r; };
        const stateOf = (exit) => (exit == null ? 'running' : exit === 0 ? 'completed' : 'failed');
        st.activity.filter((e) => e.conversation === cid && /^tool-/.test(e.kind)).forEach((e) => {
          let r = e.approvalId && byApproval.get(e.approvalId);
          if (e.kind === 'tool-ask') { if (!r) r = row(e, { state: 'awaiting approval', reason: e.reason }); return; }
          if (e.kind === 'tool-call') {
            if (!r) r = row(e);
            r.state = stateOf(e.exit); r.exit = e.exit; r.durationMs = e.durationMs; r.authorizedBy = e.authorizedBy || (e.approved ? 'operator approval' : null);
            r.artifacts = (e.artifacts || []).map((a) => (typeof a === 'string' ? a : a.id || shaToId.get(a.sha256))).filter(Boolean);
            r.open = true; return;
          }
          if (e.kind === 'tool-result') {
            r = r || [...out].reverse().find((x) => x.open && x.agent === e.agent && x.tool === e.tool && x.result == null) || row(e);
            r.result = e.stdout != null ? e.stdout : e.result; if (e.stderr) r.stderr = e.stderr;
            if (e.exit != null) { r.exit = e.exit; r.state = stateOf(e.exit); }
            r.open = false; return;
          }
          if (!r) r = row(e);
          r.state = e.kind === 'tool-refused' ? 'refused' : 'denied'; r.reason = e.reason || e.error || e.note || r.reason;
        });
        (v.approvals || []).filter((a) => a.kind === 'tool-call').forEach((a) => {
          let r = byApproval.get(a.id);
          if (!r) { let d = {}; try { d = JSON.parse(a.detail || '{}'); } catch (e) { /* free text */ } r = row({ at: a.at, agent: a.agentId, tool: a.tool || d.tool || a.subject, args: a.args || d.args, approvalId: a.id }, { state: 'awaiting approval' }); }
          if (a.decision === 'pending') r.state = 'awaiting approval';
          if (a.decision === 'denied') { r.state = 'denied'; r.reason = r.reason || a.note; }
        });
        const ev = evidence(cid);
        (v.approvals || []).filter((a) => a.kind === 'artifact-execution').forEach((a) => {
          const run = ev.ran.get(a.artifactId);
          const mine = run && run.approval.id === a.id ? run : null;
          const res = mine && (v.messages || []).find((m) => m.id === mine.messageId);
          const rec = st.executions.get(a.id);
          out.push({ key: a.id, source: 'operator-run', agent: a.requestedBy || a.agentId, requester: a.requestedBy, tool: 'Run artifact', target: a.artifactId, args: null, at: a.at,
            state: a.decision === 'pending' ? 'awaiting approval' : a.decision === 'denied' ? 'denied' : !res ? 'running' : mine.exit != null ? stateOf(mine.exit) : 'ran',
            where: 'Agent Link service host · local Python · isolated folder', exit: mine ? mine.exit : null, durationMs: rec ? rec.durationMs : null,
            result: rec && rec.stdout != null ? rec.stdout : res ? res.content : null, resultMessage: res ? res.id : null, approvalId: a.id, artifacts: [] });
        });
        return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
      },
      get error() { return st.error; },
      async init() {
        /* Hosted inside Aero: the harness bridge lists the configured Agent Link services and passes one through. */
        try {
          const r = await fetch('/api/agent-link/services', { cache: 'no-store' });
          if (r.ok) {
            const list = (await r.json()).services || [];
            const q = new URLSearchParams(location.search).get('svc');
            let saved = null; try { saved = localStorage.getItem('aina.link.svc'); } catch (e) { /* storage off */ }
            const pick = list.find((x) => x.id === q) || list.find((x) => x.id === saved && x.ok) || list.find((x) => x.ok);
            hosted = { services: list, current: pick || null };
            if (!pick) throw new Error(`No Agent Link service is answering: ${list.map((x) => `${x.label} ${x.url} — ${x.reason}`).join('; ')}`);
            root = `/agent-link-svc/${pick.id}`;
          }
        } catch (e) { if (hosted) throw e; }
        st.healthInfo = await get('/api/link/health');
        /* R1 fleet contract (roster machine/readiness, /fleet, collaborative mode) — used only when the service has it */
        const fl = await call('/api/link/fleet').catch(() => ({ ok: false }));
        api.fleetContract = !!fl.ok;
        api.collaborative = !!fl.ok;
        st.health = true;
        await refreshAgents();
        await poll();
        setInterval(poll, 2500);
        setInterval(() => refreshAgents().then(() => emit({ kind: 'state' })).catch(() => {}), 30000);
      },
      agents: () => st.agents.map(mapAgent),
      conversations: () => st.list.slice().sort((a, b) => String(b.updated).localeCompare(String(a.updated))).map(mapConvMeta),
      messages: (cid) => deriveMessages(cid),
      artifact(id) {
        for (const v of st.views.values()) {
          const a = (v.artifacts || []).find((x) => x.id === id);
          if (!a) continue;
          const cid = a.conversation || v.conversation.id;
          const ev = evidence(cid);
          const carrier = (v.messages || []).find((m) => m.id === a.messageId);
          const tool = ev.toolArt.get(a.sha256) || null;
          const run = ev.ran.get(a.id) || null;
          const origin = a.origin || '';
          /* producer, from structured records only: a tool run that wrote it, an approved execution that returned it,
             or (only when the activity record covers it and shows no tool) the model's own reply */
          let produced, nature;
          if (tool) { produced = 'tool'; nature = `written by ${tool.tool || 'a tool'} · tool execution`; }
          else if (origin === 'operator-approved' || (carrier && carrier.via === 'operator-approved')) { produced = 'tool'; nature = 'output of an approved execution'; }
          else if (/^tool:/.test(origin)) { produced = 'tool'; nature = 'tool output'; }
          else if (/^work:/.test(origin)) { produced = 'work'; nature = 'work file'; }
          else if (/^agent:/.test(origin)) {
            if (ev.covers(a.at)) { produced = 'model'; nature = 'generated by a model'; }
            else { produced = 'unknown'; nature = 'from the agent · producer not in the loaded activity record'; }
          } else { produced = 'operator'; nature = 'supplied by the operator'; }
          return { id: a.id, name: a.name, kind: a.kind, bytes: a.bytes, sha: (a.sha256 || '').slice(0, 12), sha256: a.sha256, conversationId: cid,
            from: origin.replace(/^(agent|tool|work):/, '').replace(/^operator-approved$/, (carrier && carrier.sender) || 'operator') || 'operator', origin: a.origin || null, at: a.at || null, file: a.file || null,
            produced, nature, tool: tool ? { name: tool.tool, agent: tool.agent, exit: tool.exit, approvalId: tool.approvalId } : null,
            run: run ? { approvalId: run.approval.id, exit: run.exit, messageId: run.messageId } : null,
            messageId: a.messageId, content: st.content.get(id) || null };
        }
        return null;
      },
      artifactsIn: (cid) => ((st.views.get(cid) || {}).artifacts || []).map((a) => api.artifact(a.id)),
      async artifactContent(id) {
        if (st.content.has(id)) return st.content.get(id);
        const r = await fetch(`${root}/api/link/artifacts/${encodeURIComponent(id)}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(`artifact ${id}: HTTP ${r.status}`);
        const t = await r.text();
        st.content.set(id, t);
        return t;
      },
      artifactUrl: (id) => `${root}/api/link/artifacts/${encodeURIComponent(id)}`,
      budget: (cid) => (st.views.get(cid) || {}).budget || null,
      busy: (cid) => busyAgent(cid),
      inflight: (cid) => st.inflight.get(cid) || null,
      ops(cid) {
        const KINDS = ['turn-start', 'turn', 'turn-error', 'turn-gated', 'message-refused', 'collab-start', 'collab-skip', 'collab-end', 'collab-stop', 'collab-error', 'collab-pause', 'collab-resume', 'collab-approval-wait', 'collab-turn-timeout', 'collab-auto-turn', 'handbook-composed', 'handbook-error', 'tool-call', 'tool-result', 'tool-refused', 'tool-denied'];
        /* in an automatic run, collab-turn-start carries WHY the agent was woken; show it as its own row */
        const list = st.activity.filter((e) => e.conversation === cid && (KINDS.includes(e.kind) || (e.kind === 'collab-turn-start' && e.mode === 'auto')))
          .map((e) => (e.kind === 'collab-turn-start' ? Object.assign({}, e, { kind: 'collab-auto-turn' }) : e));
        /* a finished turn replaces its turn-start */
        const out = [];
        list.forEach((e) => {
          if (e.kind !== 'turn-start') {
            const i = out.findIndex((o) => o.kind === 'turn-start' && o.agent === e.agent);
            if (i > -1 && (e.kind === 'turn' || e.kind === 'turn-error' || e.kind === 'turn-gated')) out.splice(i, 1);
          }
          out.push(e);
        });
        const inf = st.inflight.get(cid);
        if (inf && !out.some((o) => o.kind === 'turn-start' && o.agent === inf.agent)) out.push({ kind: 'turn-start', agent: inf.agent, at: inf.since, local: true });
        return out;
      },
      activity: () => st.activity.slice(),
      setCurrent(cid) { st.current = cid; refreshConv(cid).then(() => emit({ kind: 'update', conversationId: cid })).catch((e) => { st.error = e.message; emit({ kind: 'state' }); }); },
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

      /* LABS rooms (Collective Tools): offered only when the service's /health says it accepts mode "labs" */
      labs: () => (st.healthInfo && st.healthInfo.labs && st.healthInfo.labs.enabled === true ? st.healthInfo.labs : null),
      /* Doctrine R1 (HANDOFFS\DOCTRINE-R1-UI\docs\CONTRACT.md): offered only on a service Aero declares as the isolated
         Doctrine harness (bridge service flag `doctrine`, or ?doctrine=1 when served standalone). The service does not
         advertise it itself. The profile is a room property, written once at creation. */
      doctrine: () => !!((hosted && hosted.current && hosted.current.doctrine) || new URLSearchParams(location.search).get('doctrine') === '1'),
      async createConversation(topic, participants, mode, profile) {
        const body = { topic, participants };
        if (mode === 'labs') body.mode = 'labs';          // Standard = no mode field, exactly as before
        if (profile === 'compact') body.handbook = 'compact';
        else if (profile === 'full') body.handbook = 'full';   // Standard: no handbook field (contract: absent = shipped prompt)
        const r = await call('/api/link/conversations', { method: 'POST', body: JSON.stringify(body) });
        if (!r.ok) throw fail(r, 'Create conversation');
        /* contract: Standard and an unknown value look the same on the wire, so compare what was stored to what was asked */
        const c = r.body.conversation || {};
        const stored = c.handbook === 'compact' ? 'compact' : c.handbook === true ? 'full' : 'standard';
        const asked = profile === 'compact' || profile === 'full' ? profile : 'standard';
        await poll();
        if (api.doctrine() && stored !== asked) { const e = new Error(`Room ${c.id} was created, but the service stored the ${stored} profile, not ${asked}. Profiles cannot be changed later; open a new room.`); e.conversation = c; throw e; }
        return c;
      },
      async send(d) {
        const recipient = (d.recipients || [])[0];
        const body = { sender: 'operator', recipient, type: d.type || 'MESSAGE', content: d.content || '' };
        if (d.artifacts && d.artifacts.length) body.artifacts = d.artifacts.map((id) => ({ ref: id }));
        if (d.inReplyTo) body.replyTo = d.inReplyTo;
        const r = await call(`/api/link/conversations/${encodeURIComponent(d.conversationId)}/messages`, { method: 'POST', body: JSON.stringify(body) });
        if (!r.ok) throw fail(r, 'Send');
        await refreshConv(d.conversationId); await poll();
        return r.body.message;
      },
      async answer(qid, text) {
        const q = deriveMessages(st.current).find((m) => m.id === qid);
        if (!q) throw new Error('Question not found');
        return api.send({ conversationId: q.conversationId, recipients: [q.sender], type: 'MESSAGE', content: text, inReplyTo: qid });
      },
      async decide(approvalId, approve) {
        const r = await call(`/api/link/approvals/${encodeURIComponent(approvalId)}`, { method: 'POST',
          body: JSON.stringify({ decision: approve ? 'approve' : 'deny', note: approve ? 'Approved by the operator in the Aero Agent Link GUI.' : 'Denied by the operator in the Aero Agent Link GUI.' }) });
        if (!r.ok) throw fail(r, approve ? 'Approve' : 'Deny');
        /* execution records returned by the service for this decision (kept for this session) */
        const rec = r.body.toolExecution || r.body.execution;
        if (rec) st.executions.set(approvalId, rec);
        await refreshConv(st.current); await poll();
        return r.body;
      },
      /* One bounded agent turn. The operator decides when an agent speaks; nothing loops. */
      async turn(cid, agent) {
        if (st.inflight.has(cid)) throw new Error('A turn is already running in this conversation.');
        st.inflight.set(cid, { agent, since: new Date().toISOString() });
        emit({ kind: 'update', conversationId: cid });
        try {
          const r = await call(`/api/link/conversations/${encodeURIComponent(cid)}/turns`, { method: 'POST', body: JSON.stringify({ agent }) });
          if (r.status === 200 || r.status === 202) return r.body;
          throw fail(r, `${agent} turn`);
        } finally {
          st.inflight.delete(cid);
          await refreshConv(cid).catch(() => {}); await poll();
        }
      },
      /* Requests execution. With the backend's default gate this only creates an approval: nothing runs until approved. */
      async execute(cid, artifactId) {
        const r = await call(`/api/link/conversations/${encodeURIComponent(cid)}/execute`, { method: 'POST', body: JSON.stringify({ artifactId }) });
        if (!(r.status === 200 || r.status === 202)) throw fail(r, 'Request execution');
        await refreshConv(cid); await poll();
        return r.body;
      },
      async close(cid) {
        const r = await call(`/api/link/conversations/${encodeURIComponent(cid)}/close`, { method: 'POST', body: '{}' });
        if (!r.ok) throw fail(r, 'Close');
        await poll();
      },
      scenario: null
    };
    return api;
  };
})();
