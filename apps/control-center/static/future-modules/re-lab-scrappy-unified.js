/* AI NATION RE LAB - Scrappy Unified Experience R0 (WORK integration glue only).
 *
 * Converges three independently accepted components into the actual R2 RE Lab frontend:
 *   - Living Avatar R0.5   (re-lab-avatar.js)   - presentation only
 *   - BadgerBook R1-B2     (re-lab-journal.js)  - case-scoped research memory, NOT evidence
 *   - X1 routing R0.1      (re-lab-scrappy-pre.js) - pre-case ledger / recovery (unchanged semantics)
 *
 * Authority boundaries (unchanged): the R2 case controller owns case visits, request identity,
 * stale-response guards and every POST; Case Fabric stays authoritative; BadgerBook memory is
 * guidance. This module never fetches, never submits on its own, never reads artwork from a URL.
 *
 * PRE-CASE avatar: bound to the drawer's OWN operations through the observer adapter
 * (opts.presence): onAskStart() handle per operation, op.settle(result) only when that
 * operation's outcome is PRESENTED; SPEAKING only while that same current operation is showing
 * real streamed text; bare settlement is never used.
 * IN-CASE avatar: a static projection of the host's CURRENT adopted state (applyInCase) after
 * every host draw; invalidated on every case-visit change; no SUCCESS/SPEAKING from history.
 *
 * EXACT HANDOFF: the text submitted is byte-for-byte the text a named operator approved in
 * BadgerBook during THIS journal session for THIS case visit. It is checked against the real
 * host contracts before readiness; it is never truncated; a size conflict refuses readiness and
 * offers edit + re-approval. USED is recorded only after the host confirms admission.
 *
 * PORTRAITS: browser-local File selection only (controller.setPortraitFile -> object URL),
 * revocable, revoked on clear/destroy, never uploaded, never persisted, no URL lookup.
 */
