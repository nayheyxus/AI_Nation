/* AI NATION RE LAB — Instruments R1 · Bus Pirate 5 instrument adapter.
 *
 * Narrow, version-aware local serial transport for a future physical Bus Pirate 5.
 * OVERNIGHT PHYSICAL SAFETY BOUNDARY (enforced in code, not just policy):
 *   - The REAL transport refuses to open unless opts.allowPhysical is explicitly true
 *     (operator-present flag; default FALSE). No port probing, no auto-discovery ever.
 *   - Even when allowed, the real path performs NO bus action: connect + banner identity
 *     read only. startCapture() on a real connection returns PHYSICAL_BOUNDARY.
 *   - UART/SPI/I2C transmission, pin driving, power, pull-ups, firmware writes: NO code
 *     path exists for them in this module.
 *   - Device identity is only ever what the device banner reports; nothing is fabricated.
 *
 * Compatibility assumptions (documented, not verified against hardware — PHYSICAL ACCEPTANCE
 * PENDING): Bus Pirate 5 enumerates as USB-CDC serial; interactive text console; CRLF line
 * endings; `i` returns an info block containing the string "Bus Pirate 5" and a firmware
 * version. Older Bus Pirates (v3/4) are REFUSED with UNSUPPORTED_FIRMWARE rather than
 * assumed compatible. These assumptions are isolated in parseIdentity() so physical
 * acceptance only re-validates one function.
 *
 * R1.1 status: REAL transport is NOT IMPLEMENTED for ordinary operation. It stays reachable
 * only behind allowPhysical (never set by the host), performs banner identity read only, and
 * its lifecycle (independent silence timeout, read cancellation, lock release, port close on
 * every failure path) is covered by fake-Web-Serial tests exclusively. No real capture path
 * exists; firmware/protocol assumptions remain unverified. */
