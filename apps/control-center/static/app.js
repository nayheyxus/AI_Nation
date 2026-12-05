/* AI NATION Control Center v0.3 — vanilla JS frontend.
   Talks ONLY to the control-center API on the same origin.
   Never contacts worker endpoints directly. No command-running capability.
   Never fabricates telemetry: unavailable data is labeled unavailable.
   All mood/health/mode/link presentation derives from real state through
   derive.js (window.Derive) — deterministic, centralized, unit-tested. */

"use strict";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let selectedMode = "AUTO_ROUTE";
let conversationId = null;
try {
  const saved = localStorage.getItem("superbrain.conversation");
  if (/^[a-f0-9]{32}$/.test(saved || "")) conversationId = saved;
} catch { /* Browser storage is optional; server conversation files persist. */ }
function rememberConversation(id) {
  conversationId = id;
  try {
    if (id) localStorage.setItem("superbrain.conversation", id);
    else localStorage.removeItem("superbrain.conversation");
  } catch { /* Current-page continuation remains available. */ }
}
/* ---- Unsent Ask composer draft (web-only; localStorage) -------------------
   Desktop R0 defect-3 correction. Scope: the Ask composer text ONLY. No
   native host-object or filesystem bridge — the WebView2 stable user data
   folder keeps this origin's localStorage across Reload and hide/restore, so
   the draft survives both for free. The draft is keyed per conversation
   context so unsent text never leaks between conversations; a successful
   transmit and New Conversation both clear it. The Bay dock writes through
   #ask-prompt with a dispatched input event, so it persists automatically. */
const ASK_DRAFT_PREFIX = "ask.draft.v1";
const ASK_DRAFT_MAX = 65536; // bound the stored copy; the live textarea is unbounded
function askDraftKey(id) {
  return id ? ASK_DRAFT_PREFIX + ".conv." + id : ASK_DRAFT_PREFIX + ".new";
}
function removeAskDraftKey(key) {
  try { localStorage.removeItem(key); } catch { /* storage optional */ }
}
function saveAskDraft() {
  try {
    const el = $("ask-prompt");
    if (!el) return;
    const key = askDraftKey(conversationId);
    if (!el.value) { localStorage.removeItem(key); return; }
    if (el.value.length > ASK_DRAFT_MAX) return; // bounded: page copy still holds it
    localStorage.setItem(key, el.value);
  } catch { /* storage optional; same posture as the conversation id */ }
}
function hydrateAskDraft() {
  try {
    const el = $("ask-prompt");
    if (!el || el.value) return; // never overwrite text that is already there
    const v = localStorage.getItem(askDraftKey(conversationId));
    if (v) el.value = v;
  } catch { }
}
function newConversation() {
  if (activeJob) return;
  removeAskDraftKey(askDraftKey(conversationId)); // abandon the old context's draft
  rememberConversation(null);
  removeAskDraftKey(askDraftKey(null));           // a fresh conversation starts empty
  $("ask-prompt").value = "";
  $("job-panel").classList.add("hidden");
}
let modes = [];
let nodesCache = [];        // last /api/nodes payload nodes
let statusExtra = null;     // modes_wired / latest_run from /api/status
let activeJob = null;       // most recent NON-terminal job (detail w/ stages)
let selectedNode = null;    // engineering drawer target
let lastCheckedAt = null;   // ms epoch of last SUCCESSFUL backend health probe
let apiOk = false;
let apiErr = "";
let pollJobTimer = null;
let reinsBusyNodes = new Set();
let orchestrationPolicy = null;
let orchestrationBusy = false;

const ROLE_META = {
  COORDINATOR:          { tagline: "Central brain — checks every node, merges every report into one answer" },
  FAST_CUDA_SPECIALIST: { tagline: "Fast technical specialist — code, mechanics, quick answers" },
  INDEPENDENT_CRITIC:   { tagline: "Independent critic — different model family, second opinion" },
  LARGE_RESEARCHER:     { tagline: "Deep researcher — bigger model, broader analysis" },
};
const roleMeta = (role) => ROLE_META[role] || { tagline: (role || "worker").replaceAll("_", " ").toLowerCase() };

const shortName = (m) => {
  if (!m) return null;
  let s = String(m).split(/[\\/]/).pop();
  if (s.toLowerCase().endsWith(".gguf")) s = s.slice(0, -5);
  return s;
};

async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || res.statusText);
  return body;
}

const derCtx = () => ({ activeJob, nodes: nodesCache });

/* ---------------- Instrument rail ---------------- */

function superbrainRequestActive() {
  return !!superbrainJob && !["COMPLETE", "FAILED", "INTERRUPTED", "CANCELLED"].includes(superbrainJob.state);
}

function activeOperationCount() {
  const sbActive = superbrainRequestActive();
  return (activeJob ? 1 : 0) + (sbActive && activeJob?.mode !== "SUPERBRAIN" ? 1 : 0);
}

function renderRail(data) {
  const total = data.nodes_total ?? nodesCache.length;
  const online = data.nodes_online ?? nodesCache.filter((n) => n.state === "ONLINE").length;
  $("ann-nodes").textContent = total;
  $("ann-online").lastChild.textContent = online;
  const lamp = $("ann-online-lamp");
  lamp.className = "lamp " + (online === 0 ? "off" : online === total ? "on" : "partial");
  if (statusExtra && statusExtra.modes_wired != null) {
    $("ann-modes").textContent = `${statusExtra.modes_wired}/${statusExtra.modes_total}`;
  }
  $("ann-active").textContent = String(activeOperationCount());
  $("ann-auto-wake").textContent = statusExtra && statusExtra.auto_wake_enabled ? "● ARMED" : "● OFF";
  $("ann-restore").textContent = !statusExtra || statusExtra.restore_after_job ? "● ON" : "● OFF";
  if (nodesCache.length) {
    const rw = Derive.deriveReinsWired(nodesCache);
    $("ann-reins").textContent = `${rw.wired}/${rw.total}`;
    $("remote-control-body").innerHTML = rw.rows.map((x) => `
      <div class="rc-row ${x.control === "MANAGED" ? "rc-on" : x.control === "UNAVAILABLE" ? "rc-bad" : ""}">
        <b>${esc(x.id)}</b><span>REINS ${esc(x.mark)}</span><span>${esc(x.note)}</span>
      </div>`).join("");
  }
  // Policy-only refreshes have no warning count; retain the last node probe.
  if (data.warnings_total != null) {
    const warns = data.warnings_total;
    $("ann-warn-box").classList.toggle("hidden", !warns);
    $("ann-warn").textContent = warns;
  }
  lastCheckedAt = (data.checked_at || 0) * 1000 || lastCheckedAt;
}

/* Phase 3: moving a panel never changes policy or starts a probe. Native
   details owns expansion; background refreshes never change its open state. */
function initSystemReadouts() {
  const group = $("system-readouts");
  if (!group || group.dataset.bound) return;
  group.dataset.bound = "true";
  for (const [linkId, panelId] of [
    ["ann-orchestration-btn", "orchestration-control-panel"],
    ["ann-reins-btn", "remote-control-panel"],
  ]) {
    $(linkId).addEventListener("click", (event) => {
      event.preventDefault();
      if (document.body.dataset.view !== "ops") applyView("ops");
      const panel = $(panelId);
      panel.scrollIntoView({ block: "start", behavior: "instant" });
      panel.focus({ preventScroll: true });
    });
  }
  const refreshAttention = () => {
    const body = $("system-readouts-body");
    const remoteBad = !!$("remote-control-body").querySelector(".rc-bad");
    const posture = superbrainState ? Derive.deriveSuperbrainPosture(superbrainState) : null;
    const bad = remoteBad || !!body.querySelector(".t-bad") || posture?.tone === "sb-bad";
    const warn = !$("ann-warn-box").classList.contains("hidden") ||
      !!body.querySelector(".t-warn") || posture?.tone === "sb-warn";
    const alert = $("system-readouts-alert");
    const text = bad || warn ? "! NEEDS ATTENTION" : "";
    const cls = "readout-alert " + (bad ? "t-bad" : warn ? "t-warn" : "hidden");
    if (alert.textContent !== text) alert.textContent = text;
    if (alert.className !== cls) alert.className = cls;
  };
  const observer = new MutationObserver(refreshAttention);
  for (const id of ["system-readouts-body", "remote-control-body"]) {
    observer.observe($(id), { childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ["class", "style"] });
  }
  refreshAttention();
}

/* Health heart — score/state from the documented deterministic formula in
   derive.js; the factor list is surfaced as the tooltip so the number is
   always auditable. */
function renderHeart() {
  if (!nodesCache.length) return;
  const h = Derive.deriveSystemHealth(nodesCache);
  const block = $("heart-block");
  /* Only tone classes belong to this renderer. Preserve the Phase 3 rail
     layout class on every probe, including health-state transitions. */
  block.classList.remove(...[...block.classList].filter((c) => c.startsWith("h-")));
  block.classList.add("heart-block", "h-" + h.state);
  $("heart-num").textContent = h.score;
  $("heart-state").textContent = h.state === "GOOD" ? "HEALTH" : h.state;
  block.title = h.factors.length
    ? "score 100 " + h.factors.join(", ")
    : "score 100 — no deductions";
}

function tickCheckedAgo() {
  if (!lastCheckedAt) {
    if (!apiOk && apiErr) $("last-checked").textContent = "⚠ control-center API unreachable — " + apiErr;
    return;
  }
  const s = Math.max(0, Math.round((Date.now() - lastCheckedAt) / 1000));
  const age = s < 3 ? "just now" : `${s}s ago`;
  $("last-checked").textContent = apiOk
    ? `health checked ${age}`
    : `⚠ API unreachable — last successful probe ${age}`;
}

/* ---------------- Topology ---------------- */

const MOOD_TONE = {
  MAD: "m-bad",
  CONFUSED: "m-warn", STRESSED: "m-warn",
  ASLEEP: "m-dim", WAKING: "m-dim", BORED: "m-dim",
};

function glyphStateLine(n) {
  const r = n.reins;
  if (r && r.available) {
    if ((n.state === "OFFLINE" || n.state === "UNKNOWN") && r.engine_state === "STOPPED") return "ENGINE STOPPED";
    if (r.engine_state === "STARTING" || r.engine_state === "LOADING") return "LOADING";
    if (r.engine_state === "ERROR") return "ENGINE ERROR";
  }
  return n.state || "UNKNOWN";
}

function glyphTelemetry(n) {
  const catalog = n.models_kind === "catalog";
  const model = n.model_display || shortName(catalog ? n.configured_model : n.detected_model) || shortName(n.configured_model) || "model unknown";
  const rows = [];
  rows.push(esc(model) + (catalog ? ` <span class="t-dim">· catalog ${esc(n.models_count)}</span>` : ""));
  const bits = [];
  if (n.latency_ms != null) bits.push(`${esc(n.latency_ms)} ms`);
  if (n.backend) bits.push(esc(String(n.backend).replaceAll("_", " ")));
  if (bits.length) rows.push(`<span class="t-dim">${bits.join(" · ")}</span>`);
  if (n.identity === "MISMATCH") rows.push(`<span style="color:var(--amber)">IDENTITY MISMATCH</span>`);
  return rows.map((r) => `<div>${r}</div>`).join("");
}

function nodeGlyph(n, isCoord) {
  const { mood, reason } = Derive.deriveNodeMood(n, derCtx());
  const tone = MOOD_TONE[mood] || "m-good";
  const dot = { ONLINE: "d-online", OFFLINE: "d-offline", DEGRADED: "d-degraded", LOADING: "d-loading" }[n.state] || "d-unknown";
  return `
  <button class="node-glyph ${isCoord ? "coord" : ""} s-${esc(n.state)}" data-node="${esc(n.id)}"
          title="${esc(mood)} — ${esc(reason)}${n.id === "DESKTOP" ? " · dedicated lab node; workload-dependent availability" : ""}">
    <div class="glyph-flags">
      ${n.shared_machine ? '<span class="stamp planned">SHARED</span>' : ""}
      ${isCoord ? '<span class="stamp wired">COORDINATOR</span>' : ""}
    </div>
    <div class="glyph-top">
      <span class="glyph-name">${esc(n.id)}</span>
      <span class="glyph-state"><i class="dot ${dot}"></i>${esc(glyphStateLine(n))}</span>
    </div>
    <div class="glyph-mood ${tone}">${esc(mood)}</div>
    <div class="glyph-tel">${glyphTelemetry(n)}</div>
    <div class="glyph-role">${esc((n.role || "").replaceAll("_", " "))}</div>
    ${glyphInfra(n)}
  </button>`;
}

/* REINS posture line — small infrastructure state, not another section.
   ONLINE is not the same as WIRED INTO THE NATION. */
const POSTURE_CLASS = { MANAGED: "p-managed", LOCAL: "p-local",
                        STATUS_ONLY: "p-status", UNAVAILABLE: "p-down",
                        DIRECT: "p-direct" };
function glyphInfra(n) {
  const p = Derive.deriveReinsPosture(n);
  const cls = POSTURE_CLASS[p.control] || "p-direct";
  const sq = p.control === "DIRECT" ? "□" : "■";
  return `<div class="glyph-infra ${cls}" title="${esc(p.reason)}">${sq} ${esc(p.label)}</div>`;
}

function drawTopoLines() { renderOrchestrationField(); }
function renderTopology() { renderOrchestrationField(); }

/* ---------------- Current thought ---------------- */

let lastThoughtHtml = null;

/* Write the panel only when its content actually differs. This runs on every
   job poll; replacing identical DOM above the fold destroys the browser's
   scroll anchor for no reason and drags the operator's viewport with it. */
function paintThought(html) {
  if (html === lastThoughtHtml) return;
  lastThoughtHtml = html;
  $("thought-detail").innerHTML = html;
}

function renderThought() {
  if (!activeJob) {
    const last = statusExtra && statusExtra.latest_run;
    // Idle detail is now the strip's job - it says IDLE in one line.
    paintThought("");
    return;
  }
  const j = activeJob;
  const parts = Derive.participants(j, nodesCache);
  const latest = (j.stages || []).slice(-1)[0];
  const rows = nodesCache
    .filter((n) => parts.includes(n.id))
    .map((n) => {
      let label = n.id === "X1"
        ? (latest ? esc(latest.stage) : "COORDINATING")
        : (n.state === "ONLINE" ? "IN COUNCIL" : esc(n.state));
      if (j.mode === "SUPERBRAIN") {
        label = "FABRIC";
      }
      if (j.mode === "QUALITY") {
        const qs = j.quality_stage_status || {};
        if (n.id === j.selected_primary) label = qs.primary || "WAITING";
        if (n.id === "MAC" && n.id !== j.selected_primary) label = qs.critique || "WAITING";
        if (n.id === "X1" && (n.id !== j.selected_primary || qs.primary === "COMPLETE")) {
          label = qs.synthesis || "WAITING";
        }
      }
      if (j.stream_status === "STREAMING" && n.id === (j.selected_node || "X1")) {
        label = "STREAMING";
      }
      if ((latest && (latest.stage === "WAKING" || latest.stage === "RESTORING")) &&
          n.id === (j.selected_primary || j.selected_node)) label = latest.stage;
      return `<div class="thought-node-row"><b>${esc(n.id)}</b><span class="tn-act">${label}</span></div>`;
    }).join("");
  paintThought(`
    <div class="frame-label">CURRENT THOUGHT</div>
    <div class="thought-head">
      <span class="pulse"></span>
      <span class="thought-big" style="font-size:24px">${esc(j.mode)}</span>
      <span class="thought-mode">job ${esc(j.id)}</span>
    </div>
    ${j.route_class
      ? `<div class="thought-route">${j.mode === "AUTO_ROUTE" || j.mode === "QUALITY" ? esc(j.route_class) + " " : ""}→ ${esc(j.selected_node || "NO AVAILABLE NODE")}${j.fallback_used ? " · FALLBACK" : ""}</div>`
      : ""}
    <div class="thought-prompt">“${esc(j.prompt_preview || j.prompt || "…")}”</div>
    ${stageTrack(j)}
    <div class="thought-nodes">${rows}</div>
    <div class="thought-note" style="margin-top:10px">stage detail is job-level — per-node stages are not reported by the backend</div>`);
}

/* ---------------- Engineering view (progressive disclosure) ---------------- */

function modelLine(n) {
  const catalog = n.models_kind === "catalog";
  const display = n.model_display || shortName(catalog ? n.configured_model : n.detected_model) || shortName(n.configured_model);
  const full = catalog
    ? `${n.configured_model || display} (configured — endpoint lists a catalog of ${n.models_count} models)`
    : (n.detected_model || n.configured_model || "");
  const extra = catalog
    ? `<span class="more-models">catalog · ${esc(n.models_count)}</span>`
    : (n.models_count || 0) > 1 ? `<span class="more-models">+${n.models_count - 1} more</span>` : "";
  return `
    <div class="model-line" title="${esc(full)}">
      <span class="m-icon">▤</span>
      <span class="model-name">${esc(display || "model unknown")}</span>
      ${extra}
    </div>`;
}

function badgeHtml(state) {
  const dot = { ONLINE: "d-online", OFFLINE: "d-offline", DEGRADED: "d-degraded", LOADING: "d-loading", UNKNOWN: "d-unknown" }[state] || "d-unknown";
  return `<span class="badge b-${esc(state)}"><i class="dot ${dot}"></i>${esc(state)}</span>`;
}

/* Truthful badge with REINS awareness: inference API down but machine
   reachable via REINS = ENGINE STOPPED, not OFFLINE. */
function badgeForNode(n) {
  const r = n.reins;
  if (r && r.available) {
    if ((n.state === "OFFLINE" || n.state === "UNKNOWN") && (r.engine_state === "STOPPED" || r.engine_healthy === false && r.engine_state !== "READY")) {
      if (r.engine_state === "STARTING" || r.engine_state === "LOADING") return `<span class="badge b-LOADING"><i class="dot d-loading"></i>LOADING</span>`;
      if (r.engine_state === "ERROR") return `<span class="badge b-DEGRADED"><i class="dot d-degraded"></i>ENGINE ERROR</span>`;
      return `<span class="badge b-DEGRADED"><i class="dot d-degraded"></i>ENGINE STOPPED</span>`;
    }
    if (r.engine_state === "STARTING" || r.engine_state === "LOADING") return `<span class="badge b-LOADING"><i class="dot d-loading"></i>LOADING</span>`;
  }
  return badgeHtml(n.state);
}

function tagsHtml(n) {
  const warns = (n.warnings || []).filter((w) => w !== "SHARED_DAILY_DRIVER");
  return `
    <div class="tags">
      ${n.shared_machine ? '<span class="tag shared">SHARED DAILY DRIVER</span>' : ""}
      ${n.optional ? '<span class="tag">OPTIONAL</span>' : ""}
      ${(n.capabilities || []).slice(0, 4).map((cap) => `<span class="tag cap">${esc(cap)}</span>`).join("")}
      ${warns.map((w) => `<span class="tag warn">${esc(w)}</span>`).join("")}
    </div>`;
}

function engineeringBody(n) {
  const { mood, reason } = Derive.deriveNodeMood(n, derCtx());
  const models = (n.detected_models || []);
  const modelList = models.length > 1
    ? `<div class="kv" style="margin-top:8px"><span class="k">${n.models_kind === "catalog" ? "CATALOG" : "ALL MODELS"} (${models.length})</span><span class="v"></span></div>
       <ul class="model-list-full">${models.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>`
    : "";
  return `
  <div class="eng-card">
    <div class="eng-head">
      <span class="eng-name">${esc(n.id)}</span>
      ${badgeForNode(n)}
      <span class="stamp ${["MAD","CONFUSED"].includes(mood) ? "planned" : "wired"}" title="${esc(reason)}">${esc(mood)}</span>
      <span class="eng-machine">${esc(n.display_name || "")} · ${esc(n.machine || "")}</span>
    </div>
    <div class="run-meta-row" style="margin-bottom:10px">${esc(roleMeta(n.role).tagline)} · mood: ${esc(reason)}</div>
    ${modelLine(n)}
    <div class="stat-row">
      <span class="stat">LATENCY <b>${n.latency_ms != null ? esc(n.latency_ms) + " ms" : "—"}</b></span>
      <span class="stat">BACKEND <b>${esc((n.backend || "?").replaceAll("_", " "))}</b></span>
      <span class="stat">HTTP <b>${n.http_status != null ? esc(n.http_status) : "—"}</b></span>
    </div>
    ${tagsHtml(n)}
    <div class="eng-cols" style="margin-top:14px">
      <div>
        <div class="k-title" style="margin-bottom:8px">IDENTITY / WIRING</div>
        <div class="kv">
          <span class="k">ENDPOINT</span><span class="v">${esc(n.endpoint || "—")}</span>
          <span class="k">CONFIGURED</span><span class="v">${esc(n.configured_model || "—")}</span>
          <span class="k">DETECTED</span><span class="v">${n.models_kind === "catalog"
            ? `<span class="v dim">catalog of ${esc(n.models_count)} models — does not prove the loaded model</span>`
            : esc(n.detected_model || "not detected")}</span>
          <span class="k">IDENTITY</span><span class="v">${
            n.identity === "VERIFIED" ? '<span style="color:var(--green)">VERIFIED — endpoint reports the configured model</span>'
            : n.identity === "MISMATCH" ? '<span style="color:var(--amber)">MISMATCH — endpoint reports a different model</span>'
            : n.identity === "UNVERIFIED_BY_BACKEND" ? '<span class="v dim">UNVERIFIED BY BACKEND — catalog listing is not identity proof</span>'
            : '<span class="v dim">UNKNOWN</span>'}</span>
          <span class="k">TELEMETRY</span><span class="v dim">unavailable — no telemetry source yet</span>
          <span class="k">FLAGS</span><span class="v">${n.optional ? "optional " : ""}${n.shared_machine ? "shared-machine " : ""}${n.enabled ? "enabled" : "disabled"}</span>
        </div>
        ${modelList}
      </div>
      <div>
        ${n.reins
          ? `<div class="reins-panel" data-node="${esc(n.id)}" data-loaded="0"><div class="placeholder">REINS — loading…</div></div>`
          : remoteControlNotWired(n)}
      </div>
    </div>
  </div>`;
}

let engReturnFocus = null;

function openEngineering(nodeId) {
  selectedNode = nodeId;
  renderEngineering();
  // No scrollIntoView: as a drawer it overlays rather than joining the page
  // flow, so moving the page underneath it is exactly the jolt this change
  // was meant to remove.
}

function closeEngineering() {
  const sec = $("engineering-section");
  sec.classList.remove("open");
  $("eng-scrim").classList.remove("open");
  selectedNode = null;
  const back = engReturnFocus; engReturnFocus = null;
  const done = () => sec.classList.add("hidden");
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) done();
  else setTimeout(done, 380);
  back?.focus?.();
}

function renderEngineering() {
  const sec = $("engineering-section");
  if (!selectedNode) { closeEngineering(); return; }
  const n = nodesCache.find((x) => x.id === selectedNode);
  if (!n) { closeEngineering(); return; }
  sec.classList.remove("hidden");
  // Two frames: `.hidden` is display:none, and a transform cannot animate
  // from a box that was not laid out yet.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    sec.classList.add("open");
    $("eng-scrim").classList.add("open");
  }));
  engReturnFocus = engReturnFocus || document.activeElement;
  sec.focus?.();
  $("eng-title").textContent = `ENGINEERING VIEW — ${n.id}`;
  $("eng-body").innerHTML = engineeringBody(n);
  if (n.reins) renderReinsPanel(n.id);
}

/* ---------------- REINS panel (inside ENGINEERING) ---------------- */

/* Drawer block for nodes with no agent: reachable for inference, but not
   controllable — two completely different capabilities. */
function remoteControlNotWired(n) {
  const p = Derive.deriveReinsPosture(n);
  return `
    <div class="k-title">REMOTE ENGINE CONTROL</div>
    <div class="kv" style="margin-top:8px">
      <span class="k">AGENT</span><span class="v">NOT WIRED</span>
      <span class="k">LINK</span><span class="v dim">—</span>
      <span class="k">MODE</span><span class="v">${esc(p.control === "LOCAL" ? "LOCAL CONTROL" : "DIRECT")}</span>
    </div>
    <div class="placeholder" style="padding:10px 0 8px">${
      p.control === "LOCAL"
        ? "Coordinator engine is under local control — remote REINS does not apply here."
        : "This node is reachable for inference, but AI NATION cannot control its engine."}</div>
    ${p.control === "LOCAL" ? "" : '<span class="stamp planned">REINS NOT INSTALLED</span>'}`;
}

const REINS_STATE_DOT = { READY: "d-online", STOPPED: "d-degraded", STARTING: "d-loading", LOADING: "d-loading", ERROR: "d-offline" };

function reinsFeedback(nodeId, msg, isError) {
  // Every instance, not the first one. See renderReinsPanel below.
  document.querySelectorAll(`.reins-fb[data-node="${cssAttr(nodeId)}"]`)
    .forEach((el) => {
      el.textContent = msg || "";
      el.style.color = isError ? "var(--red)" : "var(--ink)";
    });
}

/* Node ids are [A-Z0-9] in this lab, but an attribute selector built by
   string concatenation is worth making safe rather than assuming. */
