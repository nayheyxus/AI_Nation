/* AI NATION AGENTS — AERO R2 · COMPACT QUICK START VIEW (live harness)
 *
 * A second shell over the SAME live runtime and UI state as the Workspace (app.js passes both in).
 * It owns no data: selected agent, model, session and conversation are whatever the shared session says.
 * Visual lineage: Quick Start R0 (titlebar, foil machine cards, route pills, glass thread, orb).
 *
 * Everything that needs authority stays reachable: an awaiting tool can be approved or denied here
 * with the same runner.authorize(); anything deeper links to that exact step in the Workspace.
 * R2: an awaiting action shows its actual proposed content or argv before either button is offered,
 *     machine cards print the real registry state, and the status line reports real elapsed time.
 */
window.AINA = window.AINA || {};
(function () {
  'use strict';
  const A = window.AINA;

  A.createCompactView = function (ctx) {
    const { runtime, ui, cur, displayState, esc, md, fmtTime, fmtDur, fmtBytes, pill, spill, portrait, modelOptions, toolSummary, ICON, STATE_LABEL, TOOL_LABEL, tools } = ctx;
    const { registry, agents, runner } = runtime;
    const ART = A.art;
    const $ = (s) => document.querySelector(s);
    const ICONS = {
      expand: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M9.5 2.5H13.5V6.5M13.5 2.5 9 7M6.5 13.5H2.5V9.5M2.5 13.5 7 9"/></svg>',
      plus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>',
      send: '<svg viewBox="0 0 16 16" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5"/></svg>',
      stop: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor"/></svg>',
      file: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M9.5 2H4v12h8V4.5z"/><path d="M9.5 2v2.5H12"/></svg>'
    };

    function machineCard(hostId, s) {
      const h = registry.listHosts().find((x) => x.id === hostId);
      if (!h) return '';
      const ms = registry.listModels().filter((m) => m.host === hostId && m.kind === 'chat');
      const best = ms.find((m) => m.state === 'RESIDENT') || ms[0];
      const st = best ? best.state : 'UNVERIFIED';
      const art = ART.machine(hostId);
      const live = ms.filter((m) => m.state === 'RESIDENT').length;
      const bound = s && registry.getModel(s.modelId) && registry.getModel(s.modelId).host === hostId;
      return `<button type="button" class="mcard ${art.theme} s-${st}" data-qs-host="${hostId}" aria-pressed="${!!bound}" title="${esc(best ? best.stateNote || '' : '')}">
        <span class="foil" aria-hidden="true"></span><span class="face">
          <span class="nm"><b>${esc(h.name.replace(' · M1', ''))}</b><span class="gem ${live ? '' : 'none'}">${live}</span></span>
          <span class="art"><img src="${art.src}" alt=""></span>
          <span class="type">${esc(art.kind)}</span>
          <span class="model">${esc(best ? best.name : 'no endpoint')}</span>
          <span class="stat"><span class="mem">${esc(best && best.ctx ? best.ctx / 1024 + 'k ctx' : best ? (best.tools === 'verified' ? 'native' : best.tools === 'unsupported' ? 'JSON' : 'unprobed') : '—')}</span><span class="st" data-fleet-word="${hostId}">${esc(st)}</span></span>
        </span></button>`;
    }

    /* R2: the operator must see what is being authorized. A compact summary cannot stand in for the
       actual file content or command arguments, so each awaiting action carries them verbatim. */
    function proposal(e) {
      const a = e.args || {};
      const bytes = (x) => new TextEncoder().encode(String(x || '')).length;
      if (e.tool === 'fs.write') {
        const body = typeof a.content === 'string' ? a.content : JSON.stringify(a, null, 2);
        return { label: 'Proposed file content', body, meta: `${a.path || ''} · ${bytes(body)} bytes` };
      }
      if (e.tool === 'python.run') return { label: 'Python source to execute', body: String(a.code || '(no code)'), meta: a.timeout_s ? `timeout ${a.timeout_s}s` : '' };
      if (e.tool === 'shell.run') {
        const argv = Array.isArray(a.argv) ? a.argv : [];
        return { label: 'Command (argv, no shell)', body: argv.map((x) => JSON.stringify(x)).join(' '), meta: `cwd ${a.cwd || '.'}${a.timeout_s ? ` · timeout ${a.timeout_s}s` : ''}` };
      }
      if (e.tool === 'fs.read' || e.tool === 'fs.list') return { label: 'Path', body: String(a.path || '.'), meta: '' };
      return { label: 'Arguments', body: JSON.stringify(a, null, 2), meta: '' };
    }

    /* Group contiguous tool + artifact events into one activity block. */
    function blocks(events) {
      const out = [];
      events.forEach((ev) => {
        if (ev.t === 'tool' || ev.t === 'artifact') {
          const last = out[out.length - 1];
          if (last && last.t === 'activity') last.items.push(ev); else out.push({ t: 'activity', items: [ev] });
        } else out.push(ev);
      });
      return out;
    }

    function activity(b, s) {
      const tl = b.items.filter((e) => e.t === 'tool');
      const arts = b.items.filter((e) => e.t === 'artifact');
      const waiting = tl.filter((e) => e.state === 'awaiting');
      const bad = tl.filter((e) => e.state === 'failed' || e.state === 'denied');
      const head = `<div class="act-head"><span class="act-n">${tl.length} tool call${tl.length === 1 ? '' : 's'}</span>
        <span class="act-chips">${tl.map((e) => `<span class="tchip t-${e.state}" title="${esc(e.tool + ' · ' + (TOOL_LABEL[e.state] || e.state) + ' · ' + toolSummary(e))}"><i></i>${esc(e.tool)}</span>`).join('')}</span>
        ${tl.length ? `<button type="button" class="act-more" data-expand-jump="${tl[tl.length - 1].id}" title="Open this step in the Workspace">details</button>` : ''}</div>`;
      const auth = waiting.map((e) => {
        const a = e.args || {};
        const target = a.path || (a.argv && a.argv.join(' ')) || (a.code ? 'Python snippet' : '');
        const live = runner.isAwaiting(s.id, e.id);
        const p = proposal(e);
        return `<div class="act-auth" id="qs-ev-${e.id}"><div class="aa-text"><b>Approval needed</b> <code>${esc(e.tool)}</code> → <code>${esc(target)}</code>
          ${e.reason ? `<small>${esc(e.reason)}</small>` : ''}</div>
          <div class="act-proposal"><div class="ap-head"><b>${esc(p.label)}</b><span>${esc(p.meta)}</span></div><pre class="ap-body">${esc(p.body)}</pre></div>
          ${live ? `<div class="aa-btns"><button type="button" class="qbtn deny" data-deny="${e.id}">Deny</button><button type="button" class="qbtn approve" data-approve="${e.id}">Approve once</button></div>`
            : '<div class="aa-btns"><small>No live run is waiting.</small></div>'}
          <button type="button" class="aa-inspect" data-expand-jump="${e.id}">Open this step in Workspace ↗</button></div>`;
      }).join('');
      const err = bad.map((e) => `<div class="act-err"><code>${esc(e.tool)}</code> ${esc(TOOL_LABEL[e.state] || e.state)} — ${esc(String(e.error || '').split('\n').pop().slice(0, 140))}</div>`).join('');
      const run = tl.some((e) => e.state === 'running') ? '<div class="act-run"><i></i></div>' : '';
      const files = arts.length ? `<div class="act-files">${arts.map((e) => `<button type="button" class="fchip" data-artifact="${e.id}">${ICONS.file}<span>${esc(e.path.split('/').pop())}</span><small>${fmtBytes(e.bytes)}</small></button>`).join('')}</div>` : '';
      return `<div class="qs-act ${waiting.length ? 'wait' : bad.length ? 'bad' : ''}">${head}${run}${auth}${err}${files}</div>`;
    }

    function message(ev, s) {
      if (ev.t === 'user') return `<div class="qmsg user">${md(ev.text)}</div>`;
      if (ev.t === 'assistant') {
        const a = agents.get(ev.agentId || s.agentId);
        const m = registry.getModel(ev.modelId || s.modelId);
        const glow = m ? ART.machine(m.host).theme : 'frost';
        const think = ev.thinking ? `<details class="qthink" data-think="${ev.id}" ${ui.openThink.has(ev.id) ? 'open' : ''}><summary>${ev.thinkingLive ? 'Reasoning…' : 'Reasoning'} <span>${ev.thinkMs ? fmtDur(ev.thinkMs) : ''}</span></summary><div>${md(ev.thinking)}</div></details>` : '';
        return `<div class="qmsg bot g-${glow}"><div class="src">${portrait(a, 'xs')}<b>${esc(a ? a.name : 'Assistant')}</b><span>${esc(m ? `${m.name} @ ${m.host}` : '')}</span>${ev.sim ? '<em class="sim">SIM</em>' : ''}${ev.partial ? '<em class="part">partial</em>' : ''}</div>
          ${think}${ev.thinkingLive ? '' : `<div class="body">${md(ev.text)}${ev.streaming ? '<span class="caret"></span>' : ''}</div>`}</div>`;
      }
      if (ev.t === 'status') return `<div class="qstatus s-${ev.state}"><span class="sdot"></span><b>${esc(STATE_LABEL[ev.state] || ev.state)}</b><span>${esc(ev.note || '')}</span></div>`;
      return '';
    }

    function renderThread(s, model, agent) {
      const el = $('#qsThread');
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
      if (!s) { el.innerHTML = ''; return; }
      if (s.kind === 'media') {
        el.innerHTML = `<div class="qempty"><span class="hero-card sm theme-gold"><span class="foil"></span><img src="${ART.media}" alt=""></span>
          <p><b>${esc(model ? model.name : 'Media')}</b> is a media capability — its job queue and parameters live in the Workspace.</p>
          <button type="button" class="glossy" data-action="expand">Open Media Studio</button></div>`;
      } else if (!s.events.length) {
        const ready = registry.isRunnable(model);
        el.innerHTML = `<div class="qempty"><span class="hero-card sm theme-${model ? ART.machine(model.host).theme : 'steel'}"><span class="foil"></span><img src="${ART.agent(agent)}" alt=""></span>
          <p>${ready ? `Ask <b>${esc(agent ? agent.name : 'the agent')}</b> anything. It runs on <b>${esc(model.name)}</b> @ ${esc(model.host)}.` : 'Pick a machine card that is <b>READY</b>.'}</p>
          ${ready ? `<div class="qsuggest">${(agent && agent.tools.some((t) => tools[t] && tools[t].authority === 'write') ? ['Write a script that parses REINS logs', 'Run the benchmark and make it fail'] : ['Which nodes can take work tonight?', 'Check the workspace for stale endpoints']).map((t) => `<button type="button" data-suggest="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}</div>`;
      } else {
        el.innerHTML = blocks(s.events).map((b) => b.t === 'activity' ? activity(b, s) : message(b, s)).join('');
      }
      if (ui.qsLast !== ui.sessionId || near) el.scrollTop = el.scrollHeight;
      ui.qsLast = ui.sessionId;
    }

    function render() {
      const { s, model, agent } = cur();
      const st = displayState(s);
      const running = s && runner.isRunning(s.id);
      const tl = s ? s.events.filter((e) => e.t === 'tool') : [];
      const waiting = tl.filter((e) => e.state === 'awaiting').length;
      const host = model && registry.listHosts().find((h) => h.id === model.host);
      /* R3b: every physical machine in the live registry gets a card; the strip scrolls sideways. */
      const allHosts = registry.listHosts();
      const fleet = allHosts;
      const others = [];

      $('#qsCards').innerHTML = fleet.map((h) => machineCard(h.id, s)).join('');
      $('#qsRoutes').innerHTML = s && s.kind === 'media' ? '<span class="route off" aria-checked="true">Media Studio</span>'
        : agents.list().map((a) => `<button type="button" class="route" role="radio" aria-checked="${!!(agent && agent.id === a.id)}" data-agent="${a.id}" ${running ? 'disabled' : ''}>${portrait(a, 'xs')}${esc(a.name)}</button>`).join('');
      $('#qsIdentity').innerHTML = model
        ? `<span class="qi-model">${esc(model.name)}</span><span class="qi-host">@ ${esc(model.host)}${host ? ' · ' + esc(host.addr) : ''}</span>${pill(model.state)}
           <label class="qi-pick" title="Any model in the fleet"><span class="sr">Model</span><select id="qsModel" ${running ? 'disabled' : ''}>${modelOptions(s && s.modelId)}</select></label>`
        : '<span class="qi-host">No model bound</span>';
      $('#qsFleetNote').textContent = others.length ? `+ ${others.join(', ')} in the Workspace` : '';

      /* running / task indicator */
      const done = tl.filter((e) => ['ok', 'failed', 'denied', 'cancelled'].includes(e.state)).length;
      const t0 = s && s.events[0] ? Date.parse(s.events[0].at) : null;
      const t1 = s && s.events.length ? Date.parse(s.events[s.events.length - 1].at) : null;
      /* Elapsed is real task time: it moves only while the run is live, then freezes at the last event. */
      const elapsed = running && t0 ? Date.now() - t0 : t0 && t1 ? Math.max(0, t1 - t0) : null;
      /* R2: report the dialect that was actually negotiated. Before a probe or a real tool turn there
         is no dialect to claim, so say so instead of predicting the JSON fallback. */
      const dialect = tl.length ? (tl[tl.length - 1].dialect || '—')
        : !model ? '—'
        : model.tools === 'verified' ? 'native tools'
        : model.tools === 'unsupported' ? 'JSON actions (fallback)'
        : 'dialect unprobed';
      $('#qsTask').className = `qs-task s-${st}`;
      $('#qsTask').innerHTML = `<span class="sdot"></span><b>${esc(STATE_LABEL[st] || st)}</b>
        <span>${running ? (waiting ? `waiting for your approval · step ${done + 1}` : `step ${done + 1} · ${esc(agent ? agent.name : '')} working`) : esc(s ? s.title : '')}</span>
        ${tl.length || elapsed != null ? `<span class="qt-count">${tl.length ? `${done}/${tl.length} tools` : ''}${tl.length && elapsed != null ? ' · ' : ''}${elapsed != null ? fmtDur(elapsed) : ''}</span>` : ''}`;

      renderThread(s, model, agent);

      /* composer */
      const ok = s && s.kind === 'chat' && registry.isRunnable(model);
      const input = $('#qsInput');
      input.disabled = !ok || running;
      input.placeholder = running ? 'Running — the orb stops it…' : ok ? `Message ${agent ? agent.name : 'agent'}…  Enter sends · Shift+Enter new line` : s && s.kind === 'media' ? 'Media jobs are queued in the Workspace' : `${model ? model.name + ' is ' + model.state : 'No model'} — pick a READY card`;
      const send = $('#qsSend');
      send.disabled = !running && !ok;
      send.classList.toggle('stop', !!running);
      send.innerHTML = running ? ICONS.stop : ICONS.send;
      send.setAttribute('aria-label', running ? 'Stop' : 'Send');
      const grant = s && s.authorizeWrites;
      $('#qsModeTag').textContent = registry.source === 'live' ? 'LIVE' : 'SIMULATED';
      $('#qsFoot').innerHTML = `<span>${registry.source === 'live' ? 'Live harness' : '<em class="sim">SIMULATED</em>'} · <b>${esc(dialect)}</b> · writes ${grant ? '<b class="g-on">granted</b>' : 'ask'} · commands always ask</span>
        <button type="button" class="linkbtn" data-action="new">New chat</button>`;
    }

    function autosize() { const t = $('#qsInput'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 130) + 'px'; }
    $('#qsInput').addEventListener('input', autosize);
    return { render };
  };
})();