(function (root) {
  'use strict';

  var LIMITS = Object.freeze({
    IN_CASE_QUESTION_BYTES: 2048,      /* RE-LAB-R1-CASE-FABRIC-API.md: question <= 2,048 UTF-8 bytes */
    IN_CASE_BODY_BYTES: 16384,         /* re-lab-case-client.js MAX_BODY (whole JSON request body) */
    PRE_CASE_SELECTOR_BYTES: 4096,     /* re-lab-journal.js CHANNELS['pre-case-scrappy'] declared budget */
    PRE_CASE_COMPOSER_CHARS: 4000,     /* re-lab-scrappy-pre.js composer maxlength (UTF-16 units) */
    PRE_CASE_API_PROMPT_CHARS: 20000   /* adapters/ask.py MAX_PROMPT_CHARS (Python len = code points) */
  });
  var QUESTION_MARK = '--- SCRAPPY QUESTION CONTEXT (selected research memory) ---';
  var ART_STATES = ['normal', 'thinking', 'confused', 'success', 'playful'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function str(x) { return String(x == null ? '' : x); }
  function byteLen(s) {
    s = str(s);
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
    return unescape(encodeURIComponent(s)).length;
  }
  function codePoints(s) { return Array.from(str(s)).length; }
  function declaredChannel(text) {
    text = str(text);
    if (text.indexOf(QUESTION_MARK) !== 0) return null;
    var m = /channel: ([a-z-]+)/.exec(text.slice(0, 800));
    return m ? m[1] : null;
  }

  /* ---------------- exact payload checks against the REAL host contracts ---------------- */
  function checkInCase(text) {
    text = str(text);
    var body = JSON.stringify({ question: text });           /* exactly what doAsk/client.ask send */
    var qb = byteLen(text), bb = byteLen(body), conflicts = [];
    if (!text.trim()) conflicts.push('The approved text is empty.');
    if (qb > LIMITS.IN_CASE_QUESTION_BYTES) conflicts.push('The approved text is ' + qb + ' UTF-8 bytes; the in-case analyst question limit is ' + LIMITS.IN_CASE_QUESTION_BYTES + ' bytes.');
    if (bb > LIMITS.IN_CASE_BODY_BYTES) conflicts.push('The request body would be ' + bb + ' bytes; the request limit is ' + LIMITS.IN_CASE_BODY_BYTES + ' bytes.');
    var ch = declaredChannel(text);
    if (ch && ch !== 'in-case-analyst') conflicts.push('This memory was selected for the ' + ch + ' channel, not the in-case analyst. Select it again for the in-case analyst.');
    return { ok: conflicts.length === 0, channel: 'in-case-analyst', question: text, body: body,
      questionBytes: qb, bodyBytes: bb, conflicts: conflicts };
  }
  function checkPreCase(text, teach, buildPrompt) {
    text = str(text);
    var prompt = typeof buildPrompt === 'function' ? buildPrompt(text, teach, true) : text;
    var body = JSON.stringify({ prompt: prompt, mode: 'X1_ONLY', tools: false });   /* ScrappyPreClient.ask body */
    var sb = byteLen(text), cc = text.length, pc = codePoints(prompt), conflicts = [];
    if (!text.trim()) conflicts.push('The approved text is empty.');
    if (sb > LIMITS.PRE_CASE_SELECTOR_BYTES) conflicts.push('The approved text is ' + sb + ' UTF-8 bytes; the pre-case memory budget is ' + LIMITS.PRE_CASE_SELECTOR_BYTES + ' bytes.');
    if (cc > LIMITS.PRE_CASE_COMPOSER_CHARS) conflicts.push('The approved text is ' + cc + ' characters; the pre-case question limit is ' + LIMITS.PRE_CASE_COMPOSER_CHARS + ' characters (a different limit from the ' + LIMITS.PRE_CASE_SELECTOR_BYTES + '-byte memory budget).');
    if (pc > LIMITS.PRE_CASE_API_PROMPT_CHARS) conflicts.push('The full prompt would be ' + pc + ' characters; the lab accepts at most ' + LIMITS.PRE_CASE_API_PROMPT_CHARS + '.');
    var ch = declaredChannel(text);
    if (ch && ch !== 'pre-case-scrappy') conflicts.push('This memory was selected for the ' + ch + ' channel, not pre-case Scrappy. Select it again for pre-case Scrappy.');
    return { ok: conflicts.length === 0, channel: 'pre-case-scrappy', question: text, prompt: prompt, body: body,
      selectorBytes: sb, composerChars: cc, promptChars: pc, bodyBytes: byteLen(body), conflicts: conflicts };
  }

  /* ---------------- approval gate (local, exact, this session, this case/visit) ---------------- */
  function verifyAttachment(store, att, baseline, ctx) {
    function no(reason) { return { ok: false, reason: reason }; }
    if (!att) return no('No approved memory is attached.');
    var j = null;
    try { j = store.load(att.caseId); } catch (e) { j = null; }
    if (!j) return no('The BadgerBook journal for ' + att.caseId + ' is no longer available - nothing will be sent.');
    if (ctx.mode === 'in-case') {
      if (j.case_id !== ctx.caseId || att.caseId !== ctx.caseId) {
        return no('Case identity mismatch: this memory belongs to ' + j.case_id + ' but the open case is ' + ctx.caseId + '. Memory is never rebound to another case.');
      }
      if (att.visit !== ctx.visit) return no('This approval was made during an earlier visit of this case - approve the exact text again.');
    }
    var rec = (Array.isArray(j.handoffs) ? j.handoffs : []).filter(function (h) { return h && h.handoff_id === att.handoffId; })[0];
    if (!rec) return no('The approved handoff record is missing - nothing will be sent.');
    if (baseline && baseline[rec.handoff_id]) return no('This approval pre-dates this BadgerBook session or arrived by import - approve the exact text again here.');
    if (rec.import_sanitized || rec.imported_used_claim) return no('Imported approvals are not local approvals - approve the exact text again here.');
    if (!rec.approval || !str(rec.approval.by).trim()) return no('This text has no named operator approval.');
    /* the approval must be the very record the operator made in this session (an import or
     * re-approval that replaced it is not the same authorization) */
    if (!att.approvedAt || rec.approval.at !== att.approvedAt || rec.approval.by !== att.approvedBy) return no('The approval record changed after it was attached (import or re-approval) - approve the exact text again here.');
    if (rec.used) return no('This approval was already used for a submission - approve again for a new question.');
    if (rec.packet !== att.text) return no('The text changed after approval, so the approval no longer applies. Approve the exact text again.');
    return { ok: true, rec: rec, journal: j };
  }

  function baselineIds(store) {
    var ids = Object.create(null);
    try {
      store.listCases().forEach(function (c) {
        var j = store.load(c.case_id);
        (j && Array.isArray(j.handoffs) ? j.handoffs : []).forEach(function (h) { if (h && h.handoff_id) ids[h.handoff_id] = true; });
      });
    } catch (e) { }
    return ids;
  }

  /* ============================== host integration ============================== */
  function create(ctx) {
    ctx = ctx || {};
    var A = root.AINationRELabAvatar, J = root.AINationRELabScrappyJournal, S = root.AINationRELabScrappyPre;
    if (!A || !ctx.mountEl) throw new Error('Scrappy Unified needs the avatar module and a mount element');
    var o = Object.assign({}, root.__RC_UNIFIED_OPTS || {}, ctx.opts || {});
    var mountEl = ctx.mountEl;
    var doc = mountEl.ownerDocument || document;
    var destroyed = false;

    /* Supersede an orphaned instance from a previous app mount (remount / hot reload). */
    try { if (root.__rcUnified && typeof root.__rcUnified.destroy === 'function') root.__rcUnified.destroy(); } catch (e) { }

    var avatarOpts = { size: root.AINationFieldStation ? 148 : 52, idle: o.avatarIdle !== false };
    if (typeof o.reducedMotion === 'boolean') avatarOpts.reducedMotion = o.reducedMotion;

    /* ---- persistent containers (re-attached after host redraws, never re-created) ---- */
    function box(cls) { var e = doc.createElement('div'); e.className = cls; return e; }
    function detach(e) { if (e && e.parentNode) e.parentNode.removeChild(e); }
    var preBox = box('rc-uni-avatar rc-uni-avatar-pre');
    var inBox = box('rc-uni-avatar rc-uni-avatar-in');
    var preAvHost = box('rc-uni-avatar-host'), inAvHost = box('rc-uni-avatar-host');
    preBox.appendChild(preAvHost); inBox.appendChild(inAvHost);
    var preCtl = A.createController(preAvHost, avatarOpts);
    var inCtl = A.createController(inAvHost, avatarOpts);
    var preHooks = A.preCaseHooks(preCtl);
    var ctls = [preCtl, inCtl];

    function artControls(where) {
      return '<details class="rc-uni-art" data-uni-art="' + where + '"><summary>Artwork</summary>' +
        '<label class="rc-faint">State <select data-uni-art-state>' +
          '<option value="all">all states</option>' + ART_STATES.map(function (s) { return '<option value="' + s + '">' + s + '</option>'; }).join('') +
        '</select></label>' +
        '<input type="file" accept="image/*" data-uni-art-file aria-label="Choose a local portrait image">' +
        '<button type="button" class="rc-btn ghost sm" data-uni-act="art-clear">Clear</button>' +
        '<span class="rc-faint rc-uni-art-note">Chosen images stay in this browser tab only - never uploaded, never saved, not synced to other devices; gone on reload.</span>' +
        '<span class="rc-faint" data-uni-art-msg></span></details>';
    }
    var preExtra = box('rc-uni-avatar-extra'); preExtra.innerHTML = artControls('pre'); preBox.appendChild(preExtra);
    var inExtra = box('rc-uni-avatar-extra');
    inExtra.innerHTML = artControls('in') +
      '<div class="rc-uni-in-actions">' +
        '<button type="button" class="rc-btn ghost sm" data-act="scrappy-wink" title="Cosmetic only - no outcome">Play</button> ' +
        '<button type="button" class="rc-btn sm rc-uni-bb-open" data-uni-act="bb-open-incase">BadgerBook</button>' +
      '</div>';
    inBox.appendChild(inExtra);

    function onArtChange(e) {
      var t = e.target;
      if (!t || !t.hasAttribute || !t.hasAttribute('data-uni-art-file') || destroyed) return;
      var file = t.files && t.files[0];
      var wrap = t.closest ? t.closest('[data-uni-art]') : null;
      var sel = wrap ? wrap.querySelector('[data-uni-art-state]') : null;
      var which = sel ? sel.value : 'all';
      var states = which === 'all' ? ART_STATES : [which];
      var msgs = [];
      if (file) {
        ctls.forEach(function (c) { states.forEach(function (s) { var r = c.setPortraitFile(s, file); if (!r.ok) msgs.push(r.error); }); });
      }
      try { t.value = ''; } catch (e2) { }
      var m = wrap ? wrap.querySelector('[data-uni-art-msg]') : null;
      if (m) m.textContent = !file ? '' : (msgs.length ? 'Not applied: ' + msgs[0] : 'Applied locally to ' + (which === 'all' ? 'all states' : which) + '.');
    }
    function onArtClick(e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-uni-act]') : null;
      if (!b || destroyed) return;
      var act = b.getAttribute('data-uni-act');
      if (act === 'art-clear') { ctls.forEach(function (c) { c.clearPortraits(); }); var m = b.parentNode && b.parentNode.querySelector('[data-uni-art-msg]'); if (m) m.textContent = 'Cleared - local object URLs revoked.'; }
      if (act === 'bb-open-incase') openInCaseBadgerBook();
    }
    [preBox, inBox].forEach(function (b) { b.addEventListener('change', onArtChange); b.addEventListener('click', onArtClick); });

    /* ---------------- BadgerBook drawer (overlay outside the host draw cycle) ---------------- */
    var adapter = o.journalAdapter || (J ? J.LocalStorageAdapter(root.localStorage) : null);
    var bb = { el: null, ctx: null, key: null, api: null, host: null, baseline: null, msg: null };
    var curIn = null, inMsg = null;       /* in-case attachment, in-case notice */
    var curPre = null, preMsg = null;     /* pre-case attachment, pre-case notice */
    var preJournalId = null, latestPreAnswer = null, fieldNoteMsg = null, latestInAnswer = null, inNoteMsg = null;
    try { preJournalId = root.localStorage.getItem('rc-scrappy-pre-journal'); } catch (e) { }

    function evidenceFor(caseId) {
      var st = ctx.getState ? ctx.getState() : null;
      if (!st || st.view !== 'workspace' || st.caseId !== caseId) return [];   /* other cases: no evidence */
      var p = st.context && st.context.packet ? st.context.packet : {};
      return (Array.isArray(p.evidence) ? p.evidence : []).map(function (e) {
        return { evidence_id: e.evidence_id, state: str(e.state != null ? e.state : e.truth_class).toUpperCase(), claim: str(e.claim) };
      });
    }
    function storeNow() { return J ? J.JournalStore(adapter, evidenceFor) : null; }

    function ensureBB() {
      if (bb.el) return;
      bb.el = doc.createElement('div');
      bb.el.className = 'rc-uni-bb-ov rc-root';
      bb.el.style.display = 'none';
      bb.el.innerHTML = '<div class="rc-uni-bb" role="dialog" aria-label="BadgerBook research memory">' +
        '<div class="rc-uni-bb-h"><b>BADGERBOOK</b><span class="rc-faint">research memory - guidance, not evidence. Case Fabric stays authoritative.</span>' +
        '<span class="rc-uni-bb-ctx" data-uni-bb-ctx></span><button type="button" class="rc-btn ghost sm" data-uni-act="bb-close">Close</button></div>' +
        '<div class="rc-banner rc-info rc-uni-bb-note">Nothing here is sent to any model by itself. Only an exact text a named operator approves here can be attached, and it is sent only when you press the Ask button beside the composer.</div>' +
        '<div class="rc-uni-bb-msg" data-uni-bb-msg></div>' +
        '<div data-uni-journal-start></div><div class="rc-uni-bb-body" data-uni-bb-body></div></div>';
      (doc.body || mountEl).appendChild(bb.el);
      bb.el.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('[data-uni-act]') : null;
        if (!b || destroyed) return;
        var act = b.getAttribute('data-uni-act');
        if (act === 'bb-close') closeBB(false);
        if (act === 'bb-create') createJournalForCase();
        if (act === 'bb-start-pre') startPreJournal();
      });
    }
    function setBBMsg(t, kind) {
      bb.msg = t ? { t: t, kind: kind || 'info' } : null;
      var m = bb.el && bb.el.querySelector('[data-uni-bb-msg]');
      if (m) m.innerHTML = bb.msg ? '<div class="rc-banner rc-' + (bb.msg.kind === 'err' ? 'warn' : 'info') + '">' + esc(bb.msg.t) + '</div>' : '';
    }
    function mountJournalFor(c) {
      var body = bb.el.querySelector('[data-uni-bb-body]');
      body.innerHTML = '';
      bb.api = null; bb.host = null;
      var store = storeNow();
      bb.baseline = baselineIds(store);       /* approvals that existed before this session never qualify */
      if (c.mode === 'in-case' && !store.load(c.caseId)) {
        body.innerHTML = '<div class="rc-uni-bb-empty"><p>No BadgerBook journal exists for this case yet.</p>' +
          '<button type="button" class="rc-btn" data-uni-act="bb-create">Start Scrappy’s field journal</button></div>';
        return;
      }
      var host = doc.createElement('div');
      body.appendChild(host);
      bb.host = host;
      bb.api = J.mountJournal(host, {
        adapter: adapter,
        cases: c.mode === 'in-case' ? [{ case_id: c.caseId, case_label: c.caseLabel }] : [],
        initialCase: c.mode === 'in-case' ? c.caseId : (preJournalId || undefined),
        evidenceProvider: evidenceFor,
        onUseWithScrappy: function (prep) { useApproved(c, prep); }
      });
      /* The standalone journal keeps approved snapshots for audit. In this host an
       * edited packet must lose submission readiness immediately, including edits
       * made directly in the still-open journal after approval. */
      host.addEventListener('input', function (e) {
        if (destroyed || bb.host !== host || !e.target) return;
        var id = e.target.id;
        if (id !== 'rj-seltext' && id !== 'rj-packet') return;
        var state = bb.api && bb.api._state;
        if (!state || !state.handoff || !state.handoff.rec) return;
        var start = e.target.selectionStart, end = e.target.selectionEnd;
        reviewMemoryAgain(state.handoff.rec, e.target.value);
        var input = host.querySelector('#' + id);
        if (input) { input.focus(); input.setSelectionRange(start, end); }
      });
      if (c.mode === 'pre-case' && bb.api && bb.api._state) { bb.api._state.channel = 'pre-case-scrappy'; bb.api.refresh(); }
    }
    function openBB(c) {
      if (destroyed || !J) return;
      ensureBB();
      var key = c.mode === 'in-case' ? 'in:' + c.caseId + '#' + c.visit : 'pre';
      if (bb.key !== key) { bb.ctx = c; bb.key = key; setBBMsg(null); mountJournalFor(c); }
      var start = bb.el.querySelector('[data-uni-journal-start]');
      var st = ctx.getState ? ctx.getState() : null;
      var suggested = latestPreAnswer ? latestPreAnswer.question : (st && st.newPending && st.newPending.question) || 'Pre-case research';
      if (start) start.innerHTML = c.mode === 'pre-case' && !(preJournalId && storeNow().load(preJournalId))
        ? '<div class="rc-uni-journal-start"><label>Journal name <input class="rc-inp" data-uni-journal-name maxlength="200" value="' + esc(str(suggested).slice(0, 160)) + '"></label><button class="rc-btn primary" data-uni-act="bb-start-pre">Start Scrappy’s field journal</button><p class="rc-faint">A separate pre-case journal, saved in this browser. It will not become a new case’s journal automatically.</p></div>' : '';
      var lab = bb.el.querySelector('[data-uni-bb-ctx]');
      if (lab) lab.textContent = c.mode === 'in-case' ? 'CASE ' + c.caseId : 'PRE-CASE (no case yet)';
      bb.el.style.display = '';
    }
    function closeBB(unmount) {
      if (!bb.el) return;
      bb.el.style.display = 'none';
      if (unmount) {
        var body = bb.el.querySelector('[data-uni-bb-body]'); if (body) body.innerHTML = '';
        bb.api = null; bb.host = null; bb.ctx = null; bb.key = null; bb.baseline = null; setBBMsg(null);
      }
    }
    function createJournalForCase() {
      var c = bb.ctx; if (!c || c.mode !== 'in-case') return;
      try { var j = storeNow().create({ case_id: c.caseId, case_label: c.caseLabel || c.caseId }); j.auto_draft = true; var saved = storeNow().save(j); if (!saved.ok) throw new Error(saved.error); }
      catch (e) { setBBMsg('Could not create the journal: ' + str(e.message || e), 'err'); return; }
      mountJournalFor(c);
      if (latestInAnswer && latestInAnswer.case_id === c.caseId && latestInAnswer.visit === c.visit) {
        try { storeNow().proposeAnswer(c.caseId, latestInAnswer); if (bb.api) bb.api.refresh(); } catch (e) { setBBMsg('Draft was not saved: ' + str(e.message || e), 'err'); return; }
      }
      setBBMsg('Field journal saved locally. New confirmed answers will produce reviewable drafts.', 'info');
    }
    function startPreJournal() {
      if (!bb.ctx || bb.ctx.mode !== 'pre-case') return;
      try {
        var input = bb.el.querySelector('[data-uni-journal-name]');
        var id = 'precase-' + S.newRegistrationId();
        var j = storeNow().create({case_id: id, case_label: input && input.value.trim() || 'Pre-case research'});
        j.auto_draft = true; var saved = storeNow().save(j); if (!saved.ok) throw new Error(saved.error);
        preJournalId = id;
        try { root.localStorage.setItem('rc-scrappy-pre-journal', id); } catch (e) { }
        if (latestPreAnswer) storeNow().proposeAnswer(id, latestPreAnswer);
        mountJournalFor(bb.ctx); openBB(bb.ctx);
        setBBMsg('Field journal saved locally. Review Scrappy’s draft below; nothing has been sent.', 'info');
      } catch (e) { setBBMsg('Could not save locally: ' + str(e.message || e), 'err'); }
    }
    function confirmedAnswer(source) {
      if (destroyed || !source || !source.confirmed) return;
      if (source.mode === 'pre-case') latestPreAnswer = source;
      else latestInAnswer = source;
      var id = source.mode === 'pre-case' ? preJournalId : source.case_id;
      try {
        var draft = id && storeNow().proposeAnswer(id, source);
        var message = draft ? 'Scrappy prepared a field-note draft and saved it locally. Open BadgerBook to review it.' :
          'Answer received. Start Scrappy’s field journal or enable automatic drafting to keep reviewable field notes.';
        if (source.mode === 'pre-case') fieldNoteMsg = message;
        else inNoteMsg = {caseId: source.case_id, visit: source.visit, text: message};
        if (bb.api && bb.api._state.caseId === id) bb.api.refresh();
      } catch (e) { fieldNoteMsg = 'Field-note draft was not saved: ' + str(e.message || e); }
      renderPrePanel();
    }
    function openInCaseBadgerBook() {
      var st = ctx.getState ? ctx.getState() : null;
      if (!st || st.view !== 'workspace' || !st.caseId) return;
      var p = st.context && st.context.packet ? st.context.packet : {};
      var label = (p.target && p.target.display_name) || p.question || st.caseId;
      openBB({ mode: 'in-case', caseId: st.caseId, visit: st.caseVisit, caseLabel: str(label) });
    }
    function openPreCaseBadgerBook() { openBB({ mode: 'pre-case' }); }

    function reviewMemoryAgain(rec, text, caseId) {
      var state = bb.api && bb.api._state;
      if (!rec || !state) return;
      if (caseId && state.caseId !== caseId) {
        bb.api.openCase(caseId);
        state.sel = null;  /* another case's selection cannot become this case's draft */
      }
      bb.baseline[rec.handoff_id] = true;  /* keep history, revoke this session's readiness */
      if (curIn && curIn.handoffId === rec.handoff_id) curIn = null;
      if (curPre && curPre.handoffId === rec.handoff_id) curPre = null;
      state.handoff = null;
      if (!state.sel) {
        /* A full session handoff also needs a fresh ID, rather than reusing the
         * historical approval's ID when the operator approves the edited draft. */
        var built = storeNow().build(state.caseId);
        state.handoff = { built: built, rec: null };
      }
      bb.api.refresh();
      /* Keep the original composition for the journal's edited-text comparison.
       * The review control starts from the exact approved/edited text, not a rebuild. */
      var input = bb.host && bb.host.querySelector(state.sel ? '#rj-seltext' : '#rj-packet');
      if (input) input.value = text;
      renderInPanel(); renderPrePanel();
    }

    /* The journal's "USE WITH SCRAPPY" hands over the approved record. Only this callback can
     * create an attachment, and it never sends anything. */
    function useApproved(c, prep) {
      if (destroyed || !prep || !prep.handoff) return;
      var rec = prep.handoff;
      var sel = bb.api && bb.api._state && bb.api._state.sel;
      var selInfo = (sel && sel.text && rec.budget === sel.budget_bytes)
        ? { included: sel.records_included, omitted: (sel.omitted || []).map(function (x) { return { kind: x.kind, reason: x.reason, text: str(x.text).slice(0, 70) }; }) }
        : null;
      var att = { mode: c.mode, caseId: prep.caseId, handoffId: rec.handoff_id, text: str(rec.packet),
        approvedBy: rec.approval && rec.approval.by, approvedAt: rec.approval && rec.approval.at, edited: !!rec.edited, visit: c.visit, selection: selInfo,
        localApproval: true, status: null };
      if (c.mode === 'in-case') {
        var st = ctx.getState();
        if (prep.caseId !== c.caseId || st.caseId !== c.caseId || st.caseVisit !== c.visit) {
          setBBMsg('Refused: this memory belongs to ' + prep.caseId + ' but the open case is ' + st.caseId + '. Case identity is never rebound - nothing was attached.', 'err');
          return;
        }
        var v = verifyAttachment(storeNow(), att, bb.baseline, { mode: 'in-case', caseId: st.caseId, visit: st.caseVisit });
        if (!v.ok) { setBBMsg('Not attached: ' + v.reason, 'err'); return; }
        curIn = att; inMsg = null;
        closeBB(false);
        st.tab = 'conversation';
        if (st.workbench && st.hw) st.hw.panel = 'analyst';
        if (ctx.redraw) ctx.redraw();
      } else {
        var v2 = verifyAttachment(storeNow(), att, bb.baseline, { mode: 'pre-case' });
        if (!v2.ok) { setBBMsg('Not attached: ' + v2.reason, 'err'); return; }
        curPre = att; preMsg = null;
        closeBB(false);
        var scr = ctx.scrappy && ctx.scrappy();
        if (scr) { if (!scr.isOpen()) scr.open(); else if (scr.redraw) scr.redraw(); }
      }
    }

    function selectionHtml(att) {
      if (!att.selection) return '';
      var om = att.selection.omitted || [];
      return '<details class="rc-uni-omit"><summary>' + esc(att.selection.included) + ' record(s) included - ' + om.length + ' omitted (why)</summary>' +
        om.map(function (x) { return '<div class="rc-faint">[' + esc(x.kind) + '] ' + esc(x.text) + ' - ' + esc(x.reason) + '</div>'; }).join('') + '</details>';
    }
    function attachmentHtml(att, check, gate, where) {
      var ready = check.ok && gate.ok && !att.status;
      var sizes = where === 'in'
        ? 'question ' + check.questionBytes + ' / ' + LIMITS.IN_CASE_QUESTION_BYTES + ' UTF-8 bytes; request body ' + check.bodyBytes + ' / ' + LIMITS.IN_CASE_BODY_BYTES + ' bytes'
        : 'memory ' + check.selectorBytes + ' / ' + LIMITS.PRE_CASE_SELECTOR_BYTES + ' UTF-8 bytes; question ' + check.composerChars + ' / ' + LIMITS.PRE_CASE_COMPOSER_CHARS + ' characters; full prompt ' + check.promptChars + ' / ' + LIMITS.PRE_CASE_API_PROMPT_CHARS + ' characters';
      var status = att.status === 'sending' ? 'SENDING - not yet used'
        : att.status === 'unconfirmed' ? 'SUBMITTED - admission NOT confirmed; not marked used; not re-sent'
        : ready ? 'READY - exact approved text, NOT YET USED' : 'NOT READY';
      var problems = [].concat(gate.ok ? [] : [gate.reason], check.conflicts || []);
      return '<div class="rc-uni-mem" data-uni-mem="' + where + '" data-uni-ready="' + (ready ? '1' : '0') + '">' +
        '<div class="rc-uni-mem-h"><b>APPROVED BADGERBOOK MEMORY</b> <span class="rc-st ' + (ready ? 'rc-obs' : 'rc-warn') + '" data-uni-mem-status>' + esc(status) + '</span></div>' +
        '<div class="rc-faint">Approved by ' + esc(att.approvedBy || '?') + (att.edited ? ' (operator-edited before approval)' : ' (unedited selection)') +
          ' - case ' + esc(att.caseId) + '. Research memory is guidance, not evidence.</div>' +
        '<div class="rc-faint" data-uni-mem-sizes>' + esc(sizes) + '</div>' +
        (problems.length ? '<div class="rc-banner rc-warn" data-uni-mem-conflict>' + esc(problems.join(' ')) + ' The approved text was NOT shortened. Edit it in BadgerBook and approve it again.</div>' : '') +
        selectionHtml(att) +
        '<details class="rc-uni-mem-text"><summary>Exact text that will be sent</summary><pre data-uni-mem-text>' + esc(att.text) + '</pre></details>' +
        '<div class="rc-uni-mem-row">' +
          '<button type="button" class="rc-send" data-uni-act="mem-ask-' + where + '"' + (ready ? '' : ' disabled') + '>' + (where === 'in' ? 'Ask analyst with approved memory' : 'Ask Scrappy with approved memory') + '</button> ' +
          '<button type="button" class="rc-btn ghost sm" data-uni-act="mem-edit-' + where + '">Edit in BadgerBook</button> ' +
          '<button type="button" class="rc-btn ghost sm" data-uni-act="mem-remove-' + where + '">Remove</button>' +
        '</div></div>';
    }

    /* ---------------- in-case attachment panel (inserted before the R2 composer) ---------------- */
    var inPanel = box('rc-uni-mem-wrap rc-uni-mem-wrap-in');
    function inCtx() { var st = ctx.getState(); return { mode: 'in-case', caseId: st.caseId, visit: st.caseVisit }; }
    function renderInPanel() {
      var html = '';
      if (inMsg) html += '<div class="rc-banner ' + (inMsg.kind === 'err' ? 'rc-warn' : 'rc-info') + '" data-uni-mem-msg>' + esc(inMsg.t) + '</div>';
      if (curIn) {
        var gate = verifyAttachment(storeNow(), curIn, null, inCtx());
        html += attachmentHtml(curIn, checkInCase(curIn.text), gate, 'in');
      }
      inPanel.innerHTML = html;
      return html;
    }
    inPanel.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-uni-act]') : null;
      if (!b || destroyed) return;
      var act = b.getAttribute('data-uni-act');
      if (act === 'mem-remove-in') { curIn = null; inMsg = { t: 'Approved memory removed - nothing was sent.', kind: 'info' }; renderInPanel(); }
      if (act === 'mem-edit-in') {
        var att = curIn;
        curIn = null; inMsg = { t: 'Attachment removed for editing - approve the edited text in BadgerBook to attach it again.', kind: 'info' };
        renderInPanel(); openInCaseBadgerBook();
        if (att) reviewMemoryAgain({ handoff_id: att.handoffId }, att.text, att.caseId);
      }
      if (act === 'mem-ask-in') askInCase();
    });
    function askInCase() {
      var st = ctx.getState();
      var att = curIn;
      if (!att || att.status === 'sending') return;
      if (st.asking) { inMsg = { t: 'An analyst request is already pending - nothing else was sent.', kind: 'err' }; renderInPanel(); return; }
      var store = storeNow();
      var gate = verifyAttachment(store, att, null, inCtx());
      var chk = checkInCase(att.text);
      if (!gate.ok || !chk.ok) { inMsg = { t: 'Not sent: ' + (gate.ok ? chk.conflicts.join(' ') : gate.reason), kind: 'err' }; renderInPanel(); return; }
      att.status = 'sending'; inMsg = null;
      var started = ctx.askExact(att.text, function (res) {
        if (destroyed || curIn !== att) return;
        if (res && res.admitted) {
          var ref = 'in-case analyst ask confirmed by response - case ' + res.caseId + (res.turnId ? ' analyst turn ' + res.turnId : '') + ' (visit ' + res.visit + ')';
          try { store.markHandoffUsed(att.caseId, att.handoffId, ref); inMsg = { t: 'USED - the exact approved memory was included in an authorized analyst request (' + ref + ').', kind: 'info' }; }
          catch (e) { inMsg = { t: 'The request was admitted but USED could not be recorded: ' + str(e.message || e), kind: 'err' }; }
          curIn = null;
        } else {
          att.status = null;
          inMsg = { t: 'The request was not confirmed as admitted' + (res && res.code ? ' [' + res.code + ']' : '') + ' - the memory is NOT marked used and was not re-sent.', kind: 'err' };
        }
      });
      if (!started) { att.status = null; inMsg = { t: 'Not sent - the case view refused the submission.', kind: 'err' }; }
      renderInPanel();
    }

    /* ---------------- pre-case memory panel (inserted before the drawer composer) ---------------- */
    var prePanel = box('rc-uni-mem-wrap rc-uni-mem-wrap-pre');
    function preTeach() { var scr = ctx.scrappy && ctx.scrappy(); return scr && scr._view ? scr._view.teach : 'beginner'; }
    function renderPrePanel() {
      var html = '<div class="rc-uni-mem-open"><span class="rc-faint">Research memory (BadgerBook):</span> ' +
        '<button type="button" class="rc-btn ghost sm" data-uni-act="bb-open-pre">' + (preJournalId ? 'Open BadgerBook' : 'Start Scrappy’s field journal') + '</button></div>';
      if (fieldNoteMsg) html += '<p class="rc-faint" data-field-note-notice>' + esc(fieldNoteMsg) + '</p>';
      if (preMsg) html += '<div class="rc-banner ' + (preMsg.kind === 'err' ? 'rc-warn' : 'rc-info') + '" data-uni-mem-msg>' + esc(preMsg.t) + '</div>';
      if (curPre) {
        var gate = verifyAttachment(storeNow(), curPre, null, { mode: 'pre-case' });
        html += attachmentHtml(curPre, checkPreCase(curPre.text, preTeach(), S && S.buildPrompt), gate, 'pre');
      }
      prePanel.innerHTML = html;
    }
    prePanel.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-uni-act]') : null;
      if (!b || destroyed) return;
      var act = b.getAttribute('data-uni-act');
      if (act === 'bb-open-pre') openPreCaseBadgerBook();
      if (act === 'mem-remove-pre') { curPre = null; preMsg = { t: 'Approved memory removed - nothing was sent.', kind: 'info' }; renderPrePanel(); }
      if (act === 'mem-edit-pre') {
        var att = curPre;
        curPre = null; preMsg = { t: 'Attachment removed for editing - approve the edited text in BadgerBook to attach it again.', kind: 'info' };
        renderPrePanel(); openPreCaseBadgerBook();
        if (att) reviewMemoryAgain({ handoff_id: att.handoffId }, att.text, att.caseId);
      }
      if (act === 'mem-ask-pre') askPreCase();
    });
    function askPreCase() {
      var scr = ctx.scrappy && ctx.scrappy();
      var att = curPre;
      if (!att || !scr || att.status === 'sending') return;
      if (scr.isAsking()) { preMsg = { t: 'A question is already pending - nothing else was sent.', kind: 'err' }; renderPrePanel(); return; }
      var store = storeNow();
      var gate = verifyAttachment(store, att, null, { mode: 'pre-case' });
      var chk = checkPreCase(att.text, preTeach(), S && S.buildPrompt);
      if (!gate.ok || !chk.ok) { preMsg = { t: 'Not sent: ' + (gate.ok ? chk.conflicts.join(' ') : gate.reason), kind: 'err' }; renderPrePanel(); return; }
      att.status = 'sending'; preMsg = null;
      var r = scr.submitExact(att.text, { onAdmitted: function (jobId) {
        if (destroyed) return;
        var ref = 'pre-case Scrappy request admitted as job ' + jobId;
        try { store.markHandoffUsed(att.caseId, att.handoffId, ref); preMsg = { t: 'USED - the exact approved memory was included in an authorized pre-case request (' + ref + ').', kind: 'info' }; }
        catch (e) { preMsg = { t: 'Admitted, but USED could not be recorded: ' + str(e.message || e), kind: 'err' }; }
        if (curPre === att) curPre = null;
        renderPrePanel();
      } });
      if (!r || !r.ok) {
        att.status = null;
        preMsg = { t: 'Not sent' + (r && r.code ? ' [' + r.code + ']' : '') + ' - the memory is not marked used.', kind: 'err' };
        renderPrePanel();
      } else if (curPre === att) {
        /* submitted: the drawer now tracks it in the ledger; the memory is consumed by this one POST */
        att.status = 'sending'; att.localId = r.localId;
        renderPrePanel();
      }
    }

    /* ---------------- pre-case presence observer (operation-bound avatar) ---------------- */
    var precasePresence = {
      avatarSlot: true,
      afterDraw: function (el) {
        if (destroyed || !el) return;
        var slot = el.querySelector('[data-scrappy-avatar-slot]');
        if (slot) slot.appendChild(preBox); else detach(preBox);
        var comp = el.querySelector('.rc-scrappy-composer');
        if (comp && comp.parentNode) { renderPrePanel(); comp.parentNode.insertBefore(prePanel, comp); } else detach(prePanel);
      },
      open: function () { if (!destroyed) preHooks.onOpen(); },
      start: function (it, kind) {
        if (destroyed) return null;
        return { h: preHooks.onAskStart(), kind: kind, localId: it && it.localId, question: it && it.question };
      },
      progress: function (op, p) {
        if (destroyed || !op || !op.h || !op.h.isCurrent()) return;
        if (p && typeof p.partial === 'string' && p.partial.length > 0) preCtl.setState('speaking', { hasContent: true });
      },
      settle: function (op, r, presented) {
        if (destroyed || !op || !op.h) return;
        if (curPre && curPre.localId && op.localId === curPre.localId && !(r && r.jobId)) {
          /* the exact-memory POST ended without a confirmed job id: never USED, never re-sent */
          curPre.status = 'unconfirmed';
          preMsg = { t: 'The memory question was submitted but its admission was not confirmed' + (r && r.code ? ' [' + r.code + ']' : '') + ' - it is NOT marked used and was not re-sent. Remove it, or approve again to ask anew.', kind: 'err' };
        }
        if (presented !== true) return;   /* only a PRESENTED outcome reacts */
        if (r && r.ok && r.jobId && r.answer) confirmedAnswer({ mode: 'pre-case', case_id: null,
          response_id: r.jobId, question: op.question, answer: r.answer, truncated: !!r.truncated, confirmed: true });
        op.h.settle(r || { ok: false, code: 'UNKNOWN', confirmed: false });
      },
      invalidate: function () { if (!destroyed) preHooks.onInvalidate(); }
    };

    /* ---------------- in-case projection after every host draw ---------------- */
    var inKey = null;
    function afterDraw(st) {
      if (destroyed || !st) return;
      if (st.view !== 'workspace' || !st.caseId) {
        if (inKey !== null) { inCtl.invalidate(); inKey = null; }
        curIn = null; inMsg = null;
        detach(inBox); detach(inPanel);
        if (bb.ctx && bb.ctx.mode === 'in-case') closeBB(true);
        return;
      }
      var key = st.caseId + '#' + st.caseVisit;
      if (key !== inKey) {
        inKey = key;
        inCtl.invalidate();                               /* new visit: nothing carries over */
        if (curIn && (curIn.caseId !== st.caseId || curIn.visit !== st.caseVisit)) curIn = null;
        inMsg = null;
        if (bb.ctx && bb.ctx.mode === 'in-case' && bb.key !== 'in:' + key) closeBB(true);
      }
      A.applyInCase(inCtl, st);                           /* current adopted host state only */
      var slot = mountEl.querySelector('[data-uni-avatar-slot="incase"]');
      if (!slot) {
        var anchor = mountEl.querySelector('.rc-left .rc-wl-kind');
        if (anchor && anchor.parentNode) { slot = doc.createElement('div'); slot.setAttribute('data-uni-avatar-slot', 'incase'); slot.className = 'rc-uni-slot-in'; anchor.parentNode.insertBefore(slot, anchor.nextSibling); }
      }
      if (slot) slot.appendChild(inBox); else detach(inBox);
      var noteNotice = inBox.querySelector('[data-field-note-notice]');
      if (!noteNotice) { noteNotice = doc.createElement('p'); noteNotice.className = 'rc-faint'; noteNotice.setAttribute('data-field-note-notice', '1'); inBox.appendChild(noteNotice); }
      noteNotice.textContent = inNoteMsg && inNoteMsg.caseId === st.caseId && inNoteMsg.visit === st.caseVisit ? inNoteMsg.text : '';
      var comp = mountEl.querySelector('.rc-composer');
      if (comp && comp.parentNode && (curIn || inMsg)) { renderInPanel(); comp.parentNode.insertBefore(inPanel, comp); }
      else detach(inPanel);
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      try { inCtl.destroy(); } catch (e) { }
      try { preCtl.destroy(); } catch (e) { }
      [preBox, inBox, inPanel, prePanel].forEach(detach);
      if (bb.el) { detach(bb.el); bb.el = null; }
      bb.api = null; bb.host = null; bb.ctx = null; bb.key = null;
      curIn = curPre = null; inMsg = preMsg = null;
      if (root.__rcUnified === api) root.__rcUnified = null;
      if (root.__RC_UNIFIED_AVATAR === api) root.__RC_UNIFIED_AVATAR = null;
    }

    var api = {
      precasePresence: precasePresence,
      afterDraw: afterDraw,
      destroy: destroy,
      openInCaseBadgerBook: openInCaseBadgerBook,
      openPreCaseBadgerBook: openPreCaseBadgerBook,
      confirmedAnswer: confirmedAnswer,
      isDestroyed: function () { return destroyed; },
      _debug: {
        preCtl: preCtl, inCtl: inCtl, bb: bb,
        attachment: function () { return { inCase: curIn, preCase: curPre, inMsg: inMsg, preMsg: preMsg }; },
        store: storeNow
      }
    };
    root.__rcUnified = api;
    root.__RC_UNIFIED_AVATAR = api;     /* tells re-lab-scrappy.js to render the avatar slot */
    return api;
  }

  var API = {
    LIMITS: LIMITS, QUESTION_MARK: QUESTION_MARK,
    byteLen: byteLen, codePoints: codePoints, declaredChannel: declaredChannel,
    checkInCase: checkInCase, checkPreCase: checkPreCase,
    verifyAttachment: verifyAttachment, baselineIds: baselineIds,
    create: create
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationRELabScrappyUnified = API;
})(typeof window !== 'undefined' ? window : globalThis);