function cssAttr(value) {
  return String(value).replace(/["\\]/g, "\\$&");
}

/* WHY THIS TAKES A LIST INSTEAD OF ONE ELEMENT.
   `engineeringBody` is now mounted in TWO places: the engineering drawer and
   a machine card's FACTS tab. It used to stamp `id="reins-<node>"`, so with
   both open the document held two elements with the same id and
   getElementById returned whichever came first in document order - the card.
   The drawer then sat on "REINS — loading…" forever while its panel was
   filled somewhere else.

   Identity is now a class plus data-node, and every matching panel is
   updated from the single fetch. Two views of one machine agree because they
   are painted from one answer, not because only one of them exists. */
async function renderReinsPanel(nodeId) {
  const panels = [...document.querySelectorAll(
    `.reins-panel[data-node="${cssAttr(nodeId)}"]`)];
  if (!panels.length) return;
  const panel = {
    set innerHTML(html) { panels.forEach((el) => { el.innerHTML = html; }); },
    querySelectorAll(sel) {
      return panels.flatMap((el) => [...el.querySelectorAll(sel)]);
    },
  };
  Object.defineProperty(panel, "dataset", {
    value: new Proxy({}, { set(_, k, v) {
      panels.forEach((el) => { el.dataset[k] = v; }); return true; } }),
  });
  try {
    const r = await api(`/api/nodes/${encodeURIComponent(nodeId)}/reins`);
    panel.dataset.loaded = "1";
    if (!r.available) {
      panel.innerHTML = `
        <div class="reins-head"><span class="k-title">REINS</span>
          <span class="tag warn">REINS UNAVAILABLE</span></div>
        <div class="placeholder">Agent not reachable. Start it on the worker — see reins/README.md.</div>`;
      return;
    }
    const eng = r.engine || {};
    const sys = r.system || {};
    const models = (r.models && r.models.models) || [];
    const busy = !!eng.busy;
    const inflight = reinsBusyNodes.has(nodeId);
    const canControl = eng.backend_control !== false && !inflight;
    const stateDot = REINS_STATE_DOT[eng.state] || "d-unknown";
    panel.innerHTML = `
      <div class="reins-head"><span class="k-title">REMOTE ENGINE CONTROL</span>
        <span class="tag cap">REINS v${esc(r.health && r.health.version || "?")}</span>
      </div>
      <div class="kv">
        <span class="k">AGENT</span><span class="v">REACHABLE</span>
        <span class="k">AUTH</span><span class="v">${sys.auth_enabled ? "ENABLED" : '<span class="v dim">OFF</span>'}</span>
        <span class="k">MODE</span><span class="v">${eng.backend_control === false ? '<span style="color:var(--amber)">STATUS ONLY</span>' : "MANAGED"}</span>
        <span class="k">ENGINE</span><span class="v"><i class="dot ${stateDot}"></i> ${esc(eng.state || "?")}${busy ? " - BUSY" : ""}</span>
        <span class="k">LOADED MODEL</span><span class="v model-ellip" title="${esc(eng.loaded_model_display || eng.loaded_model || "")}">${esc(eng.loaded_model_display || eng.loaded_model || "-")}</span>
        <span class="k">PID</span><span class="v">${eng.pid != null ? esc(eng.pid) : "-"}</span>
        ${eng.last_error ? `<span class="k">LAST ERROR</span><span class="v" style="color:var(--red)">${esc(eng.last_error)}</span>` : ""}
        ${busy && eng.busy_reason ? `<span class="k">BUSY</span><span class="v" style="color:var(--amber)">${esc(eng.busy_reason)}</span>` : ""}
      </div>
      ${eng.backend_control === false ? '<div class="placeholder">CONTROL_NOT_SUPPORTED - this backend is status-only in REINS v0.1. Inventory below is read-only.</div>' : ""}
      <div class="reins-models">
        <div class="k-title" style="margin:8px 0 4px">MODEL CATALOG (READ ONLY)</div>
        <div class="reins-catalog-hints">
          ${models.length ? models.map((m) => {
            const status = m.status || (m.switchable ? "AVAILABLE" : "DISABLED");
            const cur = (m.current || m.loaded) ? " - serving" : "";
            const why = (!m.switchable && m.reason) ? " - " + esc(m.reason) : "";
            return `<div class="reins-hint dim">${esc(m.display_name || m.id)} <span class="tag cap">${esc(status)}</span>${esc(cur)}${why}</div>`;
          }).join("") : '<div class="placeholder">No catalog entries.</div>'}
        </div>
        <div class="reins-hint dim">Model switching lives in the ENGINE + REINS tab - one operator surface per machine.</div>
      </div>
      ${eng.backend_control === false ? "" : `
      <div class="reins-actions">
        ${eng.state === "STOPPED" || eng.state === "ERROR"
          ? `<button class="btn primary reins-act" data-node="${esc(nodeId)}" data-engine="start" ${canControl ? "" : "disabled"}>START ENGINE</button>`
          : `<button class="btn reins-act" data-node="${esc(nodeId)}" data-engine="stop" ${canControl && !busy ? "" : "disabled"}>STOP ENGINE</button>
             <button class="btn reins-act" data-node="${esc(nodeId)}" data-engine="restart" ${canControl && !busy ? "" : "disabled"}>RESTART ENGINE</button>`}
      </div>`}
      <div class="reins-fb" data-node="${esc(nodeId)}">${inflight ? "operation in progress..." : ""}</div>`;
    panel.querySelectorAll(".reins-act").forEach((b) => b.addEventListener("click", () => reinsAction(b)));
  } catch (e) {
    panel.innerHTML = `<div class="reins-head"><span class="k-title">REINS</span></div>
      <div class="placeholder">Failed to load REINS status: ${esc(e.message || e)}</div>`;
  }
}

async function reinsAction(btn) {
  /* FACTS-tab engine lifecycle only. Model switching was removed from this
     panel in FMMS R0.1: two mutation surfaces on one machine card is the
     duplicate-control pattern this project has already paid for once. The
     single operator switching surface is ENGINE + REINS (opsPanelHtml). */
  const nodeId = btn.dataset.node;
  const engine = btn.dataset.engine;
  if (!engine) return;
  if (reinsBusyNodes.has(nodeId)) return;
  reinsBusyNodes.add(nodeId);
  document.querySelectorAll(`.reins-act[data-node="${cssAttr(nodeId)}"]`).forEach((b) => (b.disabled = true));
  const verb = `${engine} engine`;
  reinsFeedback(nodeId, `requesting ${verb}... (waiting for REINS to confirm real state)`);
  try {
    const res = await api(`/api/nodes/${encodeURIComponent(nodeId)}/reins/engine/${encodeURIComponent(engine)}`, { method: "POST" });
    reinsFeedback(nodeId, `${verb}: ${esc(res.state || "done")}`);
  } catch (e) {
    reinsFeedback(nodeId, `${verb} failed - ${e.message || e}`, true);
  } finally {
    reinsBusyNodes.delete(nodeId);
    await renderReinsPanel(nodeId);
    loadNodes(true); // reflect verified state everywhere; never optimistic
  }
}

/* ---------------- Nodes load / refresh ---------------- */

async function loadNodes(force) {
  const icon = $("refresh-icon");
  if (force) icon.classList.add("spinning");
  try {
    const data = force
      ? await api("/api/health/refresh", { method: "POST" })
      : await api("/api/nodes");
    nodesCache = data.nodes || [];
    renderTopology(); renderFleet();
    renderEngineering();
    renderRail(data);
    renderHeart();
    renderThought(); renderStatusStrip();
    apiOk = true;
    apiErr = "";
    tickCheckedAgo();
  } catch (e) {
    apiOk = false;
    apiErr = String(e.message || e);
    tickCheckedAgo();
  } finally {
    icon.classList.remove("spinning");
  }
}

async function loadStatusExtra() {
  try {
    const s = await api("/api/status");
    statusExtra = { modes_wired: s.modes_wired, modes_total: s.modes_total,
      latest_run: s.latest_run, auto_wake_enabled: !!(s.auto_wake && s.auto_wake.enabled),
      restore_after_job: !!(s.auto_wake && s.auto_wake.restore_after_job) };
    renderRail(s);
    renderThought(); renderStatusStrip();
    tickCheckedAgo();
  } catch {}
}

function renderOrchestrationPolicy() {
  const el = $("orchestration-control-body");
  if (!orchestrationPolicy) {
    el.innerHTML = '<div class="placeholder">Policy unavailable.</div>';
    return;
  }
  const p = orchestrationPolicy;
  const row = (label, value, action, enabled) => `<div class="rc-row rc-on"><b>${esc(label)}</b><span>${esc(value)}</span><button class="btn ghost orchestration-act" data-action="${esc(action)}" data-enabled="${enabled}" ${orchestrationBusy ? "disabled" : ""}>${enabled ? "TURN ON" : "TURN OFF"}</button></div>`;
  el.innerHTML = `
    ${row("AUTO WAKE", p.auto_wake_enabled ? "ARMED" : "OFF", "auto-wake", !p.auto_wake_enabled)}
    ${row("RESTORE", p.restore_after_job ? "ON" : "OFF", "restore", !p.restore_after_job)}
    <div class="rc-title" style="margin-top:10px">NODE PERMISSIONS</div>
    ${row("MSI", p.nodes.MSI ? "ALLOW" : "BLOCK", "node/MSI", !p.nodes.MSI)}
    ${row("DESKTOP", p.nodes.DESKTOP ? "ALLOW" : "BLOCK", "node/DESKTOP", !p.nodes.DESKTOP)}
    <div class="thought-note">Changes apply to new jobs only. Active lifecycle transactions keep their captured policy.</div>`;
  el.querySelectorAll(".orchestration-act").forEach((b) => b.addEventListener("click", () => updateOrchestrationPolicy(b)));
}

async function loadOrchestrationPolicy() {
  try {
    orchestrationPolicy = await api("/api/orchestration");
    statusExtra = statusExtra || {};
    statusExtra.auto_wake_enabled = orchestrationPolicy.auto_wake_enabled;
    statusExtra.restore_after_job = orchestrationPolicy.restore_after_job;
    renderOrchestrationPolicy();
    renderRail({});
  } catch {
    orchestrationPolicy = null;
    renderOrchestrationPolicy();
  }
}

async function updateOrchestrationPolicy(button) {
  if (orchestrationBusy) return;
  orchestrationBusy = true;
  renderOrchestrationPolicy();
  const action = button.dataset.action;
  const enabled = button.dataset.enabled === "true";
  const path = action.startsWith("node/")
    ? `/api/orchestration/nodes/${encodeURIComponent(action.split("/")[1])}/auto-wake`
    : `/api/orchestration/${action}`;
  try {
    orchestrationPolicy = await api(path, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    statusExtra = statusExtra || {};
    statusExtra.auto_wake_enabled = orchestrationPolicy.auto_wake_enabled;
    statusExtra.restore_after_job = orchestrationPolicy.restore_after_job;
  } catch (e) {
    alert(`Policy update failed: ${e.message || e}`);
  } finally {
    orchestrationBusy = false;
    renderOrchestrationPolicy();
    renderRail({});
  }
}

/* ---------------- SUPERBRAIN FABRIC ---------------- */

let superbrainState = null;
let superbrainBusy = false;
let superbrainJob = null;
let superbrainTimer = null;
let superbrainHistory = [];
let superbrainAskFeedback = "";
/* Viewport policy for SUPERBRAIN, in one place.
   The application may move the page exactly once, in direct response to an
   explicit ASK. Any real scroll gesture from the operator revokes that
   permission immediately, and streaming never asks for it again. */
let sbRevealPending = false;

function sbCancelReveal() { sbRevealPending = false; }

/* Only genuine input gestures count. The `scroll` event cannot be used here:
   programmatic scrolling fires it too, so it would cancel itself. */
function sbWatchOperatorGestures() {
  const opts = { passive: true, capture: true };
  window.addEventListener("wheel", sbCancelReveal, opts);
  window.addEventListener("touchmove", sbCancelReveal, opts);
  window.addEventListener("mousedown", sbCancelReveal, opts);
  window.addEventListener("keydown", (e) => {
    if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]
        .includes(e.key)) sbCancelReveal();
  }, { capture: true });
}

/* One scroll, for one ASK, and only if the operator has not moved since. */
function sbRevealAnswerOnce() {
  if (!sbRevealPending) return;
  sbRevealPending = false;
  const target = $("sb-answer") || $("superbrain-section");
  target?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
}

/* ---- the response pane is OWNED, not regenerated ----------------------
   `el.textContent = x` removes the element's child nodes. When that element
   is a scroll container, removing its children collapses scrollHeight, the
   browser clamps scrollTop to 0, and the reader is thrown to the top. That is
   what happened on every streamed token. So the pane is built once and only
   ever mutated: the text node is appended to, never replaced. */
let sbAnswerEl = null;         // the scroll container
let sbAnswerTextNode = null;   // the Text node inside it
let sbFollowAnswer = true;     // sticky: set from real scroll gestures

function sbNearBottom(el) {
  return el ? Derive.shouldAutoFollow(el.scrollTop, el.clientHeight, el.scrollHeight) : true;
}

/* Grow the answer without touching the container's children. */
function sbSetAnswerText(next) {
  if (!sbAnswerTextNode) return false;
  const cur = sbAnswerTextNode.data;
  if (cur === next) return false;
  if (next.startsWith(cur)) {
    sbAnswerTextNode.appendData(next.slice(cur.length));   // the normal case
  } else {
    sbAnswerTextNode.data = next;   // same node — no child is ever removed
  }
  return true;
}

function renderSuperbrainRail() {
  const el = $("ann-superbrain");
  if (!el || !superbrainState) return;
  const p = Derive.deriveSuperbrainPosture(superbrainState);
  el.textContent = p.fabric ? "FABRIC" : "UNKNOWN";
  const link = $("ann-superbrain-link");
  if (link) link.title = p.note;
}

/* What the pane should be showing, derived from the job alone. */
function superbrainAnswerView(j) {
  const stream = Derive.deriveStreamDisplay(j);
  if (j.state === "COMPLETE" && j.result && j.result.answer) {
    return { cls: "", text: j.result.answer, warn: false, cursor: false };
  }
  if (j.state === "FAILED") {
    return { cls: "failed", text: j.error || "failed", warn: false, cursor: false };
  }
  if (j.state === "INTERRUPTED") {
    return { cls: "interrupted", text: stream.text || j.error || "no output",
             warn: true, cursor: false };
  }
  return { cls: "streaming", text: stream.text || "…", warn: false, cursor: true };
}

/* Build the console scaffold ONCE. Everything after this is in-place mutation:
   no status change, poll, or metadata refresh may recreate these nodes. */
function buildSuperbrainConsole(host) {
  host.innerHTML = `
    <div class="sb-console">
      <h3 class="prompt-title">ASK SUPERBRAIN</h3>
      <div class="sb-route hidden" id="sb-route"><span class="sb-route-label" id="sb-route-label"></span><span class="sb-route-detail" id="sb-route-detail"></span></div>
      <label class="ask-hint" for="sb-prompt" id="sb-prompt-label">Your request to Superbrain Fabric</label>
      <textarea id="sb-prompt" rows="3" placeholder="Ask Superbrain…"></textarea>
      <div class="sb-console-row">
        <span class="ask-hint" id="sb-hint"></span>
        <span class="sb-fb" id="sb-ask-fb"></span>
        <button class="btn primary" id="btn-sb-ask">ASK SUPERBRAIN ▸</button>
      </div>
      <div class="sb-history hidden" id="sb-answer-block">
        <div class="sb-q" id="sb-question"></div>
        <div class="stream-warning hidden" id="sb-warning">STREAM INTERRUPTED — retained output is partial, not a completed answer.</div>
        <div class="sb-answer" id="sb-answer"><span class="sb-answer-text"></span><span class="stream-cursor" id="sb-cursor">▌</span></div>
      </div>
      <div class="sb-history-list" id="sb-older"></div>
    </div>`;

  sbAnswerEl = $("sb-answer");
  sbAnswerTextNode = doc_textNode(sbAnswerEl.querySelector(".sb-answer-text"));
  sbFollowAnswer = true;

  /* Auto-follow is owned by the reader. A real scroll gesture decides it, and
     it stays decided: scrolling away suspends following until the reader
     returns near the bottom themselves. Our own scroll-to-bottom also lands
     near the bottom, so it simply keeps following. */
  sbAnswerEl.addEventListener("scroll", () => {
    sbFollowAnswer = sbNearBottom(sbAnswerEl);
  }, { passive: true });

  $("btn-sb-ask").addEventListener("click", superbrainAsk);
  $("sb-prompt").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") superbrainAsk();
  });
}

function doc_textNode(span) {
  if (!span.firstChild) span.appendChild(document.createTextNode(""));
  return span.firstChild;
}

/* DOM order and keyboard order follow the active brain. Moving existing nodes
   keeps the two API lifecycles independent; a poll never clones a form. */
function syncPromptPriority(engaged) {
  // The task-facing assistant stays primary; the distributed console stays in Details.
  const parent = $("ask-section");
  if (parent) parent.dataset.promptPriority = "routed";
}

function renderSuperbrainConsole(p) {
  const host = $("sb-console-host");
  if (!host) return;
  const engaged = false;
  // Keep one copy of each form, including drafts and response-node ownership.
  const focusInHost = host.contains(document.activeElement);
  host.hidden = !engaged && !p.askable && !superbrainJob;
  syncPromptPriority(engaged);
  if (host.hidden) { if(focusInHost)$("ask-prompt").focus({preventScroll:true}); return; }
  if (!host.firstChild) buildSuperbrainConsole(host);

  /* R1-H: the route line states which implementation an ask goes to. */
  $("sb-route").classList.toggle("hidden", !p.routingLabel);
  $("sb-route").classList.toggle("fabric", !!p.fabric);
  $("sb-route-label").textContent = p.routingLabel || "";
  $("sb-route-detail").textContent = p.routingDetail ? " · " + p.routingDetail : "";
  $("sb-prompt-label").textContent = "Your request to Superbrain Fabric";
  $("sb-prompt").placeholder = "Ask Superbrain…";
  $("sb-hint").textContent = "R1 Fabric · resident models · refusals are reported";
  const askFb = $("sb-ask-fb");
  askFb.textContent = superbrainAskFeedback;
  askFb.classList.toggle("bad", superbrainAskFeedback.startsWith("✗"));
  $("sb-prompt").disabled = !p.askable;
  $("btn-sb-ask").disabled = !(p.askable && !superbrainBusy);

  const block = $("sb-answer-block");
  if (!superbrainJob) {
    block.classList.add("hidden");
  } else {
    const view = superbrainAnswerView(superbrainJob);
    block.classList.remove("hidden");
    $("sb-question").textContent = "▸ " + (superbrainJob.prompt_preview || superbrainJob.prompt || "");
    $("sb-warning").classList.toggle("hidden", !view.warn);
    $("sb-cursor").classList.toggle("hidden", !view.cursor);
    const cls = "sb-answer" + (view.cls ? " " + view.cls : "");
    if (sbAnswerEl.className !== cls) sbAnswerEl.className = cls;
    /* measure BEFORE growing, then only ever scroll to the tail */
    const grew = sbSetAnswerText(view.text);
    if (grew && sbFollowAnswer) sbAnswerEl.scrollTop = sbAnswerEl.scrollHeight;
  }

  const older = superbrainHistory.filter((h) => !superbrainJob || h.id !== superbrainJob.id);
  const olderHtml = older.slice(0, 6).map((h) =>
    `<div class="sb-history-row"><b>#${esc(h.index != null ? h.index : "?")}</b><span>${esc(h.prompt)}</span><span>${esc(h.ttft)}</span></div>`).join("");
  const olderEl = $("sb-older");
  if (olderEl.innerHTML !== olderHtml) olderEl.innerHTML = olderHtml;
}

function renderSuperbrain() {
  renderOrchestrationField();
  const body = $("sb-body");
  if (!body) return;
  if (!superbrainState) {
    body.innerHTML = '<div class="placeholder">SUPERBRAIN state unavailable — the control center API did not answer.</div>';
    return;
  }
  const sb = superbrainState;
  const p = Derive.deriveSuperbrainPosture(sb);

  const signature = p.routing || "UNKNOWN";
  if (body.dataset.sig !== signature) {
    body.innerHTML = `<div class="sb-head"><div><div class="sb-state ${esc(p.tone)}">${esc(p.headline)}</div><div class="sb-note">${esc(p.note)}</div></div></div>`;
    body.dataset.sig = signature;
  }
  renderSuperbrainConsole(p);
  renderSuperbrainRail();
}

async function loadSuperbrain() {
  try {
    superbrainState = await api("/api/superbrain");
  } catch {
    superbrainState = null;
  }
  renderSuperbrain();
  scheduleSuperbrainPoll();
}

function scheduleSuperbrainPoll() {
  /* cadence follows the derived posture — busy states are watched closely */
  const busy = superbrainState && Derive.deriveSuperbrainPosture(superbrainState).busy;
  const wanted = busy ? 2000 : 15000;
  if (superbrainTimer && superbrainTimer.every === wanted) return;
  if (superbrainTimer) clearInterval(superbrainTimer.id);
  const id = setInterval(loadSuperbrain, wanted);
  superbrainTimer = { id, every: wanted };
}

async function superbrainAsk() {
  const box = $("sb-prompt");
  if (!box) return;
  const prompt = box.value.trim();
  if (!prompt || superbrainBusy) return;
  superbrainBusy = true;
  superbrainAskFeedback = "";
  try {
    const res = await api("/api/superbrain/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt }),
    });
    superbrainJob = { id: res.job_id, mode: res.mode, state: res.state,
                      prompt_preview: prompt.slice(0, 200), stages: [] };
    box.value = "";
    /* a new question starts at the top of a fresh answer and follows it */
    sbFollowAnswer = true;
    if (sbAnswerTextNode) sbAnswerTextNode.data = "";
    /* an explicit ASK earns exactly one scroll — and only if the operator
       does not move first */
    sbRevealPending = true;
    renderSuperbrain();
    sbRevealAnswerOnce();
    pollSuperbrainJob(res.job_id);
  } catch (e) {
    superbrainAskFeedback = "✗ " + (e.message || e);
  } finally {
    superbrainBusy = false;
    renderSuperbrain();
  }
}

function pollSuperbrainJob(jobId) {
  const timer = setInterval(async () => {
    try {
      const job = await api("/api/jobs/" + jobId);
      superbrainJob = job;
      /* keep the topology lit without letting the generic job panel stream a
         second copy of this answer */
      setActiveJob(job);
      if (TERMINAL.has(job.state)) {
        clearInterval(timer);
        const m = job.superbrain_metrics || {};
        superbrainHistory.unshift({
          id: job.id,
          index: m.request_index,
          prompt: (job.prompt_preview || job.prompt || "").slice(0, 90),
          ttft: m.ttft_ms != null ? "TTFT " + (m.ttft_ms / 1000).toFixed(2) + "s" : "TTFT unavailable",
          metrics: m,
        });
        loadJobs();
        loadRuns();
        loadSuperbrain();
      }
      renderSuperbrain();
    } catch { clearInterval(timer); }
  }, 1200);
}

/* ---------------- PROJECTS Phase 1 — workspaces + controlled context ---
   Everything painted from /api/projects/*. Selection is explicit; asking
   with context goes through the projects bridge, which refuses honestly
   (vision, unsupported, oversized) before anything is sent. */

let pjProjects = [];
let pjSelected = null;
let pjDetail = null;       // {project, assets, folders, selection, requests, modalities}
let pjPending = null;      // local edit of the selection before APPLY
let pjFeedback = "";
let pjBusy = false;
/* Phase 5 — conversations + search (projects/ARCHITECTURE.md §12) */
let pjConversations = [];  // rows for the selected project
let pjConvSelected = null; // open conversation id
let pjConvDetail = null;   // {conversation, messages}
let pjConvTimer = null;    // poll handle while a request is in flight
let pjSearch = null;       // last search response (never touches context)

async function loadProjects() {
  try {
    pjProjects = (await api("/api/projects")).projects || [];
  } catch {
    pjProjects = null;
  }
  renderProjectsSummary();
  if (pjSelected) loadProject(pjSelected);
}

async function loadProject(pid) {
  if (pjSelected !== pid) {          // switching projects closes the open conversation
    pjConvSelected = null;
    pjConvDetail = null;
    pjSearch = null;
  }
  pjSelected = pid;
  try {
    pjDetail = await api(`/api/projects/${encodeURIComponent(pid)}`);
    try {
      pjDetail.analysis = (await api(`/api/projects/${encodeURIComponent(pid)}/analysis`)).runs || [];
    } catch { pjDetail.analysis = []; }
    try {
      pjConversations = (await api(`/api/projects/${encodeURIComponent(pid)}/conversations`)).conversations || [];
    } catch { pjConversations = []; }
    if (pjConvSelected) await loadConversation(pjConvSelected, { render: false });
    pjPending = JSON.parse(JSON.stringify(pjDetail.selection || {}));
    pjPending.selected_assets = pjPending.selected_assets || [];
    pjPending.selected_folder_files = pjPending.selected_folder_files || [];
  } catch (e) {
    pjDetail = null;
    pjFeedback = "✗ " + (e.message || e);
  }
  renderProjectsSummary();
  renderProjectBody();
}

function pjVisionAvailable() {
  // the dedicated vision profile is the route — never a coordinator worker
  return !!(pjDetail && pjDetail.vision && pjDetail.vision.available);
}

function renderProjectsSummary() {
  const host = $("pj-summary");
  if (!host) return;
  if (pjProjects === null) {
    host.innerHTML = '<div class="placeholder">Projects API unavailable.</div>';
    return;
  }
  const options = pjProjects.map((p) =>
    `<option value="${esc(p.id)}" ${p.id === pjSelected ? "selected" : ""}>${esc(p.name || p.id)}</option>`).join("");
  const selection = (pjDetail && pjDetail.selection) || {};
  const contextCount = (selection.selected_assets || []).length +
                       (selection.selected_folder_files || []).length;
  const counts = pjProjects.find((p) => p.id === pjSelected)?.counts;
  host.innerHTML = `
    <div class="tr-strip">
      <select id="pj-project-select">
        <option value="">— select a project —</option>${options}
      </select>
      <button class="btn ghost" id="btn-pj-new">+ NEW PROJECT</button>
      ${counts ? `<span class="tr-counts">assets ${counts.assets} · context ${contextCount} selected · images ${counts.images} · folders ${counts.folders}</span>` : ""}
      <span class="tr-note">membership is not context — you choose what each request sees</span>
    </div>`;
  $("pj-project-select").addEventListener("change", (e) => {
    if (e.target.value) { loadProject(e.target.value); $("pj-work-block").open = true; }
  });
  $("btn-pj-new").addEventListener("click", async () => {
    const name = prompt("Project name:");
    if (!name) return;
    try {
      const project = await api("/api/projects", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }) });
      pjSelected = project.id;
      await loadProjects();
      $("pj-work-block").open = true;
    } catch (e) { alert("Create failed: " + (e.message || e)); }
  });
}

function pjAssetSelected(assetId) {
  return (pjPending.selected_assets || []).some((s) => s.asset_id === assetId);
}

function pjFolderFileSelected(folderId, relpath) {
  return (pjPending.selected_folder_files || []).some(
    (s) => s.folder_id === folderId && s.relpath === relpath);
}

function pjChunkChoice(assetId) {
  const entry = (pjPending.selected_assets || []).find(
    (s) => s.asset_id === assetId);
  return entry ? entry.chunk_ids : null;
}

function pjAssetRow(a) {
  const d = Derive.deriveProjectAssetRow(a, pjVisionAvailable());
  const provenance = a.provenance || {};
  const dims = a.image && a.image.width != null
    ? ` · ${a.image.width}×${a.image.height}` : "";
  const selected = pjAssetSelected(a.id);
  const chunkIds = pjChunkChoice(a.id);
  const supported = (a.extraction || {}).supported;
  const scopeLabel = selected
    ? (chunkIds ? `${chunkIds.length} chunk(s)` : "whole file") : "";
  return `
    <div class="tr-row ${a.removed ? "is-missing" : ""}">
      ${d.selectable && !a.removed
        ? `<input type="checkbox" data-pj-sel="${esc(a.id)}" ${selected ? "checked" : ""}>`
        : `<span style="width:14px"></span>`}
      <span class="tr-id">${esc(a.name)}</span>
      <span class="sb-lib-stamp ${esc(d.tone)}" title="${esc(d.note)}">${esc(d.label)}</span>
      <span class="tr-meta">${esc(a.asset_kind)} · ${a.bytes} B${dims} · ${esc(provenance.origin || "?")}${provenance.original_path ? " · " + esc(provenance.original_path) : ""}</span>
      ${scopeLabel ? `<span class="sb-lib-stamp ok" title="context scope">${esc(scopeLabel)}</span>` : ""}
      <span class="tr-sha" title="${esc(a.sha256 || "")}">${esc((a.sha256 || "").slice(0, 12))}…</span>
      <span class="tr-actions">
        ${supported && selected && !a.removed ? `<button class="btn ghost" data-pj-chunks="${esc(a.id)}">CHUNKS</button>` : ""}
        ${a.asset_kind === "binary" && !a.removed ? `<button class="btn ghost" data-pj-analyze="${esc(a.id)}">ANALYZE</button>` : ""}
        ${!a.removed ? `<button class="btn ghost" data-pj-remove="${esc(a.id)}">REMOVE</button>` : ""}
      </span>
    </div>
    <div class="pj-inv hidden" id="pj-chunks-${esc(a.id)}"></div>
    <div class="pj-inv hidden" id="pj-analyze-${esc(a.id)}"></div>`;
}

async function projectShowAnalyze(assetId) {
  const holder = $(`pj-analyze-${assetId}`);
  if (!holder) return;
  if (!holder.classList.contains("hidden")) {
    holder.classList.add("hidden"); return;
  }
  const res = await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/analysis/adapters`,
                               undefined, "GET");
  if (!res) return;
  holder.classList.remove("hidden");
  const runs = (pjDetail.analysis || []).filter((r) => r.source.asset_id === assetId);
  holder.innerHTML = `
    <div class="tr-meta">Analysis produces a derived TEXT report — the binary bytes never enter a prompt. Reports appear as selectable files above.</div>
    ${res.adapters.map((ad) => `
      <div class="tr-row">
        <span class="tr-id">${esc(ad.id)}</span>
        <span class="sb-lib-stamp ${ad.available ? "ok" : "idle"}" title="${esc(ad.reason || "")}">${ad.available ? "AVAILABLE" : "UNAVAILABLE"}</span>
        <span class="tr-meta">params: ${esc(Object.keys(ad.params_schema).join(", ") || "none")}</span>
        <span class="tr-actions">${ad.available ? `<button class="btn primary" data-pj-runana="${esc(assetId)}|${esc(ad.id)}">RUN</button>` : ""}</span>
      </div>`).join("")}
    ${runs.length ? '<div class="tr-meta" style="margin-top:6px">runs on this file:</div>' : ""}
    ${runs.map((r) => `
      <div class="tr-row">
        <span class="tr-id">${esc(r.id)}</span>
        <span class="tr-meta">${esc(r.adapter)} · ${esc(r.summary_line || "")} · out sha ${esc((r.output_sha256 || "").slice(0, 10))}…${r.truncated ? " · TRUNCATED" : ""}</span>
        <span class="tr-preview">→ derived ${esc(r.derived_asset_id)}</span>
      </div>`).join("")}`;
  holder.querySelectorAll("[data-pj-runana]").forEach((b) =>
    b.addEventListener("click", () => {
      const [aid, adapterId] = b.dataset.pjRunana.split("|");
      projectRunAnalysis(aid, adapterId);
    }));
}

async function projectRunAnalysis(assetId, adapterId) {
  const res = await projectApi(
    `/api/projects/${encodeURIComponent(pjSelected)}/assets/${encodeURIComponent(assetId)}/analyze`,
    { adapter: adapterId });
  if (res) {
    pjFeedback = `✓ ${adapterId}: ${res.analysis.summary_line} → derived report ${res.analysis.derived_asset_id}${res.analysis.truncated ? " (truncated — see report)" : ""}`;
    loadProject(pjSelected);
  } else {
    renderProjectBody();
  }
}

async function projectShowChunks(assetId) {
  const res = await projectApi(
    `/api/projects/${encodeURIComponent(pjSelected)}/assets/${encodeURIComponent(assetId)}`,
    undefined, "GET");
  const holder = $(`pj-chunks-${assetId}`);
  if (!res || !holder) return;
  const chunks = ((res.chunks || {}).chunks || []);
  const chosen = new Set(pjChunkChoice(assetId) || []);
  holder.classList.remove("hidden");
  holder.innerHTML = `
    <div class="tr-meta">whole file = no chunks ticked · ticking chunks narrows the context to exactly those · pending until APPLY</div>
    ${chunks.map((c) => `
      <div class="tr-row">
        <input type="checkbox" data-pj-chunk="${esc(assetId)}|${esc(c.id)}" ${chosen.has(c.id) ? "checked" : ""}>
        <span class="tr-id">#${c.index}</span>
        <span class="tr-meta">lines ${c.start_line}–${c.end_line}${c.pages ? " · pages " + c.pages[0] + "–" + c.pages[1] : ""} · ${c.chars} chars</span>
        <span class="tr-preview" title="${esc(c.preview || "")}">${esc(c.preview || "")}</span>
      </div>`).join("") || '<div class="placeholder">No chunks (empty or unextracted).</div>'}`;
  holder.querySelectorAll("[data-pj-chunk]").forEach((box) =>
    box.addEventListener("change", () => {
      const [aid, chunkId] = box.dataset.pjChunk.split("|");
      const entry = (pjPending.selected_assets || []).find(
        (s) => s.asset_id === aid);
      if (!entry) return;
      const current = new Set(entry.chunk_ids || []);
      if (box.checked) current.add(chunkId); else current.delete(chunkId);
      entry.chunk_ids = current.size ? Array.from(current) : null;
      renderProjectBody();
      projectShowChunks(aid);
    }));
}

function pjFolderRow(f) {
  const d = Derive.deriveProjectFolderRow(f);
  return `
    <div class="tr-row">
      <span class="tr-id">${esc(f.label || f.id)}</span>
      <span class="sb-lib-stamp ${esc(d.tone)}">${esc(d.label)}</span>
      <span class="tr-meta">${esc(f.root)} · ${esc(d.note)}</span>
      <span class="tr-actions">
        <button class="btn ghost" data-pj-scan="${esc(f.id)}">RESCAN</button>
        <button class="btn ghost" data-pj-inv="${esc(f.id)}">FILES</button>
      </span>
    </div>
    <div class="pj-inv hidden" id="pj-inv-${esc(f.id)}"></div>`;
}

function renderProjectBody() {
  const host = $("pj-body");
  if (!host) return;
  if (!pjSelected || !pjDetail) {
    host.innerHTML = '<div class="placeholder">Select or create a project above.</div>';
    return;
  }
  const assets = pjDetail.assets || [];
  const folders = pjDetail.folders || [];
  const requests = pjDetail.requests || [];
  host.innerHTML = `
    <div class="tr-block">
      <div class="tr-head">FILES <span class="tr-note">snapshots — copied and hashed at import; checkbox = active context</span>
        <button class="btn ghost" id="btn-pj-upload" style="margin-left:auto">+ ADD FILE (PASTE)</button>
        <button class="btn ghost" id="btn-pj-import">+ IMPORT BY PATH</button></div>
      ${assets.map(pjAssetRow).join("") || '<div class="placeholder">No files.</div>'}
    </div>
    <div class="tr-block">
      <div class="tr-head">FOLDERS <span class="tr-note">LIVE references · explicit root · rescans only on request</span>
        <button class="btn ghost" id="btn-pj-folder" style="margin-left:auto">+ ADD FOLDER</button></div>
      ${folders.map(pjFolderRow).join("") || '<div class="placeholder">No folders attached.</div>'}
    </div>
    <div class="tr-block">
      <div class="tr-head">CONTEXT
        <button class="btn primary" id="btn-pj-apply" style="margin-left:auto">APPLY SELECTION</button></div>
      <div class="tr-meta">${(pjPending.selected_assets || []).length} file(s) + ${(pjPending.selected_folder_files || []).length} folder file(s) pending — nothing participates until applied</div>
    </div>
    <div class="tr-block">
      <div class="tr-head">CONVERSATIONS <span class="tr-note">durable — they survive restarts; each response records exactly what it saw</span>
        <button class="btn ghost" id="btn-pj-conv-new" style="margin-left:auto">+ NEW CONVERSATION</button></div>
      <div id="pj-conversations">${pjConversationArea()}</div>
    </div>
    <div class="tr-block">
      <div class="tr-head">SEARCH PROJECT <span class="tr-note">deterministic lexical search · finding ≠ context — attaching is explicit</span>
        <button class="btn ghost" id="btn-pj-reindex" style="margin-left:auto">REBUILD INDEX</button></div>
      <div class="tr-actions">
        <input id="pj-search-q" type="text" placeholder="search the project corpus…" style="flex:1"
               value="${esc(pjSearch ? pjSearch.query : "")}">
        <button class="btn primary" id="btn-pj-search">SEARCH</button>
      </div>
      <div id="pj-search-results">${pjSearchArea()}</div>
    </div>
    <div class="tr-block">
      <div class="tr-head">ASK THE LAB (WITH PROJECT CONTEXT)</div>
      <textarea id="pj-prompt" rows="3" placeholder="Ask with the selected context…" style="width:100%"></textarea>
      <div class="tr-actions" style="margin-top:6px">
        <button class="btn primary" id="btn-pj-ask">ASK ▸</button>
      </div>
    </div>
    <div class="tr-block">
      <div class="tr-head">REQUEST EVIDENCE <span class="tr-note">exact assets/chunks used, hashed at use — survives later removal</span></div>
      ${requests.map((r) => `
        <div class="tr-row">
          <span class="tr-id">${esc(r.id)}</span>
          <span class="tr-meta">job ${esc(r.job_id)} · ${r.context_items.length} item(s) · ${r.composed_chars} chars · ${esc((r.at || "").slice(0, 19))}</span>
          <span class="tr-preview">${esc(r.context_items.map((i) => i.label + (i.live ? " (LIVE)" : "")).join(", "))}</span>
        </div>`).join("") || '<div class="placeholder">No project requests yet.</div>'}
    </div>
    <div class="sb-fb ${pjFeedback.startsWith("✗") ? "bad" : ""}">${esc(pjFeedback)}</div>`;

  $("btn-pj-upload")?.addEventListener("click", projectUpload);
  $("btn-pj-import")?.addEventListener("click", projectImport);
  $("btn-pj-folder")?.addEventListener("click", projectAddFolder);
  $("btn-pj-apply")?.addEventListener("click", projectApplySelection);
  $("btn-pj-ask")?.addEventListener("click", projectAsk);
  $("btn-pj-conv-new")?.addEventListener("click", conversationCreate);
  $("btn-pj-reindex")?.addEventListener("click", projectRebuildIndex);
  $("btn-pj-search")?.addEventListener("click", projectSearch);
  $("pj-search-q")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") projectSearch();
  });
  bindConversationArea(host);
  bindSearchArea(host);
  host.querySelectorAll("[data-pj-sel]").forEach((box) =>
    box.addEventListener("change", () => {
      const assetId = box.dataset.pjSel;
      if (box.checked) {
        pjPending.selected_assets.push({ asset_id: assetId, chunk_ids: null });
      } else {
        pjPending.selected_assets = pjPending.selected_assets.filter(
          (s) => s.asset_id !== assetId);
      }
      renderProjectBody();
    }));
  host.querySelectorAll("[data-pj-remove]").forEach((b) =>
    b.addEventListener("click", () => projectRemoveAsset(b.dataset.pjRemove)));
  host.querySelectorAll("[data-pj-chunks]").forEach((b) =>
    b.addEventListener("click", () => projectShowChunks(b.dataset.pjChunks)));
  host.querySelectorAll("[data-pj-analyze]").forEach((b) =>
    b.addEventListener("click", () => projectShowAnalyze(b.dataset.pjAnalyze)));
  host.querySelectorAll("[data-pj-scan]").forEach((b) =>
    b.addEventListener("click", () => projectScan(b.dataset.pjScan)));
  host.querySelectorAll("[data-pj-inv]").forEach((b) =>
    b.addEventListener("click", () => projectShowInventory(b.dataset.pjInv)));
}

async function projectApi(path, body, method = "POST") {
  if (pjBusy) return null;
  pjBusy = true;
  try {
    const res = await api(path, body === undefined ? { method } : {
      method, headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body) });
    pjFeedback = "";
    return res;
  } catch (e) {
    pjFeedback = "✗ " + (e.message || e);
    return null;
  } finally {
    pjBusy = false;
  }
}

async function projectUpload() {
  const name = prompt("File name (txt, md, json, jsonl, csv are context-eligible):", "notes.md");
  if (!name) return;
  const text = prompt("Paste the content:");
  if (text == null) return;
  await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/assets`,
                   { name, text });
  loadProject(pjSelected);
}

