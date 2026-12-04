/* AI NATION Control Center — deterministic presentation derivations.
   MOOD / HEALTH / MODE-STATUS / LINK-STATE all derive from real backend
   state through these pure functions and nowhere else. No randomness,
   no fabricated telemetry: every output carries a `reason` naming the
   real signal it came from. Loaded in the browser (window.Derive) and
   in node for unit tests (module.exports). */

"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.Derive = api;
})(typeof self !== "undefined" ? self : this, function () {

  const MOODS = ["FOCUSED", "WIRED", "DEEP", "SKEPTICAL", "OBSESSED",
                 "STRESSED", "ASLEEP", "WAKING", "CONFUSED", "MAD", "BORED"];

  /* Largest parameter-count token in a model string ("Qwen3-8B Q4_K_M" -> 8).
     Returns null when no size token exists. */
  function modelSize(name) {
    if (!name) return null;
    let best = null;
    const re = /(\d+(?:\.\d+)?)\s?B\b/gi;
    let m;
    while ((m = re.exec(String(name)))) {
      const v = parseFloat(m[1]);
      if (best === null || v > best) best = v;
    }
    return best;
  }

  const ROLE_BASELINE = {
    COORDINATOR: "FOCUSED",
    FAST_CUDA_SPECIALIST: "WIRED",
    INDEPENDENT_CRITIC: "SKEPTICAL",
    LARGE_RESEARCHER: "OBSESSED",
  };

  /* Which nodes a job actually involves. Routed jobs expose their selected
     physical path from backend metadata; AUTO_ROUTE starts with X1 classifying. */
  function participants(job, nodes) {
    if (!job || !job.mode) return [];
    if (job.mode === "X1_ONLY") return ["X1"];
    if (job.mode === "FULL_COUNCIL") {
      return (nodes || [])
        .filter((n) => n.id === "X1" || n.state === "ONLINE")
        .map((n) => n.id);
    }
    /* SUPERBRAIN is one model spread over four machines: every machine that
       holds layers is genuinely participating in the same inference. */
    if (job.mode === "SUPERBRAIN") {
      const alloc = (job.superbrain_session && job.superbrain_session.per_device_allocation) ||
                    (job.superbrain_metrics && job.superbrain_metrics.per_device_allocation) || [];
      const ids = alloc.filter((r) => r && r.layer_count).map((r) => r.id);
      return ids.length ? [...new Set(ids)] : [];
    }
    if (job.mode === "QUALITY") {
      const ids = [];
      if (job.selected_primary) ids.push(job.selected_primary);
      if (job.critique_status !== "SKIPPED_UNAVAILABLE") ids.push("MAC");
      ids.push("X1");
      return [...new Set(ids)];
    }
    if (job.selected_node) {
      if (job.selected_node === "FULL_COUNCIL") {
        return (nodes || [])
          .filter((n) => n.id === "X1" || n.state === "ONLINE")
          .map((n) => n.id);
      }
      return [job.selected_node];
    }
    if (job.mode === "AUTO_ROUTE") return ["X1"];
    return [];
  }

  /* deriveNodeMood(node, ctx) -> {mood, reason}
     Precedence (first match wins — deterministic, documented):
       1 CONFUSED  identity mismatch (endpoint reports a different model)
       2 MAD       engine ERROR, or node DEGRADED
       3 WAKING    engine STARTING/LOADING or node LOADING
       4 ASLEEP    engine STOPPED, or node OFFLINE/UNKNOWN (reason
                   distinguishes stopped-engine from unreachable-machine)
       5 STRESSED  participating in the currently running job
       6 baseline  role identity; coordinator escalates FOCUSED->DEEP when
                   the loaded model is larger than the configured one
     Mood is presentation only. It never replaces telemetry. */
  function deriveNodeMood(node, ctx) {
    const n = node || {};
    const r = n.reins || {};
    const active = ctx && ctx.activeJob
      ? participants(ctx.activeJob, ctx.nodes).includes(n.id) : false;

    if (n.identity === "MISMATCH")
      return { mood: "CONFUSED", reason: "identity mismatch — endpoint reports a different model than configured" };
    if (r.available && r.engine_state === "ERROR")
      return { mood: "MAD", reason: "REINS reports engine ERROR" };
    if (n.state === "DEGRADED")
      return { mood: "MAD", reason: "node state DEGRADED" };
    if ((r.available && (r.engine_state === "STARTING" || r.engine_state === "LOADING")) || n.state === "LOADING")
      return { mood: "WAKING", reason: "engine starting / model loading" };
    if (r.available && r.engine_state === "STOPPED")
      return { mood: "ASLEEP", reason: "engine stopped (machine reachable via REINS)" };
    if (n.state === "OFFLINE" || n.state === "UNKNOWN")
      return { mood: "ASLEEP", reason: n.state === "OFFLINE" ? "unreachable — no response from endpoint" : "state unknown — never probed successfully" };
    if (active)
      return { mood: "STRESSED", reason: "participating in the active job (" + ctx.activeJob.mode + ")" };

    const base = ROLE_BASELINE[n.role];
    if (n.role === "COORDINATOR") {
      const cfg = modelSize(n.configured_model);
      const det = modelSize(n.detected_model || n.model_display);
      if (cfg !== null && det !== null && det > cfg)
        return { mood: "DEEP", reason: "running a larger model (" + det + "B) than the configured baseline (" + cfg + "B)" };
      return { mood: "FOCUSED", reason: "coordinator on its configured baseline profile" };
    }
    if (base) return { mood: base, reason: "role " + n.role + ", online, no overriding condition" };
    return { mood: "BORED", reason: "online with no assigned role behavior" };
  }

  /* deriveSystemHealth(nodes, opts) -> {score, state, factors}
     Documented deterministic formula — every deduction is listed in
     `factors` so the number is auditable, never vibes:
       start 100
       per enabled node:  OFFLINE  -20 (-10 if optional)
                          UNKNOWN  -10 (-5 if optional)
                          DEGRADED -10
                          LOADING   -3
       identity MISMATCH            -10 each
       REINS configured but down     -5 each
       node warnings                 -2 each (capped -10 total)
     States: >=85 GOOD, >=60 DEGRADED, >=35 SICK, else CRITICAL. */
  function deriveSystemHealth(nodes) {
    let score = 100;
    const factors = [];
    let warnHit = 0;
    for (const n of nodes || []) {
      if (n.enabled === false) continue;
      const opt = !!n.optional;
      if (n.state === "OFFLINE") { const d = opt ? 10 : 20; score -= d; factors.push(`-${d} ${n.id} OFFLINE${opt ? " (optional)" : ""}`); }
      else if (n.state === "UNKNOWN") { const d = opt ? 5 : 10; score -= d; factors.push(`-${d} ${n.id} UNKNOWN`); }
      else if (n.state === "DEGRADED") { score -= 10; factors.push(`-10 ${n.id} DEGRADED`); }
      else if (n.state === "LOADING") { score -= 3; factors.push(`-3 ${n.id} LOADING`); }
      if (n.identity === "MISMATCH") { score -= 10; factors.push(`-10 ${n.id} identity mismatch`); }
      if (n.reins && n.reins.configured && !n.reins.available) { score -= 5; factors.push(`-5 ${n.id} REINS unreachable`); }
      const w = (n.warnings || []).length;
      if (w && warnHit < 10) {
        const d = Math.min(w * 2, 10 - warnHit);
        warnHit += d; score -= d; factors.push(`-${d} ${n.id} ${w} warning${w > 1 ? "s" : ""}`);
      }
    }
    score = Math.max(0, Math.min(100, score));
    const state = score >= 85 ? "GOOD" : score >= 60 ? "DEGRADED" : score >= 35 ? "SICK" : "CRITICAL";
    return { score, state, factors };
  }

  /* deriveModeStatus(mode) -> {id,label,wired,stamp,description}
     Straight from configuration. A mode is WIRED only when the backend
     says so; everything else is stamped PLANNED and must never pretend
     to function. */
  function deriveModeStatus(mode) {
    const m = mode || {};
    return { id: m.id, label: m.label || m.id, wired: !!m.wired,
             stamp: m.wired ? "WIRED" : "PLANNED",
             description: m.description || "" };
  }

  /* Topology link state for the line between X1 and a worker:
       down    node OFFLINE/UNKNOWN or engine stopped -> dashed/broken
       active  node participating in the running job  -> animated
       ok      reachable                              -> plain line
     Activity is only claimed for jobs whose participants are knowable. */
  function deriveLinkState(node, ctx) {
    const n = node || {};
    const r = n.reins || {};
    if (n.state === "OFFLINE" || n.state === "UNKNOWN" ||
        (r.available && r.engine_state === "STOPPED")) return "down";
    if (ctx && ctx.activeJob &&
        participants(ctx.activeJob, ctx.nodes).includes(n.id)) return "active";
    return "ok";
  }

  /* deriveReinsPosture(node) -> {agent, link, control, label, reason}
     Three separate truths, never collapsed into one boolean:
       agent    INSTALLED | NOT INSTALLED | UNKNOWN
                (configured-but-unreachable is UNKNOWN: we cannot tell a
                 stopped agent from a never-installed one over a dead link)
       link     REACHABLE | UNREACHABLE | — (nothing configured to reach)
       control  LOCAL       coordinator — its engine is under local control;
                            never displayed as "missing REINS"
                MANAGED     agent reachable, engine control path wired
                STATUS_ONLY agent reachable but reports no control capability
                            (auth wall or backend_control=false)
                UNAVAILABLE agent configured but link down — control exists
                            on paper, not right now
                DIRECT      no agent — reachable for inference, but AI NATION
                            cannot control its engine
     ONLINE is not the same as WIRED INTO THE NATION. */
  function deriveReinsPosture(node) {
    const n = node || {};
    const r = n.reins;
    if (n.role === "COORDINATOR") {
      return { agent: r ? (r.available ? "INSTALLED" : "UNKNOWN") : "NOT INSTALLED",
               link: r ? (r.available ? "REACHABLE" : "UNREACHABLE") : "—",
               control: "LOCAL", label: "LOCAL CONTROL",
               reason: "coordinator — engine is under local control, not remote REINS" };
    }
    if (!r || !r.configured) {
      return { agent: "NOT INSTALLED", link: "—", control: "DIRECT",
               label: "UNMANAGED",
               reason: "no REINS agent configured — reachable for inference, " +
                       "but AI NATION cannot control its engine" };
    }
    if (!r.available) {
      return { agent: "UNKNOWN", link: "UNREACHABLE", control: "UNAVAILABLE",
               label: "REINS DOWN",
               reason: "REINS agent configured but unreachable — cannot tell a " +
                       "stopped agent from a missing one" };
    }
    if (r.engine_state === "AUTH_REQUIRED") {
      return { agent: "INSTALLED", link: "REACHABLE", control: "STATUS_ONLY",
               label: "REINS AUTH",
               reason: "agent reachable but engine status requires auth the " +
                       "control center could not provide" };
    }
    if (r.backend_control === false) {
      return { agent: "INSTALLED", link: "REACHABLE", control: "STATUS_ONLY",
               label: "STATUS ONLY",
               reason: "agent reachable; backend reports no engine-control capability" };
    }
    return { agent: "INSTALLED", link: "REACHABLE", control: "MANAGED",
             label: "REINS MANAGED",
             reason: "REINS agent reachable — engine start/stop/model control wired" };
  }

  /* deriveReinsWired(nodes) -> {wired, total, rows}
     The rail instrument: how much of the lab X1 can actually command
     remotely. total = enabled remote workers; wired = those MANAGED. */
  function deriveReinsWired(nodes) {
    const remote = (nodes || []).filter((n) => n.enabled !== false && n.role !== "COORDINATOR");
    const rows = remote.map((n) => {
      const p = deriveReinsPosture(n);
      return { id: n.id, control: p.control,
               mark: p.control === "MANAGED" ? "✓"
                   : p.control === "UNAVAILABLE" ? "✗" : "—",
               note: p.control === "MANAGED" ? "FULL CONTROL"
                   : p.control === "STATUS_ONLY" ? "STATUS ONLY"
                   : p.control === "UNAVAILABLE" ? "UNREACHABLE" : "NOT WIRED" };
    });
    return { wired: rows.filter((x) => x.control === "MANAGED").length,
             total: remote.length, rows };
  }

  /* Select the visible answer without ever presenting retained partial output as
     a completed answer. Provider chunks are accumulated by the backend; the UI
     merely paints the latest bounded snapshot. */
  function deriveStreamDisplay(job) {
    const j = job || {};
    if (j.state === "COMPLETE" && j.result && j.result.answer) {
      return { text: String(j.result.answer), active: false, partial: false };
    }
    const text = String(j.stream_text || j.stream_partial_text || "");
    return {
      text,
      active: j.stream_status === "STREAMING" && j.state !== "INTERRUPTED",
      partial: j.state === "INTERRUPTED" || j.stream_status === "INTERRUPTED",
    };
  }

  function shouldAutoFollow(scrollTop, clientHeight, scrollHeight, tolerance) {
    const t = tolerance == null ? 24 : Number(tolerance);
    return Number(scrollHeight) - Number(clientHeight) - Number(scrollTop) <= t;
  }

  /* ------------------------- SUPERBRAIN ------------------------- */

  /* SUPERBRAIN is a machine-level operating state, never a ninth mode.
     Everything below is presentation derived from backend truth: no state
     is inferred optimistically and no progress is invented. */
  const SUPERBRAIN_STATES = ["OFFLINE", "INCOMPLETE", "ASSEMBLING", "READY",
                             "THINKING", "ERROR", "DISASSEMBLING"];

  /* The server reports one implementation. Stale/unknown servers fail closed. */
  const SUPERBRAIN_ROUTING_MODES = ["NEW_FABRIC"];
  function deriveSuperbrainRouting(sb) {
    const fabric = (sb || {}).routing_mode === "NEW_FABRIC";
    return { mode: fabric ? "NEW_FABRIC" : null, fabric,
      label: fabric ? "R1 FABRIC ACTIVE" : "ROUTING UNAVAILABLE",
      detail: fabric ? "REFINE · MSI draft → X1 critic → MSI revision · resident models only"
                     : "Refresh Control Center to verify the Superbrain implementation" };
  }

  function deriveSuperbrainPosture(sb) {
    const routing = deriveSuperbrainRouting(sb);
    return { state: routing.fabric ? "AVAILABLE" : "UNKNOWN",
      routing: routing.mode, fabric: routing.fabric,
      routingLabel: routing.label, routingDetail: routing.detail,
      headline: routing.label, tone: routing.fabric ? "sb-idle" : "sb-warn",
      note: routing.detail, askable: routing.fabric,
      engageable: false, canStart: false, disengageable: false,
      busy: false, blocked: false, showAssembly: false };
  }

  /* deriveSuperbrainMinds(sb) -> rows for the four-machine readout.
     Before assembly the row shows presence; while assembling it shows the
     log-derived participation status; once READY it shows the real layer
     range the coordinator assigned to that machine. */
  function deriveSuperbrainMinds(sb) {
    const s = sb || {};
    const placement = (s.placement && s.placement.rows) || [];
    const byId = {};
    for (const row of placement) byId[row.id] = row;
    return (s.minds || []).map((m) => {
      const p = byId[m.id];
      const ready = (s.state === "READY" || s.state === "THINKING") && p && p.layer_count;
      let status;
      if (ready) status = p.layers_label.toUpperCase();
      else if (s.state === "ASSEMBLING") status = m.assembly_status || "WAITING";
      else if (!m.present) status = "ABSENT";
      else status = "PRESENT";
      return {
        id: m.id,
        display: m.display || m.id,
        backend: m.backend,
        transport: m.transport,
        endpoint: m.endpoint,
        present: !!m.present,
        detail: m.detail || "",
        device: (p && p.device) || m.device,
        layerCount: (p && p.layer_count) || 0,
        status,
        tone: !m.present ? "sb-bad" : ready ? "sb-ready" : "sb-idle",
      };
    });
  }

  /* Assembly progress is expressed ONLY as observed log stages plus elapsed
     time. llama.cpp reports no percentage for a distributed load, so none is
     fabricated: `ratio` counts real stages reached, nothing else. */
  function deriveSuperbrainProgress(sb) {
    const s = sb || {};
    const ladder = s.stage_ladder || [];
    const seen = s.stages || [];
    const done = ladder.filter((x) => seen.includes(x.id)).length;
    const current = ladder.find((x) => !seen.includes(x.id));
    const last = [...ladder].reverse().find((x) => seen.includes(x.id));
    return {
      done,
      total: ladder.length,
      ratio: ladder.length ? done / ladder.length : 0,
      label: ladder.length ? `STAGE ${done} / ${ladder.length}` : "STAGE —",
      reached: last ? last.label : "waiting for the coordinator to start",
      next: current ? current.label : null,
      elapsed: formatElapsed(s.elapsed_s),
      honest: "no percentage is available from a distributed load — " +
              "stages and elapsed time are measured",
    };
  }

  /* superbrainRenderSignature(sb, job, extra) -> string

     Everything that changes the STRUCTURE of the SUPERBRAIN panel, and
     nothing that does not. The streaming answer text is deliberately absent:
     while tokens arrive the signature stays constant, so the renderer can
     patch the answer in place instead of replacing the whole section.

     That matters for more than efficiency. Replacing a growing block of DOM
     above the viewport on every poll destroys the browser's scroll anchor and
     drags the operator's view back toward this section. A stable signature is
     what lets the page stay where the operator put it. */
  function superbrainRenderSignature(sb, job, extra) {
    const s = sb || {}, j = job || {}, e = extra || {};
    const minds = (s.minds || [])
      .map((m) => [m.id, m.present ? 1 : 0, m.assembly_status || ""].join(":"))
      .join(",");
    const alloc = ((s.placement && s.placement.rows) || [])
      .map((r) => r.id + ":" + r.layer_count).join(",");
    return [
      s.state, s.routing_mode || "", (s.assembly || {}).label, minds, alloc,
      (s.stages || []).length,
      /* the assembly clock must keep ticking, so elapsed IS structural —
         but it is null outside ASSEMBLING, which is when streaming happens */
      s.elapsed_s == null ? "" : s.elapsed_s,
      s.requests, s.assembly_ms,
      e.feedback || "", e.busy ? 1 : 0, e.history || 0,
      j.id || "", j.state || "", j.stream_status || "",
    ].join("|");
  }

  function formatElapsed(seconds) {
    if (seconds == null || isNaN(Number(seconds))) return "—";
    const total = Math.max(0, Math.floor(Number(seconds)));
    const mm = String(Math.floor(total / 60)).padStart(2, "0");
    const ss = String(total % 60).padStart(2, "0");
    return `${mm}:${ss}`;
  }

  /* Request metrics for the SUPERBRAIN readout. Missing values stay missing:
     a metric the provider did not report is shown as unavailable. */
  function deriveSuperbrainMetrics(metrics) {
    const m = metrics || {};
    const num = (v, unit, digits) =>
      v == null || isNaN(Number(v)) ? null : Number(v).toFixed(digits == null ? 2 : digits) + (unit || "");
    return [
      { k: "TTFT", v: num(m.ttft_ms != null ? m.ttft_ms / 1000 : null, " s") },
      { k: "DECODE", v: num(m.decode_tokens_per_second, " tok/s") },
      { k: "PROMPT", v: num(m.prompt_tokens_per_second, " tok/s") },
      { k: "TOTAL", v: num(m.request_total_ms != null ? m.request_total_ms / 1000 : null, " s") },
      { k: "TOKENS", v: m.output_tokens == null ? null : String(m.output_tokens) },
      { k: "FINISH", v: m.finish_reason || null },
    ].map((row) => ({ ...row, v: row.v == null ? "unavailable" : row.v,
                      missing: row.v == null }));
  }

  /* ==================== REINS OPERATIONS (Phase 6.5) ====================

     Six facts about a node, kept apart on purpose:

        MACHINE ONLINE · REINS ONLINE · REINS AUTHENTICATED
        PRODUCTION ENGINE · OWNERSHIP · FRESHNESS

     There is deliberately no combined "node is up" derivation in here. The
     incident this phase answers was caused by exactly that kind of merge: a
     cached ONLINE stayed green while fresh protected probes returned 401.
     Anything that would let one fact stand in for another is left out. */

  const TONE = { OK: "ok", WARN: "warn", BAD: "bad", IDLE: "idle", LIVE: "live" };

  function formatBytes(n) {
    if (n == null || isNaN(Number(n))) return null;
    const bytes = Number(n);
    if (bytes < 1024) return bytes + " B";
    const units = ["KiB", "MiB", "GiB", "TiB"];
    let v = bytes / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return v.toFixed(v >= 100 ? 0 : 1) + " " + units[i];
  }

  function formatAge(seconds) {
    if (seconds == null || isNaN(Number(seconds))) return "—";
    const s = Math.max(0, Math.round(Number(seconds)));
    if (s < 60) return s + "s ago";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    return Math.floor(s / 3600) + "h ago";
  }

  /* MACHINE — is the physical box answering anything at all. */
  function deriveMachinePosture(row) {
    const m = (row && row.machine) || {};
    if (m.state === "ONLINE")
      return { label: "ONLINE", tone: TONE.OK,
               detail: (m.evidence || [])[0] || "a socket was accepted" };
    if (m.state === "OFFLINE")
      return { label: "OFFLINE", tone: TONE.BAD,
               detail: (m.evidence || [])[0] ||
                       "nothing answered — the machine may be off, asleep or firewalled" };
    return { label: "UNKNOWN", tone: TONE.IDLE,
             detail: (m.evidence || [])[0] || "not probed" };
  }

  /* REINS — reachability and CREDENTIAL, which are not the same question.
     A 200 from the agent's unauthenticated /health proves the agent is alive
     and proves nothing whatsoever about our token. */
  const REINS_OPS_LABEL = {
    NOT_CONFIGURED: { label: "NOT INSTALLED", tone: TONE.IDLE },
    UNREACHABLE:    { label: "UNREACHABLE",   tone: TONE.BAD },
    DEGRADED:       { label: "DEGRADED",      tone: TONE.WARN },
    AUTH_FAILED:    { label: "AUTH FAILED",   tone: TONE.BAD },
    AUTH_DISABLED:  { label: "AUTH DISABLED", tone: TONE.WARN },
    AUTHENTICATED:  { label: "AUTHENTICATED", tone: TONE.OK },
  };

  function deriveReinsPostureOps(row) {
    const r = (row && row.reins) || {};
    const meta = REINS_OPS_LABEL[r.state] || { label: "UNKNOWN", tone: TONE.IDLE };
    const lines = [];
    if (r.version) lines.push("agent v" + r.version + (r.agent_pid ? " · pid " + r.agent_pid : ""));
    if (r.port) lines.push(":" + r.port + (r.latency_ms != null ? " · " + r.latency_ms + " ms" : ""));
    if (r.uptime_s != null) lines.push("agent up " + formatElapsed(r.uptime_s));
    return {
      state: r.state || "NOT_CONFIGURED",
      label: meta.label,
      tone: meta.tone,
      authenticated: r.state === "AUTHENTICATED",
      reachable: r.state !== "NOT_CONFIGURED" && r.state !== "UNREACHABLE",
      detail: r.detail || "",
      lines,
    };
  }

  /* PRODUCTION ENGINE — read from the engine's own status, never inferred
     from REINS being reachable. UNKNOWN is a real answer here and is shown
     as one rather than being softened into STOPPED. */
  const ENGINE_TONE = {
    READY: TONE.OK, LOADING: TONE.LIVE, STARTING: TONE.LIVE,
    STOPPED: TONE.WARN, ERROR: TONE.BAD, UNKNOWN: TONE.IDLE,
  };

  function deriveEnginePosture(row) {
    const e = (row && row.engine) || {};
    const state = e.state || "UNKNOWN";
    const lines = [];
    if (e.pid) lines.push("pid " + e.pid + (e.pid_alive === false ? " (not alive)" : ""));
    if (e.endpoint) lines.push(":" + (e.port || e.endpoint));
    if (e.engine_healthy === true) lines.push("HEALTHY");
    else if (e.engine_healthy === false) lines.push("NOT ANSWERING");
    if ((e.unmanaged_pids || []).length)
      lines.push(e.unmanaged_pids.length + " unmanaged same-image process" +
                 (e.unmanaged_pids.length > 1 ? "es" : ""));
    return {
      state,
      label: state,
      tone: ENGINE_TONE[state] || TONE.IDLE,
      model: e.loaded_model_display || e.loaded_model || null,
      expected: e.configured_default_model || null,
      transitional: state === "STARTING" || state === "LOADING",
      since: e.state_since || null,
      detail: e.probe_error || e.last_error || "",
      lines,
    };
  }

  /* OWNERSHIP — whether REINS positively manages the running process. This is
     the fact that decides whether STOP is offered at all. */
  const OWNERSHIP_LABEL = {
    CONFIRMED:       { label: "CONFIRMED", tone: TONE.OK },
    REFUSED:         { label: "NOT OWNED", tone: TONE.BAD },
    NOTHING_RUNNING: { label: "—",         tone: TONE.IDLE },
    UNKNOWN:         { label: "UNKNOWN",   tone: TONE.IDLE },
  };

  function deriveOwnershipPosture(row) {
    const o = (row && row.ownership) || {};
    const meta = OWNERSHIP_LABEL[o.ownership] || OWNERSHIP_LABEL.UNKNOWN;
    return { state: o.ownership || "UNKNOWN", label: meta.label, tone: meta.tone,
             detail: o.reason || "" };
  }

  /* FRESHNESS — a stale success must never look like a fresh one, and a fresh
     failure must visibly supersede a stale success. */
  function deriveFreshness(row) {
    const r = row || {};
    const superseded = r.superseded_stale_success;
    if (superseded) {
      return { label: "FAILED", tone: TONE.BAD, age: formatAge(r.age_s),
               superseded: true,
               note: "was " + superseded.previous_state +
                     " — the newer, failing probe is what is shown" };
    }
    if (r.freshness === "FAILED")
      return { label: "FAILED", tone: TONE.BAD, age: formatAge(r.age_s),
               superseded: false, note: "last probe failed" };
    if (r.freshness === "STALE")
      return { label: "STALE", tone: TONE.WARN, age: formatAge(r.age_s),
               superseded: false,
               note: "this reading is old — re-probe before trusting it" };
    if (r.freshness === "PROBING")
      return { label: "PROBING", tone: TONE.LIVE, age: "—",
               superseded: false, note: "probe in flight" };
    return { label: "FRESH", tone: TONE.OK, age: formatAge(r.age_s),
             superseded: false, note: "" };
  }

  /* Lifecycle buttons. Every disabled button carries the backend's own reason,
     so a dead control always explains itself instead of just looking broken. */
  const LIFECYCLE_ACTIONS = [
    { action: "start", label: "START" },
    { action: "stop", label: "STOP" },
    { action: "restart", label: "RESTART" },
  ];

  function deriveLifecycleButtons(row, busy) {
    const controls = (row && row.controls) || {};
    const running = !!(busy || controls.busy_operation);
    return LIFECYCLE_ACTIONS.map((a) => {
      const c = controls[a.action] || { allowed: false, reason: "unavailable" };
      return {
        action: a.action,
        label: a.label,
        enabled: !!c.allowed && !running,
        reason: c.allowed
          ? (running ? "an operation is already running on this node" : "")
          : (c.reason || "unavailable"),
      };
    });
  }

  /* ------------------------------------------------------------------
     FMMS R0.1 — MODEL identity is THREE facts, never one.

       DESIRED  what REINS has been asked to load
       LOADED   what REINS's own lifecycle state says is loaded
       SERVED   what the engine itself reports on /v1/models

     They are allowed to disagree, and during a switch they are SUPPOSED to.
     An unknown value is "—" and never borrows its neighbour's value: the old
     PRODUCTION row read `loaded || configured`, which showed a configured
     model as though it were running. That is the bug this block exists to
     fix, so no fallback between the three is permitted here.
     ------------------------------------------------------------------ */
  const MODEL_DASH = "—";

  function deriveModelFacts(row, op) {
    const e = (row && row.engine) || {};
    const pending = op && op.model_id && !isFinishedOp(op) ? op.model_id : null;
    const desired = pending || e.configured_default_model || null;
    const loaded = e.loaded_model_display || e.loaded_model || null;
    const detected = Array.isArray(e.detected_model_ids) ? e.detected_model_ids : [];
    const served = detected.length ? detected.join(" · ") : null;
    return {
      desired, loaded, served,
      desiredLabel: desired || MODEL_DASH,
      loadedLabel: loaded || MODEL_DASH,
      servedLabel: served || MODEL_DASH,
      pending: !!pending,
      /* UNVERIFIED is not agreement. An engine that reports no served ids
         cannot confirm identity, and must never read as a match. */
      servedUnverified: detected.length === 0,
      agree: !!(loaded && detected.length && detected.indexOf(e.loaded_model) !== -1),
      detail: pending
        ? "a switch is in flight — these three are expected to disagree"
        : "",
    };
  }

  function isFinishedOp(op) {
    return !!op && (op.state === "COMPLETE" || op.state === "FAILED" ||
                    op.state === "REFUSED");
  }

  /* Catalog options. Switchability is REINS's answer, carried verbatim; the
     browser never re-derives it and never enables what the backend denied. */
  const CATALOG_ORDER = { READY: 0, AVAILABLE: 1, DISABLED: 2,
                          UNSUPPORTED_RUNTIME: 3, FILE_MISSING: 4 };

  function deriveCatalogOptions(models, currentId) {
    const rows = (Array.isArray(models) ? models : [])
      .filter((m) => m && m.id)
      .map((m) => {
        const switchable = m.switchable === true;
        const current = m.current === true || m.id === currentId;
        const reason = m.reason || null;
        let suffix = "";
        if (current) suffix = " - serving";
        else if (!switchable && reason) suffix = " - " + reason;
        return {
          id: m.id,
          label: m.display_name || m.id,
          optionText: (m.display_name || m.id) + suffix,
          status: m.status || (switchable ? "AVAILABLE" : "DISABLED"),
          switchable, current, reason,
          disabled: !switchable || current,
        };
      });
    rows.sort((a, b) => {
      const oa = a.current ? -1 : (CATALOG_ORDER[a.status] ?? 9);
      const ob = b.current ? -1 : (CATALOG_ORDER[b.status] ?? 9);
      return oa - ob || String(a.label).localeCompare(String(b.label));
    });
    return rows;
  }

  /* SWITCH MODEL rides the same controls contract as RESTORE: the backend
     says allowed/reason, the button repeats it. No client-side bypass. */
  function deriveSwitchOffer(row, busy, selectedId, currentId) {
    const c = ((row && row.controls) || {}).switch || {};
    const running = !!(busy || ((row && row.controls) || {}).busy_operation);
    const options = deriveCatalogOptions(
      ((row && row.catalog) || {}).models, currentId);
    const picked = options.find((o) => o.id === selectedId) || null;
    let enabled = !!c.allowed && !running;
    let reason = c.allowed
      ? (running ? "an operation is already running on this node" : "")
      : (c.reason || "unavailable");
    if (enabled) {
      if (!selectedId) { enabled = false; reason = "choose a model first"; }
      else if (picked && picked.current) {
        enabled = false; reason = "this model is already serving";
      } else if (!picked || !picked.switchable) {
        enabled = false;
        reason = (picked && picked.reason) || "that model is not switchable";
      }
    }
    return { action: "switch", label: "SWITCH MODEL", enabled, reason,
             options, selectedId: selectedId || null,
             catalogError: ((row && row.catalog) || {}).error || null };
  }

  function deriveRestoreOffer(row, busy) {
    const c = ((row && row.controls) || {}).restore || {};
    const running = !!(busy || ((row && row.controls) || {}).busy_operation);
    return { action: "restore", label: "RESTORE",
             enabled: !!c.allowed && !running,
             reason: c.allowed ? "" : (c.reason || "unavailable") };
  }

  /* Operation progress: the real transitions REINS reports, not a fake bar. */
  function deriveOperationDisplay(op) {
    const o = op || {};
    const map = {
      RUNNING:   { label: "WORKING",   tone: TONE.LIVE },
      VERIFYING: { label: "VERIFYING", tone: TONE.LIVE },
      COMPLETE:  { label: "VERIFIED",  tone: TONE.OK },
      FAILED:    { label: "FAILED",    tone: TONE.BAD },
      REFUSED:   { label: "REFUSED",   tone: TONE.BAD },
    };
    const meta = map[o.state] || { label: o.state || "—", tone: TONE.IDLE };
    return {
      label: meta.label, tone: meta.tone,
      busy: o.state === "RUNNING" || o.state === "VERIFYING",
      action: (o.action || "").toUpperCase(),
      transition: o.previous_state && o.resulting_state
        ? o.previous_state + " → " + o.resulting_state : null,
      reason: o.reason || "",
      checks: (o.checks || []).map((c) => ({ ...c, tone: c.ok ? TONE.OK : TONE.BAD })),
    };
  }

  /* ==================== SUPERBRAIN RPC (Phase 6.5) ====================

     Four facts, four separate derivations. A TCP handshake is evidence of a
     listener and of nothing else — the live Mac failure had a reachable port,
     the wrong process behind it, and an empty cache. */

  function deriveRpcFacts(sidecar) {
    const s = sidecar || {};
    const cache = s.cache || {};

    const reach = s.reachability === "REACHABLE"
      ? { label: "REACHABLE", tone: TONE.OK,
          note: "a listener accepted a connection — not proof of which process" }
      : { label: "UNREACHABLE", tone: TONE.BAD,
          note: s.reachability_detail || "no connection" };

    const ownMap = {
      CONFIRMED: { label: "CONFIRMED", tone: TONE.OK },
      REFUSED:   { label: "REFUSED",   tone: TONE.BAD },
      UNKNOWN:   { label: "UNKNOWN",   tone: TONE.IDLE },
    };
    const own = { ...(ownMap[s.ownership] || ownMap.UNKNOWN),
                  detail: s.ownership_reason || "" };

    const cacheMap = {
      ENABLED:  { label: "ENABLED",  tone: TONE.OK },
      DISABLED: { label: "DISABLED", tone: TONE.BAD },
      UNKNOWN:  { label: "UNKNOWN",  tone: TONE.IDLE },
    };
    const enabled = { ...(cacheMap[cache.state] || cacheMap.UNKNOWN),
                      detail: cache.reason || "" };

    const contentsMap = {
      POPULATED:    { label: "WARM",         tone: TONE.OK },
      EMPTY:        { label: "COLD",         tone: TONE.WARN },
      PATH_MISSING: { label: "PATH MISSING", tone: TONE.BAD },
      UNKNOWN:      { label: "UNKNOWN",      tone: TONE.IDLE },
    };
    const contents = { ...(contentsMap[cache.contents] || contentsMap.UNKNOWN),
                       detail: cache.contents_reason || "" };

    const size = formatBytes(cache.total_bytes);
    const lines = [];
    if (cache.path) lines.push(cache.path);
    if (cache.file_count != null || size)
      lines.push([cache.file_count != null ? cache.file_count + " files" : null, size]
        .filter(Boolean).join(" · "));
    if (cache.last_modified) lines.push("last written " + cache.last_modified);

    /* RPC LISTENING, as the node itself reports it. Distinct from our own TCP
       reach: the X1 opening a socket and the machine hosting a listener are
       different observations, and when they disagree that IS the finding. */
    const listening = s.listening === true
      ? { label: "LISTENING", tone: TONE.OK, detail: s.listening_reason || "" }
      : s.listening === false
        ? { label: "NOT LISTENING", tone: TONE.BAD, detail: s.listening_reason || "" }
        : { label: "UNKNOWN", tone: TONE.IDLE,
            detail: s.listening_reason || "no local evidence source" };

    /* An operator attestation is dated history, never current state. It is
       returned separately and carries `live: false` so nothing can mistake it
       for a live reading.

       When the sidecar is UNREACHABLE right now, the live reading supersedes
       the proof outright: Phase 6.3.2 showed the Mac RPC exits after
       coordinator DISENGAGE, so "CACHE PROVEN WORKING · 5.0 GiB" beside a
       machine that is not answering would be the same reassuring-but-wrong
       shape this whole panel exists to eliminate. */
    const supersededByLive = s.attestation_superseded_by_live === true
      || s.reachability === "UNREACHABLE";
    const a = s.attestation || null;
    const attestation = a ? {
      supersededByLive,
      tone: supersededByLive ? TONE.IDLE : TONE.OK,
      supersededNote: supersededByLive
        ? "this machine is NOT reachable right now — the measurement below is "
          + "history, not the current state"
        : null,
      verifiedAt: a.verified_at || null,
      source: a.source || null,
      detail: a.detail || "",
      priorFailure: a.prior_failure || "",
      cacheEnabled: a.cache_enabled === true,
      cachePopulated: a.cache_populated === true,
      sizeLabel: [a.file_count != null ? a.file_count + " files" : null,
                  formatBytes(a.total_bytes)].filter(Boolean).join(" · ") || null,
      lines: [a.cache_dir, a.device ? "device " + a.device : null,
              a.pid_at_proof ? "pid " + a.pid_at_proof + " at proof" : null]
        .filter(Boolean),
      note: a.note || "",
      live: false,
    } : null;

    return {
      listening,
      attestation,
      /* A configuration that can never confirm ownership fails as REFUSED,
         which reads like a squatter on the port rather than like the typo it
         is. Surfaced separately so the operator fixes the right thing. */
      configWarning: s.config_warning || null,
      /* A documented reason this sidecar may legitimately be absent. Present
         only when it really is unreachable; it explains the absence and never
         excuses it, and it never implies a remote restart exists. */
      expectedAbsence: s.expected_absence || null,
      node: s.node,
      endpoint: s.endpoint,
      backend: s.backend,
      device: s.device,
      management: s.management,
      presentation: s.presentation || null,
      evidenceSource: s.evidence_source || "NONE",
      evidenceWeak: s.evidence_source !== "REINS_RPC_STATUS",
      agentUpgradeRequired: !!s.agent_upgrade_required,
      conflict: s.conflict || null,
      lifecycle: s.lifecycle || { supported: false, reason: "" },
      build: s.build || null,
      process: s.process || null,
      reach, ownership: own, cacheEnabled: enabled, cacheContents: contents,
      cacheLines: lines,
    };
  }

  /* `conflict` is decided by the backend, once. This never re-judges the port
     from superbrain_state, so the strip and preflight cannot disagree about
     the same reading. */
  /* RPC lifecycle controls, driven by what the NODE advertises — never by
     which operating system it runs. A node that offers `rpc.lifecycle` gets
     controls; one that does not gets none, and says why. When REINS gains a
     new ability, this needs no edit. */
  const RPC_LIFECYCLE_ACTIONS = [
    { action: "start", label: "START" },
    { action: "stop", label: "STOP" },
    { action: "restart", label: "RESTART" },
    { action: "restore", label: "RESTORE" },
  ];

  function deriveRpcLifecycle(sidecar, busy) {
    const s = sidecar || {};
    const life = s.lifecycle || {};
    const running = !!busy;
    if (!life.supported) {
      return { supported: false, reason: life.reason || "", state: null,
               tone: TONE.IDLE, buttons: [] };
    }
    const stateTone = {
      READY: TONE.OK, STOPPED: TONE.WARN, STARTING: TONE.LIVE,
      FOREIGN_OWNER: TONE.BAD, ERROR: TONE.BAD, UNKNOWN: TONE.IDLE,
    };
    const buttons = RPC_LIFECYCLE_ACTIONS.map((a) => {
      const permission = (life.actions || {})[a.action] || {};
      return {
        action: a.action,
        label: a.label,
        enabled: !!permission.allowed && !running,
        reason: permission.allowed
          ? (running ? "an operation is already running on this node" : "")
          : (permission.reason || "unavailable"),
      };
    });
    const managed = life.managed || {};
    return {
      supported: true,
      state: life.state || "UNKNOWN",
      tone: stateTone[life.state] || TONE.IDLE,
      portState: life.port_state || null,
      listenerPid: life.listener_pid || null,
      detail: life.detail || "",
      ownershipVerdict: managed.verdict || null,
      ownershipReason: managed.reason || "",
      checks: (managed.checks || []).map((c) => ({ ...c,
                                                   tone: c.ok ? TONE.OK : TONE.BAD })),
      profile: life.profile || null,
      buttons,
      reason: life.reason || "",
    };
  }

  function deriveCoordinatorPosture(coord) {
    const c = coord || {};
    if (c.state === "AVAILABLE")
      return { label: "AVAILABLE", tone: TONE.OK,
               detail: c.endpoint + " is free for the coordinator" };
    if (c.conflict)
      return { label: "OCCUPIED", tone: TONE.BAD, detail: c.conflict_reason || "" };
    return { label: "OCCUPIED", tone: TONE.LIVE,
             detail: "held by the engaged SUPERBRAIN coordinator (" +
                     (c.superbrain_state || "?") + ")" };
  }

  /* ==================== PREFLIGHT ==================== */

  const PREFLIGHT_TONE = { OK: TONE.OK, FAILED: TONE.BAD, UNKNOWN: TONE.IDLE };

  function derivePreflight(pf) {
    const p = pf || {};
    const rows = (p.checks || []).map((c) => ({
      group: c.group,
      name: c.name,
      node: c.node,
      state: c.state,
      tone: PREFLIGHT_TONE[c.state] || TONE.IDLE,
      detail: c.detail,
      advisory: c.severity === "ADVISORY",
      remedy: c.remedy || null,
    }));
    return {
      ready: !!p.ready,
      headline: p.headline || "—",
      subhead: p.subhead || "",
      tone: p.ready ? TONE.OK : TONE.WARN,
      rows,
      blocking: rows.filter((r) => !r.advisory && r.state !== "OK"),
      advisory: rows.filter((r) => r.advisory && r.state !== "OK"),
      offers: (p.restore_offers || []),
      counts: p.counts || {},
    };
  }

  /* Rail instrument: how much of the lab is actually AUTHENTICATED, which is
     a stricter question than how much of it is reachable. */
  function deriveReinsAuthSummary(opsState) {
    const s = opsState || {};
    const nodes = s.nodes || [];
    const authed = nodes.filter((n) => (n.reins || {}).state === "AUTHENTICATED").length;
    const failing = nodes.filter((n) => (n.reins || {}).state === "AUTH_FAILED").length;
    const stale = nodes.filter((n) => n.freshness === "STALE").length;
    return {
      authenticated: authed,
      total: nodes.length,
      label: authed + "/" + (nodes.length || "–"),
      tone: nodes.length && authed === nodes.length ? TONE.OK
          : failing ? TONE.BAD : nodes.length ? TONE.WARN : TONE.IDLE,
      authFailures: failing,
      staleReadings: stale,
    };
  }

  /* ---------------- Phase 6.7 — SUPERBRAIN model manager ----------------
     All switch/catalog vocabulary lives HERE. app.js renders these derived
     values and never re-derives them. */

  const SUPERBRAIN_SWITCH_STATES = ["IDLE", "VALIDATING", "STOPPING", "LOADING",
                                    "ASSEMBLING", "READY", "ERROR", "ROLLING_BACK"];
  const SUPERBRAIN_SWITCH_LIVE = ["VALIDATING", "STOPPING", "LOADING",
                                  "ASSEMBLING", "ROLLING_BACK"];

  /* deriveSuperbrainSwitch(sw) -> {state, show, live, tone, line, rollback}
     The honesty rules are enforced in the derivation itself: a live state is
     never given the ok tone, so LOADING/ASSEMBLING cannot be dressed up as
     READY; a failed switch carries its actual error and the recorded
     rollback outcome, verbatim. */
  function deriveSuperbrainSwitch(sw) {
    const s = sw || {};
    const state = SUPERBRAIN_SWITCH_STATES.includes(s.state) ? s.state : "IDLE";
    const live = SUPERBRAIN_SWITCH_LIVE.includes(state);
    const target = s.target_model || "?";
    let tone = "idle", line = "", rollback = null;
    if (state === "IDLE") return { state, show: false, live, tone, line, rollback };
    if (live) {
      tone = "live";
      if (state === "ASSEMBLING") {
        const stages = (s.assembly_stages || []).length;
        const elapsed = s.assembly_elapsed_s != null ? " · " + s.assembly_elapsed_s + "s" : "";
        line = "MODEL SWITCH · ASSEMBLING → " + target + " · " + stages +
               "/8 observed stages" + elapsed + " — minutes, not seconds";
      } else if (state === "ROLLING_BACK") {
        line = "MODEL SWITCH · ROLLING BACK — restoring the previous " +
               "configuration after: " + (s.error || "failure");
      } else {
        line = "MODEL SWITCH · " + state + " → " + target;
      }
    } else if (state === "READY") {
      tone = "ok";
      line = "✓ MODEL SWITCH COMPLETE — " + target + " loaded with verified placement";
    } else {
      tone = "bad";
      line = "✗ MODEL SWITCH FAILED — " + (s.error_code || "ERROR") + ": " + (s.error || "");
      const rb = s.rollback || {};
      rollback = !rb.attempted
        ? { text: rb.detail || "rollback not attempted", tone: "idle" }
        : rb.succeeded
          ? { text: "rollback: " + (rb.detail || "previous configuration restored"), tone: "ok" }
          : { text: "rollback FAILED: " + (rb.detail || "see switch record"), tone: "bad" };
    }
    return { state, show: true, live, tone, line, rollback };
  }

  /* deriveSuperbrainLibraryEntry(m, switchLive) -> one catalog row.
     Availability comes from the backend's live file probe and is repeated,
     never re-derived; `loadable` is false whenever loading could lie. */
  function deriveTaskDisplay(job) {
    const t = job.task_result || {};
    const a = t.final_answer || t.fallback_answer || t.partial_answer;
    const selection = t.selection || {};
    const streaming = !["COMPLETE", "FAILED", "INTERRUPTED"].includes(job.state);
    const warnings = [...(t.warnings || [])];
    if (a?.partial) warnings.push("Partial output — not a completed answer.");
    if (t.failure) warnings.push(t.failure);
    return {
      identity: selection.node ? `Answering on ${selection.model || "model identity unknown"} / ${selection.node}${selection.runtime ? " · " + selection.runtime : ""}` : "Selecting a suitable warm model…",
      reason: selection.reason || "Only models with current residence and identity evidence are eligible.",
      text: streaming ? (job.stream_text || t.primary_answer?.text || "") : (a?.text || "No useful answer was produced."),
      partial: !!a?.partial, streaming, warnings
    };
  }

  function deriveSuperbrainLibraryEntry(m, switchLive) {
    const e = m || {};
    const stamp = e.availability === "MISSING_FILES"
      ? { label: "MISSING FILES", tone: "bad" }
      : e.readiness?.askable === true
        ? { label: "READY", tone: "ok" }
        : e.readiness?.installed === true ? { label: "INSTALLED · NOT ASKABLE", tone: "idle" } : { label: "UNKNOWN", tone: "idle" };
    const minds = (e.required_minds || []).length;
    const meta = [e.quantization, e.parameters,
      e.layer_count != null ? e.layer_count + " layers" : null,
      e.tensor_split ? "split " + e.tensor_split : null,
      minds ? minds + " machines" : null,
      e.context ? "ctx " + e.context : null].filter(Boolean).join(" · ");
    const why = !e.selectable ? (e.unselectable_reason || "not selectable")
      : e.availability === "MISSING_FILES" ? (e.availability_detail || "files missing")
      : switchLive ? "a model switch is already in progress" : "";
    // Lifecycle status — the model's ROLE, distinct from file availability.
    // Experimental is deliberately NOT styled as an error; an audition-
    // verified alternate is a first-class, selectable choice.
    const statusBadge = {
      "production": { label: "PRODUCTION", tone: "ok",
                      title: "Production default Superbrain model" },
      "historical-record": { label: "EXPERIMENTAL · HISTORICAL RECORD", tone: "info",
                      title: "Catalog record only; inspect its provenance. Current verification is separate." },
      "experimental-verified": { label: "EXPERIMENTAL · HISTORICAL CATALOG CLAIM",
                      tone: "info",
                      title: "Legacy catalog claim; may represent file staging only. Current readiness is separate." },
      "unverified": { label: "UNVERIFIED", tone: "idle",
                      title: "No audition on record yet" },
    }[e.status] || { label: "UNVERIFIED", tone: "idle", title: "" };
    return {
      stamp, meta, why, statusBadge,
      marker: e.readiness?.resident === true ? "● RESIDENT" : e.configured_active ? "SELECTED PRESET" : "",
      markerOn: e.readiness?.askable === true,
      showLoad: !e.loaded,
      loadable: !!e.selectable && e.readiness?.installed === true && !switchLive,
      showAvailabilityDetail: !!(e.availability_detail && e.availability !== "READY"),
    };
  }

  /* ---------------- TRAINING Phase 1 — dataset curation vocabulary -------
     All record/dataset wording lives HERE; app.js only paints it. */

  const TRAINING_RECORD_TONES = {
    EXTRACTED: { label: "EXTRACTED", tone: "idle",
                 note: "awaiting review — cannot enter a dataset" },
    INCLUDED: { label: "INCLUDED", tone: "ok",
                note: "reviewed and eligible for dataset builds" },
    EXCLUDED: { label: "EXCLUDED", tone: "warn",
                note: "explicitly excluded by review" },
    REVOKED: { label: "REVOKED", tone: "bad",
               note: "its source was withdrawn — permanently out" },
  };

  function deriveTrainingRecordStatus(status) {
    return TRAINING_RECORD_TONES[status] ||
      { label: String(status || "?"), tone: "idle", note: "" };
  }

  /* deriveTrainingDatasetRow(ds) -> gate line for a frozen dataset version.
     TAINTED dominates; then the explicit inspection ACK; then ready. The
     "gate" here is readiness for FUTURE training validation — no trainer
     exists yet, and this wording never implies one does. */
  function deriveTrainingDatasetRow(ds) {
    const d = ds || {};
    if (d.tainted) {
      return { tone: "bad", gate: "TAINTED",
               note: "built from a source that was later revoked — rebuild" };
    }
    const ack = d.inspection && d.inspection.acknowledged_at;
    if (!ack) {
      return { tone: "warn", gate: "AWAITING INSPECTION ACK",
               note: "sampling is read-only; the gate is the explicit acknowledgement" };
    }
    return { tone: "ok", gate: "INSPECTED",
             note: "acknowledged by " + (d.inspection.by || "?") };
  }

  /* ---------------- TRAINING Phase 2 — job vocabulary -------------------
     States mirror adapters/training_jobs.py. Live states never get the ok
     tone, and the progress line is built ONLY from trainer-emitted evidence:
     no percent exists unless the trainer announced total_steps itself. */

  const TRAINING_JOB_TONES = {
    DRAFT: { tone: "idle", note: "spec being edited — nothing reserved" },
    VALIDATING: { tone: "live", note: "checking dataset, node and fit" },
    PREPARING: { tone: "live", note: "handing the typed payload to the node executor" },
    TRAINING: { tone: "live", note: "trainer process alive on the node" },
    EVALUATING: { tone: "live", note: "collecting and hashing artifacts" },
    COMPLETE: { tone: "ok", note: "finished with evidence — not necessarily good; see evaluation" },
    ERROR: { tone: "bad", note: "failed — the actual error is recorded" },
    CANCELING: { tone: "warn", note: "cancel sent — waiting for the confirmed process exit" },
    CANCELED: { tone: "idle", note: "process confirmed exited after cancel" },
  };

  function deriveTrainingJobState(state) {
    const m = TRAINING_JOB_TONES[state] || { tone: "idle", note: "" };
    return { label: String(state || "?"), tone: m.tone, note: m.note,
             live: m.tone === "live" || state === "CANCELING" };
  }

  function deriveTrainingJobProgress(job) {
    const j = job || {};
    const e = j.last_event;
    if (j.stalled) {
      return { line: "STALLED — the trainer process is alive but has emitted "
                     + "no events; investigate before trusting it", tone: "warn" };
    }
    if (!e) {
      return { line: "no trainer events yet", tone: "idle" };
    }
    if (e.event === "step") {
      let line = "step " + e.step + (j.total_steps ? "/" + j.total_steps : "");
      if (typeof e.loss === "number") line += " · loss " + e.loss.toFixed(3);
      if (typeof e.tokens_per_s === "number") line += " · " + e.tokens_per_s + " tok/s";
      return { line, tone: "live" };
    }
    if (e.event === "checkpoint") {
      return { line: "checkpoint at step " + e.step, tone: "live" };
    }
    if (e.event === "total_steps") {
      return { line: "trainer announced " + e.total + " total steps", tone: "live" };
    }
    return { line: String(e.text || e.event || ""), tone: "idle" };
  }

  /* ---------------- PROJECTS Phase 1 — assets, folders, context --------- */

  /* deriveProjectAssetRow(asset, visionAvailable) -> stamp + note. Honesty
     rules live here: unsupported formats say so; images without a vision
     route carry VISION BACKEND UNAVAILABLE; removed assets are dimmed. */
  function deriveProjectAssetRow(asset, visionAvailable) {
    const a = asset || {};
    if (a.removed) {
      return { tone: "idle", label: "REMOVED",
               note: "record kept for request evidence", selectable: false };
    }
    if (a.asset_kind === "image") {
      return visionAvailable
        ? { tone: "ok", label: "IMAGE", note: "vision route available",
            selectable: true }
        : { tone: "warn", label: "VISION BACKEND UNAVAILABLE",
            note: "no worker declares the vision modality — selecting this " +
                  "image makes requests refuse honestly", selectable: true };
    }
    const extraction = a.extraction || {};
    if (a.asset_kind === "text" && extraction.supported) {
      return { tone: "ok", label: "TEXT", note: "context-eligible",
               selectable: true };
    }
    if (a.asset_kind === "document") {
      if (extraction.supported) {
        return { tone: "ok",
                 label: String(extraction.format || "DOC").toUpperCase(),
                 note: "extracted by " + (extraction.extractor || "?") +
                       (extraction.pages ? " · " + extraction.pages + " pages" : "") +
                       (extraction.title ? " · “" + extraction.title + "”" : ""),
                 selectable: true };
      }
      // honest extraction failures carry their own code (NO_TEXT_LAYER,
      // EXTRACTOR_UNAVAILABLE, …) — repeated, never re-derived
      return { tone: "warn", label: extraction.code || "NOT EXTRACTED",
               note: extraction.reason || "extraction failed",
               selectable: true };
    }
    return { tone: "idle", label: "UNSUPPORTED",
             note: extraction.reason || "no extractor yet",
             selectable: true };  // selectable so the refusal is loud, not hidden
  }

  function deriveProjectFolderRow(folder) {
    const f = folder || {};
    const scan = f.last_scan;
    return {
      tone: scan ? "ok" : "idle",
      label: "LIVE",
      note: scan
        ? scan.files + " files inventoried · " + scan.hashed + " hashed · " +
          "rescan is explicit"
        : "never scanned — scanning is an explicit act",
    };
  }

  /* ---------------- TRAINING productization + MODEL LAB (final push) ---- */

  /* derivePipelineStage(stage) -> post-training pipeline posture. Vocabulary
     (MERGING/GGUF_CONVERTING/EXPORTED/…_FAILED) lives only here. */
  function derivePipelineStage(stage) {
    const s = String(stage || "");
    if (s.endsWith("_FAILED")) {
      return { tone: "bad", label: s,
               note: "failed at this stage; earlier artifacts preserved" };
    }
    if (s === "EXPORTED") {
      return { tone: "ok", label: "EXPORTED",
               note: "artifacts hashed; not promoted (promotion is explicit)" };
    }
    if (s === "ADAPTER_READY") {
      return { tone: "idle", label: "ADAPTER READY", note: "no pipeline run yet" };
    }
    return { tone: "live", label: s, note: "in progress" };
  }

  /* deriveTrainingPresetRow(preset) -> a calm one-line description. */
  function deriveTrainingPresetRow(preset) {
    const p = preset || {};
    const base = (p.base_model && (p.base_model.repo || p.base_model.path)) || "—";
    return { tone: p.id === "custom" ? "idle" : "ok",
             label: (p.id || "?").toUpperCase(),
             note: p.id === "custom" ? "operator supplies every field"
                                     : `base ${base}` };
  }

  /* deriveModelLabTargetRow(target) -> identity line pinning what produced a
     number. Superbrain targets show their topology. */
  function deriveModelLabTargetRow(target) {
    const t = target || {};
    if (t.kind === "superbrain") {
      return { tone: "ok", label: "SUPERBRAIN",
               note: `${(t.topology || []).join("+")} · split ${t.tensor_split || "?"}` };
    }
    if (t.kind === "adapter") {
      return { tone: "ok", label: "BASE+ADAPTER",
               note: `${t.base_model_id || "?"} + ${t.adapter_id || "?"}` };
    }
    if (t.kind === "vision") {
      return { tone: "ok", label: "VISION",
               note: `${t.model_id || "?"} on ${t.node || "?"}` };
    }
    return { tone: "ok", label: "MODEL",
             note: `${t.model_id || "?"} · ${t.quant || "?"} · ${t.node || "?"}` };
  }

  /* deriveAcquisitionState(acq) -> download-manager posture. */
  function deriveAcquisitionState(acq) {
    const a = acq || {};
    switch (a.state) {
      case "AUDITION_READY":
        return { tone: "ok", label: "AUDITION READY",
                 note: `sha ${(a.sha256 || "").slice(0, 12)}… · not selectable` };
      case "FAILED":
        return { tone: "bad", label: "FAILED", note: a.error || "download failed" };
      case "DOWNLOADING":
        return { tone: "live", label: "DOWNLOADING", note: a.repo || "" };
      default:
        return { tone: "idle", label: String(a.state || "?"), note: a.repo || "" };
    }
  }

  /* deriveMemoryTier(row) -> per-node placement tier posture (elastic). */
  function deriveMemoryTier(row) {
    const r = row || {};
    if (r.memory_tier === "CPU-OFFLOAD") {
      return { tone: "warn", label: "CPU-OFFLOAD",
               note: "host-RAM spill; decode drops sharply" };
    }
    if (r.memory_tier === "UNIFIED") {
      return { tone: "ok", label: "UNIFIED", note: "shared GPU/RAM" };
    }
    return { tone: "ok", label: "GPU-RESIDENT", note: "" };
  }

  /* ---------------- PROJECTS Phase 5 — conversations + search ----------- */

  /* deriveConversationRow(conversation) -> list-row posture. Calm by
     default: a title and freshness; archived rows say so and dim. */
  function deriveConversationRow(conversation) {
    const c = conversation || {};
    if (c.archived) {
      return { tone: "idle", label: "ARCHIVED",
               note: (c.message_count || 0) + " message(s) · read-only until unarchived" };
    }
    return { tone: "ok", label: "OPEN",
             note: (c.message_count || 0) + " message(s)" };
  }

  /* deriveMessageStamp(message) -> per-message posture. The request state
     vocabulary (ANSWERED / FAILED / REFUSED / UNRESOLVED_RESTART /
     SUBMITTED) is honest and lives ONLY here. */
  function deriveMessageStamp(message) {
    const m = message || {};
    if (m.role === "assistant") {
      return { tone: "ok", label: "AI RESPONSE",
               note: (m.worker || "?") + " · " + (m.model || "?") };
    }
    const request = m.request || {};
    switch (request.state) {
      case "ANSWERED":
        return { tone: "ok", label: "ANSWERED", note: "" };
      case "SUBMITTED":
        return { tone: "live", label: "WAITING",
                 note: "job " + (request.job_id || "?") + " in flight" };
      case "REFUSED":
        return { tone: "warn", label: "REFUSED",
                 note: (request.code || "") + " — " + (request.detail || "") };
      case "FAILED":
      case "INTERRUPTED":
        return { tone: "bad", label: request.state,
                 note: request.detail || "no answer exists" };
      case "UNRESOLVED_RESTART":
        return { tone: "warn", label: "UNRESOLVED",
                 note: "outcome lost to a restart — no answer was invented; ask again" };
      default:
        return { tone: "idle", label: String(request.state || "UNKNOWN"),
                 note: "" };
    }
  }

  /* deriveSearchResultRow(result) -> provenance line for one hit. Page/line
     provenance is made obvious; LIVE drift from the last scan is flagged. */
  function deriveSearchResultRow(result) {
    const r = result || {};
    const where = r.pages
      ? "pages " + r.pages[0] + "–" + r.pages[1] + " · lines " + r.lines[0] + "–" + r.lines[1]
      : "lines " + (r.lines ? r.lines[0] + "–" + r.lines[1] : "?");
    const terms = Object.keys(r.matched_terms || {}).join(", ");
    return {
      tone: r.differs_from_last_scan ? "warn" : "ok",
      label: r.score != null ? "score " + r.score : "match",
      note: where + (terms ? " · matched: " + terms : "") +
            (r.differs_from_last_scan
              ? " · LIVE file changed since last scan — rescan to refresh"
              : ""),
    };
  }

  /* ---------------- TRAINING Phase 3 — evaluation + registry ------------ */

  /* deriveTrainingEvalRow(run) -> list-row posture. A run with unrated pairs
     shows progress, never a conclusion; verdicts are the only ok/bad claim. */
  function deriveTrainingEvalRow(run) {
    const r = run || {};
    const rated = r.rated || {};
    const verdict = r.verdict;
    if (verdict === "ADOPTED") {
      return { tone: "ok", label: "ADOPTED", line: "verdict recorded" };
    }
    if (verdict === "REJECTED") {
      return { tone: "bad", label: "REJECTED", line: "verdict recorded" };
    }
    if (verdict === "INCONCLUSIVE") {
      return { tone: "idle", label: "INCONCLUSIVE", line: "verdict recorded" };
    }
    const line = "rated " + (rated.done || 0) + "/" + (rated.of || 0) +
      (r.regressions ? " · " + r.regressions + " regression" +
        (r.regressions === 1 ? "" : "s") : "");
    return { tone: rated.done >= rated.of && rated.of ? "warn" : "idle",
             label: "NO VERDICT", line };
  }

  /* deriveTrainingEvalSummary(view) -> the honest tally line. */
  function deriveTrainingEvalSummary(view) {
    const s = (view || {}).summary || {};
    if (!s.complete) {
      return { line: "rated " + ((s.rated || {}).done || 0) + " of " +
                     ((s.rated || {}).of || 0) +
                     " — win counts exist only when every pair is rated or skipped",
               tone: "idle" };
    }
    return { line: "adapter better " + s.adapter_better + " · base better " +
                   s.base_better + " · same " + s.same + " · skipped " + s.skipped,
             tone: s.adapter_better > s.base_better ? "ok" : "warn" };
  }


  /* deriveTrainingHoldout(holdout) -> {kind,label,line,tone,...}
     Slice B: preserve Slice A semantics in the UI.
     kind: valid | failed | unavailable
     Never treat null/missing/non-finite losses as zero or success. */
  function isFiniteLossNumber(v) {
    return typeof v === "number" && Number.isFinite(v);
  }

  function deriveTrainingHoldout(holdout) {
    const h = holdout || {};
    if (h.available === false) {
      return {
        kind: "unavailable",
        label: "Measurement unavailable",
        line: String(h.reason || "holdout metrics unavailable"),
        tone: "idle",
        base_loss: null,
        adapter_loss: null,
        delta: null,
      };
    }
    const err = (typeof h.error === "string") ? h.error.trim() : "";
    const base = (h.base_loss != null) ? h.base_loss : h.base_eval_loss;
    const adapter = (h.adapter_loss != null) ? h.adapter_loss : h.adapter_eval_loss;
    const hasAnyKey = Object.keys(h).length > 0;
    if (!hasAnyKey) {
      return {
        kind: "unavailable",
        label: "Measurement unavailable",
        line: "no holdout recorded yet",
        tone: "idle",
        base_loss: null,
        adapter_loss: null,
        delta: null,
      };
    }
    if (err) {
      return {
        kind: "failed",
        label: "Measurement failed",
        line: err,
        tone: "bad",
        base_loss: isFiniteLossNumber(base) ? base : null,
        adapter_loss: isFiniteLossNumber(adapter) ? adapter : null,
        delta: null,
      };
    }
    const baseOk = isFiniteLossNumber(base);
    const adOk = isFiniteLossNumber(adapter);
    if (!baseOk || !adOk) {
      return {
        kind: "failed",
        label: "Measurement failed",
        line: "holdout losses are missing or non-finite (not a successful measurement)",
        tone: "bad",
        base_loss: baseOk ? base : null,
        adapter_loss: adOk ? adapter : null,
        delta: null,
      };
    }
    let delta = h.delta;
    if (!isFiniteLossNumber(delta)) delta = adapter - base;
    return {
      kind: "valid",
      label: "Valid measurement",
      line: "base " + base + " / adapter " + adapter + " / delta " + delta,
      tone: "ok",
      base_loss: base,
      adapter_loss: adapter,
      delta: delta,
    };
  }

  /* deriveTrainingPeftFiles(adapter) -> whether hashed PEFT files are present. */
  function deriveTrainingPeftFiles(adapter) {
    const files = ((adapter || {}).files) || [];
    const weight = files.find((f) =>
      String((f && f.path) || "").replace(/\\/g, "/").endsWith("adapter_model.safetensors"));
    const config = files.find((f) =>
      String((f && f.path) || "").replace(/\\/g, "/").endsWith("adapter_config.json"));
    return {
      ready: !!(weight && weight.sha256 && config && config.sha256),
      weight: weight || null,
      config: config || null,
    };
  }

  /* deriveTrainingEvalStartPayload(fields) -> POST body; runner ALWAYS executor. */
  function deriveTrainingEvalStartPayload(fields) {
    const f = fields || {};
    return {
      job_id: f.job_id,
      adapter_id: f.adapter_id,
      base_model: f.base_model,
      prompts_version: f.prompts_version == null ? null : f.prompts_version,
      sampling: f.sampling || null,
      by: f.by || "operator",
      runner: "executor",
      node: f.node || null,
    };
  }

  /* deriveTrainingPromoteOffer(adapter) -> whether UI may offer promote.
     Backend remains authoritative; UI must not treat COMPLETE as promotable.
     Prefers typed PEFT registration when adapter PEFT files are present. */
  function deriveTrainingPromoteOffer(adapter) {
    const a = adapter || {};
    if (a.tainted_lineage) {
      return { offer: false, reason: "tainted lineage", export_id: null, peft_register: false };
    }
    if (a.verdict !== "ADOPTED") {
      return {
        offer: false,
        reason: "verdict is not ADOPTED (training COMPLETE alone is not promotable)",
        export_id: null,
        peft_register: false,
      };
    }
    const peftExport = (a.exports || []).find((e) =>
      e && e.id && !e.catalog_id &&
      (e.kind === "peft_adapter" || e.kind === "peft" || e.kind === "peft_bundle"));
    if (peftExport) {
      return {
        offer: true,
        export_id: peftExport.id,
        peft_register: false,
        reason: "ADOPTED with unpromoted PEFT export - backend still gates promotion",
      };
    }
    const exportRow = (a.exports || []).find((e) => e && e.id && !e.catalog_id);
    const peft = deriveTrainingPeftFiles(a);
    if (!exportRow && peft.ready) {
      return {
        offer: true,
        export_id: null,
        peft_register: true,
        reason: "ADOPTED with PEFT files - register typed PEFT then promote (not ENGAGE)",
      };
    }
    if (!exportRow) {
      return { offer: false, reason: "no unpromoted export on record", export_id: null, peft_register: false };
    }
    return {
      offer: true,
      export_id: exportRow.id,
      peft_register: false,
      reason: "ADOPTED with unpromoted export - backend still gates promotion",
    };
  }


  /* deriveTrainingAdapterRow(adapter) -> registry row posture. Taint
     dominates everything. */
  function deriveTrainingAdapterRow(adapter) {
    const a = adapter || {};
    if (a.tainted_lineage) {
      return { tone: "bad", label: "TAINTED LINEAGE",
               note: "a source in this adapter's lineage was revoked — " +
                     "retire it; it cannot be promoted" };
    }
    if (a.verdict === "ADOPTED") {
      return { tone: "ok", label: "ADOPTED", note: "verdict recorded on its evaluation" };
    }
    if (a.verdict === "REJECTED") {
      return { tone: "bad", label: "REJECTED", note: "verdict recorded on its evaluation" };
    }
    return { tone: "idle", label: a.verdict || "UNEVALUATED",
             note: "no verdict yet — evaluate before promoting" };
  }

  function deriveTrainingSourceRow(src) {
    const s = src || {};
    if (s.revoked) {
      return { tone: "bad", label: "REVOKED",
               note: s.revoked_reason || "withdrawn" };
    }
    if (s.extracted_at) {
      return { tone: "ok", label: "EXTRACTED", note: "records created" };
    }
    return { tone: "idle", label: "IMPORTED", note: "snapshot on disk — not yet extracted" };
  }

  /* ---------------- MCP / Tool runtime ---------------------------------
     Calm by default. The UI only PAINTS what /api/mcp reports; it never
     decides callability itself. Experimental/read-only tone, never scary. */

  /* The access VERB a scope grants. Generic and provider-agnostic: the verb is
     the last dotted segment, exactly as the Tool Runtime's grammar defines it
     (mcp.<name>.read | mcp.<name>.write, and the fixed internal read scopes).
     The UI must be able to show that a write-capable tool EXISTS without
     implying anyone may currently use it - that is what `callable` is for. */
  function deriveMcpAccess(scope) {
    const verb = String(scope || "").split(".").pop();
    if (verb === "write") return { verb: "write", label: "WRITE", tone: "warn" };
    if (verb === "read" || verb === "search") {
      return { verb: "read", label: "READ", tone: "ok" };
    }
    return { verb: verb || "unknown", label: (verb || "?").toUpperCase(), tone: "idle" };
  }

  function deriveMcpSummary(state) {
    const s = state || {};
    const tools = s.tools || [];
    const callable = tools.filter((t) => t.callable).length;
    const writeTools = tools.filter((t) => deriveMcpAccess(t.scope).verb === "write");
    const providers = s.providers || [];
    /* Ready = actually usable right now. Faulted = the operator needs to look.
       Both are computed from connection_state, which the API owns; the UI
       invents no state of its own. */
    const READY = ["discovered", "in-process"];
    const FAULTED = ["discovery-failed", "config-error", "sdk-unavailable"];
    const ready = providers.filter((p) => READY.indexOf(p.connection_state) >= 0);
    const faulted = providers.filter((p) => FAULTED.indexOf(p.connection_state) >= 0);
    const health = faulted.length
      ? { label: `${faulted.length} PROVIDER ISSUE${faulted.length > 1 ? "S" : ""}`,
          tone: "bad",
          detail: faulted.map((p) => `${p.id}: ${p.connection_state}`).join(" · ") }
      : !s.enabled
        ? { label: "DORMANT", tone: "idle", detail: "tool runtime disabled" }
        : { label: "HEALTHY", tone: "ok", detail: "" };
    const master = s.enabled
      ? { label: "ENABLED", tone: "ok" }
      : { label: "DISABLED", tone: "idle" };
    return {
      master,
      line: s.enabled
        ? `${callable} of ${tools.length} tool(s) callable`
        : "tool runtime is disabled — every tool is dormant",
      scopes: s.granted_scopes || [],
      knownScopes: s.known_scopes || [],
      scopeShape: s.mcp_scope_shape || "",
      roots: s.allowed_roots || [],
      rootsConfigured: s.allowed_roots_configured || [],
      providers: providers.map((p) => p.id),
      providersConfigured: providers.length,
      providersReady: ready.length,
      providersFaulted: faulted.length,
      providerLine: `${ready.length} of ${providers.length} provider(s) available`,
      health,
      toolCount: tools.length,
      callableCount: callable,
      writeToolCount: writeTools.length,
      writeToolsCallable: writeTools.filter((t) => t.callable).length,
    };
  }

  function deriveMcpToolRow(t) {
    const e = t || {};
    const undiscovered = e.provider_type === "mcp" && e.available === false
      && /not discovered/i.test(e.availability_reason || "");
    const badge = undiscovered
      ? { label: "UNDISCOVERED", tone: "idle" }       // calm: dormant, not broken
      : !e.available
        ? { label: "UNAVAILABLE", tone: "bad" }
        : e.callable
          ? { label: "CALLABLE", tone: "ok" }
          : { label: "DORMANT", tone: "idle" };
    const why = e.callable ? ""
      : !e.available ? (e.availability_reason || "unavailable")
      : !e.scope_granted ? `scope ${e.scope} not granted`
      : !e.enabled ? (e.provider_type === "mcp"
          ? "provider disabled or tool not allowlisted"
          : "not enabled in mcp-config.json")
      : "runtime disabled";
    return {
      id: e.id, scope: e.scope, provider: e.provider,
      providerType: e.provider_type || "internal",
      remoteTool: e.remote_tool || "",
      summary: e.summary, badge, why,
      scopeBadge: { label: e.scope, tone: e.scope_granted ? "ok" : "idle" },
      /* Access verb is independent of whether the scope is GRANTED: a write
         tool must read as write even while dormant, so an operator can see the
         capability exists before deciding to grant it. */
      access: deriveMcpAccess(e.scope),
      paramsSchema: e.params_schema || {},
      params: deriveMcpToolParams(e.params_schema),
    };
  }

  /* Argument schema, flattened for a depth-on-demand view. Handles both shapes
     the runtime produces: the internal {name: {type, required, help}} form and
     a remote server's JSON Schema {properties, required}. */
  function deriveMcpToolParams(schema) {
    const s = schema || {};
    const out = [];
    if (s.properties && typeof s.properties === "object") {
      const req = s.required || [];
      Object.keys(s.properties).forEach((k) => {
        const v = s.properties[k] || {};
        out.push({ name: k, type: v.type || "any",
                   required: req.indexOf(k) >= 0, help: v.description || "" });
      });
      return out;
    }
    Object.keys(s).forEach((k) => {
      const v = s[k];
      if (!v || typeof v !== "object" || Array.isArray(v)) return;
      out.push({ name: k, type: v.type || "any",
                 required: !!v.required, help: v.help || v.description || "" });
    });
    return out;
  }

  /* One MCP provider (or the internal provider) as a calm status row. The
     connection_state comes from the API; the UI never launches anything. */
  function deriveMcpProviderRow(p, tools) {
    const e = p || {};
    const st = e.connection_state || "unknown";
    const map = {
      "in-process":       { label: "IN-PROCESS", tone: "ok" },
      "discovered":       { label: "CONNECTED",  tone: "ok" },
      "not-discovered":   { label: "NOT DISCOVERED", tone: "idle" },
      "disabled":         { label: "DISABLED",   tone: "idle" },
      "discovery-failed": { label: "DISCOVERY FAILED", tone: "bad" },
      "config-error":     { label: "CONFIG ERROR", tone: "bad" },
      "sdk-unavailable":  { label: "SDK MISSING", tone: "bad" },
    };
    const badge = map[st] || { label: st.toUpperCase(), tone: "idle" };
    const server = e.server || {};
    const identity = server.name
      ? `${server.name}${server.version ? " v" + server.version : ""}${server.protocol_version ? " · MCP " + server.protocol_version : ""}`
      : "";
    const why = st === "config-error" ? (e.config_error || "invalid provider config")
      : st === "discovery-failed" ? `${e.last_discovery_code || "failed"}${e.last_discovery_detail ? ": " + e.last_discovery_detail : ""}`
      : st === "sdk-unavailable" ? (e.sdk_reason || "mcp sdk not installed")
      : st === "disabled" ? "enabled=false in mcp-config.json"
      : st === "not-discovered" ? "run discovery to connect and list tools"
      : "";
    const canDiscover = (e.type === "mcp") && e.enabled === true
      && st !== "config-error" && st !== "sdk-unavailable" && e.runtime_enabled === true;
    const allowed = Object.keys(e.allowed_tools || {}).length;
    /* Scopes this provider's tools require, resolved against what is granted.
       The API does not repeat the tool list inside each provider row, so it is
       recomputed here from the state's own tool array - no second source of
       truth, and no provider-specific knowledge. */
    const mine = (tools || []).filter((t) => t && t.provider === e.id);
    const scopeMap = {};
    mine.forEach((t) => {
      if (!t.scope) return;
      if (!scopeMap[t.scope]) {
        scopeMap[t.scope] = { scope: t.scope, granted: !!t.scope_granted,
                              access: deriveMcpAccess(t.scope), tools: 0 };
      }
      scopeMap[t.scope].tools += 1;
    });
    const scopes = Object.keys(scopeMap).sort().map((k) => scopeMap[k]);
    return {
      id: e.id, type: e.type || "internal", transport: e.transport || "",
      // the CONFIGURED flag, distinct from connection_state: a provider can be
      // enabled and not yet discovered, and the operator control acts on this
      enabled: e.enabled === true,
      badge, identity, why, canDiscover,
      serverName: server.name || "", serverVersion: server.version || "",
      protocolVersion: server.protocol_version || "",
      counts: e.type === "mcp"
        ? `${e.discovered_tool_count || 0} discovered · ${allowed} allowed`
        : `${e.discovered_tool_count || 0} tool(s)`,
      discoveredToolCount: e.discovered_tool_count || 0,
      lastDiscovery: e.last_discovery_at || "",
      scopes,
      writeScopes: scopes.filter((s) => s.access.verb === "write"),
    };
  }

  function deriveMcpActivityRow(a) {
    const e = a || {};
    const tone = e.status === "ok" ? "ok"
      : e.status === "refused" ? "warn" : "bad";
    const meta = e.result_meta || {};
    const metaBits = Object.keys(meta).map((k) => `${k}=${meta[k]}`).join(" · ");
    const req = e.requester || {};
    const requester = req.kind === "model" && req.model_id
      ? `model:${req.model_id}` : (req.kind || "?");
    return {
      id: e.invocation_id, at: e.at, tool: e.tool_id, scope: e.scope,
      requester,
      provider: e.provider || "", providerType: e.provider_type || "",
      server: e.server || "",
      status: { label: (e.status || "?").toUpperCase(), tone },
      code: e.code || "", truncated: !!e.truncated, metaBits,
      latency: (e.latency_ms == null) ? "" : `${e.latency_ms}ms`,
    };
  }

  return { MOODS, modelSize, participants, deriveNodeMood,
           deriveSystemHealth, deriveModeStatus, deriveLinkState,
           deriveReinsPosture, deriveReinsWired, deriveStreamDisplay,
           shouldAutoFollow, SUPERBRAIN_STATES, deriveSuperbrainPosture,
           deriveSuperbrainRouting,
           deriveSuperbrainMinds, deriveSuperbrainProgress,
           deriveSuperbrainMetrics, superbrainRenderSignature, formatElapsed,
           /* Phase 6.7 — SUPERBRAIN model manager */
           deriveSuperbrainSwitch, deriveSuperbrainLibraryEntry, deriveTaskDisplay,
           /* TRAINING Phase 1 */
           deriveTrainingRecordStatus, deriveTrainingDatasetRow,
           deriveTrainingSourceRow,
           /* TRAINING Phase 2 */
           deriveTrainingJobState, deriveTrainingJobProgress,
           /* TRAINING Phase 3 */
           deriveTrainingEvalRow, deriveTrainingEvalSummary,
           deriveTrainingAdapterRow, deriveTrainingHoldout,
           deriveTrainingPromoteOffer, deriveTrainingPeftFiles,
           deriveTrainingEvalStartPayload,
           /* PROJECTS Phase 1 */
           deriveProjectAssetRow, deriveProjectFolderRow,
           /* PROJECTS Phase 5 */
           deriveConversationRow, deriveMessageStamp, deriveSearchResultRow,
           /* TRAINING productization + MODEL LAB */
           derivePipelineStage, deriveTrainingPresetRow, deriveModelLabTargetRow,
           deriveAcquisitionState, deriveMemoryTier,
           /* Phase 6.5 — REINS Operations */
           TONE, formatBytes, formatAge,
           deriveMachinePosture, deriveReinsPostureOps, deriveEnginePosture,
           deriveOwnershipPosture, deriveFreshness, deriveLifecycleButtons,
           deriveRestoreOffer, deriveOperationDisplay,
           deriveModelFacts, deriveCatalogOptions, deriveSwitchOffer,
           deriveRpcFacts, deriveRpcLifecycle, deriveCoordinatorPosture,
           derivePreflight,
           deriveReinsAuthSummary,
           /* MCP / Tool runtime */
           deriveMcpSummary, deriveMcpToolRow, deriveMcpActivityRow,
           deriveMcpAccess, deriveMcpToolParams,
           /* MCP Phase 2 — protocol providers */
           deriveMcpProviderRow };
});
