/* Local Control Center IO boundary. No arbitrary URL, path, host or source writes. */
(function (root) {
  'use strict';
  var PREFIX = '/api/replicant/r0';
  function SnapshotWorkSource(loaded) {
    var doc = loaded.snapshot, meta = loaded.metadata;
    var copy = function (x) { return JSON.parse(JSON.stringify(x)); };
    return Object.freeze({
      describe: function () { return { kind: 'LOCAL SNAPSHOT', label: doc.label, source_label: doc.source_label, batch_id: doc.batch_id,
        connected: false, writes: false, fixture: false, as_of: doc.as_of, imported_at: meta.imported_at, digest: meta.digest }; },
      listWorkItems: function () { return doc.work_items.map(function (w) { var item = copy(w); delete item.actual; return item; }); },
      getSources: function () { return copy(doc.sources); },
      getActualState: function (item) {
        var w = doc.work_items.find(function (x) { return x.work_item_id === item.work_item_id; }), facts = Object.create(null);
        if (w) w.actual.forEach(function (f) { facts[f.attribute] = copy(f); });
        return facts;
      }
    });
  }
  function GaiiaBrowserWorkSource(loaded) {
    var snapshot = SnapshotWorkSource(loaded);
    return Object.freeze({
      describe: function () {
        var d = snapshot.describe(); d.kind = 'GAIIA ACCOUNT READ'; d.as_of = null;
        d.connected = false; // Saved observations never prove current tab connection.
        return d;
      },
      listWorkItems: snapshot.listWorkItems,
      getSources: snapshot.getSources,
      getActualState: snapshot.getActualState
    });
  }
  function LocalAPI(transport) {
    // The only network entry point; all destinations are fixed relative to Control Center.
    transport = transport || root.fetch.bind(root);
    async function request(path, method, body) {
      var response;
      try {
        response = await transport(PREFIX + path, { method: method || 'GET', credentials: 'same-origin', cache: 'no-store',
          headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body });
      } catch (e) { throw new Error('DURABLE STORE UNAVAILABLE — reload to reconnect; save was not confirmed.'); }
      if (!response.ok) {
        if (response.status === 503) throw new Error('DURABLE STORE UNAVAILABLE — no save confirmed.');
        var detail = 'Request rejected (' + response.status + ')';
        try { var data = await response.json(); detail = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail); } catch (e) {}
        throw new Error(detail);
      }
      return response.json();
    }
    function batch(id) { return '/batches/' + encodeURIComponent(id); }
    return {
      status: function () { return request('/status'); },
      batches: function () { return request('/batches'); },
      load: function (id) { return request(batch(id)); },
      importSnapshot: function (text) { return request('/batches/import', 'POST', text); },
      mutate: function (batchId, type, itemId, payload) {
        return request(batch(batchId) + '/items/' + encodeURIComponent(itemId) + '/' + (type === 'feedback' ? 'feedback' : 'decision'),
          type === 'undo' ? 'DELETE' : 'PUT', type === 'undo' ? undefined : JSON.stringify(payload));
      },
      exportFollowup: function (id, gaiia) { return request(batch(id) + '/export' + (gaiia ? '?source=gaiia' : '')); },
      gaiiaView: function (id) { return request(batch(id) + '/gaiia'); },
      gaiia: function (id, item, operation, payload) {
        return request(batch(id) + '/items/' + encodeURIComponent(item) + '/gaiia/' + (operation === 'read' ? 'read' : 'binding'),
          operation === 'create' || operation === 'read' ? 'POST' : operation === 'revoke' ? 'DELETE' : 'GET',
          operation === 'create' ? JSON.stringify(payload) : operation === 'read' ? '{}' : undefined);
      },
      audit: function (id) { return request(batch(id) + '/audit'); },
      importWorkList: function (payload) { return request('/audits/import', 'POST', JSON.stringify(payload)); },
      runAudit: function (id) { return request(batch(id) + '/audit/run', 'POST', '{}'); },
      retryAudit: function (id, item) { return request(batch(id) + '/items/' + encodeURIComponent(item) + '/audit/retry', 'POST', '{}'); },
      reviewAudit: function (id, item) { return request(batch(id) + '/items/' + encodeURIComponent(item) + '/audit/review', 'POST', JSON.stringify({ reviewed: true })); },
      noteAudit: function (id, item, note) { return request(batch(id) + '/items/' + encodeURIComponent(item) + '/audit/note', 'POST', JSON.stringify({ note: note })); }
    };
  }
  var BIND_FIRST = 'Bind each item in Gaiia before it can be read.';
  function escText(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function auditWorkItem(item) {
    return !!(item && typeof item.work_item_id === 'string' && /^sc-[0-9a-f]{64}$/.test(item.work_item_id));
  }
  function accountNumber(item) {
    var account = item && item.customer && item.customer.account_number;
    return typeof account === 'string' ? account : '';
  }
  function expectedChange(item) {
    if (item && typeof item.title === 'string' && item.title) return item.title;
    var check = item && item.checks && item.checks[0];
    if (check && typeof check.display_expected === 'string' && check.display_expected) return check.display_expected;
    if (check && typeof check.label === 'string') return check.label;
    return '';
  }
  function referenceOf(item) {
    var notes = item && item.notes;
    if (!notes || !notes.length) return '';
    var i;
    for (i = 0; i < notes.length; i++) {
      var text = notes[i] && notes[i].text;
      if (typeof text === 'string' && text.indexOf('Reference: ') === 0) return text.slice('Reference: '.length);
    }
    return '';
  }
  // Visible label only. Binding still posts the option value, which is the durable work_item_id.
  function bindingOptionLabel(item) {
    if (!auditWorkItem(item)) return item && typeof item.work_item_id === 'string' ? item.work_item_id : '';
    var account = accountNumber(item);
    var expected = expectedChange(item);
    var reference = referenceOf(item);
    var label = '';
    if (account) label = account;
    if (expected) label = label ? label + ' \u2014 ' + expected : expected;
    if (reference) label = label ? label + ' \u2014 ' + reference : reference;
    return label || 'Work item';
  }
  function bindingOptionMarkup(item) {
    return '<option value="' + escText(item.work_item_id) + '">' + escText(bindingOptionLabel(item)) + '</option>';
  }
  function bindingAccountAssist(item) {
    if (!auditWorkItem(item)) return null;
    var account = accountNumber(item);
    return account ? account : null;
  }
  async function boot() {
    var D = root.ReplicantData, UI = root.ReplicantUI, L = root.AINationLabs;
    var mount = root.document.getElementById('rp-root'), controls = root.document.getElementById('rp-local');
    var selected = new URL(root.location.href).searchParams.get('batch');
    var gaiiaMode = new URL(root.location.href).searchParams.get('source') === 'gaiia';
    var api = LocalAPI(), loaded = null, source = D.FixtureWorkSource(), error = null, batches = [];
    var auditDoc = null, auditFilter = 'exceptions', auditSelected = '';
    function switchBatch(id) {
      var url = new URL(root.location.href);
      if (id) url.searchParams.set('batch', id); else url.searchParams.delete('batch');
      url.searchParams.delete('source');
      url.hash = '#/queue'; root.location.href = url.href;
    }
    function paintControls() {
      controls.innerHTML = '<label for="rp-source-select">SOURCE</label> <select id="rp-source-select"><option value="">FIXTURE</option>' +
        batches.map(function (b) { return '<option value="' + UI.esc(b.batch_id) + '"' + (b.batch_id === selected ? ' selected' : '') + '>LOCAL SNAPSHOT · ' + UI.esc(b.label) + '</option>'; }).join('') +
        (selected && !batches.some(function (b) { return b.batch_id === selected; }) ? '<option selected value="' + UI.esc(selected) + '">LOCAL SNAPSHOT · unavailable</option>' : '') +
        '</select> <button type="button" class="rp-btn rp-btn-sm" id="rp-import">IMPORT SNAPSHOT</button>' +
        '<input type="file" id="rp-file" accept=".json,application/json" hidden>' +
        '<span id="rp-local-status" role="status" aria-live="polite">' + UI.esc(error || 'Local files only · read-only sources') + '</span>';
      root.document.getElementById('rp-source-select').onchange = function (e) { switchBatch(e.target.value); };
      root.document.getElementById('rp-import').onclick = function () { root.document.getElementById('rp-file').click(); };
      root.document.getElementById('rp-file').onchange = async function (e) {
        var file = e.target.files[0]; if (!file) return;
        var button = root.document.getElementById('rp-import'); button.disabled = true;
        try {
          if (!/\.json$/i.test(file.name) || file.size > 8 * 1024 * 1024) throw new Error('Select a .json snapshot of at most 8 MiB.');
          var result = await api.importSnapshot(await file.arrayBuffer());
          switchBatch(result.snapshot.batch_id);
        } catch (err) {
          root.document.getElementById('rp-local-status').textContent = 'IMPORT FAILED — ' + err.message;
          button.disabled = false; e.target.value = '';
        }
      };
    }
    // Disk-opened fixture remains fully offline, including the original Slice 1 proof.
    if (root.location.protocol === 'http:' || root.location.protocol === 'https:') {
      try { batches = await api.batches(); } catch (e) { error = 'DURABLE STORE UNAVAILABLE — fixture still available'; }
      if (selected) {
        try {
          loaded = gaiiaMode ? await api.gaiiaView(selected) : await api.load(selected);
          source = gaiiaMode ? GaiiaBrowserWorkSource(loaded) : SnapshotWorkSource(loaded); error = null;
          try {
            var candidate = await api.audit(selected);
            if (candidate && candidate.writes === false && candidate.progress && Array.isArray(candidate.items)) auditDoc = candidate;
          } catch (ignore) {}
        }
        catch (e) { error = e.message; }
      }
    } else if (selected) error = 'DURABLE STORE UNAVAILABLE — open in local Control Center';
    paintControls();
    if (root.location.protocol === 'http:' || root.location.protocol === 'https:') paintImporter();
    if (loaded) paintGaiia();
    if (auditDoc && root.ReplicantAudit && root.ReplicantAudit.renderAudit) paintAudit();
    else if (auditDoc && root.document.getElementById('rp-local-status')) {
      root.document.getElementById('rp-local-status').textContent = 'Audit batch is saved. The audit panel script did not load.';
    }
    function paintGaiia() {
      var section = root.document.createElement('details');
      section.id = 'rp-gaiia'; section.className = 'rp-local';
      section.innerHTML = '<summary>Gaiia private account binding · read only</summary>' +
        '<p>Choose a work item and explicitly confirm its private account and tenant. Binding is local only. Before reading, log into Gaiia normally and connect the Chrome tab. Account reads cannot prove service or equipment identity. Fact freshness remains unavailable.</p>' +
        '<label for="rp-gaiia-item">Work item</label> <select id="rp-gaiia-item">' +
        loaded.snapshot.work_items.map(function (w) { return bindingOptionMarkup(w); }).join('') + '</select> ' +
        '<label for="rp-gaiia-account">Private account</label> <input id="rp-gaiia-account" class="rp-private" type="text" inputmode="numeric" maxlength="20" autocomplete="off" spellcheck="false"> ' +
        '<label for="rp-gaiia-tenant">Private tenant</label> <input id="rp-gaiia-tenant" class="rp-private" type="text" maxlength="120" autocomplete="off" spellcheck="false"> ' +
        '<label><input id="rp-gaiia-confirm" type="checkbox"> I confirm this work item belongs to this account and tenant.</label> ' +
        '<button class="rp-btn rp-btn-sm" data-gaiia="status">Check binding</button> ' +
        '<button class="rp-btn rp-btn-sm" data-gaiia="create">Bind account</button> ' +
        '<button class="rp-btn rp-btn-sm" data-gaiia="revoke">Revoke binding</button> ' +
        '<button class="rp-btn rp-btn-sm" data-gaiia="read">Read account</button> ' +
        '<button class="rp-btn rp-btn-sm" data-gaiia="view">View account observations</button> ' +
        '<span id="rp-gaiia-status" role="status" aria-live="polite">Binding not checked · saved binding does not prove a connected tab</span>';
      controls.insertAdjacentElement('afterend', section);
      function syncBindingAccount() {
        var select = root.document.getElementById('rp-gaiia-item');
        var input = root.document.getElementById('rp-gaiia-account');
        if (!select || !input) return;
        var item = (loaded.snapshot.work_items || []).find(function (w) { return w.work_item_id === select.value; });
        var account = bindingAccountAssist(item);
        if (account != null) input.value = account;
      }
      var itemSelect = root.document.getElementById('rp-gaiia-item');
      if (itemSelect && itemSelect.addEventListener) {
        itemSelect.addEventListener('change', function () {
          syncBindingAccount();
          var box = root.document.getElementById('rp-gaiia-confirm');
          if (box) box.checked = false;
        });
      }
      syncBindingAccount();
      section.addEventListener('click', async function (e) {
        var button = e.target.closest('[data-gaiia]'); if (!button) return;
        var op = button.getAttribute('data-gaiia'), item = root.document.getElementById('rp-gaiia-item').value;
        var account = root.document.getElementById('rp-gaiia-account'), tenant = root.document.getElementById('rp-gaiia-tenant');
        var confirm = root.document.getElementById('rp-gaiia-confirm');
        var payload = op === 'create' ? { account: account.value, tenant: tenant.value, confirmed: confirm.checked } : undefined;
        account.value = ''; tenant.value = ''; confirm.checked = false;
        var buttons = section.querySelectorAll('button'); buttons.forEach(function (b) { b.disabled = true; });
        try {
          if (op === 'view') {
            var url = new URL(root.location.href); url.searchParams.set('source', 'gaiia'); root.location.href = url.href; return;
          }
          var result = await api.gaiia(selected, item, op, payload);
          var obs = result.observation || result;
          root.document.getElementById('rp-gaiia-status').textContent = result.state + ' · ' + result.reason +
            (obs.facts ? ' · Account autopay: ' + obs.facts.autopay + ' · Account recovery: ' + obs.facts.recovery + ' · fact freshness unavailable' : '');
        } catch (err) { root.document.getElementById('rp-gaiia-status').textContent = 'READ_REFUSED · request was not confirmed'; }
        finally { payload = null; buttons.forEach(function (b) { b.disabled = false; }); }
      });
    }
    function paintImporter() {
      if (root.location.protocol !== 'http:' && root.location.protocol !== 'https:') return;
      if (root.document.getElementById('rp-audit-import')) return;
      var section = root.document.createElement('section');
      section.id = 'rp-audit-import'; section.className = 'rp-local';
      section.innerHTML = '<p class="rp-audit-lead" id="rp-bind-first-import">' + escText(BIND_FIRST) + '</p>' +
        '<p class="rp-audit-lead">Paste a work list or add one item. Example: 10000001,autopay=on,T-100,optional note. Readable checks: autopay on or off; recovery arranged, completed, or not arranged; work-order status: Fiber drop = Completed. The visible Work orders table is not a complete history. Other prose stays needs review.</p>' +
        '<label for="rp-audit-text">Work list</label> <textarea id="rp-audit-text" spellcheck="false" placeholder="account,expected,reference,note"></textarea> ' +
        '<button type="button" class="rp-btn rp-btn-sm" id="rp-audit-paste">Import rows</button> ' +
        '<label for="rp-audit-account">Account</label> <input id="rp-audit-account" inputmode="numeric" maxlength="20" autocomplete="off" spellcheck="false"> ' +
        '<label for="rp-audit-expected">Expected change</label> <input id="rp-audit-expected" maxlength="300" autocomplete="off"> ' +
        '<label for="rp-audit-reference">Ticket</label> <input id="rp-audit-reference" maxlength="120" autocomplete="off"> ' +
        '<label for="rp-audit-one-note">Note</label> <input id="rp-audit-one-note" maxlength="1000" autocomplete="off"> ' +
        '<button type="button" class="rp-btn rp-btn-sm" id="rp-audit-add">Add one item</button> ' +
        '<span id="rp-audit-import-status" role="status"></span>';
      controls.insertAdjacentElement('afterend', section);
      root.document.getElementById('rp-audit-paste').onclick = async function () {
        var button = this; button.disabled = true;
        try { switchBatch((await api.importWorkList({ text: root.document.getElementById('rp-audit-text').value })).batch_id); }
        catch (err) { root.document.getElementById('rp-audit-import-status').textContent = err.message; button.disabled = false; }
      };
      root.document.getElementById('rp-audit-add').onclick = async function () {
        var button = this; button.disabled = true;
        try {
          switchBatch((await api.importWorkList({ rows: [{
            account: root.document.getElementById('rp-audit-account').value,
            expected: root.document.getElementById('rp-audit-expected').value,
            reference: root.document.getElementById('rp-audit-reference').value,
            note: root.document.getElementById('rp-audit-one-note').value
          }] })).batch_id);
        } catch (err) { root.document.getElementById('rp-audit-import-status').textContent = err.message; button.disabled = false; }
      };
    }
    function sayAudit(message) {
      var slot = root.document.getElementById('rp-audit-status');
      if (slot) slot.textContent = message;
    }
    function paintAudit() {
      var section = root.document.getElementById('rp-audit');
      if (!section) {
        section = root.document.createElement('section');
        section.id = 'rp-audit'; section.className = 'rp-audit-wrap';
        var anchor = root.document.getElementById('rp-audit-import') || controls;
        anchor.insertAdjacentElement('afterend', section);
      }
      section.innerHTML = root.ReplicantAudit.renderAudit(auditDoc, { filter: auditFilter, selected: auditSelected });
      root.document.body.classList.add('rp-audit-batch');
      var selectedNode = section.querySelector('[data-selected]');
      if (selectedNode) auditSelected = selectedNode.getAttribute('data-selected') || '';
      section.onclick = function (event) {
        var target = event.target && event.target.closest ? event.target : (event.target && event.target.parentElement);
        if (!target || !target.closest) return;
        var filter = target.closest('[data-audit-filter]');
        if (filter) { auditFilter = filter.getAttribute('data-audit-filter') || 'exceptions'; paintAudit(); return; }
        var item = target.closest('[data-item]');
        if (item && item.getAttribute('data-item')) { auditSelected = item.getAttribute('data-item'); paintAudit(); }
      };
      var run = root.document.getElementById('rp-audit-run');
      if (run) run.onclick = async function (event) {
        if (event && event.stopPropagation) event.stopPropagation();
        run.disabled = true;
        try { auditDoc = await api.runAudit(selected); paintAudit(); }
        catch (err) { sayAudit(err.message); run.disabled = false; }
      };
      var retry = root.document.getElementById('rp-audit-retry');
      if (retry) retry.onclick = async function (event) {
        if (event && event.stopPropagation) event.stopPropagation();
        retry.disabled = true;
        try { auditDoc = await api.retryAudit(selected, auditSelected); paintAudit(); }
        catch (err) { sayAudit(err.message); retry.disabled = false; }
      };
      var reviewed = root.document.getElementById('rp-audit-reviewed');
      if (reviewed) reviewed.onclick = async function (event) {
        if (event && event.stopPropagation) event.stopPropagation();
        reviewed.disabled = true;
        try { auditDoc = await api.reviewAudit(selected, auditSelected); paintAudit(); }
        catch (err) { sayAudit(err.message); reviewed.disabled = false; }
      };
      var save = root.document.getElementById('rp-audit-save-note');
      if (save) save.onclick = async function (event) {
        if (event && event.stopPropagation) event.stopPropagation();
        save.disabled = true;
        try { auditDoc = await api.noteAudit(selected, auditSelected, root.document.getElementById('rp-audit-note').value); paintAudit(); }
        catch (err) { sayAudit(err.message); save.disabled = false; }
      };
      var show = root.document.getElementById('rp-audit-show-snapshot');
      if (show) show.onclick = function (event) {
        if (event && event.stopPropagation) event.stopPropagation();
        var on = root.document.body.classList.toggle('rp-show-snapshot');
        show.textContent = on ? 'Hide snapshot comparator' : 'Show snapshot comparator';
      };
    }
    var desc = source.describe();
    root.document.getElementById('lbar').innerHTML = L.renderBar({ current: 'replicant', title: 'REPLICANT',
      dataClass: selected ? (gaiiaMode ? 'GAIIA ACCOUNT READ' : 'LOCAL SNAPSHOT') : 'FIXTURE', noSwitch: true,
      provenance: selected ? (gaiiaMode ? 'account observations · freshness unavailable · read only' : 'local snapshot · durable review · read-only sources') : 'fictional batch #' + desc.batch_id + ' · read-only' });
    if (selected) {
      // Replicant owns this source truth; other Labs keep their existing classifications.
      var badge = root.document.getElementById('fx-badge');
      badge.textContent = loaded ? (gaiiaMode ? 'GAIIA ACCOUNT READ' : 'LOCAL SNAPSHOT') : 'LOCAL SNAPSHOT · UNAVAILABLE';
      badge.setAttribute('aria-label', loaded ? (gaiiaMode ? 'Saved account observations; current tab connection unverified; fact freshness unavailable.' : 'Local imported snapshot; Gaiia is not connected.') : 'Local snapshot unavailable; durable backend required.');
      root.document.body.classList.add('rp-snapshot');
    }
    if (selected && !loaded) {
      mount.innerHTML = '<div class="rp-empty" role="alert"><b>' + (error && error.indexOf('DURABLE STORE UNAVAILABLE') >= 0 ? 'DURABLE STORE UNAVAILABLE' : 'LOCAL SNAPSHOT UNAVAILABLE') + '</b><p>' + UI.esc(error) + '</p><button class="rp-btn" id="rp-retry">Retry saved batch</button></div>';
      root.document.getElementById('rp-retry').onclick = function () { root.location.reload(); };
      return;
    }
    var storage = null;
    if (!selected) { try { storage = root.localStorage; storage.getItem('x'); } catch (e) {} }
    root.__REPLICANT = UI.createApp(mount, { source: source, analyst: D.NullAnalyst(), storage: storage,
      now: loaded ? loaded.evaluated_at : null,
      durable: loaded ? { state: loaded.state, mutate: function (type, id, payload) { return api.mutate(desc.batch_id, type, id, payload); } } : null,
      export: loaded ? async function () {
        var result = await api.exportFollowup(desc.batch_id, gaiiaMode);
        var url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }));
        var a = root.document.createElement('a'); a.href = url; a.download = 'replicant-follow-up.json'; a.click();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      } : null
    });
  }
  var API = { SnapshotWorkSource: SnapshotWorkSource, GaiiaBrowserWorkSource: GaiiaBrowserWorkSource, LocalAPI: LocalAPI, boot: boot,
    bindingOptionLabel: bindingOptionLabel, bindingOptionMarkup: bindingOptionMarkup, bindingAccountAssist: bindingAccountAssist, BIND_FIRST: BIND_FIRST };
  root.ReplicantLocal = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
