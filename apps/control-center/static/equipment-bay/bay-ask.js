/* AI NATION — Equipment Bay R0.3 · ASK AI NATION.
 *
 * ONE behavioural implementation. The Bay does not submit, poll, route or store
 * conversations. It is a second PRESENTATION of the production Ask console:
 *
 *   draft            lives in the production textarea (#ask-prompt, or #sb-prompt for
 *                    Superbrain). The dock mirrors it both ways; switching shells cannot
 *                    lose it because there is only one copy.
 *   transmit         clicks the production button (#btn-ask / #btn-sb-ask), so app.js
 *                    submitAsk() / superbrainAsk() run unchanged: same payload, same
 *                    conversation_id, same polling, same errors.
 *   mode             clicks the production mode segment (#mode-row [data-mode]).
 *   new conversation clicks #btn-new-conversation (app.js newConversation()).
 *   answers          read from app.js state (fieldLatestJob, superbrainJob,
 *                    conversationId) and rendered through the production derivations
 *                    (Derive.deriveTaskDisplay, Derive.deriveStreamDisplay).
 *   thread           GET /api/conversations/{id} (the existing read-only route), fetched
 *                    when the conversation changes or a turn finishes. Never polled.
 *
 * deriveAskView() is PURE (no DOM, no network). The bridge is the only part that touches
 * the production DOM, and it only sets textarea values and clicks existing controls.
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./bay-model.js') : root.BayModel);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BayAsk = api;
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  const TERMINAL = ['COMPLETE', 'FAILED', 'INTERRUPTED', 'CANCELLED'];
  /* Presentation labels for the strategies wherever they exist; any other mode
     the nation configures keeps the label it declared (never dropped here). */
  const MODE_LABEL = { AUTO_ROUTE: 'AUTO', QUALITY: 'REVIEW', DEEP_LOCAL: 'DEEP (X1)', DEEP_DESKTOP: 'DEEP (DESKTOP)', LOCAL: 'LOCAL' };
  const list = v => Array.isArray(v) ? v : [];

  /* Auto Route provenance: only what task_result already states. */
  function taskProvenance(job) {
    const t = job.task_result || {};
    const sel = t.selection || {};
    const rows = [];
    if (sel.node) rows.push({ k: 'Answered on', v: (sel.model || 'model identity unknown') + ' · ' + sel.node });
    if (sel.reason) rows.push({ k: 'Why', v: sel.reason });
    if (t.plan && t.plan.strategy) rows.push({ k: 'Plan', v: t.plan.strategy });
    if (t.conversation && list(t.conversation.selected_prior_turns).length) rows.push({ k: 'Context', v: t.conversation.selected_prior_turns.length + ' prior turns used' });
    if (list(t.sources).length) rows.push({ k: 'Sources', v: t.sources.length + ' local sources' });
    if (job.mode && !job.task_result) rows.push({ k: 'Mode', v: job.mode + (job.selected_node ? ' · ' + job.selected_node : '') });
    return rows;
  }

  function taskEntry(job, D) {
    const view = job.task_result && D && D.deriveTaskDisplay ? D.deriveTaskDisplay(job) : null;
    const stream = D && D.deriveStreamDisplay ? D.deriveStreamDisplay(job) : { text: job.stream_text || '' };
    const terminal = TERMINAL.includes(job.state);
    /* R0.5a: every operator-visible Ask error/warning passes the ONE authoritative sanitizer
       (BayModel.redactSecrets) before rendering. Ordinary answer text is not touched. */
    let text, state = job.state, partial = false, warnings = [];
    if (view) { text = view.text; partial = view.partial; warnings = list(view.warnings).map(w => M.redactSecrets(w)); }
    else if (job.state === 'COMPLETE' && job.result && job.result.answer) text = job.result.answer;
    else if (job.state === 'COMPLETE') {
      /* A bounded single-turn strategy (LOCAL) reports through task_result.final_answer. */
      const f = (job.task_result && job.task_result.final_answer) || {};
      text = (typeof f === 'string' ? f : f.text) || '';
    }
    else if (job.state === 'FAILED') text = '';
    else text = stream.text || '';
    if (job.state === 'INTERRUPTED') partial = true;
    return {
      kind: 'task', id: job.id, you: job.prompt_preview || job.prompt || '', state, terminal,
      text, partial, warnings, error: job.state === 'FAILED' ? M.redactSecrets(job.error || (job.task_result && job.task_result.failure) || 'failed') : null,
      streaming: !terminal, identity: view ? view.identity : null, provenance: taskProvenance(job),
      runId: job.result && job.result.run_id || null,
    };
  }

  function superbrainEntry(job, D, now) {
    const fab = M.deriveFabric([job], now);
    const run = fab.active || fab.last;
    const stream = D && D.deriveStreamDisplay ? D.deriveStreamDisplay(job) : { text: job.stream_text || '' };
    const terminal = TERMINAL.includes(job.state);
    let text = '';
    if (job.state === 'COMPLETE' && job.result && job.result.answer) text = job.result.answer;
    else if (job.state === 'FAILED') text = job.result && job.result.answer || '';
    else text = stream.text || '';
    return {
      kind: 'superbrain', id: job.id, you: job.prompt_preview || job.prompt || '', state: job.state, terminal,
      text, partial: job.state === 'INTERRUPTED' || !!(run && run.result && run.result.partial),
      error: job.state === 'FAILED' || job.state === 'INTERRUPTED' ? (job.error ? M.redactSecrets(job.error) : null) : null,
      streaming: !terminal, run,
      warnings: (run && run.result ? run.result.warnings : list(job.task_warnings)).map(w => M.redactSecrets(w)),
    };
  }

  /* app: the production state the facade read (see bay-shell.js readApp()). */
  function deriveAskView(app, opts) {
    app = app || {};
    opts = opts || {};
    const D = opts.derive || null;
    const now = M.toEpoch(opts.now) ?? null;
    const modes = list(app.modes).map(m => ({ id: m.id, label: MODE_LABEL[m.id] || m.label || m.id, wired: m.wired !== false, on: m.id === app.selectedMode }));
    const thread = [];
    const conv = app.conversationId && app.conversation && app.conversation.conversation_id === app.conversationId ? app.conversation : null;
    /* R0.4: the thread follows the production conversation identity (app.js conversationId).
       A job is shown only if it belongs to the current conversation, or it started after the last
       reset and has not yet been assigned one. Anything from before New conversation stays hidden. */
    const stale = new Set(list(app.staleJobIds));
    const jobConv = j => j.conversation_id || (j.task_result && j.task_result.conversation && j.task_result.conversation.conversation_id) || null;
    // Deep and LOCAL are bounded single-prompt jobs, with no conversation history. Keep
    // their completed answer visible until the ordinary New conversation reset.
    const inThisConversation = j => !stale.has(j.id) && (((j.mode === 'DEEP_LOCAL' || j.mode === 'LOCAL') && !jobConv(j)) || (app.conversationId ? jobConv(j) === app.conversationId || (!jobConv(j) && !TERMINAL.includes(j.state)) : !jobConv(j) && !TERMINAL.includes(j.state)));
    const job = app.taskJob && app.taskJob.id && app.taskJob.mode !== 'SUPERBRAIN' && inThisConversation(app.taskJob) ? app.taskJob : null;
    let liveConsumed = false;
    if (conv) {
      list(conv.turns).forEach(t => {
        if (job && t.task_id === job.id) { thread.push(taskEntry(job, D)); liveConsumed = true; return; }
        thread.push({ kind: 'turn', id: t.turn_id, you: t.user || '', state: t.state || 'UNKNOWN', terminal: t.state !== 'RUNNING',
          text: t.assistant || '', partial: false, warnings: [], streaming: t.state === 'RUNNING' && !job,
          error: t.state && t.state !== 'COMPLETE' && t.state !== 'RUNNING' ? 'turn ended ' + t.state : null,
          provenance: t.family ? [{ k: 'Route', v: t.family }] : [], taskId: t.task_id || null });
      });
    }
    if (job && !liveConsumed) thread.push(taskEntry(job, D));
    const sb = app.superbrainJob && app.superbrainJob.id && !stale.has(app.superbrainJob.id) ? superbrainEntry(app.superbrainJob, D, now) : null;
    const sbAskable = !!app.superbrainAskable;
    return {
      target: opts.target === 'superbrain' ? 'superbrain' : 'task',
      modes, selectedMode: app.selectedMode || null,
      modeWired: modes.some(m => m.on && m.wired),
      conversationId: app.conversationId || null,
      conversationState: !app.conversationId ? 'NEW' : conv ? 'LOADED' : app.conversationError ? 'UNAVAILABLE' : 'NOT LOADED',
      conversationError: app.conversationError ? M.redactSecrets(app.conversationError) : null,
      thread, superbrain: sb,
      superbrainAskable: sbAskable,
      superbrainWhy: sbAskable ? 'Fabric REFINE over resident models · refusals are reported' : 'Superbrain is not askable now (the production console reports routing unavailable).',
      submitError: app.submitError ? M.redactSecrets(app.submitError) : null,
      superbrainFeedback: app.superbrainFeedback ? M.redactSecrets(app.superbrainFeedback) : null,
      busy: !!(job && !TERMINAL.includes(job.state)),
      sbBusy: !!(sb && !sb.terminal),
    };
  }

  /* ----------------------------------------------------------- bridge (DOM, production only) */
  function bridge(doc) {
    const $ = id => doc.getElementById(id);
    const setValue = (el, v) => {
      if (!el || el.value === v) return;
      el.value = v;
      /* let any production listener see the change exactly as if typed */
      try { el.dispatchEvent(new (doc.defaultView || window).Event('input', { bubbles: true })); } catch (_) { /* old engines */ }
    };
    return {
      available: () => !!($('ask-prompt') && $('btn-ask')),
      superbrainAvailable: () => !!($('sb-prompt') && $('btn-sb-ask')) && !$('sb-console-host').hidden && !$('sb-prompt').disabled,
      draft: target => { const el = $(target === 'superbrain' ? 'sb-prompt' : 'ask-prompt'); return el ? el.value : ''; },
      setDraft: (target, v) => setValue($(target === 'superbrain' ? 'sb-prompt' : 'ask-prompt'), v),
      canTransmit: target => { const b = $(target === 'superbrain' ? 'btn-sb-ask' : 'btn-ask'); return !!b && !b.disabled; },
      /* Transmit = the production button. Nothing else. */
      transmit: target => { const b = $(target === 'superbrain' ? 'btn-sb-ask' : 'btn-ask'); if (!b || b.disabled) return false; b.click(); return true; },
      newConversation: () => { const b = $('btn-new-conversation'); if (!b) return false; b.click(); return true; },
      selectMode: id => { const b = doc.querySelector('#mode-row .mode-btn[data-mode="' + String(id).replace(/[^A-Z_]/g, '') + '"]'); if (!b) return false; b.click(); return true; },
      /* submitAsk() reports a refused submission only into #job-panel; read it, never re-derive it. */
      submitError: () => {
        const p = $('job-panel');
        if (!p || p.classList.contains('hidden') || p.querySelector('.job-head')) return null;   /* a job render, not a refusal */
        const el = p.querySelector('.job-answer.failed');
        return el ? el.textContent.trim() : null;
      },
    };
  }

  return { deriveAskView, taskEntry, superbrainEntry, taskProvenance, bridge, MODE_LABEL };
});