async function projectImport() {
  const path = prompt("Local file path to import (one file, copied + hashed):");
  if (!path) return;
  await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/assets/import`,
                   { path });
  loadProject(pjSelected);
}

async function projectAddFolder() {
  const root = prompt("Folder root to attach (explicit scope — nothing outside it is ever read):");
  if (!root) return;
  const label = prompt("Label:", root);
  if (label == null) return;
  const res = await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/folders`,
                               { root, label });
  if (res && confirm("Folder attached. Run the first explicit scan now?")) {
    await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/folders/${encodeURIComponent(res.id)}/scan`);
  }
  loadProject(pjSelected);
}

async function projectScan(folderId) {
  const res = await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/folders/${encodeURIComponent(folderId)}/scan`);
  if (res && res.diff) {
    const diff = res.diff;
    pjFeedback = diff.first_scan
      ? `✓ first scan: ${res.files.length} file(s) inventoried`
      : `✓ rescan: +${diff.added.length} added · ~${diff.changed.length} changed · −${diff.removed.length} removed · ${diff.unchanged} unchanged — selection untouched`;
  }
  loadProject(pjSelected);
}

async function projectShowInventory(folderId) {
  const res = await projectApi(
    `/api/projects/${encodeURIComponent(pjSelected)}/folders/${encodeURIComponent(folderId)}`,
    undefined, "GET");
  const holder = $(`pj-inv-${folderId}`);
  if (!res || !holder) return;
  const files = ((res.inventory || {}).files || []);
  holder.classList.remove("hidden");
  holder.innerHTML = files.map((f) => `
    <div class="tr-row">
      ${f.context_eligible
        ? `<input type="checkbox" data-pj-ff="${esc(folderId)}|${esc(f.relpath)}" ${pjFolderFileSelected(folderId, f.relpath) ? "checked" : ""}>`
        : '<span style="width:14px"></span>'}
      <span class="tr-id">${esc(f.relpath)}</span>
      <span class="tr-meta">${esc(f.language || "")}${f.language ? " · " : ""}${f.bytes} B · ${f.sha256 ? "sha " + esc(f.sha256.slice(0, 10)) + "…" : esc(f.note || "not hashed")}</span>
      <span class="sb-lib-stamp ${f.context_eligible ? "ok" : "idle"}" title="${esc(f.note || "")}">${f.context_eligible ? "ELIGIBLE" : "NOT ELIGIBLE"}</span>
    </div>`).join("") || '<div class="placeholder">Inventory is empty — scan first.</div>';
  holder.querySelectorAll("[data-pj-ff]").forEach((box) =>
    box.addEventListener("change", () => {
      const [fid, relpath] = box.dataset.pjFf.split("|");
      if (box.checked) {
        pjPending.selected_folder_files.push({ folder_id: fid, relpath });
      } else {
        pjPending.selected_folder_files = pjPending.selected_folder_files.filter(
          (s) => !(s.folder_id === fid && s.relpath === relpath));
      }
    }));
}

async function projectRemoveAsset(assetId) {
  const reason = prompt("Remove this file from the project? The record and all request evidence survive.\n\nReason (optional):");
  if (reason == null) return;
  await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/assets/${encodeURIComponent(assetId)}/remove`,
                   { reason });
  loadProject(pjSelected);
}

async function projectApplySelection() {
  await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/context`, {
    selected_assets: pjPending.selected_assets,
    selected_folder_files: pjPending.selected_folder_files,
  }, "PUT");
  loadProject(pjSelected);
}

async function projectAsk() {
  const box = $("pj-prompt");
  if (!box || !box.value.trim()) return;
  const res = await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/ask`,
                               { prompt: box.value.trim() });
  if (res && res.answer != null) {
    // vision requests answer synchronously through the dedicated profile
    pjFeedback = `✓ ${res.request_id} answered by ${((res.vision || {}).model) || "vision worker"} (${((res.vision || {}).latency_ms) || "?"} ms):\n${res.answer}`;
    box.value = "";
    loadProject(pjSelected);
  } else if (res) {
    pjFeedback = `✓ job ${res.job_id} accepted with ${res.context_items} context item(s) — watch it in ACTIVITY`;
    box.value = "";
    loadJobs();
    loadProject(pjSelected);
  } else {
    renderProjectBody();
  }
}

/* ---------------- PROJECTS Phase 5 — conversations + search -----------
   Calm by default: a conversation list and a readable transcript. Depth on
   demand: per-message details expose mode/worker/model, job + request ids,
   hashes and the exact history window. All vocabulary derives in derive.js;
   every value comes from /api/projects/·/conversations and /search. */

function pjConversationArea() {
  if (!pjConvSelected || !pjConvDetail) {
    if (!pjConversations.length) {
      return '<div class="placeholder">No conversations yet — start one to make this project a durable investigation.</div>';
    }
    return pjConversations.map((c) => {
      const d = Derive.deriveConversationRow(c);
      return `
        <div class="tr-row">
          <span class="tr-id">${esc(c.title)}</span>
          <span class="sb-lib-stamp ${esc(d.tone)}">${esc(d.label)}</span>
          <span class="tr-meta">${esc(d.note)} · updated ${esc((c.updated_at || "").slice(0, 19))}</span>
          <span class="tr-actions"><button class="btn ghost" data-pj-conv="${esc(c.id)}">OPEN</button></span>
        </div>`;
    }).join("");
  }
  const conv = pjConvDetail.conversation || {};
  const messages = pjConvDetail.messages || [];
  const selection = (pjDetail && pjDetail.selection) || {};
  const contextCount = (selection.selected_assets || []).length +
                       (selection.selected_folder_files || []).length;
  const waiting = messages.some((m) => (m.request || {}).state === "SUBMITTED");
  return `
    <div class="tr-actions" style="margin-bottom:6px">
      <button class="btn ghost" id="btn-pj-conv-back">◂ ALL CONVERSATIONS</button>
      <span class="tr-id">${esc(conv.title || pjConvSelected)}</span>
      <span class="tr-meta">context: ${contextCount} item(s) selected travels with every message</span>
      <span style="margin-left:auto"></span>
      <button class="btn ghost" data-pj-export="json">EXPORT JSON</button>
      <button class="btn ghost" data-pj-export="markdown">EXPORT MARKDOWN</button>
      <button class="btn ghost" id="btn-pj-conv-archive">${conv.archived ? "UNARCHIVE" : "ARCHIVE"}</button>
    </div>
    ${messages.map(pjMessageRow).join("") ||
      '<div class="placeholder">No messages yet.</div>'}
    ${conv.archived
      ? '<div class="tr-meta">archived — unarchive to continue</div>'
      : `<div class="tr-actions" style="margin-top:6px">
           <textarea id="pj-conv-prompt" rows="2" placeholder="Continue this conversation…" style="flex:1"></textarea>
           <button class="btn primary" id="btn-pj-conv-send" ${waiting ? "disabled" : ""}>${waiting ? "WAITING…" : "SEND ▸"}</button>
         </div>`}`;
}

function pjMessageRow(m) {
  const d = Derive.deriveMessageStamp(m);
  const request = m.request || {};
  const pinned = !!m.pinned;
  const evidence = m.role === "assistant"
    ? `mode ${esc(m.mode || "?")} · worker ${esc(m.worker || "?")} · model ${esc(m.model || "?")} · physical ${esc(m.physical_identity || "?")} · job ${esc(m.job_id || "?")} · evidence ${esc(m.request_id || "?")} · sha256 ${esc((m.text_sha256 || "").slice(0, 16))}…`
    : `mode ${esc(request.mode || "?")} · state ${esc(request.state || "?")} · job ${esc(request.job_id || "—")} · evidence ${esc(request.request_id || "—")} · sha256 ${esc((m.text_sha256 || "").slice(0, 16))}…`;
  return `
    <div class="tr-row" style="align-items:flex-start">
      <span class="sb-lib-stamp ${esc(d.tone)}" title="${esc(d.note)}">${esc(d.label)}</span>
      <div style="flex:1;min-width:0">
        <div style="white-space:pre-wrap">${esc(m.text)}</div>
        ${d.note && d.label !== "AI RESPONSE" ? `<div class="tr-meta">${esc(d.note)}</div>` : ""}
        <details><summary class="tr-meta">evidence</summary>
          <div class="tr-meta">${evidence}</div>
          ${request.request_id ? `<div class="tr-meta" data-pj-evidence="${esc(request.request_id)}">history window: open the request record for included/excluded messages</div>` : ""}
        </details>
      </div>
      <span class="tr-actions">
        <button class="btn ghost" data-pj-pin="${esc(m.id)}|${pinned ? "0" : "1"}" title="pinned messages always participate in continuation">${pinned ? "UNPIN" : "PIN"}</button>
      </span>
    </div>`;
}

async function loadConversation(cid, { render = true } = {}) {
  try {
    pjConvDetail = await api(`/api/projects/${encodeURIComponent(pjSelected)}/conversations/${encodeURIComponent(cid)}`);
    pjConvSelected = cid;
  } catch (e) {
    pjConvDetail = null;
    pjConvSelected = null;
    pjFeedback = "✗ " + (e.message || e);
  }
  if (render) renderProjectBody();
  schedulePjConvPoll();
}

function schedulePjConvPoll() {
  if (pjConvTimer) { clearTimeout(pjConvTimer); pjConvTimer = null; }
  const messages = (pjConvDetail || {}).messages || [];
  if (pjConvSelected &&
      messages.some((m) => (m.request || {}).state === "SUBMITTED")) {
    pjConvTimer = setTimeout(() => loadConversation(pjConvSelected), 2000);
  }
}

function bindConversationArea(host) {
  host.querySelectorAll("[data-pj-conv]").forEach((b) =>
    b.addEventListener("click", () => loadConversation(b.dataset.pjConv)));
  $("btn-pj-conv-back")?.addEventListener("click", () => {
    pjConvSelected = null;
    pjConvDetail = null;
    loadProject(pjSelected);
  });
  $("btn-pj-conv-send")?.addEventListener("click", conversationSend);
  $("btn-pj-conv-archive")?.addEventListener("click", conversationToggleArchive);
  host.querySelectorAll("[data-pj-pin]").forEach((b) =>
    b.addEventListener("click", async () => {
      const [mid, flag] = b.dataset.pjPin.split("|");
      await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/conversations/${encodeURIComponent(pjConvSelected)}/messages/${encodeURIComponent(mid)}/pin`,
                       { pinned: flag === "1" });
      loadConversation(pjConvSelected);
    }));
  host.querySelectorAll("[data-pj-export]").forEach((b) =>
    b.addEventListener("click", () => conversationExport(b.dataset.pjExport)));
}

async function conversationCreate() {
  if (!pjSelected) return;
  const title = prompt("Conversation title (e.g. Boot-chain investigation):");
  if (!title) return;
  const res = await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/conversations`,
                               { title });
  if (res) {
    await loadProject(pjSelected);
    loadConversation(res.id);
  } else {
    renderProjectBody();
  }
}

async function conversationSend() {
  const box = $("pj-conv-prompt");
  if (!box || !box.value.trim() || !pjConvSelected) return;
  const res = await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/conversations/${encodeURIComponent(pjConvSelected)}/messages`,
                               { prompt: box.value.trim() });
  if (res) {
    pjFeedback = "";
    box.value = "";
  }
  // refused sends are persisted with their honest state — reload either way
  loadConversation(pjConvSelected);
}

async function conversationToggleArchive() {
  const conv = (pjConvDetail || {}).conversation || {};
  const archived = !conv.archived;
  const reason = archived ? (prompt("Archive reason (optional):") || "") : "";
  await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/conversations/${encodeURIComponent(pjConvSelected)}`,
                   { archived, reason }, "PATCH");
  await loadProject(pjSelected);
  loadConversation(pjConvSelected);
}

async function conversationExport(format) {
  const res = await projectApi(
    `/api/projects/${encodeURIComponent(pjSelected)}/conversations/${encodeURIComponent(pjConvSelected)}/export?format=${encodeURIComponent(format)}`,
    undefined, "GET");
  if (!res) { renderProjectBody(); return; }
  const blob = new Blob([res.content], { type: res.media_type });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = res.filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function pjSearchArea() {
  if (!pjSearch) {
    return '<div class="placeholder">Search is explicit: build the index, then query. Results never enter context by themselves.</div>';
  }
  const results = pjSearch.results || [];
  return `
    <div class="tr-meta">index built ${esc((pjSearch.index_built_at || "").slice(0, 19))} · ${pjSearch.chunks_searched} chunk(s) searched · terms: ${esc((pjSearch.terms || []).join(", "))}</div>
    ${results.map((r, i) => {
      const d = Derive.deriveSearchResultRow(r);
      return `
        <div class="tr-row">
          <span class="tr-id">${esc(r.name)}</span>
          <span class="sb-lib-stamp ${esc(d.tone)}">${esc(d.label)}</span>
          <span class="tr-meta">${esc(d.note)}</span>
          <span class="tr-preview" title="${esc(r.preview)}">${esc(r.preview)}</span>
          <span class="tr-actions"><button class="btn ghost" data-pj-attach="${i}">ADD CHUNK TO CONTEXT</button></span>
        </div>`;
    }).join("") || '<div class="placeholder">No matches.</div>'}
    ${results.length ? `<div class="tr-actions" style="margin-top:6px">
        <button class="btn ghost" id="btn-pj-attach-all">ADD RESULT SET TO CONTEXT (${results.length})</button>
      </div>` : ""}`;
}

function bindSearchArea(host) {
  host.querySelectorAll("[data-pj-attach]").forEach((b) =>
    b.addEventListener("click", () =>
      projectAttachResults([pjSearch.results[Number(b.dataset.pjAttach)]])));
  $("btn-pj-attach-all")?.addEventListener("click", () =>
    projectAttachResults(pjSearch.results));
}

async function projectSearch() {
  const box = $("pj-search-q");
  if (!box || !box.value.trim()) return;
  const res = await projectApi(
    `/api/projects/${encodeURIComponent(pjSelected)}/search?q=${encodeURIComponent(box.value.trim())}&limit=10`,
    undefined, "GET");
  if (res) pjSearch = res;
  renderProjectBody();
}

async function projectRebuildIndex() {
  const res = await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/search/index`, {});
  if (res) {
    pjFeedback = `✓ index rebuilt: ${res.chunk_count} chunk(s)` +
                 (res.skipped.length ? ` · ${res.skipped.length} skipped (binary/removed — never indexed)` : "");
    if (pjSearch) { pjSearch = null; }
  }
  renderProjectBody();
}

async function projectAttachResults(results) {
  const res = await projectApi(`/api/projects/${encodeURIComponent(pjSelected)}/search/attach`,
                               { results });
  if (res) {
    pjFeedback = `✓ attached ${res.attached} result(s) to the context selection — visible under CONTEXT`;
    await loadProject(pjSelected);
  } else {
    renderProjectBody();
  }
}

/* ---------------- TRAINING workbench (activation UI) ----------------
   Dataset curation, jobs, evaluation/measurement, verdicts, and explicit
   promotion. Vocabulary from Derive.deriveTraining*; values from
   /api/training/*. Backend is authoritative: COMPLETE != ADOPTED. */

let trProjects = [];
let trSelected = null;      // project id
let trDetail = null;        // {project, sources, datasets}
let trRecords = null;       // {total, records}
let trRecordFilter = { status: "", source: "" };
let trSample = null;        // {dataset, samples} from the read-only endpoint
let trFeedback = "";
let trBusy = false;
let trJobs = [];            // Phase 2 — job rows for the selected project
let trJobsTimer = null;
let trJobDetail = null;     // expanded job view (validation, steps, artifacts)
let trEvals = [];           // Phase 3 — eval run rows
let trAdapters = [];        // Phase 3 — registry rows
let trEvalDetail = null;    // blind A/B view of one eval run
  let trEvalStarting = false; // disable double-submit while paired eval runs
  let trLastEvalAttempt = null; // last eval_job_id / refusal attempt id
let trLineage = null;       // lineage graph of one adapter

async function loadTrainingProjects() {
  try {
    trProjects = (await api("/api/training/projects")).projects || [];
  } catch {
    trProjects = null;
  }
  renderTrainingSummary();
  if (trSelected) loadTrainingProject(trSelected);
}

async function loadTrainingProject(pid) {
  trSelected = pid;
  try {
    trDetail = await api(`/api/training/projects/${encodeURIComponent(pid)}`);
    const params = new URLSearchParams({ limit: "50" });
    if (trRecordFilter.status) params.set("status", trRecordFilter.status);
    if (trRecordFilter.source) params.set("source", trRecordFilter.source);
    trRecords = await api(`/api/training/projects/${encodeURIComponent(pid)}/records?` + params);
    trJobs = (await api(`/api/training/projects/${encodeURIComponent(pid)}/jobs`)).jobs || [];
    trEvals = (await api(`/api/training/projects/${encodeURIComponent(pid)}/evals`)).runs || [];
    trAdapters = (await api(`/api/training/projects/${encodeURIComponent(pid)}/adapters`)).adapters || [];
  } catch (e) {
    trDetail = null; trRecords = null; trJobs = []; trEvals = []; trAdapters = [];
    trFeedback = "✗ " + (e.message || e);
  }
  renderTrainingSummary();
  renderTrainingBody();
  scheduleTrainingJobsPoll();
}

function scheduleTrainingJobsPoll() {
  const live = (trJobs || []).some((j) =>
    Derive.deriveTrainingJobState(j.state).live);
  const wanted = live ? 2000 : 0;
  if (trJobsTimer && trJobsTimer.every === wanted) return;
  if (trJobsTimer) { clearInterval(trJobsTimer.id); trJobsTimer = null; }
  if (wanted) {
    const id = setInterval(() => { if (trSelected) loadTrainingProject(trSelected); }, wanted);
    trJobsTimer = { id, every: wanted };
  }
}

function renderTrainingSummary() {
  const host = $("tr-summary");
  if (!host) return;
  if (trProjects === null) {
    host.innerHTML = '<div class="placeholder">Training API unavailable.</div>';
    return;
  }
  const options = trProjects.map((p) =>
    `<option value="${esc(p.id)}" ${p.id === trSelected ? "selected" : ""}>${esc(p.name || p.id)}</option>`).join("");
  const counts = trProjects.find((p) => p.id === trSelected)?.counts;
  host.innerHTML = `
    <div class="tr-strip">
      <select id="tr-project-select">
        <option value="">— select a training project —</option>${options}
      </select>
      <button class="btn ghost" id="btn-tr-new">+ NEW PROJECT</button>
      ${counts ? `<span class="tr-counts">${counts.sources} sources · ${counts.records} records · ${counts.included} included</span>` : ""}
      <span class="tr-note">explicit imports only — nothing is trained on without review and an inspection ack</span>
    </div>`;
  $("tr-project-select").addEventListener("change", (e) => {
    const pid = e.target.value;
    if (pid) { loadTrainingProject(pid); $("tr-work-block").open = true; }
  });
  $("btn-tr-new").addEventListener("click", trainingCreateProject);
}

