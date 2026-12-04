/* AI NATION RE LAB — Instruments R1.1 · Cleanroom workspace UI.
 *
 * Operator-controlled, isolated analysis of research artifacts. Everything is local to this
 * browser (localStorage, best-effort) — nothing is silently sent anywhere. Import is explicit
 * (operator-selected file, operator-pasted UTF-8 text, or a validated session bundle).
 * Nothing is executed; parsing is read-only.
 *
 * R1.1 integrity rules (Astra F1–F4, truth labels §12):
 *   - EVERY imported/persisted value is shape-validated by the one engine validator and
 *     HTML-escaped at render (or set via textContent); imported markup stays literal text.
 *   - Small-artifact bytes persist as base64 and hydrate back into Uint8Array with size/SHA
 *     revalidated; large-artifact bytes live in a volatile tab-lifetime map only and are
 *     honestly disclosed as gone after reload. Existing stores migrate, never silently delete.
 *   - Proposals and asks bind the ORIGINATING case, verified by the host hook at completion;
 *     a case switch refuses instead of reassigning.
 *   - Truth labels: LOCALLY MEASURED BYTES (real operator input, not "SIMULATED") ·
 *     OPERATOR-REPORTED SOURCE · IMPORTED UNVERIFIED CLAIM · DERIVED ANALYSIS.
 *
 * Integration seam (case app): AINationRELabCleanroom.create({ hooks }) where hooks =
 *   { caseId() -> string|null, redraw(),
 *     addMeasurementNote(text, expectedCaseId, opts) -> boolean receipt,
 *     askScrappy(text, onSettled, expectedCaseId) -> boolean accepted }.
 * The module renders HTML and handles its own 'cr-*' actions; the case app routes those. */