(function (root) {
  'use strict';
  var HK = (typeof require === 'function') ? require('./re-lab-hexkit.js') : root.AINationRELabHexkit;

  var BP5_BANNER = [
    'Bus Pirate 5',
    'firmware: v7.3-sim',
    'RP2350 rev B, 128MB flash',
    'https://buspirate.com/',
    'HiZ>'
  ].join('\r\n');
  var MINI_CAPTURE = [
    '[    0.000] UART @ 115200 8N1, TX=CH1 RX=CH2',
    '[    0.214] U-Boot 2021.04 (Dec 12 2022 - 09:48:33)',
    '[    0.331] DRAM:  128 MiB',
    '[    0.552] SF: Detected w25q128 with page size 256 Bytes, erase size 4 KiB, total 16 MiB',
    '[    0.901] ## Booting kernel from Legacy Image at 80060000 ...',
    '[    1.130] Starting kernel ...'
  ];
  var FULL_CAPTURE = MINI_CAPTURE.concat([
    '[    1.612] Linux version 5.10.42 (build@iot) #1 SMP PREEMPT',
    '[    2.048] spi-nor spi0.0: w25q128 (16384 Kbytes)',
    '[    2.777] jffs2: version 2.2 (NAND) (SUMMARY)',
    '[    3.305] mtd: device 3 (rootfs) set to be root filesystem',
    '[    4.020] init started:  init.cgi -p 8080 &',
    '[    4.318] login: '
  ]);

  /* Identity parsing — the ONLY place firmware compatibility is decided. */
  function parseIdentity(text) {
    if (typeof text !== 'string' || !text.length) return null;
    var isBP5 = /Bus\s*Pirate\s*5/i.test(text);
    if (!isBP5) return null;
    var fw = null;
    var m = text.match(/(?:firmware|fw|version)[:=\s]*v?(\d+\.\d+(?:\.\d+)?(?:[-\w.]*)?)/i);
    if (m) fw = m[1];
    return { model: 'Bus Pirate 5', firmware: fw || 'unreported', raw: text.slice(0, 400) };
  }

  /* ---------------- simulated transport (default; offline; deterministic) ---------------- */
  function createSimulatedTransport(opts) {
    opts = opts || {};
    var openState = false, dataCb = null, captureTimer = null, captureResolve = null;
    var firmware = opts.firmware || null;         // e.g. 'BusPirate_v3.6a' → unsupported path
    var script = opts.script === 'full' ? FULL_CAPTURE : (opts.injectMalformed ? MINI_CAPTURE.slice(0, 3).concat(['<< GARBAGE FRAME \u0001\u0002 >>']) : MINI_CAPTURE);
    var dropAfter = typeof opts.dropAfter === 'number' ? opts.dropAfter : null;
    function emit(frame) { if (dataCb) { try { dataCb(frame); } catch (e) { } } }
    return {
      kind: 'simulated',
      isOpen: function () { return openState; },
      open: function (settings) {
        return new Promise(function (resolve, reject) {
          setTimeout(function () {
            if (firmware) {
              var bad = new Error('Device reported an unsupported firmware/console identity (expected Bus Pirate 5). Refusing to guess a protocol.');
              bad.code = 'UNSUPPORTED_FIRMWARE';
              reject(bad); return;
            }
            openState = true;
            resolve({ mode: 'simulated', settings: settings || {}, device: parseIdentity(BP5_BANNER) });
          }, 20);
        });
      },
      /* Capture = scripted RX-only frames with timestamps. No TX, no bus action. */
      startCapture: function () {
        if (!openState) return Promise.reject(Object.assign(new Error('not open'), { code: 'NOT_CONNECTED' }));
        return new Promise(function (resolve) {
          var i = 0, t0 = Date.now();
          captureTimer = setInterval(function () {
            if (!openState || (dropAfter !== null && i >= dropAfter)) {
              clearInterval(captureTimer); captureTimer = null;
              openState = false;                    // mid-capture drop: honest end
              if (captureResolve) { captureResolve(); captureResolve = null; }
              return;
            }
            var line = script[i % script.length];
            var malformed = /GARBAGE FRAME/.test(line);
            emit({ t: Date.now() - t0, data: line + '\n', malformed: malformed });
            i += 1;
            if (i >= script.length) {
              clearInterval(captureTimer); captureTimer = null;
              if (captureResolve) { captureResolve(); captureResolve = null; }
            }
          }, 15);
          resolve();
        });
      },
      captureDone: function () {
        if (captureTimer === null) return Promise.resolve();
        return new Promise(function (resolve) { captureResolve = resolve; });
      },
      onData: function (cb) { dataCb = cb; },
      close: function () {
        return new Promise(function (resolve) {
          openState = false;
          if (captureTimer) { clearInterval(captureTimer); captureTimer = null; }
          if (captureResolve) { captureResolve(); captureResolve = null; }
          setTimeout(resolve, 5);
        });
      }
    };
  }

  /* ---------------- real WebSerial transport (operator-present only; RX banner identity) --------
   * R1.1 lifecycle contract (fake-Web-Serial tested; physical access NOT IMPLEMENTED):
   *   - Silent devices are bounded INDEPENDENTLY of incoming bytes: an overall open deadline
   *     rejects even when no byte ever arrives (no hang on a silent reader).
   *   - close() cancels and awaits any pending read, releases the reader lock, closes the port,
   *     and PRESERVES the port's close error instead of swallowing it.
   *   - Every failure path (chooser refusal, open failure, timeout, unsupported identity)
   *     performs the same cleanup — a lost handle is never left open.
   *   - Attempt identity rejects obsolete late completions: a connect that resolves after
   *     disconnect/close cannot flip state or touch a recycled port. */
  function probeRealTransport(opts) {
    opts = opts || {};
    if (!opts.allowPhysical) return { ok: false, code: 'PHYSICAL_BOUNDARY',
      message: 'Physical serial access is operator-initiated only and is not enabled in this session. Use SIMULATED.' };
    if (typeof root.navigator === 'undefined' || !root.navigator.serial)
      return { ok: false, code: 'NO_SERIAL_LIBRARY',
        message: 'WebSerial is not available in this browser. Use SIMULATED, or a Chromium-based browser with the operator present.' };
    return { ok: true };
  }

  function createWebSerialTransport(opts) {
    opts = opts || {};
    var active = null, attempts = [], dataCb = null;
    function error(code, message) { return Object.assign(new Error(message), { code: code }); }
    function clearTimer(a) { if (a.timer !== null) { clearTimeout(a.timer); a.timer = null; } }
    function settle(a, err, info) {
      if (a.settled) return;
      a.settled = true; clearTimer(a);
      if (err) a.reject(err); else a.resolve(info);
    }
    /* Each open owns its port until that specific port is closed. Cancellation settles the
     * caller promptly; a still-opening port remains owned and is closed by its late continuation.
     * Failed closes retain their handle for a later explicit close(), never a different attempt. */
    function cleanup(a) {
      a.cancelled = true; clearTimer(a);
      if (a.cleaning) return a.cleaning;
      var r = a.reader;
      a.cleaning = Promise.resolve()
        .then(function () { return r ? r.cancel().catch(function () { }) : undefined; })
        .then(function () { if (r) { r.releaseLock(); a.reader = null; } })
        .then(function () {
          if (!a.port || a.opening) return;
          return a.port.close().then(function () { a.port = null; a.opened = false; });
        })
        .then(function () {
          a.cleaning = null; a.closeError = null;
          if (!a.port && !a.opening) attempts = attempts.filter(function (x) { return x !== a; });
        }, function (err) { a.cleaning = null; a.closeError = err; throw err; });
      return a.cleaning;
    }
    function fail(a, err) {
      return cleanup(a).then(function () { settle(a, err); }, function (closeErr) {
        err.closeError = closeErr;
        err.message += ' [close error: ' + (closeErr.message || closeErr) + ']';
        settle(a, err);
      });
    }
    return {
      kind: 'real',
      isOpen: function () { return !!(active && active.opened && !active.cancelled); },
      hasPendingCleanup: function () { return attempts.some(function (a) { return !!(a.port || a.opening || a.reader); }); },
      /* open() performs NO port discovery: it calls requestPort() (an explicit operator gesture
       * in Chromium) and opens the operator-selected port only. No GPIO, no TX. */
      open: function (settings) {
        var gate = probeRealTransport(opts);
        if (!gate.ok) return Promise.reject(Object.assign(new Error(gate.message), { code: gate.code }));
        if (active && !active.cancelled) fail(active, error('CONNECTION_SUPERSEDED', 'A newer connection replaced this attempt.'));
        var a = { port: null, reader: null, opening: false, opened: false, cancelled: false, settled: false, timer: null, cleaning: null };
        active = a; attempts.push(a);
        var stale = function () { return a.cancelled || active !== a; };
        var baud = (settings && settings.baudRate) || 115200;
        return new Promise(function (resolve, reject) {
          a.resolve = resolve; a.reject = reject;
          Promise.resolve().then(function () { return stale() ? null : root.navigator.serial.requestPort(); }).then(function (p) {
            if (stale()) return; // cancelled chooser: never open the returned port
            a.port = p; a.opening = true;
            a.timer = setTimeout(function () { fail(a, error('BANNER_TIMEOUT', 'Port open or banner did not complete within 3000 ms. Connection cancelled; pending port cleanup remains owned.')); }, 3000);
            return Promise.resolve().then(function () { return p.open({ baudRate: baud, dataBits: 8, stopBits: 1, parity: 'none' }); }).then(function () {
              a.opening = false; a.opened = true;
              if (stale()) return cleanup(a).catch(function (err) { a.closeError = err; });
              if (!p.readable) return fail(a, error('STREAM_UNAVAILABLE', 'The port has no readable stream.'));
              var dec = new TextDecoder(), banner = '', reader = p.readable.getReader();
              a.reader = reader;
              function loop() {
                return reader.read().then(function (r) {
                  if (stale()) return;
                  if (r.done) return fail(a, error('STREAM_ENDED', 'The device ended its stream before identifying itself.'));
                  banner += dec.decode(r.value, { stream: true });
                  var id = parseIdentity(banner);
                  if (id) { settle(a, null, { mode: 'real', settings: { baudRate: baud }, device: id }); return; }
                  return loop();
                });
              }
              return loop();
            }, function (err) {
              a.opening = false;
              return fail(a, err.code ? err : error('OPEN_FAILED', err.message || String(err)));
            });
          }).catch(function (err) {
            return fail(a, err.code ? err : error('OPEN_FAILED', err.message || String(err)));
          });
        });
      },
      /* No capture over a real connection — PHYSICAL_BOUNDARY. There is deliberately no
       * writable path, no command string and no pin/power API anywhere in this transport. */
      startCapture: function () {
        return Promise.reject(Object.assign(new Error('Capturing from a physical device requires a separately authorized operator session. Real capture is NOT IMPLEMENTED in this build; SIMULATED captures are available now.'), { code: 'PHYSICAL_BOUNDARY' }));
      },
      captureDone: function () { return Promise.resolve(); },
      onData: function (cb) { dataCb = cb; },
      close: function () {
        return Promise.all(attempts.slice().map(function (a) {
          return cleanup(a).then(function () { settle(a, error('CONNECTION_SUPERSEDED', 'Connection closed.')); },
            function (err) { settle(a, Object.assign(error('CONNECTION_SUPERSEDED', 'Connection closed; port cleanup failed.'), { closeError: err })); throw err; });
        }));
      }
    };
  }

  /* ---------------- session (state machine + capture records) ----------------
   * Port label and settings live INSIDE the owning session (F8): no module-global label can
   * leak between sessions, and each capture snapshots them at capture start so a later
   * reconfigure can never rewrite an earlier capture's provenance. */
  var STATES = ['DISCONNECTED', 'CONNECTING', 'CONNECTED', 'ERROR', 'SIMULATED'];
  function createSession(opts) {
    opts = opts || {};
    var state = 'DISCONNECTED', transport = null, deviceIdentity = null, lastError = null, connectionVersion = 0;
    var portLabel = null, portSettings = null, retiredTransports = []; // late cleanup stays reachable
    var simTransport = opts.simTransport || null;    // test injection seam
    var dataCbs = [];                                 // multiplexed data listeners (UI console + collectors)
    function emitFrame(f) { dataCbs.slice().forEach(function (cb) { try { cb(f); } catch (e) { } }); }
    function subscribe(cb) { dataCbs.push(cb); return function () { var i = dataCbs.indexOf(cb); if (i >= 0) dataCbs.splice(i, 1); }; }
    function setState(s, err) { state = s; lastError = err || null; }
    return {
      state: function () { return state; },
      error: function () { return lastError; },
      identity: function () { return deviceIdentity; },
      portLabel: function () { return portLabel; },
      STATES: STATES,
      connect: function (cfg) {
        cfg = cfg || {};
        if (transport) return Promise.resolve({ ok: false, code: 'DISCONNECT_REQUIRED', message: 'Disconnect the existing transport before reconnecting.', state: state });
        var version = ++connectionVersion;
        portLabel = cfg.portLabel || (cfg.mode === 'real' ? null : 'SIMULATED');
        portSettings = (cfg.settings && typeof cfg.settings === 'object') ? Object.assign({}, cfg.settings) : {};
        setState('CONNECTING');
        var mode = cfg.mode === 'real' ? 'real' : 'simulated';
        transport = mode === 'real'
          ? createWebSerialTransport(Object.assign({}, opts.real || {}, { allowPhysical: !!cfg.allowPhysical }))
          : (simTransport || createSimulatedTransport(opts.sim || {}));
        var ownTransport = transport;
        return ownTransport.open(cfg.settings || {}).then(function (info) {
          if (version !== connectionVersion || transport !== ownTransport) return { ok: false, code: 'CONNECTION_SUPERSEDED', state: state };
          deviceIdentity = info.device || null;
          /* Route ALL transport frames through the multiplexed emitter so the UI console
           * and one-shot collectors each get every frame (a transport exposes a single
           * onData slot; subscribe() is the many-listener layer above it). */
          ownTransport.onData(emitFrame);
          setState(mode === 'real' ? 'CONNECTED' : 'SIMULATED');
          return { ok: true, mode: mode, device: deviceIdentity, state: state };
        }).catch(function (e) {
          if (version !== connectionVersion || transport !== ownTransport) return { ok: false, code: 'CONNECTION_SUPERSEDED', state: state };
          /* A cleanup error retains this transport for an explicit disconnect retry. */
          if (!e.closeError && !(ownTransport.hasPendingCleanup && ownTransport.hasPendingCleanup())) transport = null;
          deviceIdentity = null;
          var code = e.code || 'CONNECT_FAILED';
          /* A policy refusal (physical boundary, missing serial library) is not a device error:
           * nothing was attempted, so the session returns to DISCONNECTED. A device that
           * answered but failed identification is an ERROR. */
          if (code === 'PHYSICAL_BOUNDARY' || code === 'NO_SERIAL_LIBRARY') setState('DISCONNECTED', { code: code, message: e.message || String(e) });
          else setState('ERROR', { code: code, message: e.message || String(e) });
          return { ok: false, code: code, message: lastError ? lastError.message : String(e), state: state };
        });
      },
      /* One-shot capture (console streaming builds on the same records). */
      captureOnce: function (size) {
        if (!transport || !transport.isOpen())
          return Promise.resolve({ ok: false, code: 'NOT_CONNECTED', message: 'Connect (SIMULATED) first.' });
        if (transport.kind === 'real')
          return transport.startCapture().then(function () { return { ok: false }; },
            function (e) { return { ok: false, code: e.code || 'PHYSICAL_BOUNDARY', message: e.message }; });
        var frames = [], t0 = Date.now();
        /* Snapshot origin identity at capture START (F8/F4): port label, settings and device
         * belong to this capture, immutable once recording begins. */
        var snapPort = portLabel || 'SIMULATED';
        var snapSettings = Object.assign({}, portSettings);
        var snapDevice = deviceIdentity;
        var off = subscribe(function (f) { frames.push(f); });
        return transport.startCapture()
          .then(function () { return transport.captureDone(); })
          .then(function () {
            off();   // collector done; console subscriber (if any) keeps receiving
            var raw = frames.map(function (f) { return f.data; }).join('');
            var bytes = HK.toBytes(raw);
            var malformed = frames.filter(function (f) { return f.malformed; }).length;
            return { ok: true, capture: {
              id: HK.newId('cap'),
              startedAt: new Date(t0).toISOString(),
              endedAt: new Date().toISOString(),
              portLabel: snapPort,                       // per-capture snapshot, never a mutable global
              settings: snapSettings,
              byteCount: bytes.length, lineCount: frames.length,
              malformedFrames: malformed,
              bytes: bytes, bytesB64: HK.bytesToB64(bytes),
              sha256: HK.sha256Hex(bytes),
              text: raw,
              provenance: {
                mode: 'simulated', simulated: true,
                portLabel: snapPort, settings: snapSettings,
                device: snapDevice,
                note: 'Synthetic capture from the offline simulated transport. No physical device was contacted; PHYSICAL MEASUREMENT NOT PERFORMED. Every hardware result remains SIMULATED until operator physical acceptance.'
              }
            } };
          });
      },
      /* Subscribe a UI console to the multiplexed frame stream; returns an unsubscribe fn.
       * Works regardless of connection state (frames only flow while connected anyway). */
      onData: function (cb) { return subscribe(cb); },
      disconnect: function () {
        var version = ++connectionVersion, tr = transport;
        deviceIdentity = null; portLabel = null; portSettings = null;
        setState('DISCONNECTED');
        var closing = retiredTransports.slice();
        if (tr && closing.indexOf(tr) < 0) closing.push(tr);
        return Promise.all(closing.map(function (owned) {
          return owned.close().then(function () {
            if (owned.hasPendingCleanup && owned.hasPendingCleanup()) {
              if (retiredTransports.indexOf(owned) < 0) retiredTransports.push(owned);
            } else retiredTransports = retiredTransports.filter(function (x) { return x !== owned; });
            if (version === connectionVersion && transport === owned) transport = null;
          });
        })).catch(function (err) {
          if (version === connectionVersion) setState('ERROR', { code: 'CLOSE_FAILED', message: err.message || String(err) });
          throw err;
        });
      }
    };
  }
  function rawSha(text) { return HK.sha256Hex(HK.toBytes(text)); }

  var API = {
    createSimulatedTransport: createSimulatedTransport,
    createWebSerialTransport: createWebSerialTransport,
    createSession: createSession,
    probeRealTransport: probeRealTransport,
    parseIdentity: parseIdentity,
    rawSha: rawSha,
    SCRIPTS: { mini: MINI_CAPTURE, full: FULL_CAPTURE },
    BANNER: BP5_BANNER
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationRELabBusPirate = API;
})(typeof window !== 'undefined' ? window : globalThis);
