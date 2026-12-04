/* AI NATION RE LAB — Instruments R1.1 · Bus Pirate instrument panel UI.
 *
 * Connection state machine (DISCONNECTED / CONNECTING / CONNECTED / ERROR / SIMULATED) over the
 * transport in re-lab-buspirate.js. SIMULATED is the default and only fully active mode in this
 * build: it performs captures against the offline fake serial transport. REAL mode is NOT
 * IMPLEMENTED for ordinary operation: the host never passes allowPhysical, so selecting REAL
 * and connecting always returns PHYSICAL_BOUNDARY; even an authorized future session performs
 * banner identity read only, and every capture path refuses with PHYSICAL_BOUNDARY. There is
 * deliberately no UART/SPI/I2C transmission, pin, power or firmware API anywhere.
 *
 * R1.1 integrity rules (Astra F4/F5/F8):
 *   - The console subscribes ONCE per controller and unsubscribes at destroy; repeated captures
 *     never multiply console output.
 *   - Every capture snapshots its ORIGINATING case at capture start; completion verifies the
 *     host case has not changed, and a mismatch keeps the capture under its true origin instead
 *     of silently reassigning it. Proposes and asks verify the current case against the
 *     capture's origin and refuse on mismatch.
 *   - SIMULATED captures are proposed only as clearly labeled local research notes and can
 *     never complete a physical measurement (enforced again at the notebook promote path).
 *
 * Captures carry integrity metadata (sha256, byte count, timestamps, per-capture port/settings
 * snapshot, provenance) and can be reviewed, saved, proposed to the case as a non-authoritative
 * note, or sent to Scrappy through the authorized ask path as the operator's question.
 *
 * Integration seam: AINationRELabInstruments.create({ hooks }) with hooks =
 *   { caseId() -> string|null, redraw(),
 *     addMeasurementNote(text, expectedCaseId, opts) -> boolean receipt,
 *     askScrappy(text, onSettled, expectedCaseId) -> boolean accepted }. */