async function trainingCreateProject() {
  const name = prompt("Training project name:");
  if (!name) return;
  try {
    const project = await api("/api/training/projects", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    trSelected = project.id;
    await loadTrainingProjects();
    $("tr-work-block").open = true;
  } catch (e) { alert("Create failed: " + (e.message || e)); }
}

function trSourceRow(src) {
  const d = Derive.deriveTrainingSourceRow(src);
  const sha = ((src.files || [])[0] || {}).sha256 || "";
  return `
    <div class="tr-row ${d.tone === "bad" ? "is-bad" : ""}">
      <span class="tr-id">${esc(src.id)}</span>
      <span class="sb-lib-stamp ${esc(d.tone)}">${esc(d.label)}</span>
      <span class="tr-meta">${esc(src.source_kind)} · ${esc((src.origin || {}).description || "")}</span>
      <span class="tr-meta" title="why included">${esc(src.why_included || "")}</span>
      <span class="tr-sha" title="${esc(sha)}">${esc(sha.slice(0, 12))}…</span>
      <span class="tr-actions">
        ${!src.revoked && !src.extracted_at ? `<button class="btn ghost" data-tr-extract="${esc(src.id)}">EXTRACT</button>` : ""}
        ${!src.revoked && src.extracted_at ? `<button class="btn ghost" data-tr-includeall="${esc(src.id)}">INCLUDE ALL</button>` : ""}
        ${!src.revoked ? `<button class="btn sb-danger" data-tr-revoke="${esc(src.id)}">REVOKE</button>` : `<span class="tr-meta">${esc(d.note)}</span>`}
      </span>
    </div>`;
}

function trRecordRow(r) {
  const d = Derive.deriveTrainingRecordStatus(r.status);
  const origin = r.origin || {};
  const preview = JSON.stringify(r.example || {}).slice(0, 110);
  const provenance = origin.kind === "manual"
    ? `manual · ${esc(origin.author || "?")}`
    : `${esc(origin.kind || "?")} · ${esc(origin.source_id || "?")}${origin.locator ? " · " + esc(origin.locator) : ""}`;
  const reviewable = r.status === "EXTRACTED" || r.status === "INCLUDED" || r.status === "EXCLUDED";
  return `
    <div class="tr-row">
      <span class="tr-id">${esc(r.id)}</span>
      <span class="sb-lib-stamp ${esc(d.tone)}" title="${esc(d.note)}">${esc(d.label)}</span>
      <span class="tr-meta tr-prov">${provenance}</span>
      <span class="tr-preview" title="${esc(preview)}">${esc(preview)}</span>
      <span class="tr-actions">
        ${reviewable && r.status !== "INCLUDED" ? `<button class="btn ghost" data-tr-include="${esc(r.id)}">INCLUDE</button>` : ""}
        ${reviewable && r.status !== "EXCLUDED" ? `<button class="btn ghost" data-tr-exclude="${esc(r.id)}">EXCLUDE</button>` : ""}
      </span>
    </div>`;
}

function trDatasetRow(ds) {
  const d = Derive.deriveTrainingDatasetRow(ds);
  const counts = ds.counts || {};
  return `
    <div class="tr-row">
      <span class="tr-id">${esc(ds.id)}</span>
      <span class="sb-lib-stamp ${esc(d.tone)}" title="${esc(d.note)}">${esc(d.gate)}</span>
      <span class="tr-meta">${counts.train ?? "?"} train / ${counts.val ?? "?"} val · frozen ${esc((ds.built_at || "").slice(0, 10))}</span>
      <span class="tr-actions">
        <button class="btn ghost" data-tr-inspect="${esc(ds.id)}">INSPECT</button>
        ${d.tone === "warn" ? `<button class="btn primary" data-tr-ack="${esc(ds.id)}">ACK INSPECTION</button>` : ""}
      </span>
    </div>`;
}

function renderTrainingBody() {
  const host = $("tr-body");
  if (!host) return;
  if (!trSelected || !trDetail) {
    host.innerHTML = '<div class="placeholder">Select or create a project above.</div>';
    return;
  }
  const sources = trDetail.sources || [];
  const datasets = trDetail.datasets || [];
  const records = (trRecords && trRecords.records) || [];
  const filters = ["", "EXTRACTED", "INCLUDED", "EXCLUDED", "REVOKED"].map((s) =>
    `<option value="${s}" ${trRecordFilter.status === s ? "selected" : ""}>${s || "ALL STATUSES"}</option>`).join("");
  host.innerHTML = `
    <div class="tr-block">
      <div class="tr-head">SOURCES <span class="tr-note">explicit imports — snapshots with SHA-256, never live references</span>
        <button class="btn ghost" id="btn-tr-import" style="margin-left:auto">+ IMPORT SOURCE</button></div>
      ${sources.map(trSourceRow).join("") || '<div class="placeholder">No sources imported.</div>'}
    </div>
    <div class="tr-block">
      <div class="tr-head">RECORDS <span class="tr-note">review is the gate — only INCLUDED records can enter a dataset</span>
        <select id="tr-status-filter" style="margin-left:auto">${filters}</select></div>
      ${records.map(trRecordRow).join("") || '<div class="placeholder">No records match.</div>'}
      ${trRecords && trRecords.total > records.length ? `<div class="tr-note">showing ${records.length} of ${trRecords.total}</div>` : ""}
    </div>
    <div class="tr-block">
      <div class="tr-head">DATASET VERSIONS <span class="tr-note">frozen and immutable — corrections mean a new version</span>
        <button class="btn primary" id="btn-tr-build" style="margin-left:auto">BUILD DATASET</button></div>
      ${datasets.map(trDatasetRow).join("") || '<div class="placeholder">No dataset versions built.</div>'}
    </div>
    ${trSample ? `
    <div class="tr-block">
      <div class="tr-head">INSPECTION · ${esc(trSample.dataset)} <span class="tr-note">read-only sample — acknowledging is the separate explicit act</span>
        <button class="btn ghost" id="btn-tr-close-sample" style="margin-left:auto">CLOSE</button></div>
      ${trSample.samples.map((s) => `
        <div class="tr-sample">
          <div class="tr-meta">${esc(s.record_id)} · ${esc(s.origin.kind || "?")}${s.origin.source_id ? " · " + esc(s.origin.source_id) : ""}${s.origin.locator ? " · " + esc(s.origin.locator) : ""}</div>
          <pre class="tr-text">${esc(s.text || "")}</pre>
        </div>`).join("")}
    </div>` : ""}
    <div class="tr-block">
      <div class="tr-head">RUNS <span class="tr-note">active training workbench — validate, start, observe, measure</span>
        <button class="btn ghost" id="btn-tr-newjob" style="margin-left:auto">+ NEW RUN (DRAFT)</button></div>
      ${trJobs.map(trJobRow).join("") || '<div class="placeholder">No training runs drafted.</div>'}
      ${trJobDetail ? trJobDetailHtml(trJobDetail) : ""}
    </div>
    <div class="tr-block">
      <div class="tr-head">EVALUATION <span class="tr-note">blind A/B · verdicts are explicit — nothing adopts from loss or win-rate</span>
        <button class="btn ghost" id="btn-tr-neweval" style="margin-left:auto" ${trEvalStarting ? "disabled" : ""}>+ NEW EVALUATION</button></div>
      <div class="tr-meta">Note: paired eval runs synchronously in this request (runner=executor); keep the panel open. No queue is claimed. Last attempt: ${esc(trLastEvalAttempt || "none")}.</div>
      ${trEvals.map(trEvalRow).join("") || '<div class="placeholder">No evaluation runs.</div>'}
      ${trEvalDetail ? trEvalDetailHtml(trEvalDetail) : ""}
    </div>
    <div class="tr-block">
      <div class="tr-head">REGISTRY <span class="tr-note">lineage by id and hash · promotion to the model catalog is an explicit act</span></div>
      ${trAdapters.map(trAdapterRow).join("") || '<div class="placeholder">No adapters registered — one appears when a run COMPLETEs.</div>'}
      ${trLineage ? trLineageHtml(trLineage) : ""}
    </div>
    <div class="sb-fb ${trFeedback.startsWith("✗") ? "bad" : ""}">${esc(trFeedback)}</div>`;

  $("btn-tr-import")?.addEventListener("click", trainingImportSource);
  $("btn-tr-build")?.addEventListener("click", trainingBuildDataset);
  $("btn-tr-close-sample")?.addEventListener("click", () => { trSample = null; renderTrainingBody(); });
  $("tr-status-filter")?.addEventListener("change", (e) => {
    trRecordFilter.status = e.target.value;
    loadTrainingProject(trSelected);
  });
  host.querySelectorAll("[data-tr-extract]").forEach((b) =>
    b.addEventListener("click", () => trainingSourceAction(b.dataset.trExtract, "extract")));
  host.querySelectorAll("[data-tr-includeall]").forEach((b) =>
    b.addEventListener("click", () => trainingSourceAction(b.dataset.trIncludeall, "include_all")));
  host.querySelectorAll("[data-tr-revoke]").forEach((b) =>
    b.addEventListener("click", () => trainingRevokeSource(b.dataset.trRevoke)));
  host.querySelectorAll("[data-tr-include]").forEach((b) =>
    b.addEventListener("click", () => trainingReviewRecord(b.dataset.trInclude, "INCLUDED")));
  host.querySelectorAll("[data-tr-exclude]").forEach((b) =>
    b.addEventListener("click", () => trainingReviewRecord(b.dataset.trExclude, "EXCLUDED")));
  host.querySelectorAll("[data-tr-inspect]").forEach((b) =>
    b.addEventListener("click", () => trainingInspect(b.dataset.trInspect)));
  host.querySelectorAll("[data-tr-ack]").forEach((b) =>
    b.addEventListener("click", () => trainingAck(b.dataset.trAck)));
  $("btn-tr-newjob")?.addEventListener("click", trainingNewJob);
  $("btn-tr-close-job")?.addEventListener("click", () => { trJobDetail = null; renderTrainingBody(); });
  host.querySelectorAll("[data-tr-job]").forEach((b) =>
    b.addEventListener("click", () => trainingJobDetail(b.dataset.trJob)));
  host.querySelectorAll("[data-tr-jvalidate]").forEach((b) =>
    b.addEventListener("click", () => trainingJobValidate(b.dataset.trJvalidate)));
  host.querySelectorAll("[data-tr-jstart]").forEach((b) =>
    b.addEventListener("click", () => trainingJobStart(b.dataset.trJstart)));
  host.querySelectorAll("[data-tr-jcancel]").forEach((b) =>
    b.addEventListener("click", () => trainingJobCancel(b.dataset.trJcancel)));
  $("btn-tr-close-eval")?.addEventListener("click", () => { trEvalDetail = null; renderTrainingBody(); });
  $("btn-tr-neweval")?.addEventListener("click", () => trainingStartEval());
  host.querySelectorAll("[data-tr-starteval]").forEach((b) =>
    b.addEventListener("click", () => trainingStartEval({
      job_id: b.dataset.trStartevalJob || undefined,
      adapter_id: b.dataset.trStartevalAdapter || undefined,
    })));
  host.querySelectorAll("[data-tr-promote-peft]").forEach((b) =>
    b.addEventListener("click", () => trainingPromotePeft(b.dataset.trPromotePeft)));
  $("btn-tr-close-lineage")?.addEventListener("click", () => { trLineage = null; renderTrainingBody(); });
  host.querySelectorAll("[data-tr-eval]").forEach((b) =>
    b.addEventListener("click", () => trainingEvalDetail(b.dataset.trEval)));
  host.querySelectorAll("[data-tr-rate]").forEach((b) =>
    b.addEventListener("click", () => {
      const [promptId, better] = b.dataset.trRate.split(":");
      trainingRate(trEvalDetail.id, promptId, better);
    }));
  host.querySelectorAll("[data-tr-verdict]").forEach((b) =>
    b.addEventListener("click", () => trainingVerdict(trEvalDetail.id, b.dataset.trVerdict)));
  host.querySelectorAll("[data-tr-lineage]").forEach((b) =>
    b.addEventListener("click", () => trainingLineage(b.dataset.trLineage)));
  host.querySelectorAll("[data-tr-export]").forEach((b) =>
    b.addEventListener("click", () => trainingRecordExport(b.dataset.trExport)));
  host.querySelectorAll("[data-tr-promote]").forEach((b) =>
    b.addEventListener("click", () => {
      const [adapterId, exportId] = b.dataset.trPromote.split(":");
      trainingPromote(adapterId, exportId);
    }));
}

function trJobRow(j) {
  const d = Derive.deriveTrainingJobState(j.state);
  const p = Derive.deriveTrainingJobProgress(j);
  return `
    <div class="tr-row ${d.tone === "bad" ? "is-bad" : ""}">
      <span class="tr-id">${esc(j.id)}</span>
      <span class="sb-lib-stamp ${esc(d.tone)}" title="${esc(d.note)}">${esc(d.label)}</span>
      <span class="tr-meta">${esc(j.node || "?")} · ${esc(j.dataset_version || "?")}</span>
      <span class="tr-preview">${esc(d.live || j.state === "COMPLETE" ? p.line : (j.error_code || ""))}</span>
      <span class="tr-actions">
        <button class="btn ghost" data-tr-job="${esc(j.id)}">DETAIL</button>
        ${j.state === "DRAFT" ? `<button class="btn ghost" data-tr-jvalidate="${esc(j.id)}">VALIDATE</button>
          <button class="btn primary" data-tr-jstart="${esc(j.id)}">START RUN</button>` : ""}
        ${d.live && j.state !== "CANCELING" ? `<button class="btn sb-danger" data-tr-jcancel="${esc(j.id)}">CANCEL</button>` : ""}
      </span>
    </div>`;
}

function trJobDetailHtml(job) {
  const validation = job.validation;
  const issues = (validation && validation.issues) || [];
  const est = validation && validation.estimate;
  const steps = (job.steps || []).map((s) =>
    `<span class="tr-meta">${esc(s.state)} ${esc((s.at || "").slice(11, 19))}</span>`).join(" → ");
  const artifacts = (job.artifacts || []).map((a) =>
    `<div class="tr-meta">${esc(a.path)} · ${a.bytes} B · sha256 ${esc((a.sha256 || "").slice(0, 12))}…</div>`).join("");
  return `
    <div class="tr-sample">
      <div class="tr-head">RUN EVIDENCE · ${esc(job.id)}
        <button class="btn ghost" id="btn-tr-close-job" style="margin-left:auto">CLOSE</button></div>
      <div class="tr-meta">${steps}</div>
      ${job.error ? `<div class="tr-meta" style="color:var(--red)">${esc(job.error_code || "")}: ${esc(job.error)}</div>` : ""}
      ${issues.length ? `<div class="tr-meta">validation issues:</div>` +
        issues.map((i) => `<div class="tr-meta">· <b>${esc(i.code)}</b> ${esc(i.detail || "")}${i.owner ? " — owner: " + esc(i.owner) : ""}${i.remedy ? " · remedy: " + esc(i.remedy) : ""}</div>`).join("")
        : validation ? '<div class="tr-meta">validation: no issues</div>' : ""}
      ${est ? `<div class="tr-meta">estimate (labelled estimate): ${est.weights_gb} weights + ${est.adapter_gb} adapter + ${est.activations_gb} activations + ${est.headroom_gb} headroom = ${est.total_gb} GB vs ${est.vram_free_gb} GB free → ${est.fits ? "fits" : "does not fit"}</div>` : ""}
      ${artifacts ? `<div class="tr-meta">artifacts:</div>${artifacts}` : ""}
      ${(() => {
        const hv = Derive.deriveTrainingHoldout(job.holdout);
        return `<div class="tr-meta" data-tr-holdout-kind="${esc(hv.kind)}" style="${hv.kind === "failed" ? "color:var(--red)" : ""}">measurement: <b>${esc(hv.label)}</b> — ${esc(hv.line)}</div>`;
      })()}
      ${job.state === "COMPLETE" ? `<div class="tr-actions"><button class="btn primary" data-tr-starteval data-tr-starteval-job="${esc(job.id)}"${trEvalStarting ? " disabled" : ""}>START EVALUATION</button></div>` : ""}
    </div>`;
}

/* ---- Phase 3: evaluation rows + blind A/B detail ---- */

function trEvalRow(run) {
  const d = Derive.deriveTrainingEvalRow(run);
  return `
    <div class="tr-row ${d.tone === "bad" ? "is-bad" : ""}">
      <span class="tr-id">${esc(run.id)}</span>
      <span class="sb-lib-stamp ${esc(d.tone)}">${esc(d.label)}</span>
      <span class="tr-meta">adapter ${esc(run.adapter_id || "?")} · job ${esc(run.job_id || "?")}</span>
      <span class="tr-preview">${esc(d.line)}</span>
      <span class="tr-actions">
        <button class="btn ghost" data-tr-eval="${esc(run.id)}">RATE / REVIEW</button>
      </span>
    </div>`;
}

function trEvalDetailHtml(view) {
  const s = Derive.deriveTrainingEvalSummary(view);
  const holdoutView = Derive.deriveTrainingHoldout(view.holdout);
  const holdoutLine = `<b>${esc(holdoutView.label)}</b> — ${esc(holdoutView.line)}`;
  const regressions = (view.regressions || []).map((r) =>
    `<div class="tr-meta" style="color:var(--red)">REGRESSION · ${esc(r.prompt_id)} — ${esc(r.detail)}</div>`).join("");
  const bothFailed = (view.check_failures || []).map((r) =>
    `<div class="tr-meta">both failed · ${esc(r.prompt_id)} — ${esc(r.detail)}</div>`).join("");
  const pairs = (view.pairs || []).map((p) => `
    <div class="tr-sample">
      <div class="tr-meta">${esc(p.prompt_id)} · ${esc(p.origin)}${p.rating ? " · rated " + esc(p.rating.better) + " by " + esc(p.rating.by) : ""}</div>
      <div class="tr-ab">
        <div class="tr-ab-side"><b>A</b><pre class="tr-text">${esc(p.A || "")}</pre></div>
        <div class="tr-ab-side"><b>B</b><pre class="tr-text">${esc(p.B || "")}</pre></div>
      </div>
      ${!view.verdict ? `<div class="tr-actions">
        <button class="btn ghost" data-tr-rate="${esc(p.prompt_id)}:A">A BETTER</button>
        <button class="btn ghost" data-tr-rate="${esc(p.prompt_id)}:B">B BETTER</button>
        <button class="btn ghost" data-tr-rate="${esc(p.prompt_id)}:same">SAME</button>
        <button class="btn ghost" data-tr-rate="${esc(p.prompt_id)}:skip">SKIP</button>
      </div>` : ""}
    </div>`).join("");
  return `
    <div class="tr-sample">
      <div class="tr-head">EVALUATION · ${esc(view.id)} <span class="tr-note">sides are blinded; the unblinding map stays on the server</span>
        <button class="btn ghost" id="btn-tr-close-eval" style="margin-left:auto">CLOSE</button></div>
      <div class="tr-meta">sampling: temp ${esc(String((view.sampling || {}).temperature))} · max ${esc(String((view.sampling || {}).max_tokens))} tokens — identical for both sides</div>
      <div class="tr-meta">${esc(s.line)}</div>
      <div class="tr-meta" data-tr-holdout-kind="${esc(holdoutView.kind)}" style="${holdoutView.kind === 'failed' ? 'color:var(--red)' : ''}">measurement: ${holdoutLine}</div>
      ${regressions}${bothFailed}
      ${pairs}
      ${!view.verdict ? `<div class="tr-actions">
        <button class="btn primary" data-tr-verdict="ADOPTED">ADOPT</button>
        <button class="btn sb-danger" data-tr-verdict="REJECTED">REJECT</button>
        <button class="btn ghost" data-tr-verdict="INCONCLUSIVE">INCONCLUSIVE</button>
      </div>` : `<div class="tr-meta">verdict: ${esc(view.verdict.value)} by ${esc(view.verdict.by)} — ${esc(view.verdict.note || "")}</div>`}
    </div>`;
}

async function trainingEvalDetail(evalId) {
  const res = await trainingApi(
    `/api/training/projects/${encodeURIComponent(trSelected)}/evals/${encodeURIComponent(evalId)}`,
    undefined, "GET");
  if (res) { trEvalDetail = res; renderTrainingBody(); }
}

async function trainingRate(evalId, promptId, better) {
  const by = prompt("Your name (ratings are attributed):", "operator");
  if (!by) return;
  await trainingApi(
    `/api/training/projects/${encodeURIComponent(trSelected)}/evals/${encodeURIComponent(evalId)}/ratings`,
    { prompt_id: promptId, better, by });
  trainingEvalDetail(evalId);
}

async function trainingVerdict(evalId, value) {
  const by = prompt(`Record verdict ${value}?

Your name (verdicts are attributed):`, "operator");
  if (!by) return;
  const note = prompt("Verdict note (recorded):", "");
  if (note == null) return;
  const res = await trainingApi(
    `/api/training/projects/${encodeURIComponent(trSelected)}/evals/${encodeURIComponent(evalId)}/verdict`,
    { value, note, by });
  if (!res) {
    // Keep eval detail open so the backend refusal stays visible in trFeedback.
    renderTrainingBody();
    return;
  }
  trEvalDetail = null;
  loadTrainingProject(trSelected);
}

/* ---- Phase 3: registry rows, lineage, export, promotion ---- */

function trAdapterRow(a) {
  const d = Derive.deriveTrainingAdapterRow(a);
  const exports = (a.exports || []).map((e) =>
    `${e.kind} ${e.sha256 ? e.sha256.slice(0, 10) + "…" : "?"}${e.catalog_id ? " → " + e.catalog_id : ""}`).join(" · ");
  const promoteOffer = Derive.deriveTrainingPromoteOffer(a);
  return `
    <div class="tr-row ${d.tone === "bad" ? "is-bad" : ""}">
      <span class="tr-id">${esc(a.id)}</span>
      <span class="sb-lib-stamp ${esc(d.tone)}" title="${esc(d.note)}">${esc(d.label)}</span>
      <span class="tr-meta">job ${esc(a.job_id || "?")} · ${esc(a.dataset_version || "?")} · ${esc(a.adapter_format || "?")}</span>
      <span class="tr-preview">${esc(exports || "no exports")}</span>
      <span class="tr-actions">
        <button class="btn ghost" data-tr-lineage="${esc(a.id)}">LINEAGE</button>
        <button class="btn ghost" data-tr-starteval data-tr-starteval-adapter="${esc(a.id)}" data-tr-starteval-job="${esc(a.job_id || "")}" ${trEvalStarting ? "disabled" : ""}>+ NEW EVALUATION</button>
        ${!a.tainted_lineage ? `<button class="btn ghost" data-tr-export="${esc(a.id)}">RECORD EXPORT (GGUF)</button>` : ""}
        ${promoteOffer.offer && promoteOffer.peft_register
          ? `<button class="btn primary" data-tr-promote-peft="${esc(a.id)}" title="${esc(promoteOffer.reason)}">REGISTER PEFT + PROMOTE</button>`
          : promoteOffer.offer
            ? `<button class="btn primary" data-tr-promote="${esc(a.id)}:${esc(promoteOffer.export_id)}" title="${esc(promoteOffer.reason)}">PROMOTE TO CATALOG</button>`
            : `<span class="tr-meta" title="${esc(promoteOffer.reason)}">promote: ${esc(promoteOffer.reason)}</span>`}
      </span>
    </div>`;
}

function trLineageHtml(graph) {
  const sources = (graph.sources || []).map((s) =>
    `<div class="tr-meta">source ${esc(s.id)} · sha ${esc((s.sha256 || "").slice(0, 12))}…${s.revoked ? ' · <b style="color:var(--red)">REVOKED</b>' : ""}</div>`).join("");
  const exports = (graph.exports || []).map((e) =>
    `<div class="tr-meta">export ${esc(e.id)} · ${esc(e.kind)} · sha ${esc((e.sha256 || "").slice(0, 12))}…${e.catalog_id ? " · catalog " + esc(e.catalog_id) : ""}</div>`).join("");
  return `
    <div class="tr-sample">
      <div class="tr-head">LINEAGE · ${esc(graph.adapter.id)}
        <button class="btn ghost" id="btn-tr-close-lineage" style="margin-left:auto">CLOSE</button></div>
      ${sources}
      <div class="tr-meta">dataset ${esc((graph.dataset || {}).id || "?")} · ${((graph.records || []).length)} records${(graph.dataset || {}).tainted ? ' · <b style="color:var(--red)">TAINTED</b>' : ""}</div>
      <div class="tr-meta">job ${esc((graph.job || {}).id || "?")} · adapter files ${((graph.adapter.files || []).length)} (hashed)</div>
      <div class="tr-meta">evals: ${esc((graph.eval_runs || []).join(", ") || "none")}</div>
      ${exports || '<div class="tr-meta">no exports</div>'}
    </div>`;
}

async function trainingLineage(adapterId) {
  const res = await trainingApi(
    `/api/training/projects/${encodeURIComponent(trSelected)}/adapters/${encodeURIComponent(adapterId)}/lineage`,
    undefined, "GET");
  if (res) { trLineage = res; renderTrainingBody(); }
}

async function trainingRecordExport(adapterId) {
  const path = prompt("Path to the exported model file (existing bytes are hashed; nothing is asserted):");
  if (!path) return;
  await trainingApi(
    `/api/training/projects/${encodeURIComponent(trSelected)}/adapters/${encodeURIComponent(adapterId)}/exports`,
    { path, by: "operator" });
  loadTrainingProject(trSelected);
}

async function trainingPromote(adapterId, exportId) {
  const catalogId = prompt("Catalog id for the promoted model (e.g. WORKER-8B-SUPPORT-V1):");
  if (!catalogId) return;
  const display = prompt("Display name:", catalogId);
  if (!display) return;
  const by = prompt("Your name (promotion is an attributed operator act):", "operator");
  if (!by) return;
  if (!confirm(`Promote to the model catalog as ${catalogId}?

It enters with known_good:false and is not selectable until a verified launch configuration earns it a preset.`)) return;
  const res = await trainingApi(
    `/api/training/projects/${encodeURIComponent(trSelected)}/adapters/${encodeURIComponent(adapterId)}/exports/${encodeURIComponent(exportId)}/promote`,
    { catalog_id: catalogId, display, by });
  if (!res) {
    renderTrainingBody();
    return;
  }
  loadTrainingProject(trSelected);
}

async function trainingStartEval(prefill = {}) {
  if (trEvalStarting || trBusy) return;
  if (!trSelected) {
    trFeedback = "✗ select a training project first";
    renderTrainingBody();
    return;
  }
  let jobId = prefill.job_id || "";
  let adapterId = prefill.adapter_id || "";
  if (!jobId || !adapterId) {
    const completeJobs = (trJobs || []).filter((j) => j.state === "COMPLETE");
    const adapters = trAdapters || [];
    if (!jobId && completeJobs.length === 1) jobId = completeJobs[0].id;
    if (!adapterId && adapters.length === 1) adapterId = adapters[0].id;
    if (!jobId) {
      jobId = prompt("Job id (COMPLETE job to evaluate):", jobId || (completeJobs[0] && completeJobs[0].id) || "");
      if (!jobId) return;
    }
    if (!adapterId) {
      const match = adapters.find((a) => a.job_id === jobId);
      adapterId = prompt("Adapter id (registered from that job):",
                         (match && match.id) || (adapters[0] && adapters[0].id) || "");
      if (!adapterId) return;
    }
  }
  const adapter = (trAdapters || []).find((a) => a.id === adapterId) || {};
  const job = (trJobs || []).find((j) => j.id === jobId) || trJobDetail || {};
  const baseModel = adapter.base_model || (job.spec && job.spec.base_model) || null;
  if (!baseModel || !(baseModel.repo || baseModel.path) || !baseModel.revision) {
    trFeedback = "✗ pinned base identity missing (repo/path + revision) — will not invent one";
    renderTrainingBody();
    return;
  }
  const node = (job.spec && job.spec.node) || job.node || "";
  const by = prompt("Your name (eval attribution):", "operator");
  if (!by) return;

  let promptsVersion = null;
  try {
    const sets = await api(
      `/api/training/projects/${encodeURIComponent(trSelected)}/evals/prompts`,
      { method: "GET" });
    const versions = (sets && sets.versions) || {};
    const active = sets && sets.active_version;
    const keys = Object.keys(versions).map((k) => Number(k)).filter((n) => Number.isFinite(n));
    const usableKey = (active != null && versions[String(active)])
      ? Number(active)
      : (keys.length ? Math.max(...keys) : null);
    if (usableKey != null && versions[String(usableKey)]
        && Array.isArray(versions[String(usableKey)].prompts)
        && versions[String(usableKey)].prompts.length) {
      promptsVersion = usableKey;
    } else {
      const fixture = await api(
        `/api/training/projects/${encodeURIComponent(trSelected)}/evals/prompts/t1-fixture`,
        { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ by }) });
      promptsVersion = fixture.version;
    }
  } catch (e) {
    trFeedback = "✗ prompts: " + (e.message || e);
    renderTrainingBody();
    return;
  }
  if (promptsVersion == null) {
    trFeedback = "✗ no usable prompts_version (custom preset unavailable — not inventing empty config)";
    renderTrainingBody();
    return;
  }

  const body = Derive.deriveTrainingEvalStartPayload({
    job_id: jobId,
    adapter_id: adapterId,
    base_model: baseModel,
    prompts_version: promptsVersion,
    node: node || null,
    by,
  });
  if (body.runner !== "executor") {
    trFeedback = "✗ internal error: runner must be executor";
    renderTrainingBody();
    return;
  }

  trEvalStarting = true;
  trFeedback = "paired eval submitting (runner=executor, synchronous)… pinned base "
    + ((baseModel.repo || baseModel.path) + "@" + baseModel.revision);
  renderTrainingBody();
  try {
    const res = await trainingApi(
      `/api/training/projects/${encodeURIComponent(trSelected)}/evals`,
      body);
    if (!res) {
      const m = String(trFeedback || "").match(/attempt\s+(evj_\w+)/i);
      if (m) trLastEvalAttempt = m[1];
      return;
    }
    trLastEvalAttempt = (res.runtime && res.runtime.eval_job_id)
      || (res.runtime_evidence && res.runtime_evidence.eval_job_id)
      || res.id || trLastEvalAttempt;
    trFeedback = "eval " + (res.id || "?") + " — "
      + (res.verdict ? res.verdict.value : "ready for rating")
      + (trLastEvalAttempt ? (" · attempt " + trLastEvalAttempt) : "");
    trEvalDetail = res;
    await loadTrainingProject(trSelected);
  } finally {
    trEvalStarting = false;
    renderTrainingBody();
  }
}

async function trainingPromotePeft(adapterId) {
  if (!trSelected || !adapterId) return;
  const by = prompt("Your name (PEFT registration + promotion are attributed):", "operator");
  if (!by) return;
  const catalogId = prompt("Catalog id for the PEFT bundle (not ENGAGE-selectable):");
  if (!catalogId) return;
  const display = prompt("Display name:", catalogId);
  if (!display) return;
  if (!confirm(`Register typed PEFT export and promote as ${catalogId}?

known_good:false, selectable:false — PEFT is not a standalone ENGAGE model.`)) return;
  const exportRow = await trainingApi(
    `/api/training/projects/${encodeURIComponent(trSelected)}/adapters/${encodeURIComponent(adapterId)}/exports/peft`,
    { by });
  if (!exportRow) {
    renderTrainingBody();
    return;
  }
  const res = await trainingApi(
    `/api/training/projects/${encodeURIComponent(trSelected)}/adapters/${encodeURIComponent(adapterId)}/exports/${encodeURIComponent(exportRow.id)}/promote`,
    { catalog_id: catalogId, display, by });
  if (!res) {
    renderTrainingBody();
    return;
  }
  loadTrainingProject(trSelected);
}

async function trainingNewJob() {
  const presetId = prompt(
    "Training preset id (quick-proof / practical-7b / custom):",
    "quick-proof");
  if (!presetId) return;
  let presetPayload;
  try {
    presetPayload = await api(
      `/api/training/presets/${encodeURIComponent(presetId)}`, { method: "GET" });
  } catch (e) {
    trFeedback = "✗ preset fetch failed: " + (e.message || e);
    return;
  }
  const spec = presetPayload && presetPayload.spec;
  if (!spec) {
    trFeedback = "✗ unknown or empty preset: " + presetId;
    return;
  }
  const version = prompt("Dataset version to train on (must be inspected + acknowledged):",
    (trDetail && (trDetail.datasets || [])[0] || {}).id || "");
  if (!version) return;
  const node = prompt("Training node (the operator names it explicitly):", "DESKTOP");
  if (!node) return;
  const base = Object.assign({}, spec.base_model || {});
  if (!base.revision) {
    const revision = prompt(
      "Base model revision (required — preset left this null for operator pin):",
      base.revision || "");
    if (!revision) return;
    base.revision = revision;
  }
  const paramsDefault = (base.params_b != null) ? String(base.params_b) : "8";
  const paramsRaw = prompt("Base model size in billions (params_b):", paramsDefault);
  if (!paramsRaw) return;
  const params = parseFloat(paramsRaw);
  if (!params) return;
  base.params_b = params;
  await trainingApi(`/api/training/projects/${encodeURIComponent(trSelected)}/jobs`, {
    spec: {
      backend: "cuda-unsloth",
      node,
      dataset_version: version,
      base_model: base,
      method: Object.assign({}, spec.method || {}),
      run: Object.assign({}, spec.run || {}),
      preset: spec.preset || presetId,
    },
  });
  loadTrainingProject(trSelected);
}

async function trainingJobDetail(jobId) {
  const res = await trainingApi(`/api/training/jobs/${encodeURIComponent(jobId)}`,
                                undefined, "GET");
  if (res) { trJobDetail = res; renderTrainingBody(); }
}

async function trainingJobValidate(jobId) {
  await trainingApi(`/api/training/jobs/${encodeURIComponent(jobId)}/validate`);
  trainingJobDetail(jobId);
}

async function trainingJobStart(jobId) {
  if (!confirm("Start this run?\n\nValidation runs first; the job is refused if the node is serving inference or participating in Superbrain.")) return;
  await trainingApi(`/api/training/jobs/${encodeURIComponent(jobId)}/start`);
  loadTrainingProject(trSelected);
}

async function trainingJobCancel(jobId) {
  if (!confirm("Cancel this run?\n\nCANCELED is only claimed after the trainer process is confirmed dead.")) return;
  await trainingApi(`/api/training/jobs/${encodeURIComponent(jobId)}/cancel`);
  loadTrainingProject(trSelected);
}

