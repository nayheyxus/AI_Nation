/* AI NATION RE LAB R2 — Scrappy the Cyber-Badger, PRE-CASE assistant (frontend).
 *
 * KIMI-owned seam (see TARGET-SELECTION-REVIEW / SCRAPPY coordination notes):
 *   - the pre-case "Ask Scrappy" entry point on the target-selection screen
 *   - reuse of the EXISTING authorized local chat route (POST /api/ask → GET /api/jobs/{id});
 *     Scrappy is a user-facing persona of the already-authorized local model — NOT a new
 *     inference engine, NOT a new chat API, NOT a Case Fabric analyst turn (no investigation
 *     exists yet and none is created here).
 *   - truthful states: a real job request is pending (THINKING), a genuine failure is DEBUGGING
 *     with the real error; no synthetic answers are ever fabricated by this module.
 *   - the drawer is an overlay appended beside the app root; opening/closing it never re-renders
 *     the case form, so selected workflow, typed question/goal, chosen target and (at workbench
 *     convergence) uploaded photographs/registration progress are preserved.
 *   - pre-case messages are NEVER sent to case APIs and are NOT imported into any case record.
 *
 * Artwork: portraits are operator-supplied originals, kept in a PRIVATE WORK asset directory
 * (never committed). Expected at <assetsBase>/scrappy-{normal,thinking,debugging,success,playful}.png
 * relative to this page; a text glyph fallback renders when a portrait is absent, so the UI
 * stays truthful without artwork. Playful is optional nonintrusive decoration.
 */