(function (root) {
  'use strict';
  var BP = root.AINationRELabBusPirate;
  var HK = root.AINationRELabHexkit;
  var STORE_KEY = 'ain-relab-instruments-captures/1';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function shortSha(s) { return s ? s.slice(0, 16) + '…' : '—'; }
  function chip(label, cls) { return '<span class="rc-st rc-' + cls + '"><i>' + (cls === 'unk' ? '?' : cls === 'fix' || cls === 'sim' ? '◧' : '■') + '</i>' + esc(label) + '</span>'; }

  function loadCaptures() {
    try {
      var raw = root.localStorage.getItem(STORE_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }
  function persistCaptures(list) {
    try { root.localStorage.setItem(STORE_KEY, JSON.stringify(list.slice(-40))); return true; }
    catch (e) { return false; }   // caller surfaces storage failures honestly
  }

  function create(opts) {
    opts = opts || {};
    var hooks = opts.hooks || {};
    var sess = BP.createSession();
    var ui = { mode: 'simulated', portLabel: 'SIMULATED', baud: 115200, busy: false,
      consoleLines: [], live: false, captures: loadCaptures(), sel: null,
      err: null, info: null, askBusy: false, reviewId: null };
    var MAX_CONSOLE = 400;

    function currentCase() { return hooks.caseId ? hooks.caseId() : null; }

    /* F8: ONE console subscription for the whole controller lifetime. captureOnce() adds its
     * own transient collector internally and removes it when done, so repeated captures can
     * never stack duplicate console listeners. */
    var unsubConsole = sess.onData(pushConsole);

    function redraw() { if (hooks.redraw) hooks.redraw(); }
    function pushConsole(frame) {
      ui.consoleLines.push(frame);
      if (ui.consoleLines.length > MAX_CONSOLE) ui.consoleLines = ui.consoleLines.slice(-MAX_CONSOLE);
      var el = document.getElementById('bp-console');
      if (el) { el.textContent = ui.consoleLines.map(function (f) { return f.data; }).join(''); el.scrollTop = el.scrollHeight; }
    }
    function stateChip() {
      var s = sess.state();
      if (s === 'SIMULATED') return chip('SIMULATED — SYNTHETIC DEVICE', 'sim');
      if (s === 'CONNECTED') return chip('CONNECTED — REAL DEVICE (PHYSICAL ACCEPTANCE PENDING)', 'fix');
      if (s === 'CONNECTING') return chip('CONNECTING…', 'der');
      if (s === 'ERROR') return chip('ERROR', 'unk');
      return chip('DISCONNECTED', 'unk');
    }
    function slim(c) { var c2 = Object.assign({}, c); delete c2.bytes; delete c2.text; return c2; }

    function connect() {
      if (ui.busy) return;
      ui.busy = true; ui.err = null; ui.info = null;
      sess.connect({ mode: ui.mode, portLabel: ui.portLabel, settings: { baudRate: ui.baud }, allowPhysical: !!opts.allowPhysical })
        .then(function (r) {
          ui.busy = false;
          if (!r.ok) { ui.err = '[' + (r.code || 'CONNECT_FAILED') + '] ' + (r.message || 'Connection failed.'); redraw(); return; }
          ui.consoleLines = [];
          ui.info = ui.mode === 'simulated'
            ? 'Simulated Bus Pirate 5 online (firmware ' + (r.device && r.device.firmware || 'unreported') + '). All captures are SYNTHETIC until physical acceptance.'
            : 'Real device banner identified: ' + (r.device && r.device.model || 'unreported') + ' fw ' + (r.device && r.device.firmware || 'unreported') + '. Real capture is NOT IMPLEMENTED (PHYSICAL ACCEPTANCE PENDING).';
          redraw();
        });
      redraw();
    }
    function disconnect() {
      ui.live = false;
      sess.disconnect().then(function () { ui.info = 'Disconnected cleanly.'; redraw(); });
      redraw();
    }
    function startCapture(size) {
      if (sess.state() !== 'SIMULATED') {
        ui.err = sess.state() === 'CONNECTED'
          ? 'Capturing from a real device is NOT IMPLEMENTED in this build. SIMULATED captures are available now.'
          : 'Connect in SIMULATED mode first.';
        return redraw();
      }
      if (ui.live) return;
      /* F4: the originating case is captured NOW, at operation start — not at completion. */
      var originCase = currentCase();
      ui.live = true; ui.err = null;
      ui.consoleLines = [];
      sess.captureOnce(size || 'mini').then(function (r) {
        ui.live = false;
        if (!r.ok) { ui.err = '[' + (r.code || 'CAPTURE_FAILED') + '] ' + (r.message || 'Capture failed.'); return redraw(); }
        var cap = r.capture;
        cap.caseId = originCase;
        ui.captures.push(slim(cap));
        if (!persistCaptures(ui.captures))
          ui.err = 'Capture recorded, but local history could not be saved (storage quota). The capture remains available until this tab closes.';
        ui.sel = cap.id;
        /* At completion, verify the host case still matches the origin (F4). Never silently
         * reassign: keep the capture under its true origin and say so. */
        if ((originCase || null) !== (currentCase() || null)) {
          ui.info = 'Capture recorded (' + cap.byteCount + ' bytes, sha256 ' + cap.sha256.slice(0, 16) + '… · SIMULATED). The case changed during capture — the capture stays with its originating case' +
            (originCase ? ' (' + originCase + ')' : ' (no case)') + '; open that case to review or propose it.';
        } else {
          ui.info = 'Capture recorded: ' + cap.byteCount + ' bytes, ' + cap.lineCount + ' lines, sha256 ' + cap.sha256.slice(0, 16) + '… · SIMULATED';
        }
        redraw();
      });
      redraw();
    }
    function reviewText(id) {
      var c = ui.captures.filter(function (x) { return x.id === id; })[0];
      if (!c) return '';
      var head = '# Bus Pirate capture · ' + c.id + '\n# mode: ' + (c.provenance.mode) + ' · port: ' + c.portLabel +
        ' · device: ' + (c.provenance.device ? c.provenance.device.model + ' fw ' + c.provenance.device.firmware : 'unreported') +
        (c.settings && c.settings.baudRate ? ' · baud: ' + c.settings.baudRate : '') +
        '\n# started: ' + c.startedAt + ' · ended: ' + c.endedAt + '\n# bytes: ' + c.byteCount + ' · sha256: ' + c.sha256 +
        '\n# PHYSICAL MEASUREMENT NOT PERFORMED (SIMULATED transport)\n';
      var body = c.bytesB64 ? HK.bytesToText(HK.b64ToBytes(c.bytesB64), 8000) : '(bytes not stored)';
      return head + body;
    }
    function askAbout(id) {
      var c = ui.captures.filter(function (x) { return x.id === id; })[0];
      if (!c || ui.askBusy) return;
      /* F4: the ask is bound to the capture's originating case; the host verifies it. */
      if ((c.caseId || null) !== (currentCase() || null)) {
        ui.err = 'This capture belongs to case ' + (c.caseId || 'none') + ', but case ' + (currentCase() || 'none') + ' is open. Open the originating case to ask about it.';
        return redraw();
      }
      var text = reviewText(id);
      var q = 'Operator-submitted Bus Pirate capture (SIMULATED CAPTURE — SYNTHETIC DEVICE; no physical measurement exists). Explain what it means (settings, bytes, boot stage) and identify what remains UNKNOWN. Do not claim any voltage, pinout or bus behavior was measured unless the capture text itself shows it:\n' +
        text.slice(0, 2000);
      ui.askBusy = true;
      var accepted = hooks.askScrappy ? hooks.askScrappy(q, function () { ui.askBusy = false; redraw(); }, c.caseId) : false;
      if (!accepted) { ui.askBusy = false; ui.err = 'The ask was refused: the current case no longer matches this capture’s origin. Open the originating case and try again.'; redraw(); }
      redraw();
    }
    function propose(id) {
      var c = ui.captures.filter(function (x) { return x.id === id; })[0];
      if (!c) return;
      /* F4: propose strictly to the capture's originating case, verified at the host. */
      if ((c.caseId || null) !== (currentCase() || null)) {
        ui.err = 'This capture belongs to case ' + (c.caseId || 'none') + '. Open that case to propose it — it is never reassigned to a different case.';
        return redraw();
      }
      if (!c.caseId) { ui.err = 'This capture has no originating case. Open the case it belongs to and capture again, or attach it manually there.'; return redraw(); }
      var text = 'INSTRUMENT CAPTURE (SIMULATED — SYNTHETIC DEVICE; PHYSICAL MEASUREMENT NOT PERFORMED; operator review required)\n' +
        'Capture: ' + c.id + '\nRecorded: ' + c.startedAt + ' → ' + c.endedAt + '\nPort label: ' + c.portLabel +
        (c.settings && c.settings.baudRate ? ' · baud: ' + c.settings.baudRate : '') +
        '\nDevice identity (banner): ' + (c.provenance.device ? c.provenance.device.model + ' firmware ' + c.provenance.device.firmware : 'unreported') +
        '\nBytes: ' + c.byteCount + ' · lines: ' + c.lineCount + ' · sha256: ' + c.sha256 + '\n' +
        (c.malformedFrames ? 'Malformed frames observed: ' + c.malformedFrames + '\n' : '') +
        '--- capture text ---\n' + reviewText(id).slice(0, 3000) +
        '\n---\nThis is a SIMULATED capture from the offline instrument transport. It is not physical evidence, it cannot complete a physical measurement request, and it stays a local research note unless the operator attaches it through the supported evidence path.';
      var ok = hooks.addMeasurementNote ? hooks.addMeasurementNote(text, c.caseId, { simulated: true }) : false;
      if (!ok) { ui.err = 'Proposal refused: the current case no longer matches the capture’s originating case (' + c.caseId + '). Open that case and propose again.'; return redraw(); }
      ui.info = 'Capture proposed to case ' + c.caseId + ' as a non-authoritative SIMULATED research note. SIMULATED captures cannot complete a physical measurement request.';
      redraw();
    }
    function download(id) {
      var c = ui.captures.filter(function (x) { return x.id === id; })[0];
      if (!c) return;
      try {
        var blob = new Blob([reviewText(id)], { type: 'text/plain' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'buspirate-capture-' + c.id + '.log';
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      } catch (e) { ui.err = 'Download failed: ' + (e && e.message || e); redraw(); }
    }

    /* ---------------- render ---------------- */
    function renderConn() {
      var connected = sess.state() === 'SIMULATED' || sess.state() === 'CONNECTED';
      return '<div class="bp-conn">' +
        '<div class="bp-conn-row"><span class="bp-state">' + stateChip() + '</span>' +
        '<label>Mode <select id="bp-mode"' + (connected || ui.busy ? ' disabled' : '') + '>' +
        '<option value="simulated"' + (ui.mode === 'simulated' ? ' selected' : '') + '>SIMULATED (offline synthetic device)</option>' +
        '<option value="real"' + (ui.mode === 'real' ? ' selected' : '') + '>REAL DEVICE (NOT IMPLEMENTED — operator-authorized future session only)</option></select></label>' +
        '<label>Port <input id="bp-port" value="' + esc(ui.portLabel) + '"' + (connected || ui.busy ? ' disabled' : '') + ' title="Operator-typed label only. No port scanning exists."></label>' +
        '<label>Baud <select id="bp-baud"' + (connected || ui.busy ? ' disabled' : '') + '>' +
        [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600].map(function (b) { return '<option' + (ui.baud === b ? ' selected' : '') + '>' + b + '</option>'; }).join('') +
        '</select></label>' +
        (connected
          ? '<button class="rc-btn ghost sm" data-act="bp-disconnect">Disconnect</button>'
          : '<button class="rc-btn primary sm" data-act="bp-connect"' + (ui.busy ? ' disabled' : '') + '>' + (ui.busy ? 'Connecting…' : (ui.mode === 'real' ? 'Connect (operator-initiated)' : 'Connect')) + '</button>') +
        '</div>' +
        (ui.mode === 'real' ? '<div class="rc-callout"><b>Physical boundary — REAL is not available to the ordinary operator.</b> This build performs NO real hardware capture: no serial port is probed or opened without an explicit operator authorization flag the host does not set, and even then it reads the device banner for identity only. Bus Pirate 5 firmware/protocol assumptions are unverified. Status: <b>PHYSICAL ACCEPTANCE PENDING / REAL CAPTURE NOT IMPLEMENTED</b>.</div>' : '') +
        (ui.err ? '<div class="cr-error">' + esc(ui.err) + '</div>' : '') +
        (ui.info ? '<div class="cr-info">' + esc(ui.info) + '</div>' : '') +
        '</div>';
    }
    function renderConsole() {
      var canCapture = sess.state() === 'SIMULATED' && !ui.live;
      return '<div class="bp-consolewrap"><div class="bp-conhead"><h4>Capture console</h4>' +
        '<span class="bp-console-actions">' +
        '<button class="rc-btn primary sm" data-act="bp-capture"' + (canCapture ? '' : ' disabled') + '>' + (ui.live ? 'Capturing…' : 'Start capture (SIMULATED)') + '</button>' +
        (sess.state() === 'CONNECTED' ? '<span class="rh-hint">Capture on a real device is NOT IMPLEMENTED — PHYSICAL ACCEPTANCE PENDING.</span>' : '') +
        '</span></div>' +
        '<pre id="bp-console" class="bp-console" aria-live="polite">' + esc(ui.consoleLines.map(function (f) { return f.data; }).join('')) + '</pre></div>';
    }
    function renderHistory() {
      if (!ui.captures.length) return '<div class="bp-hist"><h4>Capture history</h4><p class="rc-faint">No captures recorded. SIMULATED captures stay in this browser (best-effort) and can be proposed to their originating case or reviewed here.</p></div>';
      return '<div class="bp-hist"><h4>Capture history <span class="cr-basis">' + ui.captures.length + ' recorded · local only</span></h4><ul class="bp-caps">' +
        ui.captures.slice().reverse().map(function (c) {
          var open = ui.reviewId === c.id;
          return '<li class="bp-cap"><button class="cr-link" data-act="bp-review" data-arg="' + esc(c.id) + '">' + esc(c.id) + '</button>' +
            '<span class="cr-mono" title="' + esc(c.sha256) + '">' + shortSha(c.sha256) + '</span>' +
            '<span>' + c.byteCount + ' B · ' + c.lineCount + ' lines</span>' +
            '<span>' + chip(c.provenance.simulated ? 'SIMULATED CAPTURE' : 'REAL', c.provenance.simulated ? 'sim' : 'fix') + '</span>' +
            '<span class="rc-faint">' + esc(c.startedAt.slice(0, 19).replace('T', ' ')) + ' · case ' + esc(c.caseId || 'none') + '</span>' +
            '<span class="bp-capact">' +
            '<button class="rc-btn ghost sm" data-act="bp-ask" data-arg="' + esc(c.id) + '"' + (ui.askBusy ? ' disabled' : '') + '>' + (ui.askBusy ? 'Asking…' : 'Ask Scrappy') + '</button>' +
            '<button class="rc-btn ghost sm" data-act="bp-propose" data-arg="' + esc(c.id) + '">Propose to case</button>' +
            '<button class="rc-btn ghost sm" data-act="bp-download" data-arg="' + esc(c.id) + '">Save .log</button>' +
            '</span>' +
            (open ? '<pre class="bp-review">' + esc(reviewText(c.id)) + '</pre>' : '') +
            '</li>';
        }).join('') + '</ul></div>';
    }
    function render() {
      return '<div class="bp-wrap">' +
        '<div class="rh-banner info">ℹ <b>Bus Pirate 5 instrument.</b> The adapter is version-aware: it identifies the device only from its banner and refuses unsupported firmware instead of guessing a protocol. Every capture in SIMULATED mode is synthetic — clearly labeled, bound to its originating case, and never usable to complete a physical measurement.</div>' +
        renderConn() + renderConsole() + renderHistory() + '</div>';
    }

    /* ---------------- routing ---------------- */
    function syncInputs() {
      var m = document.getElementById('bp-mode'); if (m) ui.mode = m.value === 'real' ? 'real' : 'simulated';
      var p = document.getElementById('bp-port'); if (p) ui.portLabel = String(p.value || '').trim() || (ui.mode === 'real' ? '' : 'SIMULATED');
      var b = document.getElementById('bp-baud'); if (b) ui.baud = Number(b.value) || 115200;
    }
    function handle(act, arg) {
      switch (act) {
        case 'bp-connect': syncInputs(); connect(); return true;
        case 'bp-disconnect': disconnect(); return true;
        case 'bp-capture': startCapture('mini'); return true;
        case 'bp-review': ui.reviewId = ui.reviewId === arg ? null : arg; redraw(); return true;
        case 'bp-ask': askAbout(arg); return true;
        case 'bp-propose': propose(arg); return true;
        case 'bp-download': download(arg); return true;
      }
      return false;
    }
    function destroy() {
      ui.live = false; ui.consoleLines = [];
      try { unsubConsole(); } catch (e) { }
      try { sess.disconnect(); } catch (e) { }
    }
    return { render: render, handle: handle, onChange: function () { return false; }, destroy: destroy,
      _ui: ui, _sess: sess };
  }

  var API = { create: create, STORE_KEY: STORE_KEY };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationRELabInstruments = API;
})(typeof window !== 'undefined' ? window : globalThis);
