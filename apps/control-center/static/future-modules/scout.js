/* AI NATION LABS — NATION SCOUT (R0 final).
 * "Find what the open world says." Passive, scoped investigations; evidence with provenance;
 * conservative correlations that never merge identities. MODULE API (default) reads the module through
 * the Control Center bridge and offers only the module's R0 operations (new / start / cancel / report);
 * FIXTURE replays a recorded offline run. Reads only through FutureModuleFacade.
 */
(function (root) {
  'use strict';
  const L = root.AINationLabs, FMF = root.FutureModuleFacade;
  const { esc, chip, panel, btn, fmt } = L;
  const DEMO_WHY = 'Demo only. Nation Scout is not connected to AI Nation; this page cannot create, start or cancel an investigation, and makes no network calls.';
  const STATUSES = ['OBSERVED', 'CORRELATED', 'INFERRED', 'UNKNOWN'];

  /* Display status of a record: CORRELATED is the module's correlation_status layered on OBSERVED. */
  const isCorr = (e) => e.correlation_status === 'CORRELATED';
  const has = (e, k) => (k === 'CORRELATED' ? isCorr(e) : e.status === k);

  function providerState(p) {
    /* Mode comes from the module's own execution_mode; never hard-coded ENABLED·FIXTURE. */
    if (p.excluded) return 'EXCLUDED';
    if (p.execution_mode) return p.execution_mode;
    if (p.real_execution) return 'REAL_ENABLED';
    if (p.enabled) return 'FIXTURE';
    return 'PREPARED';
  }
  const MODE_WORD = { REAL_ENABLED: 'REAL_ENABLED · PASSIVE', REAL_LOCAL: 'REAL_LOCAL · PASSIVE', FIXTURE: 'FIXTURE · SIMULATED', PREPARED: 'PREPARED · NOT ENABLED', UNAVAILABLE: 'UNAVAILABLE · NO FIXTURE FALLBACK', EXCLUDED: 'EXCLUDED' };

  function invBundle(s, ui) {
    const inv = s.investigations[ui.inv];
    const ill = s.illustrative.filter((x) => x.investigation_id === inv.investigation.investigation_id);
    return { inv, ev: inv.evidence.concat(ill), ill };
  }

  function renderCases(s, ui, live) {
    const tabs = s.investigations.map((i, k) => {
      const v = i.investigation, on = k === ui.inv;
      const u = i.evidence.filter((e) => e.status === 'UNKNOWN').length;
      return `<button type="button" role="tab" aria-selected="${on}" tabindex="${on ? 0 : -1}" class="case" data-act="inv" data-arg="${k}" id="case-${k}" aria-controls="main-inv">
        <span class="silk">${esc(v.query_class)}</span><span class="case-s mono">${esc(v.subject)}</span>
        <span class="case-n mono faint">${i.evidence.length} records · ${i.graph.edges.length} links${u ? ` · ${u} unknown` : ''}</span></button>`;
    }).join('');
    return `<section class="fp sc-cases" aria-labelledby="cases-h">${L.screws()}<div class="fp-h"><h2 id="cases-h">Investigations</h2><span class="silk">${live ? `MODULE · ${s.investigations.length}${s.truncated ? ' OF ' + s.total + ' (NEWEST)' : ''} INVESTIGATIONS` : 'RECORDED OFFLINE RUNS · ' + s.investigations.length}</span></div>
      <div class="cases" role="tablist" aria-label="${live ? 'Module investigations' : 'Recorded investigations'}" id="cases">${tabs}</div></section>`;
  }

  function renderHead(b, live) {
    const v = b.inv.investigation;
    /* Banner counts are MODULE evidence only (D2): illustrative analyst records are
     * never counted here; when present they are called out separately, labeled. */
    const c = counts(b.inv.evidence);
    const ill = b.ill ? b.ill.length : 0;
    const illNote = ill ? ` <span class="faint">+ ${ill} ILLUSTRATIVE (not module output)</span>` : '';
    /* Case-terminal banner: the state's own word, and per-status counts of this
     * case's module evidence. Nothing here is inferred. */
    const bannerWord = v.state === 'COMPLETE' ? 'INVESTIGATION COMPLETE'
      : v.state === 'FAILED' ? 'INVESTIGATION FAILED'
      : `INVESTIGATION ${v.state}`;
    const cursor = v.state === 'QUEUED' || v.state === 'RUNNING' ? '<span class="sc-cursor" aria-hidden="true"></span>' : '';
    const stamp = live ? '<span class="st t-info"><i aria-hidden="true">◧</i>MODULE API</span>' : '<span class="st t-sim"><i aria-hidden="true">◫</i>RECORDED · NOT LIVE</span>';
    const why = live && (v.error || (v.notes && v.notes.length)) ? `<p class="sc-err mono">${v.error ? esc(v.error) : ''}${v.notes && v.notes.length ? `<span class="faint"> · ${esc(v.notes.join(' · '))}</span>` : ''}</p>` : '';
    return `<div class="sc-head"><div class="sc-head-l"><span class="silk">INVESTIGATION ${esc(v.investigation_id)}</span>
        <h1 class="sc-subject mono">${esc(v.subject)}${cursor}</h1><span class="muted">${esc(v.query_class)} · ${esc(v.declared_scope.identifier_type)} you own or are authorized to investigate</span></div>
      <div class="sc-head-r">${chip(v.state)} ${stamp}
        <dl class="kv"><dt>CREATED</dt><dd>${esc(v.created_at)}</dd><dt>FINISHED</dt><dd>${esc(v.finished_at || '—')}</dd></dl></div></div>
      <div class="sc-termline" role="status"><span class="sc-banner mono">${esc(bannerWord)}</span>
        <span class="sc-counts mono">OBSERVED ${c.OBSERVED} · CORRELATED ${c.CORRELATED} · INFERRED ${c.INFERRED} · UNKNOWN ${c.UNKNOWN}${illNote}</span></div>${why}`;
  }

  function renderScope(s, b) {
    const sc = b.inv.investigation.declared_scope;
    return panel({ id: 'scope', title: 'Scope', aside: 'DECLARED BEFORE ANYTHING RUNS' },
      `<dl class="kv"><dt>CLASS</dt><dd>${esc(sc.query_class)}</dd><dt>SUBJECT</dt><dd>${esc(sc.subject)}</dd><dt>IDENTIFIER</dt><dd>${esc(sc.identifier_type)} : ${esc(sc.identifier_value)}</dd>
        <dt>SKIPPED</dt><dd>${sc.skipped_providers.length ? esc(sc.skipped_providers.join(', ')) : 'none'}</dd></dl>
      <ul class="sc-rules" aria-label="R0 constraints">${(sc.r0_constraints || []).map((r) => `<li><span aria-hidden="true">✓</span>${esc(r)}</li>`).join('')}</ul>
      <p class="sc-reject"><span class="silk">REJECTED BY THE ROUTER</span> “find this person”, “who is this”, “dox”, “track down” — person-finding requests never get a plan.</p>`);
  }

  /* S1 (single source of truth): one canonical mode + note per provider per case.
   * A provider that actually ran a task in this investigation shows the run's own
   * execution mode; every other row keeps the module's configured mode. Never infer
   * a run from evidence. Both the provider bay and the plan table render through this
   * helper, so the two panels cannot disagree (D1 fix). */
  function rowMode(p, b) {
    const tasks = (b.inv.plan && b.inv.plan.tasks) || [];
    const t = tasks.find((x) => x.provider === p.name);
    const exec = b.inv.execution || null;
    const ran = !!(exec && exec.ran && exec.provider === p.name && t);
    const st = ran ? exec.mode : providerState(p);
    const note = ran ? `execution_mode=${st}` : ((p.notes || [])[0] || '');
    return { st, note, inPlan: !!t, ran, task: t };
  }

  function renderPlan(s, b) {
    const rows = s.providers.map((p) => {
      const { st, note, inPlan, task } = rowMode(p, b);
      const inPlanCell = inPlan ? `<span class="pl-task">${chip('ACTIVE', 'IN PLAN')}<code>${esc(task.query_type)}(${esc(task.subject)})</code></span>`
        : (st === 'FIXTURE' || st === 'REAL_ENABLED') ? '<span class="faint">not used for this query class</span>' : st === 'PREPARED' ? '<span class="faint">cannot run in R0</span>' : '<span class="faint">never runs</span>';
      return `<tr class="pr-${st.toLowerCase()}"><th scope="row"><span class="pr-n">${esc(p.name)}</span><span class="mono faint">${esc(p.upstream_version || p.version)}</span></th>
        <td>${L.modePlate(st, MODE_WORD[st] || st)}</td><td class="mono">${esc(String(p.license || '—').split(' (')[0])}</td><td>${inPlanCell}</td>
        <td class="pr-notes">${esc(note)}</td></tr>`;
    }).join('');
    return panel({ id: 'plan', title: 'Provider plan', aside: 'DETERMINISTIC · PASSIVE ONLY' },
      `<div class="tbl-wrap"><table class="sc-tbl"><caption class="sr">Providers, their mode for this investigation, licence and role in this plan</caption>
        <thead><tr><th scope="col">Provider</th><th scope="col">Mode</th><th scope="col">Licence</th><th scope="col">This plan</th><th scope="col">Note</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  }

  /* Case-terminal provider bay: one hardware tile per registry provider. Modes and
   * notes come from the shared rowMode() helper — the same source as the plan table —
   * so bay and table cannot disagree (S1/D1). Per-case record counts come from the
   * module's own evidence; illustrative records are NOT counted. The note is the
   * provider's own words, or the run's execution_mode when it actually ran. */
  function renderBay(s, b, ui) {
    const tiles = s.providers.map((p) => {
      const { st, note, inPlan } = rowMode(p, b);
      const recs = b.inv.evidence.filter((e) => e.provider === p.name).length;
      return `<div class="sc-tile${st === 'EXCLUDED' ? ' sc-tile-x' : ''}" data-provider="${esc(p.name)}">
        <div class="sc-tile-n mono">${esc(p.name)}${inPlan ? '<span class="sc-tile-dot" title="task in this plan"></span>' : ''}</div>
        <div class="sc-tile-m">${L.modePlate(st, MODE_WORD[st] || st)}</div>
        <div class="sc-tile-c mono">${recs} record${recs === 1 ? '' : 's'} · ${inPlan ? 'IN PLAN' : 'NOT IN PLAN'}</div>
        ${note ? `<div class="sc-tile-note faint">${esc(note)}</div>` : ''}</div>`;
    }).join('');
    const scan = ui.scan ? '<div class="sc-scan" aria-hidden="true"></div>' : '';
    return panel({ id: 'bay', title: 'Provider bay', aside: 'ACTUAL MODES · THIS REGISTRY · THIS CASE', cls: 'sc-bay' },
      `<div class="sc-bay-bar"><button type="button" class="sc-scanbtn mono" data-act="scan" aria-pressed="${ui.scan === true}">SCAN ${ui.scan ? 'ON' : 'OFF'}</button></div>
       <div class="sc-bay-row">${scan}${tiles}</div>
       <p class="faint mono sc-baynote">Tile modes and notes come from the same source as the plan table below — one mode per provider per page. Record counts are this case's module evidence.</p>`);
  }

  function counts(ev) { return Object.fromEntries(STATUSES.map((k) => [k, ev.filter((e) => has(e, k)).length])); }
  function renderLegend(ev, ui) {
    const c = counts(ev);
    const desc = { OBSERVED: 'a provider saw it', CORRELATED: 'linked by an exact identifier', INFERRED: 'reasoned, not seen', UNKNOWN: 'asked, no answer' };
    return `<div class="sc-legend" role="group" aria-label="Filter evidence by status">${['ALL'].concat(STATUSES).map((k) => {
      const on = ui.status === k;
      return `<button type="button" class="lgd lgd-${k.toLowerCase()}" data-act="status" data-arg="${k}" aria-pressed="${on}">
        <span class="lgd-mark" aria-hidden="true"></span><span class="lgd-w">${k}</span><span class="lgd-n mono">${k === 'ALL' ? ev.length : c[k]}</span>
        <span class="lgd-d faint">${k === 'ALL' ? 'every record' : desc[k]}</span></button>`;
    }).join('')}</div>`;
  }

  function evCard(e, rels) {
    const raw = e.raw_record ? JSON.stringify(e.raw_record) : null;
    const noHit = e.status === 'UNKNOWN' && !e.observed_value;
    const seen = e.status === 'OBSERVED' && e.provider === 'theharvester';
    const value = noHit
      ? `<span data-state="UNKNOWN" class="is-unknown">${L.absenceBlock(`<b>NO IN-SCOPE RESULT</b> <span class="mono faint">${esc(e.subject)}</span>`,
          'not a negative finding — absence from one passive source does not establish nonexistence, non-ownership, or non-use')}</span>`
      : `<p class="evc-v mono" id="ev-${esc(e.evidence_id)}">${esc(e.observed_value || '— no value —')}</p>`;
    return `<li><article class="evc evc-${e.status.toLowerCase()}${noHit ? ' is-unknown' : ''}${isCorr(e) ? ' evc-corr' : ''}${e.illustrative ? ' evc-ill' : ''}" aria-labelledby="ev-${esc(e.evidence_id)}">
      <div class="evc-h">${chip(noHit ? 'NO_IN_SCOPE_RESULT' : e.status)}${isCorr(e) ? chip('CORRELATED', 'CORRELATED ×' + rels.length) : ''}${e.illustrative ? chip('ILLUSTRATIVE', 'ILLUSTRATIVE · NOT MODULE OUTPUT') : ''}
        <button type="button" class="sc-inspect mono" data-act="inspect" data-arg="${esc(e.evidence_id)}">INSPECT</button>
        ${seen ? chip('SEEN_IN_SOURCE', 'SEEN IN SOURCE · provider-reported') : ''}
        <span class="evc-t mono faint">${esc(e.observed_at)}</span></div>
      ${value}
      ${seen ? '<p class="faint mono sc-seen">provider-reported hostname — not verified ownership or current control; no identity relationship is claimed</p>' : ''}
      <div class="evc-src"><span class="silk">SOURCE</span><span class="mono"><b>${esc(e.provider)}</b>@${esc(e.source_reference || '?')}</span><span class="faint mono">${esc(e.query_type)} · v${esc(e.provider_version)}</span></div>
      <div class="evc-m"><span class="mono">${esc(e.identifier_type || '—')}:${esc(e.identifier_value || '—')}</span>
        <span class="conf" aria-label="confidence ${fmt.pct(e.confidence)}"><span class="conf-bar"><span style="width:${(e.confidence * 100).toFixed(0)}%"></span></span><span class="mono">${e.status === 'UNKNOWN' ? 'n/a' : fmt.pct(e.confidence)}</span></span>
        <code class="faint">${esc(e.evidence_id)}</code></div>
      ${rels.length ? `<p class="evc-rel mono">${rels.map((r) => `⧉ ${esc(r.relation)}(${esc(r.basis)}) ↔ ${esc(r.other)} · ${r.reversible ? 'reversible' : 'fixed'}`).join('<br>')}</p>` : ''}
      ${raw ? `<details class="evc-raw"><summary>raw record</summary><pre class="ro">${esc(raw)}</pre></details>` : ''}</article></li>`;
  }

  function relsFor(b) {
    const map = {};
    for (const ed of b.inv.graph.edges) {
      (map[ed.from] ||= []).push({ relation: ed.relation, basis: ed.basis, other: ed.to, reversible: ed.reversible });
      (map[ed.to] ||= []).push({ relation: ed.relation, basis: ed.basis, other: ed.from, reversible: ed.reversible });
    }
    return map;
  }

  /* Record inspector body — pure, testable. Shows the module's own fields and raw
   * payload; CORRELATED names the record's real status; illustrative analyst records
   * keep their ILLUSTRATIVE marker (D3, advisory). */
  function renderInspectBody(rec) {
    const word = rec.correlation_status === 'CORRELATED' ? `CORRELATED × ${rec.status}` : rec.status;
    const rows = [['PROVIDER', `${rec.provider} v${rec.provider_version || '—'}`], ['STATUS', word],
      ['SUBJECT', rec.subject], ['IDENTIFIER', `${rec.identifier_type || '—'} : ${rec.identifier_value || '—'}`],
      ['OBSERVED VALUE', rec.observed_value || '—'], ['SOURCE', `${rec.provider}@${rec.source_reference || '?'}`],
      ['QUERY', rec.query_type || '—'], ['CONFIDENCE', rec.status === 'UNKNOWN' ? 'n/a' : fmt.pct(rec.confidence)],
      ['RECORDED', rec.observed_at || '—']]
      .map(([k, v]) => `<dt>${k}</dt><dd class="mono">${esc(String(v))}</dd>`).join('');
    const raw = rec.raw_record ? `<details class="evc-raw" open><summary>raw record</summary><pre class="ro">${esc(JSON.stringify(rec.raw_record, null, 2))}</pre></details>` : '';
    const ill = rec.illustrative ? `<p class="sc-inspect-ill">${chip('ILLUSTRATIVE', 'ILLUSTRATIVE · NOT MODULE OUTPUT')} <span class="faint mono">analyst note shown beside the module record it was derived from — not provider evidence</span></p>` : '';
    return `${ill}<dl class="kv sc-inspect-kv">${rows}</dl>${raw}`;
  }

  /* Provider task execution record — from module data only. PREPARED stays PREPARED; a
   * failure names the module's own outcome word (TIMEOUT / EXIT n / BAD REPORT / …).
   * S3: if no theHarvester task exists for this investigation, no record is fabricated. */
  function renderExecution(b) {
    const x = b.inv.execution;
    if (!x || x.ran === false) {
      return panel({ id: 'exec', title: 'Execution record', aside: 'PROVIDER-SCOPED · NO INVENTED RUN', cls: 'sc-x-panel' },
        `<div class="ro is-unknown"><b>NO THEHARVESTER RUN</b><p class="faint mono">This investigation has no theHarvester task; no execution record is fabricated from other providers' evidence.</p></div>`);
    }
    const rows = [['PROVIDER', `${x.provider} v${x.provider_version || '—'}`], ['MODE', x.mode], ['OPERATION', x.operation],
      ['QUERY CLASS', x.query_class], ['SUBJECT', `${x.subject} — DECLARED BY OPERATOR`], ['STARTED', x.started_at || '—'], ['COMPLETED', x.completed_at || '—'],
      ['OUTCOME', x.outcome], ['EVIDENCE', `${x.evidence_count} theharvester records · ${x.observed_count} OBSERVED · ${x.unknown_count} UNKNOWN`],
      ['NATIVE REPORT', x.native_reference || '—'], ['CONTENT DIGEST', x.content_digest || '—'],
      ['IGNORED FIELDS', x.ignored_fields && x.ignored_fields.length ? x.ignored_fields.join(', ') : 'none']]
      .map(([k, v]) => `<div class="sc-x-row"><dt>${k}</dt><dd class="mono">${esc(String(v))}</dd></div>`).join('');
    const fail = x.failure ? L.failureStrip('PROVIDER', x.failure.code, x.failure.message) : '';
    return panel({ id: 'exec', title: 'Execution record', aside: 'PROVIDER TASK · THEHARVESTER PASSIVE CT CRTSH', cls: 'sc-x-panel' },
      `<div class="sc-x">${rows}</div>${fail}${x.limitations && x.limitations.length ? `<details class="evc-raw"><summary>provider limitations (verbatim)</summary><ul class="faint mono">${x.limitations.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></details>` : ''}
      <p class="faint mono">No-hit means “no in-scope result in this passive source” — not “does not exist”. No fixture retry exists; a re-run is the same real task, operator-started.</p>`);
  }

  function renderStream(b, ui) {
    const rel = relsFor(b);
    const list = b.ev.filter((e) => ui.status === 'ALL' || has(e, ui.status));
    return panel({ id: 'stream', title: 'Evidence stream', aside: 'NORMALIZED · PROVENANCE ON EVERY RECORD', cls: 'sc-stream' },
      `${renderLegend(b.ev, ui)}<p class="sr" aria-live="polite">${list.length} records shown</p>
      ${list.length ? `<ol class="evcs">${list.map((e) => evCard(e, rel[e.evidence_id] || [])).join('')}</ol>`
        : `<div class="ro is-unknown"><b>No ${esc(ui.status)} records in this investigation.</b> Absence of evidence is not evidence of absence.</div>`}`);
  }

  function renderGraph(b) {
    /* An illustrative record sits beside the record it was derived from. */
    const nodes = [];
    for (const e of b.inv.evidence) { nodes.push(e); for (const x of b.ill) if (x.source_reference === 'derived from ' + e.evidence_id) nodes.push(x); }
    const n = nodes.length, cx = 300, cy = 150, R = n > 1 ? 108 : 0;
    const P = {};
    nodes.forEach((e, i) => { const a = -Math.PI / 2 + (i / n) * Math.PI * 2; P[e.evidence_id] = [cx + R * Math.cos(a) * 1.2, cy + R * Math.sin(a)]; });
    const subj = b.inv.investigation.subject;
    const spokes = nodes.map((e) => `<line x1="${cx}" y1="${cy}" x2="${P[e.evidence_id][0]}" y2="${P[e.evidence_id][1]}" class="sp${e.illustrative ? ' sp-ill' : ''}"/>`).join('');
    const edges = b.inv.graph.edges.map((ed) => {
      const [x1, y1] = P[ed.from], [x2, y2] = P[ed.to];
      return `<g class="ce"><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 7}" text-anchor="middle" class="ce-l">${esc(ed.relation)}</text>
        <text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 + 14}" text-anchor="middle" class="ce-b">${esc(ed.basis)} · reversible</text><title>${esc(ed.relation)} on exact ${esc(ed.basis)} — two separate records, not merged</title></g>`;
    }).join('');
    const ill = b.ill.map((x) => { const src = x.source_reference.replace('derived from ', ''); if (!P[src]) return ''; const [x1, y1] = P[src], [x2, y2] = P[x.evidence_id];
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="ie"><title>illustrative inference derived from ${esc(src)}</title></line>`; }).join('');
    const nd = nodes.map((e) => {
      const [x, y] = P[e.evidence_id];
      const shape = e.status === 'UNKNOWN' ? `<rect x="-9" y="-9" width="18" height="18" class="nk nk-u"/><text y="4" text-anchor="middle" class="nq">?</text>`
        : e.status === 'INFERRED' ? `<path d="M0 -11 L11 0 L0 11 L-11 0z" class="nk nk-i"/>`
        : `<circle r="9" class="nk nk-o${isCorr(e) ? ' nk-c' : ''}"/>`;
      const anchor = x < cx - 10 ? 'end' : x > cx + 10 ? 'start' : 'middle';
      const dx = anchor === 'end' ? -15 : anchor === 'start' ? 15 : 0, dy = anchor === 'middle' ? (y < cy ? -16 : 24) : 4;
      return `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})">${shape}<text x="${dx}" y="${dy}" text-anchor="${anchor}" class="nl">${esc(((v) => v.length > 26 ? v.slice(0, 25) + '…' : v)(e.observed_value || '— no value —'))}</text>
        <text x="${dx}" y="${dy + 11}" text-anchor="${anchor}" class="ns">${esc(((v) => v.length > 30 ? v.slice(0, 29) + '…' : v)(e.provider + '@' + (e.source_reference || '?')))}</text><title>${esc(e.evidence_id)} · ${esc(e.status)}</title></g>`;
    }).join('');
    return panel({ id: 'graph', title: 'Correlations', aside: 'EXACT TYPED IDENTIFIERS ONLY · NEVER MERGED', cls: 'sc-graph' },
      `<div class="sc-graph-wrap"><svg viewBox="0 0 600 300" role="img" aria-labelledby="g-t"><title id="g-t">${n} evidence records around ${esc(subj)}; ${b.inv.graph.edges.length} exact-identifier correlations; records are drawn separately even when values match</title>
        ${spokes}${edges}${ill}<g transform="translate(${cx},${cy})"><rect x="-44" y="-13" width="88" height="26" class="subj"/><text y="4" text-anchor="middle" class="subj-t">${esc(subj.length > 14 ? subj.slice(0, 13) + '…' : subj)}</text></g>${nd}</svg></div>
      <ul class="sc-gl"><li><span class="k k-o" aria-hidden="true"></span>observed record</li><li><span class="k k-c" aria-hidden="true"></span>correlated (exact identifier)</li>
        <li><span class="k k-i" aria-hidden="true"></span>inferred</li><li><span class="k k-u" aria-hidden="true">?</span>unknown</li><li><span class="k k-s" aria-hidden="true"></span>subject</li></ul>
      <p class="faint mono sc-gnote">Two records with the same value stay two nodes. A link says “same exact ${'identifier'}”, not “same entity”, and can be removed.</p>`);
  }

  function renderUnknowns(s, live) {
    const all = s.investigations.flatMap((i) => i.evidence.filter((e) => e.status === 'UNKNOWN').map((e) => ({ e, i: i.investigation })));
    return panel({ id: 'unknowns', title: 'Unknowns', aside: 'PRESERVED · NEVER COERCED', cls: 'sc-unk' },
      `<p class="muted">Across all ${s.investigations.length} ${live ? 'module' : 'recorded'} investigations. A provider that could not answer is not a “no”.</p>
      <ul class="sc-unks">${all.map(({ e, i }) => `<li><span class="unk-q" aria-hidden="true">?</span><div><b class="mono">${esc(i.query_class)} · ${esc(i.subject)}</b>
        <span>${esc(e.provider)} returned no answer${e.raw_record && e.raw_record.note ? ' — ' + esc(e.raw_record.note) : ''}</span><code class="faint">${esc(e.evidence_id)}</code></div></li>`).join('')}</ul>
      <p class="sc-motto">Absence of evidence is not evidence of absence.</p>`);
  }

  function renderReport(b) {
    return panel({ id: 'report', title: 'Report', aside: 'MODULE TEXT REPORT · VERBATIM', cls: 'sc-report' },
      b.inv.report == null ? `<div class="ro is-unknown"><b>Report not available.</b> <span class="mono">${esc(b.inv.report_status || 'not reported')}</span></div>`
        : `<pre class="ro sc-pre">${esc(b.inv.report)}</pre><div class="acts">${btn({ label: 'Open report', act: 'report' })}</div>`);
  }

  function renderActions(s, ui, live, note) {
    if (live) return renderActionsLive(s, ui, note);
    return `<section class="fp" aria-labelledby="sc-acts">${L.screws()}<div class="fp-h"><h2 id="sc-acts">Investigation controls</h2><span class="silk">FIXTURE · ACTIONS NEED MODULE API</span></div>
      <div class="acts">${btn({ label: 'New investigation', disabled: true, why: DEMO_WHY })}${btn({ label: 'Start', disabled: true, why: DEMO_WHY })}${btn({ label: 'Cancel', disabled: true, why: DEMO_WHY })}
      ${btn({ label: 'Enable provider', disabled: true, why: DEMO_WHY })}</div><p class="demo-why">${esc(DEMO_WHY)}</p></section>`;
  }

  /* MODULE API: only what the R0 module supports — create / start / cancel / open report (Kimi 287a103).
   * Provider enablement stays disabled (module authority model). Refusals are shown verbatim. */
  const ENABLE_WHY = 'Nation Scout R0 gates provider enablement at module construction time. The module API exposes no enable operation; it stays disabled in R0.';
  function renderActionsLive(s, ui, note) {
    const inv = s.investigations[ui.inv];
    const st = inv ? inv.investigation.state : null;
    const canStart = st === 'QUEUED';
    const canCancel = st === 'RUNNING' || st === 'QUEUED';
    const qc = s.query_classes.map((q) => `<option value="${esc(q)}">${esc(q)}</option>`).join('');
    return `<section class="fp" aria-labelledby="sc-acts">${L.screws()}<div class="fp-h"><h2 id="sc-acts">Investigation controls</h2><span class="silk">MODULE API · R0 OPERATIONS ONLY</span></div>
      <div class="acts sc-acts"><span class="sc-new"><select id="sc-qc" aria-label="Query class">${qc}</select>
        <input id="sc-subj" class="mono" type="text" autocomplete="off" spellcheck="false" maxlength="256" placeholder="exact identifier you own or are authorized to check" aria-label="Subject">
        <label class="sc-attest"><input type="checkbox" id="sc-attest"> I own or am authorized</label>
        ${btn({ label: 'New investigation', act: 'create' })}</span>
      ${btn({ label: 'Start', act: 'start', disabled: !canStart, lock: '⊘ ' + (st || 'none'), why: `The module starts only a QUEUED investigation; this one is ${st || 'not selected'}.` })}
      ${btn({ label: 'Cancel', act: 'cancel', disabled: !canCancel, lock: '⊘ ' + (st || 'none'), why: `Cancel applies to a QUEUED or RUNNING investigation; this one is ${st || 'not selected'}.` })}
      ${btn({ label: 'Open report', act: 'report', disabled: !inv || inv.report == null, lock: '⊘ n/a', why: 'No report is available for the selected investigation.' })}
      ${btn({ label: 'Enable provider', disabled: true, lock: '⊘ R0', why: ENABLE_WHY })}
      ${btn({ label: 'Refresh', act: 'refresh' })}</div>
      <p class="sc-actnote" role="status" aria-live="polite" id="sc-note">${note ? esc(note) : ''}</p>
      <p class="demo-why">Reads and writes go through the Control Center bridge (/api/labs/r0/scout). Plan rejections (422) and state refusals (409) are the module's own words; nothing falls back to fixtures. The attestation checkbox is a page-side gate — scope enforcement remains the module's.</p></section>`;
  }

  function renderPage(F, ui, live, note) {
    const s = F.scene();
    if (!s.investigations.length) {
      return `${renderCases(s, ui, live)}<div id="main-inv" role="tabpanel" class="sc-inv">
        <div class="ro is-unknown sc-empty"><b>No investigations on the module yet.</b> ${live ? 'Create one below — the page shows module output only.' : 'This recording contains none.'}</div></div>
      ${renderActions(s, ui, live, note)}`;
    }
    const b = invBundle(s, ui);
    const warn = live && F.health().state === 'DEGRADED'
      ? `<p class="sc-warn" role="status">${chip('DEGRADED')} <span class="mono">${esc(F.health().detail)}</span> — the module answered; provider truth below is the module's own report.</p>` : '';
    return `${renderCases(s, ui, live)}<div id="main-inv" role="tabpanel" aria-labelledby="case-${ui.inv}" class="sc-inv">${warn}${renderHead(b, live)}
      ${renderBay(s, b, ui)}
      <div class="grid sc-top">${renderScope(s, b)}${renderPlan(s, b)}</div>
      ${renderExecution(b)}
      <div class="grid sc-mid"><div class="sc-colA">${renderStream(b, ui)}</div><div class="sc-colB">${renderGraph(b)}${renderUnknowns(s, live)}</div></div>
      ${renderReport(b)}</div>${renderActions(s, ui, live, note)}`;
  }

  function initialUi(s) {
    const subj = L.params.get('subject'), st = (L.params.get('status') || 'ALL').toUpperCase();
    const k = s.investigations.findIndex((i) => i.investigation.subject === subj);
    return { inv: k >= 0 ? k : 0, status: ['ALL'].concat(STATUSES).includes(st) ? st : 'ALL', scan: L.params.get('scan') === 'on' };
  }

  function mount() {
    L.boot('nation-scout', { current: 'nation-scout', title: 'NATION SCOUT', provenance: (tr) => tr.provenance.label + ' · zero network, zero keys',
      keys: [['← →', 'Switch investigation (tab focused)'], ['o c i u', 'Filter OBSERVED / CORRELATED / INFERRED / UNKNOWN'], ['a', 'All evidence'], ['Esc', 'Close inspector'], ['?', 'This list']] }, (F, tr0, ctx) => {
    const live = !!(ctx && ctx.live);
    const tr = F.truth();
    let s = F.scene();
    document.getElementById('lfoot').innerHTML = live
      ? `MODULE API — Nation Scout ${esc(F.identity().stage)} · read through ${esc(tr.provenance.source)}. ${esc(tr.provenance.note)}`
      : `${esc(tr.provenance.label)} — ${esc(tr.provenance.source)}. ${esc(tr.provenance.note)} Selected explicitly; MODULE API is the default source.`;
    const ui = initialUi(s);
    const main = document.getElementById('main');
    let note = '', busy = false;
    function draw(focusSel) {
      main.innerHTML = renderPage(F, ui, live, note);
      const cur = s.investigations[ui.inv];
      L.params.set({ subject: cur ? cur.investigation.subject : null, status: ui.status === 'ALL' ? null : ui.status });
      L.roving(document.getElementById('cases'), '[role="tab"]', { orientation: 'horizontal', activate: true });
      if (focusSel) { const el = main.querySelector(focusSel); if (el) el.focus(); }
    }
    function keep(id) {
      s = F.scene();
      const k = id ? s.investigations.findIndex((i) => i.investigation.investigation_id === id) : -1;
      ui.inv = k >= 0 ? k : Math.min(ui.inv, Math.max(0, s.investigations.length - 1));
    }
    function say(r, okText) {
      if (r.ok) return okText;
      const who = r.by === 'bridge' ? 'BRIDGE REFUSED' : r.by === 'module' ? 'MODULE REFUSED' : r.by === 'client' ? 'PAGE REFUSED' : 'NOT SENT';
      const d = r.detail == null || r.detail === '' ? '' : ' — ' + (typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail));
      return `${who} — HTTP ${r.status} · ${r.error}${d}`;
    }
    async function run(call, okText, focus) {
      if (busy) return;
      busy = true; note = 'Talking to the module…'; draw();
      const curId = s.investigations[ui.inv] ? s.investigations[ui.inv].investigation.investigation_id : null;
      let r;
      try { r = await call(); } finally { busy = false; }
      note = say(r, typeof okText === 'function' ? okText(r) : okText);
      if (!(await ctx.reload())) return;
      keep(r.ok && r.focusId ? r.focusId : curId);
      draw(focus);
      return r;
    }
    main.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-act]');
      if (!b || b.disabled) return;
      const a = b.dataset.act;
      if (a === 'inv') { ui.inv = Number(b.dataset.arg); draw(`#case-${ui.inv}`); }
      else if (a === 'status') { ui.status = b.dataset.arg; draw(`[data-act="status"][data-arg="${ui.status}"]`); }
      else if (a === 'report') { const i = s.investigations[ui.inv]; if (i && i.report != null) L.openInspector('Report · ' + i.investigation.subject, `<pre class="ro sc-pre">${esc(i.report)}</pre>`, b, 'report'); }
      else if (a === 'inspect') {
        /* Record inspector — works in FIXTURE and MODULE API modes; shows the module's
         * own fields and raw payload, never a paraphrase. */
        const cur = invBundle(s, ui);
        const rec = cur.ev.find((x) => x.evidence_id === b.dataset.arg);
        if (!rec) return;
        L.openInspector(`Record · ${rec.evidence_id}`, renderInspectBody(rec), b, null);
      }
      else if (a === 'scan') { ui.scan = !ui.scan; L.params.set({ scan: ui.scan ? 'on' : null }); draw('[data-act="scan"]'); }
      else if (!live) return;
      else if (a === 'refresh') run(async () => ({ ok: true }), 'Re-read from the module.', '[data-act="refresh"]');
      else if (a === 'create') {
        const qc = (document.getElementById('sc-qc') || {}).value, sj = ((document.getElementById('sc-subj') || {}).value || '').trim();
        if (!(document.getElementById('sc-attest') || {}).checked) {
          note = 'PAGE REFUSED — attestation required: confirm you own or are authorized to investigate this subject before creating an investigation.'; draw('#sc-note'); return;
        }
        run(async () => { const r = await ctx.adapter.actions.createInvestigation(qc, sj); if (r.ok && r.body) r.focusId = r.body.investigation_id; return r; },
          (r) => `Created ${r.body && r.body.investigation_id} · ${qc} · QUEUED. Start it when ready.`, '#sc-note');
      } else if (a === 'start' || a === 'cancel') {
        const inv = s.investigations[ui.inv]; if (!inv) return;
        const id = inv.investigation.investigation_id;
        run(async () => { const r = a === 'start' ? await ctx.adapter.actions.start(id) : await ctx.adapter.actions.cancel(id); r.focusId = id; return r; },
          a === 'start' ? `Started ${id}. Refresh to follow it.` : `Cancel sent for ${id}.`, '#sc-note').then((r) => {
          if (!r || !r.ok || a !== 'start') return;
          /* follow a RUNNING investigation for a bounded time */
          let n = 0;
          const tick = async () => { const cur = s.investigations[ui.inv]; if (!cur || cur.investigation.investigation_id !== id || cur.investigation.state !== 'RUNNING' || ++n > 60) return;
            if (!(await ctx.reload())) return; keep(id); draw(); setTimeout(tick, 1000); };
          setTimeout(tick, 1000);
        });
      }
    });
    document.addEventListener('keydown', (ev) => {
      if (L.typing(ev) || L.inspectorOpen() || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const m = { o: 'OBSERVED', c: 'CORRELATED', i: 'INFERRED', u: 'UNKNOWN', a: 'ALL' }[ev.key];
      if (m) { ui.status = m; draw(`[data-act="status"][data-arg="${m}"]`); }
    });
    draw();
    if (L.params.get('inspect') === 'report') { const r = main.querySelector('[data-act="report"]:not([disabled])'); if (r) r.click(); }
    });
  }

  root.AINationScout = Object.freeze({ renderPage, initialUi, counts, providerState, renderActionsLive, renderExecution, renderBay, renderHead, renderInspectBody, rowMode, MODE_WORD });
  if (typeof document !== 'undefined' && document.getElementById('lbar')) mount();
})(typeof window !== 'undefined' ? window : globalThis);