(function (root) {
  'use strict';
  var HK = root.AINationRELabHexkit;
  var STORE_KEY = 'ain-relab-cleanroom-sessions/1';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function shortSha(s) { return s ? s.slice(0, 16) + '…' : '—'; }
  function localName(s){var E=root.AINationCodenames;try{return esc(E.engine.derive('session',s.id).join(' '))+' (local name)';}catch(e){return esc(s.name)+' (local name)';}}
  function truthChip(label, cls) { return '<span class="rc-st rc-' + cls + '"><i>'+(cls==='local'?'⌂':'◫')+'</i>' + esc(label) + '</span>'; }

  /* Volatile tab-lifetime byte retention for artifacts larger than MAX_STORED_BYTES (F3):
   * the bytes never enter localStorage; they survive redraws and case switches while this
   * tab lives, and are honestly disclosed as unavailable after reload. */
  var volatileBytes = {};
  function vkey(sessionId, artifactId) { return sessionId + '/' + artifactId; }

  function loadStore() {
    var raw = null;
    try { raw = root.localStorage.getItem(STORE_KEY); } catch (e) { return { sessions: [], storeError: 'Local storage is unavailable; sessions will last only until this tab closes.' }; }
    var parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch (e) { return { sessions: [], quarantineRaw: raw, storeError: 'Stored Cleanroom data was unreadable. The original is retained for recovery; it must be backed up before any new sessions can be saved.' }; }
    var list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.sessions) ? parsed.sessions : []);
    var sessions = [], recovery = [], seen = Object.create(null);
    var invalidStore = raw && !(Array.isArray(parsed) || (parsed && Array.isArray(parsed.sessions)));
    var backups = parsed && Array.isArray(parsed.recoveryBackups) ? parsed.recoveryBackups.filter(function (k) { return typeof k === 'string' && k.indexOf(STORE_KEY + ':recovery:') === 0; }) : [];
    list.forEach(function (entry) {
      try {
        var restored = HK.hydrateStoreEntry(entry);
        if (seen[restored.session.id]) {
          restored.session.importedSessionId = restored.session.id;
          do { restored.session.id = HK.newId('crs'); } while (seen[restored.session.id]);
        }
        seen[restored.session.id] = true;
        sessions.push(restored);
      } catch (e) {
        recovery.push(String(e.message || 'Stored entry failed validation'));
        try {
          var recovered = HK.recoverStoreEntry(entry, e.message);
          while (seen[recovered.session.id]) recovered.session.id = HK.newId('crs');
          seen[recovered.session.id] = true;
          sessions.push(recovered);
        } catch (e2) { /* Original raw data is quarantined even when no safe view is possible. */ }
      }
    });
    var out = { sessions: sessions, recoveryBackups: backups, quarantineRaw: (recovery.length || invalidStore) ? raw : null };
    if (recovery.length || invalidStore) out.storeError = 'Stored data failed validation. The original is retained for recovery. Recovered metadata is UNVERIFIED; re-import the original files to inspect bytes.';
    return out;
  }
  /* Store = validated export bundles (engine schema), small bytes as base64 (F3). */
  function persist(store) {
    try {
      /* Never overwrite failed input until its exact original text is safely retained. */
      if (store.quarantineRaw != null) {
        var backup;
        do { backup = STORE_KEY + ':recovery:' + HK.newId('raw'); } while (root.localStorage.getItem(backup) !== null);
        root.localStorage.setItem(backup, store.quarantineRaw);
        if (root.localStorage.getItem(backup) !== store.quarantineRaw) return false;
        store.recoveryBackups.push(backup);
        store.quarantineRaw = null;
      }
      var payload = { savedAt: HK.nowIso(), sessions: store.sessions.map(HK.serializeStoreEntry), recoveryBackups: store.recoveryBackups };
      root.localStorage.setItem(STORE_KEY, JSON.stringify(payload));
      return true;
    } catch (e) {
      return false;   // caller surfaces quota/storage failures honestly (never silent)
    }
  }

  function create(opts) {
    opts = opts || {};
    var hooks = opts.hooks || {};
    var loaded = loadStore();
    var store = { sessions: loaded.sessions, recoveryBackups: loaded.recoveryBackups || [], quarantineRaw: loaded.quarantineRaw };
    var view = { currentId: null, selId: null, cmpSel: [], noteDraft: '', noteKind: 'note',
      err: null, info: loaded.storeError || null, askBusy: false, importing: false, tab: 'inspect' };

    function entry(id) { return store.sessions.filter(function (e) { return e.session.id === id; })[0] || null; }
    function current() { return entry(view.currentId); }
    function save() {
      if (!persist(store)) {
        view.err = 'Storage quota exceeded (or storage unavailable): sessions and small-artifact bytes were NOT persisted. Everything remains usable until this tab closes — export your session report to keep it.';
        return false;
      }
      return true;
    }
    /* Bytes for an artifact: persisted small bytes first, then the volatile large-file map. */
    function bytesOf(e, artifactId) {
      if (e.bytesById[artifactId]) return e.bytesById[artifactId];
      return volatileBytes[vkey(e.session.id, artifactId)] || null;
    }
    function volatileOnly(e, artifactId) {
      return !e.bytesById[artifactId] && !!volatileBytes[vkey(e.session.id, artifactId)];
    }

    function newSession(name) {
      var e = { session: HK.createSession({ name: name || 'Untitled session', caseId: hooks.caseId ? hooks.caseId() : null }), bytesById: {} };
      store.sessions.unshift(e);
      view.currentId = e.session.id; view.selId = null; view.cmpSel = [];
      HK.recordAction(e.session, { tool: 'session', detail: 'Session created' + (e.session.caseId ? ' (associated with case ' + e.session.caseId + ')' : ' (unassociated)') });
      save(); return e;
    }

    /* Read every selected file IMMEDIATELY (synchronously started reads). Clearing the input's
     * value invalidates its File objects in Chromium (NotFoundError), so the caller must not
     * reset the input until `done` runs. */
    function importFiles(files, done) {
      var e = current(); if (!e || view.importing) { if (done) done(); return; }
      var list = Array.prototype.slice.call(files || []);
      if (!list.length) { if (done) done(); return; }
      view.importing = true; view.err = null;
      var reads = list.map(function (f) {
        return f.arrayBuffer().then(function (buf) { return { f: f, buf: buf }; },
          function (err) { return { f: f, err: err }; });
      });
      function finish() { view.importing = false; save(); redraw(); if (done) done(); }
      return Promise.all(reads).then(function (results) {
        var lastOk = null, failed = [];
        results.forEach(function (r) {
          if (r.err) { failed.push(r.f.name); return; }
          var res = HK.addArtifact(e.session, { name: r.f.name, bytes: new Uint8Array(r.buf), source: 'operator-file',
            acquisition: 'Operator-selected file import' });
          if (res.persisted) e.bytesById[res.artifact.id] = res.bytes;
          else {
            /* F3: retain the bytes for THIS TAB's lifetime (never localStorage) and say exactly
             * what survives a reload and what does not. */
            volatileBytes[vkey(e.session.id, res.artifact.id)] = res.bytes;
            view.info = 'Imported ' + r.f.name + ' (' + res.bytes.length + ' bytes, LOCALLY MEASURED hash recorded). Larger than ' + (HK.MAX_STORED_BYTES / 1024) + ' KB: bytes stay available in THIS TAB until it closes (compare/hex/strings work now); after a reload only the metadata remains and the file must be re-selected.';
          }
          lastOk = res.artifact.id;
        });
        if (failed.length) view.err = 'Some files could not be read: ' + failed.join(', ');
        if (lastOk) view.selId = lastOk;
      }).then(finish, function (err) {
        view.err = 'Import failed: ' + (err && err.message || err); finish();
      });
    }
    function importPaste() {
      var e = current(); if (!e) return;
      var ta = document.getElementById('cr-paste'), acq = document.getElementById('cr-acq');
      var text = ta ? String(ta.value || '') : '';
      var desc = acq ? String(acq.value || '').trim() : '';
      if (!text) { view.err = 'Paste capture/text content first.'; return redraw(); }
      var r = HK.addArtifact(e.session, { name: (desc || 'pasted-capture') + '.txt', bytes: HK.toBytes(text),
        source: 'operator-paste', acquisition: (desc || 'Operator-pasted text capture') + ' (UTF-8 encoded)' });
      e.bytesById[r.artifact.id] = r.bytes;
      view.selId = r.artifact.id; view.err = null;
      save(); redraw();
    }
    function importBundle(file) {
      if (!file) return Promise.resolve();
      return file.text().then(function (txt) {
        try {
          var back = HK.importSession(JSON.parse(txt));   // one strict validator: throws on tampering
          /* F2: an imported case association is an unverified claim, never current authority. */
          if (back.session.claimedCaseId) {
            view.info = 'Session "' + back.session.name + '" imported (' + back.session.artifacts.length + ' artifacts). Imported case association "' + back.session.claimedCaseId + '" is an UNVERIFIED CLAIM — the session opened unassociated; associate it with a case yourself if it is correct.';
          } else {
            view.info = 'Session "' + back.session.name + '" imported (' + back.session.artifacts.length + ' artifacts). Imported hashes without bytes are marked IMPORTED UNVERIFIED CLAIM.';
          }
          /* Imported identity is provenance only. Every copy gets a bounded local identity. */
          var suppliedId = back.session.id;
          if (store.sessions.some(function (x) { return x.session.id === suppliedId || x.session.importedSessionId === suppliedId; })) back.session.name += ' (copy)';
          back.session.importedSessionId = suppliedId;
          do { back.session.id = HK.newId('crs'); } while (entry(back.session.id));
          store.sessions.unshift(back);
          view.currentId = back.session.id; view.selId = null; view.cmpSel = [];
          save();
        } catch (err) { view.err = 'Not a Cleanroom export bundle: ' + (err && err.message || err); }
        redraw();
      }, function () { view.err = 'Bundle could not be read.'; redraw(); });
    }
    function exportCurrent() {
      var e = current(); if (!e) return null;
      /* Volatile (large) bytes are tab-only by design and never enter an export. */
      return HK.exportSession(e.session, e.bytesById);
    }
    function doCompare() {
      var e = current(); if (!e || view.cmpSel.length !== 2) return;
      var a = e.session.artifacts.filter(function (x) { return x.id === view.cmpSel[0]; })[0];
      var b = e.session.artifacts.filter(function (x) { return x.id === view.cmpSel[1]; })[0];
      if (!a || !b) return;
      var ba = bytesOf(e, a.id), bb = bytesOf(e, b.id);
      if (!ba || !bb) {
        view.err = 'Original bytes for one of these artifacts are not available in this tab' +
          (volatileOnly(e, a.id) || volatileOnly(e, b.id) ? ' (they were discarded when the tab reloaded — re-select the file)' : ' (metadata-only artifact)') +
          '. Comparison needs actual bytes; re-import the file here to compare.';
        return redraw();
      }
      var c = HK.compareBytes(ba, bb);
      HK.recordAction(e.session, { tool: 'compare', detail: a.name + ' vs ' + b.name + ' → ' + HK.describeCompare(c) });
      save();
      view.cmpResult = { a: a, b: b, result: c }; redraw();
    }
    function addNote() {
      var e = current(); if (!e) return;
      var ta = document.getElementById('cr-note');
      var text = ta ? String(ta.value || '').trim() : '';
      if (!text) { view.err = 'Write a note first.'; return redraw(); }
      HK.recordNote(e.session, { kind: view.noteKind, text: text });
      view.err = null; save(); redraw();
    }
    function propose() {
      var e = current(); if (!e) return;
      if (!e.session.caseId) { view.err = 'This session is not associated with a case. Open it from the case to propose results.'; return redraw(); }
      /* F4: bind the ORIGINATING case; the host hook verifies the current case matches and
       * returns a receipt. A refusal (case switched) never reassigns the proposal. */
      var originCase = e.session.caseId;
      var text = HK.proposeNoteText(e.session, null, e.bytesById);
      var ok = hooks.addMeasurementNote ? hooks.addMeasurementNote(text, originCase, { simulated: false }) : false;
      if (!ok) {
        view.err = 'Proposal refused: the current case no longer matches this session’s associated case (' + originCase + '). Open the session from that case and propose again — results are never silently reassigned.';
        return redraw();
      }
      HK.recordAction(e.session, { tool: 'propose', detail: 'Proposed session summary to case ' + originCase + ' (UNVERIFIED; operator review required)' });
      view.info = 'Proposed to case ' + originCase + ' (verified at the host). It is a non-authoritative UNVERIFIED derived summary — attach it through the supported evidence path after review.';
      save(); redraw();
    }
    function askAbout(id) {
      var e = current(); if (!e || view.askBusy) return;
      var a = e.session.artifacts.filter(function (x) { return x.id === id; })[0];
      if (!a) return;
      /* F4: the ask is bound to the session's originating case and verified by the host. */
      var originCase = e.session.caseId;
      var bytes = bytesOf(e, a.id);
      var excerpt;
      if (bytes && a.format === 'plain text') excerpt = HK.bytesToText(bytes, 1200);
      else excerpt = '(binary artifact — strings/metadata only)\n' + HK.extractStrings(bytes || new Uint8Array(0), { limit: 40 }).map(function (s) { return s.offset + ': ' + s.text; }).join('\n');
      var integrity = a.integrity === 'measured' ? 'LOCALLY MEASURED FROM INPUT BYTES' : 'IMPORTED UNVERIFIED CLAIM (bytes not present locally; hash not re-measured)';
      var q = 'Operator-submitted Cleanroom artifact analysis (LOCAL READ-ONLY ANALYSIS of operator-supplied input — no physical device was involved and no measurement exists).\n' +
        'Artifact: ' + a.name + ' · ' + a.size + ' bytes · sha256 ' + a.sha256 + ' [' + integrity + '] · detected: ' + a.format + ' (' + a.formatBasis + ') · source: ' + a.source + ' [OPERATOR-REPORTED]\n' +
        'Excerpt:\n' + excerpt + '\n\nIdentify what this artifact plausibly is, what is KNOWN from the bytes, what remains UNKNOWN, and propose next analysis steps. Do not claim any physical measurement.';
      view.askBusy = true;
      var accepted = hooks.askScrappy ? hooks.askScrappy(q, function () { view.askBusy = false; redraw(); }, originCase) : false;
      if (!accepted) { view.askBusy = false; view.err = 'The ask was refused: the current case no longer matches this session’s case. Open the session from its case and try again.'; redraw(); }
      HK.recordAction(e.session, { tool: 'ask', detail: 'Asked analyst about ' + a.name });
      save(); redraw();
    }
    // Snapshot copied bytes only from the explicitly selected, associated artifact.
    // Re-run this at upload time: a removed/reloaded/reselected artifact must refuse.
    function ghidraSelection(id) {
      var e = current(), a = e && e.session.artifacts.filter(function (x) { return x.id === id; })[0];
      if (!e || !a || view.selId !== id) throw Error('Select the exact Cleanroom artifact again');
      var caseId = hooks.caseId && hooks.caseId(), target = hooks.targetId && hooks.targetId();
      if (!caseId || e.session.caseId !== caseId || !target) throw Error('Current case and target must match the Cleanroom session');
      var original = bytesOf(e,id);
      if (!original) throw Error('Original bytes unavailable; re-select the file');
      if (!original.length || original.length > 8*1024*1024) throw Error('Ghidra requires 1 byte to 8 MiB');
      var bytes = new Uint8Array(original);
      if (a.integrity !== 'measured' || a.size !== bytes.length || HK.sha256Hex(bytes) !== a.sha256) throw Error('Cleanroom byte length or SHA-256 mismatch');
      var parsed; try { parsed = JSON.parse(HK.bytesToText(bytes,bytes.length)); } catch (ignore) { }
      if (parsed && typeof parsed === 'object') throw Error('Hardware descriptor / JSON is not a firmware binary');
      return {case_id:caseId,target_id:target,session_id:e.session.id,artifact_id:a.id,name:a.name,sha256:a.sha256,byte_length:bytes.length,
        source:a.source,acquisition:a.acquisition || '',imported_at:a.importedAt,bytes_base64:HK.bytesToB64(bytes),approved:false};
    }
    function analyzeGhidra(id) {
      try {
        var handoff=ghidraSelection(id);
        if (!hooks.analyzeGhidra || !hooks.analyzeGhidra(handoff)) throw Error('Analysis handoff unavailable or case changed');
      } catch (e) { view.err=String(e.message || e);redraw(); }
    }
    function redraw() { if (hooks.redraw) hooks.redraw(); }

    /* ---------------- render ---------------- */
    function artifactRow(a) {
      var sel = view.selId === a.id, cmp = view.cmpSel.indexOf(a.id) >= 0;
      var measured = a.integrity === 'measured';
      return '<tr class="' + (sel ? 'cr-sel' : '') + '">' +
        '<td><button class="cr-link" data-act="cr-sel" data-arg="' + esc(a.id) + '">' + esc(a.name) + '</button>' +
        (measured ? '' : ' <span class="cr-meta-only">imported claim</span>') + '</td>' +
        '<td class="cr-num">' + a.size + '</td>' +
        '<td class="cr-mono" title="' + esc(a.sha256) + '">' + shortSha(a.sha256) + '</td>' +
        '<td>' + esc(a.format) + ' <span class="cr-basis">(' + esc(a.formatBasis) + ')</span></td>' +
        '<td>' + esc(a.source) + '</td>' +
        '<td><button class="cr-cmpbtn' + (cmp ? ' on' : '') + '" data-act="cr-cmp-pick" data-arg="' + esc(a.id) + '" title="select for comparison">' + (cmp ? '✓ in compare' : 'compare') + '</button></td></tr>';
    }
    function detailPane(e) {
      var a = e.session.artifacts.filter(function (x) { return x.id === view.selId; })[0];
      if (!a) return '<div class="cr-pane"><p class="rc-faint">Select an artifact to inspect it. Parsing is read-only; original bytes are preserved unchanged.</p></div>';
      var bytes = bytesOf(e, a.id);
      var dump = bytes ? HK.hexDump(bytes, { width: 16, maxLines: 32 }) : null;
      var strings = bytes ? HK.extractStrings(bytes, { limit: 60 }) : [];
      var measured = a.integrity === 'measured';
      var hashChip = measured ? truthChip('LOCAL OBSERVATION · LOCALLY MEASURED BYTES', 'local') : truthChip('IMPORTED UNVERIFIED CLAIM', 'unk');
      return '<div class="cr-pane">' +
        '<div class="cr-arthead"><h3>' + esc(a.name) + '</h3>' +
        '<div class="cr-artmeta"><span>' + hashChip + '</span>' +
        '<span class="cr-mono">' + esc(a.sha256) + '</span></div>' +
        '<div class="cr-artmeta"><span>' + a.size + ' bytes · ' + esc(a.format) + ' (' + esc(a.formatBasis) + ') · source: ' + esc(a.source) + '</span>' +
        '<span>' + truthChip('OPERATOR-REPORTED SOURCE', 'der') + '</span>' +
        '<span class="rc-faint">imported ' + esc(a.importedAt) + (a.acquisition ? ' · ' + esc(a.acquisition) : '') + '</span></div>' +
        (bytes ? (volatileOnly(e, a.id) ? '<div class="cr-callout"><b>Tab-lifetime bytes.</b> This file is larger than ' + (HK.MAX_STORED_BYTES / 1024) + ' KB: its bytes are retained in this tab only and will NOT survive a reload. Export cannot carry them; re-select the file after a reload.</div>' : '')
          : '<div class="rc-callout"><b>Metadata only.</b> Original bytes for this artifact are not available in this browser (file was larger than ' + (HK.MAX_STORED_BYTES / 1024) + ' KB and this tab reloaded, or it was imported from a metadata-only bundle). Re-import it here to inspect bytes; its hash is an IMPORTED UNVERIFIED CLAIM until then.</div>') +
        '</div>' +
        '<div class="cr-cols"><section><h4>Hex preview <span class="cr-basis">offset · hex · ASCII</span></h4>' +
          (dump ? '<pre class="cr-hex">' + dump.lines.map(function (l) {
            return '<span class="cr-off">' + ('00000000' + l.offset.toString(16)).slice(-8) + '</span>  ' + esc(l.hex) + '  <span class="cr-asc">' + esc(l.ascii) + '</span>';
          }).join('\n') + (dump.truncated ? '\n<span class="cr-basis">… truncated preview (' + dump.totalBytes + ' bytes total) …</span>' : '') + '</pre>'
            : '<p class="rc-faint">No bytes available.</p>') + '</section>' +
        '<section><h4>Strings preview <span class="cr-basis">printable runs ≥ 4</span></h4>' +
          (strings.length ? '<ul class="cr-strings">' + strings.map(function (s) { return '<li><span class="cr-off">' + ('00000000' + s.offset.toString(16)).slice(-8) + '</span> ' + esc(s.text) + '</li>'; }).join('') + '</ul>' : '<p class="rc-faint">No printable strings in preview window.</p>') +
        '</section></div>' +
        '<div class="cr-actions"><button class="rc-btn primary sm" data-act="cr-ghidra" data-arg="' + esc(a.id) + '"' + (!bytes || !measured || !hooks.analyzeGhidra ? ' disabled' : '') + '>Analyze with Ghidra</button><button class="rc-btn ghost sm" data-act="cr-ask" data-arg="' + esc(a.id) + '"' + (view.askBusy ? ' disabled' : '') + '>' + (view.askBusy ? 'Asking…' : 'Ask Scrappy about this artifact') + '</button>' +
        '<span class="rh-hint">Sends the summary above through the authorized ask path as YOUR question.</span></div>' +
      '</div>';
    }
    function comparePane(e) {
      var picked = view.cmpSel.map(function (id) { return e.session.artifacts.filter(function (x) { return x.id === id; })[0]; }).filter(Boolean);
      var html = '<div class="cr-pane"><h4>Compare two artifacts <span class="cr-basis">exact byte differences</span></h4>' +
        '<p class="rc-faint">Select exactly two artifacts with the compare buttons (' + picked.length + '/2 selected' +
        (picked.length ? ': ' + picked.map(function (p) { return esc(p.name); }).join(' ↔ ') : '') + ').</p>';
      if (picked.length === 2) html += '<button class="rc-btn primary sm" data-act="cr-cmp-run">Compare selected →</button>';
      if (view.cmpResult) {
        var c = view.cmpResult.result;
        var summary;
        if (c.equal) summary = '<p>' + truthChip('LOCAL OBSERVATION · IDENTICAL BYTES', 'local') + ' ' + esc(view.cmpResult.a.name) + ' and ' + esc(view.cmpResult.b.name) + ' are byte-identical (' + c.lengthA + ' bytes each).</p>';
        else if (c.lengthOnly) summary = '<p>' + truthChip('LENGTH-ONLY DIFFERENCE', 'der') + ' The common ' + c.commonLength + '-byte prefix is identical; ' +
          (c.sizeDelta > 0 ? esc(view.cmpResult.b.name) + ' continues +' + c.sizeDelta + ' bytes' : esc(view.cmpResult.b.name) + ' ends ' + (-c.sizeDelta) + ' bytes early') +
          ' (divergence at offset <b>0x' + c.divergenceOffset.toString(16) + '</b>; ' + c.lengthA + ' → ' + c.lengthB + ' bytes).</p>';
        else summary = '<p>' + truthChip('DIFFER', 'der') + ' ' + c.differingBytes + ' differing bytes in the common ' + c.commonLength + '-byte region; first difference at offset <b>0x' + c.firstDiffOffset.toString(16) + '</b>.' +
          (c.lengthMismatch ? ' Sizes differ by ' + c.sizeDelta + ' bytes (' + c.lengthA + ' → ' + c.lengthB + ').' : '') + '</p>';
        html += '<div class="cr-cmp-result">' + summary +
          (!c.equal && !c.lengthOnly && c.ranges.length ? '<pre class="cr-hex">' + c.ranges.map(function (r) { return '<span class="cr-off">0x' + r.start.toString(16) + '–0x' + r.end.toString(16) + '</span> differs (' + (r.end - r.start + 1) + ' bytes)'; }).join('\n') + (c.rangesTruncated ? '\n<span class="cr-basis">… further differing ranges not listed …</span>' : '') + '</pre>' : '') +
          '<p class="cr-basis">Comparison facts are DERIVED ANALYSIS from the recorded input bytes, not verified evidence.</p></div>';
      }
      return html + '</div>';
    }
    function render() {
      var cur = current();
      var sessions = store.sessions;
      var listHtml = sessions.length ? '<ul class="cr-sessions">' + sessions.map(function (e2) {
        var s = e2.session;
        return '<li><button class="cr-session' + (s.id === view.currentId ? ' on' : '') + '" data-act="cr-open" data-arg="' + esc(s.id) + '">' +
          '<b>' + esc(s.name) + (s._recovered ? ' (recovered)' : '') + '</b><span class="rc-faint">' + s.artifacts.length + ' artifacts · ' + s.notes.length + ' notes' +
          (s.caseId ? ' · case ' + esc(s.caseId) : (s.claimedCaseId ? ' · claims case ' + esc(s.claimedCaseId) + ' (unverified)' : ' · unassociated')) + '</span></button></li>';
      }).join('') + '</ul>' : '<p class="rc-faint">No sessions yet. Create one to start an isolated analysis.</p>';
      var body;
      if (!cur) {
        body = '<div class="cr-pane"><p class="rc-faint">Create or open a session. Sessions are local to this browser; export produces a portable JSON bundle (small-artifact bytes included; large files are metadata-only).</p></div>';
      } else {
        var s = cur.session;
        body =
          '<div class="cr-head"><h3>'+localName(s)+'</h3><p>'+esc(s.name)+' · <code>'+esc(s.id)+'</code></p><span>' +
          (s.caseId ? truthChip('ASSOCIATED · ' + s.caseId, 'der') : truthChip('UNASSOCIATED · LOCAL ONLY', 'unk')) + '</span>' +
          (s.caseId
            ? '<button class="rc-btn ghost sm" data-act="cr-detach">Detach from case</button>'
            : (hooks.caseId && hooks.caseId() ? '<button class="rc-btn ghost sm" data-act="cr-assoc">Associate with current case ' + esc(hooks.caseId()) + '</button>' : '')) +
          '<span class="rc-faint">created ' + esc(s.createdAt) + ' · updated ' + esc(s.updatedAt) + '</span></div>' +
          (view.err ? '<div class="cr-error">' + esc(view.err) + '</div>' : '') +
          (view.info ? '<div class="cr-info">' + esc(view.info) + '</div>' : '') +
          (s.recoveryReason ? '<div class="cr-error">Recovered metadata only — UNVERIFIED. Stored bytes failed validation: ' + esc(s.recoveryReason) + '. The original stored data is retained for recovery. Re-import the original files to restore inspectable bytes.</div>' : '') +
          '<div class="cr-import">' +
            '<label class="rc-btn ghost sm cr-filebtn">Import file(s)…<input id="cr-file" type="file" multiple class="cr-file"></label>' +
            '<div class="cr-pastebox"><textarea id="cr-paste" placeholder="…or paste a text capture / log here (stored as UTF-8)"></textarea>' +
            '<input id="cr-acq" placeholder="Acquisition description (where did this come from?)">' +
            '<button class="rc-btn ghost sm" data-act="cr-import-paste">Import pasted text</button></div>' +
          '</div>' +
          '<div class="cr-tablewrap">' + (s.artifacts.length ?
            '<table class="cr-table"><thead><tr><th>Artifact</th><th>Bytes</th><th>SHA-256</th><th>Detected</th><th>Source</th><th></th></tr></thead><tbody>' +
            s.artifacts.map(artifactRow).join('') + '</tbody></table>'
            : '<p class="rc-faint">No artifacts yet. Import a firmware image, binary dump or text capture — the original bytes are preserved and hashed; nothing is executed.</p>') + '</div>' +
          detailPane(cur) +
          comparePane(cur) +
          '<div class="cr-pane"><h4>Analysis notes <span class="cr-basis">observations vs hypotheses stay distinct; imported notes are claims</span></h4>' +
            '<div class="cr-notebox"><select id="cr-note-kind"><option value="note">note</option><option value="observation">observation</option><option value="hypothesis">hypothesis</option></select>' +
            '<textarea id="cr-note" placeholder="What did you observe? What do you suspect (label it a hypothesis)?"></textarea>' +
            '<button class="rc-btn ghost sm" data-act="cr-note-add">Record note</button></div>' +
            (s.notes.length ? '<ul class="cr-notes">' + s.notes.slice().reverse().map(function (n) {
              return '<li><span class="rc-st rc-' + (n.kind === 'hypothesis' ? 'inf' : n.kind === 'observation' ? 'local' : 'der') + '"><i>' + (n.kind === 'hypothesis' ? '◇' : n.kind === 'observation' ? '⌂' : '◫') + '</i>' + esc(n.kind==='observation'?'LOCAL OBSERVATION':n.kind.toUpperCase()) + '</span> ' + esc(n.text) + ' <span class="rc-faint">' + esc(n.at) + (n.imported ? ' · IMPORTED CLAIM' : '') + '</span></li>';
            }).join('') + '</ul>' : '<p class="rc-faint">No notes recorded.</p>') +
            '<h4>Tool action log</h4><ul class="cr-actions-log">' + s.actions.slice(-8).reverse().map(function (ac) {
              return '<li><span class="cr-off">' + esc(ac.at.slice(11, 19)) + '</span> ' + esc(ac.tool) + ' — ' + esc(ac.detail) + '</li>';
            }).join('') + '</ul></div>' +
          '<div class="cr-pane cr-exportrow">' +
            '<button class="rc-btn primary sm" data-act="cr-export" ' + (s.artifacts.length ? '' : 'disabled') + '>Export session report (JSON)</button>' +
            '<label class="rc-btn ghost sm cr-filebtn">Import session bundle…<input id="cr-bundle" type="file" accept=".json,application/json" class="cr-file"></label>' +
            (s.caseId ? '<button class="rc-btn primary sm" data-act="cr-propose">Propose results to case ' + esc(s.caseId) + ' (UNVERIFIED)</button>' : '<span class="rh-hint">Open this session from a case to propose results to it.</span>') +
            '<span class="rh-hint">Export/import is local file I/O only. Proposing creates a non-authoritative note for operator review — it is never silently attached as evidence.</span>' +
          '</div>';
      }
      return '<div class="cr-wrap"><aside class="cr-side"><h3>Cleanroom sessions</h3>' + listHtml +
        '<div class="cr-newbox"><input id="cr-new-name" placeholder="New session name"><button class="rc-btn primary sm" data-act="cr-new">Create</button></div>' +
        '<p class="cr-basis">Local to this browser (best-effort; small bytes persist, large files last for this tab). Nothing here is case evidence until the operator explicitly attaches it through the supported path.</p></aside>' +
        '<div class="cr-main">' +
        (store.quarantineRaw != null || store.recoveryBackups.length ? '<div class="cr-info">Original stored data is retained for recovery. ' +
          (store.quarantineRaw != null ? 'Saving requires a successful backup first. ' : '') +
          '<button class="rc-btn ghost sm" data-act="cr-recovery-export">Download original stored data</button></div>' : '') +
        body + '</div></div>';
    }

    /* ---------------- action routing ---------------- */
    function handle(act, arg) {
      var e = current();
      if (act === 'cr-recovery-export') {
        try {
          var originals = store.recoveryBackups.map(function (k) { return root.localStorage.getItem(k); }).filter(function (v) { return v !== null; });
          if (store.quarantineRaw != null) originals.push(store.quarantineRaw);
          var recoveryBlob = new Blob([JSON.stringify({ schema: 'cleanroom-recovery/1', originalStores: originals }, null, 2)], { type: 'application/json' });
          var link = document.createElement('a'), url = URL.createObjectURL(recoveryBlob);
          link.href = url; link.download = 'cleanroom-original-stored-data.json'; link.click();
          setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        } catch (err) { view.err = 'Recovery download failed; the stored original was not changed.'; redraw(); }
        return true;
      }
      if (act === 'cr-new') {
        var nameEl = document.getElementById('cr-new-name');
        newSession(nameEl && nameEl.value.trim());
        return true;
      }
      if (!e && act !== 'cr-open') return false;
      switch (act) {
        case 'cr-open': view.currentId = arg; view.selId = null; view.cmpSel = []; view.err = null; view.info = null; view.cmpResult = null; save(); redraw(); return true;
        case 'cr-detach': e.session.caseId = null; HK.recordAction(e.session, { tool: 'session', detail: 'Detached from case' }); view.info = 'Session is now unassociated (local only).'; save(); redraw(); return true;
        case 'cr-assoc':
          if (hooks.caseId && hooks.caseId()) { e.session.caseId = hooks.caseId(); HK.recordAction(e.session, { tool: 'session', detail: 'Associated with case ' + e.session.caseId }); view.info = 'Session associated with case ' + e.session.caseId + '.'; save(); }
          redraw(); return true;
        case 'cr-sel': view.selId = arg; redraw(); return true;
        case 'cr-cmp-pick':
          var i = view.cmpSel.indexOf(arg);
          if (i >= 0) view.cmpSel.splice(i, 1);
          else { view.cmpSel.push(arg); if (view.cmpSel.length > 2) view.cmpSel.shift(); }
          view.cmpResult = null; redraw(); return true;
        case 'cr-cmp-run': doCompare(); return true;
        case 'cr-import-paste': importPaste(); return true;
        case 'cr-note-add': addNote(); return true;
        case 'cr-ghidra': analyzeGhidra(arg); return true;
        case 'cr-ask': askAbout(arg); return true;
        case 'cr-propose': propose(); return true;
        case 'cr-export': {
          var bundle = exportCurrent(); if (!bundle) return true;
          HK.recordAction(e.session, { tool: 'export', detail: 'Session report exported (' + e.session.artifacts.length + ' artifacts)' });
          save(); redraw();
          try {
            var blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
            var a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'cleanroom-' + e.session.id + '.json';
            document.body.appendChild(a); a.click();
            setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
          } catch (err) { view.err = 'Export failed: ' + (err && err.message || err); redraw(); }
          return true;
        }
      }
      return false;
    }
    function onChange(ev) {
      var t = ev.target; if (!t || !t.id) return false;
      if (t.id === 'cr-file') { var input = t; importFiles(t.files, function () { input.value = ''; }); return true; }
      if (t.id === 'cr-bundle') { var binput = t; importBundle(t.files && t.files[0]).then(function () { binput.value = ''; }, function () { binput.value = ''; }); return true; }
      if (t.id === 'cr-note-kind') { view.noteKind = t.value; return true; }
      return false;
    }
    function destroy() {
      store = { sessions: [] }; view.currentId = null;
      /* Volatile large-file bytes die with the controller instance; the session metadata and
       * measured hashes remain persisted. */
      Object.keys(volatileBytes).forEach(function (k) { delete volatileBytes[k]; });
    }

    return { render: render, handle: handle, onChange: onChange, destroy: destroy,
      ghidraSelection: ghidraSelection,
      _view: view, _store: function () { return store; }, _volatile: volatileBytes };
  }

  var API = { create: create, STORE_KEY: STORE_KEY };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationRELabCleanroom = API;
})(typeof window !== 'undefined' ? window : globalThis);
