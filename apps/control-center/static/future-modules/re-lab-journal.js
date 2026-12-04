/* AI NATION RE LAB — Scrappy's Field Journal R0 (frontend, self-contained).
 *
 * KIMI-owned isolated module (see control-center/docs/SCRAPPY-FIELD-JOURNAL-R0.md):
 *   - a CASE-SCOPED research memory: what was learned, what failed, what is unknown,
 *     what to try next. One journal per case; case histories never mix.
 *   - EVIDENCE TRUTH is non-negotiable: every entry carries an explicit KIND from a fixed
 *     taxonomy (backend-verified / operator-note / model-interpretation / hypothesis /
 *     failed-attempt / open-question). A model's statement is never a verified fact.
 *     Manual notes never become Case Fabric OBSERVED evidence; only the existing
 *     authoritative backend establishes those states, and this module never writes to it.
 *   - SESSION HANDOFF: a deterministic, budget-bounded research packet assembled ONLY from
 *     real stored entries. Nothing is invented; anything that does not fit the byte budget
 *     is listed under EXCLUDED, never silently dropped. The packet is reviewable and
 *     editable, REQUIRES explicit human approval, and is only "prepared" (never submitted)
 *     into a next-question context by the host. This module performs NO model invocation;
 *     "inherited" is claimed only after the host records that a real authorized request
 *     actually included the packet (markHandoffUsed).
 *   - PERSISTENCE: versioned journal schema + pluggable adapter. R0 ships a localStorage
 *     adapter that reports itself truthfully as LOCAL (this browser only, not durable
 *     across browsers/machines, not backend). JSON export/import with identity+schema
 *     validation; a failed import preserves the existing data. R1-B B1: the adapters
 *     THEMSELVES demote imported authority claims (see sanitizeJournalDoc) — the import
 *     boundary lives at the persistence layer, so no caller can skip sanitization. The
 *     JournalAdapter interface is documented for a future server-backed durable adapter;
 *     no new production database API is introduced here.
 *   - MODEL-INDEPENDENT: the packet is plain structured text consumable by Qwen, Bonsai
 *     or any future local model; a fresh model session needs no previous conversation.
 *
 * Standalone demo (no backend, no network): re-lab-journal-demo.html.
 */
