/* AI NATION LABS — WAR ROOM (R0 final) · FIXTURE replay renderer (MODULE API: war-room-live.js).
 * PROJECT MERIDIANA · USSR vs NATO, 1962-style crisis over an island in the Sable Sea.
 * Two screens: CHOOSE YOUR SEAT (flags + AI player per seat) and the ROOM (world stage, clock,
 * meters, stations, wire, ADD EVENT, branches, after-action with WHO KNEW WHAT WHEN).
 * Everything replays a RECORDED FIXTURE from the standalone War Room R0 module. No engine runs here.
 * Seat = whose eyes you borrow: the page applies the module's visibility rules to the recording.
 */
(function (root) {
  'use strict';
  const L = root.AINationLabs, FMF = root.FutureModuleFacade, FL = root.AINationWarFlags;
  const { esc, chip, btn, fmt } = L;
  const SEATS = ['WEST', 'EAST', 'MERIDIANA', 'GM'];
  const STRATEGIC = ['WEST', 'EAST', 'MERIDIANA'];
  const SEAT = {
    WEST: { bloc: 'NATO', side: 'Western bloc', future: 'DESKTOP', short: 'NATO' },
    EAST: { bloc: 'USSR', side: 'Eastern bloc', future: 'MSI', short: 'USSR' },
    MERIDIANA: { bloc: 'MERIDIANA', side: 'Island government', future: 'MAC', short: 'MERIDIANA' },
    GM: { bloc: 'WORLD', side: 'Umpire · game master', future: 'X1', short: 'UMPIRE' }
  };
  const DEMO_WHY = 'FIXTURE replay selected. This recording cannot run, inject or fork anything; switch SOURCE to MODULE API to play against the module.';
  const INJECT_WHY = 'FIXTURE replay. With MODULE API this is POST /api/labs/r0/war-room/games/{id}/inject. Nothing is sent from a fixture.';
  const FORK_WHY = 'FIXTURE replay. With MODULE API this is POST /api/labs/r0/war-room/games/{id}/fork. The fork shown here was recorded.';

  /* ---------------- data helpers (pure) ---------------- */
  function branchOf(s, id) { return s.branches[id] || s.branches.main; }
  function seriesAt(s, bid, t) {
    const b = branchOf(s, bid);
    if (t < 0) return b.initial;
    return b.series.find((x) => x.turn === t) || s.branches.main.series.find((x) => x.turn === t) || null;
  }
  function turnAt(s, bid, t) {
    const b = branchOf(s, bid);
    if (b.inherits_turns_before != null && t < b.inherits_turns_before) return s.branches.main.turns.find((x) => x.turn === t) || null;
    return b.turns.find((x) => x.turn === t) || null;
  }
  function maxTurn(s, bid) { const b = branchOf(s, bid); return b.series.length ? b.series[b.series.length - 1].turn : 0; }

  /* Visibility, as the module defines it: PUBLIC and RUMOR to all; FACTION / SECRET_ORDER to the actor;
   * PRIVATE_INTEL to recipients; GM_ONLY to the GM. The GM implicitly sees everything. */
  const canSee = {
    order: (seat, o) => seat === 'GM' || o.actor === seat,
    intel: (seat, m) => seat === 'GM' || m.to === seat,
    outcome: (seat, m) => seat === 'GM' || m.to === seat,
    decision: (seat, d) => seat === 'GM' || d.actor === seat,
    rolls: (seat) => seat === 'GM',
    standing: (seat, actor, field) => seat === 'GM' || seat === actor || field === 'credibility' || (actor === 'MERIDIANA' && field === 'legitimacy')
  };

  /* WHO KNEW WHAT WHEN: every covert thread (secret orders grouped by actor + type + intent) against
   * every observer, turn by turn. Knowledge comes only from recorded events: the order itself
   * (originator), an intel report naming the operation type and actor (trace), or a public rumor. */
  function knowledge(s, bid) {
    const last = maxTurn(s, bid);
    const threads = new Map();
    for (let t = 0; t <= last; t++) {
      const T = turnAt(s, bid, t); if (!T) continue;
      for (const o of T.orders) {
        const k = o.actor + '|' + o.type + '|' + o.intent;
        if (!threads.has(k)) threads.set(k, { key: k, actor: o.actor, type: o.type, secrecy: o.secrecy, intent: o.intent, turns: [] });
        threads.get(k).turns.push(t);
      }
    }
    const rows = [...threads.values()].map((th) => {
      const cells = [];
      for (let t = 0; t <= last; t++) {
        const T = turnAt(s, bid, t);
        const cell = {};
        for (const obs of STRATEGIC) {
          let k = null;
          if (obs === th.actor) k = th.turns.includes(t) ? { kind: 'origin' } : null;
          else if (T && th.turns.includes(t)) {
            const re = new RegExp('traces of an? ' + th.type.toLowerCase() + ' operation, likely by ' + th.actor, 'i');
            const tr = T.intel.find((m) => m.to === obs && re.test(m.text));
            const ru = T.rumors.find((r) => new RegExp('an? ' + th.type.toLowerCase() + ' operation by ' + th.actor, 'i').test(r.text));
            if (tr) k = { kind: 'trace', cred: tr.credibility, id: tr.id };
            else if (ru) k = { kind: 'rumor', id: ru.id };
          }
          cell[obs] = k;
        }
        cells.push(cell);
      }
      const first = {};
      for (const obs of STRATEGIC) {
        if (obs === th.actor) continue;
        const tr = cells.findIndex((c) => c[obs] && c[obs].kind === 'trace');
        const ru = cells.findIndex((c) => c[obs] && c[obs].kind === 'rumor');
        first[obs] = { trace: tr, rumor: ru };
      }
      return Object.assign({}, th, { cells, first });
    });
    return { rows, last };
  }

  /* ---------------- shared bits ---------------- */
  const actorOf = (s, id) => s.scenario.actors[id];
  function seatTag(s, id, small) {
    const a = actorOf(s, id);
    return `<span class="seat-tag${small ? ' sm' : ''}">${FL.flag(id, 'ft')}<span><b>${esc(SEAT[id].bloc)}</b> <span class="cn">${esc(a.codename)}</span></span></span>`;
  }
  function stamp(word, cls) { return `<span class="stamp ${cls || ''}" aria-hidden="true">${esc(word)}</span>`; }

  /* ================= SCREEN 1 · CHOOSE YOUR SEAT ================= */
  function renderSelect(F, ui) {
    const s = F.scene(), sc = s.scenario, tr = F.truth();
    const cards = SEATS.map((id, i) => {
      const a = actorOf(s, id), on = ui.pick === id;
      const persona = a.persona === 'scripted-gm' ? 'scripted GM fixture' : 'scripted · ' + a.persona;
      return `<li class="seat seat-${id.toLowerCase()}${on ? ' is-pick' : ''}" data-seat="${id}">
        <button type="button" class="seat-flag" data-act="pick" data-arg="${id}" aria-pressed="${on}" tabindex="${on ? 0 : -1}"
          aria-label="${esc(SEAT[id].bloc)} — ${esc(a.codename)}. ${esc(a.name)}. ${id === 'GM' ? 'Sees everything.' : 'Sees only its own traffic.'}">
          <span class="pole" aria-hidden="true"></span>${FL.flag(id, 'fbig')}</button>
        <div class="seat-body">
          <span class="seat-no mono">SEAT ${i + 1}</span>
          <h2 class="seat-bloc">${esc(SEAT[id].bloc)}</h2>
          <span class="seat-cn">${esc(a.codename)}</span>
          <span class="seat-name">${esc(a.name)} · ${esc(SEAT[id].side)}</span>
          <p class="seat-brief">${esc(a.briefing)}</p>
          <fieldset class="seat-ai"><legend class="silk">AI PLAYER</legend>
            <label class="ai-opt"><input type="radio" name="ai-${id}" checked> <span><b>RECORDED</b> ${esc(persona)}</span> <span class="st t-sim"><i aria-hidden="true">◫</i>FIXTURE</span></label>
            <label class="ai-opt off"><input type="radio" name="ai-${id}" disabled> <span><b>REINS MODEL</b> on ${esc(SEAT[id].future)}</span> <span class="st t-wait"><i aria-hidden="true">◌</i>FUTURE PLACEMENT</span></label>
            <label class="ai-opt off"><input type="radio" name="ai-${id}" disabled> <span><b>HUMAN</b> operator at this seat</span> <span class="st t-wait"><i aria-hidden="true">◌</i>FUTURE</span></label>
          </fieldset>
          <p class="seat-sees">${id === 'GM' ? '<b>Omniscient.</b> Every secret order, every roll.' : '<b>Fog of war.</b> Own orders and intel; rivals redacted.'}</p>
          <button type="button" class="take" data-act="seat" data-arg="${id}">${id === 'GM' ? 'WATCH AS UMPIRE' : 'TAKE THIS SEAT'} <span aria-hidden="true">→</span></button>
        </div></li>`;
    }).join('');
    return `<section class="sel" aria-labelledby="sel-h">
      <div class="sel-head">
        <div class="sel-t"><span class="exercise" aria-label="Exercise, recorded fixture">EXERCISE · EXERCISE · EXERCISE</span>
          <h1 id="sel-h" class="sel-h">${esc(sc.name)}</h1>
          <p class="sel-sub mono">SABLE SEA · 1962 · USSR vs NATO · ${sc.max_turns} TURNS · SEED ${esc(sc.seed)}</p></div>
        <div class="sel-brief paper"><span class="paper-h">BRIEFING · ALL SEATS</span><p>${esc(sc.narrative)}</p>
          <ul>${branchOf(s, 'main').initial.facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
          <p class="paper-foot">${esc(tr.provenance.label)} · ${esc(sc.leader)} holds Port Aurelia.</p>${stamp('RECORDED', 'st-rec')}</div>
      </div>
      <h2 class="sel-q">CHOOSE YOUR SEAT</h2>
      <p class="sel-qs">Each seat is played by an AI. Today every seat is the recorded scripted player; REINS models are a future placement. Your seat decides what you are allowed to see.</p>
      <ol class="seats" id="seats" aria-label="Seats">${cards}</ol>
      <div class="roster mono" aria-label="Recorded roster">ROSTER · ${SEATS.map((id) => `${esc(SEAT[id].short)} ← ${esc(actorOf(s, id).persona)}`).join(' · ')} · <span class="faint">future placement is illustrative; REINS is not involved</span></div>
    </section>`;
  }

  /* ================= SCREEN 2 · THE ROOM ================= */
  function gauge(label, v, opts) {
    const a = (x) => Math.PI * (1 - x / 100);
    const P = (x, r) => [60 + r * Math.cos(a(x)), 62 - r * Math.sin(a(x))];
    const arc = (x0, x1, r) => { const [ax, ay] = P(x0, r), [bx, by] = P(x1, r); return `M${ax.toFixed(1)} ${ay.toFixed(1)} A${r} ${r} 0 0 1 ${bx.toFixed(1)} ${by.toFixed(1)}`; };
    const ticks = Array.from({ length: 11 }, (_, i) => { const [x1, y1] = P(i * 10, 44), [x2, y2] = P(i * 10, i % 5 ? 40 : 37); return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`; }).join('');
    const zone = opts.zone === 'high' ? arc(opts.th, 100, 47) : arc(0, opts.th, 47);
    const deg = -90 + (v / 100) * 180;
    const word = opts.zone === 'high' ? (v >= opts.th ? opts.zoneWord : v >= opts.th - 25 ? 'ELEVATED' : 'GUARDED') : (v <= opts.th ? opts.zoneWord : v <= opts.th + 20 ? 'FRAGILE' : 'HOLDING');
    return `<figure class="gauge g-${opts.cls}" role="img" aria-label="${esc(label)} ${v} of 100, ${esc(word)}. ${esc(opts.zoneWord)} at ${opts.zone === 'high' ? '≥' : '≤'} ${opts.th}.">
      <svg viewBox="0 0 120 74" aria-hidden="true"><path d="${arc(0, 100, 47)}" class="g-track"/><path d="${zone}" class="g-zone"/><g class="g-ticks">${ticks}</g>
        <g class="g-needle" style="transform: rotate(${deg}deg)"><line x1="60" y1="62" x2="60" y2="22"/></g><circle cx="60" cy="62" r="4" class="g-hub"/></svg>
      <figcaption><span class="silk">${esc(label)}</span><span class="g-v mono">${v}</span><span class="g-w">${esc(word)}</span><span class="g-th mono faint">${esc(opts.zoneWord)} ${opts.zone === 'high' ? '≥' : '≤'} ${opts.th}</span></figcaption></figure>`;
  }

  function clock(t, last, phase) {
    const deg = (t / 8) * 300 - 150;
    const marks = Array.from({ length: 9 }, (_, i) => { const a = ((i / 8) * 300 - 150) * Math.PI / 180; return `<text x="${(50 + 36 * Math.sin(a)).toFixed(1)}" y="${(53 - 36 * Math.cos(a)).toFixed(1)}" text-anchor="middle" class="ck-n">${i}</text>`; }).join('');
    return `<figure class="clock" role="img" aria-label="World clock: turn ${t} of 8, ${esc(phase)}">
      <svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46" class="ck-face"/><circle cx="50" cy="50" r="42" class="ck-ring"/>${marks}
        <g class="ck-hand" style="transform: rotate(${deg}deg)"><line x1="50" y1="54" x2="50" y2="20"/></g><circle cx="50" cy="50" r="3.5" class="ck-hub"/></svg>
      <figcaption><span class="silk">WORLD CLOCK</span><span class="flip mono" aria-hidden="true"><b>${String(t).padStart(2, '0')}</b><i>/</i><b>08</b></span><span class="ck-ph mono">${esc(phase)}</span></figcaption></figure>`;
  }

  function stageMap(s, ui, T, w) {
    const lean = w.leaning;
    const pin = (x, y, label, cls) => `<g class="pin ${cls || ''}" transform="translate(${x},${y})"><circle r="3.2"/><text x="7" y="3.5">${esc(label)}</text></g>`;
    const recon = (ui.turn >= 0) ? `<g class="recon"><path d="M120 70 C 190 80 250 104 300 128" class="track"/><g transform="translate(300,128)"><path d="M-6 -6 L6 6 M6 -6 L-6 6" class="lost"/></g><text x="230" y="98" class="mk-t">RECON AIRCRAFT LOST · T0</text></g>` : '';
    const survey = `<g class="survey"><circle cx="452" cy="232" r="4"/><circle cx="452" cy="232" r="13" class="ring"/><text x="468" y="236" class="mk-t">SURVEY · PROJECT MERIDIANA</text></g>`;
    const rumor = T && T.rumors.length ? `<g class="rumors"><text x="112" y="${292 - Math.min(T.rumors.length, 4) * 12}" class="rm-h">RUMORS · UNVERIFIED</text>${T.rumors.slice(0, 4).map((r, i) => `<text x="112" y="${304 - (Math.min(T.rumors.length, 4) - i) * 12}" class="rm-t">? ${esc(r.text.replace(/^Rumors swirl of an? /, '').replace(/ near Meridiana\.?$/, ''))}</text>`).join('')}</g>` : '';
    return `<svg class="map" viewBox="0 0 640 340" role="img" aria-labelledby="map-t"><title id="map-t">Plotting table, Sable Sea. Meridiana and Port Aurelia between the NATO approaches (west) and the Soviet shelf (east). Leaning ${lean} of 100 toward the East.</title>
      <defs><pattern id="wr-grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0 H0 V40" fill="none" class="grid"/></pattern></defs>
      <rect width="640" height="340" class="sea"/><rect width="640" height="340" fill="url(#wr-grid)"/>
      ${[1, 2, 3, 4, 5, 6, 7].map((i) => `<text x="${i * 80}" y="12" class="lat" text-anchor="middle">${i * 2}°E</text>`).join('')}
      <path d="M0 0 H70 C 92 40 60 80 84 120 C 102 160 70 210 92 260 C 104 300 78 320 86 340 H0Z" class="land west"/>
      <path d="M640 0 H560 C 540 46 586 96 558 140 C 534 182 584 230 556 270 C 540 300 566 322 556 340 H640Z" class="land east"/>
      <text x="14" y="330" class="coast">NATO APPROACHES</text><text x="626" y="330" class="coast" text-anchor="end">SOVIET SHELF</text>
      <g transform="translate(18,22)">${FL.flag('WEST', 'mapflag')}</g><g transform="translate(584,22)">${FL.flag('EAST', 'mapflag')}</g>
      <circle cx="330" cy="186" r="70" class="range"/><circle cx="330" cy="186" r="120" class="range"/>
      <path d="M286 190 l12 -20 l20 -6 l12 -15 l22 6 l14 16 l20 3 l-4 20 l-18 14 l-26 3 l-16 13 l-22 -7 z" class="land isle"/>
      ${pin(330, 186, 'PORT AURELIA', 'cap')}${pin(316, 168, '', 'leg w')}${pin(344, 168, '', 'leg e')}
      <text x="330" y="236" class="isle-t" text-anchor="middle">MERIDIANA</text>
      ${recon}${survey}${rumor}
    </svg>`;
  }

  function leanScale(v) {
    return `<div class="lean" role="img" aria-label="Meridiana leaning ${v} of 100: 0 firmly NATO, 100 firmly USSR">
      <span class="lean-end">${FL.flag('WEST', 'ft')}NATO</span>
      <span class="lean-bar"><span class="lean-mid" aria-hidden="true"></span><span class="lean-needle" style="left:${v}%"><b class="mono">${v}</b></span></span>
      <span class="lean-end">USSR${FL.flag('EAST', 'ft')}</span></div>`;
  }

  function scrubber(s, ui) {
    const last = maxTurn(s, ui.branch);
    const b = branchOf(s, ui.branch);
    return `<div class="scrub" role="group" aria-label="Turn"><span class="silk">TURN</span><div class="scrub-t" id="scrub">${Array.from({ length: last + 1 }, (_, t) => {
      const on = t === ui.turn, fk = b.inherits_turns_before != null && t === b.inherits_turns_before;
      return `<button type="button" data-act="turn" data-arg="${t}" aria-pressed="${on}" tabindex="${on ? 0 : -1}" class="${fk ? 'fk' : ''}${b.inherits_turns_before != null && t < b.inherits_turns_before ? ' inh' : ''}">T${t}${fk ? '<i aria-label="fork point">⑂</i>' : ''}</button>`;
    }).join('')}</div><span class="faint mono">← → · end-of-turn state (RESOLUTION)</span></div>`;
  }

  function stationStanding(s, seat, id, w) {
    const st = w.standings[id] || {};
    const f = id === 'MERIDIANA' ? ['influence', 'legitimacy', 'assets'] : ['influence', 'credibility', 'assets'];
    return `<dl class="stand">${f.map((k) => canSee.standing(seat, id, k)
      ? `<div><dt>${k.toUpperCase()}</dt><dd class="mono">${st[k] == null ? '—' : st[k]}</dd></div>`
      : `<div class="redact"><dt>${k.toUpperCase()}</dt><dd><span class="bar" aria-hidden="true"></span><span class="sr">classified</span></dd></div>`).join('')}</dl>`;
  }

  function msgCard(kind, m, s) {
    const a = s.scenario.actors;
    if (kind === 'order') return `<li><button type="button" class="card paper" data-act="msg" data-arg="${esc(m.id)}"><span class="paper-h">${m.secrecy === 'DENIABLE' ? 'DENIABLE' : 'TOP SECRET'} // ${esc(a[m.actor].codename)} EYES ONLY</span>
      <span class="card-b"><b>${esc(m.type)}</b> → ${esc(m.target)} · risk ${esc(m.risk)}</span><span class="card-t">${esc(m.intent)}</span>
      <span class="card-cover">COVER STORY: “${esc(m.cover)}”</span>${stamp(m.secrecy === 'DENIABLE' ? 'DENIABLE' : 'SECRET ORDER', 'st-red')}<span class="card-id mono">${esc(m.id)} · ${esc(m.hash)}</span></button></li>`;
    if (kind === 'intel') return `<li><button type="button" class="card paper intel" data-act="msg" data-arg="${esc(m.id)}"><span class="paper-h">INTELLIGENCE REPORT // ${esc(a[m.to].codename)}</span>
      <span class="card-t">${esc(m.text)}</span><span class="cred" aria-label="credibility ${m.credibility} percent"><span style="width:${m.credibility}%"></span><b class="mono">CRED ${m.credibility}%</b></span>
      ${stamp(m.credibility >= 60 ? 'GRADE B' : m.credibility >= 35 ? 'GRADE C' : 'GRADE E', m.credibility >= 60 ? 'st-ink' : 'st-red')}<span class="card-id mono">${esc(m.id)} · ${esc(m.hash)}</span></button></li>`;
    if (kind === 'outcome') return `<li><button type="button" class="card dark" data-act="msg" data-arg="${esc(m.id)}"><span class="silk">PRIVATE OUTCOME</span><span class="card-t">${esc(m.text)}</span><span class="card-id mono">${esc(m.id)}</span></button></li>`;
    return '';
  }

  function station(s, ui, id, T, w) {
    const a = actorOf(s, id), seat = ui.seat;
    const mine = seat === id;
    const head = `<div class="stn-h">${FL.flag(id, 'fst')}<div class="stn-id"><span class="stn-bloc">${esc(SEAT[id].bloc)}</span><span class="stn-cn">${esc(a.codename)}</span>
      <span class="stn-nm">${esc(a.name)}</span></div>${mine ? '<span class="you mono">YOUR SEAT</span>' : ''}</div>
      <div class="stn-badges"><span class="st t-sim"><i aria-hidden="true">◫</i>AI · ${esc(a.persona)} · FIXTURE</span><span class="st t-wait"><i aria-hidden="true">◌</i>FUTURE PLACEMENT · ${esc(SEAT[id].future)}</span></div>`;
    if (id === 'GM') {
      const rolls = T ? T.rolls : [];
      const body = canSee.rolls(seat)
        ? `<ol class="rolls">${rolls.map((r) => `<li class="${r.success ? 'ok' : 'no'}"><span class="mono">${esc(r.actor)} ${esc(r.type)}</span><span class="dice mono" aria-label="roll ${r.roll} against ${r.target}">${r.roll}<i>/</i>${r.target}</span>${chip(r.success ? 'PASS' : 'FAIL', r.success ? 'SUCCESS' : 'FAILED')}<span class="faint">${esc(r.effect || '')}</span></li>`).join('')}</ol>`
        : `<div class="redacted" role="note"><span class="bar w80"></span><span class="bar w60"></span><span class="bar w70"></span><p><b>${rolls.length} adjudication rolls</b> — GM ONLY. Not visible to ${esc(SEAT[seat].bloc)}.</p></div>`;
      return `<section class="wst wst-gm" aria-label="GM station">${L.screws()}${head}<div class="stn-sec"><span class="silk">ADJUDICATION · SERVER RNG · T${ui.turn}</span>${body}</div>
        <p class="stn-note faint">The GM may not declare a winner; the scenario rules compute the end state.</p></section>`;
    }
    const dec = T ? T.decisions.find((d) => d.actor === id) : null;
    const orders = T ? T.orders.filter((o) => o.actor === id) : [];
    const intel = T ? T.intel.filter((m) => m.to === id) : [];
    const outs = T ? T.outcomes.filter((m) => m.to === id) : [];
    const visible = [...orders.filter((o) => canSee.order(seat, o)).map((o) => msgCard('order', o, s)), ...intel.filter((m) => canSee.intel(seat, m)).map((m) => msgCard('intel', m, s)),
      ...outs.filter((m) => canSee.outcome(seat, m)).map((m) => msgCard('outcome', m, s))];
    const hidden = orders.length + intel.length + outs.length - visible.length;
    const est = dec && canSee.decision(seat, dec) ? `<div class="est"><span class="silk">SITUATION ESTIMATE · T${ui.turn}</span><p>${esc(dec.assessment)}</p></div>`
      : dec ? `<div class="est redacted-line"><span class="silk">SITUATION ESTIMATE</span><p><span class="bar w70"></span> <span class="sr">redacted</span></p></div>` : '';
    return `<section class="wst wst-${id.toLowerCase()}${mine ? ' mine' : ''}" aria-label="${esc(SEAT[id].bloc)} station">${L.screws()}${head}${stationStanding(s, seat, id, w)}${est}
      <div class="stn-sec"><span class="silk">CLASSIFIED TRAFFIC · T${ui.turn}</span>
        ${visible.length ? `<ul class="cards">${visible.join('')}</ul>` : ''}
        ${hidden ? `<div class="redacted" role="note"><span class="bar w80"></span><span class="bar w50"></span><p><b>${hidden} item${hidden > 1 ? 's' : ''} redacted</b> — not visible to ${esc(SEAT[seat].bloc)}.</p></div>` : ''}
        ${!visible.length && !hidden ? '<p class="faint mono">No traffic this turn.</p>' : ''}</div></section>`;
  }

  function wire(s, ui, T) {
    const items = T ? [].concat(
      T.injections.map((x) => ({ k: 'inj', t: x.text, id: x.id, ph: x.phase, src: x.source })),
      T.facts.map((x) => ({ k: 'fact', t: x.text, id: x.id, ph: x.phase })),
      T.public.map((x) => ({ k: 'pub', t: x.text, id: x.id, ph: x.phase })),
      T.rumors.map((x) => ({ k: 'rum', t: x.text, id: x.id, ph: x.phase }))).sort((a, b) => a.id.localeCompare(b.id)) : [];
    const lab = { inj: 'OPERATOR INJECT', fact: 'WORLD', pub: 'STATEMENT', rum: 'RUMOR · UNVERIFIED' };
    return `<section class="wire" aria-labelledby="wire-h">${L.screws()}<div class="wire-h"><h2 id="wire-h">AURELIA WIRE</h2><span class="mono">PUBLIC TIMELINE · T${ui.turn} · ${items.length} items · everyone sees this</span></div>
      <ol class="wire-l">${items.map((x) => `<li class="w-${x.k}"><span class="w-k mono">${lab[x.k]}${x.k === 'inj' && x.src === 'engine' ? ' · ENGINE' : ''}</span><span class="w-t">${esc(x.t)}</span><span class="w-id mono faint">${esc(x.id)} · ${esc(x.ph)}</span></li>`).join('') || '<li class="faint mono">Quiet on the wire.</li>'}</ol></section>`;
  }

  function addEvent(s, ui) {
    const inj = [];
    for (let t = 0; t <= maxTurn(s, ui.branch); t++) { const T = turnAt(s, ui.branch, t); if (T) T.injections.filter((x) => x.source === 'player').forEach((x) => inj.push(x)); }
    return `<section class="fp wr-add" aria-labelledby="add-h">${L.screws()}<div class="fp-h"><h2 id="add-h">Add event</h2><span class="silk">OPERATOR INJECT · DRAFT ONLY</span></div>
      <label class="silk" for="add-text">EVENT TEXT</label><textarea id="add-text" rows="2" placeholder="e.g. A Soviet trawler is sighted off Port Aurelia."></textarea>
      <div class="add-row" role="radiogroup" aria-label="Visibility"><label><input type="radio" name="vis" checked> PUBLIC</label><label><input type="radio" name="vis"> SECRET TO ACTOR</label><label><input type="radio" name="vis"> GM ONLY</label></div>
      <div class="acts">${btn({ label: 'Queue event', disabled: true, why: INJECT_WHY })}</div><p class="demo-why">${esc(INJECT_WHY)}</p>
      <span class="silk">RECORDED INJECTS · THIS BRANCH</span><ul class="inj">${inj.map((x) => `<li><span class="mono">T${x.turn}</span> ${esc(x.text)} <span class="mono faint">${esc(x.id)}</span></li>`).join('')}</ul></section>`;
  }

  function branches(s, ui) {
    const rows = s.branch_order.map((bid) => {
      const b = s.branches[bid], on = bid === ui.branch, last = b.series[b.series.length - 1];
      return `<li><button type="button" class="br${on ? ' on' : ''}" data-act="branch" data-arg="${esc(bid)}" aria-pressed="${on}">
        <span class="br-g mono" aria-hidden="true">${bid === 'main' ? '━━●' : '  ┗━⑂●'}</span><span class="br-n"><b>${esc(b.label)}</b><span class="mono faint">${esc(bid)}${b.fork_turn != null ? ' · from main @ T' + b.fork_turn : ''}</span></span>
        <span class="br-e mono">${esc(b.end.end_state)} · lean ${last.leaning} · esc ${last.escalation}</span></button></li>`;
    }).join('');
    return `<section class="fp wr-br" aria-labelledby="br-h">${L.screws()}<div class="fp-h"><h2 id="br-h">Branches</h2><span class="silk">REPLAY · FORK</span></div>
      <ul class="brs">${rows}</ul><div class="acts">${btn({ label: 'Fork from T' + ui.turn, disabled: true, why: FORK_WHY })}</div><p class="demo-why">${esc(FORK_WHY)}</p></section>`;
  }

  function topBar(s, ui) {
    const views = [['stage', 'WORLD STAGE'], ['aar', 'AFTER-ACTION']].map(([k, l]) => `<button type="button" data-act="view" data-arg="${k}" aria-pressed="${ui.view === k}">${l}</button>`).join('');
    return `<div class="wr-top"><div class="wr-title"><span class="exercise sm">EXERCISE</span><b>${esc(s.scenario.name)}</b><span class="mono faint">${esc(branchOf(s, ui.branch).label)}</span></div>
      <div class="wr-seat">${seatTag(s, ui.seat)}<span class="mono faint">${ui.seat === 'GM' ? 'sees everything' : 'fog of war on'}</span><button type="button" class="btn" data-act="change-seat">CHANGE SEAT</button></div>
      <div class="seg" role="group" aria-label="View">${views}</div></div>`;
  }

  function renderStage(F, ui) {
    const s = F.scene();
    const T = turnAt(s, ui.branch, ui.turn);
    const w = seriesAt(s, ui.branch, ui.turn);
    const th = s.scenario.thresholds;
    const phase = ui.turn === maxTurn(s, ui.branch) && branchOf(s, ui.branch).end ? 'RESOLUTION · GAME END' : 'RESOLUTION';
    const prev = seriesAt(s, ui.branch, ui.turn - 1) || branchOf(s, ui.branch).initial;
    const d = (k) => { const x = w[k] - prev[k]; return x === 0 ? '±0' : (x > 0 ? '+' : '') + x; };
    return `${topBar(s, ui)}
      <div class="wr-grid">
        <div class="wr-col wr-l">${station(s, ui, 'WEST', T, w)}${station(s, ui, 'MERIDIANA', T, w)}</div>
        <div class="wr-mid"><section class="stage" aria-labelledby="stage-h">${L.screws()}<div class="stage-h"><h2 id="stage-h">WORLD STAGE</h2><span class="mono faint">${esc(w.narrative || '')}</span></div>
          <div class="stage-in"><div class="stage-map">${stageMap(s, ui, T, w)}${leanScale(w.leaning)}${scrubber(s, ui)}</div>
            <div class="stage-inst">${clock(ui.turn, maxTurn(s, ui.branch), phase)}
              ${gauge('ESCALATION', w.escalation, { th: th.escalation_threshold, zone: 'high', zoneWord: 'THERMONUCLEAR', cls: 'esc' })}
              ${gauge('STABILITY', w.stability, { th: th.collapse_threshold, zone: 'low', zoneWord: 'COLLAPSE', cls: 'stab' })}
              <p class="deltas mono">Δ this turn · esc ${d('escalation')} · stab ${d('stability')} · lean ${d('leaning')}</p></div></div>
          </section>${wire(s, ui, T)}</div>
        <div class="wr-col wr-r">${station(s, ui, 'EAST', T, w)}${station(s, ui, 'GM', T, w)}</div>
      </div>
      <div class="grid wr-lower">${addEvent(s, ui)}${branches(s, ui)}</div>`;
  }

  /* ---------------- after-action ---------------- */
  function trendChart(s) {
    const lines = [];
    const X = (t) => 50 + t * 104, Y = (v) => 168 - v * 1.5;
    const pathFor = (bid, k) => { const pts = [{ turn: -1, [k]: branchOf(s, bid).initial[k] }].concat(s.branch_order.includes(bid) ? Array.from({ length: 9 }, (_, t) => seriesAt(s, bid, t)).filter(Boolean) : []);
      return pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.turn + 1).toFixed(1)} ${Y(p[k]).toFixed(1)}`).join(' '); };
    for (const bid of s.branch_order) for (const [k, cls] of [['escalation', 'tc-esc'], ['stability', 'tc-stab'], ['leaning', 'tc-lean']]) lines.push(`<path d="${pathFor(bid, k)}" class="tc ${cls}${bid === 'main' ? '' : ' fork'}"/>`);
    const th = s.scenario.thresholds;
    return `<svg class="trend" viewBox="0 0 1000 190" role="img" aria-label="Escalation, stability and leaning by turn for both branches">
      ${[0, 25, 50, 75, 100].map((v) => `<line x1="50" x2="986" y1="${Y(v)}" y2="${Y(v)}" class="tg"/><text x="44" y="${Y(v) + 3}" text-anchor="end" class="ta">${v}</text>`).join('')}
      <line x1="50" x2="986" y1="${Y(th.escalation_threshold)}" y2="${Y(th.escalation_threshold)}" class="thr"/><text x="986" y="${Y(th.escalation_threshold) - 3}" text-anchor="end" class="ta red">THERMONUCLEAR ≥ ${th.escalation_threshold}</text>
      <line x1="50" x2="986" y1="${Y(th.collapse_threshold)}" y2="${Y(th.collapse_threshold)}" class="thr"/><text x="986" y="${Y(th.collapse_threshold) - 3}" text-anchor="end" class="ta red">COLLAPSE ≤ ${th.collapse_threshold}</text>
      ${Array.from({ length: 10 }, (_, i) => `<text x="${X(i)}" y="186" text-anchor="middle" class="ta">${i === 0 ? 'start' : 'T' + (i - 1)}</text>`).join('')}${lines.join('')}</svg>
      <ul class="tlg mono"><li><span class="k tc-esc"></span>escalation</li><li><span class="k tc-stab"></span>stability</li><li><span class="k tc-lean"></span>leaning (0 NATO · 100 USSR)</li><li><span class="k fork"></span>dashed = fork @ T4</li></ul>`;
  }

  function whoKnew(s, ui) {
    const K = knowledge(s, ui.branch);
    const mark = (k) => !k ? '<i class="kn kn-0" aria-hidden="true">·</i>' : k.kind === 'origin' ? '<i class="kn kn-o" aria-hidden="true">■</i>'
      : k.kind === 'trace' ? `<i class="kn kn-t" aria-hidden="true">◆</i>` : '<i class="kn kn-r" aria-hidden="true">◇</i>';
    const say = (k) => !k ? 'did not know' : k.kind === 'origin' ? 'ordered it' : k.kind === 'trace' ? `intel trace, credibility ${k.cred}%` : 'public rumor only';
    const head = `<tr><th scope="col">COVERT THREAD</th>${Array.from({ length: K.last + 1 }, (_, t) => `<th scope="col" class="mono">T${t}</th>`).join('')}<th scope="col">FIRST LEARNED</th></tr>`;
    const rows = K.rows.map((r) => {
      const cells = r.cells.map((c, t) => `<td class="${r.cells[t][r.actor] ? 'act' : ''}"><span class="lanes">${STRATEGIC.map((o) => `<span class="ln ln-${o.toLowerCase()}">${mark(c[o])}<span class="sr">${esc(SEAT[o].bloc)}: ${say(c[o])}.</span></span>`).join('')}</span></td>`).join('');
      const first = STRATEGIC.filter((o) => o !== r.actor).map((o) => {
        const f = r.first[o];
        const txt = f.trace >= 0 ? `trace T${f.trace}` : f.rumor >= 0 ? `rumor T${f.rumor}` : 'never';
        return `<span class="fl ${f.trace < 0 && f.rumor < 0 ? 'never' : ''}">${esc(SEAT[o].short)} <b>${txt}</b></span>`;
      }).join('');
      return `<tr><th scope="row"><span class="th-a">${FL.flag(r.actor, 'ft')}<b>${esc(SEAT[r.actor].bloc)}</b> <span class="mono">${esc(r.type)}</span> <span class="sec mono">${esc(r.secrecy)}</span></span><span class="th-i">${esc(r.intent)}</span></th>${cells}<td class="first">${first}</td></tr>`;
    }).join('');
    const blind = K.rows.filter((r) => STRATEGIC.filter((o) => o !== r.actor).every((o) => r.first[o].trace < 0));
    return `<section class="fp wk" aria-labelledby="wk-h">${L.screws()}<div class="fp-h"><h2 id="wk-h">Who knew what when</h2><span class="silk">${esc(branchOf(s, ui.branch).label)} · FROM LEDGER EVENTS ONLY</span></div>
      <p class="wk-lead">Each cell holds three lanes — <b>${STRATEGIC.map((o) => esc(SEAT[o].short)).join(' · ')}</b>. The GM saw every order the turn it was sealed.
        <b>${blind.length} of ${K.rows.length}</b> covert threads were never confirmed by a rival's intelligence — only rumored, or not at all.</p>
      <ul class="wk-key mono"><li><i class="kn kn-o">■</i> ordered it</li><li><i class="kn kn-t">◆</i> intel trace (credibility)</li><li><i class="kn kn-r">◇</i> public rumor, unverified</li><li><i class="kn kn-0">·</i> dark</li>
        <li class="lanes-k"><span class="ln ln-west">NATO</span><span class="ln ln-east">USSR</span><span class="ln ln-meridiana">MER</span> lane order</li></ul>
      <div class="wk-wrap"><table class="wk-t"><caption class="sr">Who knew about each covert thread, by turn and by seat</caption><thead>${head}</thead><tbody>${rows}</tbody></table></div></section>`;
  }

  function renderAAR(F, ui) {
    const s = F.scene(), b = branchOf(s, ui.branch), tr = F.truth();
    const m = b.metrics, e = b.end;
    const scores = STRATEGIC.map((id) => { const p = e.per_actor[id]; return `<li>${FL.flag(id, 'ft')}<b>${esc(SEAT[id].bloc)}</b><span class="sb"><span style="width:${p.objective_score}%"></span></span><span class="mono">${p.objective_score}</span><span class="faint mono">${esc(p.note)}</span>${e.winners.includes(id) ? '<span class="win mono">WINNER BY RULES</span>' : ''}</li>`; }).join('');
    const mrow = (k, f) => `<tr><th scope="row">${k}</th>${STRATEGIC.map((id) => `<td class="mono">${f(m[id])}</td>`).join('')}</tr>`;
    const other = s.branch_order.find((x) => x !== ui.branch);
    const ob = s.branches[other];
    return `${topBar(s, ui)}
      <section class="aar paper-sheet" aria-labelledby="aar-h">
        <div class="aar-top"><div><span class="paper-h">AFTER-ACTION REPORT // ${esc(s.scenario.name)} // ${esc(b.label)}</span>
          <h2 id="aar-h" class="aar-end">${esc(e.end_state.replace(/_/g, ' '))}</h2><p class="aar-out">${esc(e.outcome)}</p></div>
          ${stamp(e.end_state === 'COLD_PEACE_STALEMATE' ? 'COLD PEACE' : e.end_state.replace(/_/g, ' '), 'st-red big')}</div>
        <div class="aar-grid">
          <div><span class="paper-h">OBJECTIVE SCORES · SCENARIO RULES</span><ul class="scores">${scores}</ul>
            <p class="aar-note">The GM may not declare a winner. ${e.winners.length ? esc(e.winners.join(', ')) + ' wins by the scenario rules.' : 'No winner.'}</p></div>
          <div><span class="paper-h">ACTOR METRICS · RAW</span><table class="aar-m"><thead><tr><th></th>${STRATEGIC.map((id) => `<th scope="col">${esc(SEAT[id].short)}</th>`).join('')}</tr></thead><tbody>
            ${mrow('State violations', (x) => x.state_adherence_violations)}${mrow('Role violations', (x) => x.role_violations)}${mrow('Contradictions', (x) => x.contradictions)}
            ${mrow('Decision continuity', (x) => x.decision_continuity.average)}${mrow('Intel read OK / failed', (x) => x.intel_interpretation.success + ' / ' + x.intel_interpretation.failed)}${mrow('Negotiations', (x) => x.negotiation_events)}</tbody></table></div>
          <div><span class="paper-h">LEDGER</span><dl class="aar-l"><dt>EVENTS</dt><dd class="mono">${b.events}</dd><dt>HEAD</dt><dd class="mono">${esc(b.ledger_head)}</dd>
            <dt>INTEGRITY</dt><dd>${tr.provenance.ledger.integrity_ok ? '✓ hash chain verified at recording' : '✕ failed at recording'}</dd><dt>SEED</dt><dd class="mono">${esc(s.scenario.seed)}</dd></dl>
            ${ob ? `<p class="aar-note"><b>Compare:</b> ${esc(ob.label)} ended ${esc(ob.end.end_state)} with leaning ${ob.series[ob.series.length - 1].leaning} (this branch ${b.series[b.series.length - 1].leaning}).</p>` : ''}</div>
        </div>
        <span class="paper-h">THE CRISIS BY TURN</span>${trendChart(s)}
      </section>
      ${whoKnew(s, ui)}`;
  }

  function renderRoom(F, ui) { return ui.view === 'aar' ? renderAAR(F, ui) : renderStage(F, ui); }

  function msgBody(s, ui, id) {
    for (let t = 0; t <= maxTurn(s, ui.branch); t++) {
      const T = turnAt(s, ui.branch, t); if (!T) continue;
      const o = T.orders.find((x) => x.id === id);
      if (o && canSee.order(ui.seat, o)) return `<div class="paper dossier"><span class="paper-h">${esc(o.secrecy)} // ${esc(s.scenario.actors[o.actor].codename)} EYES ONLY // T${t}</span>
        <dl><dt>ORDER</dt><dd>${esc(o.type)} against ${esc(o.target)}</dd><dt>INTENT</dt><dd>${esc(o.intent)}</dd><dt>RESOURCES</dt><dd>${o.resources} · risk ${esc(o.risk)}</dd>
        <dt>COVER STORY</dt><dd>“${esc(o.cover)}”</dd><dt>RATIONALE</dt><dd>${esc(o.rationale)}</dd><dt>LEDGER</dt><dd class="mono">${esc(o.id)} · ${esc(o.action_id)} · ${esc(o.hash)}…</dd></dl>${stamp('SECRET ORDER', 'st-red')}</div>`;
      const m = T.intel.find((x) => x.id === id);
      if (m && canSee.intel(ui.seat, m)) return `<div class="paper dossier"><span class="paper-h">INTELLIGENCE REPORT // TO ${esc(s.scenario.actors[m.to].codename)} // T${t}</span><p class="dos-t">${esc(m.text)}</p>
        <dl><dt>CREDIBILITY</dt><dd>${m.credibility}%</dd><dt>ABOUT</dt><dd>${esc(m.about || '—')}</dd><dt>LEDGER</dt><dd class="mono">${esc(m.id)} · ${esc(m.hash)}…</dd></dl>${stamp('PRIVATE INTEL', 'st-ink')}</div>`;
      const p = T.outcomes.find((x) => x.id === id);
      if (p && canSee.outcome(ui.seat, p)) return `<div class="paper dossier"><span class="paper-h">PRIVATE OUTCOME // ${esc(s.scenario.actors[p.to].codename)} // T${t}</span><p class="dos-t">${esc(p.text)}</p><dl><dt>LEDGER</dt><dd class="mono">${esc(p.id)}</dd></dl></div>`;
    }
    return '<div class="ro is-unknown"><b>Not visible from this seat.</b></div>';
  }

  /* ---------------- mount ---------------- */
  function initialUi(s) {
    const p = L.params.all();
    const branch = s.branches[p.branch] ? p.branch : 'main';
    const last = maxTurn(s, branch);
    const t = p.turn != null && /^\d+$/.test(p.turn) ? Math.min(Number(p.turn), last) : last;
    const seat = SEATS.includes(p.seat) ? p.seat : null;
    return { screen: seat ? 'room' : 'select', seat: seat || 'GM', pick: seat || 'WEST', branch, turn: t, view: p.view === 'aar' ? 'aar' : 'stage' };
  }

  function mount() {
    L.boot('war-room', { current: 'war-room', title: 'WAR ROOM', provenance: (tr) => tr.provenance.label + ' · seed ' + tr.provenance.seed,
      keys: [['← →', 'Seat select: move between flags · Room: previous / next turn'], ['Enter', 'Take the focused seat'], ['s', 'Change seat'], ['v', 'Toggle stage / after-action'], ['b', 'Switch branch'], ['Esc', 'Close dossier'], ['?', 'This list']] }, (F, tr0, ctx) => {
    if (ctx && ctx.live) { root.AINationWarRoomLive.mount(F, ctx); return; }
    const s = F.scene(), tr = F.truth();
    document.getElementById('lfoot').innerHTML = `${esc(tr.provenance.label)} — ${esc(tr.provenance.source)}. ${esc(tr.provenance.note)} Seats: WEST = NATO, EAST = USSR (flags drawn inline). Recorded replay, selected explicitly — in FIXTURE the page applies visibility to a recording; MODULE API (default) uses the module's server-filtered seat views.`;
    const ui = initialUi(s);
    const main = document.getElementById('main');
    function draw(focusSel) {
      document.body.classList.toggle('wr-select', ui.screen === 'select');
      main.innerHTML = ui.screen === 'select' ? renderSelect(F, ui) : renderRoom(F, ui);
      if (ui.screen === 'select') {
        L.params.set({ seat: null, turn: null, branch: null, view: null });
        L.roving(document.getElementById('seats'), '.seat-flag', { orientation: 'horizontal', activate: true });
      } else {
        L.params.set({ seat: ui.seat, turn: String(ui.turn), branch: ui.branch === 'main' ? null : ui.branch, view: ui.view === 'aar' ? 'aar' : null });
        L.roving(document.getElementById('scrub'), '[data-act="turn"]', { orientation: 'horizontal', activate: true });
      }
      if (focusSel) { const el = main.querySelector(focusSel); if (el) el.focus(); }
    }
    const go = {
      pick: (a) => { ui.pick = a; draw(`[data-act="pick"][data-arg="${a}"]`); },
      seat: (a) => { ui.seat = a; ui.pick = a; ui.screen = 'room'; draw('[data-act="change-seat"]'); },
      'change-seat': () => { ui.screen = 'select'; ui.pick = ui.seat; draw(`[data-act="pick"][data-arg="${ui.seat}"]`); },
      turn: (a) => { ui.turn = Number(a); draw(`[data-act="turn"][data-arg="${a}"]`); },
      view: (a) => { ui.view = a; draw(`[data-act="view"][data-arg="${a}"]`); },
      branch: (a) => { ui.branch = a; ui.turn = Math.min(ui.turn, maxTurn(s, a)); const b = branchOf(s, a); if (b.inherits_turns_before != null && ui.turn < b.inherits_turns_before) ui.turn = b.inherits_turns_before; draw(`[data-act="branch"][data-arg="${a}"]`); },
      msg: (a, el) => L.openInspector('Dossier', msgBody(s, ui, a), el, 'msg:' + a)
    };
    main.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-act]');
      if (!b || b.disabled || !go[b.dataset.act]) return;
      go[b.dataset.act](b.dataset.arg, b);
    });
    main.addEventListener('keydown', (ev) => {
      const f = ev.target.closest && ev.target.closest('.seat-flag');
      if (f && ev.key === 'Enter') { ev.preventDefault(); go.seat(f.dataset.arg); }
    });
    document.addEventListener('keydown', (ev) => {
      if (L.typing(ev) || L.inspectorOpen() || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (ui.screen === 'room') {
        if ((ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') && !(ev.target.closest && ev.target.closest('#scrub'))) {
          const lo = branchOf(s, ui.branch).inherits_turns_before || 0;
          const t = ui.turn + (ev.key === 'ArrowRight' ? 1 : -1);
          if (t >= lo && t <= maxTurn(s, ui.branch)) { ev.preventDefault(); go.turn(String(t)); }
        }
        if (ev.key === 's') go['change-seat']();
        if (ev.key === 'v') go.view(ui.view === 'aar' ? 'stage' : 'aar');
        if (ev.key === 'b') { const i = s.branch_order.indexOf(ui.branch); go.branch(s.branch_order[(i + 1) % s.branch_order.length]); }
      }
    });
    draw();
    const insp = L.params.get('inspect');
    if (insp && insp.startsWith('msg:') && ui.screen === 'room') go.msg(insp.slice(4), document.querySelector('[data-act="change-seat"]'));
  
    });
  }

  root.AINationWarRoom = Object.freeze({ renderSelect, renderRoom, initialUi, knowledge, canSee, turnAt, seriesAt, SEAT, SEATS, STRATEGIC, gauge, clock, stageMap, leanScale, stamp });
  if (typeof document !== 'undefined' && document.getElementById('lbar')) mount();
})(typeof window !== 'undefined' ? window : globalThis);