async function trainingApi(path, body, method = "POST") {
  if (trBusy) return null;
  trBusy = true;
  try {
    const res = await api(path, body === undefined ? { method } : {
      method, headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    trFeedback = "";
    return res;
  } catch (e) {
    trFeedback = "✗ " + (e.message || e);
    return null;
  } finally {
    trBusy = false;
  }
}

async function trainingSourceAction(sid, action) {
  const base = `/api/training/projects/${encodeURIComponent(trSelected)}/sources/${encodeURIComponent(sid)}/${action}`;
  await trainingApi(base, action === "include_all" ? { by: "operator" } : undefined);
  loadTrainingProject(trSelected);
}

async function trainingRevokeSource(sid) {
  const reason = prompt(`Revoke ${sid}?\n\nEvery derived record is withdrawn and every dataset built from it is marked TAINTED.\n\nReason (recorded):`);
  if (!reason) return;
  await trainingApi(`/api/training/projects/${encodeURIComponent(trSelected)}/sources/${encodeURIComponent(sid)}/revoke`,
                    { reason, by: "operator" });
  loadTrainingProject(trSelected);
}

async function trainingReviewRecord(rid, status) {
  await trainingApi(`/api/training/projects/${encodeURIComponent(trSelected)}/records/${encodeURIComponent(rid)}`,
                    { status, by: "operator" }, "PATCH");
  loadTrainingProject(trSelected);
}

async function trainingImportSource() {
  const kind = prompt("Source kind (text, markdown, jsonl_examples, csv_pairs, conversation_export):", "jsonl_examples");
  if (!kind) return;
  const name = prompt("Payload file name:", "examples.jsonl");
  if (!name) return;
  const text = prompt("Paste the payload content:");
  if (text == null) return;
  const why = prompt("Why is this source included? (required, recorded)");
  if (!why) return;
  await trainingApi(`/api/training/projects/${encodeURIComponent(trSelected)}/sources`, {
    source_kind: kind, why_included: why,
    origin_description: `pasted via workbench: ${name}`,
    files: [{ name, text }],
  });
  loadTrainingProject(trSelected);
}

async function trainingBuildDataset() {
  if (!confirm("Build a frozen dataset version from all INCLUDED records?\n\nOnly reviewed records enter; the version is immutable.")) return;
  await trainingApi(`/api/training/projects/${encodeURIComponent(trSelected)}/datasets`, {});
  loadTrainingProject(trSelected);
}

async function trainingInspect(version) {
  const res = await trainingApi(
    `/api/training/projects/${encodeURIComponent(trSelected)}/datasets/${encodeURIComponent(version)}/sample?n=10`,
    undefined, "GET");
  if (res) { trSample = res; renderTrainingBody(); }
}

async function trainingAck(version) {
  const by = prompt("Acknowledge inspection of " + version +
    "?\n\nThis is the explicit human gate recorded for future training validation.\n\nYour name (attribution):", "operator");
  if (!by) return;
  await trainingApi(
    `/api/training/projects/${encodeURIComponent(trSelected)}/datasets/${encodeURIComponent(version)}/inspection/ack`,
    { by });
  loadTrainingProject(trSelected);
}

/* ---------------- Operating modes board ---------------- */

function renderModesBoard() {
  const board = $("modes-board");
  const stats = modes.map(Derive.deriveModeStatus);
  const wired = stats.filter((m) => m.wired).length;
  $("modes-note").textContent = `${wired}/${stats.length} wired — planned modes are honest about not existing yet`;
  board.innerHTML = stats.map((m) => `
    <div class="mode-cell ${m.wired ? "" : "planned"}">
      <span class="stamp ${m.wired ? "wired" : "planned"}">${m.stamp}</span>
      <div class="m-name">${esc(m.label.toUpperCase())}</div>
      <div class="m-desc">${esc(m.description)}</div>
    </div>`).join("");
}

/* ---------------- Ask console ---------------- */

const PRESETS = [
  "Give me a one-paragraph status assessment of this lab.",
  "What are the biggest current risks to this lab setup?",
  "Explain the difference between the workers' roles.",
  "Review this idea: ",
];

/* Compact segment labels; a mode the segment list does not name (including the
   DEEP strategies, which name their own host) falls back to the label the
   configuration itself gives it, so a nation can declare its own
   strategy without editing this file. */
const MODE_SHORT = { AUTO_ROUTE: "AUTO", QUALITY: "REVIEW", DESKTOP_DIRECT: "DESKTOP", LOCAL: "LOCAL" };

function modeShort(m) {
  return MODE_SHORT[m.id] || m.label || m.id;
}

function renderModes() {
  /* v0.4 — segmented control. Modes are mutually exclusive, so the control
     shows the current one by position instead of making the reader compare
     four look-alike buttons for a highlight.

     BEHAVIOUR IS UNCHANGED ON PURPOSE. An unwired mode is still selectable
     and still says NOT WIRED; it is dimmed, not disabled. Making it
     unclickable would be a new rule smuggled in behind a restyle, and the
     ask hint already explains what an unwired mode will do. */
  const row = $("mode-row");
  row.classList.add("mode-seg");
  row.innerHTML = '<span class="mode-thumb" id="mode-thumb"></span>' +
    modes.map((m) => `
    <button class="mode-btn ${m.wired ? "" : "unwired"}"
            role="tab" aria-selected="${m.id === selectedMode}"
            data-mode="${esc(m.id)}" title="${esc(m.description || "")}">
      ${modeMark(m.id)}${esc(modeShort(m))}${m.wired ? "" : '<span class="nyw">NOT WIRED</span>'}
    </button>`).join("");
  row.querySelectorAll(".mode-btn").forEach((b) =>
    b.addEventListener("click", () => {
      selectedMode = b.dataset.mode;
      renderModes();
      renderStatusStrip();
    }));
  const change = $("task-mode-change");
  if (change) {
    change.innerHTML = modes.map(m => `<option value="${esc(m.id)}" ${m.id === selectedMode ? "selected" : ""}>${esc(m.label)}</option>`).join("");
    change.onchange = () => { selectedMode = change.value; renderModes(); renderStatusStrip(); };
  }
  moveModeThumb();
  updateAskHint();
}

/* A tiny portrait beside the label - never instead of it. Eight 100px
   images across the selector would wreck the calm layout the rest of this
   pass exists to create, so the mark is 18px and the text still carries the
   meaning. */
function modeMark(id) {
  const slug = MODE_ART[String(id || "").toUpperCase()];
  return slug ? `<img class="mode-mark" src="art/${slug}-48.png" alt="" width="18" height="18">` : "";
}

function moveModeThumb() {
  const row = $("mode-row");
  const thumb = $("mode-thumb");
  const on = row && row.querySelector('[aria-selected="true"]');
  if (!thumb || !on) return;
  thumb.style.width = on.offsetWidth + "px";
  thumb.style.height = on.offsetHeight + "px";
  thumb.style.transform =
    `translate(${on.offsetLeft - 4}px, ${on.offsetTop - 4}px)`;
}

function renderPresets() {
  $("preset-row").innerHTML = PRESETS.map((p, i) =>
    `<button class="preset" data-preset="${i}">${esc(p.length > 46 ? p.slice(0, 46) + "…" : p)}</button>`).join("");
  document.querySelectorAll(".preset").forEach((b) =>
    b.addEventListener("click", () => {
      const t = $("ask-prompt");
      t.value = PRESETS[+b.dataset.preset];
      saveAskDraft();
      t.focus();
      t.setSelectionRange(t.value.length, t.value.length);
    }));
}

function updateAskHint() {
  const m = modes.find((x) => x.id === selectedMode);
  const wired = m && m.wired;
  $("ask-mode-hint").textContent = m
    ? (wired ? `${m.label} — ${m.description || ""}` : `${m.label} is not wired yet — routing lands in a future pass`)
    : "";
  $("btn-ask").disabled = !wired;
  // MCP Phase 3: the opt-in only exists on the X1_ONLY path and only while the
  // operator has enabled model tools in mcp-config.json (painted, never decided here)
  const wrap = $("ask-tools-wrap");
  if (wrap) {
    const show = selectedMode === "X1_ONLY" && !!(mcpState && mcpState.model_tools && mcpState.model_tools.enabled);
    wrap.classList.toggle("hidden", !show);
    if (!show && $("ask-tools")) $("ask-tools").checked = false;
  }
}

function askToolsRequested() {
  const box = $("ask-tools");
  return !!(box && box.checked && selectedMode === "X1_ONLY");
}

/* ---------------- Job rendering ---------------- */

const TERMINAL = new Set(["COMPLETE", "FAILED", "INTERRUPTED"]);

function jobBadge(state) {
  const bad = state === "FAILED" || state === "INTERRUPTED";
  const cls = state === "COMPLETE" ? "b-ONLINE" : bad ? "b-OFFLINE" : "b-LOADING";
  const dot = state === "COMPLETE" ? "d-online" : bad ? "d-offline" : "d-loading";
  return `<span class="badge ${cls}"><i class="dot ${dot}"></i>${esc(state)}</span>`;
}

function stageTrack(job) {
  const seen = (job.stages || []).map((s) => s.stage);
  const failed = job.state === "FAILED" || job.state === "INTERRUPTED";
  return `<div class="stage-track">` + seen.map((st, i) => {
    const isLast = i === seen.length - 1;
    let cls = "done";
    if (isLast && failed) cls = "failed";
    else if (isLast && !TERMINAL.has(job.state)) cls = "active";
    return `<span class="stage-node ${cls}"><span class="stage-dot"></span><span class="stage-name">${esc(st)}</span></span>${isLast ? "" : '<span class="stage-link"></span>'}`;
  }).join("") + `</div>`;
}

function qualityPath(job) {
  if (!job || job.mode !== "QUALITY") return "";
  const path = [job.selected_primary || "PRIMARY"];
  if (job.critic_node) path.push(job.critic_node);
  if (job.quality_stages?.synthesis?.node) path.push(job.quality_stages.synthesis.node);
  return path.join(" → ");
}

function qualityStageDetails(job) {
  if (!job || job.mode !== "QUALITY" || !job.quality_stages) return "";
  const labels = { primary: "PRIMARY", critique: "REVIEW", synthesis: "FINALIZATION" };
  return `<div class="stage-log">` + Object.entries(labels).map(([key, label]) => {
    const stage = job.quality_stages[key];
    if (!stage) return `<details class="worker-fold"><summary>${label} — ${esc((job.quality_stage_status || {})[key] || "NOT RUN")}</summary></details>`;
    return `<details class="worker-fold"><summary>${label} — ${esc(stage.physical_identity || stage.node || "UNKNOWN")} · ${esc(stage.latency_ms == null ? "latency unavailable" : stage.latency_ms + " ms")}</summary><div class="fold-body"><pre>${esc(JSON.stringify({ request_payload: stage.request_payload, raw_response: stage.raw_response, normalized_report: stage.normalized_report }, null, 2))}</pre></div></details>`;
  }).join("") + `</div>`;
}

function lifecycleSummary(job) {
  if (!job || (!job.wake_required && job.wake_status === "NONE")) return "";
  const warns = (job.lifecycle_warnings || []).map((w) => `<div style="color:var(--amber)">⚠ ${esc(w)}</div>`).join("");
  return `<div class="route-summary"><b>LIFECYCLE</b> pre ${esc(job.node_pre_state || "?")} · wake ${esc(job.wake_status || "NONE")}${job.wake_latency_ms != null ? " " + esc(job.wake_latency_ms) + " ms" : ""} · restore ${esc(job.restore_status || "NONE")}${job.restore_latency_ms != null ? " " + esc(job.restore_latency_ms) + " ms" : ""} · final ${esc(job.node_final_state || "?")}${job.managed_pid_after_wake ? " · managed PID " + esc(job.managed_pid_after_wake) : ""}${warns}</div>`;
}

function renderTaskJob(job) {
  const host = $("job-panel");
  const previous = host.querySelector(".job-answer");
  const follow = !previous || Derive.shouldAutoFollow(previous.scrollTop, previous.clientHeight, previous.scrollHeight);
  const scroll = previous?.scrollTop || 0;
  const opened = !!host.querySelector("details[open]");
  const view = Derive.deriveTaskDisplay(job);
  if (job.task_result?.conversation?.conversation_id) rememberConversation(job.task_result.conversation.conversation_id);
  const intelligenceNote = [job.task_result?.conversation?.selected_prior_turns?.length ? "Using conversation context" : "",
    job.task_result?.sources?.length ? `Using ${job.task_result.sources.length} local sources` : "",
    job.task_result?.plan?.strategy === "CANDIDATE_AND_REVIEW" ? "Answer + review" : "",
    job.task_result?.plan?.strategy === "PARALLEL_CANDIDATES" ? "Comparing up to 2 approaches" : ""].filter(Boolean).join(" · ");
  host.classList.remove("hidden");
  host.innerHTML = `<div class="job-head">${jobBadge(job.state)}<span>${esc(view.identity)}</span></div>
    <div class="route-summary">${esc(view.reason)}</div><div class="dim">${esc(intelligenceNote)}</div>
    ${view.warnings.map(w => `<div class="stream-warning">${esc(w)}</div>`).join("")}
    <div class="job-answer ${view.partial ? "interrupted" : ""}">${esc(view.text)}${view.streaming ? '<span class="stream-cursor">▌</span>' : ''}</div>
    <details ${opened ? 'open' : ''}><summary>Details</summary><pre>${esc(JSON.stringify(job.task_result, null, 2))}</pre>
    ${job.result?.run_id ? `<button class="btn ghost" data-open-run="${esc(job.result.run_id)}">OPEN RUN</button>` : ''}</details>`;
  host.querySelector('[data-open-run]')?.addEventListener('click', e => openCompletedRun(e.currentTarget.dataset.openRun));
  const answer = host.querySelector('.job-answer');
  if (answer) answer.scrollTop = follow ? answer.scrollHeight : scroll;
}

function renderJob(job) {
  if (job.task_result) { renderTaskJob(job); return; }
  const oldAnswer = $("job-panel").querySelector(".job-answer");
  const oldScrollTop = oldAnswer ? oldAnswer.scrollTop : 0;
  const follow = oldAnswer
    ? Derive.shouldAutoFollow(oldAnswer.scrollTop, oldAnswer.clientHeight, oldAnswer.scrollHeight)
    : true;
  const log = (job.stages || []).map((s) =>
    `<div>${esc(new Date(s.at).toLocaleTimeString())}  ${esc(s.stage)}${s.detail ? " — " + esc(s.detail) : ""}</div>`).join("");
  let result = "";
  const route = job.route_class
    ? `<div class="route-summary"><b>${job.mode === "QUALITY" ? "QUALITY" : "ROUTE"}</b> ${job.mode === "QUALITY" ? esc(job.route_class) + " · " + esc(qualityPath(job)) : esc(job.route_class) + " → " + esc(job.selected_node || "NO AVAILABLE NODE")}${job.fallback_used ? " · FALLBACK FROM " + esc(job.preferred_node) : ""}${job.route_elapsed_ms != null ? " · " + esc((job.route_elapsed_ms / 1000).toFixed(1)) + " s" : ""}${job.route_reason ? `<br><span class="dim">${esc(job.route_reason)}</span>` : ""}</div>`
    : "";
  const stream = Derive.deriveStreamDisplay(job);
  const sm = job.stream_metrics || {};
  const streamMeta = (sm.ttft_ms != null || sm.streamed_chunk_count != null)
    ? `<div class="stream-meta">${sm.ttft_ms != null ? `TTFT ${esc((sm.ttft_ms / 1000).toFixed(2))}s` : ""}${sm.streamed_chunk_count != null ? ` · ${esc(sm.streamed_chunk_count)} chunks` : ""}${sm.finish_reason ? ` · ${esc(sm.finish_reason)}` : ""}</div>`
    : "";
  if (job.state === "COMPLETE" && job.result) {
    if (job.result.answer) result = `<div class="job-answer">${esc(job.result.answer)}</div>`;
    if (Array.isArray(job.result.tool_calls) && job.result.tool_calls.length) {
      result += `<div class="route-summary"><b>TOOLS</b> ${job.result.tool_calls.map((c) =>
        `${esc(c.tool)} → ${esc((c.decision || "?").toUpperCase())}${c.code ? " (" + esc(c.code) + ")" : ""}${c.invocation_id ? " · " + esc(c.invocation_id) : ""}`).join(" · ")}` +
        `${job.result.stopped_reason && job.result.stopped_reason !== "final_answer" ? `<br><span class="dim">stopped: ${esc(job.result.stopped_reason)}</span>` : ""}</div>`;
    } else if (job.tools_requested) {
      result += `<div class="route-summary"><b>TOOLS</b> offered, none requested by the model</div>`;
    }
    if (job.result.run_id) result += `<div class="job-answer">Full council run complete: <b>${esc(job.result.run_id)}</b> in ${esc(job.result.elapsed_s)}s <button class="btn ghost" data-open-run="${esc(job.result.run_id)}">OPEN RUN IN OPERATIONS</button></div>`;
  } else if (job.state === "FAILED") {
    result = `<div class="job-answer failed">FAILED — ${esc(job.error || "unknown error")}</div>`;
  } else if (job.state === "INTERRUPTED") {
    result = `<div class="stream-warning">STREAM INTERRUPTED — retained output below is partial and is not a completed answer.</div><div class="job-answer interrupted">${esc(stream.text || job.error || "No output was received.")}</div>`;
  } else if (stream.text) {
    result = `<div class="job-answer streaming">${esc(stream.text)}<span class="stream-cursor">▌</span></div>`;
  }
  $("job-panel").classList.remove("hidden");
  $("job-panel").innerHTML = `
    <div class="job-head">
      ${jobBadge(job.state)}
      <span class="activity-mode">${esc(job.mode)}</span>
      <span class="job-id">job ${esc(job.id)}</span>
    </div>
    ${route}
    ${lifecycleSummary(job)}
    ${stageTrack(job)}
    <div class="stage-log">${log}</div>
    ${qualityStageDetails(job)}
    ${streamMeta}
    ${result}`;
  $("job-panel").querySelector('[data-open-run]')?.addEventListener('click', event=>openCompletedRun(event.currentTarget.dataset.openRun));
  const nextAnswer = $("job-panel").querySelector(".job-answer");
  if (nextAnswer) {
    nextAnswer.scrollTop = follow ? nextAnswer.scrollHeight : oldScrollTop;
  }
}

function setActiveJob(job) {
  fieldLatestJob = job;
  const was = activeJob && activeJob.id;
  activeJob = job && !TERMINAL.has(job.state) ? job : null;
  if ((activeJob && activeJob.id) !== was) {
    renderTopology(); renderFleet();
  } else {
    requestAnimationFrame(drawTopoLines);
  }
  renderThought(); renderStatusStrip();
  $("ann-active").textContent = String(activeOperationCount());
}

async function pollJob(jobId) {
  clearInterval(pollJobTimer);
  pollJobTimer = setInterval(async () => {
    try {
      const job = await api("/api/jobs/" + jobId);
      renderJob(job);
      setActiveJob(job);
      if (TERMINAL.has(job.state)) {
        clearInterval(pollJobTimer);
        loadJobs();
        if (job.result?.run_id) { loadRuns(); loadStatusExtra(); }
      }
    } catch { clearInterval(pollJobTimer); }
  }, 1500);
}

async function submitAsk() {
  const prompt = $("ask-prompt").value.trim();
  if (!prompt) return;
  $("btn-ask").disabled = true;
  try {
    const intelligent = ["AUTO_ROUTE", "QUALITY", "DESKTOP_DIRECT"].includes(selectedMode);
    /* Inkling Chat R1: DESKTOP is an explicit Desktop request; the engine selected on the
       Models page (Qwen or Inkling) answers. It never starts or switches a model. */
    const payload = selectedMode === "DESKTOP_DIRECT"
      ? { prompt, strategy: "DIRECT", node: "DESKTOP", conversation_id: conversationId }
      : intelligent
      ? { prompt, strategy: selectedMode === "QUALITY" ? "REVIEW" : "AUTO", conversation_id: conversationId }
      : { prompt, mode: selectedMode, tools: askToolsRequested() };
    const res = await api(intelligent ? "/api/tasks" : "/api/ask", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    /* Successful transmit: the composer now holds SENT text, not an unsent
       draft. Clear the persisted draft (pre-transmit context) and the box —
       the same contract superbrainAsk() already keeps. */
    removeAskDraftKey(askDraftKey(conversationId));
    if (res.conversation_id) rememberConversation(res.conversation_id);
    $("ask-prompt").value = "";
    const stub = { id: res.job_id, mode: res.mode, state: res.state, prompt_preview: prompt.slice(0, 140), stages: [{ stage: "RECEIVED", at: new Date().toISOString() }] };
    renderJob(stub);
    setActiveJob(stub);
    $("job-panel").scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    pollJob(res.job_id);
  } catch (e) {
    /* Refused/failed transmit: the unsent text stays, in the box and in the
       persisted draft (already saved on input). */
    saveAskDraft();
    $("job-panel").classList.remove("hidden");
    $("job-panel").innerHTML = `<div class="job-answer failed">${esc(e.message || e)}</div>`;
  } finally {
    updateAskHint();
  }
}

async function loadJobs() {
  try {
    const data = await api("/api/jobs");
    $("jobs-recent").innerHTML = data.jobs.length
      ? data.jobs.map((j) => `
        <div class="activity-item" data-job="${esc(j.id)}">
          <div class="activity-top">
            <span class="activity-mode">${esc(j.mode)}${j.mode === "QUALITY" ? " · " + esc(qualityPath(j)) : (j.route_class ? " · " + esc(j.route_class) + " → " + esc(j.selected_node || "—") : "")}</span>
            ${jobBadge(j.state)}
          </div>
          <div class="activity-prompt" title="${esc(j.prompt_preview)}">${esc(j.prompt_preview)}</div>
        </div>`).join("")
      : '<div class="placeholder">No jobs yet — ask the lab something.</div>';
    document.querySelectorAll(".activity-item[data-job]").forEach((d) =>
      d.addEventListener("click", async () => {
        try {
          renderJob(await api("/api/jobs/" + d.dataset.job));
          $("job-panel").scrollIntoView?.({ behavior: "smooth", block: "nearest" });
        } catch {}
      }));
    // resume tracking a job that is still running (e.g. after reload)
    const running = data.jobs.find((j) => !TERMINAL.has(j.state));
    if (running && (!activeJob || activeJob.id !== running.id)) {
      try {
        const job = await api("/api/jobs/" + running.id);
        setActiveJob(job);
        /* SUPERBRAIN owns its own console. Letting the generic job panel poll
           it too would stream the same answer into a second growing block. */
        if (job.mode !== "SUPERBRAIN") pollJob(running.id);
      } catch {}
    } else if (!running && activeJob) {
      setActiveJob(null);
    }
  } catch {}
}

/* ---------------- Runs ---------------- */

function runItem(r) {
  const started = r.started ? new Date(r.started).toLocaleString() : "unknown time";
  const flags = [];
  if (r.truncated_workers && r.truncated_workers.length) flags.push(`<span class="mini-flag">✂ ${r.truncated_workers.length} truncated</span>`);
  if (r.fact_conflicts) flags.push(`<span class="mini-flag bad">⚠ ${r.fact_conflicts} conflicts</span>`);
  if (r.warnings_count) flags.push(`<span class="mini-flag">${r.warnings_count} warn</span>`);
  if (r.parse_warnings && r.parse_warnings.length) flags.push(`<span class="mini-flag bad">PARSE ERROR</span>`);
  return `
  <div class="run-item" data-run="${esc(r.id)}">
    <div class="rid">${esc(r.id)}${r.kind === "legacy" ? ' <span class="tag" style="font-size:8.5px">LEGACY</span>' : r.kind === "quality" ? ' <span class="tag" style="font-size:8.5px">QUALITY</span>' : r.kind === "route" ? ' <span class="tag" style="font-size:8.5px">ROUTE</span>' : r.kind === "superbrain" ? ' <span class="tag cap" style="font-size:8.5px">SUPERBRAIN</span>' : ""}</div>
    <div class="meta">
      <span>${esc(started)}</span>
      ${r.elapsed_s != null ? `<span>${esc(r.elapsed_s)}s</span>` : ""}
      ${r.ttft_ms != null ? `<span>TTFT ${esc((r.ttft_ms / 1000).toFixed(2))}s</span>` : ""}
      ${r.workers_used && r.workers_used.length ? `<span>${esc(r.workers_used.join(" · "))}</span>` : ""}
      ${flags.join("")}
    </div>
    ${r.prompt_preview ? `<div class="pp">${esc(r.prompt_preview)}</div>` : ""}
  </div>`;
}

async function loadRuns() {
  try {
    const data = await api("/api/runs");
    $("run-list").innerHTML = data.runs.length
      ? data.runs.map(runItem).join("")
      : '<div class="placeholder">No runs found.</div>';
    document.querySelectorAll(".run-item").forEach((d) =>
      d.addEventListener("click", () => {
        document.querySelectorAll(".run-item").forEach((x) => x.classList.remove("selected"));
        d.classList.add("selected");
        loadRunDetail(d.dataset.run);
      }));
  } catch (e) {
    $("run-list").innerHTML = `<div class="placeholder">Failed to load runs: ${esc(e.message || e)}</div>`;
  }
}

async function openCompletedRun(runId) {
  applyView('ops');
  $("runs-section").scrollIntoView({block:'start'});
  await loadRuns();
  document.querySelectorAll('#run-list .run-item').forEach(row=>row.classList.toggle('selected',row.dataset.run===runId));
  // Fetch the artifact itself even if an older run falls outside the list limit.
  await loadRunDetail(runId);
  const detail=$("run-detail");detail.tabIndex=-1;detail.focus({preventScroll:true});
}

function workerFold(w) {
  const warns = (w.warnings || []).map((x) => `<span class="tag warn">${esc(x)}</span>`).join(" ");
  return `
  <details class="worker-fold">
    <summary>
      <b>${esc(w.worker)}</b>
      <span style="color:var(--faint)">${esc((w.role || "").replaceAll("_", " "))}</span>
      ${w.available ? '<span class="ok-AVAILABLE">AVAILABLE</span>' : '<span class="ok-UNAVAILABLE">UNAVAILABLE</span>'}
      ${w.latency_ms != null ? `<span style="color:var(--faint)">${esc(w.latency_ms)} ms</span>` : ""}
      ${w.possibly_truncated ? '<span class="mini-flag">✂ truncated</span>' : ""}
    </summary>
    <div class="fold-body">
      <div class="run-meta-row">model ${esc(shortName(w.model) || "?")} · backend ${esc(w.backend || "?")} · source ${esc(w.answer_source || "?")}</div>
      <div class="tags" style="margin-bottom:8px">${warns}</div>
      ${(w.fact_conflicts || []).map((c) => `<div class="avail-row" style="color:var(--amber)">⚠ ${esc(c)}</div>`).join("")}
      ${w.answer ? `<div class="answer-block">${esc(w.answer)}</div>` : '<div class="placeholder">no answer recorded</div>'}
    </div>
  </details>`;
}

function qualityRunStageFold(label, stage) {
  if (!stage) return `<details class="worker-fold"><summary>${esc(label)} — NOT RUN</summary></details>`;
  const report = stage.normalized_report || {};
  return `<details class="worker-fold"><summary><b>${esc(label)}</b><span>${esc(stage.physical_identity || stage.node || "UNKNOWN")}</span>${stage.latency_ms != null ? `<span style="color:var(--faint)">${esc(stage.latency_ms)} ms</span>` : ""}</summary><div class="fold-body"><div class="answer-block">${esc(report.answer || "no normalized answer")}</div><details class="worker-fold" style="margin-top:8px"><summary>RAW REQUEST / RESPONSE</summary><div class="fold-body"><pre>${esc(JSON.stringify({ request_payload: stage.request_payload, raw_response: stage.raw_response, normalized_report: report }, null, 2))}</pre></div></details></div></details>`;
}

async function loadRunDetail(runId) {
  const el = $("run-detail");
  el.innerHTML = '<div class="placeholder">Loading mission log…</div>';
  try {
    const r = await api("/api/runs/" + encodeURIComponent(runId));
    if (r.kind === "superbrain") {
      const m = r.superbrain_metrics || {};
      const alloc = (m.per_device_allocation || []).map((row) =>
        `<div class="avail-row"><b>${esc(row.id)}</b> ${esc(row.layers_label || "")} · ${esc(row.backend || "")} · ${esc(row.device || "")}</div>`).join("");
      const cells = Derive.deriveSuperbrainMetrics(m).map((x) =>
        `<span class="chip"><b>${esc(x.k)}</b> ${esc(x.v)}</span>`).join(" ");
      el.innerHTML = `
        <h3>SUPERBRAIN — ${esc(m.model_display || m.model || "distributed model")}</h3>
        <div class="run-meta-row">started ${esc(r.started || "?")} · total ${esc(r.elapsed_s ?? "?")}s · session ${esc(m.session_id || "?")} · request #${esc(m.request_index ?? "?")}</div>
        <div class="run-meta-row">CTX ${esc(m.context ?? "?")} · split ${esc(m.tensor_split || "?")} · assembly ${m.assembly_load_ms != null ? esc((m.assembly_load_ms / 1000).toFixed(1)) + "s" : "unavailable"} · model reloads ${esc(m.model_reloads ?? 0)}</div>
        ${(r.parse_warnings || []).map((p) => `<div class="run-meta-row" style="color:var(--red)">${esc(p)}</div>`).join("")}
        <div style="margin:8px 0">${cells}</div>
        ${r.result && r.result.answer ? `<h3>ANSWER</h3><div class="synthesis-block">${esc(r.result.answer)}</div>` : ""}
        ${r.partial_output ? `<h3>PARTIAL OUTPUT — NOT COMPLETE</h3><div class="answer-block">${esc(r.partial_output)}</div>` : ""}
        ${r.prompt ? `<h3>PROMPT</h3><div class="answer-block">${esc(r.prompt)}</div>` : ""}
        <h3>PER-DEVICE ALLOCATION</h3>
        <div style="margin-bottom:8px">${alloc || '<span class="placeholder">unavailable</span>'}</div>
        <h3>RAW EXECUTION</h3>
        <details class="worker-fold"><summary>SUPERBRAIN</summary><div class="fold-body"><pre>${esc(JSON.stringify(r.execution || {}, null, 2))}</pre></div></details>`;
      return;
    }
    if (r.kind === "route") {
      const sm = r.stream_metrics || {};
      const execution = r.execution || {};
      el.innerHTML = `
        <h3>ROUTE ${esc(r.route_class || r.requested_mode || "?")} → ${esc(r.selected_node || "?")}</h3>
        <div class="run-meta-row">started ${esc(r.started || "?")} · total ${esc(r.elapsed_s ?? "?")}s${sm.ttft_ms != null ? ` · TTFT ${esc((sm.ttft_ms / 1000).toFixed(2))}s` : ""}${sm.streamed_chunk_count != null ? ` · ${esc(sm.streamed_chunk_count)} chunks` : ""}</div>
        ${(r.parse_warnings || []).map((p) => `<div class="run-meta-row" style="color:var(--red)">${esc(p)}</div>`).join("")}
        ${r.result && r.result.answer ? `<h3>FINAL ANSWER</h3><div class="synthesis-block">${esc(r.result.answer)}</div>` : ""}
        ${r.partial_output ? `<h3>PARTIAL OUTPUT — NOT COMPLETE</h3><div class="answer-block">${esc(r.partial_output)}</div>` : ""}
        ${r.prompt ? `<h3>PROMPT</h3><div class="answer-block">${esc(r.prompt)}</div>` : ""}
        <h3>RAW EXECUTION</h3>
        <details class="worker-fold"><summary>${esc(execution.physical_identity || r.selected_node || "UNKNOWN")}</summary><div class="fold-body"><pre>${esc(JSON.stringify(execution, null, 2))}</pre></div></details>`;
      return;
    }
    if (r.kind === "quality") {
      const path = [r.selected_primary || "PRIMARY"];
      if (r.critique_status === "COMPLETE") path.push(r.stages?.critique?.node || "UNKNOWN CRITIC");
      if (r.stages?.synthesis) path.push(r.stages.synthesis.node || "UNKNOWN FINALIZER");
      const stages = r.stages || {};
      el.innerHTML = `
        <h3>QUALITY ${esc(path.join(" → "))}</h3>
        <div class="run-meta-row">started ${esc(r.started || "?")} · total ${esc(r.elapsed_s ?? "?")}s · primary route ${esc(r.route || "?")}${r.primary_fallback_used ? " · FALLBACK" : ""}${r.stream_metrics && r.stream_metrics.ttft_ms != null ? ` · final TTFT ${esc((r.stream_metrics.ttft_ms / 1000).toFixed(2))}s` : ""}</div>
        ${r.lifecycle ? `<div class="run-meta-row">AUTO WAKE ${r.lifecycle.auto_wake_enabled ? "ARMED" : "OFF"} · pre ${esc(r.lifecycle.node_pre_state || "?")} · wake ${esc(r.lifecycle.wake_status || "NONE")} · restore ${esc(r.lifecycle.restore_status || "NONE")} · final ${esc(r.lifecycle.node_final_state || "?")}</div>` : ""}
        ${(r.parse_warnings || []).map((p) => `<div class="run-meta-row" style="color:var(--red)">${esc(p)}</div>`).join("")}
        ${r.result && r.result.answer ? `<h3>FINAL ANSWER</h3><div class="synthesis-block">${esc(r.result.answer)}</div>` : ""}
        ${r.prompt ? `<h3>PROMPT</h3><div class="answer-block">${esc(r.prompt)}</div>` : ""}
        <h3>PIPELINE STAGES</h3>
        ${qualityRunStageFold("PRIMARY", stages.primary)}
        ${qualityRunStageFold("REVIEW", stages.critique)}
        ${qualityRunStageFold("FINALIZATION", stages.synthesis)}`;
      return;
    }
    if (r.kind === "legacy") {
      el.innerHTML = `
        <h3>RUN ${esc(r.id)} <span class="tag" style="font-size:9px">LEGACY FORMAT</span></h3>
        ${r.prompt ? `<h3>PROMPT</h3><div class="answer-block">${esc(r.prompt)}</div>` : ""}
        <details class="worker-fold" open><summary>RAW RUN LOG</summary>
          <div class="fold-body"><div class="answer-block">${esc(r.run_md || "(unreadable)")}</div></div>
        </details>`;
      return;
    }
    const avail = (r.availability || []).map((a) =>
      `<span class="chip" style="margin-right:6px"><i class="dot ${a.availability === "AVAILABLE" ? "d-online" : "d-offline"}"></i>${esc(a.id)} ${a.latency_ms != null ? esc(a.latency_ms) + " ms" : ""}</span>`).join("");
    const synth = r.synthesis || {};
    el.innerHTML = `
      <h3>RUN ${esc(r.id)}</h3>
      <div class="run-meta-row">started ${esc(r.started || "?")} · total ${esc(r.elapsed_s ?? "?")}s${r.parallel_first_pass_ms != null ? ` · parallel first pass ${esc((r.parallel_first_pass_ms / 1000).toFixed(1))}s` : ""}</div>
      ${(r.parse_warnings || []).map((p) => `<div class="run-meta-row" style="color:var(--red)">${esc(p)}</div>`).join("")}
      ${synth.answer ? `
        <h3>${esc(synth.worker || "UNKNOWN")} SYNTHESIS ${synth.possibly_truncated ? '<span class="mini-flag">✂ truncated</span>' : ""}</h3>
        <div class="tags" style="margin-bottom:8px">${(synth.warnings || []).map((x) => `<span class="tag warn">${esc(x)}</span>`).join(" ")}</div>
        <div class="synthesis-block">${esc(synth.answer)}</div>` : ""}
      ${r.prompt ? `<h3>PROMPT</h3><div class="answer-block">${esc(r.prompt)}</div>` : ""}
      <h3>NODE AVAILABILITY</h3>
      <div style="margin-bottom:6px">${avail || '<span class="placeholder">unknown</span>'}</div>
      <h3>WORKER REPORTS (${(r.workers || []).length})</h3>
      ${(r.workers || []).map(workerFold).join("")}
      ${r.run_md ? `
        <details class="worker-fold"><summary>RAW RUN LOG (run.md)</summary>
          <div class="fold-body"><div class="answer-block">${esc(r.run_md)}</div></div>
        </details>` : ""}`;
  } catch (e) {
    el.innerHTML = `<div class="placeholder">Failed to load run: ${esc(e.message || e)}</div>`;
  }
}

/* ---------------- Facts ---------------- */

async function loadFacts() {
  try {
    const data = await api("/api/facts");
    $("facts").innerHTML = Object.entries(data.facts).map(([cat, items]) => `
      <div class="fact-card">
        <h3>✓ ${esc(cat)}</h3>
        <ul>${items.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
      </div>`).join("");
  } catch (e) {
    $("facts").innerHTML = `<div class="placeholder">Failed to load facts: ${esc(e.message || e)}</div>`;
  }
}

/* ======================= REINS OPERATIONS (Phase 6.5) =======================

   Routine operation of the nation without opening three terminal windows.
   Every readout here comes from the control-center API and is rendered
   through derive.js, so what the panel claims is exactly what the backend
   measured. This page still has no command-running capability of any kind.

   The rule that shapes this whole section: MACHINE, REINS, AUTHENTICATED,
   PRODUCTION ENGINE, OWNERSHIP and FRESHNESS are drawn as six separate rows
   and are never merged into a single lamp. A stale success is never painted
   like a fresh one, and a fresh failure supersedes a stale success loudly. */

let opsState = null;
let rpcState = null;
let preflightState = null;
let preflightBusy = false;
let auditEntries = [];
let opsOps = {};            // node id -> latest operation record
let opsBusyNodes = new Set();
let opsFeedback = {};       // node id -> message
let rpcBusyNodes = new Set();
let rpcFeedback = {};       // node id -> message

const D = () => window.Derive;
const toneClass = (t) => "t-" + (t || "idle");

async function loadOps(force) {
  try {
    opsState = await api("/api/reins-ops" + (force ? "?force=true" : ""));
  } catch (e) {
    opsState = { error: e.message, nodes: [], direct_nodes: [] };
  }
  renderOps(); renderFleet();
  renderReinsAuthRail();
}

async function loadRpc() {
  try {
    rpcState = await api("/api/rpc");
  } catch (e) {
    rpcState = { error: e.message, sidecars: [], coordinator: null };
  }
  renderRpc(); renderFleet();
}

/* ---------------------------------------------------------------------------
   REINDEER — the REINS Next control plane, read only.

   UI-1 shows facts and offers no controls. Two rules shape all of it:

   DESIRED AND OBSERVED ARE NEVER MERGED. "engine: RUNNING" is what the
   operator asked for. "engine: READY, pid 11060" is what is actually
   answering. A panel that combines them into one lamp cannot show the case
   worth seeing — asked for, and not there.

   A FACT NOBODY MEASURED IS NEVER DRAWN GREEN. Missing values render as an
   em dash or an explicit reason. The Stage 2 provenance block is present and
   deliberately empty for exactly this reason: the shape of the question is
   worth showing before the answer exists.

   404 on /desired means REINS NEXT NOT DEPLOYED — a healthy node that has not
   been upgraded. It is never OFFLINE, and it must never send anyone to check
   a machine that is fine.
--------------------------------------------------------------------------- */

let reindeerState = null;

const RD_STATE_CLASS = {
  "REINDEER READY": "ok",
  "RECOVERING": "warn",
  "STOPPED BY USER": "idle",
  "SELF-HEALING OFF": "idle",
  "DEGRADED": "warn",
  "OWNERSHIP REFUSED": "bad",
  "RECOVERY FAILED": "bad",
  "OFFLINE": "bad",
  "REINS NEXT NOT DEPLOYED": "legacy",
};
const RD_DASH = "—";

/* A value, or an honest gap. Never an empty cell the eye fills in. */
const rdVal = (v, dash) => (v === null || v === undefined || v === "")
  ? `<span class="rd-none">${esc(dash || RD_DASH)}</span>` : esc(String(v));

const rdBool = (v, yes, no) => v === null || v === undefined
  ? `<span class="rd-none">${RD_DASH}</span>`
  : `<b class="${v ? "rd-yes" : "rd-no"}">${esc(v ? yes : no)}</b>`;

function rdRow(label, value, cls) {
  return `<div class="rd-row${cls ? " " + cls : ""}">` +
    `<span class="rd-k">${esc(label)}</span>` +
    `<span class="rd-v">${value}</span></div>`;
}

/* One service: desired on the left, observed on the right, side by side. */
function rdServiceHtml(name, card) {
  const label = { engine: "PRODUCTION ENGINE", rpc: "SUPERBRAIN RPC" }[name]
    || name.toUpperCase();
  const svc = (card.services || {})[name] || null;
  const obs = ((card.observed || {})[name]) || {};
  const rec = (svc && svc.recovery) || {};

  let desired = `<span class="rd-none">${RD_DASH}</span>`;
  if (svc) {
    desired = esc(svc.intent || RD_DASH);
    if (svc.stopped_by_operator) desired += ' <span class="rd-tag">BY OPERATOR</span>';
  } else if (card.legacy) {
    desired = '<span class="rd-none">not deployed</span>';
  }

  const rows = [rdRow("desired", desired)];

  if (name === "engine") {
    rows.push(rdRow("observed", obs.available
      ? esc(obs.state || RD_DASH) : `<span class="rd-none">${esc(obs.reason || RD_DASH)}</span>`));
    rows.push(rdRow("health", obs.available ? rdBool(obs.healthy, "HEALTHY", "NOT HEALTHY")
      : `<span class="rd-none">${RD_DASH}</span>`));
    rows.push(rdRow("model", rdVal(obs.model_id)));
    /* What the engine SAYS it is serving. Not the same question as which
       model this node was told to load, so it gets its own row.

       A backend that names ONE model has an identity. EXO reports its whole
       catalogue with no current model, and printing entry zero of that would
       turn a listing into a claim about what is running — so a catalogue is
       shown as a count instead. */
    rows.push(rdRow("identity", obs.detected_identity
      ? esc(obs.detected_identity)
      : (obs.detected_count > 1
        ? `<span class="rd-none">${esc(obs.detected_count)} in inventory, ` +
          `none reported loaded</span>`
        : rdVal(null))));
    rows.push(rdRow("pid", obs.pid == null ? rdVal(null)
      : esc(String(obs.pid)) + (obs.pid_alive === false
        ? ' <span class="rd-tag bad">NOT ALIVE</span>' : "")));
  } else {
    rows.push(rdRow("observed", obs.available
      ? esc(obs.state || RD_DASH) : `<span class="rd-none">${esc(obs.reason || RD_DASH)}</span>`));
    rows.push(rdRow("endpoint", rdVal(obs.endpoint)));
    rows.push(rdRow("listener pid", rdVal(obs.listener_pid)));
    /* "rc8 lifecycle", not "lifecycle". This is the LEGACY capability — rc8
       has an approved launch profile and can start/stop this sidecar — and it
       is true on nodes REINS Next has never touched. Plain green SUPPORTED
       here read as "Stage 2 is ready", so it is drawn in the same blue used
       for NOT DEPLOYED: a legacy fact, tied visually to legacy.

       NOT SUPPORTED is neutral grey rather than red. MSI legitimately has no
       profile; that is a configuration fact, not a fault, and red would send
       someone looking for a problem that does not exist. */
    rows.push(rdRow("rc8 lifecycle", obs.lifecycle_supported === null ||
      obs.lifecycle_supported === undefined
      ? `<span class="rd-none">${RD_DASH}</span>`
      : `<b class="${obs.lifecycle_supported ? "rd-legacy" : "rd-idle"}">` +
        (obs.lifecycle_supported ? "SUPPORTED" : "NOT SUPPORTED") + "</b>"));
    if (obs.lifecycle_reason) {
      rows.push(rdRow("", `<span class="rd-why">${esc(obs.lifecycle_reason)}</span>`, "rd-note"));
    }
  }

  const attempts = rec.attempts;
  rows.push(rdRow("recovery", rec.failed
    ? '<b class="rd-no">RECOVERY FAILED</b>'
    : (attempts == null ? rdVal(null)
      : esc(attempts + (attempts === 1 ? " attempt" : " attempts")))));

  return `<div class="rd-svc"><h4>${esc(label)}</h4>${rows.join("")}</div>`;
}

/* The Stage 2 block. Present, empty, and honest about being empty. */
function rdProvenanceHtml(card) {
  const p = card.provenance || {};
  /* These seven are REINS NEXT's facts. rc8's `lifecycle.supported` is NOT
     among them — it answers a different question about a different mechanism,
     and putting it at the top of this list made a legacy capability look like
     Stage 2 readiness. It appears below the seven, named for what it is. */
  const facts = [
    ["REINS lifecycle", p.reins_lifecycle],
    ["managed launch record", p.managed_launch_record],
    ["ownership proof", p.ownership_proof],
    ["process match", p.process_match],
    ["executable match", p.executable_match],
    ["endpoint match", p.endpoint_match],
    ["integrity", p.integrity],
  ];
  const rows = facts.map(([label, fact]) => {
    const f = fact || {};
    const cls = f.ok === true ? "rd-yes" : (f.ok === false ? "rd-no" : "rd-none");
    return rdRow(label,
      `<b class="${cls}">${esc(f.label || RD_DASH)}</b>` +
      (f.reason ? ` <span class="rd-why">${esc(f.reason)}</span>` : ""));
  });

  const rc8 = p.rc8_lifecycle || {};
  const rc8Cls = rc8.ok === true ? "rd-legacy" : (rc8.ok === false ? "rd-idle" : "rd-none");
  const legacy = `<div class="rd-prov-legacy">` +
    rdRow("rc8 lifecycle", `<b class="${rc8Cls}">${esc(rc8.label || RD_DASH)}</b>` +
      (rc8.reason ? ` <span class="rd-why">${esc(rc8.reason)}</span>` : "")) +
    `</div>`;

  return `<details class="rd-prov"><summary>REINS NEXT RPC PROVENANCE ` +
    `<span class="rd-tag">STAGE 2 · NOT IMPLEMENTED</span></summary>` +
    `<div class="rd-prov-note">${esc(p.note || "")}</div>` +
    rows.join("") + legacy + `</details>`;
}

function rdCardHtml(card) {
  const cls = RD_STATE_CLASS[card.state] || "warn";
  const journal = (card.recent || []).slice(-3).reverse();

  const head = `<div class="rd-head">` +
    `<b class="rd-node">${esc(card.node)}</b>` +
    `<span class="rd-state ${cls}">${esc(card.state)}</span></div>` +
    `<div class="rd-hw">${esc(card.hardware || "")}</div>`;

  const meta = [
    rdRow("reachable", rdBool(card.reachable, "YES", "NO")),
    /* DEPLOYED is claimed only when the node positively said so — it
       answered /desired and is neither legacy nor offline. An earlier draft
       fell through to green whenever `legacy` was merely absent, which is the
       exact mistake this panel exists to avoid: a fact nobody measured,
       drawn as a pass. */
    rdRow("reins next", card.legacy === true
      ? '<b class="rd-no">NOT DEPLOYED</b>'
      : (card.legacy === false && card.offline === false && card.reachable === true
        ? '<b class="rd-yes">DEPLOYED</b>'
        : `<span class="rd-none">${RD_DASH}</span>`)),
    rdRow("generation", rdVal(card.generation)),
    rdRow("self-healing", card.self_healing === null ||
      card.self_healing === undefined
      ? `<span class="rd-none">${RD_DASH}</span>`
      : rdBool(card.self_healing, "ON", "OFF")),
  ].join("");

  const why = card.reason
    ? `<div class="rd-why-box">${esc(card.reason)}</div>` : "";

  const services = ["engine", "rpc"].map((n) => rdServiceHtml(n, card)).join("");

  const log = journal.length
    ? `<div class="rd-journal"><h4>LATEST JOURNAL</h4>` + journal.map((j) =>
      `<div class="rd-j"><span>${esc(String(j.at || "").slice(11, 19) || RD_DASH)}</span>` +
      `<span>${esc(j.message || "")}</span></div>`).join("") + `</div>`
    : "";

  return `<article class="rd-card ${cls}">${head}` +
    `<div class="rd-meta">${meta}</div>${why}` +
    `<div class="rd-svcs">${services}</div>` +
    rdProvenanceHtml(card) + log + `</article>`;
}

function renderReindeer() {
  const grid = $("rd-grid");
  const team = $("rd-team");
  const summary = $("rd-summary");
  if (!grid) return;

  if (!reindeerState) {
    grid.innerHTML = '<div class="placeholder">Reading reindeer…</div>';
    return;
  }
  if (reindeerState.error) {
    /* The panel itself failing is not the same as a node being down, and it
       must not be drawn as either a healthy fleet or a dead one. */
    grid.innerHTML = '<div class="placeholder">Reindeer panel unavailable — ' +
      esc(reindeerState.error) + "</div>";
    if (team) team.innerHTML = "";
    if (summary) summary.innerHTML = "";
    return;
  }

  const cards = reindeerState.cards || [];
  if (team) {
    const cls = RD_STATE_CLASS[reindeerState.team_state] || "warn";
    team.innerHTML = `<span class="rd-state ${cls}">` +
      esc(reindeerState.team_state || RD_DASH) + "</span>";
  }
  if (summary) summary.textContent = reindeerState.summary || "";
  grid.innerHTML = cards.length ? cards.map(rdCardHtml).join("")
    : '<div class="placeholder">No reindeer are configured.</div>';
}

async function loadReindeer() {
  try {
    reindeerState = await api("/api/reindeer/fleet");
  } catch (e) {
    reindeerState = { error: e.message, cards: [] };
  }
  renderReindeer(); renderFleet();
}

async function loadAudit() {
  try {
    auditEntries = (await api("/api/reins-ops/audit?limit=40")).entries || [];
  } catch { auditEntries = []; }
  renderAudit();
}

function renderReinsAuthRail() {
  const el = $("ann-reins-auth");
  if (!el || !opsState) return;
  const s = D().deriveReinsAuthSummary(opsState);
  el.textContent = s.label;
  el.className = "ann-v " + toneClass(s.tone);
  const link = $("ann-reins-auth-link");
  if (link) {
    link.title = s.authFailures
      ? s.authFailures + " REINS agent(s) rejected the control center's credential — " +
        "reachable is not authenticated"
      : s.authenticated + " of " + s.total +
        " REINS agents accepted the credential on a protected endpoint";
  }
}

/* ---- one physical machine, one engineering panel ---- */

function opsFactRow(label, sub, state, tone, lines, detail) {
  const body = [
    '<div class="ops-state ' + toneClass(tone) + '">' + esc(state) + "</div>",
    (lines || []).length
      ? '<div class="ops-sub">' + lines.map(esc).join(" · ") + "</div>" : "",
    detail ? '<div class="ops-sub dim">' + esc(detail) + "</div>" : "",
  ].join("");
  return '<div class="ops-fact"><div class="ops-fact-k">' + esc(label) +
    (sub ? '<span class="k-sub">' + esc(sub) + "</span>" : "") +
    '</div><div class="ops-fact-v">' + body + "</div></div>";
}

function opsPolicyRow(nodeId) {
  const p = orchestrationPolicy;
  if (!p) return "";
  if (!(nodeId in (p.nodes || {}))) {
    return opsFactRow("POLICY", null, "—", "idle", [],
      "this node is not eligible for remote AUTO WAKE");
  }
  const allowed = !!p.nodes[nodeId];
  return opsFactRow(
    "POLICY", null, allowed ? "WAKE ALLOWED" : "WAKE BLOCKED",
    allowed ? "ok" : "idle",
    ["auto wake " + (p.auto_wake_enabled ? "ON" : "OFF"),
     "restore " + (p.restore_after_job ? "ON" : "OFF")],
    "shown as configured — this panel never changes policy");
}

function opsRpcRow(nodeId) {
  const row = ((rpcState || {}).sidecars || []).find((s) => s.node === nodeId);
  if (!row) return "";
  const f = D().deriveRpcFacts(row);
  const cache = '<div class="ops-fact"><div class="ops-fact-k">CACHE</div>' +
    '<div class="ops-fact-v"><div class="ops-state small"><span class="' +
    toneClass(f.cacheEnabled.tone) + '">' + esc(f.cacheEnabled.label) +
    '</span> <span class="' + toneClass(f.cacheContents.tone) +
    '">· ' + esc(f.cacheContents.label) + "</span></div>" +
    (f.cacheLines.length ? '<div class="ops-sub">' + f.cacheLines.map(esc).join(" · ") + "</div>" : "") +
    '<div class="ops-sub dim">' + esc(f.cacheEnabled.detail) + "</div></div></div>";
  const ownership = `ownership ${f.ownership.label.toLowerCase()} — ${f.ownership.detail}`;
  return opsFactRow("SUPERBRAIN RPC",
    [f.backend, f.device].filter(Boolean).join(" · "),
    f.reach.label, f.reach.tone, [f.endpoint], ownership) + cache;
}

function opsOperationHtml(nodeId) {
  const op = opsOps[nodeId];
  if (!op) return "";
  const d = D().deriveOperationDisplay(op);
  const checks = d.checks.map((c) =>
    '<div class="ops-check ' + toneClass(c.tone) + '"><span class="ck-mark">' +
    (c.ok ? "✓" : "✗") + "</span><span>" + esc(c.name) + " — " + esc(c.detail) +
    "</span></div>").join("");
  return '<div class="ops-op"><div class="ops-op-head"><span class="' +
    toneClass(d.tone) + '">' + esc(d.action) + " " + esc(d.label) + "</span>" +
    (d.transition ? '<span class="ops-mono">' + esc(d.transition) + "</span>" : "") +
    "</div>" +
    (d.reason ? '<div class="ops-op-trans t-bad">' + esc(d.reason) + "</div>" : "") +
    checks + "</div>";
}

/* FMMS R0.1 — MODEL block.
   Three facts, never merged, plus the one operator switching control on this
   machine. The selector is inert: changing it records a local choice and
   re-evaluates the button, and sends nothing. Only SWITCH MODEL mutates, and
   only through the same verified ops lifecycle as START/STOP/RESTART/RESTORE. */
const opsModelSel = {};

function opsModelRow(row) {
  const der = D();
  const op = opsOps[row.node] || null;
  const facts = der.deriveModelFacts(row, op);
  const busy = opsBusyNodes.has(row.node);
  const currentId = (row.engine || {}).loaded_model || null;
  const selected = opsModelSel[row.node] || null;
  const offer = der.deriveSwitchOffer(row, busy, selected, currentId);

  const factLine = (k, v, extra) =>
    '<div class="ops-model-row"><span class="mk">' + esc(k) + '</span>' +
    '<span class="mv' + (v === "—" ? " dim" : "") + '">' + esc(v) + '</span>' +
    (extra ? '<span class="ops-sub dim">' + esc(extra) + '</span>' : "") + '</div>';

  const facts_html =
    factLine("DESIRED", facts.desiredLabel,
             facts.pending ? "requested by this operation" : "asked of REINS") +
    factLine("LOADED", facts.loadedLabel, "REINS lifecycle state") +
    factLine("SERVED", facts.servedLabel,
             facts.servedUnverified ? "UNVERIFIED — engine reported no served ids"
                                    : "observed on the engine's own /v1/models");

  const opts = offer.options.length
    ? offer.options.map((m) =>
        '<option value="' + esc(m.id) + '"' +
        (m.id === selected ? " selected" : "") +
        (m.disabled ? " disabled" : "") + ">" + esc(m.optionText) + "</option>").join("")
    : '<option value="" disabled selected>' +
      esc(offer.catalogError || "no catalog entries") + "</option>";

  const control =
    '<div class="ops-switch-row">' +
    '<select class="ops-model-select" data-ops-node="' + esc(row.node) + '"' +
    (offer.options.length ? "" : " disabled") + '>' +
    '<option value="" disabled' + (selected ? "" : " selected") +
    '>select a model…</option>' + opts + "</select>" +
    '<button class="btn ops-act" data-ops-node="' + esc(row.node) +
    '" data-ops-action="switch"' + (offer.enabled ? "" : " disabled") +
    (offer.reason ? ' title="' + esc(offer.reason) + '"' : "") +
    ">SWITCH MODEL</button></div>" +
    (offer.enabled ? "" :
      '<div class="ops-sub dim">' + esc(offer.reason || "") + "</div>") +
    (offer.catalogError
      ? '<div class="ops-sub t-bad">' + esc(offer.catalogError) + "</div>" : "");

  return '<div class="ops-fact"><div class="ops-fact-k">MODEL</div>' +
    '<div class="ops-fact-v"><div class="ops-model-facts">' + facts_html + "</div>" +
    (facts.detail ? '<div class="ops-sub dim">' + esc(facts.detail) + "</div>" : "") +
    control + "</div></div>";
}

/* One delegated listener. Selecting is a local choice: no fetch, no POST. */
document.addEventListener("change", (ev) => {
  const sel = ev.target && ev.target.closest
    ? ev.target.closest("select.ops-model-select") : null;
  if (!sel) return;
  opsModelSel[sel.dataset.opsNode] = sel.value || null;
  renderOps(); renderFleet();
});

function opsPanelHtml(row) {
  const der = D();
  const machine = der.deriveMachinePosture(row);
  const reins = der.deriveReinsPostureOps(row);
  const engine = der.deriveEnginePosture(row);
  const own = der.deriveOwnershipPosture(row);
  const fresh = der.deriveFreshness(row);
  const busy = opsBusyNodes.has(row.node);
  const buttons = der.deriveLifecycleButtons(row, busy);
  const restore = der.deriveRestoreOffer(row, busy);

  const cls = "ops-panel" + (fresh.label === "FAILED" ? " p-failed"
    : fresh.label === "STALE" ? " p-stale" : "");

  const btnHtml = buttons.concat([restore]).map((b) =>
    '<button class="btn ops-act' + (b.action === "restore" ? " restore" : "") +
    (b.action === "stop" ? " danger" : "") + '" data-ops-node="' + esc(row.node) +
    '" data-ops-action="' + esc(b.action) + '"' + (b.enabled ? "" : " disabled") +
    (b.reason ? ' title="' + esc(b.reason) + '"' : "") + ">" + esc(b.label) +
    "</button>").join("");

  const why = buttons.concat([restore]).filter((b) => !b.enabled && b.reason)
    .map((b) => "<div><b>" + esc(b.label) + "</b> — " + esc(b.reason) + "</div>").join("");

  const feedback = opsFeedback[row.node]
    ? '<div class="ops-why t-bad">' + esc(opsFeedback[row.node]) + "</div>" : "";

  return '<div class="' + cls + '">' +
    '<div class="ops-head"><span class="ops-name">' + esc(row.node) + "</span>" +
    '<span class="ops-machine">' + esc(row.machine_description || "") + "</span>" +
    '<span class="ops-fresh ' + toneClass(fresh.tone) + '">' + esc(fresh.label) +
    '<span class="fresh-age">' + esc(fresh.age) + "</span></span></div>" +

    (fresh.superseded
      ? '<div class="ops-superseded">FRESH FAILURE SUPERSEDES A CACHED SUCCESS — ' +
        esc(fresh.note) + "</div>" : "") +

    opsFactRow("MACHINE", null, machine.label, machine.tone,
               [row.reins.host].filter(Boolean), machine.detail) +
    opsFactRow("REINS", null, reins.label, reins.tone, reins.lines, reins.detail) +
    opsFactRow("PRODUCTION", engine.model || engine.expected || null,
               engine.label, engine.tone, engine.lines,
               engine.detail || (engine.expected && engine.model &&
                 engine.model !== engine.expected
                 ? "configured default is " + engine.expected : "")) +
    opsModelRow(row) +
    opsFactRow("OWNERSHIP", null, own.label, own.tone, [], own.detail) +
    opsRpcRow(row.node) +
    opsPolicyRow(row.node) +

    '<div class="ops-actions">' + btnHtml + "</div>" +
    (why ? '<div class="ops-why">' + why + "</div>" : "") +
    feedback +
    opsOperationHtml(row.node) +
    "</div>";
}

function renderOps() {
  const grid = $("ops-grid");
  const direct = $("ops-direct");
  const cred = $("ops-cred");
  if (!grid) return;
  if (!opsState) { grid.innerHTML = '<div class="placeholder">Probing REINS…</div>'; return; }
  if (opsState.error) {
    grid.innerHTML = '<div class="placeholder">REINS operations unavailable — ' +
      esc(opsState.error) + "</div>";
    return;
  }

  const c = opsState.credential || {};
  cred.innerHTML = [
    "<span>CREDENTIAL <b>" + (c.present ? "TOKEN PRESENT" : "ABSENT") + "</b></span>",
    c.bytes != null ? "<span><b>" + c.bytes + " BYTES</b></span>" : "",
    "<span>AUTH <b>" + (c.auth_enabled ? "ENABLED" : "DISABLED") + "</b></span>",
    c.fingerprint ? "<span>FINGERPRINT <b>" + esc(c.fingerprint) + "</b> " +
      esc(c.fingerprint_algorithm || "") + "</span>" : "",
    '<span class="cred-note">the token value is never sent to this page</span>',
  ].filter(Boolean).join("");

  grid.innerHTML = (opsState.nodes || []).map(opsPanelHtml).join("") ||
    '<div class="placeholder">No REINS agents are configured.</div>';

  direct.innerHTML = (opsState.direct_nodes || []).map((n) =>
    '<div class="ops-direct-panel"><div class="ops-head">' +
    '<span class="ops-name">' + esc(n.node) + "</span>" +
    '<span class="ops-machine">' + esc(n.machine_description || "") + "</span></div>" +
    '<div class="ops-direct-tag">' + esc(n.presentation || "DIRECT") + "</div>" +
    '<div class="ops-sub dim">' + esc(n.reason) + "</div></div>").join("");

  grid.querySelectorAll("button[data-ops-action]").forEach((b) =>
    b.addEventListener("click", () => opsAction(b)));
}

/* ---- lifecycle: request, then VERIFY by looking ---- */

async function opsAction(btn) {
  const node = btn.dataset.opsNode;
  const action = btn.dataset.opsAction;
  const label = action.toUpperCase();
  let body;
  if (action === "switch") {
    const modelId = opsModelSel[node];
    if (!modelId) { opsFeedback[node] = "choose a model first"; renderOps(); return; }
    if (!confirm("SWITCH MODEL on " + node + " to " + modelId + "?\n\n" +
                 "This stops the running engine and starts the selected model " +
                 "through the authenticated REINS lifecycle path, then verifies " +
                 "loaded and served identity. It affects production inference " +
                 "on that machine."))
      return;
    body = { model_id: modelId };
  }
  if (action === "stop" || action === "restart") {
    if (!confirm(label + " the production engine on " + node + "?\n\n" +
                 "This uses the authenticated REINS lifecycle path and will be " +
                 "verified afterwards. It affects production inference on that machine."))
      return;
  }
  opsBusyNodes.add(node);
  opsFeedback[node] = "";
  renderOps(); renderFleet();
  try {
    const res = await api("/api/reins-ops/nodes/" + encodeURIComponent(node) +
                          "/engine/" + encodeURIComponent(action),
                          body
                            ? { method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify(body) }
                            : { method: "POST" });
    opsOps[node] = { id: res.operation_id, node, action, state: "RUNNING",
                     model_id: res.model_id || (body && body.model_id) || null,
                     previous_state: res.previous_state, checks: [] };
    renderOps(); renderFleet();
    pollOperation(node, res.operation_id);
  } catch (e) {
    opsBusyNodes.delete(node);
    opsFeedback[node] = "REFUSED — " + e.message;
    renderOps(); renderFleet();
  }
}

function pollOperation(node, opId) {
  const tick = async () => {
    let op;
    try { op = await api("/api/reins-ops/operations/" + encodeURIComponent(opId)); }
    catch { op = null; }
    if (op) opsOps[node] = op;
    const running = op && (op.state === "RUNNING" || op.state === "VERIFYING");
    if (running) {
      // Show the engine's own STARTING -> LOADING -> READY transitions live.
      await loadOps(true);
      setTimeout(tick, 2500);
    } else {
      opsBusyNodes.delete(node);
      await loadOps(true);
      loadNodes(true);
      loadAudit();
      renderOps(); renderFleet();
    }
  };
  setTimeout(tick, 1200);
}

/* ---- SUPERBRAIN RPC: four separate facts ---- */

/* A documented reason a sidecar may legitimately be absent — shown only when
   it really is unreachable. It tells the operator "this is the routine
   post-DISENGAGE exit, restart it on the machine" instead of leaving them to
   guess whether a red row is a fault. It never turns the row green. */
function expectedAbsenceHtml(x) {
  if (!x) return "";
  return '<div class="rpc-expected"><div class="rpc-expected-k">EXPECTED ABSENCE' +
    '<span class="attest-when">' + esc(x.condition || "") + "</span></div>" +
    (x.detail ? '<div class="ops-sub dim">' + esc(x.detail) + "</div>" : "") +
    (x.remedy ? '<div class="ops-sub">' + esc(x.remedy) + "</div>" : "") +
    '<div class="rpc-attest-note">' + esc(x.source || "") +
    (x.observed_at ? " · " + esc(x.observed_at) : "") + " — " + esc(x.note || "") +
    "</div></div>";
}

/* Dated operator proof, drawn as a distinct block so it can never be mistaken
   for the live reading above it. It says what was true and when — it never
   changes what the live rows say. */
function attestationHtml(a) {
  if (!a) return "";
  // A dead node never gets a headline that reads like reassurance.
  const head = a.supersededByLive ? "HISTORICAL PROOF ONLY"
    : a.cachePopulated ? "CACHE PROVEN WORKING" : "OPERATOR PROOF";
  return '<div class="rpc-attest' + (a.supersededByLive ? " superseded" : "") +
    '"><div class="rpc-attest-k">' + esc(head) +
    '<span class="attest-when">' + esc(a.verifiedAt || "date not recorded") +
    "</span></div>" +
    (a.supersededNote
      ? '<div class="rpc-attest-superseded">' + esc(a.supersededNote) + "</div>" : "") +
    (a.sizeLabel ? '<div class="rpc-attest-v">' + esc(a.sizeLabel) + "</div>" : "") +
    (a.lines.length ? '<div class="ops-mono">' + a.lines.map(esc).join(" · ") + "</div>" : "") +
    (a.detail ? '<div class="ops-sub dim">' + esc(a.detail) + "</div>" : "") +
    (a.priorFailure ? '<div class="ops-sub dim">' + esc(a.priorFailure) + "</div>" : "") +
    '<div class="rpc-attest-note">' + esc(a.note) + "</div></div>";
}

/* RPC lifecycle controls. Drawn only because the NODE advertised the ability —
   the Control Center never assumes a machine can do something. Every disabled
   button carries the node's own refusal, because only the node can see whether
   its port is free, its own, or somebody else's. */
function rpcLifecycleHtml(sidecar) {
  const life = D().deriveRpcLifecycle(sidecar, rpcBusyNodes.has(sidecar.node));
  if (!life.supported) {
    return '<div class="ops-mono" style="margin-top:6px">LIFECYCLE STATUS ONLY — ' +
      esc(life.reason) + "</div>";
  }
  const buttons = life.buttons.map((b) =>
    '<button class="btn ops-act' + (b.action === "restore" ? " restore" : "") +
    (b.action === "stop" ? " danger" : "") + '" data-rpc-node="' + esc(sidecar.node) +
    '" data-rpc-action="' + esc(b.action) + '"' + (b.enabled ? "" : " disabled") +
    (b.reason ? ' title="' + esc(b.reason) + '"' : "") + ">" + esc(b.label) +
    "</button>").join("");
  const why = life.buttons.filter((b) => !b.enabled && b.reason)
    .map((b) => "<div><b>" + esc(b.label) + "</b> — " + esc(b.reason) + "</div>").join("");
  const feedback = rpcFeedback[sidecar.node]
    ? '<div class="ops-why t-bad">' + esc(rpcFeedback[sidecar.node]) + "</div>" : "";
  return '<div class="rpc-lifecycle"><div class="ops-fact-k">LIFECYCLE' +
    '<span class="k-sub">' + esc(life.portState || "") + "</span></div>" +
    '<div class="ops-state small ' + toneClass(life.tone) + '">' + esc(life.state) +
    "</div>" +
    (life.detail ? '<div class="ops-sub dim">' + esc(life.detail) + "</div>" : "") +
    '<div class="ops-actions">' + buttons + "</div>" +
    (why ? '<div class="ops-why">' + why + "</div>" : "") + feedback + "</div>";
}

async function rpcAction(btn) {
  const node = btn.dataset.rpcNode;
  const action = btn.dataset.rpcAction;
  if (action === "stop" || action === "restart") {
    if (!confirm(action.toUpperCase() + " the SUPERBRAIN RPC sidecar on " + node +
                 "?\n\nREINS will only act on a process it can prove it owns. " +
                 "Production inference on that machine is not affected."))
      return;
  }
  rpcBusyNodes.add(node);
  rpcFeedback[node] = "";
  renderRpc(); renderFleet();
  try {
    await api("/api/rpc/nodes/" + encodeURIComponent(node) + "/" +
              encodeURIComponent(action), { method: "POST" });
  } catch (e) {
    rpcFeedback[node] = "REFUSED — " + e.message;
  }
  rpcBusyNodes.delete(node);
  await loadRpc();
  loadAudit();
}

function rpcPanelHtml(sidecar) {
  const f = D().deriveRpcFacts(sidecar);
  const line = (k, v, tone, detail) =>
    '<div class="ops-fact"><div class="ops-fact-k">' + esc(k) + "</div>" +
    '<div class="ops-fact-v"><div class="ops-state small ' + toneClass(tone) + '">' +
    esc(v) + "</div>" +
    (detail ? '<div class="ops-sub dim">' + esc(detail) + "</div>" : "") + "</div></div>";

  const p = f.process || {};
  const procBits = p.pid
    ? [`pid ${p.pid}`, p.image,
       p.executable_path_available === false ? "ExecutablePath unavailable" : null]
      .filter(Boolean)
    : [];
  const proc = procBits.length ? procBits.join(" · ") : null;

  return '<div class="rpc-panel' + (f.evidenceWeak ? " weak-evidence" : "") + '">' +
    '<div class="rpc-head"><span class="rpc-name">' + esc(f.node) + "</span>" +
    '<span class="rpc-dev">' + esc([f.backend, f.device].filter(Boolean).join(" · ")) +
    "</span>" + '<span class="rpc-ep">' + esc(f.endpoint) + "</span></div>" +

    (f.presentation
      ? '<div class="ops-direct-tag">' + esc(f.presentation) + "</div>" : "") +

    line("REACHABLE", f.reach.label, f.reach.tone, f.reach.note) +
    line("LISTENING", f.listening.label, f.listening.tone, f.listening.detail) +
    line("OWNERSHIP", f.ownership.label, f.ownership.tone, f.ownership.detail) +
    (proc ? '<div class="ops-mono" style="padding:0 0 8px">' + esc(proc) + "</div>" : "") +
    line("CACHE", f.cacheEnabled.label, f.cacheEnabled.tone, f.cacheEnabled.detail) +
    line("CACHE STATE", f.cacheContents.label, f.cacheContents.tone,
         f.cacheContents.detail) +
    (f.cacheLines.length
      ? '<div class="ops-mono">' + f.cacheLines.map(esc).join("<br>") + "</div>" : "") +
    (f.build && f.build.expected_tag
      ? '<div class="ops-mono" style="margin-top:6px">BUILD ' + esc(f.build.expected_tag) +
        " — " + esc(f.build.reason || "") + "</div>" : "") +
    (f.conflict ? '<div class="rpc-conflict">⚠ ' + esc(f.conflict) + "</div>" : "") +
    (f.configWarning
      ? '<div class="rpc-conflict">⚠ CONFIGURATION — ' + esc(f.configWarning) + "</div>"
      : "") +
    expectedAbsenceHtml(f.expectedAbsence) +
    attestationHtml(f.attestation) +

    '<div class="rpc-evidence' + (f.evidenceWeak ? " weak" : "") + '">EVIDENCE ' +
    esc(f.evidenceSource) +
    (f.agentUpgradeRequired
      ? " — deploy the Phase 6.5 REINS RPC extension to this node for real "
      + "ownership and cache evidence" : "") +
    "</div>" +
    rpcLifecycleHtml(sidecar) +
    "</div>";
}

function renderRpc() {
  const grid = $("rpc-grid");
  const coord = $("rpc-coord");
  if (!grid) return;
  if (!rpcState) { grid.innerHTML = '<div class="placeholder">Reading RPC telemetry…</div>'; return; }
  if (rpcState.error) {
    grid.innerHTML = '<div class="placeholder">RPC telemetry unavailable — ' +
      esc(rpcState.error) + "</div>";
    return;
  }
  grid.innerHTML = (rpcState.sidecars || []).map(rpcPanelHtml).join("");
  grid.querySelectorAll("button[data-rpc-action]").forEach((b) =>
    b.addEventListener("click", () => rpcAction(b)));
  const c = rpcState.coordinator;
  if (c) {
    const p = D().deriveCoordinatorPosture(c);
    coord.innerHTML =
      '<span class="coord-k">COORDINATOR</span>' +
      "<span>" + esc(c.endpoint) + "</span>" +
      '<span class="' + toneClass(p.tone) + '">' + esc(p.label) + "</span>" +
      '<span class="coord-note">' + esc(p.detail) + "</span>" +
      '<span class="coord-note">cache clearing is deliberately not offered — ' +
      "a populated cache is valuable experimental state</span>";
  }
}

/* ---- preflight ---- */

function renderPreflight() {
  const el = $("preflight-body");
  if (!el) return;
  if (preflightBusy) { el.innerHTML = '<div class="placeholder">Running preflight…</div>'; return; }
  if (!preflightState) return;
  if (preflightState.error) {
    el.innerHTML = '<div class="placeholder">Preflight failed — ' +
      esc(preflightState.error) + "</div>";
    return;
  }
  const pf = D().derivePreflight(preflightState);
  const groups = {};
  pf.rows.forEach((r) => { (groups[r.group] = groups[r.group] || []).push(r); });

  const groupHtml = Object.keys(groups).map((g) =>
    '<div class="pf-group"><div class="pf-group-k">' + esc(g) + "</div>" +
    groups[g].map((r) =>
      '<div class="pf-row' + (r.advisory ? " pf-advisory" : "") + '">' +
      '<span class="pf-state ' + toneClass(r.tone) + '">' + esc(r.state) + "</span>" +
      '<span class="pf-name">' + esc(r.name) + "</span>" +
      '<span class="pf-detail">' + esc(r.detail) + "</span></div>").join("") +
    "</div>").join("");

  const offers = pf.offers.map((o) =>
    o.available
      ? '<button class="btn ops-act restore" data-ops-node="' + esc(o.node) +
        '" data-ops-action="restore" title="' + esc(o.reason) + '">' +
        esc(o.label) + "</button>"
      : '<span class="pf-operator" title="' + esc(o.reason) + '">' +
        esc(o.label) + " · OPERATOR</span>").join("");

  el.innerHTML =
    '<div class="pf-verdict' + (pf.ready ? " ready" : "") + '">' +
    '<div class="pf-headline ' + toneClass(pf.tone) + '">' + esc(pf.headline) + "</div>" +
    '<div class="pf-sub">' + esc(pf.subhead) + "</div>" +
    '<div class="pf-counts">' + esc(pf.counts.ok + " ok · " + pf.counts.failed +
      " failed · " + pf.counts.unknown + " unknown · " + pf.counts.blocking +
      " blocking") + " · " + esc(preflightState.modes_wired + "/" +
      preflightState.modes_total + " modes wired (unchanged by preflight)") + "</div>" +
    '<div class="pf-groups">' + groupHtml + "</div>" +
    (offers ? '<div class="pf-remedy"><span class="pf-remedy-k">REMEDIES — ' +
      "subsystem-specific and auditable; there is no fix-everything button</span>" +
      offers + "</div>" : "") +
    '<div class="ops-why">' + esc(preflightState.note || "") + "</div>" +
    "</div>";

  el.querySelectorAll("button[data-ops-action]").forEach((b) =>
    b.addEventListener("click", () => opsAction(b)));
}

async function runPreflight() {
  preflightBusy = true;
  renderPreflight();
  try {
    preflightState = await api("/api/superbrain/preflight?force=true");
  } catch (e) {
    preflightState = { error: e.message };
  }
  preflightBusy = false;
  renderPreflight();
  loadRpc();
  loadOps(false);
}

function renderAudit() {
  const el = $("ops-audit");
  if (!el) return;
  if (!auditEntries.length) {
    el.innerHTML = '<div class="placeholder">No operator actions recorded.</div>';
    return;
  }
  el.innerHTML = auditEntries.map((e) =>
    '<div class="audit-row"><span class="a-at">' + esc((e.at || "").replace("T", " ").slice(0, 19)) +
    '</span><span class="a-node">' + esc(e.node || "") + "</span>" +
    '<span class="a-act ' + (e.outcome === "SUCCESS" ? "t-ok"
      : e.outcome === "REFUSED" ? "t-idle" : "t-bad") + '">' +
    esc((e.action || "").toUpperCase()) + "</span>" +
    '<span class="a-detail">' + esc([e.previous_state, e.resulting_state].filter(Boolean).join(" → ")) +
    (e.reason ? " · " + esc(e.reason) : "") + "</span></div>").join("");
}

/* ---------------- Init ---------------- */

async function init() {
  try {
    const cfg = await api("/api/config");
    modes = cfg.modes || [];
    /* The configured nation may not offer AUTO_ROUTE at all: select the first
       wired mode it does offer rather than leaving a selection that cannot send. */
    if (!modes.some(m => m.id === selectedMode)) {
      const first = modes.find(m => m.wired) || modes[0];
      if (first) selectedMode = first.id;
    }
    $("app-version").textContent = "BUILD " + (cfg.version || "?");
    renderModes();
    renderModesBoard();
    renderPresets();
  } catch {
    $("mode-row").innerHTML = '<div class="placeholder">Config unavailable.</div>';
  }
  $("btn-refresh").addEventListener("click", () => loadNodes(true));
  initSystemReadouts();
  initOrchestrationField();
  $("btn-ask").addEventListener("click", submitAsk);
  $("btn-new-conversation")?.addEventListener("click", newConversation);
  $("btn-ops-probe").addEventListener("click", () => { loadOps(true); loadRpc(); });
  $("btn-preflight").addEventListener("click", runPreflight);
  $("btn-eng-close").addEventListener("click", closeEngineering);
  $("eng-scrim").addEventListener("click", closeEngineering);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && selectedNode) closeEngineering();
  });
  $("ask-prompt").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") submitAsk();
  });
  /* Unsent-draft persistence: typing saves (bounded), reload restores. */
  $("ask-prompt").addEventListener("input", saveAskDraft);
  hydrateAskDraft();
  window.addEventListener("resize", () => requestAnimationFrame(drawTopoLines));
  sbWatchOperatorGestures();
  loadNodes(false);
  loadSuperbrain();
  loadTrainingProjects();
  loadProjects();
  loadModelLab();
  loadMcp();
  loadStatusExtra();
  loadOrchestrationPolicy();
  loadRuns();
  loadFacts();
  loadJobs();
  loadOps(false);
  loadRpc();
  loadReindeer();
  loadAudit();
  setInterval(() => loadNodes(false), 15000);
  // REINS evidence ages fast after a token rotation; re-probe often enough
  // that a stale success cannot sit on screen unnoticed.
  setInterval(() => { if (!opsBusyNodes.size) loadOps(false); }, 12000);
  setInterval(() => { if (!opsBusyNodes.size) loadRpc(); }, 45000);
  // Desired state changes rarely; observed state does not. 20s keeps a dead
  // engine from sitting on screen as READY for long.
  setInterval(loadReindeer, 20000);
  setInterval(loadJobs, 10000);
  setInterval(loadStatusExtra, 60000); // self-heal a failed init fetch
  setInterval(tickCheckedAgo, 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) { loadNodes(false); loadOps(false); }
  });
}