(function (root) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* Escape first; only these locally generated tags are emitted. No raw HTML,
   * images, links, attributes or executable Markdown extensions are accepted. */
  function formatAnswer(text) {
    function inline(s) { return esc(s).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>'); }
    var out = [], list = null;
    String(text == null ? '' : text).split(/\r?\n/).forEach(function (line) {
      var item = line.match(/^\s*(?:([-*])|\d+[.)])\s+(.+)$/), head = line.match(/^#{1,4}\s+(.+)$/);
      var type = item ? (item[1] ? 'ul' : 'ol') : null;
      if (list && list !== type) { out.push('</' + list + '>'); list = null; }
      if (type) { if (!list) { list = type; out.push('<' + list + '>'); } out.push('<li>' + inline(item[2]) + '</li>'); }
      else if (head) out.push('<h4>' + inline(head[1]) + '</h4>');
      else if (line.trim()) out.push('<p>' + inline(line) + '</p>');
    });
    if (list) out.push('</' + list + '>');
    return '<div class="rc-safe-answer">' + out.join('') + '</div>';
  }
  function newRegistrationId() {
    var bytes = new Uint8Array(16); root.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    var h = Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    return h.slice(0,8) + '-' + h.slice(8,12) + '-' + h.slice(12,16) + '-' + h.slice(16,20) + '-' + h.slice(20);
  }

  /* ---------------- identity & safety truth (sections 4 & 9 of the charter) ---------------- */
  var PERSONA =
    'You are Scrappy the Cyber-Badger, the friendly pre-case research assistant in the AI Nation ' +
    'RE Lab — the user-facing persona of the existing authorized local model, not a separate ' +
    'inference engine. The operator has not created a case yet; help them understand what they ' +
    'are investigating before one exists. Rules: explain terminology without assuming experience; ' +
    'distinguish observation from hypothesis; explain what a measurement would prove and why it is ' +
    'useful; warn before actions that could damage hardware; admit uncertainty and ask for missing ' +
    'evidence when necessary. Never claim you have inspected a photograph not provided to the ' +
    'model, connected to an instrument (e.g. a Bus Pirate), measured electrical signals, accessed a ' +
    'device (e.g. an IgniteNet CPE), executed hardware commands, or extracted firmware — you have ' +
    'done none of these. You cannot control hardware and you do not start, stop or switch models. ' +
    'This conversation is pre-case assistance: it is not saved as a Case Fabric analyst turn and it ' +
    'is never added to a case record. Keep answers focused: lead with the direct answer, use short ' +
    'numbered steps, aim for roughly 250 words, and offer to go deeper instead of covering everything ' +
    'at once. You cannot see which model or machine runs you; if asked, say the lab shows the actual ' +
    'model and node beneath each answer - never guess.';
  /* Recovery window: the backend's accepted ask deadline is 180 s (warm_task deadline_monotonic);
   * the frontend waits for that plus a small grace for the final status write, never indefinitely. */
  var BACKEND_DEADLINE_MS = 180000;
  var WAIT_MS = BACKEND_DEADLINE_MS + 5000;
  /* R0.1 F1: at most this many unresolved question/job associations are tracked per drawer.
   * At the limit a NEW question is refused explicitly; an unresolved item is never evicted. */
  var LEDGER_MAX = 5;
  var TRUNC_NOTE = '\n\n[Answer stopped early - the model output was truncated; this is not a complete answer. Ask a narrower follow-up for the rest.]';
  function shorten(t, n) { t = String(t == null ? '' : t); return t.length > n ? t.slice(0, n) + '...' : t; }
  var TEACH = {
    beginner: 'Teach mode: BEGINNER — use plain language, define every technical term, and prefer short step-by-step explanations.',
    technical: 'Teach mode: TECHNICAL — be concise; precise terminology is fine, no beginner asides.'
  };
  /* Compact, collapsible entry — never blocks case creation. */
  function renderEntry() {
    return '<button class="rc-scrappy-entry" data-act="ask-scrappy" aria-expanded="false">' +
      '<span class="rc-scrappy-entry-glyph">⾌</span>' +
      '<span class="rc-scrappy-entry-t"><b>ASK SCRAPPY</b> — Not sure where to begin?</span>' +
      '<span class="rc-scrappy-entry-go">Pre-case help · local model →</span></button>';
  }

  var STATES = ['normal', 'thinking', 'debugging', 'success', 'playful'];
  var STATE_LABEL = { normal: 'READY', thinking: 'THINKING', debugging: 'DEBUGGING', success: 'SUCCESS', playful: 'PLAYFUL' };
  function portraitSrc(state, assetsBase) {
    var base = assetsBase == null ? './scrappy-assets' : String(assetsBase);
    if (base.slice(-1) !== '/') base += '/';
    return base + 'scrappy-' + state + '.png';
  }

  /* Per-answer provenance line. Identity comes ONLY from the job's backend metadata
   * (task_result.selection / selection / selected_node) - never from the model's own words. */
  function renderMeta(meta) {
    if (!meta) return '';
    var bits = [];
    if (meta.late) bits.push('late answer recovered after the waiting deadline - answer to: "' + shorten(meta.forQuestion, 80) + '"');
    if (meta.truncated) bits.push('TRUNCATED - not a complete answer');
    var id = meta.identity;
    bits.push(id && (id.model || id.node)
      ? 'model ' + (id.model || 'unreported') + ' on node ' + (id.node || 'unreported') + (id.evidence ? ' (identity: ' + id.evidence + ')' : '')
      : 'model/node not reported by the lab');
    if (meta.jobId) bits.push('job ' + meta.jobId);
    return '<span class="rc-scrappy-meta" data-scrappy-meta="' + (meta.late ? 'late' : 'live') + '">' + esc(bits.join(' | ')) + '</span>';
  }
  function progressLabel(pg) {
    var who = pg.node ? pg.node + ' local model' : 'the local model';
    var secs = pg.at ? ' (' + Math.max(0, Math.round((Date.now() - pg.at) / 1000)) + 's)' : '';
    var st = String(pg.stage || '');
    if (st === 'SENDING') return 'Sending the question to the lab' + secs;
    if (st === 'CHECKING') return 'Reading the existing job - the question is not re-sent' + secs;
    if (st === 'RECEIVED' || st === 'ROUTING') return 'Lab is checking the authorized local model is ready' + secs;
    if (st === 'CALLING_WORKER') return 'Waiting for ' + who + ' to start answering' + secs;
    if (st === 'STREAMING') {
      if (!(pg.chars > 0)) return 'Waiting for the first words from ' + who + secs;   /* no partial text yet */
      return who.charAt(0).toUpperCase() + who.slice(1) + ' is answering - ' + pg.chars + ' characters so far' + secs;
    }
    return 'Lab job state: ' + st + secs;
  }

  /* R0.1 F1: one ledger entry = one submitted question and what is truthfully known about it.
   * Only a recoverable entry (job id known, lab not known to have lost it) offers a read-only
   * "Check for the answer"; exactly ONE entry (the newest recoverable) carries the primary
   * data-scrappy-act="recover", older ones carry "recover-item" - both read only their own job. */
  function agoText(at) { return at ? Math.max(0, Math.round((Date.now() - at) / 1000)) + 's ago' : 'earlier'; }
  function ledgerItem(it, primary) {
    var q = '"' + esc(shorten(it.question, 90)) + '"';
    var job = it.jobId ? ' (job ' + esc(it.jobId) + ')' : '';
    var attrs = ' data-scrappy-item="' + esc(it.localId || '') + '" data-scrappy-class="' + esc(it.classification || 'UNKNOWN') + '"' +
      ' data-scrappy-admission="' + esc(it.admission || 'UNKNOWN') + '"';
    var head, btns = '', hint = '';
    if (it.recoverable) {
      attrs += ' data-scrappy-pending="' + esc(it.jobId) + '"';
      head = it.classification === 'COMPLETE'
        ? 'Your question ' + q + job + ' finished while this view was closed - the answer was not shown here.'
        : 'Your question ' + q + job + ' has no confirmed outcome yet (UNKNOWN).';
      btns = '<button class="rc-btn ghost sm" data-scrappy-act="' + (primary ? 'recover' : 'recover-item') + '" data-arg="' + esc(it.localId || '') + '">Check for the answer</button> ';
      hint = '<span class="rc-faint">Reads the existing job only - the question is never re-sent.</span>';
    } else if (it.classification === 'FAILED') {
      head = 'Your question ' + q + job + ' ended with a confirmed lab failure while this view was closed: ' + esc(it.note || 'FAILED') + '.';
    } else if (it.gone) {
      head = 'The lab no longer has job ' + esc(it.jobId) + ' for your question ' + q + ' - its outcome is UNKNOWN and cannot be read back.';
    } else if (it.admission === 'UNKNOWN') {
      head = 'ADMISSION OUTCOME UNKNOWN for your question ' + q + ' - the lab never confirmed a job id, so there is nothing to read back. It was not re-sent.';
    } else {
      head = 'Your question ' + q + job + ' is still being submitted from an earlier view - no outcome is confirmed yet.';
    }
    if (it.lastObserved && it.lastObserved.state) head += ' LAST OBSERVED: ' + esc(it.lastObserved.state) + ' (' + esc(agoText(it.lastObserved.at)) + ').';
    if (it.lastError) head += it.jobId ? ' Last status check: ' + esc(it.lastError) + ' - current state UNKNOWN.' : ' Last error: ' + esc(it.lastError) + '.';
    var canDismiss = !it.recovering && !(it.active && !it.detached);
    if (canDismiss) btns += '<button class="rc-btn ghost sm" data-scrappy-act="dismiss" data-arg="' + esc(it.localId || '') + '">Dismiss</button> ';
    return '<div class="rc-banner rc-scrappy-rec"' + attrs + '>' + head + ' ' + btns + hint + '</div>';
  }

  function renderDrawer(view) {
    view = view || {};
    var state = STATES.indexOf(view.state) >= 0 ? view.state : 'normal';
    var msgs = Array.isArray(view.messages) ? view.messages : [];
    var teach = view.teach === 'technical' ? 'technical' : 'beginner';
    var body = msgs.length
      ? msgs.map(function (m) {
          return '<div class="rc-scrappy-msg ' + (m.who === 'you' ? 'you' : 'scrappy') + '">' +
            '<span class="rc-scrappy-who">' + (m.who === 'you' ? 'YOU' : 'SCRAPPY') + '</span>' +
            (m.who === 'you' ? '<p>' + esc(m.text) + '</p>' : formatAnswer(m.text)) + (m.who === 'you' ? '' : renderMeta(m.meta)) + '</div>';
        }).join('')
      : '<div class="rc-scrappy-empty">Ask anything — “Is this Hardware or Software?”, “What is UART?”, ' +
        '“How do I find firmware on a circuit board?”, “What should I photograph before starting?”</div>';
    var err = view.error ? '<div class="rc-banner rc-warn rc-scrappy-err">' + esc(view.error) + '</div>' : '';
    /* Live progress ONLY from the real job contract (GET /api/jobs/{id}: state, stream_text). */
    var prog = '';
    if (state === 'thinking' && view.progress) {
      prog = '<div class="rc-scrappy-prog" data-scrappy-progress="' + esc(view.progress.stage || '') + '">' +
        '<span class="rc-faint">' + esc(progressLabel(view.progress)) + '</span>' +
        (view.progress.partial ? '<p class="rc-scrappy-partial" data-scrappy-partial="1"><b>Partial - still generating:</b> ' + esc(view.progress.partial) + '</p>' : '') +
        '</div>';
    }
    /* R0.1 F1: every unresolved question/job association is listed; none replaces another.
     * The question is never re-sent automatically or by any of these actions. */
    var rec = '';
    var led = Array.isArray(view.ledger) ? view.ledger
      : (view.pending ? [{ localId: '', jobId: view.pending.jobId, question: view.pending.question, classification: 'UNKNOWN', admission: 'KNOWN', recoverable: true }] : []);
    if (led.length && state !== 'thinking') {
      var newest = null;
      for (var li = led.length - 1; li >= 0; li--) { if (led[li].recoverable) { newest = led[li]; break; } }
      rec = '<div class="rc-scrappy-ledger" data-scrappy-ledger="' + led.length + '">' +
        (led.length > 1 ? '<span class="rc-faint">Older questions stay listed here until you check or dismiss them - a new question never replaces them (' +
          led.length + ' of ' + LEDGER_MAX + ').</span>' : '') +
        led.slice().reverse().map(function (it) { return ledgerItem(it, it === newest); }).join('') + '</div>';
    }
    var statusLine = state === 'thinking'
      ? '<span class="rc-faint">Asking the local lab… a real request is pending.</span>'
      : state === 'debugging'
        ? '<span class="rc-faint">That didn’t work. The lab may be unavailable — nothing was faked.</span>'
        : '<span class="rc-faint">Pre-case help only — answers are not added to any case record.</span>';
    return '' +
      '<div class="rc-scrappy-drawer" role="dialog" aria-label="Ask Scrappy — pre-case help">' +
        '<div class="rc-scrappy-h">' +
          /* Unified R0: when the host supplies the Living Avatar (view.avatarSlot) NO image URL is
           * emitted - no automatic private-artwork lookup; the avatar shows committed fallback art or
           * operator-selected local File art only. Without a host avatar the R2 markup is unchanged. */
          (view.avatarSlot
            ? '<span class="rc-scrappy-avatar-slot" data-scrappy-avatar-slot="1"></span>'
            : '<img class="rc-scrappy-portrait" data-scrappy-state="' + state + '" src="' + esc(portraitSrc(state, view.assetsBase)) + '" alt="" ' +
              'onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'grid\'">' +
              '<span class="rc-scrappy-glyph" style="display:none">⾌</span>') +
          '<span class="rc-scrappy-id"><b>Scrappy the Cyber-Badger</b>' +
            '<span class="rc-scrappy-sub">friendly pre-case research assistant · local model</span></span>' +
          '<span class="rc-st ' + (state === 'debugging' ? 'rc-unk' : state === 'success' ? 'rc-obs' : 'rc-der') + '">' +
            '<i>' + (state === 'debugging' ? '⊘' : state === 'success' ? '■' : state === 'thinking' ? '▶' : '◫') + '</i>' + STATE_LABEL[state] + '</span>' +
          '<button class="rc-scrappy-x" data-scrappy-act="close" aria-label="Close Scrappy">✕</button>' +
        '</div>' +
        '<div class="rc-scrappy-teach" role="group" aria-label="Explanation level">' +
          '<span class="rc-scrappy-teach-k">Explanation level:</span>' +
          '<button class="rc-scrappy-tog' + (teach === 'beginner' ? ' on' : '') + '" data-scrappy-act="teach" data-arg="beginner">Beginner</button>' +
          '<button class="rc-scrappy-tog' + (teach === 'technical' ? ' on' : '') + '" data-scrappy-act="teach" data-arg="technical">Technical</button>' +
          '<span class="rc-faint">Saved in this browser; included as guidance in your next question.</span>' +
        '</div>' +
        '<div class="rc-scrappy-msgs">' + body + prog + '</div>' + err + rec + statusLine +
        '<div class="rc-scrappy-composer">' +
          '<textarea id="rc-scrappy-q" class="rc-inp" maxlength="4000" placeholder="Ask Scrappy about your target…"' +
            (state === 'thinking' ? ' disabled' : '') + '>' + esc(view.draft || '') + '</textarea>' +
          '<button class="rc-send" data-scrappy-act="send"' + (state === 'thinking' ? ' disabled' : '') + '>Ask</button>' +
        '</div>' +
      '</div>';
  }

  function buildPrompt(question, teach, exact) {
    var t = TEACH[teach] || TEACH.beginner;
    var text = String(question == null ? '' : question);
    return PERSONA + '\n\n' + t + '\n\nOperator question: ' + (exact === true ? text : text.trim());
  }

  /* ---------------- client: EXISTING authorized route, no investigation id ----------------
   * Async P0 hardening (Astra hold):
   *  - every fetch attempt has its own deadline (attemptMs, abort-driven) and the whole
   *    ask has an explicit overall deadline (timeoutMs) — a hung transport can never leave
   *    the caller pending;
   *  - every adopted response is shape-validated (object, job_id string, state string);
   *    malformed JSON, missing fields and unexpected shapes fail bounded, never hang;
   *  - outcomes are classified: `confirmed:true` only when the backend definitely answered
   *    (job FAILED/INTERRUPTED, empty-answer COMPLETE, 4xx on POST); transport/timeout/
   *    malformed/5xx are `confirmed:false` — the UI must not present them as backend verdicts;
   *  - ask() NEVER rejects and NEVER auto-retries a possibly-admitted request;
   *  - late responses from expired attempts are swallowed (each attempt settles once). */
  function ScrappyPreClient(opts) {
    opts = opts || {};
    var fetchImpl = opts.fetch || (typeof root.fetch === 'function' ? root.fetch.bind(root) : null);
    if (!fetchImpl) throw new Error('ScrappyPreClient needs a fetch implementation');
    var base = opts.base || '';
    function clampInt(v, lo, hi, dflt) {
      v = parseInt(v, 10);
      if (!isFinite(v)) return dflt;
      return Math.min(hi, Math.max(lo, v));
    }
    var pollMs = clampInt(opts.pollMs, 100, 10000, 400);
    var timeoutMs = clampInt(opts.timeoutMs, 500, 300000, WAIT_MS);  /* explicit overall deadline (backend 180 s + grace) */
    var attemptMs = clampInt(opts.attemptMs, 500, 60000, 8000);     /* per-request deadline */

    /* R0.1 F3: a response is only "read" once its BODY has been consumed. The body is parsed
     * from the text acquired inside the same bounded attempt (see timedFetch). */
    function j(r) {
      try { return Promise.resolve(JSON.parse(r.raw)); } catch (e) { return Promise.resolve(null); }   /* null = malformed */
    }
    function errText(e) { return e && e.message ? e.message : String(e); }
    /* One fetch attempt, bounded END TO END (headers AND body). Resolves (never rejects) with:
     *   {res: <Response>, raw: <body text>} - headers and the complete body arrived in time
     *   {transport: CODE, message[, status]} - rejected, or the deadline hit before headers
     *     (ATTEMPT_TIMEOUT) or after headers but before the body finished (BODY_TIMEOUT), or
     *     the body could not be read (BODY_UNREADABLE). A late body is ignored. */
    function timedFetch(url, init, ms) {
      var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var init2 = ctl ? Object.assign({}, init || {}, { signal: ctl.signal }) : (init || {});
      return new Promise(function (resolve) {
        var settled = false, status = null;
        var timer = null;
        function end(x) { if (settled) return; settled = true; if (timer) clearTimeout(timer); resolve(x); }
        timer = setTimeout(function () {
          if (settled) return;
          var hdrs = status;
          settled = true;
          try { if (ctl) ctl.abort(); } catch (e) { }
          resolve(hdrs != null
            ? { transport: 'BODY_TIMEOUT', status: hdrs, message: 'Outcome unknown - the lab sent HTTP ' + hdrs + ' headers but the response body did not finish before the attempt deadline; its content is unknown.' }
            : { transport: 'ATTEMPT_TIMEOUT', message: 'Outcome unknown - no response was received before the attempt deadline; the request may have been received.' });
        }, ms);
        fetchImpl(url, init2).then(function (res) {
          if (settled) return;                       /* late response from an expired attempt: rejected */
          status = res && typeof res.status === 'number' ? res.status : 0;
          var body;
          try { body = res.text(); } catch (e) { body = Promise.reject(e); }
          Promise.resolve(body).then(function (raw) {
            end({ res: res, raw: typeof raw === 'string' ? raw : String(raw == null ? '' : raw) });
          }, function (e) {
            end({ transport: 'BODY_UNREADABLE', status: status, message: 'Outcome unknown - the lab sent HTTP ' + status + ' but the response body could not be read: ' + errText(e) });
          });
        }, function (e) {
          if (settled) return;
          var aborted = ctl && ctl.signal && ctl.signal.aborted;
          end({
            transport: aborted ? 'ATTEMPT_TIMEOUT' : 'TRANSPORT',
            /* K1: a lost response NEVER proves non-admission - the backend may have accepted
             * the request before the connection dropped. State the outcome as unknown. */
            message: aborted
              ? 'Outcome unknown - no response was received before the attempt deadline; the request may have been received.'
              : 'Outcome unknown - the request may have been received by the lab, but the response was lost: ' + errText(e)
          });
        });
      });
    }
    var ADMISSION_UNKNOWN = 'ADMISSION OUTCOME UNKNOWN - no job id was confirmed. ';
    function isObj(b) { return !!b && typeof b === 'object' && !Array.isArray(b); }
    function msg(b, res) { return (b && (b.detail || b.message)) || ('HTTP ' + res.status); }
    /* Model/node identity from backend metadata only (never the model's self-description). */
    function selectionOf(job) {
      var tr = isObj(job.task_result) ? job.task_result : null;
      var s = (tr && isObj(tr.selection)) ? tr.selection : (isObj(job.selection) ? job.selection : null);
      if (!s && !job.selected_node) return null;
      return { node: (s && s.node) ? String(s.node) : (job.selected_node ? String(job.selected_node) : null),
        model: (s && s.model) ? String(s.model) : null,
        evidence: (s && s.identity_evidence) ? String(s.identity_evidence) : null };
    }
    function finishReason(job) {
      var r = isObj(job.result) ? job.result : {};
      var m = isObj(job.stream_metrics) ? job.stream_metrics : {};
      return r.finish_reason || m.finish_reason || null;
    }
    function partialText(job) {
      var tr = isObj(job.task_result) ? job.task_result : {};
      var pa = isObj(tr.partial_answer) ? tr.partial_answer.text : null;
      return (typeof job.stream_partial_text === 'string' && job.stream_partial_text) || (typeof pa === 'string' && pa) || '';
    }
    /* One job-status body -> terminal outcome {done:true, r} or progress {done:false, progress}. */
    function classify(job, jobId) {
      var st = String(job.state == null ? '' : job.state).toUpperCase();
      var identity = selectionOf(job);
      if (st === 'COMPLETE') {
        var ans = (isObj(job.result) && typeof job.result.answer === 'string' && job.result.answer)
          || (typeof job.stream_text === 'string' && job.stream_text) || '';
        if (!String(ans).trim()) {
          return { done: true, r: { ok: false, code: 'EMPTY_ANSWER', confirmed: true, jobId: jobId, message: 'The job completed but produced no usable answer.' } };
        }
        var cut = !!(isObj(job.result) && job.result.possibly_truncated) || finishReason(job) === 'length';
        return { done: true, r: { ok: true, answer: ans, jobId: jobId, truncated: cut, identity: identity } };
      }
      if (st === 'INTERRUPTED') {
        /* The backend preserves truncated/interrupted output as partial text: show it, labelled. */
        var part = partialText(job);
        if (String(part).trim()) return { done: true, r: { ok: true, answer: part, jobId: jobId, truncated: true, partial: true, identity: identity } };
        return { done: true, r: { ok: false, code: 'INTERRUPTED', confirmed: true, jobId: jobId,
          message: (typeof job.error === 'string' && job.error) || 'The ask job ended as INTERRUPTED.' } };
      }
      if (st === 'FAILED') {
        return { done: true, r: { ok: false, code: 'FAILED', confirmed: true, jobId: jobId,
          message: (typeof job.error === 'string' && job.error) || 'The ask job ended as FAILED.' } };
      }
      if (!st) return { done: true, r: { ok: false, code: 'MALFORMED', confirmed: false, jobId: jobId, message: 'The job status response was missing its state.' } };
      var text = typeof job.stream_text === 'string' ? job.stream_text : '';
      return { done: false, progress: { jobId: jobId, stage: st, node: identity && identity.node,
        chars: text.length, partial: st === 'STREAMING' ? text : '' } };
    }
    function note(hooks, name, arg) {
      if (hooks && typeof hooks[name] === 'function') { try { hooks[name](arg); } catch (e) { } }
    }

    function ask(question, teach, signal, hooks, exact) {
      var prompt = buildPrompt(question, teach, exact);
      var started = Date.now();
      var knownJob = null;   /* once the backend admitted the ask, every outcome carries its job id */
      function aborted() { return !!signal && !!signal.aborted; }
      function abortedResult() {
        return { ok: false, code: 'ABORTED', confirmed: false, message: 'The question was cancelled before a confirmed outcome.' };
      }
      var init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ prompt: prompt, mode: 'X1_ONLY', tools: false }) };
      /* Hard overall cap: the deadline bounds the ENTIRE ask (POST + all polling), even while a
       * fetch attempt is still in flight. Anything settling after it is a late response and is
       * rejected by the settled guard. */
      return new Promise(function (resolve) {
        var settled = false;
        var overall = setTimeout(function () {
          if (settled) return;
          settled = true;
          resolve(timeoutResult());
        }, timeoutMs);
        function done(r) {
          if (settled) return;
          if (r && knownJob && !r.jobId) r.jobId = knownJob;
          settled = true; clearTimeout(overall); resolve(r);
        }
        runAsk().then(done, function (e) {
          done({ ok: false, code: 'UNKNOWN', confirmed: false,
            message: 'The request ended unexpectedly: ' + (e && e.message ? e.message : String(e)) });
        });
      });

      function timeoutResult() {
        return { ok: false, code: 'TIMEOUT', confirmed: false, jobId: knownJob,
          message: 'No confirmed outcome from the local model within ' + Math.round(timeoutMs / 1000) + 's.' +
            (knownJob ? ' The lab may still finish job ' + knownJob + ' - use "Check for the answer"; nothing was re-sent.' : '') };
      }
      function runAsk() {
      return timedFetch(base + '/api/ask', init, attemptMs).then(function (r0) {
        if (aborted()) return abortedResult();
        /* F2: no job id was established - the admission outcome itself is unknown */
        if (r0.transport) return { ok: false, code: r0.transport, confirmed: false, admission: 'UNKNOWN', message: ADMISSION_UNKNOWN + r0.message };
        return j(r0).then(function (b) {
          if (aborted()) return abortedResult();
          if (!r0.res.ok) {
            /* 4xx = the request was examined and refused -> confirmed not admitted; 5xx = unknown */
            var refused = r0.res.status >= 400 && r0.res.status < 500;
            return { ok: false, code: 'HTTP_' + r0.res.status, confirmed: refused, admission: refused ? 'REFUSED' : 'UNKNOWN',
              message: (refused ? '' : ADMISSION_UNKNOWN) + msg(b, r0.res) };
          }
          if (!isObj(b)) return { ok: false, code: 'MALFORMED', confirmed: false, admission: 'UNKNOWN', message: ADMISSION_UNKNOWN + 'The lab returned an unreadable response (invalid JSON).' };
          var jobId = b.job_id;
          if (typeof jobId !== 'string' || !jobId.trim()) {
            return { ok: false, code: 'NO_JOB', confirmed: false, admission: 'UNKNOWN', message: ADMISSION_UNKNOWN + 'The lab accepted the question but returned no usable job id.' };
          }
          knownJob = String(jobId);
          note(hooks, 'onJob', knownJob);
          return poll(knownJob);
        });
      }).catch(function (e) {
        /* the client never rejects: any unexpected fault is an unconfirmed outcome */
        return { ok: false, code: 'UNKNOWN', confirmed: false,
          message: 'The request ended unexpectedly: ' + (e && e.message ? e.message : String(e)) };
      });

      function poll(jobId) {
        if (aborted()) return Promise.resolve(abortedResult());
        if (Date.now() - started > timeoutMs) return Promise.resolve(timeoutResult());
        return timedFetch(base + '/api/jobs/' + encodeURIComponent(jobId), { credentials: 'same-origin' }, attemptMs)
          .then(function (r1) {
            if (aborted()) return abortedResult();
            if (r1.transport) return { ok: false, code: r1.transport, confirmed: false, status: 'UNKNOWN', message: 'Job status UNKNOWN - ' + r1.message };
            return j(r1).then(function (job) {
              if (aborted()) return abortedResult();
              if (!r1.res.ok) return { ok: false, code: 'HTTP_' + r1.res.status, confirmed: false, message: msg(job, r1.res) };
              if (!isObj(job)) return { ok: false, code: 'MALFORMED', confirmed: false, message: 'The job status was unreadable (invalid JSON).' };
              var c = classify(job, jobId);
              if (c.done) return c.r;
              note(hooks, 'onProgress', c.progress);
              /* in-flight states (RECEIVED / ROUTING / CALLING_WORKER / STREAMING / unknown future
               * states): keep polling, bounded by the overall deadline above */
              return new Promise(function (resolve) { setTimeout(function () { resolve(poll(jobId)); }, pollMs); });
            });
          });
      }
      }
    }
    /* Late-answer recovery: READ an already-admitted job (GET only - never POST, never re-send).
     * Bounded by budgetMs (at least one status read). R0.1 F3:
     *  - STILL_RUNNING is returned ONLY when a status body was actually read, parsed and
     *    validated as an in-flight state; it carries lastObserved {state, at} and is worded
     *    as LAST OBSERVED;
     *  - an unreadable status (body timeout / unreadable / malformed / HTTP error / transport)
     *    is an explicit UNKNOWN status read - never "running", never "failed";
     *  - a job the lab no longer knows (404, e.g. after a restart) is UNKNOWN_JOB. */
    function followJob(jobId, budgetMs, hooks) {
      jobId = String(jobId == null ? '' : jobId);
      if (!/^[A-Za-z0-9]{1,32}$/.test(jobId)) {
        return Promise.resolve({ ok: false, code: 'BAD_JOB', confirmed: false, message: 'There is no valid job id to check.' });
      }
      var budget = clampInt(budgetMs, 0, timeoutMs, timeoutMs);
      var begun = Date.now();
      var last = null;   /* last PARSED + VALID in-flight observation */
      function stillRunning() {
        return { ok: false, code: 'STILL_RUNNING', confirmed: false, jobId: jobId, lastObserved: { state: last.state, at: last.at },
          message: 'LAST OBSERVED: job ' + jobId + ' was still running (' + last.state + ') at its last readable status. ' +
            'It is not confirmed finished; nothing was re-sent - check again shortly.' };
      }
      function unknown(code, why) {
        return { ok: false, code: code, confirmed: false, jobId: jobId, status: 'UNKNOWN', lastObserved: last ? { state: last.state, at: last.at } : null,
          message: 'Job status UNKNOWN - ' + why + (last ? ' (LAST OBSERVED: ' + last.state + ')' : '') + ' Nothing was re-sent.' };
      }
      return new Promise(function (resolve) {
        var settled = false;
        var overall = setTimeout(function () {
          finish(last ? stillRunning() : unknown('STATUS_UNKNOWN', 'no readable job status arrived before the check deadline.'));
        }, Math.max(budget, attemptMs + 50));
        function finish(r) { if (settled) return; settled = true; clearTimeout(overall); resolve(r); }
        function step() {
          timedFetch(base + '/api/jobs/' + encodeURIComponent(jobId), { credentials: 'same-origin' }, attemptMs).then(function (r1) {
            if (settled) return;
            if (r1.transport) return finish(unknown(r1.transport, r1.message));
            return j(r1).then(function (job) {
              if (settled) return;
              if (r1.res.status === 404) {
                return finish({ ok: false, code: 'UNKNOWN_JOB', confirmed: false, jobId: jobId,
                  message: 'The lab no longer has job ' + jobId + ' (for example after a Control Center restart). The outcome is unknown; nothing was re-sent.' });
              }
              if (!r1.res.ok) return finish(unknown('HTTP_' + r1.res.status, msg(job, r1.res) + '.'));
              if (!isObj(job)) return finish(unknown('MALFORMED', 'the job status was unreadable (invalid JSON).'));
              var c = classify(job, jobId);
              if (c.done) return finish(c.r.ok || c.r.confirmed ? c.r : unknown(c.r.code || 'MALFORMED', String(c.r.message || '').replace(/^The /, 'the ')));
              last = { state: c.progress.stage, at: Date.now() };
              note(hooks, 'onProgress', c.progress);
              if (Date.now() - begun + pollMs >= budget) return finish(stillRunning());
              setTimeout(step, pollMs);
            });
          }).catch(function (e) {
            finish(unknown('UNKNOWN', 'the status read ended unexpectedly: ' + errText(e) + '.'));
          });
        }
        step();
      });
    }
    return Object.freeze({ ask: ask, followJob: followJob, buildPrompt: buildPrompt, timeoutMs: timeoutMs });
  }

  /* ---------------- overlay mount: never re-renders the case form ---------------- */
  function mount(host, client, opts) {
    opts = opts || {};
    var view = { state: 'normal', messages: [], teach: 'beginner', error: null, draft: '', assetsBase: opts.assetsBase };
    /* Unified R0 (integration adapter, recorded departure from accepted R0.1): an OPTIONAL host
     * presence observer. It only OBSERVES this drawer's own operations (start / progress /
     * settle / invalidate / afterDraw); it can never adopt, re-send or change ledger semantics.
     * Without opts.presence every code path below behaves exactly as accepted R0.1. */
    var presence = (opts.presence && typeof opts.presence === 'object') ? opts.presence : null;
    function pres(name) {
      if (!presence || typeof presence[name] !== 'function') return undefined;
      try { return presence[name].apply(presence, Array.prototype.slice.call(arguments, 1)); } catch (e) { return undefined; }
    }
    view.avatarSlot = !!(presence && presence.avatarSlot);
    try { view.teach = (root.localStorage && root.localStorage.getItem('rc-scrappy-teach')) || 'beginner'; } catch (e) { }
    var el = null, open = false, asking = false, epoch = 0, seq = 0;
    /* R0.1: OPERATION TRACKING is separate from ACTIVE VIEW PRESENTATION.
     *  - view.ledger: bounded list (LEDGER_MAX) of unresolved question/job associations. Each
     *    entry is updated by its own submission/recovery regardless of view epoch (a late
     *    admission still records its job id), but only the CURRENT view epoch may present an
     *    answer. Entries leave the ledger only by a presented outcome or an explicit Dismiss.
     *  - live: the entry the visible view is currently waiting on (null when idle). */
    var live = null;
    view.ledger = [];
    /* Back-compat read-only alias: the newest recoverable entry {jobId, question, at, localId}. */
    Object.defineProperty(view, 'pending', { enumerable: true, configurable: true, get: function () {
      var it = newestRecoverable();
      return it ? { jobId: it.jobId, question: it.question, at: it.submittedAt, localId: it.localId } : null;
    } });
    view.progress = null;

    function newItem(q, at) {
      var it = { localId: 'q' + (++seq) + '-' + at.toString(36), jobId: null, question: q, submittedAt: at,
        admission: 'PENDING', classification: 'UNKNOWN', lastObserved: null, lastError: null, note: null,
        active: true, detached: false, recovering: false, gone: false, removed: false };
      /* explicit recovery is available only for a known job id the lab has not been seen to lose,
       * with no confirmed failure, and not while the visible view is itself waiting on it */
      Object.defineProperty(it, 'recoverable', { enumerable: true, get: function () {
        return !!it.jobId && !it.gone && !it.removed && it.classification !== 'FAILED' && !(it.active && !it.detached);
      } });
      return it;
    }
    function newestRecoverable() {
      for (var i = view.ledger.length - 1; i >= 0; i--) { if (view.ledger[i].recoverable) return view.ledger[i]; }
      return null;
    }
    function find(localId) {
      for (var i = 0; i < view.ledger.length; i++) { if (view.ledger[i].localId === localId) return view.ledger[i]; }
      return null;
    }
    function drop(it) { it.removed = true; view.ledger = view.ledger.filter(function (x) { return x !== it; }); }

    function saveTeach() { try { root.localStorage && root.localStorage.setItem('rc-scrappy-teach', view.teach); } catch (e) { } }
    function draw() {
      if (!el) return;
      el.innerHTML = renderDrawer(view);
      el.style.display = open ? '' : 'none';
      pres('afterDraw', el, open);
    }
    /* Unified R0 LATE-ADMISSION REFRESH (Astra R0.1 non-blocking limitation): when operation data
     * of an entry that is NOT the visible view's live operation changes (late job id, obsolete
     * settlement) while the drawer is open and idle, redraw so its recovery record appears without
     * another close/reopen. Presentation refresh only: no adoption, no POST, no GET, no discard. */
    function lateRefresh(myEpoch) {
      if (myEpoch === epoch) return;            /* the live view presents its own operation */
      if (!el || !el.isConnected || !open || asking) return;
      draw();
    }
    function ensure() {
      if (el) return;
      el = document.createElement('div');
      /* Carry .rc-root as well: the case stylesheet scopes ALL tokens (colors, fonts, control
       * resets) under .rc-root, and this overlay is appended to <body> (see below), outside
       * the app's own .rc-root node - without the class every var(--rc-*) falls back and the
       * drawer renders unreadable dark-on-dark. */
      el.className = 'rc-scrappy-ov rc-root';
      /* Append to <body>, NOT the app mount node: the app's draw() replaces mountEl.innerHTML,
       * which would detach an overlay appended there (element reference survives, DOM node dies).
       * The overlay is position:fixed, so body attachment changes nothing visually. */
      (host && host.ownerDocument && host.ownerDocument.body || host).appendChild(el);
      el.addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('[data-scrappy-act]') : null;
        if (!b) return;
        var act = b.getAttribute('data-scrappy-act');
        if (act === 'close') { api.close(); }
        if (act === 'teach') { view.teach = b.getAttribute('data-arg') === 'technical' ? 'technical' : 'beginner'; saveTeach(); draw(); }
        if (act === 'send') submit();
        if (act === 'recover' || act === 'recover-item') recover(b.getAttribute('data-arg'));
        if (act === 'dismiss') dismiss(b.getAttribute('data-arg'));
      });
      el.addEventListener('input', function (e) {
        if (e.target && e.target.id === 'rc-scrappy-q') view.draft = e.target.value;
      });
    }
    /* K2: abandon stale UI adoption without claiming anything about the backend. The in-flight
     * ask keeps its own deadlines and has no live UI to adopt into; its ledger entry keeps
     * tracking it (F2). The view (typed question, transcript, teach preference) is preserved. */
    function invalidateCore() {
      epoch += 1;                 /* reject late/superseded presentation */
      asking = false;             /* unlock the composer */
      if (view.state === 'thinking') view.state = 'normal';
      if (live) { if (live.active) live.detached = true; live.recovering = false; }
      live = null;
      view.progress = null;
      pres('invalidate');
    }
    /* Unified R0: an exact-memory submission is told (once) when ITS OWN job id is confirmed. */
    function admitted(it) {
      if (!it.jobId || typeof it.onAdmitted !== 'function') return;
      var f = it.onAdmitted; it.onAdmitted = null;
      try { f(it.jobId); } catch (e) { }
    }
    function hooksFor(it, myEpoch, op) {
      return {
        /* F2: the job id is OPERATION data - recorded for this exact question even when the
         * view that sent it is gone. It never causes adoption or a re-send by itself. */
        onJob: function (id) {
          if (id && !it.jobId) it.jobId = String(id); if (it.jobId) it.admission = 'KNOWN';
          admitted(it);
          lateRefresh(myEpoch);
        },
        onProgress: function (p) {
          if (myEpoch !== epoch || !el || !el.isConnected || !p) return;
          var prev = view.progress || {};
          view.progress = { stage: p.stage, node: p.node, chars: p.chars, partial: p.partial, at: it.submittedAt };
          pres('progress', op, p);
          if (prev.stage !== p.stage || prev.chars !== p.chars) draw();
        }
      };
    }
    function dismiss(localId) {
      var it = localId ? find(localId) : null;
      if (!it || it.recovering || (it.active && !it.detached)) return;
      drop(it);                   /* explicit operator action - the lab job itself is untouched */
      draw();
    }
    function recover(localId) {
      if (asking || !client || typeof client.followJob !== 'function') return;
      var it = localId ? find(localId) : newestRecoverable();
      if (!it || !it.recoverable) return;
      var myEpoch = ++epoch;
      asking = true; live = it; it.recovering = true;
      view.error = null; view.state = 'thinking'; view.progress = { stage: 'CHECKING', at: it.submittedAt }; draw();
      var op = pres('start', it, 'recover');
      var budget = Math.max(0, WAIT_MS - (Date.now() - it.submittedAt));
      var done = function (r) {
        /* navigated again / superseded: a late or abandoned read updates NOTHING */
        if (myEpoch !== epoch || !el || !el.isConnected || live !== it) return;
        pres('settle', op, r || null, true);
        asking = false; live = null; it.recovering = false; view.progress = null;
        if (r && r.ok) {
          view.state = 'success';
          view.messages.push({ who: 'scrappy', text: r.answer + (r.truncated ? TRUNC_NOTE : ''),
            meta: { jobId: r.jobId || it.jobId, identity: r.identity || null, truncated: !!r.truncated, late: true, forQuestion: it.question } });
          drop(it);               /* only THIS entry is resolved */
          if (view.draft === it.question) view.draft = '';   /* the preserved copy is now answered */
        } else if (r && r.code === 'STILL_RUNNING' && r.lastObserved) {
          /* parsed, valid in-flight state - shown as LAST OBSERVED, entry kept */
          view.state = 'normal';
          it.lastObserved = r.lastObserved; it.lastError = null;
          view.error = r.message;
        } else {
          var r2 = r || { code: 'UNKNOWN', confirmed: false, message: 'Job status UNKNOWN - the status read ended without a readable result. Nothing was re-sent.' };
          view.state = 'debugging';
          if (r2.confirmed) {
            view.error = '[' + (r2.code || 'ERROR') + '] ' + (r2.message || 'The job ended without an answer.');
            drop(it);             /* confirmed lab verdict, presented now */
          } else if (r2.code === 'UNKNOWN_JOB') {
            it.gone = true; it.lastError = 'UNKNOWN_JOB';
            view.error = '[UNKNOWN_JOB] ' + r2.message + ' (Outcome still unconfirmed - your question is kept; nothing was re-sent.)';
          } else {
            /* unreadable status: nothing is known to have failed - not DEBUGGING, not running */
            view.state = 'normal';
            it.lastError = r2.code || 'UNKNOWN';
            if (r2.lastObserved) it.lastObserved = r2.lastObserved;
            var lo = (!r2.lastObserved && it.lastObserved && it.lastObserved.state) ? ' LAST OBSERVED (earlier check): ' + it.lastObserved.state + '.' : '';
            view.error = '[' + (r2.code || 'UNKNOWN') + '] ' + (r2.message || 'Job status UNKNOWN.') + lo +
              ' (The current job state could not be read - your question and job ' + it.jobId + ' are kept; nothing was re-sent. You can check again.)';
          }
        }
        draw();
      };
      try {
        Promise.resolve(client.followJob(it.jobId, budget, hooksFor(it, myEpoch, op))).then(done, function () { done(null); });
      } catch (e) { done(null); }
    }
    function submit() {
      var ta = el && el.querySelector('#rc-scrappy-q');
      var q = ta ? String(ta.value || '').trim() : '';
      return submitText(q, null, ta);
    }
    /* extra (Unified R0 exact-memory path): {exact:true, onAdmitted(jobId)}. The question text is
     * sent EXACTLY as given through the same single-POST path, ledger and deadlines; an exact
     * submission never writes the memory text into the operator's composer draft. */
    function submitText(q, extra, ta) {
      extra = extra || {};
      if (!q) return { ok: false, code: 'EMPTY' };
      if (asking) return { ok: false, code: 'BUSY' };   /* duplicate submission guard */
      if (view.ledger.length >= LEDGER_MAX) {
        /* F1 bound: explicit and non-lossy - nothing is sent, nothing earlier is dropped */
        if (!extra.exact) view.draft = ta ? String(ta.value || '') : view.draft;
        view.state = 'normal';
        view.error = '[LEDGER_FULL] ' + LEDGER_MAX + ' earlier questions still have no presented outcome. Check or dismiss one of them first - this question was NOT sent and no earlier question was dropped.';
        draw();
        return { ok: false, code: 'LEDGER_FULL' };
      }
      var myEpoch = ++epoch;                         /* late/superseded presentation is rejected */
      asking = true;
      var it = newItem(q, Date.now());
      if (extra.exact && typeof extra.onAdmitted === 'function') it.onAdmitted = extra.onAdmitted;
      view.ledger.push(it); live = it;
      view.messages.push({ who: 'you', text: q });
      if (!extra.exact) view.draft = '';
      view.error = null; view.state = 'thinking'; view.progress = { stage: 'SENDING', at: it.submittedAt }; draw();
      var op = pres('start', it, 'ask');
      var settle = function (r) {
        var r2 = r || { ok: false, code: 'UNKNOWN', confirmed: false, message: 'The request ended without a confirmed outcome.' };
        it.active = false;
        if (r2.jobId && !it.jobId) it.jobId = String(r2.jobId);
        if (it.jobId) it.admission = 'KNOWN';
        else if (!r2.ok) it.admission = r2.confirmed ? 'REFUSED' : 'UNKNOWN';
        admitted(it);
        var current = myEpoch === epoch && !!el && el.isConnected && live === it;
        if (!current) {
          /* F2: the view that sent this is gone. Record the outcome on THIS entry only;
           * never present it, never adopt it, never re-send. */
          if (it.removed) return;
          if (r2.ok) { it.classification = 'COMPLETE'; it.lastObserved = { state: 'COMPLETE', at: Date.now() }; it.lastError = null; }
          else if (r2.confirmed) { it.classification = 'FAILED'; it.note = '[' + (r2.code || 'ERROR') + '] ' + (r2.message || 'The request failed.'); }
          else { it.classification = 'UNKNOWN'; it.lastError = r2.code || 'UNKNOWN'; }
          lateRefresh(myEpoch);
          return;
        }
        pres('settle', op, r2, true);
        asking = false; live = null; view.progress = null;
        if (r2.ok) {
          view.state = 'success';
          view.messages.push({ who: 'scrappy', text: r2.answer + (r2.truncated ? TRUNC_NOTE : ''),
            meta: { jobId: r2.jobId || null, identity: r2.identity || null, truncated: !!r2.truncated } });
          drop(it);
        } else {
          var m = r2.message || 'The request failed.';
          if (!r2.confirmed && !it.jobId && m.indexOf('ADMISSION OUTCOME UNKNOWN') < 0) m = 'ADMISSION OUTCOME UNKNOWN - no job id was confirmed. ' + m;
          view.state = 'debugging';
          view.error = '[' + (r2.code || 'ERROR') + '] ' + m
            + (r2.confirmed ? '' : ' (Outcome unconfirmed - your question is kept in the composer; nothing was auto-retried.)');
          /* Preserve the user's question when completion is unconfirmed; a CONFIRMED failure
           * stays in the transcript only (the backend definitely saw it - never auto-retry). */
          if (!r2.confirmed && !extra.exact) view.draft = q;
          if (!r2.confirmed && it.jobId) { it.classification = 'UNKNOWN'; it.lastError = r2.code || 'UNKNOWN'; }   /* kept: read-only recovery */
          else drop(it);          /* outcome presented now (confirmed verdict, or admission unknown shown above) */
        }
        draw();
      };
      var failSafe = function () { settle(null); };
      try {
        var p = client.ask(q, view.teach, undefined, hooksFor(it, myEpoch, op), extra.exact === true);
        Promise.resolve(p).then(settle, failSafe);
      } catch (e) { failSafe(e); }
      return { ok: true, localId: it.localId };
    }
    ensure();
    draw(); /* closed by default — never leave an empty full-viewport overlay intercepting clicks */
    var api = {
      open: function () { open = true; view.state = view.messages.length ? view.state : 'normal'; pres('open'); draw(); var t = el.querySelector('#rc-scrappy-q'); if (t && t.focus) t.focus(); },
      close: function () { open = false; if (asking) invalidateCore(); draw(); },  /* also used by the overlay ✕ handler */
      isOpen: function () { return open; },
      /* Navigation away from pre-case assistance (wired by the case controller on loadHome /
       * openCase / createCase / clean-room): hide and stop adopting in-flight responses. */
      invalidate: function () { open = false; invalidateCore(); draw(); },
      /* Remount: detach the overlay and invalidate any in-flight response so a late
       * completion can never mutate stale UI. */
      destroy: function () { invalidateCore(); open = false; if (el && el.isConnected && el.parentNode) el.parentNode.removeChild(el); },
      /* Unified R0: deliberate exact-memory submission (one POST through the same guarded path). */
      submitExact: function (text, cbs) {
        if (!el || !el.isConnected) return { ok: false, code: 'NOT_MOUNTED' };
        return submitText(String(text == null ? '' : text), { exact: true, onAdmitted: cbs && cbs.onAdmitted });
      },
      isAsking: function () { return asking; },
      redraw: function () { draw(); },
      _view: view
    };
    /* Supersede an orphaned overlay from a previous mount (app remount / hot reload). */
    /* NOTE (R0.1 limitation): the ledger lives for THIS mount only (normally the page
     * lifetime). A remount / reload starts empty - no persistence is claimed. */
    try {
      if (root.__rcScrappyPre && typeof root.__rcScrappyPre.destroy === 'function') root.__rcScrappyPre.destroy();
    } catch (e) { }
    root.__rcScrappyPre = api;
    return api;
  }

  var API = {
    PERSONA: PERSONA, TEACH: TEACH, STATES: STATES, STATE_LABEL: STATE_LABEL,
    renderEntry: renderEntry, renderDrawer: renderDrawer, buildPrompt: buildPrompt, formatAnswer: formatAnswer, newRegistrationId: newRegistrationId,
    portraitSrc: portraitSrc, ScrappyPreClient: ScrappyPreClient, mount: mount,
    renderMeta: renderMeta, BACKEND_DEADLINE_MS: BACKEND_DEADLINE_MS, WAIT_MS: WAIT_MS, LEDGER_MAX: LEDGER_MAX
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationRELabScrappyPre = API;
})(typeof window !== 'undefined' ? window : globalThis);
