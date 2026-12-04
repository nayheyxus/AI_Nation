/* AI NATION LABS — WAR ROOM · MODULE API view (R0 final).
 *
 * Plays PROJECT MERIDIANA against the War Room R0 module (faccaca, EPHEMERAL_R0) through the Control Center
 * bridge. Seats: NATO = WEST, USSR = EAST, MERIDIANA = MERIDIANA, WORLD/GM = GM.
 *
 * Visibility is the module's, not this page's: an actor seat reads ONLY
 *   GET /api/labs/r0/war-room/games/{id}/actors/{WEST|EAST|MERIDIANA}/view   (server-filtered)
 * so a rival's orders, intel, decisions and secret standings never reach this browser. Only the GM seat reads
 * the explicit /gm/ truth routes (/gm/view, /gm/timeline, /gm/after-action) and /state. Nothing is fetched
 * in full and hidden client-side.
 *
 * Games live in the module's memory (EPHEMERAL_R0): a module restart clears them, and the page says so.
 */
(function (root) {
  'use strict';
  const L = root.AINationLabs, W = root.AINationWarRoom, FL = root.AINationWarFlags;
  if (!L || !W) return;
  const { esc, chip, btn, fmt } = L;
  const SEATS = ['WEST', 'EAST', 'MERIDIANA', 'GM'];
  const STRATEGIC = ['WEST', 'EAST', 'MERIDIANA'];
  const SEAT = W.SEAT;
  /* Public roster of the module's PROJECT MERIDIANA scenario (names and codenames are on every actor's wire).
   * Briefings are not here: an actor seat sees only its own briefing, from its own server view. */
  const ROSTER = {
    WEST: { name: 'Western Intelligence Service', codename: 'NIGHTINGALE' },
    EAST: { name: 'Eastern Intelligence Service', codename: 'KESTREL' },
    MERIDIANA: { name: 'Meridiana Government Directorate', codename: 'CIVIC GUARD' },
    GM: { name: 'World', codename: 'GM' }
  };
  const TH = { escalation_threshold: 90, collapse_threshold: 15 };   /* scenario victory_rules */
  const STORE_KEY = 'aination.labs.warroom.game';
  const EPHEMERAL = 'War Room R0 is EPHEMERAL_R0: games live in the module’s memory and a module restart clears them. That is expected, not a fault.';
  const store = { get() { try { return root.localStorage.getItem(STORE_KEY); } catch (e) { return null; } },
    set(v) { try { if (v) root.localStorage.setItem(STORE_KEY, v); else root.localStorage.removeItem(STORE_KEY); } catch (e) { /* per-viewer convenience only */ } } };
  const short = (id) => String(id || '').slice(0, 8);

  /* ---------------- per-seat data, from what the module sent ---------------- */
  function seatData(sc) {
    const v = sc.view, gm = sc.gm;
    const w = v ? v.allowed_world_state : null;
    const world = gm && gm.state && gm.state.world ? gm.state.world : w;   /* GM: full standings from /state */
    const events = gm ? gm.timeline : (v ? v.timeline : []);
    return { v, gm, w, world, events, pub: v ? v.public_timeline : [], ended: gm ? !!(gm.state && gm.state.ended) : false };
  }
  const evText = (e) => (e.payload && (e.payload.text || (e.payload.order && e.payload.order.intent) || e.payload.assessment)) || e.type;

  /* ================= GAME PICKER ================= */
  function renderLobby(sc, note) {
    const gone = sc.gone ? `<div class="ro is-unknown wr-gone" role="status"><b>Game ${esc(short(sc.game_id))}… is not in the module.</b> ${esc(EPHEMERAL)}</div>` : '';
    return `<section class="sel wr-lobby-head" aria-labelledby="lob-t"><div class="sel-head"><div class="sel-t"><span class="exercise">EXERCISE · EXERCISE · EXERCISE</span>
        <h1 id="lob-t" class="sel-h">PROJECT MERIDIANA</h1><p class="sel-sub mono">SABLE SEA · 1962 · USSR vs NATO · MODULE faccaca · EPHEMERAL_R0</p></div>
        <div class="wr-lobby-flags" aria-hidden="true">${FL.flag('WEST', 'fbig')}<span class="m-vs">VS</span>${FL.flag('EAST', 'fbig')}${W.stamp('TOP SECRET', 'st-red')}</div></div></section>
      <section class="fp wr-lobby" aria-labelledby="lob-h">${L.screws()}<div class="fp-h"><h2 id="lob-h">Situation room</h2><span class="silk">MODULE API · ${chip('EPHEMERAL', 'EPHEMERAL_R0')}</span></div>
      ${gone}<p class="muted">USSR vs NATO, 1962-style crisis over Meridiana in the Sable Sea. Every seat is the module’s scripted player (the bridge creates scripted actors only). ${esc(EPHEMERAL)}</p>
      <div class="acts">${btn({ label: 'New game', act: 'new-game', primary: true })}
        <label class="wr-open"><span class="silk">OPEN GAME ID</span><input id="wr-gid" class="mono" maxlength="64" placeholder="game id" aria-label="Game id" value="${esc(sc.gone ? '' : (sc.game_id || ''))}"></label>${btn({ label: 'Open', act: 'open-game' })}</div>
      <p class="sc-actnote" role="status" aria-live="polite" id="wr-note">${note ? esc(note) : ''}</p>
      <p class="demo-why">The module has no list-games route; a game is opened by id. This browser remembers the last game id it created or opened (local convenience only).</p></section>`;
  }

  /* ================= SEAT SELECT ================= */
  function renderSelect(sc, ui) {
    const g = sc.game;
    const cards = SEATS.map((id, i) => {
      const on = ui.pick === id, a = ROSTER[id];
      return `<li class="seat seat-${id.toLowerCase()}${on ? ' is-pick' : ''}" data-seat="${id}">
        <button type="button" class="seat-flag" data-act="pick" data-arg="${id}" aria-pressed="${on}" tabindex="${on ? 0 : -1}" aria-label="${esc(SEAT[id].bloc)} — ${esc(a.codename)}. ${esc(a.name)}. ${id === 'GM' ? 'Reads GM truth routes.' : 'Reads only its server-filtered view.'}">
          <span class="pole" aria-hidden="true"></span>${FL.flag(id, 'fbig')}</button>
        <div class="seat-body"><span class="seat-no mono">SEAT ${i + 1}</span><h2 class="seat-bloc">${esc(SEAT[id].bloc)}</h2><span class="seat-cn">${esc(a.codename)}</span>
          <span class="seat-name">${esc(a.name)} · ${esc(SEAT[id].side)}</span>
          <fieldset class="seat-ai"><legend class="silk">AI PLAYER</legend>
            <label class="ai-opt"><input type="radio" name="ai-${id}" checked> <span><b>SCRIPTED</b> module player</span> <span class="st t-info"><i aria-hidden="true">◧</i>MODULE</span></label>
            <label class="ai-opt off"><input type="radio" name="ai-${id}" disabled> <span><b>REINS MODEL</b> on ${esc(SEAT[id].future)}</span> <span class="st t-wait"><i aria-hidden="true">◌</i>FUTURE PLACEMENT</span></label>
            <label class="ai-opt off"><input type="radio" name="ai-${id}" disabled> <span><b>HUMAN</b> operator at this seat</span> <span class="st t-wait"><i aria-hidden="true">◌</i>FUTURE</span></label></fieldset>
          <p class="seat-sees">${id === 'GM' ? '<b>Umpire.</b> Full truth from the module’s /gm/ routes.' : '<b>Fog of war, enforced by the module.</b> Only this seat’s server-filtered view reaches the browser.'}</p>
          <button type="button" class="take" data-act="seat" data-arg="${id}">${id === 'GM' ? 'WATCH AS UMPIRE' : 'TAKE THIS SEAT'} <span aria-hidden="true">→</span></button></div></li>`;
    }).join('');
    return `<section class="sel" aria-labelledby="sel-h"><div class="sel-head"><div class="sel-t"><span class="exercise">EXERCISE · EXERCISE · EXERCISE</span>
        <h1 id="sel-h" class="sel-h">PROJECT MERIDIANA</h1><p class="sel-sub mono">SABLE SEA · 1962 · USSR vs NATO · GAME ${esc(short(g.game_id))} · SEED ${esc(g.seed)} · ${g.started ? 'STARTED' : 'NOT STARTED'}</p></div>
        <div class="sel-brief paper"><span class="paper-h">MODULE GAME · ${esc(g.scenario)}</span><p>${esc(EPHEMERAL)}</p><p class="paper-foot">Branches: ${esc((g.branches || []).map((b) => b.branch_id).join(', ') || 'main')}</p>${W.stamp('EPHEMERAL', 'st-rec')}</div></div>
      <h2 class="sel-q">CHOOSE YOUR SEAT</h2><p class="sel-qs">Your seat decides what the module sends to this browser.</p>
      <ol class="seats" id="seats" aria-label="Seats">${cards}</ol>
      <div class="acts wr-lobby-acts">${btn({ label: 'Leave game', act: 'leave' })}</div></section>`;
  }

  /* ================= ROOM ================= */
  function standing(id, seat, world) {
    const st = (world && world.standings && world.standings[id]) || {};
    const fields = id === 'MERIDIANA' ? ['influence', 'legitimacy', 'assets'] : ['influence', 'credibility', 'assets'];
    return `<dl class="stand">${fields.map((k) => st[k] != null ? `<div><dt>${k.toUpperCase()}</dt><dd class="mono">${esc(st[k])}</dd></div>`
      : `<div class="redact"><dt>${k.toUpperCase()}</dt><dd><span class="bar" aria-hidden="true"></span><span class="sr">not sent to this seat</span></dd></div>`).join('')}</dl>`;
  }
  function card(e) {
    const p = e.payload || {};
    if (e.type === 'SECRET_ORDER') { const o = p.order || {};
      return `<li><button type="button" class="card paper" data-act="msg" data-arg="${esc(e.event_id)}"><span class="paper-h">${esc(o.secrecy || 'SECRET')} // ${esc((ROSTER[p.actor_id] || {}).codename || p.actor_id)} EYES ONLY</span>
        <span class="card-b"><b>${esc(o.type)}</b> → ${esc(o.target)} · risk ${esc(o.risk)}</span><span class="card-t">${esc(o.intent)}</span>${W.stamp(o.secrecy === 'DENIABLE' ? 'DENIABLE' : 'SECRET ORDER', 'st-red')}<span class="card-id mono">${esc(e.event_id)} · T${esc(e.turn)}</span></button></li>`; }
    if (e.type === 'INTEL_REPORT') return `<li><button type="button" class="card paper intel" data-act="msg" data-arg="${esc(e.event_id)}"><span class="paper-h">INTELLIGENCE REPORT // ${esc((ROSTER[p.actor_id] || {}).codename || p.actor_id)}</span>
        <span class="card-t">${esc(p.text)}</span><span class="cred" aria-label="credibility ${esc(p.credibility)} percent"><span style="width:${Number(p.credibility) || 0}%"></span><b class="mono">CRED ${esc(p.credibility)}%</b></span><span class="card-id mono">${esc(e.event_id)} · T${esc(e.turn)}</span></button></li>`;
    return `<li><button type="button" class="card dark" data-act="msg" data-arg="${esc(e.event_id)}"><span class="silk">${esc(p.kind || e.type)} · ${esc(e.visibility)}</span><span class="card-t">${esc(evText(e))}</span><span class="card-id mono">${esc(e.event_id)} · T${esc(e.turn)}</span></button></li>`;
  }
  /* Events addressed to / issued by an actor. For an actor seat these come only from its own server view. */
  function trafficFor(events, id) {
    return events.filter((e) => (e.type === 'SECRET_ORDER' && ((e.payload && e.payload.actor_id) === id || (e.provenance && e.provenance.actor_id) === id)) ||
      ((e.visibility === 'PRIVATE_INTEL') && (((e.recipients || []).includes(id)) || (e.payload && e.payload.actor_id === id))));
  }
  function station(id, ui, d) {
    const seat = ui.seat, mine = seat === id, gmSeat = seat === 'GM', a = ROSTER[id];
    const head = `<div class="stn-h">${FL.flag(id, 'fst')}<div class="stn-id"><span class="stn-bloc">${esc(SEAT[id].bloc)}</span><span class="stn-cn">${esc(a.codename)}</span><span class="stn-nm">${esc(a.name)}</span></div>${mine ? '<span class="you mono">YOUR SEAT</span>' : ''}</div>
      <div class="stn-badges"><span class="st t-info"><i aria-hidden="true">◧</i>SCRIPTED · MODULE</span><span class="st t-wait"><i aria-hidden="true">◌</i>FUTURE PLACEMENT · ${esc(SEAT[id].future)}</span></div>`;
    const inTurn = (e) => ui.turn === 'ALL' || e.turn === ui.turn;
    if (id === 'GM') {
      if (!gmSeat) return `<section class="wst wst-gm" aria-label="GM station">${L.screws()}${head}<div class="redacted" role="note"><span class="bar w80"></span><span class="bar w60"></span><p><b>GM ONLY.</b> Adjudication is not sent to the ${esc(SEAT[seat].bloc)} seat.</p></div></section>`;
      const adj = d.events.filter((e) => e.type === 'GM_ADJUDICATION' && inTurn(e));
      const rows = adj.flatMap((e) => ((e.payload && e.payload.resolved_actions) || []).map((x) => { const r = x.result || {}, roll = r.roll || {};
        return `<li class="${r.success ? 'ok' : 'no'}"><span class="mono">T${esc(e.turn)} ${esc(x.actor_id)} ${esc(x.type)}</span><span class="dice mono" aria-label="roll ${esc(roll.result)} against ${esc(roll.target)}">${esc(roll.result == null ? '—' : roll.result)}<i>/</i>${esc(roll.target == null ? '—' : roll.target)}</span>${chip(r.success ? 'PASS' : 'FAIL', r.success ? 'SUCCESS' : 'FAILED')}<span class="faint">${esc(r.effect || '')}</span></li>`; })).join('');
      return `<section class="wst wst-gm" aria-label="GM station">${L.screws()}${head}<div class="stn-sec"><span class="silk">ADJUDICATION · SERVER RNG · ${ui.turn === 'ALL' ? 'ALL TURNS' : 'T' + ui.turn}</span>${rows ? `<ol class="rolls">${rows}</ol>` : '<p class="faint mono">No adjudication in this range.</p>'}</div>
        <p class="stn-note faint">The GM may not declare a winner; the scenario rules compute the end state.</p></section>`;
    }
    const canRead = mine || gmSeat;
    const traffic = canRead ? trafficFor(d.events, id).filter(inTurn) : [];
    const decisions = canRead ? d.events.filter((e) => e.type === 'ACTOR_DECISION' && ((e.provenance && e.provenance.actor_id) === id || (e.payload && e.payload.actor_id) === id) && inTurn(e)) : [];
    const est = decisions.length ? decisions[decisions.length - 1] : null;
    return `<section class="wst wst-${id.toLowerCase()}${mine ? ' mine' : ''}" aria-label="${esc(SEAT[id].bloc)} station">${L.screws()}${head}${standing(id, seat, d.world)}
      ${est ? `<div class="est"><span class="silk">SITUATION ESTIMATE · T${esc(est.turn)}</span><p>${esc(est.payload && est.payload.assessment)}</p></div>` : ''}
      <div class="stn-sec"><span class="silk">CLASSIFIED TRAFFIC · ${ui.turn === 'ALL' ? 'ALL TURNS' : 'T' + ui.turn}</span>
        ${canRead ? (traffic.length ? `<ul class="cards">${traffic.map(card).join('')}</ul>` : '<p class="faint mono">No traffic in this range.</p>')
          : `<div class="redacted" role="note"><span class="bar w80"></span><span class="bar w50"></span><p><b>Not sent to this seat.</b> The module filters ${esc(SEAT[id].bloc)} traffic out of the ${esc(SEAT[seat].bloc)} view; nothing is hidden in this browser.</p></div>`}</div></section>`;
  }

  function wire(d, ui) {
    const src = d.gm ? d.events.filter((e) => e.visibility === 'PUBLIC' || e.visibility === 'RUMOR') : d.pub;
    const items = src.filter((e) => (ui.turn === 'ALL' || e.turn === ui.turn) && e.type !== 'MESSAGE').slice(-40);
    const lab = (e) => e.visibility === 'RUMOR' ? 'RUMOR · UNVERIFIED' : e.type === 'PLAYER_INJECTION' ? 'OPERATOR INJECT' : e.type === 'WORLD_FACT' ? 'WORLD' : e.type === 'GAME_END' ? 'GAME END' : e.type === 'TURN_ADVANCE' ? 'TURN' : e.type === 'FORK' ? 'FORK' : 'STATEMENT';
    return `<section class="wire" aria-labelledby="wire-h">${L.screws()}<div class="wire-h"><h2 id="wire-h">AURELIA WIRE</h2><span class="mono">PUBLIC TIMELINE · ${ui.turn === 'ALL' ? 'ALL TURNS' : 'T' + ui.turn} · ${items.length} items</span></div>
      <ol class="wire-l">${items.map((e) => `<li class="w-${e.visibility === 'RUMOR' ? 'rum' : e.type === 'PLAYER_INJECTION' ? 'inj' : e.type === 'WORLD_FACT' ? 'fact' : 'pub'}"><span class="w-k mono">${lab(e)}</span><span class="w-t">${esc(e.type === 'TURN_ADVANCE' ? `Turn ${e.payload.from_turn} → ${e.payload.new_turn}` : e.type === 'FORK' ? (e.payload.forked_to ? `Forked to ${e.payload.forked_to} at T${e.payload.fork_turn}` : `Forked from ${e.payload.forked_from} at T${e.payload.fork_turn}`) : e.type === 'GAME_END' ? `${e.payload.end_state}: ${e.payload.outcome || ''}` : evText(e))}</span><span class="w-id mono faint">${esc(e.event_id)} · T${esc(e.turn)} · ${esc(e.phase)}</span></li>`).join('') || '<li class="faint mono">Quiet on the wire.</li>'}</ol></section>`;
  }

  function controls(sc, ui, d, note) {
    const g = sc.game, ended = d.gm ? d.ended : (d.pub || []).some((e) => e.type === 'GAME_END');
    const cur = d.world ? d.world.turn : 0;
    const why = ended ? 'The game has ended on this branch.' : !g.started ? 'The game has not started.' : '';
    const recips = STRATEGIC.map((a) => `<option value="${a}">${esc(SEAT[a].bloc)}</option>`).join('');
    return `<div class="grid wr-lower"><section class="fp wr-add" aria-labelledby="add-h">${L.screws()}<div class="fp-h"><h2 id="add-h">Turn & events</h2><span class="silk">MODULE API · OPERATOR</span></div>
        <div class="acts">${btn({ label: 'Advance phase', act: 'advance', arg: 'phase', disabled: !!why, lock: '⊘ n/a', why })}${btn({ label: 'Advance turn', act: 'advance', arg: 'turn', disabled: !!why, lock: '⊘ n/a', why })}${btn({ label: 'Refresh', act: 'refresh' })}</div>
        <label class="silk" for="add-text">ADD EVENT (operator inject)</label><textarea id="add-text" rows="2" maxlength="2000" placeholder="e.g. A Soviet trawler is sighted off Port Aurelia."></textarea>
        <div class="add-row" role="radiogroup" aria-label="Visibility"><label><input type="radio" name="vis" value="PUBLIC" checked> PUBLIC</label><label><input type="radio" name="vis" value="SECRET_TO_ACTOR"> SECRET TO</label>
          <select id="add-to" aria-label="Recipient">${recips}</select><label><input type="radio" name="vis" value="GM_ONLY"> GM ONLY</label></div>
        <div class="acts">${btn({ label: 'Queue event', act: 'inject', disabled: ended, lock: '⊘ ended', why: 'The game has ended on this branch.' })}</div>
        <p class="sc-actnote" role="status" aria-live="polite" id="wr-note">${note ? esc(note) : ''}</p></section>
      <section class="fp wr-br" aria-labelledby="br-h">${L.screws()}<div class="fp-h"><h2 id="br-h">Branches</h2><span class="silk">REPLAY · FORK · ${chip('EPHEMERAL', 'EPHEMERAL_R0')}</span></div>
        <ul class="brs">${(g.branches || []).map((b) => `<li><button type="button" class="br${b.branch_id === sc.branch ? ' on' : ''}" data-act="branch" data-arg="${esc(b.branch_id)}" aria-pressed="${b.branch_id === sc.branch}">
          <span class="br-g mono" aria-hidden="true">${b.branch_id === 'main' ? '━━●' : '  ┗━⑂●'}</span><span class="br-n"><b>${esc(b.branch_id)}</b><span class="mono faint">${b.parent_branch_id ? 'from ' + esc(b.parent_branch_id) + ' @ T' + esc(b.fork_turn) : 'root'}</span></span></button></li>`).join('')}</ul>
        <div class="acts"><label class="silk" for="fork-t">FORK AT TURN</label><input id="fork-t" type="number" min="0" max="${esc(cur)}" value="${esc(cur)}" class="mono" aria-label="Fork turn">${btn({ label: 'Fork branch', act: 'fork' })}</div>
        <p class="demo-why">A fork is a new module branch from this branch at the chosen turn. ${esc(EPHEMERAL)}</p></section></div>`;
  }

  function topBar(sc, ui) {
    const views = [['stage', 'WORLD STAGE'], ['aar', 'AFTER-ACTION']].map(([k, l]) => `<button type="button" data-act="view" data-arg="${k}" aria-pressed="${ui.view === k}">${l}</button>`).join('');
    return `<div class="wr-top"><div class="wr-title"><span class="exercise sm">EXERCISE</span><b>PROJECT MERIDIANA</b><span class="mono faint">game ${esc(short(sc.game_id))} · ${esc(sc.branch)}</span></div>
      <div class="wr-seat"><span class="seat-tag">${FL.flag(ui.seat, 'ft')}<span><b>${esc(SEAT[ui.seat].bloc)}</b> <span class="cn">${esc(ROSTER[ui.seat].codename)}</span></span></span><span class="mono faint">${ui.seat === 'GM' ? 'GM truth routes' : 'server-filtered view'}</span><button type="button" class="btn" data-act="change-seat">CHANGE SEAT</button></div>
      <div class="seg" role="group" aria-label="View">${views}</div></div>`;
  }
  function scrub(d, ui) {
    const last = d.world ? d.world.turn : 0;
    const opts = ['ALL'].concat(Array.from({ length: last + 1 }, (_, t) => t));
    return `<div class="scrub" role="group" aria-label="Show traffic for turn"><span class="silk">TRAFFIC</span><div class="scrub-t" id="scrub">${opts.map((t) => { const on = ui.turn === t;
      return `<button type="button" data-act="turn" data-arg="${t}" aria-pressed="${on}" tabindex="${on ? 0 : -1}">${t === 'ALL' ? 'ALL' : 'T' + t}</button>`; }).join('')}</div><span class="faint mono">meters show the module’s current state</span></div>`;
  }

  function renderStage(sc, ui, note) {
    const d = seatData(sc), w = d.world || {};
    const lean = w.meridian_leaning == null ? 50 : w.meridian_leaning;
    const rumors = (d.gm ? d.events : d.pub).filter((e) => e.visibility === 'RUMOR' && e.turn === w.turn).map((e) => ({ text: evText(e) }));
    const brief = d.v && d.v.role && ui.seat !== 'GM' ? `<details class="wr-brief"><summary>${esc(SEAT[ui.seat].bloc)} briefing (your seat only)</summary><p>${esc(d.v.role.briefing || '')}</p></details>` : '';
    return `${topBar(sc, ui)}${brief}
      <div class="wr-grid"><div class="wr-col wr-l">${station('WEST', ui, d)}${station('MERIDIANA', ui, d)}</div>
        <div class="wr-mid"><section class="stage" aria-labelledby="stage-h">${L.screws()}<div class="stage-h"><h2 id="stage-h">WORLD STAGE</h2><span class="mono faint">${esc(w.public_narrative || '')}</span></div>
          <div class="stage-in"><div class="stage-map">${W.stageMap(null, { turn: -1 }, { rumors }, { leaning: lean })}${W.leanScale(lean)}${scrub(d, ui)}</div>
            <div class="stage-inst">${W.clock(Math.min(w.turn || 0, 8), 8, String(w.phase || '—').replace(/_/g, ' '))}
              ${W.gauge('ESCALATION', w.escalation == null ? 0 : w.escalation, { th: TH.escalation_threshold, zone: 'high', zoneWord: 'THERMONUCLEAR', cls: 'esc' })}
              ${W.gauge('STABILITY', w.stability == null ? 0 : w.stability, { th: TH.collapse_threshold, zone: 'low', zoneWord: 'COLLAPSE', cls: 'stab' })}
              <p class="deltas mono">${esc(w.meridian_leader || '')} · ${(w.facts || []).length} facts on record</p></div></div></section>${wire(d, ui)}</div>
        <div class="wr-col wr-r">${station('EAST', ui, d)}${station('GM', ui, d)}</div></div>
      ${controls(sc, ui, d, note)}`;
  }

  function renderAAR(sc, ui, note) {
    const d = seatData(sc);
    if (ui.seat === 'GM' && d.gm && d.gm.after_action) {
      const a = d.gm.after_action, m = a.metrics || {};
      const scores = STRATEGIC.map((id) => { const p = (a.per_actor_scores || {})[id] || {}; return `<li>${FL.flag(id, 'ft')}<b>${esc(SEAT[id].bloc)}</b><span class="sb"><span style="width:${Number(p.objective_score) || 0}%"></span></span><span class="mono">${esc(p.objective_score == null ? '—' : p.objective_score)}</span><span class="faint mono">${esc(p.note || '')}</span>${(a.winners || []).includes(id) ? '<span class="win mono">WINNER BY RULES</span>' : ''}</li>`; }).join('');
      const mrow = (k, f) => `<tr><th scope="row">${k}</th>${STRATEGIC.map((id) => `<td class="mono">${m[id] ? esc(f(m[id])) : '—'}</td>`).join('')}</tr>`;
      return `${topBar(sc, ui)}<section class="aar paper-sheet" aria-labelledby="aar-h"><div class="aar-top"><div><span class="paper-h">AFTER-ACTION REPORT // PROJECT MERIDIANA // ${esc(a.branch_id)} · GM TRUTH</span>
          <h2 id="aar-h" class="aar-end">${esc(a.ended ? String(a.end_state).replace(/_/g, ' ') : 'GAME ONGOING')}</h2><p class="aar-out">${esc(a.outcome || 'The scenario rules have not ended this branch.')}</p></div>${W.stamp(a.ended ? String(a.end_state).replace(/_/g, ' ') : 'ONGOING', 'st-red big')}</div>
        <div class="aar-grid"><div><span class="paper-h">OBJECTIVE SCORES · SCENARIO RULES</span>${a.ended ? `<ul class="scores">${scores}</ul>` : '<p class="faint">Scores are computed when the game ends.</p>'}</div>
          <div><span class="paper-h">ACTOR METRICS · RAW</span><table class="aar-m"><thead><tr><th></th>${STRATEGIC.map((id) => `<th scope="col">${esc(SEAT[id].short)}</th>`).join('')}</tr></thead><tbody>
            ${mrow('State violations', (x) => x.state_adherence_violations)}${mrow('Role violations', (x) => x.role_violations)}${mrow('Contradictions', (x) => x.contradictions)}${mrow('Negotiations', (x) => x.negotiation_events)}</tbody></table></div>
          <div><span class="paper-h">LEDGER</span><dl class="aar-l"><dt>INTEGRITY</dt><dd>${a.ledger_integrity && a.ledger_integrity.ok !== false ? '✓ verified by module' : '✕ ' + esc(JSON.stringify(a.ledger_integrity))}</dd>
            <dt>SECRET ORDERS</dt><dd class="mono">${esc(a.secret_orders)}</dd><dt>INJECTIONS</dt><dd class="mono">${esc(a.injections)}</dd><dt>ADJUDICATIONS</dt><dd class="mono">${esc(a.adjudications)}</dd><dt>SEED</dt><dd class="mono">${esc(a.seed)}</dd></dl></div></div>
        <span class="paper-h">ESCALATION BY ADJUDICATION</span><p class="mono">${(a.escalation_curve || []).map((x) => `T${esc(x.turn)} ${x.escalation_delta >= 0 ? '+' : ''}${esc(x.escalation_delta)}`).join(' · ') || '—'}</p></section>
        ${controls(sc, ui, d, note)}`;
    }
    const end = (d.pub || []).filter((e) => e.type === 'GAME_END').pop();
    return `${topBar(sc, ui)}<section class="aar paper-sheet" aria-labelledby="aar-h"><div class="aar-top"><div><span class="paper-h">AFTER-ACTION // ${esc(SEAT[ui.seat].bloc)} SEAT · PUBLIC RECORD ONLY</span>
        <h2 id="aar-h" class="aar-end">${end ? esc(String(end.payload.end_state).replace(/_/g, ' ')) : 'GAME ONGOING'}</h2><p class="aar-out">${end ? esc(end.payload.outcome || '') : 'No public end-of-game record on this branch yet.'}</p></div></div>
      ${end ? `<ul class="scores">${STRATEGIC.map((id) => { const p = (end.payload.per_actor || {})[id] || {}; return `<li>${FL.flag(id, 'ft')}<b>${esc(SEAT[id].bloc)}</b><span class="mono">${esc(p.objective_score == null ? '—' : p.objective_score)}</span>${(end.payload.winners || []).includes(id) ? '<span class="win mono">WINNER BY RULES</span>' : ''}</li>`; }).join('')}</ul>` : ''}
      <div class="ro is-unknown"><b>The full after-action (every decision, every secret order) is GM truth.</b> The module serves it only on the GM route; take the UMPIRE seat to read it.</div></section>
      ${controls(sc, ui, d, note)}`;
  }

  function msgBody(d, id) {
    const e = d.events.find((x) => x.event_id === id);
    if (!e) return '<div class="ro is-unknown"><b>Not in this seat’s view.</b></div>';
    return `<div class="paper dossier"><span class="paper-h">${esc(e.type)} // ${esc(e.visibility)} // T${esc(e.turn)} · ${esc(e.phase)}</span><pre class="ro">${esc(JSON.stringify(e.payload, null, 2))}</pre>
      <dl><dt>LEDGER</dt><dd class="mono">${esc(e.event_id)} · ${esc(e.timestamp || '')}</dd><dt>SOURCE</dt><dd class="mono">${esc((e.provenance && (e.provenance.actor_id || e.provenance.source)) || '—')}</dd></dl></div>`;
  }

  /* ---------------- mount ---------------- */
  function mount(F, ctx) {
    const main = document.getElementById('main'), A = ctx.adapter;
    const tr = F.truth();
    document.getElementById('lfoot').innerHTML = `MODULE API — War Room ${esc(F.identity().stage)} · read through ${esc(tr.provenance.source)}. Actor seats read only /actors/{seat}/view; the GM seat alone reads /gm/. ${esc(EPHEMERAL)}`;
    const p = L.params.all();
    const ui = { seat: SEATS.includes(p.seat) ? p.seat : null, pick: SEATS.includes(p.seat) ? p.seat : 'WEST', view: p.view === 'aar' ? 'aar' : 'stage', turn: 'ALL' };
    let note = '', busy = false;
    const sc = () => F.scene();
    function draw(focusSel) {
      const s = sc();
      const screen = !s.game ? 'lobby' : !ui.seat ? 'select' : 'room';
      document.body.classList.toggle('wr-select', screen === 'select');
      main.innerHTML = screen === 'lobby' ? renderLobby(s, note) : screen === 'select' ? renderSelect(s, ui) : ui.view === 'aar' ? renderAAR(s, ui, note) : renderStage(s, ui, note);
      L.params.set({ game: s.game ? s.game_id : null, seat: screen === 'room' ? ui.seat : null, branch: s.branch && s.branch !== 'main' ? s.branch : null, view: screen === 'room' && ui.view === 'aar' ? 'aar' : null, turn: null });
      if (screen === 'select') L.roving(document.getElementById('seats'), '.seat-flag', { orientation: 'horizontal', activate: true });
      if (screen === 'room') L.roving(document.getElementById('scrub'), '[data-act="turn"]', { orientation: 'horizontal', activate: true });
      if (focusSel) { const el = main.querySelector(focusSel); if (el) el.focus(); }
    }
    async function reconfigure(o, focus) {
      if (busy) return; busy = true;
      A.configure(o);
      const ok = await ctx.reload(); busy = false;
      if (ok) { const s = sc(); if (s.game) store.set(s.game_id); draw(focus); }
    }
    const say = (r, ok) => {
      if (r.ok) return typeof ok === 'function' ? ok(r) : ok;
      const who = r.by === 'bridge' ? 'BRIDGE REFUSED' : r.by === 'module' ? 'MODULE REFUSED' : r.by === 'client' ? 'PAGE REFUSED' : 'NOT SENT';
      const b = r.body || {};
      const d = b.errors ? b.errors.join('; ') : r.detail == null || r.detail === '' ? '' : typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail);
      return `${who} — HTTP ${r.status} · ${r.error}${d ? ' — ' + d : ''}`;
    };
    async function run(call, ok, focus, after) {
      if (busy) return; busy = true; note = 'Talking to the module…'; draw();
      let r; try { r = await call(); } finally { busy = false; }
      note = say(r, ok);
      if (after && r.ok) after(r);
      if (!(await ctx.reload())) return;
      const s = sc(); if (s.game) store.set(s.game_id);
      draw(focus);
    }
    main.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-act]');
      if (!b || b.disabled) return;
      const a = b.dataset.act, arg = b.dataset.arg;
      if (a === 'new-game') run(() => A.actions.newGame(), (r) => `New game ${short(r.game_id)}… created and started by the module (scripted players).`, '#seats', (r) => { A.configure({ game: r.game_id, seat: null, branch: 'main' }); ui.seat = null; });
      else if (a === 'open-game') { const id = ((document.getElementById('wr-gid') || {}).value || '').trim(); if (id) { note = ''; ui.seat = null; reconfigure({ game: id, seat: null, branch: 'main' }, '#seats'); } }
      else if (a === 'leave') { store.set(null); ui.seat = null; note = ''; reconfigure({ game: null, seat: null, branch: 'main' }, '[data-act="new-game"]'); }
      else if (a === 'pick') { ui.pick = arg; draw(`[data-act="pick"][data-arg="${arg}"]`); }
      else if (a === 'seat') { ui.seat = arg; ui.pick = arg; ui.turn = 'ALL'; reconfigure({ seat: arg }, '[data-act="change-seat"]'); }
      else if (a === 'change-seat') { const was = ui.seat; ui.seat = null; ui.pick = was; reconfigure({ seat: null }, `[data-act="pick"][data-arg="${was}"]`); }
      else if (a === 'view') { ui.view = arg; draw(`[data-act="view"][data-arg="${arg}"]`); }
      else if (a === 'turn') { ui.turn = arg === 'ALL' ? 'ALL' : Number(arg); draw(`[data-act="turn"][data-arg="${arg}"]`); }
      else if (a === 'branch') reconfigure({ branch: arg }, `[data-act="branch"][data-arg="${arg}"]`);
      else if (a === 'refresh') run(async () => ({ ok: true }), 'Re-read from the module.', '[data-act="refresh"]');
      else if (a === 'advance') run(() => A.actions.advance(arg), (r) => r.body && r.body.ended ? `Game ended: ${r.body.end_state}.` : r.body && r.body.to_phase ? `Advanced ${r.body.from_phase} → ${r.body.to_phase}.` : `Advanced to turn ${r.body && r.body.turn}.`, `[data-act="advance"][data-arg="${arg}"]`);
      else if (a === 'inject') {
        const text = ((document.getElementById('add-text') || {}).value || '').trim();
        const vis = (main.querySelector('input[name="vis"]:checked') || {}).value || 'PUBLIC';
        const to = (document.getElementById('add-to') || {}).value;
        run(() => A.actions.inject(text, vis, vis === 'SECRET_TO_ACTOR' ? [to] : []), (r) => `Event ${r.body && r.body.event ? r.body.event.event_id : ''} queued (${vis}${vis === 'SECRET_TO_ACTOR' ? ' → ' + to : ''}).`, '#wr-note');
      } else if (a === 'fork') {
        const t = Number((document.getElementById('fork-t') || {}).value);
        run(() => A.actions.fork(t), (r) => `Forked ${r.body && r.body.branch_id} at T${t}.`, '#wr-note', (r) => { if (r.body && r.body.branch_id) A.configure({ branch: r.body.branch_id }); });
      } else if (a === 'msg') L.openInspector('Dossier', msgBody(seatData(sc()), arg), b, null);
    });
    main.addEventListener('keydown', (ev) => {
      const f = ev.target.closest && ev.target.closest('.seat-flag');
      if (f && ev.key === 'Enter') { ev.preventDefault(); f.parentElement.querySelector('[data-act="seat"]').click(); }
    });
    document.addEventListener('keydown', (ev) => {
      if (L.typing(ev) || L.inspectorOpen() || ev.ctrlKey || ev.metaKey || ev.altKey || !ui.seat || !sc().game) return;
      if (ev.key === 's') main.querySelector('[data-act="change-seat"]').click();
      if (ev.key === 'v') main.querySelector(`[data-act="view"][data-arg="${ui.view === 'aar' ? 'stage' : 'aar'}"]`).click();
    });
    const game = p.game || store.get();
    if (game) { A.configure({ game, seat: ui.seat, branch: p.branch || 'main' }); busy = true; ctx.reload().then((ok) => { busy = false; if (ok) { if (!sc().game) ui.seat = null; draw(); } }); }
    else draw();
  }

  root.AINationWarRoomLive = Object.freeze({ mount, renderLobby, renderSelect, renderStage, renderAAR, seatData, trafficFor, ROSTER });
})(typeof window !== 'undefined' ? window : globalThis);