document.addEventListener("DOMContentLoaded", init);


/* ==================== v0.4 — VIEW LEVEL + ESCALATION ====================

   THE PROBLEM THIS SOLVES.
   Eleven sections rendered at once. To whoever built the lab that is a
   dense instrument; to anyone else it is an undifferentiated wall of
   readouts, and density with no hierarchy reads as noise however well it
   is styled. LAB shows the five sections that answer "is the nation alive,
   and can I ask it something". OPERATIONS shows everything.

   THE RULE THAT KEEPS IT HONEST.
   A calm default must never become a filter that hides a problem. Any
   OPERATIONS section currently displaying a WARN or BAD readout is
   promoted into LAB and labelled SURFACED. So the board is quiet only
   while there is genuinely nothing to say - which is the same principle
   as the rest of this system: never let "not shown" be mistaken for
   "nothing wrong".

   The scan is deliberately BIASED TOWARD SURFACING. It keys on the tone
   classes derive.js already emits rather than inventing a second notion of
   severity, and an ambiguous match promotes the section. Surfacing a
   section that turned out to be fine costs a scroll; hiding one that was
   not costs a node. */

const VIEW_KEY = "cc.view";

/* The tone vocabulary derive.js already renders. One severity notion, not
   two - the same reason the firewall predicate lives in one place. */