(function (root) {
  'use strict';

  /* ============================== constants ============================== */

  var SCHEMA = 'scrappy-field-journal/1';
  var STORAGE_NS = 'rc-scrappy-journal/v1/';
  /* The frozen Case Fabric contract caps POST bodies at 16,384 bytes
   * (re-lab-case-client.js MAX_BODY). A handoff travels inside a future question
   * context, so the packet itself stays well under that, leaving room for the
   * persona prefix and the operator's question. */
  var CONTRACT_MAX_BODY = 16384;
  var DEFAULT_HANDOFF_BUDGET = 12288;
  /* The mark describes the ARTIFACT, not a stage it has not reached: a built packet is a
   * bounded research packet under review — approval is recorded separately (named operator,
   * timestamp, note) on the handoff record at approve time. R1-B B1 corrects the inherited
   * "(approved, bounded)" wording that described unapproved review drafts as approved. */
  var HANDOFF_MARK = '--- SCRAPPY FIELD JOURNAL HANDOFF (bounded research packet — approval recorded separately) ---';

  /* Fixed truth taxonomy (section 2 of the charter). UI labels keep the operator
   * honest about what kind of knowledge each entry is. */
  var KINDS = Object.freeze({
    'backend-verified': {
      w: 'BACKEND-VERIFIED', cls: 'obs', g: '■',
      desc: 'Supported by an existing case evidence ID. The journal only REFERENCES the ' +
            'backend evidence; it never creates or promotes evidence states.'
    },
    'operator-note': {
      w: 'OPERATOR NOTE', cls: 'na', g: '✎',
      desc: 'Recorded manually by the operator. Not independently verified. Never becomes ' +
            'Case Fabric OBSERVED evidence from here.'
    },
    'model-interpretation': {
      w: 'MODEL INTERPRETATION', cls: 'der', g: '◫',
      desc: 'Something a model said. Useful direction, not a fact until backed by real evidence.'
    },
    'hypothesis': {
      w: 'HYPOTHESIS', cls: 'inf', g: '◇',
      desc: 'A potential explanation that has not been proven.'
    },
    'failed-attempt': {
      w: 'FAILED ATTEMPT', cls: 'unk', g: '⊘',
      desc: 'What was tried, what happened, why it may have failed, and whether to repeat it.'
    },
    'open-question': {
      w: 'OPEN QUESTION', cls: 'unk', g: '?',
      desc: 'What still needs investigation.'
    }
  });
  var KIND_KEYS = Object.keys(KINDS);

  /* Section model (section 1 of the charter). next_experiment is a singleton slot that
   * always requires normal human approval before any use. */
  var SECTIONS = Object.freeze({
    current_objective:   { w: 'CURRENT OBJECTIVE',    kinds: null },               /* free text slot */
    confirmed_findings:  { w: 'CONFIRMED FINDINGS',   kinds: ['backend-verified'] },
    operator_notes:      { w: 'RESEARCH NOTES',       kinds: ['operator-note', 'model-interpretation'] },
    hypotheses:          { w: 'HYPOTHESES',           kinds: ['hypothesis'] },
    attempts_failures:   { w: 'ATTEMPTS & FAILURES',  kinds: ['failed-attempt'] },
    open_questions:      { w: 'OPEN QUESTIONS',       kinds: ['open-question'] },
    next_experiment:     { w: 'NEXT EXPERIMENT',      kinds: null }                /* approval-gated slot */
  });
  var LIST_SECTIONS = ['confirmed_findings', 'operator_notes', 'hypotheses',
                       'attempts_failures', 'open_questions'];

  /* ============================== utilities ============================== */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function str(x) { return String(x == null ? '' : x); }
  function trim(x) { return str(x).trim(); }
  function nowIso() { return new Date().toISOString(); }
  function uid(prefix) {
    var r = '';
    try { r = (root.crypto && root.crypto.getRandomValues)
      ? Array.prototype.map.call(root.crypto.getRandomValues(new Uint8Array(5)), function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('')
      : Math.random().toString(16).slice(2, 12).replace('.', ''); } catch (e) { r = String(Date.now()); }
    return prefix + '-' + Date.now().toString(36) + '-' + r;
  }
  function byteLen(s) {
    try { return (typeof TextEncoder !== 'undefined') ? new TextEncoder().encode(s).length
      : unescape(encodeURIComponent(s)).length; } catch (e) { return str(s).length; }
  }
  function deepClone(o) { return JSON.parse(JSON.stringify(o)); }

  /* ============================== data model ============================== */

  function createEntry(section, kind, text, opts) {
    opts = opts || {};
    if (!SECTIONS[section]) throw new Error('unknown journal section: ' + section);
    if (!KINDS[kind]) throw new Error('unknown entry kind: ' + kind);
    var allowed = SECTIONS[section].kinds;
    if (allowed && allowed.indexOf(kind) < 0) {
      throw new Error('kind ' + kind + ' is not allowed in section ' + section);
    }
    var refs = arr(opts.evidence_refs).map(function (r) {
      return isObj(r) ? { evidence_id: str(r.evidence_id), note: str(r.note) } : { evidence_id: str(r), note: '' };
    }).filter(function (r) { return r.evidence_id; });
    if (kind === 'backend-verified' && !refs.length) {
      throw new Error('backend-verified entries require at least one real evidence reference');
    }
    return {
      entry_id: uid('rj'), section: section, kind: kind,
      text: trim(text),
      evidence_refs: refs,
      /* failed-attempt first-class fields (section 6 of the charter) */
      attempt: kind === 'failed-attempt' ? {
        goal: trim(opts.goal), approach: trim(opts.approach),
        outcome: trim(opts.outcome), suspected_reason: trim(opts.suspected_reason),
        repeat: (opts.repeat === 'yes' || opts.repeat === 'no' || opts.repeat === 'maybe') ? opts.repeat : 'maybe'
      } : null,
      status: 'open',            /* open | corrected | superseded */
      history: [],               /* corrections preserve enough history to explain themselves */
      created_at: opts.now || nowIso(),
      updated_at: opts.now || nowIso()
    };
  }

  function createJournal(caseIdentity, opts) {
    opts = opts || {};
    var ci = isObj(caseIdentity) ? caseIdentity : {};
    if (!trim(ci.case_id)) throw new Error('a journal requires a case_id');
    return {
      schema: SCHEMA,
      journal_id: uid('j'),
      case_id: str(ci.case_id),
      case_label: trim(ci.case_label) || str(ci.case_id),
      created_at: opts.now || nowIso(),
      updated_at: opts.now || nowIso(),
      current_objective: trim(ci.objective) || '',
      next_experiment: null,     /* {text, requires_approval:true, proposed_at, approval:null} */
      entries: [],               /* all list-section entries, tagged by .section */
      lessons: [],               /* transferable techniques (Harness²-style), per-case, review-gated */
      handoffs: []               /* built/reviewed/approved/prepared packets, most recent last */
    };
  }

  /* -------- research lessons (minimal, future-compatible; Harness²-inspired) --------
   * A lesson is a TRANSFERABLE technique, kept separate from ordinary case notes. It is
   * born PROPOSED — a model preferring an approach never makes it authoritative — and only
   * an explicit operator review/approval (or an approved cross-case adoption) promotes it.
   * Approved lessons enter handoff packets as guidance; provenance and confidence always
   * travel with the lesson so the next session knows how much to trust it. */
  var LESSON_OUTCOMES = Object.freeze({ useful: 'USEFUL', unsuccessful: 'UNSUCCESSFUL' });
  var LESSON_CONFIDENCE = Object.freeze({ low: 'LOW', medium: 'MEDIUM', high: 'HIGH' });

  function createLesson(caseId, l, opts) {
    opts = opts || {};
    l = isObj(l) ? l : {};
    if (!trim(l.domain)) throw new Error('a lesson requires a domain / applicability');
    if (!trim(l.cue)) throw new Error('a lesson requires a cue (when it may be relevant)');
    if (!trim(l.lesson)) throw new Error('a lesson requires the lesson text');
    var outcome = l.outcome === 'useful' || l.outcome === 'unsuccessful' ? l.outcome : null;
    if (!outcome) throw new Error('lesson outcome must be "useful" or "unsuccessful"');
    var confidence = LESSON_CONFIDENCE[l.confidence] ? l.confidence : null;
    if (!confidence) throw new Error('lesson confidence must be low, medium or high');
    var provenance = KINDS[l.provenance] ? l.provenance : null;
    if (!provenance) throw new Error('lesson provenance must be one of the journal truth kinds');
    var refs = arr(l.evidence_refs).map(function (r) {
      return isObj(r) ? { evidence_id: str(r.evidence_id), note: str(r.note) } : { evidence_id: str(r), note: '' };
    }).filter(function (r) { return r.evidence_id; });
    if (provenance === 'backend-verified' && !refs.length) {
      throw new Error('backend-verified lessons require at least one real evidence reference');
    }
    var status = l.review_status === 'operator-approved' ? 'operator-approved' : 'proposed';
    return {
      lesson_id: uid('rl'), case_id: str(caseId),
      domain: trim(l.domain), cue: trim(l.cue), lesson: trim(l.lesson),
      outcome: outcome, confidence: confidence,
      uncertainty: trim(l.uncertainty),                 /* free text; may itself be uncertain */
      provenance: provenance, evidence_refs: refs,
      review_status: status,
      review: status === 'operator-approved'
        ? { by: trim(l.reviewed_by) || 'operator', at: opts.now || nowIso(), note: trim(l.review_note) }
        : null,
      origin: isObj(l.origin) ? deepClone(l.origin) : null,  /* set on cross-case adoption */
      revisions: [],                                    /* {at, by, text, reason} */
      review_history: [],      /* R0.1: prior approvals kept as audit info when content changes
                                *  {by, at, note, approved_text} — never an authorization for
                                *  current content */
      created_at: opts.now || nowIso(),
      updated_at: opts.now || nowIso()
    };
  }

  function validateLesson(x, i) {
    var p = 'lesson[' + i + ']';
    if (!isObj(x)) return [p + ' is not an object'];
    var errs = [];
    if (!trim(x.lesson_id)) errs.push(p + ' missing lesson_id');
    if (!trim(x.case_id)) errs.push(p + ' missing originating case_id');
    if (!trim(x.domain)) errs.push(p + ' missing domain');
    if (!trim(x.cue)) errs.push(p + ' missing cue');
    if (!trim(x.lesson)) errs.push(p + ' missing lesson text');
    if (x.outcome !== 'useful' && x.outcome !== 'unsuccessful') errs.push(p + ' bad outcome');
    if (!LESSON_CONFIDENCE[x.confidence]) errs.push(p + ' bad confidence');
    if (!KINDS[x.provenance]) errs.push(p + ' bad provenance');
    if (x.review_status !== 'proposed' && x.review_status !== 'operator-approved') errs.push(p + ' bad review_status');
    return errs;
  }

  function validateJournal(doc) {
    var errors = [];
    if (!isObj(doc)) { return { ok: false, errors: ['import is not a JSON object'] }; }
    if (doc.schema !== SCHEMA) errors.push('unsupported schema "' + str(doc.schema) + '" (expected ' + SCHEMA + ')');
    if (!trim(doc.case_id)) errors.push('missing case_id (journal identity)');
    if (doc.case_id && typeof doc.case_id !== 'string') errors.push('case_id must be a string');
    if (!Array.isArray(doc.entries)) errors.push('entries must be an array');
    if (doc.entries) doc.entries.forEach(function (e, i) {
      if (!isObj(e)) { errors.push('entry[' + i + '] is not an object'); return; }
      if (!SECTIONS[e.section]) errors.push('entry[' + i + '] has unknown section ' + str(e.section));
      if (!KINDS[e.kind]) errors.push('entry[' + i + '] has unknown kind ' + str(e.kind));
    });
    if (doc.lessons !== undefined) {
      if (!Array.isArray(doc.lessons)) errors.push('lessons must be an array');
      else doc.lessons.forEach(function (x, i) { validateLesson(x, i).forEach(function (e) { errors.push(e); }); });
    }
    return { ok: errors.length === 0, errors: errors };
  }

  /* ============================== persistence ============================== */
  /* JournalAdapter interface (documented contract for a future durable backend):
  *   describe()                 -> { kind, available, durable, note }
  *   load(caseId)               -> journal object | null        (null = none; throw only on real IO fault)
  *   save(journal)              -> { ok:true } | { ok:false, error }
  *   listCases()                -> [{ case_id, case_label, updated_at }] sorted by case_id
  *   remove(caseId)             -> { ok:true } | { ok:false, error }
  *   exportAll()                -> { ok, json }                  (explicit operator export)
  *   importAll(json)            -> { ok, error?, imported, conflicts, identical }
  *
  * IMPORT CONTRACT (R1-B B1 — single authority boundary, applies to EVERY adapter):
  *   1. Run validateImportBatch first; ANY structural failure aborts before any write.
  *   2. Run sanitizeJournalDoc on every document (pass null when no evidence provider is
  *      available — conservative flagging). Imported authority claims must never become
  *      active through ANY import path, including raw adapter references.
  *   3. Existing, DIFFERENT copies of the same case_id are conflicts: report and skip —
  *      never overwrite, never silently discard. Identical copies dedupe.
  *   4. Atomicity guarantees to state precisely: validation is abort-all; writes are
  *      per-document atomic; cross-document batches are NOT transactional unless the
  *      implementation actually provides and tests rollback — say what you built.
  * A future server-backed durable adapter MUST honor this contract (e.g. by delegating to
  * these shared helpers); none is built here because that would require new server routes.
  * The localStorage adapter below is the reference implementation. NO production database
  * API is introduced by this task — Grok Bot owns the final wiring after core RE Lab
  * convergence. */


  function MemoryAdapter() {
    var map = Object.create(null);
    return {
      describe: function () {
        return { kind: 'memory', available: true, durable: false,
          note: 'In-memory only — nothing survives a reload. Tests and scratch use.' };
      },
      load: function (caseId) { return map[caseId] ? deepClone(map[caseId]) : null; },
      save: function (j) { map[j.case_id] = deepClone(j); return { ok: true }; },
      listCases: function () {
        return Object.keys(map).sort().map(function (k) {
          return { case_id: k, case_label: map[k].case_label, updated_at: map[k].updated_at };
        });
      },
      remove: function (caseId) { delete map[caseId]; return { ok: true }; },
      exportAll: function () {
        return { ok: true, json: JSON.stringify({ schema: SCHEMA, exported_at: nowIso(), journals: map }, null, 2) };
      },
      importAll: function (json) {
        var parsed = typeof json === 'string' ? safeParse(json) : json;
        var chk = validateImportBatch(parsed);
        if (!chk.ok) return chk;
        /* conflict detection: an existing, DIFFERENT copy of the same identity is never
         * overwritten and never silently discarded — it is reported and skipped, and the
         * local copy stays authoritative. Byte-identical copies are skipped as duplicates. */
        var next = deepClone(map), imported = 0, identical = 0, conflicts = [];
        chk.ids.forEach(function (id) {
          var doc = sanitizeJournalDoc(deepClone(parsed.journals[id]), null);
          if (next[id] !== undefined) {
            if (sameImportContent(next[id], doc)) { identical++; return; }
            conflicts.push({ case_id: id,
              local_updated_at: next[id].updated_at || 'unknown',
              imported_updated_at: doc.updated_at || 'unknown' });
            return;
          }
          next[id] = deepClone(doc); imported++;
        });
        map = next;
        return { ok: true, imported: imported, conflicts: conflicts, identical: identical };
      }
    };
  }

  function safeParse(s) { try { return JSON.parse(s); } catch (e) { return null; } }

  /* Shared import-batch gate (R1-A): structural validation + identity match, run BEFORE any
   * write. A journal file is untrusted input: its storage key must equal its own case_id,
   * otherwise one journal could be made to impersonate another case. Returns {ok, ids} or
   * {ok:false, error} — an aborted import never touches stored data. */
  function validateImportBatch(parsed) {
    if (!isObj(parsed)) return { ok: false, error: 'import is not valid JSON — existing journals preserved' };
    if (!isObj(parsed.journals)) return { ok: false, error: 'import file has no "journals" object — existing journals preserved' };
    var ids = Object.keys(parsed.journals);
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i], doc = parsed.journals[id];
      var v = validateJournal(doc);
      if (!v.ok) return { ok: false, error: 'journal "' + id + '" failed validation: ' + v.errors.join('; ') + ' — existing journals preserved' };
      if (id !== doc.case_id) {
        return { ok: false, error: 'journal key "' + id + '" does not match its own case_id "' + str(doc.case_id) +
          '" — identity mismatch refused, existing journals preserved' };
      }
    }
    return { ok: true, ids: ids };
  }

  /* Conflict/dedupe comparison (R1-B B1): two documents are "the same research content"
   * when equal modulo the journal-level provenance flag `imported`. That flag is an
   * import-time stamp, not research content — without this, re-importing an operator's
   * own unmodified export would manufacture a conflict from the flag alone. Marks that
   * RECORD demotions (review_history, operator_notes, import_sanitized, *_claim fields)
   * remain part of content: a file that lacks the local demotion records IS different. */
  function sameImportContent(a, b) {
    if (!isObj(a) || !isObj(b)) return false;
    var x = deepClone(a), y = deepClone(b);
    delete x.imported; delete y.imported;
    return JSON.stringify(x) === JSON.stringify(y);
  }

  /* Single authority boundary (R1-B B1): EVERY import path — store.importAll AND both
   * concrete adapters' importAll — runs this sanitizer on every imported document before
   * it can become active. Callers cannot accidentally (or deliberately, via a raw adapter
   * reference) skip it: the boundary lives at the persistence layer, not at the store API.
   *
   * `known` is an evidence-id index ({id:true}) for the document's case, or null when the
   * importer has no provider available (adapters). With null, demoted verified entries
   * are CONSERVATIVELY flagged evidence_unresolved whenever they carry refs — an
   * unconfirmable claim is never presented as confirmable.
   *
   * Idempotent by design: only live authority claims are demoted (an already-proposed
   * lesson or operator-note entry is untouched), so a store-level pass with provider
   * knowledge followed by an adapter-level pass without it is safe. Nothing is silently
   * dropped: every demotion is recorded in-place as an inspectable historical claim. */
  function sanitizeJournalDoc(doc, known) {
    doc.imported = true;
    if (doc.auto_draft) doc.auto_draft = false;
    arr(doc.answer_drafts).forEach(function (d) { d.imported = true; });
    arr(doc.entries).forEach(function (e) {
      if (e.source_provenance) e.provenance_imported = true;
      if (e.note_review) { e.note_review_claim = e.note_review; e.note_review = null; }
      if (e.kind !== 'backend-verified') return;
      e.kind = 'operator-note';
      e.section = 'operator_notes';
      if (!Array.isArray(e.operator_notes)) e.operator_notes = [];
      e.operator_notes.push('[imported verified claim] ' + str(e.text));
      e.history = arr(e.history);
      e.history.push({ text: e.text, at: e.updated_at, by: 'import',
        reason: 'imported backend-verified claim demoted — requires local re-verification' });
      arr(e.evidence_refs).forEach(function (r) {
        if (!known || !known[str(r.evidence_id)]) e.evidence_unresolved = true;
      });
      e.import_sanitized = true;
    });
    arr(doc.lessons).forEach(function (x) {
      x.review_history = arr(x.review_history);
      if (x.review_status === 'operator-approved') {
        x.review_history.push({
          by: (x.review && x.review.by) || 'unknown',
          at: (x.review && x.review.at) || x.updated_at,
          note: (x.review && x.review.note) || '',
          approved_text: x.lesson,
          imported_claim: true,
          voided_at: nowIso(),
          void_reason: 'imported approval is a source claim — requires explicit local operator review'
        });
        x.review_status = 'proposed';
        x.review = null;
        x.import_sanitized = true;
      }
    });
    doc.handoffs = arr(doc.handoffs);
    doc.handoffs.forEach(function (h) {
      if (isObj(h) && isObj(h.used)) {
        h.imported_used_claim = h.used;
        h.used = null;
        h.import_sanitized = true;
      }
    });
    if (isObj(doc.next_experiment) && isObj(doc.next_experiment.approval)) {
      doc.next_experiment.imported_approval_claim = doc.next_experiment.approval;
      doc.next_experiment.approval = null;
    }
    return doc;
  }

  /* R0 browser-local persistence. Truthful by contract: available can be false (storage
   * disabled/full/blocked), durable is ALWAYS false, and the note says so in plain words. */
  function LocalStorageAdapter(storage) {
    var st = storage;
    var faulty = false;
    function usable() {
      if (faulty || !st) return false;
      try { var k = STORAGE_NS + '__probe__'; st.setItem(k, '1'); st.removeItem(k); return true; }
      catch (e) { return false; }
    }
    function keys() {
      var out = [];
      try {
        for (var i = 0; i < st.length; i++) {
          var k = st.key(i);
          if (k && k.indexOf(STORAGE_NS) === 0) out.push(k);
        }
      } catch (e) { }
      return out;
    }
    return {
      describe: function () {
        var ok = usable();
        return {
          kind: 'localStorage', available: ok, durable: false,
          note: ok
            ? 'Your research notes are saved in this browser. They survive a page refresh, but aren\'t automatically backed up or shared with other devices. Scrappy only receives notes you choose and approve.'
            : 'UNAVAILABLE — this browser reports local storage as unavailable (disabled, full or blocked). Journals will NOT be saved; use JSON export to keep anything.'
        };
      },
      load: function (caseId) {
        if (!usable()) return null;
        var raw = st.getItem(STORAGE_NS + caseId);
        if (!raw) return null;
        var doc = safeParse(raw);
        if (!validateJournal(doc).ok) return null;   /* unreadable/mismatched data never silently "loads" */
        return doc;
      },
      save: function (j) {
        if (!usable()) return { ok: false, error: 'local storage unavailable' };
        try {
          var doc = deepClone(j); doc.updated_at = nowIso();
          st.setItem(STORAGE_NS + doc.case_id, JSON.stringify(doc));
          return { ok: true };
        } catch (e) {
          if (e && /quota/i.test(str(e.message || e))) {
            try { faulty = true; } catch (e2) { }
            return { ok: false, error: 'local storage quota exceeded — storage now treated as unavailable; export JSON to keep your journals' };
          }
          return { ok: false, error: str(e.message || e) };
        }
      },
      listCases: function () {
        var out = [];
        if (!usable()) return out;
        keys().forEach(function (k) {
          var doc = safeParse(st.getItem(k));
          if (doc && validateJournal(doc).ok) {
            out.push({ case_id: doc.case_id, case_label: doc.case_label, updated_at: doc.updated_at });
          }
        });
        return out.sort(function (a, b) { return a.case_id < b.case_id ? -1 : 1; });
      },
      remove: function (caseId) {
        if (!usable()) return { ok: false, error: 'local storage unavailable' };
        try { st.removeItem(STORAGE_NS + caseId); return { ok: true }; }
        catch (e) { return { ok: false, error: str(e.message || e) }; }
      },
      exportAll: function () {
        if (!usable()) return { ok: false, error: 'local storage unavailable — nothing to export' };
        var journals = {};
        keys().forEach(function (k) {
          var doc = safeParse(st.getItem(k));
          if (doc && validateJournal(doc).ok) journals[doc.case_id] = doc;
        });
        return { ok: true, json: JSON.stringify({ schema: SCHEMA, exported_at: nowIso(), journals: journals }, null, 2) };
      },
      /* Import validates identity + schema of every journal BEFORE touching stored data;
       * any structural failure leaves the existing data exactly as it was. Conflicting
       * identities (a DIFFERENT local copy already exists) are reported and skipped —
       * never overwritten, never silently discarded; the local copy stays authoritative. */
      /* Import validates identity + schema of every journal BEFORE touching stored data;
       * any structural failure leaves the existing data exactly as it was (abort-all).
       * Every imported document is authority-sanitized (see sanitizeJournalDoc): this
       * adapter-level pass is the single import boundary, so even a raw adapter reference
       * cannot activate imported claims. Conflicting identities (a DIFFERENT local copy
       * already exists) are reported and skipped — never overwritten, never silently
       * discarded; the local copy stays authoritative.
       *
       * ATOMICITY (precise — NOT transactional across documents): validation is abort-all
       * before any write; each document is written in a single setItem (per-document
       * atomic — never a partially written JSON doc); a multi-document batch has NO
       * rollback — an IO fault mid-batch (e.g. quota) leaves earlier documents imported
       * and is reported as {ok:false, partial:true}. Export before importing. */
      importAll: function (json) {
        if (!usable()) return { ok: false, error: 'local storage unavailable — import aborted, existing data untouched' };
        var parsed = typeof json === 'string' ? safeParse(json) : json;
        var chk = validateImportBatch(parsed);
        if (!chk.ok) return chk;
        var imported = 0, identical = 0, conflicts = [];
        for (var wi = 0; wi < chk.ids.length; wi++) {
          var id = chk.ids[wi];
          var doc = sanitizeJournalDoc(deepClone(parsed.journals[id]), null);
          var raw = null;
          try { raw = st.getItem(STORAGE_NS + id); } catch (e) { }
          if (raw != null) {
            var local = safeParse(raw);
            if (sameImportContent(local, doc)) { identical++; continue; }
            conflicts.push({ case_id: id,
              local_updated_at: (isObj(local) && local.updated_at) || 'unknown',
              imported_updated_at: doc.updated_at || 'unknown' });
            continue;
          }
          try {
            st.setItem(STORAGE_NS + id, JSON.stringify(doc));
            imported++;
          } catch (e) {
            return { ok: false, partial: true, imported: imported, conflicts: conflicts, identical: identical,
              error: 'import aborted mid-batch after ' + imported + ' journal(s): ' + str(e.message || e) +
                ' — batches are NOT transactional; earlier journals in this file remain imported. Export before importing.' };
          }
        }
        return { ok: true, imported: imported, conflicts: conflicts, identical: identical };
      }
    };
  }

  /* ============================== handoff builder ============================== */
  /* Deterministic: identical journal + options -> byte-identical packet text. Ordering is
   * stable (section order, then created_at, then entry_id) so diffs of two builds mean
   * something. Budget handling is explicit: everything that does not fit is listed under
   * EXCLUDED with its size — the packet can never be silently incomplete. */

  function attemptSummary(e) {
    var a = e.attempt || {};
    var lines = [];
    if (a.goal) lines.push('  Goal: ' + a.goal);
    if (a.approach) lines.push('  Approach: ' + a.approach);
    if (a.outcome) lines.push('  Outcome: ' + a.outcome);
    if (a.suspected_reason) lines.push('  Suspected reason: ' + a.suspected_reason);
    lines.push('  Repeat recommendation: ' + (a.repeat || 'maybe'));
    /* R1-A: the narrative was corrected AFTER these structured fields were recorded —
     * say so inside the packet instead of letting stale fields pose as current truth. */
    if (a.needs_review) lines.push('  ⚠ STRUCTURED FIELDS NEED REVIEW — narrative corrected after these were recorded');
    return lines.join('\n');
  }

  function entryBlock(e, evidenceIndex) {
    var head = '- [' + KINDS[e.kind].w + '] ' + e.text;
    var refs = arr(e.evidence_refs).map(function (r) {
      var st = evidenceIndex[r.evidence_id];
      var tail = r.note ? ' — ' + r.note : '';
      /* R1-A: refs carried in from an import that could not be confirmed against the local
       * case evidence are marked, so a packet never implies local verification it lacks. */
      if (e.evidence_unresolved) tail += ' (UNRESOLVED — not confirmed against local case evidence)';
      return '    ref ' + r.evidence_id + (st ? ' (' + st + ')' : '') + tail;
    }).join('\n');
    var tail = e.kind === 'failed-attempt' ? '\n' + attemptSummary(e) : '';
    return refs ? head + '\n' + refs + tail : head + tail;
  }

  function buildHandoff(journal, opts) {
    opts = opts || {};
    var budget = Math.min(CONTRACT_MAX_BODY - 2048,
      Math.max(1024, parseInt(opts.maxBytes, 10) > 0 ? parseInt(opts.maxBytes, 10) : DEFAULT_HANDOFF_BUDGET));
    var evidenceIndex = {};
    arr(opts.evidence).forEach(function (ev) {
      if (isObj(ev) && ev.evidence_id) evidenceIndex[str(ev.evidence_id)] = str(ev.state || 'UNKNOWN').toUpperCase();
    });

    /* section -> candidate entries (open + corrected stay visible; superseded excluded from
     * the packet but kept in the journal history) */
    var bySection = {};
    LIST_SECTIONS.forEach(function (s) { bySection[s] = []; });
    arr(journal.entries).forEach(function (e) {
      if (bySection[e.section] && e.status !== 'superseded') bySection[e.section].push(e);
    });
    Object.keys(bySection).forEach(function (s) {
      bySection[s].sort(function (a, b) {
        return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1
          : (a.entry_id < b.entry_id ? -1 : 1);
      });
    });

    var parts = [];
    function part(title, lines) {
      if (!lines.length) return;
      parts.push({ title: title, body: lines.join('\n'), bytes: 0 });
    }

    part('CASE', ['- ' + str(journal.case_label) + ' (' + str(journal.case_id) + ')',
      '- Objective: ' + (trim(journal.current_objective) || '(none recorded)')]);
    part('VERIFIED FINDINGS (backend evidence referenced, not re-established by this packet)',
      bySection.confirmed_findings.map(function (e) { return entryBlock(e, evidenceIndex); }));
    part('RESEARCH NOTES (unverified; operator reports or AI suggestions)',
      bySection.operator_notes.map(function (e) { return entryBlock(e, evidenceIndex); }));
    part('MODEL INTERPRETATIONS (direction only, unproven)',
      arr(journal.entries).filter(function (e) { return e.kind === 'model-interpretation' && e.status !== 'superseded'; })
        .map(function (e) { return entryBlock(e, evidenceIndex); }));
    part('HYPOTHESES (unproven)', bySection.hypotheses.map(function (e) { return entryBlock(e, evidenceIndex); }));
    part('ATTEMPTS THAT DID NOT WORK (do not unknowingly repeat; repeat advice may itself be uncertain)',
      bySection.attempts_failures.map(function (e) { return entryBlock(e, evidenceIndex); }));
    part('OPEN QUESTIONS', bySection.open_questions.map(function (e) { return entryBlock(e, evidenceIndex); }));
    if (journal.next_experiment && trim(journal.next_experiment.text)) {
      var ne = journal.next_experiment;
      part('NEXT EXPERIMENT (suggested only — REQUIRES normal human approval before execution)', [
        ne.text,
        'Approval state: ' + (ne.approval ? 'APPROVED by ' + str(ne.approval.by) + ' at ' + str(ne.approval.at) + (ne.approval.note ? ' — ' + ne.approval.note : '')
          : 'NOT APPROVED — this is a suggestion, not an authorized action.')
      ]);
    } else {
      part('NEXT EXPERIMENT', ['(none recorded)']);
    }

    /* Research lessons: ONLY operator-approved lessons ship in the packet. Proposed lessons
     * are counted, never smuggled in — a model preferring an approach confers no authority. */
    var approvedLessons = arr(journal.lessons).filter(function (x) { return x.review_status === 'operator-approved'; });
    var proposedLessons = arr(journal.lessons).filter(function (x) { return x.review_status !== 'operator-approved'; });
    part('RESEARCH LESSONS (operator-approved transferable techniques — guidance, not proof)', approvedLessons.map(function (x) {
      var line = '- [' + LESSON_OUTCOMES[x.outcome] + '] (' + x.domain + ') Cue: ' + x.cue +
        ' — Lesson: ' + x.lesson +
        ' [confidence: ' + LESSON_CONFIDENCE[x.confidence] + (x.uncertainty ? '; uncertainty: ' + x.uncertainty : '') +
        '; provenance: ' + KINDS[x.provenance].w + ']';
      if (x.origin) line += ' (adopted from ' + x.origin.case_id + ')';
      var refs = arr(x.evidence_refs).map(function (r) {
        return '    ref ' + r.evidence_id + (evidenceIndex[r.evidence_id] ? ' (' + evidenceIndex[r.evidence_id] + ')' : '') + (r.note ? ' — ' + r.note : '');
      }).join('\n');
      return refs ? line + '\n' + refs : line;
    }));
    if (proposedLessons.length) {
      part('PROPOSED LESSONS (NOT included — require operator approval before they carry weight)',
        ['- ' + proposedLessons.length + ' proposed lesson(s) in this journal: ' +
          proposedLessons.map(function (x) { return x.domain; }).join('; ')]);
    }

    var refIds = {};
    arr(journal.entries).forEach(function (e) {
      if (e.status === 'superseded') return;
      arr(e.evidence_refs).forEach(function (r) { refIds[r.evidence_id] = true; });
    });
    arr(journal.lessons).forEach(function (x) {
      arr(x.evidence_refs).forEach(function (r) { refIds[r.evidence_id] = true; });
    });
    var refLines = Object.keys(refIds).sort().map(function (id) {
      return '- ' + id + (evidenceIndex[id] ? ' [' + evidenceIndex[id] + ']' : ' [state not visible to this journal — fetch from the case backend before trusting]');
    });
    if (refLines.length) part('EVIDENCE REFERENCES (consult the backend for full content)', refLines);

    /* assemble within budget, whole parts only, never a partial line */
    var excluded = [];
    var chosen = [];
    var header = HANDOFF_MARK + '\nschema: ' + SCHEMA + '\ncase: ' + journal.case_id +
      '\ngenerated: ' + (opts.now || nowIso()) + '\nbudget_bytes: ' + budget + '\n';
    var used = byteLen(header);
    parts.forEach(function (p) {
      var block = '\n## ' + p.title + '\n' + p.body + '\n';
      var n = byteLen(block);
      if (used + n <= budget) { chosen.push(block); used += n; }
      else excluded.push({ title: p.title, bytes: n, reason: 'did not fit the byte budget' });
    });
    var tail = '';
    if (excluded.length) {
      tail = '\n## EXCLUDED (NOT included above — do not assume this packet is complete)\n' +
        excluded.map(function (x) { return '- ' + x.title + ' (' + x.bytes + ' bytes, ' + x.reason + ')'; }).join('\n') + '\n';
    }
    tail += '\n--- END HANDOFF ---\n';
    used += byteLen(tail);
    var text = header + chosen.join('') + tail;

    return {
      handoff_id: uid('ho'),
      created_at: opts.now || nowIso(),
      packet: text,
      bytes: used,
      budget: budget,
      contract_limit: CONTRACT_MAX_BODY,
      fits: used <= CONTRACT_MAX_BODY - 2048,
      excluded: excluded,
      entry_count: arr(journal.entries).filter(function (e) { return e.status !== 'superseded'; }).length
    };
  }

  /* Wrap an APPROVED packet for a model session. Model-independent: plain text, no
   * session state, no model identifiers. The caller (host) owns the actual request. */
  function buildScrappyPrompt(approvedPacket, opts) {
    opts = opts || {};
    var persona =
      'You are Scrappy the Cyber-Badger assisting an AI Nation RE Lab investigation. ' +
      'The operator-approved field journal handoff below is your inherited research memory. ' +
      'Treat each line according to its stated kind: BACKEND-VERIFIED entries reference real case ' +
      'evidence (trust the reference, but you have not re-inspected the evidence yourself); ' +
      'OPERATOR NOTE and MODEL INTERPRETATION entries are unverified; HYPOTHESES are unproven; ' +
      'ATTEMPTS THAT DID NOT WORK are prior failures — do not unknowingly repeat them, but their ' +
      'interpretations may be uncertain so they are not permanently forbidden; OPEN QUESTIONS are ' +
      'unresolved; the NEXT EXPERIMENT was suggested, not executed, and is not an authorization; ' +
      'RESEARCH LESSONS are operator-approved transferable techniques — useful guidance with stated ' +
      'confidence and provenance, never proof, and anything listed under PROPOSED LESSONS or EXCLUDED ' +
      'is not part of your inherited knowledge. ' +
      'Never claim you measured, connected, inspected or executed anything you did not. ' +
      'If the packet lists EXCLUDED sections, say what is missing instead of guessing.';
    var question = trim(opts.question);
    var body = persona + '\n\n' + approvedPacket + '\n\nOperator question: ' + (question || '(ask the operator what to tackle first)');
    return { prompt: body, bytes: byteLen(body), fits: byteLen(body) <= CONTRACT_MAX_BODY };
  }

  /* ============================== question-aware memory selection (R1-B B2) ============================== */
  /* Deterministic, question-aware selection of individual records under an explicit
   * channel byte budget. NO embeddings, no vector store, no model scoring, no inference:
   * ranking uses only explicit identifiers, component names, question terms, attempt
   * conditions and lesson applicability. Identical inputs -> byte-identical output.
   *
   * CHANNELS: the accepted in-case analyst QUESTION limit is 2,048 UTF-8 bytes. That is a
   * different constraint from the frozen 16,384-byte request-body cap (CONTRACT_MAX_BODY)
   * — this module never confuses them: selection budgets the composed QUESTION text, and
   * the host checks the request-body cap separately where it supplies that information.
   * Pre-case Scrappy uses its own explicit channel contract, not the in-case budget. */
  var CHANNELS = Object.freeze({
    'in-case-analyst':  { name: 'in-case-analyst',  questionBudgetBytes: 2048 },
    'pre-case-scrappy': { name: 'pre-case-scrappy', questionBudgetBytes: 4096 }
  });
  var QUESTION_MARK = '--- SCRAPPY QUESTION CONTEXT (selected research memory) ---';
  var STOPWORDS = Object.freeze(('a an and are as at be been but by for from has have i if in is it its of on or so that the this to was were what when where which why with you your do does did can could should would'
    ).split(' ').reduce(function (m, w) { m[w] = true; return m; }, {}));

  function questionTokens(question) {
    var m = trim(question).toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu);
    var seen = {}, out = [];
    arr(m).forEach(function (t) {
      if (t.length < 2 || STOPWORDS[t] || seen[t]) return;
      seen[t] = true; out.push(t);
    });
    return out;
  }

  /* Extract the searchable text of one candidate record (never mutated). */
  function recordText(rec) {
    var parts = [rec.text];
    if (rec.attempt) ['goal', 'approach', 'outcome', 'suspected_reason'].forEach(function (k) { parts.push(rec.attempt[k]); });
    arr(rec.evidence_refs).forEach(function (r) { parts.push(r.evidence_id); });
    if (rec.lesson) {
      parts.push(rec.lesson.domain, rec.lesson.cue, rec.lesson.lesson, rec.lesson.uncertainty);
      arr(rec.lesson.evidence_refs).forEach(function (r) { parts.push(r.evidence_id); });
    }
    return parts.map(str).join(' ').toLowerCase();
  }

  function scoreRecord(rec, tokens) {
    var text = recordText(rec);
    var score = 0, matched = [];
    tokens.forEach(function (t) {
      if (text.indexOf(t) >= 0) { score += 1; matched.push(t); }
    });
    /* explicit evidence/artifact identifiers weigh heavier than prose words */
    var refs = arr(rec.evidence_refs).concat(rec.lesson ? arr(rec.lesson.evidence_refs) : []);
    refs.forEach(function (r) {
      var id = str(r.evidence_id).toLowerCase();
      for (var i = 0; i < tokens.length; i++) {
        if (tokens[i].length >= 2 && id.indexOf(tokens[i]) >= 0) { score += 2; break; }
      }
    });
    /* matching failed experiments carry their conditions with them and rank first among equals */
    var attemptHit = false;
    if (rec.attempt) {
      var at = [rec.attempt.goal, rec.attempt.approach, rec.attempt.outcome, rec.attempt.suspected_reason]
        .map(str).join(' ').toLowerCase();
      tokens.forEach(function (t) { if (at.indexOf(t) >= 0) attemptHit = true; });
    }
    if (rec.kind === 'failed-attempt' && (matched.length || attemptHit)) score += 3;
    /* a lesson whose domain/cue/applicability matches is directly actionable guidance */
    if (rec.lesson && matched.length) score += 1;
    return { score: score, matched: matched, attemptHit: attemptHit };
  }

  /* Candidate pool: current journal only (cross-case reuse stays adoption-only), no
   * superseded material, no unapproved lessons, imported historical claims never
   * elevated (a demoted imported lesson is proposed -> excluded by the same gate). */
  function selectionCandidates(journal) {
    var out = [];
    arr(journal.entries).forEach(function (e) {
      if (e.status === 'superseded') return;
      out.push({ id: e.entry_id, kind: e.kind, section: e.section, text: e.text,
        attempt: e.attempt, evidence_refs: e.evidence_refs, status: e.status,
        evidence_unresolved: e.evidence_unresolved, created_at: e.created_at,
        unresolved: !!e.evidence_unresolved });
    });
    arr(journal.lessons).forEach(function (x) {
      if (x.review_status !== 'operator-approved') return;
      out.push({ id: x.lesson_id, kind: 'lesson', section: 'lessons', text: x.lesson,
        lesson: x, evidence_refs: [], status: 'approved', created_at: x.created_at,
        unresolved: false });
    });
    return out;
  }

  function renderRecordLine(rec) {
    var flags = [];
    if (rec.unresolved) flags.push('UNRESOLVED refs — not confirmed against local evidence');
    if (rec.attempt && rec.attempt.needs_review) flags.push('STRUCTURED FIELDS NEED REVIEW');
    var line = '- [' + (rec.kind === 'lesson' ? 'LESSON' : KINDS[rec.kind].w) + '] ' + rec.text;
    if (rec.attempt) {
      var a = rec.attempt;
      if (a.goal) line += ' | goal: ' + a.goal;
      if (a.outcome) line += ' | outcome: ' + a.outcome;
      if (a.suspected_reason) line += ' | suspected reason: ' + a.suspected_reason;
      line += ' | repeat: ' + (a.repeat || 'maybe');
    }
    arr(rec.evidence_refs).forEach(function (r) {
      line += ' | ref ' + r.evidence_id + (rec.unresolved ? ' (UNRESOLVED)' : '');
    });
    if (rec.lesson) {
      line += ' | domain: ' + rec.lesson.domain + ' | confidence: ' +
        (LESSON_CONFIDENCE[rec.lesson.confidence] || rec.lesson.confidence) +
        ' | provenance: ' + (KINDS[rec.lesson.provenance] || {}).w;
      if (trim(rec.lesson.uncertainty)) line += ' | uncertainty: ' + rec.lesson.uncertainty;
    }
    if (flags.length) line += ' | ⚠ ' + flags.join('; ');
    return line;
  }

  /* Deterministic ranking: score desc, then created_at asc, then id — stable and
   * question-blind only when the question itself is. */
  function rankCandidates(cands) {
    return cands.sort(function (a, b) {
      if (a.score !== b.score) return b.score - a.score;
      if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    });
  }

  /* Select + compose. opts: { question, channel, budgetBytes?, now? }.
   * Returns the full review result: records included/omitted (with per-record reasons),
   * effective byte budget, the exact final text, and whether it fits / is ready.
   * A decisive contradiction (question-relevant record with unresolved evidence) is never
   * silently dropped: if it cannot fit, ready=false and the packet is NOT ready. */
  function composeQuestion(journal, opts) {
    opts = opts || {};
    var question = trim(opts.question);
    var channel = CHANNELS[opts.channel] ? opts.channel : 'in-case-analyst';
    var budget = parseInt(opts.budgetBytes, 10) > 0 ? parseInt(opts.budgetBytes, 10)
      : CHANNELS[channel].questionBudgetBytes;
    var tokens = questionTokens(question);
    var all = selectionCandidates(journal).map(function (c) {
      var s = scoreRecord(c, tokens);
      c.score = s.score; c.matched = s.matched;
      c.line = renderRecordLine(c);
      c.bytes = byteLen(c.line) + 1;
      return c;
    });
    var ranked = rankCandidates(all.filter(function (c) { return c.score > 0; }));
    /* full accounting: every eligible record appears in the review output exactly once,
     * included or omitted with a reason. (Only reason COUNTS travel inside the question
     * text itself — the per-record list stays local.) */
    var omitted = all.filter(function (c) { return c.score === 0; })
      .map(function (c) { return { c: c, reason: 'no matching question terms (score 0)' }; });
    var decisive = ranked.filter(function (c) { return c.unresolved && c.score > 0; });

    var FRAME_RESERVE = 320;               /* header + question + notice + footer */
    var recordsBudget = Math.max(0, budget - FRAME_RESERVE);
    var SECTION_CAP = Math.floor(recordsBudget * 0.6);   /* no single section evicts all others */
    var included = [], used = 0, perSection = {};

    function tryAdd(c) {
      var sec = c.section;
      perSection[sec] = perSection[sec] || 0;
      if (used + c.bytes > recordsBudget) { omitted.push({ c: c, reason: 'did not fit the byte budget' }); return; }
      if (perSection[sec] + c.bytes > SECTION_CAP) { omitted.push({ c: c, reason: 'section cap — a single section may not take more than 60% of the record budget' }); return; }
      included.push(c); used += c.bytes; perSection[sec] += c.bytes;
    }
    /* decisive contradictions first — they are the reason a packet must sometimes be refused */
    decisive.forEach(tryAdd);
    ranked.forEach(function (c) { if (included.indexOf(c) < 0 && omitted.filter(function (o) { return o.c === c; }).length === 0) tryAdd(c); });

    /* compose the exact final text and measure it as UTF-8 */
    function frameText(incCount, reasonCounts) {
      var head = QUESTION_MARK +
        '\ncase: ' + journal.case_id + ' · channel: ' + channel + ' · budget_bytes: ' + budget +
        '\noperator question: ' + (question || '(no question supplied)') +
        '\n## SELECTED MEMORY (deterministic relevance ranking — guidance, not proof)' +
        '\nmatching terms: ' + (tokens.join(' ') || '(none — no question terms)') + '\n';
      var body = included.map(function (c) { return c.line; }).join('\n') + (included.length ? '\n' : '');
      var notice = '';
      if (omitted.length) {
        notice = '## NOT INCLUDED — ' + omitted.length + ' record(s): ' +
          Object.keys(reasonCounts).map(function (k) { return reasonCounts[k] + ' ' + k; }).join(', ') +
          ' (full per-record list stays in the review output, not in this question)\n';
      }
      var tail = 'uncertainty: verified refs are backend states not re-inspected here; ⚠ flags are part of the record.' +
        '\n--- END QUESTION CONTEXT ---\n';
      return { head: head, body: body, notice: notice, tail: tail,
        text: head + body + notice + tail };
    }
    var reasonCounts = {};
    omitted.forEach(function (o) { var k = o.reason.indexOf(' —') >= 0 ? o.reason.slice(0, o.reason.indexOf(' —')) : o.reason; reasonCounts[k] = (reasonCounts[k] || 0) + 1; });
    var f = frameText(included.length, reasonCounts);
    var total = byteLen(f.text);

    /* if the real frame exceeded the reserve, drop lowest-ranked non-decisive records */
    var guard = 0;
    while (total > budget && guard++ < 200) {
      var dropIdx = -1;
      for (var i = included.length - 1; i >= 0; i--) {
        if (decisive.indexOf(included[i]) < 0) { dropIdx = i; break; }
      }
      if (dropIdx < 0) break;              /* only decisive records left */
      var dropped = included.splice(dropIdx, 1)[0];
      omitted.push({ c: dropped, reason: 'dropped during final byte-fit (reserve was short)' });
      reasonCounts = {};
      omitted.forEach(function (o) { var k = o.reason.indexOf(' —') >= 0 ? o.reason.slice(0, o.reason.indexOf(' —')) : o.reason; reasonCounts[k] = (reasonCounts[k] || 0) + 1; });
      f = frameText(included.length, reasonCounts);
      total = byteLen(f.text);
    }

    var fits = total <= budget;
    /* a decisive contradiction (question-relevant record with unresolved evidence) is
     * never silently removed for ANY reason — if it is not included, the packet is not
     * ready, and the operator sees exactly why. */
    var unresolvedOmitted = omitted.filter(function (o) { return o.c.unresolved; });
    var ready = fits && unresolvedOmitted.length === 0;
    var reasons = [];
    if (!fits) reasons.push('composed text is ' + total + ' bytes — over the ' + budget + '-byte ' + channel + ' budget');
    if (unresolvedOmitted.length) {
      reasons.push(unresolvedOmitted.length + ' decisive contradiction(s) with UNRESOLVED evidence not included' +
        ' — never silently dropped; the packet is NOT ready for submission');
    }

    return {
      channel: channel, budget_bytes: budget, question: question,
      included: included.map(function (c) { return { id: c.id, kind: c.kind, section: c.section, score: c.score, bytes: c.bytes, text: c.text }; }),
      omitted: omitted.map(function (o) { return { id: o.c.id, kind: o.c.kind, section: o.c.section, score: o.c.score, reason: o.reason, text: o.c.text }; }),
      records_included: included.length, records_omitted: omitted.length,
      records_bytes: used, total_bytes: total,
      text: f.text, fits: fits, ready: ready, reasons: reasons
    };
  }

  /* ============================== store (journal ops) ============================== */

  function JournalStore(adapter, evidenceProvider) {
    adapter = adapter || LocalStorageAdapter(root.localStorage);
    evidenceProvider = evidenceProvider || function () { return []; };

    function save(j) { return adapter.save(j); }
    function load(caseId) { return adapter.load(caseId) || null; }

    function proposeAnswer(caseId, source) {
      var j = load(caseId);
      if (!j || !j.auto_draft || !source || !source.confirmed || !source.response_id || !trim(source.answer)) return null;
      if ((source.mode === 'in-case' && source.case_id !== caseId) ||
          (source.mode === 'pre-case' && caseId.indexOf('precase-') !== 0)) return null;
      j.answer_drafts = arr(j.answer_drafts);
      var key = source.mode + ':' + source.response_id;
      if (j.answer_drafts.some(function (d) { return d.source_key === key; })) return null;
      var text = 'Investigation / OPERATOR-REPORTED (unverified):\n' + str(source.question) +
        '\n\nScrappy suggestions / AI-SUGGESTED / UNVERIFIE<local-path>\n' + str(source.answer) +
        (source.truncated ? '\n\nSource answer was TRUNCATED; suggestions may be incomplete.' : '') +
        '\n\nEvidence boundary: these are research suggestions, not confirmed findings. No hardware test was performed by this drafting step.';
      var d = { draft_id: uid('draft'), source_key: key, text: text, status: 'draft', created_at: nowIso(),
        provenance: { mode: source.mode, case_id: source.case_id || null, journal_id: caseId,
          response_id: source.response_id, question: str(source.question), answer: str(source.answer), truncated: !!source.truncated } };
      j.answer_drafts.push(d);
      var r = save(j); if (!r.ok) throw new Error(r.error);
      return d;
    }
    function acceptAnswer(caseId, draftId, text, by) {
      var j = load(caseId), d = j && arr(j.answer_drafts).filter(function (x) { return x.draft_id === draftId; })[0];
      if (!d || d.status !== 'draft' || !trim(text) || !trim(by)) throw new Error('Review the draft and enter your name before saving.');
      var entry = createEntry('operator_notes', 'model-interpretation', text);
      entry.source_provenance = deepClone(d.provenance);
      entry.note_review = { by: trim(by), at: nowIso(), edited: text !== d.text, imported_source: !!d.imported };
      j.entries.push(entry); d.status = 'saved'; d.entry_id = entry.entry_id;
      var r = save(j); if (!r.ok) throw new Error(r.error);
      return entry;
    }

    function caseEvidenceIndex(caseId) {
      var provided;
      try { provided = evidenceProvider(caseId); } catch (e) { provided = null; }
      if (!Array.isArray(provided)) return null;   /* provider unavailable — nothing verifiable */
      var known = {};
      provided.forEach(function (ev) { known[str(ev.evidence_id)] = true; });
      return known;
    }

    function addEntry(caseId, section, kind, text, opts) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      var e = createEntry(section, kind, text, opts);
      /* verified entries: every evidence ref must exist in the real case evidence list.
       * R1-A: if the provider itself is unavailable, verified status cannot be established
       * — refuse cleanly instead of crashing on the provider's raw error. */
      if (kind === 'backend-verified') {
        var known = caseEvidenceIndex(caseId);
        if (!known) throw new Error('evidence provider unavailable — cannot establish verified status');
        var missing = e.evidence_refs.filter(function (r) { return !known[r.evidence_id]; });
        if (missing.length) {
          throw new Error('evidence reference not found in case records: ' + missing.map(function (r) { return r.evidence_id; }).join(', '));
        }
      }
      j.entries.push(e);
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return e;
    }

    function correctEntry(caseId, entryId, newText, reason, by) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      var e = j.entries.filter(function (x) { return x.entry_id === entryId; })[0];
      if (!e) throw new Error('entry not found: ' + entryId);
      var hist = { text: e.text, at: e.updated_at, reason: reason || 'corrected', by: by || 'operator' };
      /* R1-A: for a failed-attempt, correcting the narrative leaves the structured attempt
       * fields (outcome, suspected reason, repeat advice) possibly contradicting it. They
       * are kept — but snapshotted into history and flagged needs_review so nothing stale
       * poses as current truth. updateAttempt() clears the flag once fields are re-entered. */
      if (e.kind === 'failed-attempt' && e.attempt) {
        hist.attempt = deepClone(e.attempt);
        e.attempt.needs_review = true;
      }
      e.history.push(hist);
      e.text = trim(newText);
      e.status = 'corrected';
      e.updated_at = nowIso();
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return e;
    }

    /* R1-A: operator re-entry of structured attempt fields after a narrative correction.
     * failed-attempt entries only; the previous fields are preserved in history. */
    function updateAttempt(caseId, entryId, patch, by, reason) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      var e = j.entries.filter(function (x) { return x.entry_id === entryId; })[0];
      if (!e) throw new Error('entry not found: ' + entryId);
      if (e.kind !== 'failed-attempt' || !e.attempt) throw new Error('updateAttempt applies to failed-attempt entries only');
      patch = isObj(patch) ? patch : {};
      if (patch.repeat !== undefined && patch.repeat !== 'yes' && patch.repeat !== 'no' && patch.repeat !== 'maybe') {
        throw new Error('repeat must be yes, no or maybe');
      }
      e.history.push({ text: e.text, at: e.updated_at, by: by || 'operator',
        reason: reason || 'attempt details updated', attempt: deepClone(e.attempt) });
      ['goal', 'approach', 'outcome', 'suspected_reason'].forEach(function (k) {
        if (patch[k] !== undefined) e.attempt[k] = trim(patch[k]);
      });
      if (patch.repeat) e.attempt.repeat = patch.repeat;
      delete e.attempt.needs_review;
      e.updated_at = nowIso();
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return e;
    }

    function setObjective(caseId, text) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      j.current_objective = trim(text);
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return j;
    }

    function setNextExperiment(caseId, text, by) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      j.next_experiment = {
        text: trim(text), requires_approval: true,
        proposed_by: by || 'operator', proposed_at: nowIso(), approval: null
      };
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return j.next_experiment;
    }

    function approveNextExperiment(caseId, by, note) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      if (!j.next_experiment || !trim(j.next_experiment.text)) throw new Error('no next experiment recorded');
      /* R0.1 minor correction: an explicitly named, non-blank operator identity is required.
       * No silent "operator" substitution. */
      if (!trim(by)) throw new Error('next-experiment approval requires an explicitly named operator');
      j.next_experiment.approval = { by: trim(by), at: nowIso(), note: note || '' };
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return j.next_experiment;
    }

    function build(caseId, opts) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      opts = opts || {};
      if (!opts.evidence) opts.evidence = evidenceProvider(caseId);
      return buildHandoff(j, opts);
    }

    /* Review/approve/prepare lifecycle. The packet is editable at review; only the EDITED,
     * approved text is ever prepared. Approval is explicit (a name is required). */
    function recordHandoff(caseId, built, approvedPacket, approvedBy, note) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      var rec = {
        handoff_id: built.handoff_id, created_at: built.created_at,
        packet: approvedPacket, bytes: byteLen(approvedPacket), budget: built.budget,
        excluded: built.excluded, edited: approvedPacket !== built.packet,
        approval: { by: approvedBy, at: nowIso(), note: note || '' },
        prepared: null,   /* set only when a real authorized request actually included it */
        used: null
      };
      j.handoffs.push(rec);
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return rec;
    }

    function markHandoffUsed(caseId, handoffId, contextRef) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      var rec = j.handoffs.filter(function (h) { return h.handoff_id === handoffId; })[0];
      if (!rec) throw new Error('handoff not found: ' + handoffId);
      if (!rec.approval) throw new Error('a handoff can only be marked used after human approval');
      rec.used = { at: nowIso(), context_ref: contextRef || '' };
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return rec;
    }

    /* -------- research lessons (addendum: Harness²-style, review-gated) -------- */

    function addLesson(caseId, l) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      var lesson = createLesson(caseId, l);
      if (lesson.provenance === 'backend-verified') {
        var known = caseEvidenceIndex(caseId);
        if (!known) throw new Error('evidence provider unavailable — cannot establish verified status');
        var missing = lesson.evidence_refs.filter(function (r) { return !known[r.evidence_id]; });
        if (missing.length) {
          throw new Error('evidence reference not found in case records: ' + missing.map(function (r) { return r.evidence_id; }).join(', '));
        }
      }
      j.lessons.push(lesson);
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return lesson;
    }

    function approveLesson(caseId, lessonId, by, note) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      var lesson = j.lessons.filter(function (x) { return x.lesson_id === lessonId; })[0];
      if (!lesson) throw new Error('lesson not found: ' + lessonId);
      if (!trim(by)) throw new Error('lesson approval requires an operator name');
      lesson.review_status = 'operator-approved';
      lesson.review = { by: trim(by), at: nowIso(), note: note || '' };
      lesson.updated_at = nowIso();
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return lesson;
    }

    function reviseLesson(caseId, lessonId, patch, by, reason) {
      var j = load(caseId);
      if (!j) throw new Error('no journal for case ' + caseId);
      var lesson = j.lessons.filter(function (x) { return x.lesson_id === lessonId; })[0];
      if (!lesson) throw new Error('lesson not found: ' + lessonId);
      patch = isObj(patch) ? patch : {};
      lesson.revisions.push({
        at: lesson.updated_at, by: by || 'operator', reason: reason || 'revised',
        text: JSON.stringify({ domain: lesson.domain, cue: lesson.cue, lesson: lesson.lesson,
          outcome: lesson.outcome, confidence: lesson.confidence, uncertainty: lesson.uncertainty })
      });
      /* R0.1 approval continuity: revising APPROVED content voids the approval for the
       * current text. The prior approval is archived (with the exact text it covered) as
       * historical audit information — never as an authorization of the new content. The
       * lesson returns to PROPOSED and needs a fresh, explicitly named human approval
       * before it can enter an approved-only handoff again. */
      if (lesson.review_status === 'operator-approved') {
        lesson.review_history.push({
          by: lesson.review ? lesson.review.by : 'unknown',
          at: lesson.review ? lesson.review.at : lesson.updated_at,
          note: lesson.review ? lesson.review.note : '',
          approved_text: lesson.lesson,
          voided_at: nowIso(),
          void_reason: 'content revised — approval does not carry to new content'
        });
        lesson.review_status = 'proposed';
        lesson.review = null;
      }
      ['domain', 'cue', 'lesson', 'uncertainty'].forEach(function (k) {
        if (patch[k] !== undefined) lesson[k] = trim(patch[k]);
      });
      if (patch.outcome === 'useful' || patch.outcome === 'unsuccessful') lesson.outcome = patch.outcome;
      if (LESSON_CONFIDENCE[patch.confidence]) lesson.confidence = patch.confidence;
      lesson.updated_at = nowIso();
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return lesson;
    }

    /* Cross-case reuse: explicit operator review + approval is MANDATORY. The adopted copy
     * is born operator-approved in the target case (that IS the review act) and carries its
     * origin so provenance never gets lost. */
    function adoptLesson(srcCaseId, lessonId, targetCaseId, by, note) {
      if (!trim(by)) throw new Error('cross-case lesson adoption requires an approving operator name');
      if (srcCaseId === targetCaseId) throw new Error('lesson already belongs to that case');
      var src = load(srcCaseId);
      if (!src) throw new Error('no journal for case ' + srcCaseId);
      var lesson = src.lessons.filter(function (x) { return x.lesson_id === lessonId; })[0];
      if (!lesson) throw new Error('lesson not found: ' + lessonId);
      var j = load(targetCaseId);
      if (!j) throw new Error('no journal for case ' + targetCaseId);
      var copy = createLesson(targetCaseId, {
        domain: lesson.domain, cue: lesson.cue, lesson: lesson.lesson,
        outcome: lesson.outcome, confidence: lesson.confidence, uncertainty: lesson.uncertainty,
        provenance: lesson.provenance, evidence_refs: lesson.evidence_refs,
        review_status: 'operator-approved', reviewed_by: trim(by), review_note: note || '',
        origin: { case_id: srcCaseId, lesson_id: lesson.lesson_id }
      });
      j.lessons.push(copy);
      var r = save(j);
      if (!r.ok) throw new Error(r.error);
      return copy;
    }

    /* -------- import with authority sanitization (R1-A) --------
     * An import file is UNTRUSTED provenance. Structural identity must match (enforced by
     * the adapter gate), and every AUTHORITY CLAIM the file carries arrives as a historical
     * claim only — never as local authorization:
     *  - operator-approved lessons are demoted to PROPOSED; the imported approval is archived
     *    in review_history as an imported claim (requires explicit local operator review)
     *  - backend-verified entries are demoted to operator-note and moved to OPERATOR NOTES;
     *    verified status can only be established locally against the real evidence provider.
     *    Refs that cannot be confirmed locally are flagged evidence_unresolved (kept visible
     *    for inspection, never silently dropped)
     *  - USED handoff receipts and next-experiment approvals are nulled into *_claim fields
     * Nothing is silently discarded: every sanitization is recorded in place where the UI
     * and the handoff builder surface it. Conflicting identities are skipped by the adapter,
     * never overwritten. */
    function importAll(json) {
      var parsed = typeof json === 'string' ? safeParse(json) : json;
      var chk = validateImportBatch(parsed);
      if (!chk.ok) return chk;
      var journals = {};
      chk.ids.forEach(function (id) {
        /* Provider-aware pass: accurate evidence_unresolved flags. The adapter then runs
         * the same sanitizer conservatively — idempotent, so nothing is double-damaged. */
        var known = caseEvidenceIndex(id);      /* null = provider unavailable */
        journals[id] = sanitizeJournalDoc(deepClone(parsed.journals[id]), known);
      });
      return adapter.importAll(JSON.stringify({ schema: SCHEMA, exported_at: nowIso(), journals: journals }));
    }

    return Object.freeze({
      adapter: adapter, load: load, save: save, addEntry: addEntry,
      proposeAnswer: proposeAnswer, acceptAnswer: acceptAnswer,
      correctEntry: correctEntry, updateAttempt: updateAttempt, setObjective: setObjective,
      setNextExperiment: setNextExperiment, approveNextExperiment: approveNextExperiment,
      build: build, recordHandoff: recordHandoff, markHandoffUsed: markHandoffUsed,
      addLesson: addLesson, approveLesson: approveLesson, reviseLesson: reviseLesson,
      adoptLesson: adoptLesson, importAll: importAll,
      listCases: function () { return adapter.listCases(); },
      create: function (caseIdentity, opts) {
        var j = createJournal(caseIdentity, opts);
        var r = adapter.save(j);
        if (!r.ok) throw new Error(r.error);
        return j;
      }
    });
  }

  /* ============================== UI ============================== */
  /* Scoped under .rc-root so it inherits the Case Workspace tokens (--rc-*) like every
   * other module. Uses Scrappy's visual language: state chips, teach-style toggles,
   * honest banners. All operator text is escaped. */

  function kindChip(kind) {
    var k = KINDS[kind] || KINDS['operator-note'];
    return '<span class="rc-st rc-' + k.cls + ' rj-kind"><i>' + k.g + '</i>' + k.w + '</span>';
  }
  function fmtTime(t) { var s = str(t); return s.length > 19 ? s.slice(0, 19).replace('T', ' ') + ' UTC' : s; }

  function mountJournal(host, opts) {
    opts = opts || {};
    if (!host) throw new Error('mountJournal needs a host element');
    var adapter = opts.adapter || LocalStorageAdapter(root.localStorage);
    var store = JournalStore(adapter, opts.evidenceProvider);
    var cases = arr(opts.cases);
    var state = { caseId: null, tab: 'confirmed_findings', msg: null, handoff: null, editing: null, sel: null, q: '', channel: 'in-case-analyst' };

    /* Adopt an initial case explicitly: caller-requested > first caller case with a journal >
     * first persisted journal. Never guess across cases. */
    (function adoptInitial() {
      if (opts.initialCase && store.load(opts.initialCase)) { state.caseId = opts.initialCase; return; }
      for (var i = 0; i < cases.length; i++) {
        if (store.load(cases[i].case_id)) { state.caseId = cases[i].case_id; return; }
      }
      var listed = store.listCases();
      if (listed.length) state.caseId = listed[0].case_id;
    })();

    host.className = (host.className ? host.className + ' ' : '') + 'rc-root rj-root';

    function evidence() { return arr(opts.evidenceProvider ? opts.evidenceProvider(state.caseId) : []); }
    function journal() { return state.caseId ? store.load(state.caseId) : null; }
    function setMsg(kind, text) { state.msg = text ? { kind: kind, text: text } : null; }

    function persist(j) {
      var r = store.save(j);
      if (!r.ok) setMsg('err', 'Save failed: ' + r.error);
      return r.ok;
    }

    /* ---------- render ---------- */

    function renderCaseBar() {
      var known = {};
      store.listCases().forEach(function (c) { known[c.case_id] = c; });
      cases.forEach(function (c) { if (!known[c.case_id]) known[c.case_id] = { case_id: c.case_id, case_label: c.case_label }; });
      var ids = Object.keys(known).sort();
      var d = adapter.describe();
      return '' +
        '<div class="rj-casebar">' +
          '<span class="rj-brand"><span class="rj-glyph">⾌</span> SCRAPPY&rsquo;S FIELD JOURNAL <span class="rj-r0">R0</span></span>' +
          '<label class="rj-lab">CASE <select id="rj-case" class="rc-inp rj-sel">' +
            (ids.length ? ids.map(function (id) {
              return '<option value="' + esc(id) + '"' + (id === state.caseId ? ' selected' : '') + '>' +
                esc(known[id].case_label || id) + '</option>';
            }).join('') : '<option value="">— no journal yet —</option>') +
          '</select></label>' +
          '<button class="rc-btn rj-btn" data-rj-act="new-case">+ NEW JOURNAL</button>' +
        '</div>' +
        '<div class="rc-banner ' + (d.available ? 'rc-info' : 'rc-warn') + ' rj-store">' + esc(d.note) + '</div>' +
        (state.msg ? '<div class="rc-banner ' + (state.msg.kind === 'err' ? 'rc-warn' : 'rc-info') + '">' + esc(state.msg.text) + '</div>' : '');
    }

    function renderSlot(j) {
      return '<div class="rj-slot">' +
        '<div class="rj-slot-h"><b>CURRENT OBJECTIVE</b>' +
          '<button class="rc-btn rj-btn" data-rj-act="edit-objective">Edit</button></div>' +
        '<p class="rj-obj">' + (trim(j.current_objective) ? esc(j.current_objective) : '<span class="rj-v sm">(no objective recorded)</span>') + '</p>' +
      '</div>';
    }

    function renderNext(j) {
      var ne = j.next_experiment;
      var appr = ne && ne.approval;
      return '<div class="rj-slot rj-next">' +
        '<div class="rj-slot-h"><b>NEXT EXPERIMENT</b><span class="rc-st ' + (appr ? 'rc-obs' : 'rc-unk') + '">' +
          (appr ? 'APPROVED by ' + esc(appr.by) : 'REQUIRES HUMAN APPROVAL') + '</span></div>' +
        (ne && trim(ne.text)
          ? '<p class="rj-obj">' + esc(ne.text) + '</p>' +
            '<div class="rj-row">' +
            '<button class="rc-btn rj-btn" data-rj-act="edit-next">Edit suggestion</button>' +
            (appr ? '' : '<button class="rc-btn rj-btn rj-primary" data-rj-act="approve-next">Approve as operator</button>') +
            '</div>' +
            (appr ? '<p class="rj-v sm">Approved ' + esc(fmtTime(appr.at)) + (appr.note ? ' — ' + esc(appr.note) : '') + '</p>' : '')
          : '<p class="rj-v sm">(no next experiment suggested)</p>' +
            '<button class="rc-btn rj-btn" data-rj-act="edit-next">Suggest next experiment</button>') +
        (ne && ne.imported_approval_claim
          ? '<p class="rj-v sm">⚠ An approval claim arrived with this import — it was NOT honored. Re-approve locally if still intended.</p>' : '') +
      '</div>';
    }

    function renderEntry(e) {
      var refs = arr(e.evidence_refs).map(function (r) {
        return '<span class="rj-ref">ref ' + esc(r.evidence_id) + (r.note ? ' — ' + esc(r.note) : '') +
          (e.evidence_unresolved ? ' (UNRESOLVED — not confirmed against local case evidence)' : '') + '</span>';
      }).join('');
      var hist = arr(e.history).map(function (h) {
        return '<div class="rj-hist"><span class="rj-v sm">' + esc(fmtTime(h.at)) + ' · ' + esc(h.by) + ' · ' + esc(h.reason) + '</span>' +
          '<p>' + esc(h.text) + '</p></div>';
      }).join('');
      var attempt = e.kind === 'failed-attempt' && e.attempt ? '<div class="rj-attempt">' + esc(attemptSummary(e)).replace(/\n/g, '<br>') + '</div>' : '';
      return '<div class="rj-entry" data-kind="' + esc(e.kind) + '" data-entry="' + esc(e.entry_id) + '">' +
        '<div class="rj-entry-h">' + kindChip(e.kind) +
          '<span class="rj-v sm">' + esc(fmtTime(e.created_at)) + (e.status !== 'open' ? ' · ' + esc(e.status.toUpperCase()) : '') + '</span>' +
          (e.kind === 'failed-attempt' && e.attempt && e.attempt.needs_review
            ? '<span class="rc-st rc-unk">STRUCTURED FIELDS NEED REVIEW</span>' : '') +
          '<button class="rc-btn rj-btn" data-rj-act="edit-entry" data-arg="' + esc(e.entry_id) + '">Correct</button>' +
          (e.kind === 'failed-attempt'
            ? '<button class="rc-btn rj-btn" data-rj-act="update-attempt" data-arg="' + esc(e.entry_id) + '">Update attempt details</button>' : '') +
        '</div>' +
        '<p class="rj-text">' + esc(e.text) + '</p>' + attempt +
        (e.source_provenance ? '<details><summary>Question and response provenance' + (e.provenance_imported || (e.note_review && e.note_review.imported_source) ? ' (imported claim)' : '') + '</summary><p class="rj-text">' +
          esc(e.source_provenance.mode + ' · ' + (e.source_provenance.case_id || 'no case') + ' · ' + e.source_provenance.response_id) + '</p><p class="rj-text">' + esc(e.source_provenance.question) + '</p></details>' : '') +
        (refs ? '<div class="rj-refs">' + refs + '</div>' : '') +
        (hist ? '<details class="rj-hist-d"><summary>Correction history (' + arr(e.history).length + ')</summary>' + hist + '</details>' : '') +
      '</div>';
    }

    function renderLesson(x) {
      var refs = arr(x.evidence_refs).map(function (r) {
        return '<span class="rj-ref">ref ' + esc(r.evidence_id) + (r.note ? ' — ' + esc(r.note) : '') + '</span>';
      }).join('');
      var revs = arr(x.revisions).map(function (h) {
        return '<div class="rj-hist"><span class="rj-v sm">' + esc(fmtTime(h.at)) + ' · ' + esc(h.by) + ' · ' + esc(h.reason) + '</span></div>';
      }).join('');
      return '<div class="rj-entry rj-lesson" data-review="' + esc(x.review_status) + '">' +
        '<div class="rj-entry-h">' +
          '<span class="rc-st ' + (x.review_status === 'operator-approved' ? 'rc-obs' : 'rc-unk') + '">' +
            (x.review_status === 'operator-approved' ? 'APPROVED' : 'PROPOSED') + '</span>' +
          '<span class="rc-st ' + (x.outcome === 'useful' ? 'rc-obs' : 'rc-unk') + '">' + esc(LESSON_OUTCOMES[x.outcome]) + '</span>' +
          kindChip(x.provenance) +
          '<span class="rc-st rc-der">CONFIDENCE ' + esc(LESSON_CONFIDENCE[x.confidence]) + '</span>' +
          '<span class="rj-v sm">' + esc(x.origin ? 'adopted from ' + x.origin.case_id : 'originating case ' + x.case_id) + '</span>' +
        '</div>' +
        '<p class="rj-text"><b>' + esc(x.domain) + '</b> — Cue: ' + esc(x.cue) + '</p>' +
        '<p class="rj-text">' + esc(x.lesson) + '</p>' +
        (x.uncertainty ? '<p class="rj-v sm">Uncertainty: ' + esc(x.uncertainty) + '</p>' : '') +
        (x.import_sanitized ? '<p class="rj-v sm">⚠ Imported approval recorded as historical claim — requires local operator review.</p>' : '') +
        (x.review ? '<p class="rj-v sm">Reviewed by ' + esc(x.review.by) + ' at ' + esc(fmtTime(x.review.at)) + (x.review.note ? ' — ' + esc(x.review.note) : '') + '</p>' : '') +
        (refs ? '<div class="rj-refs">' + refs + '</div>' : '') +
        (revs ? '<details class="rj-hist-d"><summary>Revisions (' + arr(x.revisions).length + ')</summary>' + revs + '</details>' : '') +
        '<div class="rj-row">' +
          (x.review_status !== 'operator-approved'
            ? '<button class="rc-btn rj-btn rj-primary" data-rj-act="approve-lesson" data-arg="' + esc(x.lesson_id) + '">Approve as operator</button>'
            : '<button class="rc-btn rj-btn" data-rj-act="revise-lesson" data-arg="' + esc(x.lesson_id) + '">Revise</button>') +
          '<button class="rc-btn rj-btn" data-rj-act="adopt-lesson" data-arg="' + esc(x.lesson_id) + '">Adopt to another case…</button>' +
        '</div>' +
      '</div>';
    }

    function renderLessons(j) {
      var list = arr(j.lessons).slice().sort(function (a, b) { return a.created_at < b.created_at ? -1 : 1; });
      var addForm = state.editing === 'new-lesson'
        ? '<div class="rj-add"><b>PROPOSE LESSON</b>' +
            '<div class="rj-row"><input id="rj-l-domain" class="rc-inp" placeholder="Domain / applicability (e.g. UART bring-up)">' +
            '<label class="rj-lab">OUTCOME <select id="rj-l-outcome" class="rc-inp rj-sel">' +
              '<option value="useful">useful</option><option value="unsuccessful">unsuccessful</option></select></label>' +
            '<label class="rj-lab">CONFIDENCE <select id="rj-l-confidence" class="rc-inp rj-sel">' +
              '<option value="medium">medium</option><option value="low">low</option><option value="high">high</option></select></label>' +
            '<label class="rj-lab">PROVENANCE <select id="rj-l-prov" class="rc-inp rj-sel">' +
              '<option value="operator-note">OPERATOR NOTE</option><option value="model-interpretation">MODEL INTERPRETATION</option>' +
              '<option value="hypothesis">HYPOTHESIS</option><option value="failed-attempt">FAILED ATTEMPT</option>' +
              '<option value="open-question">OPEN QUESTION</option></select></label></div>' +
            '<input id="rj-l-cue" class="rc-inp" placeholder="Cue — when is this lesson relevant?">' +
            '<textarea id="rj-l-text" class="rc-inp rj-text" rows="3" placeholder="The lesson — what proved useful or unsuccessful?"></textarea>' +
            '<input id="rj-l-unc" class="rc-inp" placeholder="Uncertainty (optional — may itself be uncertain)">' +
            '<div class="rj-row"><button class="rc-btn rj-btn rj-primary" data-rj-act="save-lesson">Save proposed lesson</button>' +
            '<button class="rc-btn rj-btn" data-rj-act="cancel-edit">Cancel</button></div>' +
            '<p class="rj-v sm">Lessons are born PROPOSED. A model preferring an approach never makes it authoritative — ' +
            'only explicit operator approval promotes them, and cross-case reuse requires its own review.</p>' +
          '</div>'
        : '<button class="rc-btn rj-btn rj-primary" data-rj-act="new-lesson">+ PROPOSE LESSON</button>';
      return '<p class="rj-v sm rj-kind-desc">Transferable techniques (Harness²-style), kept separate from ordinary case notes. ' +
        'R0 displays them in the originating case only; reusing one in another case requires explicit operator review.</p>' +
        (list.length ? list.map(renderLesson).join('') : '<p class="rj-v sm rj-empty">No lessons yet.</p>') + addForm;
    }

    function renderTab(j) {
      var counts = {};
      LIST_SECTIONS.forEach(function (s) { counts[s] = 0; });
      arr(j.entries).forEach(function (e) { if (counts[e.section] != null && e.status !== 'superseded') counts[e.section]++; });
      var tabs = LIST_SECTIONS.map(function (s) {
        return '<button class="rj-tab' + (s === state.tab ? ' on' : '') + '" data-rj-act="tab" data-arg="' + s + '">' +
          esc(SECTIONS[s].w) + ' <span class="rj-n">' + counts[s] + '</span></button>';
      }).join('') +
        '<button class="rj-tab rj-tab-l' + (state.tab === 'lessons' ? ' on' : '') + '" data-rj-act="tab" data-arg="lessons">' +
          'LESSONS <span class="rj-n">' + arr(j.lessons).length + '</span></button>';
      if (state.tab === 'lessons') return '<div class="rj-tabs">' + tabs + '</div>' + renderLessons(j);
      var list = arr(j.entries).filter(function (e) { return e.section === state.tab && e.status !== 'superseded'; })
        .sort(function (a, b) { return a.created_at < b.created_at ? -1 : 1; });
      var sec = SECTIONS[state.tab];
      var kinds = sec.kinds || KIND_KEYS;
      var kindOpts = kinds.map(function (k) {
        return '<option value="' + k + '"' + (k === kinds[0] ? ' selected' : '') + '>' + KINDS[k].w + '</option>';
      }).join('');
      var isAttempt = state.tab === 'attempts_failures';
      var addForm = state.editing === 'new'
        ? '<div class="rj-add">' +
            '<div class="rj-row"><label class="rj-lab">KIND <select id="rj-kind" class="rc-inp rj-sel">' + kindOpts + '</select></label>' +
            '<span class="rj-v sm">' + esc(KINDS[kinds[0]].desc) + '</span></div>' +
            '<textarea id="rj-text" class="rc-inp rj-text" rows="4" placeholder="What was learned / tried / wondered…"></textarea>' +
            (isAttempt ?
              '<div class="rj-attempt-form">' +
              '<input id="rj-goal" class="rc-inp" placeholder="Intended goal">' +
              '<input id="rj-approach" class="rc-inp" placeholder="Approach used">' +
              '<input id="rj-outcome" class="rc-inp" placeholder="Recorded outcome">' +
              '<input id="rj-reason" class="rc-inp" placeholder="Suspected reason (may itself be uncertain)">' +
              '<label class="rj-lab">REPEAT? <select id="rj-repeat" class="rc-inp rj-sel">' +
                '<option value="maybe">maybe</option><option value="yes">yes</option><option value="no">no</option>' +
              '</select></label></div>' : '') +
            (state.tab === 'confirmed_findings' || kinds[0] === 'backend-verified' ?
              '<div class="rj-row"><label class="rj-lab">EVIDENCE REF <select id="rj-ev" class="rc-inp rj-sel"><option value="">— select real case evidence —</option>' +
                evidence().map(function (ev) {
                  return '<option value="' + esc(ev.evidence_id) + '">' + esc(ev.evidence_id) + ' [' + esc(str(ev.state || 'UNKNOWN').toUpperCase()) + ']</option>';
                }).join('') + '</select></label>' +
              '<input id="rj-evnote" class="rc-inp" placeholder="What this evidence supports (optional)"></div>' : '') +
            '<div class="rj-row">' +
              '<button class="rc-btn rj-btn rj-primary" data-rj-act="save-entry">Save entry</button>' +
              '<button class="rc-btn rj-btn" data-rj-act="cancel-edit">Cancel</button></div>' +
          '</div>'
        : '<button class="rc-btn rj-btn rj-primary" data-rj-act="new-entry">+ ADD ENTRY</button>';
      var editForm = state.editing && state.editing.id
        ? '<div class="rj-add"><b>CORRECT ENTRY</b>' +
            '<textarea id="rj-ctext" class="rc-inp rj-text" rows="4">' + esc(state.editing.text) + '</textarea>' +
            '<input id="rj-creason" class="rc-inp" placeholder="Why is it being corrected? (kept in history)">' +
            '<div class="rj-row">' +
              '<button class="rc-btn rj-btn rj-primary" data-rj-act="save-correction" data-arg="' + esc(state.editing.id) + '">Save correction</button>' +
              '<button class="rc-btn rj-btn" data-rj-act="cancel-edit">Cancel</button></div></div>'
        : '';
      return '<div class="rj-tabs">' + tabs + '</div>' +
        '<p class="v sm rj-kind-desc">' + esc(state.tab === 'operator_notes' ? 'Operator reports and reviewed AI suggestions. Each note keeps its source label; neither is independently verified.' : (KINDS[kinds[0]] || {}).desc || '') + '</p>' +
        (list.length ? list.map(renderEntry).join('') : '<p class="v sm rj-empty">Nothing here yet — add the first entry.</p>') +
        addForm + editForm;
    }

    function renderHandoffPanel(j) {
      var last = arr(j.handoffs).slice(-1)[0];
      var h = state.handoff;
      var stage = !h ? 'idle' : (h.rec ? 'approved' : 'review');
      var out = '<div class="rj-handoff">' +
        '<div class="rj-slot-h"><b>SESSION HANDOFF</b>' +
          '<button class="rc-btn rj-btn rj-primary" data-rj-act="build-handoff">PREPARE SCRAPPY HANDOFF</button></div>' +
        '<p class="rj-v sm">Assembled only from real stored entries, bounded to ' + DEFAULT_HANDOFF_BUDGET +
          ' bytes (contract cap ' + CONTRACT_MAX_BODY + '). Nothing is submitted to any model from here.</p>';
      if (h) {
        /* R0.1 truthful stage labels: a handoff awaiting review is a DRAFT — it must never
         * wear an APPROVED heading. APPROVED appears only after a named human approval;
         * USED only after confirmed host integration (markHandoffUsed). */
        out += '<div class="rj-hstat">' +
          '<span class="rc-st ' + (stage === 'approved' ? 'rc-obs' : 'rc-der') + '">' + (stage === 'approved' ? 'APPROVED' : 'DRAFT / REVIEW REQUIRED') + '</span>' +
          '<span class="rj-v sm">' + esc(h.built.bytes) + ' of ' + esc(h.built.budget) + ' bytes · ' +
          esc(h.built.entry_count) + ' entries · excluded sections: ' + esc(h.built.excluded.length) + '</span></div>';
        if (stage === 'review') {
          out += '<label class="rj-lab">REVIEW / EDIT THE PACKET (what is approved is exactly what ships)</label>' +
            '<textarea id="rj-packet" class="rc-inp rj-packet" rows="16">' + esc(h.built.packet) + '</textarea>' +
            (h.built.excluded.length ? '<div class="rc-banner rc-warn">Excluded for budget: ' +
              esc(h.built.excluded.map(function (x) { return x.title; }).join(' · ')) + ' — the packet is NOT complete on these topics.</div>' : '') +
            '<div class="rj-row"><label class="rj-lab">APPROVING AS (required) <input id="rj-approver" class="rc-inp" placeholder="operator name"></label>' +
            '<input id="rj-apnote" class="rc-inp" placeholder="Approval note (optional)">' +
            '<button class="rc-btn rj-btn rj-primary" data-rj-act="approve-handoff">APPROVE HANDOFF</button>' +
            '<button class="rc-btn rj-btn" data-rj-act="discard-handoff">Discard</button></div>';
        } else {
          out += '<textarea class="rc-inp rj-packet" rows="10" readonly>' + esc(h.rec.packet) + '</textarea>' +
            '<p class="rj-v sm">Approved by ' + esc(h.rec.approval.by) + ' at ' + esc(fmtTime(h.rec.approval.at)) +
              (h.rec.edited ? ' · operator-edited before approval' : ' · unedited build') + '</p>' +
            '<div class="rj-row">' +
              '<button class="rc-btn rj-btn rj-primary" data-rj-act="prepare-use">USE WITH SCRAPPY (prepare context)</button>' +
            '</div>' +
            (last && last.used
              ? '<div class="rc-banner rc-info">USED — this journal context was included in an authorized model request at ' + esc(fmtTime(last.used.at)) + (last.used.context_ref ? ' (' + esc(last.used.context_ref) + ')' : '') + '.</div>'
              : '<div class="rc-banner rc-info">NOT YET USED — no authorized model request has included this packet. A claim of inheritance would be premature.</div>');
        }
      } else if (last) {
        out += '<p class="rj-v sm">Last handoff: ' + esc(last.handoff_id) + ' · ' +
          (last.used ? 'USED at ' + esc(fmtTime(last.used.at)) : (last.approval ? 'approved, not yet used' : 'unapproved')) + '</p>';
      }
      return out + '</div>';
    }

    function renderSelection(j) {
      var sel = state.sel;
      var out = '<div class="rj-handoff rj-sel">' +
        '<div class="rj-slot-h"><b>QUESTION-AWARE MEMORY SELECTION (R1-B B2)</b></div>' +
        '<p class="rj-v sm">Deterministic relevance ranking — no embeddings, no model scoring, no inference. ' +
        'The composed question is budgeted to the selected CHANNEL (in-case analyst: ' + CHANNELS['in-case-analyst'].questionBudgetBytes +
        ' UTF-8 bytes — a different limit from the ' + CONTRACT_MAX_BODY + '-byte request-body cap, which the host checks separately).</p>' +
        '<div class="rj-row"><input id="rj-q" class="rc-inp" placeholder="Operator question (e.g. why is the UART garbage at 115200?)" value="' + esc(state.q || '') + '">' +
        '<label class="rj-lab">CHANNEL <select id="rj-channel" class="rc-inp rj-sel">' +
          '<option value="in-case-analyst"' + (state.channel !== 'pre-case-scrappy' ? ' selected' : '') + '>in-case analyst (2048 B)</option>' +
          '<option value="pre-case-scrappy"' + (state.channel === 'pre-case-scrappy' ? ' selected' : '') + '>pre-case Scrappy (4096 B)</option>' +
        '</select></label>' +
        '<button class="rc-btn rj-btn rj-primary" data-rj-act="select-memory">SELECT MEMORY</button></div>';
      if (sel) {
        var status = sel.ready ? 'rc-obs' : 'rc-warn';
        out += '<div class="rj-hstat"><span class="rc-st ' + status + '">' +
          (sel.ready ? 'READY FOR REVIEW' : 'NOT READY') + '</span>' +
          '<span class="rj-v sm">' + esc(sel.total_bytes) + ' of ' + esc(sel.budget_bytes) + ' bytes · ' +
          esc(sel.records_included) + ' included · ' + esc(sel.records_omitted) + ' omitted</span></div>';
        if (sel.reasons.length) out += '<div class="rc-banner rc-warn">' + esc(sel.reasons.join(' — ')) + '</div>';
        out += '<details class="rj-hist-d"><summary>Included records (' + sel.included.length + ')</summary>' +
          sel.included.map(function (r) { return '<div class="rj-v sm">[' + esc(r.kind) + '] score ' + esc(r.score) + ' — ' + esc(str(r.text).slice(0, 90)) + '</div>'; }).join('') + '</details>' +
          '<details class="rj-hist-d"><summary>Omitted records with reasons (' + sel.omitted.length + ')</summary>' +
          sel.omitted.map(function (r) { return '<div class="rj-v sm">[' + esc(r.kind) + '] ' + esc(str(r.text).slice(0, 60)) + ' — ' + esc(r.reason) + '</div>'; }).join('') + '</details>';
        if (sel.ready) {
          out += '<label class="rj-lab">EXACT FINAL TEXT — approval applies to exactly this text; editing before approval is recorded and invalidates unedited status</label>' +
            '<textarea id="rj-seltext" class="rc-inp rj-packet" rows="10">' + esc(sel.text) + '</textarea>' +
            '<div class="rj-row"><label class="rj-lab">APPROVING AS (required) <input id="rj-sel-approver" class="rc-inp" placeholder="operator name"></label>' +
            '<input id="rj-sel-note" class="rc-inp" placeholder="Approval note (optional)">' +
            '<button class="rc-btn rj-btn rj-primary" data-rj-act="approve-selection">APPROVE SELECTED MEMORY</button></div>';
        }
      }
      return out + '</div>';
    }

    function render() {
      var j = journal();
      var body;
      if (!j) {
        body = '<div class="rj-empty-page"><p class="v">No journal loaded. Select a case above or create one.</p>' +
          '<button class="rc-btn rj-btn rj-primary" data-rj-act="new-case">+ NEW JOURNAL</button></div>';
      } else {
        body = (j.imported
            ? '<div class="rc-banner rc-warn rj-imported">IMPORTED JOURNAL — this journal arrived via JSON import. ' +
              'External authority claims (operator approvals, backend-verified findings, USED receipts) were demoted to historical claims ' +
              'and require local operator review before being trusted.</div>'
            : '') +
          renderAnswerDrafts(j) + renderSlot(j) + '<div class="rj-cols"><div class="rj-col">' + renderTab(j) + '</div>' +
          '<div class="rj-col">' + renderNext(j) + renderHandoffPanel(j) + renderSelection(j) + renderIo() + '</div></div>';
      }
      host.innerHTML = renderCaseBar() + '<div class="rj-main">' + body + '</div>';
    }

    function renderAnswerDrafts(j) {
      return '<section class="rj-answer-drafts"><h3>Scrappy’s field notes</h3>' +
        '<label><input type="checkbox" data-rj-auto-draft' + (j.auto_draft ? ' checked' : '') + '> Automatically draft notes from new confirmed answers</label>' +
        '<p class="rc-faint">Uses the answer already received; no extra model request. Drafts stay unverified and are excluded from handoffs until you review and save them. Saving a note does not approve sending it to Scrappy.</p>' +
        arr(j.answer_drafts).filter(function (d) { return d.status === 'draft'; }).map(function (d) {
          return '<div class="rj-answer-draft" data-draft-id="' + esc(d.draft_id) + '"><b>AI-SUGGESTED · UNVERIFIED · DRAFT</b>' +
            '<p class="rc-faint">' + esc(d.provenance.mode + ' · ' + d.provenance.response_id) + (d.imported ? ' · IMPORTED SOURCE CLAIM' : '') + '</p>' +
            '<textarea class="rc-inp" data-draft-text>' + esc(d.text) + '</textarea>' +
            '<label>Your name <input class="rc-inp" data-draft-reviewer placeholder="Reviewed by"></label>' +
            '<button class="rc-btn primary" data-rj-act="accept-answer" data-arg="' + esc(d.draft_id) + '">Approve and save note locally</button> ' +
            '<button class="rc-btn ghost" data-rj-act="discard-answer" data-arg="' + esc(d.draft_id) + '">Discard draft</button></div>';
        }).join('') + '</section>';
    }

    function renderIo() {
      return '<div class="rj-io">' +
        '<div class="rj-slot-h"><b>EXPORT / IMPORT (JSON)</b></div>' +
        '<div class="rj-row">' +
          '<button class="rc-btn rj-btn" data-rj-act="export">Export all journals</button>' +
          '<button class="rc-btn rj-btn" data-rj-act="import">Import from pasted JSON</button>' +
        '</div>' +
        '<textarea id="rj-io" class="rc-inp rj-packet" rows="4" placeholder="Paste an exported journal bundle here, then press Import. A failed import never touches existing data."></textarea>' +
      '</div>';
    }

    /* ---------- actions ---------- */

    function val(id) { var el = host.querySelector('#' + id); return el ? el.value : ''; }

    var actions = {
      'new-case': function () {
        var label = root.prompt ? root.prompt('New journal — case label (e.g. "IgniteNet / Peraso 60 GHz CPE")') : '';
        if (label == null) return;
        var cid = uid('case');
        try { store.create({ case_id: cid, case_label: trim(label) || cid }); state.caseId = cid; setMsg('info', 'Journal created for ' + (trim(label) || cid)); }
        catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      'tab': function (arg) { state.tab = arg; state.editing = null; render(); },
      'new-entry': function () { state.editing = 'new'; render(); },
      'cancel-edit': function () { state.editing = null; render(); },
      'save-entry': function () {
        var kind = val('rj-kind') || (SECTIONS[state.tab].kinds || [])[0] || 'operator-note';
        var text = val('rj-text');
        if (!trim(text)) { setMsg('err', 'Entry text is empty.'); render(); return; }
        var evId = val('rj-ev');
        try {
          store.addEntry(state.caseId, state.tab, kind, text, {
            evidence_refs: kind === 'backend-verified' && evId ? [{ evidence_id: evId, note: val('rj-evnote') }] : [],
            goal: val('rj-goal'), approach: val('rj-approach'), outcome: val('rj-outcome'),
            suspected_reason: val('rj-reason'), repeat: val('rj-repeat') || undefined
          });
          state.editing = null; setMsg('info', 'Entry saved.');
        } catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      'edit-entry': function (arg) {
        var j = journal(); var e = j && j.entries.filter(function (x) { return x.entry_id === arg; })[0];
        if (e) { state.editing = { id: e.entry_id, text: e.text }; render(); }
      },
      'save-correction': function (arg) {
        var text = val('rj-ctext'), reason = val('rj-creason');
        if (!trim(text)) { setMsg('err', 'Corrected text is empty.'); render(); return; }
        try { store.correctEntry(state.caseId, arg, text, reason, 'operator'); state.editing = null; setMsg('info', 'Correction saved — history preserved.'); }
        catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      'edit-objective': function () {
        var j = journal();
        var v = root.prompt ? root.prompt('Current objective', j.current_objective || '') : null;
        if (v == null) return;
        try { store.setObjective(state.caseId, v); setMsg('info', 'Objective updated.'); } catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      'edit-next': function () {
        var j = journal();
        var v = root.prompt ? root.prompt('Suggested next experiment (requires normal human approval before execution)', (j.next_experiment && j.next_experiment.text) || '') : null;
        if (v == null) return;
        try { store.setNextExperiment(state.caseId, v, 'operator'); setMsg('info', 'Next experiment recorded — approval still required.'); }
        catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      'approve-next': function () {
        var who = root.prompt ? root.prompt('Approve next experiment — approving as (name)') : '';
        if (who == null) return;
        try { store.approveNextExperiment(state.caseId, trim(who), ''); setMsg('info', 'Next experiment approved by operator.'); }
        catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      'build-handoff': function () {
        try { state.handoff = { built: store.build(state.caseId), rec: null }; }
        catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      'select-memory': function () {
        var j = journal(); if (!j) return;
        state.q = val('rj-q');
        state.channel = val('rj-channel') === 'pre-case-scrappy' ? 'pre-case-scrappy' : 'in-case-analyst';
        state.sel = composeQuestion(j, { question: state.q, channel: state.channel });
        render();
      },
      'approve-selection': function () {
        var sel = state.sel;
        if (!sel || !sel.ready) { setMsg('err', 'The selection is not ready — nothing was approved.'); render(); return; }
        var who = trim(val('rj-sel-approver'));
        if (!who) { setMsg('err', 'Approval requires an operator name. Nothing was approved.'); render(); return; }
        var text = val('rj-seltext');
        if (!trim(text)) { setMsg('err', 'The selected memory text is empty — nothing to approve.'); render(); return; }
        /* approval applies to the exact final text; a pseudo-built carries composition
         * metadata so recordHandoff can flag operator edits (edited=true). */
        var built = { handoff_id: uid('ho'), created_at: nowIso(), packet: sel.text,
          bytes: sel.total_bytes, budget: sel.budget_bytes, excluded: [], entry_count: sel.records_included };
        try {
          var rec = store.recordHandoff(state.caseId, built, text, who, trim(val('rj-sel-note')) || 'question-selected memory (' + sel.channel + ')');
          state.handoff = { built: built, rec: rec };
          setMsg('info', 'Selected memory approved by ' + who + ' — ' + (rec.edited ? 'operator-edited before approval.' : 'unedited composition.'));
        } catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      'discard-handoff': function () { state.handoff = null; render(); },
      'approve-handoff': function () {
        var h = state.handoff;
        var who = trim(val('rj-approver'));
        if (!who) { setMsg('err', 'Approval requires an operator name. Nothing was approved.'); render(); return; }
        var packet = val('rj-packet');
        if (!trim(packet)) { setMsg('err', 'The packet is empty — nothing to approve.'); render(); return; }
        try {
          h.rec = store.recordHandoff(state.caseId, h.built, packet, who, val('rj-apnote'));
          setMsg('info', 'Handoff approved. You can now prepare it for Scrappy.');
        } catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      'prepare-use': function () {
        var h = state.handoff;
        if (!h || !h.rec) return;
        /* The host decides what "use" means (place into a composer, attach to a question).
         * This module never submits; the demo shows the prepared context text. */
        var ctx = buildScrappyPrompt(h.rec.packet, { question: '' });
        if (typeof opts.onUseWithScrappy === 'function') {
          try { opts.onUseWithScrappy({ caseId: state.caseId, handoff: h.rec, context: ctx }); } catch (e) { }
        }
        setMsg('info', 'Prepared context is ' + ctx.bytes + ' bytes (contract cap ' + CONTRACT_MAX_BODY +
          '). It has NOT been sent — the host submits only on an explicit operator action.');
        render();
      },
      'export': function () {
        var r = adapter.exportAll();
        if (!r.ok) { setMsg('err', r.error); render(); return; }
        var ta = host.querySelector('#rj-io');
        if (ta) ta.value = r.json;
        setMsg('info', 'Export ready in the box below (copy it somewhere safe — storage here is local only).');
        render();
        var ta2 = host.querySelector('#rj-io'); if (ta2) ta2.value = r.json;
      },
      'import': function () {
        var json = val('rj-io');
        if (!trim(json)) { setMsg('err', 'Paste an exported journal bundle first.'); render(); return; }
        var r = store.importAll(json);
        if (r.ok) {
          var msg = 'Import OK — ' + r.imported + ' journal(s) imported as IMPORTED. External authority claims ' +
            '(approvals, verified findings, USED receipts) were demoted to historical claims pending local operator review.';
          if (r.conflicts && r.conflicts.length) {
            msg += ' CONFLICTS SKIPPED (local data kept): ' + r.conflicts.map(function (c) {
              return c.case_id + ' (local ' + c.local_updated_at + ' vs imported ' + c.imported_updated_at + ')';
            }).join('; ') + '.';
          }
          if (r.identical) msg += ' ' + r.identical + ' identical copy(ies) skipped.';
          setMsg('info', msg);
        }
        else setMsg('err', r.error);
        var known = {}; store.listCases().forEach(function (c) { known[c.case_id] = true; });
        if (!known[state.caseId]) state.caseId = (store.listCases()[0] || {}).case_id || null;
        render();
      },
      'update-attempt': function (arg) {
        var j = journal(); var e = j && j.entries.filter(function (x) { return x.entry_id === arg; })[0];
        if (!e || !e.attempt) return;
        if (!root.prompt) return;
        var outcome = root.prompt('Recorded outcome (corrected)', e.attempt.outcome || '');
        if (outcome == null) return;
        var reason = root.prompt('Suspected reason (corrected)', e.attempt.suspected_reason || '');
        if (reason == null) return;
        var repeat = root.prompt('Repeat recommendation (yes / no / maybe)', e.attempt.repeat || 'maybe');
        if (repeat == null) return;
        try {
          store.updateAttempt(state.caseId, arg,
            { outcome: outcome, suspected_reason: reason, repeat: repeat },
            'operator', 'attempt details updated via journal UI');
          setMsg('info', 'Attempt details updated — structured fields now match the narrative.');
        } catch (e2) { setMsg('err', str(e2.message || e2)); }
        render();
      },
      'new-lesson': function () { state.editing = 'new-lesson'; render(); },
      'save-lesson': function () {
        try {
          store.addLesson(state.caseId, {
            domain: val('rj-l-domain'), cue: val('rj-l-cue'), lesson: val('rj-l-text'),
            outcome: val('rj-l-outcome'), confidence: val('rj-l-confidence'),
            uncertainty: val('rj-l-unc'), provenance: val('rj-l-prov') || 'operator-note'
          });
          state.editing = null; setMsg('info', 'Lesson proposed — it stays PROPOSED until an operator approves it.');
        } catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      'approve-lesson': function (arg) {
        var who = root.prompt ? root.prompt('Approve lesson — approving as (name)') : '';
        if (who == null) return;
        try { store.approveLesson(state.caseId, arg, trim(who), ''); setMsg('info', 'Lesson approved by operator.'); }
        catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      'revise-lesson': function (arg) {
        var j = journal(); var x = j && j.lessons.filter(function (l) { return l.lesson_id === arg; })[0];
        if (!x) return;
        var v = root.prompt ? root.prompt('Revise lesson text', x.lesson) : null;
        if (v == null) return;
        try { store.reviseLesson(state.caseId, arg, { lesson: v }, 'operator', 'operator revision'); setMsg('info', 'Lesson revised — previous version kept in revisions.'); }
        catch (e) { setMsg('err', str(e.message || e)); }
        render();
      },
      /* Cross-case reuse: the target case and the approving operator are both required, and
       * the act of adoption IS the explicit review. */
      'adopt-lesson': function (arg) {
        var others = store.listCases().filter(function (c) { return c.case_id !== state.caseId; });
        if (!others.length) { setMsg('err', 'No other journal exists to adopt into.'); render(); return; }
        var target = root.prompt
          ? root.prompt('Adopt into which case?\n' + others.map(function (c) { return c.case_id + ' — ' + c.case_label; }).join('\n')
            + '\n\nType the case id:') : null;
        if (target == null) return;
        target = trim(target);
        if (!store.load(target)) { setMsg('err', 'Unknown case: ' + target); render(); return; }
        var who = root.prompt ? root.prompt('Cross-case reuse requires explicit review — approving as (name)') : '';
        if (who == null) return;
        try {
          store.adoptLesson(state.caseId, arg, target, trim(who), 'adopted via journal UI');
          setMsg('info', 'Lesson adopted into ' + target + ' with operator review by ' + trim(who) + '.');
        } catch (e) { setMsg('err', str(e.message || e)); }
        render();
      }
    };

    host.addEventListener('click', function (e) {
      var draftButton = e.target.closest && e.target.closest('[data-rj-act="accept-answer"], [data-rj-act="discard-answer"]');
      if (draftButton) {
        try {
          var draftId = draftButton.getAttribute('data-arg');
          if (draftButton.getAttribute('data-rj-act') === 'accept-answer') {
            var card = draftButton.closest('[data-draft-id]');
            store.acceptAnswer(state.caseId, draftId, card.querySelector('[data-draft-text]').value, card.querySelector('[data-draft-reviewer]').value);
            state.tab = 'operator_notes'; setMsg('info', 'Note saved locally in this journal. It remains unverified and has not been sent to Scrappy.');
          } else {
            var j = journal(); arr(j.answer_drafts).forEach(function (d) { if (d.draft_id === draftId) d.status = 'discarded'; });
            if (!persist(j)) return;
            setMsg('info', 'Draft discarded. Nothing was sent.');
          }
        } catch (err) { setMsg('err', str(err.message || err)); }
        render(); return;
      }
      var b = e.target.closest ? e.target.closest('[data-rj-act]') : null;
      if (!b) return;
      var act = b.getAttribute('data-rj-act');
      if (actions[act]) { e.preventDefault(); actions[act](b.getAttribute('data-arg')); }
    });
    host.addEventListener('change', function (e) {
      if (e.target.hasAttribute && e.target.hasAttribute('data-rj-auto-draft')) {
        var j = journal(); if (!j) return;
        j.auto_draft = e.target.checked;
        if (persist(j)) setMsg('info', 'Automatic drafting ' + (j.auto_draft ? 'enabled' : 'disabled') + ' for this journal only.');
        render(); return;
      }
      if (e.target && e.target.id === 'rj-case' && e.target.value) { state.caseId = e.target.value; state.editing = null; state.handoff = null; state.sel = null; render(); }
    });

    /* adopt a case if asked to (e.g. ?case= or host integration) */
    var api = {
      openCase: function (caseId) {
        if (store.load(caseId)) { state.caseId = caseId; state.editing = null; state.handoff = null; }
        render();
        return !!store.load(caseId);
      },
      createFor: function (caseIdentity) {
        var j = store.create(caseIdentity);
        state.caseId = j.case_id; render();
        return j;
      },
      store: store,
      refresh: render,
      _state: state
    };
    render();
    return api;
  }

  /* ============================== exports ============================== */

  var API = {
    SCHEMA: SCHEMA, KINDS: KINDS, SECTIONS: SECTIONS,
    CONTRACT_MAX_BODY: CONTRACT_MAX_BODY, DEFAULT_HANDOFF_BUDGET: DEFAULT_HANDOFF_BUDGET,
    HANDOFF_MARK: HANDOFF_MARK, CHANNELS: CHANNELS,
    createJournal: createJournal, createEntry: createEntry, createLesson: createLesson,
    validateJournal: validateJournal,
    MemoryAdapter: MemoryAdapter, LocalStorageAdapter: LocalStorageAdapter,
    JournalStore: JournalStore, buildHandoff: buildHandoff, buildScrappyPrompt: buildScrappyPrompt,
    composeQuestion: composeQuestion,
    mountJournal: mountJournal, byteLen: byteLen
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationRELabScrappyJournal = API;
})(typeof window !== 'undefined' ? window : globalThis);