const ESCALATION_SELECTOR = [
  ".bad", ".warn",
  ".t-bad", ".t-warn",
  ".sb-bad", ".sb-warn",
  ".rc-bad",
  ".mini-flag.bad",
  ".rd-tag.bad",
].join(",");

function currentView() {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (["lab", "workbench", "ops"].includes(v)) return v;
  } catch (_) { /* private mode, or storage disabled - fall through */ }
  return "lab";
}

function moveViewThumb() {
  const on = document.querySelector('.viewswitch button[aria-selected="true"]');
  const thumb = $("vs-thumb");
  if (!on || !thumb) return;
  thumb.style.width = on.offsetWidth + "px";
  thumb.style.transform = `translateX(${on.offsetLeft - 3}px)`;
}

function applyView(view) {
  if (!["lab", "workbench", "ops"].includes(view)) view = "lab";
  document.body.dataset.view = view;
  document.querySelectorAll(".viewswitch button").forEach(b => {
    const selected = b.dataset.view === view;
    b.setAttribute("aria-selected", String(selected)); b.tabIndex = selected ? 0 : -1;
    b.setAttribute("aria-controls", "north-star-main");
  });
  $("north-star-main")?.setAttribute("aria-label", `${view === "ops" ? "OPERATIONS" : view.toUpperCase()} view`);
  try { localStorage.setItem(VIEW_KEY, view); } catch (_) { /* not fatal */ }
  moveViewThumb(); recomputeEscalation();
  if (typeof requestAnimationFrame === "function" && typeof NorthStar !== "undefined")
    requestAnimationFrame(renderOrchestrationField);
}

/* WARN/BAD in either depth view can surface in LAB; switching views never
   mutates permissions, starts work or requests a probe. */
function recomputeEscalation() {
  const surfaced = [];
  document.querySelectorAll('main > section[data-level]:not([data-level="lab"])').forEach(sec => {
    const hit = sec.querySelector(ESCALATION_SELECTOR);
    if (hit) { sec.setAttribute("data-escalated", ""); surfaced.push(sec.id); }
    else sec.removeAttribute("data-escalated");
  });
  const note = $("vs-note"), view = document.body.dataset.view || "lab";
  if (note) note.textContent = surfaced.length
    ? `${surfaced.length} section${surfaced.length > 1 ? "s" : ""} surfaced in LAB — needs attention`
    : view === "lab" ? "the nation is quiet — nothing needs you"
    : view === "workbench" ? "projects · training · models · tools" : "credentials · runs · verified facts";
  return surfaced;
}

/* Renders are scattered across a dozen functions and several polling paths.
   Observing the DOM means escalation cannot be forgotten by a future render
   path - the check follows what is actually on screen, not what some code
   path remembered to announce. */
function watchForEscalation() {
  const main = document.querySelector("main");
  if (!main || typeof MutationObserver === "undefined") return;
  let pending = null;
  new MutationObserver(() => {
    clearTimeout(pending);
    pending = setTimeout(recomputeEscalation, 120);
  }).observe(main, { childList: true, subtree: true, attributes: true,
                     attributeFilter: ["class"] });
}

function initViewLevel() {
  document.querySelector(".viewswitch")?.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-view]");
    if (b) applyView(b.dataset.view);
  });

  /* A nav link pointing into a section this view hides must not dead-end.
     It switches the view and then goes there - the same instinct as
     "every dead button explains itself". */
  document.addEventListener("click", event => {
    const anchor = event.target.closest('a[href^="#"]');
    if (!anchor) return;
    const target = document.getElementById(anchor.getAttribute("href").slice(1));
    const view = anchor.dataset.needs || target?.closest('main > section[data-level]')?.dataset.level;
    if (view && document.body.dataset.view !== view) applyView(view);
  });
  document.querySelector(".viewswitch")?.addEventListener("keydown", event => {
    const tabs = [...document.querySelectorAll('.viewswitch button')], i = tabs.indexOf(document.activeElement);
    if (i < 0 || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length-1
      : (i + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    applyView(tabs[next].dataset.view); tabs[next].focus();
  });

  applyView(currentView());
  watchForEscalation();
  window.addEventListener("resize", () => { moveViewThumb(); moveModeThumb(); });
}

/* Init exactly once, whenever this script happens to run.
   Waiting only on DOMContentLoaded is a real trap: if the script is
   evaluated after that event has already fired but while readyState still
   reads "loading", the listener is registered for an event that will never
   come again and the board never initialises. Belt and braces, and the
   guard makes a double call harmless. */
let viewLevelReady = false;
function initViewLevelOnce() {
  if (viewLevelReady) return;
  viewLevelReady = true;
  initViewLevel();
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initViewLevelOnce);
}
setTimeout(initViewLevelOnce, 0);


/* ==================== v0.5 — THE FLEET ====================================

   ONE PRIMARY CARD PER PHYSICAL MACHINE.

   The same four computers used to appear as separate cards in the topology,
   in REINS OPERATIONS, in REINDEER and in the RPC grid - four fleet
   dashboards describing four machines, which is why the page felt larger
   than the lab actually is.

   NOTHING IS REIMPLEMENTED HERE. The per-node HTML builders that already
   existed - opsPanelHtml, rdCardHtml, rpcPanelHtml, engineeringBody - are
   mounted inside each machine's own tabs. This is a change of WHERE the
   evidence appears, not of what it says. The old grids still render into
   hidden source mounts under OPERATIONS, which is what these tabs read.

   FAILURES CANNOT HIDE IN A CLOSED TAB. Every tab's markup is scanned with
   the same ESCALATION_SELECTOR the view level uses, and any tab holding a
   WARN or BAD readout raises a chip on the card face naming that tab. You
   never have to open tabs at random to discover the lab is unhealthy. */

/* Each machine gets a portrait. X1 carries the orchestrator identity, so it
   does not need a second coordinator card elsewhere. */
const MACHINE_ART = {
  X1: "orchestrator", DESKTOP: "deer1", MSI: "deer2", MAC: "deer3",
};
const MACHINE_ART_FALLBACK = "deer4";

const MODE_ART = {
  AUTO_ROUTE: "mode-auto", X1_ONLY: "orchestrator", FAST_TECHNICAL: "mode-fast",
  CODING: "mode-coding", RESEARCH: "mode-research", QUALITY: "mode-quality",
  CRITIQUE: "mode-critique", FULL_COUNCIL: "group", SUPERBRAIN: "braindeer",
};

function artFor(map, key, fallback) {
  const slug = map[String(key || "").toUpperCase()] || fallback;
  return slug ? `art/${slug}-96.png` : "";
}

/* The machine's own slice of each subsystem, pulled from state already
   fetched. Absent is reported as absent - never as healthy. */
function machineEvidence(id) {
  const ops = (opsState && !opsState.error && (opsState.nodes || [])
    .find((x) => (x.node || x.id) === id)) || null;
  const rd = (typeof reindeerState !== "undefined" && reindeerState &&
    !reindeerState.error && (reindeerState.cards || [])
      .find((c) => c.node === id)) || null;
  const rpc = (rpcState && !rpcState.error && (rpcState.sidecars || [])
    .find((s) => (s.node || s.id) === id)) || null;
  return { ops, rd, rpc };
}

/* Phase 1B — read-only cached evidence detail (depth on demand).
   Opening this tab fetches /api/evidence/nodes/:id only. It never starts a
   probe, benchmark, model load/switch, evidence write, or placement action. */
const evidenceDetailCache = {};

function evidenceFactLine(label, fact) {
  if (!fact || typeof fact !== "object") {
    return `<div class="ev-row"><span class="ev-k">${esc(label)}</span>` +
      `<span class="ev-v muted">unknown</span></div>`;
  }
  const value = fact.value;
  const shown = value === null || value === undefined ? "unknown"
    : (typeof value === "boolean" ? (value ? "yes" : "no") : String(value));
  const meta = [fact.provenance, fact.freshness, fact.reason].filter(Boolean).join(" · ");
  return `<div class="ev-row"><span class="ev-k">${esc(label)}</span>` +
    `<span class="ev-v">${esc(shown)}` +
    (meta ? `<span class="ev-meta"> ${esc(meta)}</span>` : "") +
    `</span></div>`;
}

function formatBytes(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "unknown";
  if (v < 1024) return `${v} B`;
  if (v < 1048576) return `${(v / 1024).toFixed(1)} KiB`;
  if (v < 1073741824) return `${(v / 1048576).toFixed(1)} MiB`;
  return `${(v / 1073741824).toFixed(2)} GiB`;
}

function evidenceDetailHtml(nodeId, payload) {
  if (!payload) {
    return `<div class="placeholder">Evidence not loaded yet. Expand to read the cached projection.</div>`;
  }
  if (payload.error) {
    return `<div class="placeholder">Cached evidence unavailable: ${esc(payload.error)}</div>`;
  }
  const node = (payload.nodes || [])[0] || {};
  const live = node.liveness || {};
  const mem = node.memory || {};
  const perf = node.performance || [];
  const domains = (mem.domains || []).map((d) => {
    const total = d.total_bytes && d.total_bytes.value;
    const free = d.free_bytes && d.free_bytes.value;
    const used = d.used_bytes && d.used_bytes.value;
    return `<div class="ev-domain"><strong>${esc(d.kind || "?")}</strong> pool=${esc(d.physical_pool || "?")} ` +
      `total=${esc(formatBytes(total))} free=${esc(formatBytes(free))} used=${esc(formatBytes(used))}</div>`;
  }).join("") || `<div class="ev-domain muted">No measured memory domains</div>`;
  const records = perf.slice(0, 5).map((r) => {
    const id = r.identity || {};
    const gaps = (r.identity_gaps || []).join(", ") || "none";
    return `<div class="ev-rec">` +
      `<div><code>${esc(r.source_id || "")}</code> ${esc(r.outcome || "")} ` +
      `comparable=${r.comparable ? "yes" : "no"}</div>` +
      `<div class="ev-meta">alias=${esc(id.model_alias || "unknown")} runtime=${esc(id.runtime || "unknown")} ` +
      `build=${esc(id.runtime_build || "unknown")} accel=${esc(id.accelerator || "unknown")} ` +
      `sha=${esc(id.model_sha256 || "unknown")} topo=${esc(id.topology_fingerprint || "unknown")}</div>` +
      `<div class="ev-meta">gaps: ${esc(gaps)}; why not comparable: ${r.comparable ? "n/a" : esc(gaps)}</div>` +
      `</div>`;
  }).join("") || `<div class="placeholder">No retained performance evidence for this node.</div>`;
  return `<div class="ev-detail" data-evidence-node="${esc(nodeId)}">` +
    `<div class="ev-section"><h4>Control / engine</h4>` +
    evidenceFactLine("control reachability", live.control_plane) +
    evidenceFactLine("control probe state", live.control_probe_state) +
    evidenceFactLine("engine", live.engine) +
    evidenceFactLine("engine state", live.engine_state) +
    evidenceFactLine("probe failed", live.probe_failed) +
    evidenceFactLine("fresh observation", live.last_successful_observation) +
    evidenceFactLine("recent traffic", live.recent_traffic) +
    evidenceFactLine("active requests", live.active_requests) +
    `<div class="ev-meta">${esc(live.traffic_scope || "")}</div></div>` +
    `<div class="ev-section"><h4>Memory</h4>` +
    evidenceFactLine("topology", mem.topology) +
    evidenceFactLine("accelerator memory", mem.accelerator_memory) +
    domains +
    `<div class="ev-meta">${esc(mem.accounting_rule || "")}</div></div>` +
    `<div class="ev-section"><h4>Performance evidence</h4>${records}</div>` +
    `<div class="ev-meta">collection=${esc(payload.collection || "cached_only")} store=${esc(payload.store_status || "")}</div>` +
    `</div>`;
}

async function loadEvidenceDetail(nodeId, mount) {
  if (!mount) return;
  mount.innerHTML = `<div class="placeholder">Reading cached evidence…</div>`;
  try {
    const res = await fetch(`/api/evidence/nodes/${encodeURIComponent(nodeId)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    evidenceDetailCache[nodeId] = payload;
    mount.innerHTML = evidenceDetailHtml(nodeId, payload);
  } catch (err) {
    evidenceDetailCache[nodeId] = { error: String(err && err.message || err) };
    mount.innerHTML = evidenceDetailHtml(nodeId, evidenceDetailCache[nodeId]);
  }
}

const MACHINE_TABS = [
  { key: "engine", label: "ENGINE + REINS",
    build: (n, e) => e.ops ? opsPanelHtml(e.ops)
      : '<div class="placeholder">No REINS agent evidence for this machine yet.</div>' },
  { key: "reindeer", label: "REINDEER",
    build: (n, e) => e.rd ? rdCardHtml(e.rd)
      : '<div class="placeholder">No desired/observed state reported for this machine.</div>' },
  { key: "superbrain", label: "SUPERBRAIN",
    build: (n, e) => e.rpc ? rpcPanelHtml(e.rpc)
      : '<div class="placeholder">This machine reports no RPC sidecar. It is not currently part of a distributed model.</div>' },
  { key: "facts", label: "FACTS",
    build: (n) => engineeringBody(n),
    // engineeringBody leaves a REINS placeholder for an async fill. The
    // drawer has always done this; the card did not, so FACTS sat on
    // "REINS — loading…" forever.
    after: (n) => { if (n.reins) renderReinsPanel(n.id); } },
  { key: "evidence", label: "EVIDENCE",
    build: (n) => `<div class="ev-mount" data-ev-mount="${esc(n.id)}">` +
      evidenceDetailHtml(n.id, evidenceDetailCache[n.id] || null) + `</div>`,
    after: (n) => {
      const mount = document.querySelector(`[data-ev-mount="${CSS.escape(n.id)}"]`);
      // Depth on demand: fetch only when this tab is shown / refreshed.
      loadEvidenceDetail(n.id, mount);
    } },
];

/* Does this markup contain a readout that needs attention? Same vocabulary
   as the view-level escalation - one notion of severity, not a third. */
function tabNeedsAttention(html) {
  const probe = document.createElement("div");
  probe.innerHTML = html;
  return !!probe.querySelector(ESCALATION_SELECTOR);
}

function machineDetailHtml(n) {
  const e = machineEvidence(n.id);
  const { mood, reason } = Derive.deriveNodeMood(n, derCtx());
  const tone = n.state === "ONLINE" ? "ok"
    : n.state === "OFFLINE" ? "bad"
    : n.state === "DEGRADED" ? "warn" : "idle";
  const isCoord = n.role === "COORDINATOR" || n.id === "X1";

  const tabs = MACHINE_TABS.map((tab) => {
    let html;
    try { html = tab.build(n, e) || ""; }
    catch (err) { html = '<div class="placeholder">This panel could not be built: ' +
      esc(String(err && err.message || err)) + "</div>"; }
    return { ...tab, html, alert: tabNeedsAttention(html) };
  });

  const alerts = tabs.filter((x) => x.alert);
  const alertBar = alerts.length
    ? '<div class="mcard-alerts">' + alerts.map((a) =>
        `<button class="mchip warn" data-node="${esc(n.id)}" data-tab="${a.key}">` +
        `${esc(a.label)} needs attention</button>`).join("") + "</div>"
    : "";

  const rows = [
    ["ROLE", isCoord ? "COORDINATOR" : "WORKER"],
    ["REINS", e.ops ? esc(String(e.ops.reins_label || e.ops.state || "—")) : "—"],
    ["ENGINE", e.ops ? esc(String(e.ops.engine_label || e.ops.engine_state || "—")) : "—"],
    ["ADDRESS", esc(n.address || n.host || "—")],
  ].map(([k, v]) => `<div class="mrow"><span class="k">${k}</span><span class="v">${v}</span></div>`).join("");

  return `
  <article class="mcard" data-node="${esc(n.id)}" data-tone="${tone}">
    <header class="mcard-head">
      <img class="mcard-art" src="${artFor(MACHINE_ART, n.id, MACHINE_ART_FALLBACK)}"
           alt="" width="46" height="46" loading="lazy">
      <div class="mcard-id">
        <div class="mcard-name">${esc(n.id)}${isCoord ? '<span class="mcard-coord">ORCHESTRATOR</span>' : ""}</div>
        <div class="mcard-hw">${esc(n.hardware || n.description || "")}</div>
      </div>
      <span class="stamp-status ${tone}" title="${esc(reason)}">${esc(n.state || "UNKNOWN")}</span>
    </header>
    ${alertBar}
    <div class="mrows">${rows}</div>
    <nav class="mtabs" role="tablist">
      ${tabs.map((x, i) => `<button role="tab" data-node="${esc(n.id)}" data-tab="${x.key}"
        aria-selected="${i === 0 ? "true" : "false"}"
        class="${x.alert ? "has-alert" : ""}">${esc(x.label)}</button>`).join("")}
    </nav>
    <div class="mtab-body" id="mtab-${esc(n.id)}">${tabs[0] ? tabs[0].html : ""}</div>
  </article>`;
}

let openMachineTab = {};   // node id -> tab key, so a re-probe keeps your place

/* North Star P4: retain every existing tab renderer; mount depth only on demand. */
let machineDrawerNode = null;
let machineDrawerReturn = null;
let machineDrawerSignature = "";
let machineDrawerMountedKey = "";

function machineCardHtml(n) {
  const e = machineEvidence(n.id);
  const alerts = MACHINE_TABS.filter(tab => {
    try { return tabNeedsAttention(tab.build(n, e) || ""); } catch (_) { return true; }
  });
  const tone = n.state === "ONLINE" ? "ok" : n.state === "OFFLINE" ? "bad"
    : n.state === "DEGRADED" ? "warn" : "idle";
  return `<article class="node-card" data-node="${esc(n.id)}" data-tone="${tone}">
    <img class="node-art" src="${artFor(MACHINE_ART, n.id, MACHINE_ART_FALLBACK)}" alt="" width="40" height="40">
    <div class="node-identity"><b>${esc(n.id)}</b> <span class="node-role">${n.role === "COORDINATOR" ? "ORCH" : "WORKER"}</span>
      <div class="node-hardware" title="${esc([n.hardware || n.description, n.address || n.host].filter(Boolean).join(" · "))}">${esc([n.hardware || n.description, n.address || n.host].filter(Boolean).join(" · "))}</div>
    </div>
    <span class="stamp-status ${tone}">${esc(n.state || "UNKNOWN")}</span>
    <button class="btn ghost node-details" data-node="${esc(n.id)}" aria-haspopup="dialog" aria-controls="machine-drawer" aria-label="Details for ${esc(n.id)}">⚙ DETAILS</button>
    ${alerts.length ? '<div class="node-alerts">' + alerts.map(a => `<button class="mchip warn" data-node="${esc(n.id)}" data-tab="${a.key}">! ${esc(a.label)} needs attention</button>`).join("") + '</div>' : ""}
  </article>`;
}

function renderFleet() {
  const host = $("fleet");
  if (!host) return;
  const focused = document.activeElement?.closest(".node-card")?.dataset.node;
  const order = { X1: 0, DESKTOP: 1, MSI: 2, MAC: 3 };
  host.innerHTML = nodesCache.length ? [...nodesCache].sort((a,b) => (a.role === "COORDINATOR" ? -1 : order[a.id] ?? 9) - (b.role === "COORDINATOR" ? -1 : order[b.id] ?? 9))
    .map(machineCardHtml).join("") : '<div class="placeholder">Probing the lab…</div>';
  host.querySelectorAll(".node-details, .mchip").forEach(b =>
    b.addEventListener("click", () => openMachineDrawer(b.dataset.node, b.dataset.tab)));
  if (focused) host.querySelector(`[data-node="${CSS.escape(focused)}"] .node-details`)?.focus({preventScroll:true});
  if (machineDrawerNode) renderMachineDrawer();
  requestAnimationFrame(renderOrchestrationField);
}

function openMachineDrawer(nodeId, tabKey) {
  if (!nodesCache.some(n => n.id === nodeId)) return;
  const drawer = $("machine-drawer");
  if (!drawer.open) machineDrawerReturn = document.activeElement;
  machineDrawerNode = nodeId;
  openMachineTab[nodeId] = tabKey || openMachineTab[nodeId] || MACHINE_TABS[0].key;
  machineDrawerSignature = "";
  machineDrawerMountedKey = "";
  renderMachineDrawer();
  if (!drawer.open) drawer.showModal();
  $("machine-drawer-close").focus();
  if (!drawer.dataset.bound) {
    drawer.dataset.bound = "true";
    $("machine-drawer-close").addEventListener("click", () => drawer.close());
    drawer.addEventListener("close", () => {
      const id = machineDrawerNode; machineDrawerNode = null; machineDrawerSignature = "";
      const back = machineDrawerReturn?.isConnected ? machineDrawerReturn
        : document.querySelector(`.node-card[data-node="${CSS.escape(id || "")}"] .node-details`);
      back?.focus({preventScroll:true}); machineDrawerReturn = null;
    });
    drawer.addEventListener("keydown", event => {
      if (event.key === "Tab") {
        const stops = [...drawer.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex="0"]')]
          .filter(e => e.tabIndex >= 0 && e.getClientRects().length);
        const first = stops[0], last = stops[stops.length-1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        return;
      }
      const tabs = [...drawer.querySelectorAll('.mtabs [role="tab"]')];
      const i = tabs.indexOf(document.activeElement);
      if (i < 0 || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length-1
        : (i + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      showMachineTab(machineDrawerNode, tabs[next].dataset.tab);
      drawer.querySelectorAll('.mtabs [role="tab"]')[next].focus();
    });
  }
}

function renderMachineDrawer() {
  const n = nodesCache.find(n => n.id === machineDrawerNode);
  if (!n) { $("machine-drawer").close(); return; }
  const key = openMachineTab[n.id] || MACHINE_TABS[0].key;
  const html = machineDetailHtml(n);
  const signature = key + html;
  if (signature === machineDrawerSignature) return;
  machineDrawerSignature = signature;
  const host = $("machine-drawer-body"), active = document.activeElement;
  const activeKey = active?.id || JSON.stringify(Object.entries(active?.dataset || {}).filter(([k]) => k !== "bound"));
  const restore = host.contains(active), scroll = host.scrollTop;
  $("machine-drawer-title").textContent = `${n.id} — MACHINE DETAILS`;
  host.innerHTML = html;
  host.querySelectorAll(".mtabs button, .mchip").forEach(b =>
    b.addEventListener("click", () => showMachineTab(b.dataset.node, b.dataset.tab)));
  const mountedKey = n.id + "/" + key;
  paintMachineTab(n, key, machineDrawerMountedKey !== mountedKey);
  machineDrawerMountedKey = mountedKey;
  if (restore) [...host.querySelectorAll("button,input,select,a")].find(e =>
    (e.id || JSON.stringify(Object.entries(e.dataset).filter(([k]) => k !== "bound"))) === activeKey)?.focus({preventScroll:true});
  host.scrollTop = scroll;
}

function paintMachineTab(n, key, readDepth) {
  const tab = MACHINE_TABS.find(t => t.key === key) || MACHINE_TABS[0];
  const body = $(`mtab-${n.id}`);
  if (!body) return;
  try { body.innerHTML = tab.build(n, machineEvidence(n.id)) || ""; }
  catch (_) { body.innerHTML = '<div class="placeholder">This panel could not be built.</div>'; }
  body.setAttribute("role", "tabpanel");
  $("machine-drawer-body").querySelectorAll(".mtabs button").forEach(b => {
    const selected = b.dataset.tab === tab.key;
    b.setAttribute("aria-selected", String(selected)); b.tabIndex = selected ? 0 : -1;
    b.id = `machine-tab-${n.id}-${b.dataset.tab}`; b.setAttribute("aria-controls", body.id);
  });
  body.setAttribute("aria-labelledby", `machine-tab-${n.id}-${tab.key}`);
  bindMountedControls($("machine-drawer-body"));
  try { if (readDepth) tab.after?.(n); } catch (_) { /* unavailable depth must not blank the drawer */ }
}

function showMachineTab(nodeId, tabKey) {
  if (machineDrawerNode !== nodeId || !$("machine-drawer").open) { openMachineDrawer(nodeId, tabKey); return; }
  if (!MACHINE_TABS.some(t => t.key === tabKey)) return;
  openMachineTab[nodeId] = tabKey; machineDrawerSignature = ""; machineDrawerMountedKey = ""; renderMachineDrawer();
}

/* The mounted markup carries the same action buttons the original grids did.
   Their listeners were attached by the grid renderers, so mounting the HTML
   somewhere else means re-binding - otherwise the controls would look live
   and do nothing, which is the one thing this project refuses to ship. */
function bindMountedControls(root) {
  root.querySelectorAll("button[data-ops-action]").forEach((b) => {
    if (b.dataset.bound) return; b.dataset.bound = "1";
    b.addEventListener("click", () => opsAction(b));
  });
  root.querySelectorAll("button[data-rpc-action]").forEach((b) => {
    if (b.dataset.bound) return; b.dataset.bound = "1";
    b.addEventListener("click", () => rpcAction(b));
  });
}

/* ==================== v0.5 — COMPACT STATUS STRIP ======================== */

function renderStatusStrip() {
  renderOrchestrationField();
  $("ann-active").textContent = String(activeOperationCount());
  const state = !apiOk ? "ERROR"
    : activeJob ? (activeJob.stream_status === "STREAMING" ? "STREAMING" : "THINKING")
    : superbrainRequestActive() ? "THINKING"
    : "IDLE";
  const el = $("ss-state");
  if (el) {
    el.textContent = state;
    el.className = "ss-state " + (state === "ERROR" ? "bad"
      : state === "IDLE" ? "idle" : "live");
  }

  const mode = modes.find((m) => m.id === selectedMode);
  const label = mode ? mode.label : selectedMode;
  const art = $("ss-mode-art");
  if (art) {
    const src = artFor(MODE_ART, selectedMode, "");
    if (src) { art.src = src; art.classList.remove("hidden"); }
    else art.classList.add("hidden");
  }
  const liveMode = activeJob?.mode || (superbrainRequestActive() ? "SUPERBRAIN" : selectedMode);
  const liveLabel = modes.find(m => m.id === liveMode)?.label || liveMode;
  const m = $("ss-mode"); if (m) m.textContent = String(liveLabel || "—").toUpperCase();

  /* The one large portrait on the page. It is bound to the SELECTED mode,
     so it is identity rather than decoration - when the segment changes,
     this changes with it. */
  const idArt = $("mode-identity-art");
  if (idArt) {
    const slug = MODE_ART[String(selectedMode || "").toUpperCase()];
    if (slug) { idArt.src = `art/${slug}-192.png`; idArt.classList.remove("hidden"); }
    else idArt.classList.add("hidden");
  }
  const idName = $("mode-identity-name");
  if (idName) idName.textContent = String(label || "—").toUpperCase();
  const idDesc = $("mode-identity-desc");
  if (idDesc) {
    idDesc.textContent = mode ? (mode.description || "") : "";
    // A mode that is not wired says so here too, not only in the segment.
    if (mode && mode.wired === false) idDesc.textContent = "NOT WIRED — " + idDesc.textContent;
  }

  const job = $("ss-job");
  if (job) {
    if (activeJob) {
      const latest = (activeJob.stages || []).slice(-1)[0];
      job.textContent = latest ? String(latest.stage) : "running";
    } else if (superbrainRequestActive()) {
      job.textContent = "Fabric request in progress";
    } else {
      const last = statusExtra && statusExtra.latest_run;
      job.textContent = last
        ? `last run ${last.id}${last.elapsed_s != null ? ` · ${last.elapsed_s}s` : ""}`
        : "no active operation — the nation is quiet";
    }
  }
  const elapsedJob = activeJob || (superbrainRequestActive() ? superbrainJob : null);
  const el2 = $("ss-elapsed");
  if (el2) el2.textContent = elapsedJob && elapsedJob.elapsed_s != null
    ? `${elapsedJob.elapsed_s}s` : "";
}

/* ---------------- MODEL LAB pane (final push §3A) ----------------------
   Calm by default: packs, recent runs, and the acquisition list. Depth on
   demand: a run's per-target raw dimensions. Nothing here mutates routing;
   all vocabulary derives in derive.js. */

let mlPacks = [];
let mlRuns = [];
let mlAcqs = [];

async function loadModelLab() {
  try { mlPacks = (await api("/api/model-lab/packs")).packs || []; }
  catch { mlPacks = null; }
  try { mlRuns = (await api("/api/model-lab/runs")).runs || []; } catch { mlRuns = []; }
  try { mlAcqs = (await api("/api/model-lab/acquisitions")).acquisitions || []; }
  catch { mlAcqs = []; }
  renderModelLab();
}

function renderModelLab() {
  const summary = $("ml-summary");
  if (summary) {
    if (mlPacks === null) {
      summary.innerHTML = '<div class="placeholder">Model Lab API unavailable.</div>';
    } else {
      summary.innerHTML = `
        <div class="tr-strip">
          <span class="tr-counts">${mlPacks.length} pack(s) · ${mlRuns.length} run(s) · ${mlAcqs.length} acquisition(s)</span>
          <button class="btn ghost" id="btn-ml-install">INSTALL DEFAULT PACKS</button>
          <span class="tr-note">benchmark evidence only — routing is never changed here</span>
        </div>`;
      const btn = $("btn-ml-install");
      if (btn) btn.addEventListener("click", async () => {
        try { await api("/api/model-lab/packs/install", { method: "POST" }); }
        catch (e) { /* surfaced on reload */ }
        loadModelLab();
      });
    }
  }
  const body = $("ml-body");
  if (!body) return;
  if (!mlPacks) { body.innerHTML = ""; return; }
  body.innerHTML = `
    <div class="tr-block">
      <div class="tr-head">BENCHMARK PACKS <span class="tr-note">objective checks + raw perf dimensions per prompt</span></div>
      ${mlPacks.map((p) => `
        <div class="tr-row">
          <span class="tr-id">${esc(p.id)}</span>
          <span class="tr-meta">${esc(p.dimension || "")} · ${p.prompts} prompt(s)</span>
        </div>`).join("") || '<div class="placeholder">No packs — install the defaults.</div>'}
    </div>
    <div class="tr-block">
      <div class="tr-head">RECENT RUNS <span class="tr-note">identity pinned to every number; no fused score</span></div>
      ${mlRuns.map((r) => `
        <div class="tr-row">
          <span class="tr-id">${esc(r.id)}</span>
          <span class="tr-meta">${esc(r.pack)} · ${esc(r.dimension || "")} · ${esc((r.targets || []).join(", "))}</span>
          <span class="tr-preview">${esc((r.at || "").slice(0, 19))}</span>
        </div>`).join("") || '<div class="placeholder">No runs yet — run a pack against live workers via the API or acceptance script.</div>'}
    </div>
    <div class="tr-block">
      <div class="tr-head">ACQUISITIONS <span class="tr-note">downloaded ≠ selectable — auditions only</span></div>
      ${mlAcqs.map((a) => {
        const d = Derive.deriveAcquisitionState(a);
        return `
          <div class="tr-row">
            <span class="tr-id">${esc(a.repo || a.id)}</span>
            <span class="sb-lib-stamp ${esc(d.tone)}">${esc(d.label)}</span>
            <span class="tr-meta">${esc(d.note)}</span>
          </div>`;
      }).join("") || '<div class="placeholder">No model acquisitions recorded.</div>'}
    </div>`;
}

// ---------------- MCP / Tool runtime (read-only, calm by default) ----------
let mcpState = undefined;

async function loadMcp() {
  try { mcpState = await api("/api/mcp"); }
  catch { mcpState = null; }
  try { mcpModelTools = mcpState ? await api("/api/mcp/model-tools") : null; }
  catch { mcpModelTools = null; }
  renderMcp();
  if (typeof updateAskHint === "function" && $("ask-mode-hint")) updateAskHint();
}
let mcpModelTools = null;

function renderMcp() {
  const summary = $("mcp-summary");
  if (summary) {
    if (mcpState === null) {
      summary.innerHTML = '<div class="placeholder">Tool runtime API unavailable.</div>';
    } else if (mcpState) {
      const s = Derive.deriveMcpSummary(mcpState);
      const scopeChips = s.knownScopes.map((sc) =>
        `<span class="sb-lib-status ${s.scopes.includes(sc) ? "ok" : "idle"}">${esc(sc)}</span>`).join(" ");
      const rootBits = s.roots.length
        ? s.roots.map((r) => esc(r)).join(" · ")
        : "none approved";
      // Calm level: runtime state, provider counts, one health indicator, and
      // whether a write-capable tool exists at all. Depth stays behind the
      // PROVIDERS, TOOLS & ACTIVITY disclosure below.
      const writeNote = s.writeToolCount
        ? `<span class="sb-lib-status warn">${esc(String(s.writeToolCount))} WRITE TOOL${s.writeToolCount > 1 ? "S" : ""}</span>`
        : `<span class="sb-lib-status idle">no write tools</span>`;
      const busyRuntime = mcpBusy === "runtime";
      const busyOff = mcpBusy === "off";
      summary.innerHTML = `
        ${mcpState.administration?.allowed === false ? `<div class="tr-strip"><span class="tr-note">${esc(mcpState.administration.detail)}</span></div>` : ""}
        ${mcpLastRefusal ? `<div class="tr-strip"><span class="sb-lib-status bad">REFUSED</span><span class="tr-note">${esc(mcpLastRefusal)}</span></div>` : ""}
        <div class="tr-strip">
          <span class="sb-lib-stamp ${esc(s.master.tone)}">${esc(s.master.label)}</span>
          <span class="sb-lib-status ${esc(s.health.tone)}" title="${esc(s.health.detail || "")}">${esc(s.health.label)}</span>
          <span class="tr-counts">${esc(s.providerLine)} · ${esc(s.line)}</span>
          ${writeNote}
          <button class="btn ghost mcp-runtime" data-enabled="${s.master.label === "ENABLED" ? "0" : "1"}" ${mcpBusy ? "disabled" : ""} style="margin-left:auto">${busyRuntime ? "…" : (s.master.label === "ENABLED" ? "DISABLE RUNTIME" : "ENABLE RUNTIME")}</button>
          <button class="btn ghost ops-act danger mcp-off" ${mcpBusy ? "disabled" : ""}>${busyOff ? "…" : "MCP OFF"}</button>
        </div>
        <div class="tr-strip">
          <span class="tr-note">providers: ${esc(s.providers.join(", ") || "none")}</span>
          ${s.health.detail ? `<span class="tr-note" style="margin-left:10px">${esc(s.health.detail)}</span>` : ""}
        </div>
        <div class="tr-strip">
          <span class="tr-note">scopes:</span> ${scopeChips}
          <span class="tr-note" style="margin-left:10px">approved roots: ${rootBits}</span>
        </div>`;
    }
  }
  const body = $("mcp-body");
  if (!body) return;
  if (!mcpState) { body.innerHTML = ""; return; }
  const allTools = mcpState.tools || [];
  const providers = (mcpState.providers || []).map((p) => {
    const d = Derive.deriveMcpProviderRow(p, allTools);
    const busy = mcpDiscovering === d.id;
    const action = d.type === "mcp"
      ? `<button class="btn ghost mcp-discover" data-provider="${esc(d.id)}" ${d.canDiscover && !busy ? "" : "disabled"}>${busy ? "DISCOVERING…" : "DISCOVER"}</button>`
      : "";
    // Per-scope GRANT / REVOKE. WRITE is rendered in the warn tone and carries
    // its verb in the label, so it cannot be mistaken for a read grant at a
    // glance; granting it is separately confirmed in setMcpScope().
    const scopeBits = d.scopes.map((s) => {
      const isWrite = s.access.verb === "write";
      const busy = mcpBusy === `scope:${d.id}:${s.scope}`;
      return `<span class="mcp-scope-chip">` +
        `<span class="sb-lib-status ${s.granted ? (isWrite ? "warn" : "ok") : "idle"}" title="${esc(s.access.label)} · ${s.tools} tool(s)">` +
        `${isWrite ? "WRITE " : "READ "}${esc(s.scope)} · ${s.granted ? "GRANTED" : "NOT GRANTED"}</span>` +
        `<button class="btn ghost ${isWrite && !s.granted ? "ops-act danger" : ""} mcp-scope" ` +
        `data-provider="${esc(d.id)}" data-scope="${esc(s.scope)}" ` +
        `data-granted="${s.granted ? "0" : "1"}" data-write="${isWrite ? "1" : "0"}" ` +
        `${mcpBusy ? "disabled" : ""}>${busy ? "…" : (s.granted ? "REVOKE" : "GRANT")}</button></span>`;
    }).join(" ");
    const busyProv = mcpBusy === `provider:${d.id}`;
    const enableBtn = d.type === "mcp"
      ? `<button class="btn ghost mcp-provider" data-provider="${esc(d.id)}" data-enabled="${d.enabled ? "0" : "1"}" ${mcpBusy ? "disabled" : ""}>${busyProv ? "…" : (d.enabled ? "DISABLE" : "ENABLE")}</button>`
      : "";
    const detail = d.type === "mcp" ? `
      <div class="tr-row tr-sub">
        <span class="tr-note">scopes:</span> ${scopeBits || '<span class="tr-note">none declared</span>'}
      </div>
      <div class="tr-row tr-sub">
        <span class="tr-note">last discovery: ${esc(d.lastDiscovery ? d.lastDiscovery.slice(0, 19) : "never")}</span>
        ${d.protocolVersion ? `<span class="tr-note" style="margin-left:10px">protocol: ${esc(d.protocolVersion)}</span>` : ""}
      </div>` : "";
    return `
      <div class="tr-row">
        <span class="tr-id">${esc(d.id)}</span>
        <span class="sb-lib-stamp ${esc(d.badge.tone)}">${esc(d.badge.label)}</span>
        <span class="sb-lib-status idle">${esc(d.type)}${d.transport ? " · " + esc(d.transport) : ""}</span>
        <span class="tr-meta">${esc(d.identity || d.counts)}${d.identity ? " · " + esc(d.counts) : ""}${d.why ? " — " + esc(d.why) : ""}</span>
        ${enableBtn}
        ${action}
      </div>${detail}`;
  }).join("");
  const modelAllowedIds = new Set(
    ((mcpModelTools && mcpModelTools.policy || mcpState.model_tools || {}).allowed_tools) || []);
  const tools = allTools.map((t) => {
    const d = Derive.deriveMcpToolRow(t);
    // Model access. A read-scoped MCP tool gets a control; a write-scoped one
    // gets a statement and NO control, because no configuration may give a
    // model a mutating tool - the model seam refuses the verb structurally.
    let modelBit = "";
    if (d.providerType === "mcp") {
      if (d.access.verb === "write") {
        modelBit = `<span class="sb-lib-status idle" title="model_tools.offered_tools() refuses the write verb; this is not configurable">MODEL ACCESS: BLOCKED BY POLICY</span>`;
      } else {
        const on = modelAllowedIds.has(d.id);
        const busy = mcpBusy === `model-tool:${d.id}`;
        modelBit =
          `<span class="sb-lib-status ${on ? "ok" : "idle"}">USE WITH MODEL: ${on ? "ON" : "OFF"}</span>` +
          `<button class="btn ghost mcp-model-tool" data-tool="${esc(d.id)}" data-allowed="${on ? "0" : "1"}" ${mcpBusy ? "disabled" : ""}>${busy ? "…" : (on ? "TURN OFF" : "TURN ON")}</button>`;
      }
    }
    // Depth on demand: the real argument contract, from the tool's own schema.
    const params = d.params.length
      ? d.params.map((p) =>
          `<div class="tr-row tr-sub"><span class="tr-id">${esc(p.name)}</span>` +
          `<span class="sb-lib-status idle">${esc(p.type)}${p.required ? " · required" : ""}</span>` +
          `<span class="tr-meta">${esc(p.help || "")}</span></div>`).join("")
      : '<div class="tr-row tr-sub"><span class="tr-note">no parameters</span></div>';
    return `
      <div class="tr-row">
        <span class="tr-id">${esc(d.id)}</span>
        <span class="sb-lib-stamp ${esc(d.badge.tone)}">${esc(d.badge.label)}</span>
        <span class="sb-lib-status ${esc(d.access.tone)}" title="access verb from the granted scope">${esc(d.access.label)}</span>
        <span class="sb-lib-status ${esc(d.scopeBadge.tone)}">${esc(d.scopeBadge.label)}</span>
        <span class="tr-meta">${esc(d.providerType)}:${esc(d.provider)}${d.remoteTool ? " · remote " + esc(d.remoteTool) : ""} · ${esc(d.summary || "")}${d.why ? " — " + esc(d.why) : ""}</span>
        ${modelBit}
      </div>
      <details class="tr-sub-block"><summary>ARGUMENTS</summary>${params}</details>`;
  }).join("") || '<div class="placeholder">No tools registered.</div>';
  const acts = (mcpState.recent_activity || []).map((a) => {
    const d = Derive.deriveMcpActivityRow(a);
    const via = d.providerType === "mcp"
      ? ` · via ${esc(d.provider)}${d.server ? " (" + esc(d.server) + ")" : ""}` : "";
    return `
      <div class="tr-row">
        <span class="rd-state ${esc(d.status.tone)}">${esc(d.status.label)}</span>
        <span class="tr-id">${esc(d.tool || "")}</span>
        <span class="tr-meta">${esc(d.requester)}${via}${d.code ? " · " + esc(d.code) : ""}${d.metaBits ? " · " + esc(d.metaBits) : ""}${d.truncated ? " · truncated" : ""}${d.latency ? " · " + esc(d.latency) : ""}</span>
        <span class="tr-preview">${esc((d.at || "").slice(0, 19))}</span>
      </div>`;
  }).join("") || '<div class="placeholder">No tool activity yet.</div>';
  const mtp = (mcpModelTools && mcpModelTools.policy) || (mcpState.model_tools || {});
  const offered = (mcpModelTools && mcpModelTools.offered_tools) || [];
  const traces = (mcpModelTools && mcpModelTools.recent_traces) || [];
  const busyMt = mcpBusy === "model-tools";
  const modelToolsRow = `
      <div class="tr-row">
        <span class="tr-id">model-facing tool loop</span>
        <span class="sb-lib-stamp ${mtp.enabled ? "ok" : "idle"}">${mtp.enabled ? "ENABLED" : "DISABLED"}</span>
        <button class="btn ghost mcp-model-tools-toggle" data-enabled="${mtp.enabled ? "0" : "1"}" ${mcpBusy ? "disabled" : ""}>${busyMt ? "…" : (mtp.enabled ? "DISABLE" : "ENABLE")}</button>
        <span class="tr-meta">${mtp.enabled
          ? `${offered.length} tool(s) offered: ${esc(offered.map((t) => t.id).join(", ") || "none currently callable")}`
          : "models get no tools — mcp-config.json model_tools.enabled=false"}</span>
      </div>` + traces.slice(0, 5).map((t) => `
      <div class="tr-row">
        <span class="rd-state ${t.decisions && t.decisions.every((d) => d === "ok") ? "ok" : t.decisions && t.decisions.length ? "warn" : "idle"}">${esc(String(t.calls_made ?? 0))} CALL(S)</span>
        <span class="tr-id">${esc(t.request_id || "")}</span>
        <span class="tr-meta">model:${esc(t.model_id || "?")} · ${esc((t.tools || []).join(", ") || "no tool requested")} · stop=${esc(t.stopped_reason || "?")}</span>
        <span class="tr-preview">${esc((t.at || "").slice(0, 19))}</span>
      </div>`).join("");
  // The budget comes from the API; never assume a number the runtime may have
  // changed. Absent policy simply omits the note.
  const maxCalls = (mcpModelTools && mcpModelTools.policy || {}).max_calls;
  const maxCallsNote = (maxCalls == null) ? "" : ` · max ${esc(String(maxCalls))} calls`;
  // Generic, derived from the tool list: if a write-capable tool exists, say so
  // HERE too, so nobody reads "a write tool exists" as "the model may use it".
  const summaryForWrite = Derive.deriveMcpSummary(mcpState);
  const writeWithheldNote = summaryForWrite.writeToolCount
    ? `<div class="tr-row"><span class="tr-note">${esc(String(summaryForWrite.writeToolCount))} write-scoped tool(s) exist in the runtime and are never offered to a model — the model seam refuses the verb structurally.</span></div>`
    : "";
  const sdk = mcpState.mcp_sdk || {};
  const sdkNote = sdk.available
    ? `mcp sdk ${esc(sdk.version || "")} · stdio only · discovery is an explicit action`
    : `mcp sdk not installed (${esc(sdk.requirement || "mcp")}) — MCP providers dormant`;
  body.innerHTML = `
    <div class="tr-block">
      <div class="tr-head">PROVIDERS <span class="tr-note">${sdkNote}</span></div>
      ${providers || '<div class="placeholder">No providers.</div>'}
    </div>
    <div class="tr-block">
      <div class="tr-head">TOOLS <span class="tr-note">scope + approved root / provider allowlist required · operator-driven · READ and WRITE are distinguished per tool; the runtime has no invocation control here</span></div>
      ${tools}
    </div>
    <div class="tr-block">
      <div class="tr-head">MODEL TOOLS <span class="tr-note">READ-ONLY · coordinator-only path${maxCallsNote} · requester kind=model · every call through the same gates</span></div>
      ${writeWithheldNote}
      ${modelToolsRow}
    </div>
    <div class="tr-block">
      <div class="tr-head">RECENT ACTIVITY <span class="tr-note">every invocation recorded with provenance; success and refusal</span></div>
      ${acts}
    </div>`;
  body.querySelectorAll(".mcp-discover").forEach((b) =>
    b.addEventListener("click", () => discoverMcpProvider(b.dataset.provider)));
  body.querySelectorAll(".mcp-provider").forEach((b) =>
    b.addEventListener("click", () => setMcpProvider(b.dataset.provider, b.dataset.enabled === "1")));
  body.querySelectorAll(".mcp-scope").forEach((b) =>
    b.addEventListener("click", () => setMcpScope(
      b.dataset.provider, b.dataset.scope, b.dataset.granted === "1", b.dataset.write === "1")));
  body.querySelectorAll(".mcp-model-tool").forEach((b) =>
    b.addEventListener("click", () => setMcpModelTool(b.dataset.tool, b.dataset.allowed === "1")));
  body.querySelectorAll(".mcp-model-tools-toggle").forEach((b) =>
    b.addEventListener("click", () => setMcpModelTools(b.dataset.enabled === "1")));
  if (summary) {
    summary.querySelectorAll(".mcp-runtime").forEach((b) =>
      b.addEventListener("click", () => setMcpRuntime(b.dataset.enabled === "1")));
    summary.querySelectorAll(".mcp-off").forEach((b) =>
      b.addEventListener("click", () => mcpOff()));
  }
}

let mcpDiscovering = null;

async function discoverMcpProvider(providerId) {
  if (!providerId || mcpDiscovering) return;
  mcpDiscovering = providerId;
  mcpLastRefusal = null;
  renderMcp();
  try {
    const out = await api(`/api/mcp/providers/${encodeURIComponent(providerId)}/discover`, { method: "POST" });
    if (out && out.ok === false) mcpLastRefusal = out.detail || out.code;
  } catch (e) {
    /* the refusal/failure is recorded by the API and painted on reload */
  } finally {
    mcpDiscovering = null;
    await loadMcp();
  }
}

// ---- MCP operations (Phase 5C) --------------------------------------------
// Narrow policy actions. Each POSTs one operation and then RE-READS state from
// the server: the panel never assumes its own POST succeeded, because a
// refusal comes back 200/ok=false and the honest answer is whatever the next
// GET says.
let mcpBusy = null;
let mcpLastRefusal = null;

async function mcpOperation(busyKey, path, body) {
  if (mcpBusy) return;
  mcpBusy = busyKey;
  mcpLastRefusal = null;
  renderMcp();
  try {
    const out = await api(path, {
      method: "POST",
      ...(body ? { headers: { "Content-Type": "application/json" },
                   body: JSON.stringify(body) } : {}),
    });
    if (out && out.ok === false) {
      mcpLastRefusal = `${out.operation || ""} refused: ${out.code || "?"}${out.detail ? " — " + out.detail : ""}`;
    }
  } catch (e) {
    mcpLastRefusal = "the operation could not be sent; state below is a fresh read";
  } finally {
    mcpBusy = null;
    await loadMcp();          // authoritative: never trust the POST's own word
  }
}

const setMcpRuntime = (enabled) =>
  mcpOperation("runtime", "/api/mcp/runtime", { enabled });

const setMcpProvider = (id, enabled) =>
  mcpOperation(`provider:${id}`,
    `/api/mcp/providers/${encodeURIComponent(id)}/enabled`, { enabled });

const setMcpModelTools = (enabled) =>
  mcpOperation("model-tools", "/api/mcp/model-tools/enabled", { enabled });

const setMcpModelTool = (toolId, allowed) =>
  mcpOperation(`model-tool:${toolId}`, "/api/mcp/model-tools/tools",
    { tool_id: toolId, allowed });

function setMcpScope(providerId, scope, granted, isWrite) {
  // WRITE is never granted as part of a convenience action and never implied
  // by READ. It is an independent, explicitly confirmed decision - using the
  // confirm() affordance this app already uses for consequential actions
  // rather than inventing a modal for one control.
  if (granted && isWrite &&
      !confirm(`Grant WRITE authority?\n\n${scope}\n\n` +
               "This lets an OPERATOR invoke mutating tools on this provider.\n" +
               "It does NOT grant a model anything: write-scoped tools are " +
               "never offered to a model, whatever is configured.")) return;
  return mcpOperation(`scope:${providerId}:${scope}`,
    `/api/mcp/providers/${encodeURIComponent(providerId)}/scopes`,
    { scope, granted });
}

function mcpOff() {
  if (!confirm("MCP OFF\n\n" +
               "Disables the tool runtime and the model-facing tool loop.\n\n" +
               "Providers, granted scopes, tool allowlists and discovery " +
               "evidence are all PRESERVED - this closes the door, it does not " +
               "dismantle the room.")) return;
  return mcpOperation("off", "/api/mcp/off", null);
}

/* North Star P5: static meaning first. The SVG is an alternate reading of
   field-status; it never performs an API request or changes accepted state. */
let fieldLatestJob = null;
let fieldReady = false;
let fieldMotionEnabled = true;
let fieldMotionPrevious = null;
let fieldMotionMedia = null;
const fieldAnimations = new Set();
let fieldCircuitKey = "";
let fieldCircuitTimer = null;
function initOrchestrationField() {
  if (fieldReady || !$("orchestration-field")) return;
  fieldReady = true;
  fieldMotionMedia = window.matchMedia("(prefers-reduced-motion: reduce)");
  try { fieldMotionEnabled = localStorage.getItem("cc.field.motion") !== "off"; } catch (_) { /* local preference only */ }
  $("field-motion")?.addEventListener("click", () => {
    fieldMotionEnabled = !fieldMotionEnabled;
    try { localStorage.setItem("cc.field.motion", fieldMotionEnabled ? "on" : "off"); } catch (_) { /* optional */ }
    cancelFieldMotion(); renderOrchestrationField();
  });
  fieldMotionMedia.addEventListener?.("change", () => { cancelFieldMotion(); renderOrchestrationField(); });
  document.addEventListener("visibilitychange", () => { cancelFieldMotion(); renderOrchestrationField(); });
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => requestAnimationFrame(renderOrchestrationField));
    observer.observe($("orchestration-field"));
  }
  renderOrchestrationField();
}
function currentField() {
  return NorthStar.deriveField({nodes:nodesCache,job:activeJob || fieldLatestJob,
    sb:null,sbJob:superbrainJob,rpc:rpcState,apiOk});
}
function renderOrchestrationField() {
  const svg = $("topo-lines"), status = $("field-status");
  if (!svg || !status || typeof NorthStar === "undefined") return;
  const field = currentField();
  if (status.textContent !== field.text) status.textContent = field.text;
  svg.setAttribute("aria-label", field.text);
  const gutter = $("topo").getBoundingClientRect();
  const width = gutter.width || 92, height = gutter.height || 420;
  const cards = [...document.querySelectorAll("#fleet .node-card")];
  const ports = cards.map((card,i) => {
    const id=card.dataset.node, rect=card.getBoundingClientRect();
    const yes=field.participants.includes(id);
    card.toggleAttribute("data-participating",yes);
    let mark=card.querySelector('.node-participation');
    if(!mark){mark=document.createElement('span');mark.className='node-participation';card.querySelector('.node-identity').append(mark);}
    mark.textContent=yes?(field.kind==='circuit'?field.annotations[id]:'IN REQUEST'+(field.flow.includes(id)?' · WORKING':' · ANSWERED')):'';
    return {id,y:rect.height?rect.y+rect.height/2-gutter.y:100+i*78,yes,down:field.faults.includes(id)};
  });
  if (!ports.length) { svg.innerHTML=""; return; }
  const origin=field.kind==='circuit'?$("sb-console-host"):$("ask-section").querySelector('.ask-console');
  const prompt=(origin||$("ask-section")).getBoundingClientRect();
  const tap=Math.max(24,Math.min(height-24,(prompt.height?prompt.y+Math.min(prompt.height/2,180)-gutter.y:120)));
  const x=width-8,spine=width/2;
  // No availability scaffold: only verified members acquire cables. Incomplete
  // assembly is a connected fan, never a dashed perimeter of floating fragments.
  svg.dataset.visualState=NorthStar.circuitFlow(field)?'thinking':field.kind==='circuit'?(field.state==='THINKING'?'incomplete':field.state.toLowerCase()):field.flow.length?'working':'quiet';
  let markup=`<defs><filter id="field-energy-halo" filterUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}"><feGaussianBlur stdDeviation="2.5" result="soft"/><feMerge><feMergeNode in="soft"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>`;
  for(const port of ports){
    markup+=`<rect class="field-port ${port.yes?'field-port-on':''}" x="${x-3}" y="${port.y-3}" width="6" height="6"/>`;
    if(port.down)markup+=`<path class="field-cross" d="M ${x-4} ${port.y-4} l 8 8 m 0 -8 l -8 8"/>`;
    if(port.yes)markup+=`<path class="field-link" data-node="${esc(port.id)}" pathLength="100" d="M 4 ${tap} C ${spine} ${tap}, ${spine-12} ${port.y}, ${x} ${port.y}"/>`;
  }
  if(field.kind==='circuit'&&field.closed){
    const members=ports.filter(p=>p.yes),top=Math.min(tap,members[0].y)-18,bottom=Math.max(tap,members[members.length-1].y)+18;
    const d=`M 4 ${tap} C 12 ${tap},12 ${top},32 ${top} Q ${width-22} ${top},${width-22} ${top+18} L ${width-22} ${bottom-18} Q ${width-22} ${bottom},32 ${bottom} C 12 ${bottom},12 ${tap},4 ${tap} Z`;
    markup+=`<path class="field-circuit field-closed" pathLength="100" d="${d}"/>`;
    if(NorthStar.circuitFlow(field))markup+=`<path class="field-feed" pathLength="100" d="M 0 ${tap} H 8"/>`;
  }
  markup+=`<rect class="field-tap ${field.flow.length?'field-port-on':''}" x="0" y="${tap-4}" width="8" height="8"/>`;
  svg.setAttribute('viewBox',`0 0 ${width} ${height}`);
  const previousPaths = new Map([...svg.querySelectorAll('.field-link')].map(e=>[e.dataset.node,e.cloneNode(true)]));
  const priorCircuit=svg.querySelector('.field-circuit');if(priorCircuit)previousPaths.set('__circuit__',priorCircuit.cloneNode(true));
  if(svg.dataset.staticMarkup!==markup){
    // Preserve animated path identity across resize and unchanged polling.
    // Geometry can move without inventing a second dispatch event.
    const staging=document.createElementNS('http://www.w3.org/2000/svg','svg');staging.innerHTML=markup;
    const oldLinks=new Map([...svg.querySelectorAll('.field-link')].map(e=>[e.dataset.node,e]));
    const oldCircuit=svg.querySelector('.field-circuit');
    const keep=[...staging.children].map(next=>{
      const old=next.classList.contains('field-link')&&svg.dataset.kind===field.kind?oldLinks.get(next.dataset.node)
        :next.classList.contains('field-circuit')?oldCircuit:null;
      if(!old)return next;
      for(const attr of next.attributes)old.setAttribute(attr.name,attr.value);
      return old;
    });
    for(const old of [...svg.children])if(!keep.includes(old)&&!old.matches('.field-pulse,.field-release,.field-circuit-pulse,.field-energy-chord')){
      old.getAnimations?.().forEach(a=>a.cancel());old.remove();
    }
    keep.forEach(e=>svg.append(e));
    svg.querySelectorAll('.field-pulse,.field-release,.field-circuit-pulse,.field-energy-chord').forEach(e=>svg.append(e));
    svg.dataset.staticMarkup=markup;svg.dataset.kind=field.kind;
  }
  animateFieldTransition(svg,field,previousPaths);
}

/* P7: a single travel per observed transition/chunk advance. No polling pulse,
   throughput fiction, autonomous idle loop or layout-driven replay. */
function cancelFieldMotion() {
  clearTimeout(fieldCircuitTimer);fieldCircuitTimer=null;fieldCircuitKey="";
  for (const animation of fieldAnimations) animation.cancel();
  fieldAnimations.clear();
  document.querySelectorAll('#topo .field-pulse,#topo .field-release,#topo .field-circuit-pulse,#topo .field-energy-chord').forEach(e=>e.remove());
}
function runFieldAnimation(element,frames,options,remove=false) {
  if (!element?.animate) { if(remove)element?.remove(); return; }
  const animation=element.animate(frames,options);fieldAnimations.add(animation);
  const done=()=>{fieldAnimations.delete(animation);if(remove)element.remove();};
  animation.onfinish=done;animation.oncancel=done;
  return animation;
}
function animateFieldTransition(svg,field,previousPaths) {
  const reduced=fieldMotionMedia?.matches ?? window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const enabled=fieldMotionEnabled&&!document.hidden&&$("topo").getBoundingClientRect().width>0;
  const button=$("field-motion");
  if(button){button.textContent=reduced?'MOTION OFF · SYSTEM':fieldMotionEnabled?'MOTION ON':'MOTION OFF';button.setAttribute('aria-pressed',String(!fieldMotionEnabled||reduced));}
  const plan=NorthStar.motionPlan(fieldMotionPrevious,field,{enabled,reduced,circuit:true});
  const releasedCircuit=fieldMotionPrevious?.kind==='circuit'&&field.kind!=='circuit'?previousPaths.get('__circuit__'):null;
  if(releasedCircuit)plan.release=plan.release.filter(id=>!field.participants.includes(id));
  fieldMotionPrevious=field;
  if(!enabled||reduced){cancelFieldMotion();return;}
  if(plan.enter.length||plan.release.length)cancelFieldMotion();
  if(releasedCircuit){
    releasedCircuit.setAttribute('class','field-release');releasedCircuit.setAttribute('aria-hidden','true');releasedCircuit.style.strokeDasharray='88 100';svg.append(releasedCircuit);
    runFieldAnimation(releasedCircuit,[{strokeDashoffset:0,opacity:.4},{strokeDashoffset:100,opacity:0}],{duration:720,easing:'cubic-bezier(.32,.72,0,1)'},true);
  }
  // A retracted remnant stops short of the old port immediately. It is never
  // classified as a connected link after accepted participation is removed.
  const releaseGroup=document.createElementNS('http://www.w3.org/2000/svg','g');
  releaseGroup.setAttribute('class','field-release');releaseGroup.setAttribute('aria-hidden','true');
  for(const id of plan.release){
    const ghost=previousPaths.get(id);if(!ghost)continue;
    ghost.removeAttribute('data-node');ghost.setAttribute('class','field-release-wire');ghost.setAttribute('aria-hidden','true');
    const length=ghost.getTotalLength?.()||100;
    ghost.style.strokeDasharray=`${Math.min(88,Math.max(0,100-1000/length))} 100`;releaseGroup.append(ghost);
  }
  const releaseBudget=(releasedCircuit?1:0)+(releaseGroup.childElementCount?1:0);
  if(releaseGroup.childElementCount){
    svg.append(releaseGroup);
    runFieldAnimation(releaseGroup,[{strokeDashoffset:0,opacity:.5},{strokeDashoffset:100,opacity:0}],{duration:720,easing:'cubic-bezier(.32,.72,0,1)'},true);
  }
  const entering=plan.enter.slice(0,Math.max(0,4-releaseBudget));
  for(const id of entering){
    const path=svg.querySelector(`.field-link[data-node="${CSS.escape(id)}"]`);
    runFieldAnimation(path,[{strokeDasharray:'100',strokeDashoffset:100},{strokeDasharray:'100',strokeDashoffset:0}],{duration:580,easing:'cubic-bezier(.2,.85,.25,1)'});
  }
  for(const id of plan.pulse.slice(0,Math.max(0,4-releaseBudget-entering.length))){
    if(field.kind==='circuit')continue; // the shared circuit owns its rhythm
    svg.querySelectorAll('.field-pulse').forEach(e=>{e.getAnimations().forEach(a=>a.cancel());e.remove();});
    const path=svg.querySelector(`.field-link[data-node="${CSS.escape(id)}"]`);if(!path)continue;
    const pulse=path.cloneNode(true);pulse.removeAttribute('data-node');pulse.setAttribute('class','field-pulse');pulse.setAttribute('aria-hidden','true');pulse.style.strokeDasharray='8 100';svg.append(pulse);
    runFieldAnimation(pulse,[{strokeDashoffset:100,opacity:0},{strokeDashoffset:70,opacity:.9},{strokeDashoffset:-8,opacity:0}],{duration:620,easing:'linear'},true);
  }
  syncCircuitEnergy(svg,field,plan.enter.length||plan.release.length?740:0);
}

/* P8: one chase + one shared chord, only for a currently verified distributed
   inference. No per-link rate exists, so intensity never pretends to measure it. */
function stopCircuitEnergy() {
  clearTimeout(fieldCircuitTimer);fieldCircuitTimer=null;fieldCircuitKey="";
  document.querySelectorAll('#topo .field-circuit-pulse,#topo .field-energy-chord').forEach(e=>{
    e.getAnimations?.({subtree:true}).forEach(a=>a.cancel());e.remove();
  });
}
function syncCircuitEnergy(svg,field,delay) {
  if(!NorthStar.circuitFlow(field)){stopCircuitEnergy();return;}
  const key=field.jobId+'/'+field.participants.join(',');
  if(fieldCircuitKey===key){
    // Resizing changes geometry, not the shared clock or the job identity.
    const pulse=svg.querySelector('.field-circuit-pulse'),circuit=svg.querySelector('.field-closed');
    if(pulse&&circuit)pulse.setAttribute('d',circuit.getAttribute('d'));
    svg.querySelectorAll('.field-energy-chord [data-energy-node]').forEach(e=>{
      const source=svg.querySelector(`.field-link[data-node="${CSS.escape(e.dataset.energyNode)}"]`);
      if(source)e.setAttribute('d',source.getAttribute('d'));
    });
    return;
  }
  stopCircuitEnergy();fieldCircuitKey=key;
  const start=()=>{
    fieldCircuitTimer=null;
    const current=currentField();
    if(fieldCircuitKey!==key||!NorthStar.circuitFlow(current)||!fieldMotionEnabled||fieldMotionMedia?.matches||document.hidden||!$("topo").getBoundingClientRect().width){stopCircuitEnergy();return;}
    const source=svg.querySelector('.field-closed');if(!source)return;
    const pulse=source.cloneNode(true);pulse.setAttribute('class','field-circuit-pulse');pulse.setAttribute('aria-hidden','true');pulse.style.strokeDasharray='9 91';svg.append(pulse);
    runFieldAnimation(pulse,[{strokeDashoffset:100},{strokeDashoffset:0}],{duration:2800,iterations:Infinity,easing:'linear'},true);
    const chord=document.createElementNS('http://www.w3.org/2000/svg','g');chord.setAttribute('class','field-energy-chord');chord.setAttribute('aria-hidden','true');
    for(const id of current.participants){
      const branch=svg.querySelector(`.field-link[data-node="${CSS.escape(id)}"]`);if(!branch)continue;
      const core=branch.cloneNode(true);core.removeAttribute('data-node');core.setAttribute('data-energy-node',id);core.setAttribute('class','field-energy-core');core.style.strokeDasharray='16 84';chord.append(core);
    }
    svg.append(chord);
    runFieldAnimation(chord,[{strokeDashoffset:100,opacity:.85},{strokeDashoffset:0,opacity:.85}],{duration:2800,iterations:Infinity,easing:'linear'},true);
  };
  if(delay)fieldCircuitTimer=setTimeout(start,delay);else start();
}
