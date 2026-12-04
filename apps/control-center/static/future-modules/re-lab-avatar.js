/* AI NATION RE LAB R0.5 — Scrappy the Cyber-Badger: Living Avatar.
 *
 * In-case presentation projects authoritative R2 host state only. Transcript records do not
 * establish a newly completed operation or active response presentation. They never trigger
 * SUCCESS or SPEAKING, even if an unfamiliar terminal appears after asking becomes false.
 * No seen-ID, timestamp, visit or pending-transition freshness inference is used.
 *
 * Pre-case completion remains operation-bound: capture onAskStart()'s handle and settle it
 * from that operation's own callback. Bare onAskSettled() always refuses. The host owns
 * requests, case-visit adoption and execution authority; the avatar only presents state.
 *
 * Existing image lifetime/generation guards, artwork policy, pause/idle/reduced-motion,
 * accessibility and terminal destruction are unchanged. See docs/SCRAPPY-LIVING-AVATAR-R0.5.md.
 */
(function (root) {
  'use strict';

  /* ----------------------------- utilities ----------------------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function str(x) { return String(x == null ? '' : x); }
  function own(o, k) { return isObj(o) && Object.prototype.hasOwnProperty.call(o, k); }

  /* ----------------------------- state model ----------------------------- */
  var STATES = ['normal', 'thinking', 'speaking', 'confused', 'success', 'playful'];
  var ACTIVE = { thinking: true, speaking: true, confused: true };
  var SUCCESS_SETTLE_MS = 1400;

  var STATE_WORD = {
    normal: 'Ready', thinking: 'Thinking…', speaking: 'Explaining',
    confused: 'Stuck on something', success: 'Complete', playful: 'Having fun'
  };
  function labelFor(state, meta) {
    if (state === 'confused' && meta && meta.outcome === 'unknown') return 'Outcome uncertain';
    return STATE_WORD[state] || STATE_WORD.normal;
  }

  var ART_KEY = {
    normal: 'normal', thinking: 'thinking', speaking: 'normal',
    confused: 'debugging', success: 'success', playful: 'playful'
  };
  var ALLOWED_FILES = Object.freeze({
    normal: 'scrappy-normal.png', thinking: 'scrappy-thinking.png',
    debugging: 'scrappy-debugging.png', success: 'scrappy-success.png',
    playful: 'scrappy-playful.png', speaking: 'scrappy-speaking.png'
  });
  var BUNDLED_ASSET_BASE = 'scrappy-assets/';
  /* null-prototype own-property allowlist of permitted basenames (B4: no inherited props). */
  var ALLOWED_BASENAMES = (function () { var m = Object.create(null); for (var k in ALLOWED_FILES) m[ALLOWED_FILES[k]] = true; return m; })();

  function normState(s) { return STATES.indexOf(s) >= 0 ? s : 'normal'; }

  /* R0.3 C1: explicit refusal reason for ambiguous/uncorrelated legacy settlement. */
  var OPERATION_ID_REQUIRED = 'OPERATION_ID_REQUIRED';

  /* Retained exported syntax helper for compatibility. A valid ID proves no freshness or
   * ownership; the in-case adapter does not use it to authorize any reaction. */
  function validEventId(id) {
    if (typeof id === 'string') return id.trim().length > 0;
    if (typeof id === 'number') return isFinite(id);
    return false;
  }

  /* ----------------------------- outcome classification (B2) ----------------------------- */
  /* Only codes that denote a definite backend verdict are confirmed failures. INVALID_RESPONSE is
   * NOT here: with transport:true it is "no verdict". Everything unlisted is UNKNOWN. */
  var CONFIRMED_FAILURE = Object.create(null);
  ['FAILED', 'INTERRUPTED', 'EMPTY_ANSWER', 'INVALID_REQUEST', 'REQUEST_TOO_LARGE', 'JSON_REQUIRED', 'ACTION_REFUSED'].forEach(function (c) { CONFIRMED_FAILURE[c] = true; });
  function classifyOutcome(code) {
    code = str(code).toUpperCase();
    if (!code) return 'unknown';
    if (CONFIRMED_FAILURE[code]) return 'failure';
    var m = code.match(/^HTTP_(\d{3})$/);
    if (m) { var n = +m[1]; return (n >= 400 && n < 500) ? 'failure' : 'unknown'; }
    return 'unknown';
  }
  function extractCode(s) { var m = str(s).match(/^\s*\[([A-Z0-9_]+)\]/); return m ? m[1] : ''; }
  /* Structured R2 result wins over the code string. transport:true or confirmed:false => UNKNOWN
   * (no backend verdict); confirmed:true trusts the code; otherwise only a definite-failure code
   * is a failure. A bare error string falls back to code classification. */
  function outcomeFrom(info) {
    if (isObj(info)) {
      if (info.transport === true) return 'unknown';
      if (info.confirmed === false) return 'unknown';
      if (info.confirmed === true) return classifyOutcome(info.code);
      if (info.code != null) { return classifyOutcome(info.code) === 'failure' ? 'failure' : 'unknown'; }
    }
    if (typeof info === 'string') return classifyOutcome(extractCode(info));
    return 'unknown';
  }

  /* ----------------------------- artwork URL policy (B4) ----------------------------- */
  /* A string source may ONLY be a bundled, allowlisted identifier: the bare allowlisted filename,
   * or BUNDLED_ASSET_BASE + that filename. No whitespace, no '%', no scheme/':'/'\'/'//'/'..'/
   * leading '/', and the basename must be an OWN property of the allowlist. Rejected before any
   * image element is created. Operator images never arrive as strings (File seam only). */
  function isSafeRelativeAsset(u) {
    if (typeof u !== 'string' || !u) return false;
    if (/\s/.test(u)) return false;                    // any whitespace (incl. leading space)
    if (u.indexOf('%') >= 0) return false;             // any percent-encoding
    if (/[^A-Za-z0-9_./-]/.test(u)) return false;      // excludes ':' '\\' and other oddities
    if (u.indexOf('..') >= 0) return false;
    if (u.indexOf('//') >= 0) return false;
    if (u.charAt(0) === '/') return false;
    var base = u.substring(u.lastIndexOf('/') + 1);
    if (!ALLOWED_BASENAMES[base]) return false;        // null-proto: 'constructor'/'toString' reject
    return u === base || u === BUNDLED_ASSET_BASE + base;
  }

  function resolveAssetUrl(state, config, trusted) {
    state = normState(state); config = config || {};
    var artKey = ART_KEY[state];
    if (isObj(trusted)) {
      if (own(trusted, state) && typeof trusted[state] === 'string' && trusted[state]) return trusted[state];
      if (own(trusted, artKey) && typeof trusted[artKey] === 'string' && trusted[artKey]) return trusted[artKey];
    }
    var map = config.assetMap;
    if (isObj(map)) {
      if (own(map, state) && isSafeRelativeAsset(map[state])) return map[state];
      if (own(map, artKey) && isSafeRelativeAsset(map[artKey])) return map[artKey];
    }
    var g = root.__SCRAPPY_ART;
    if (isObj(g) && own(g, artKey) && isSafeRelativeAsset(g[artKey])) return g[artKey];
    if (config.useBundledOverlay && own(ALLOWED_FILES, artKey)) return BUNDLED_ASSET_BASE + ALLOWED_FILES[artKey];
    return null;
  }

  /* ----------------------------- committed fallbacks ----------------------------- */
  var GLOW = { normal: '#4fd0c0', thinking: '#6fb2d8', speaking: '#6fb2d8', confused: '#e2a547', success: '#8fbf9f', playful: '#b39ddb' };
  function eyes(s) {
    if (s === 'success') return '<path d="M23 30 q3 -4 6 0" fill="none" stroke="#141517" stroke-width="2.2" stroke-linecap="round"/><path d="M35 30 q3 -4 6 0" fill="none" stroke="#141517" stroke-width="2.2" stroke-linecap="round"/>';
    if (s === 'playful') return '<path d="M23 29 q3 -3 6 0" fill="none" stroke="#141517" stroke-width="2.2" stroke-linecap="round"/><circle cx="38" cy="30" r="2.6" fill="#141517"/>';
    if (s === 'thinking') return '<circle cx="26" cy="29" r="2.5" fill="#141517"/><circle cx="38" cy="30" r="2.5" fill="#141517"/><circle cx="27.1" cy="28" r=".8" fill="#fff"/>';
    if (s === 'speaking') return '<circle cx="26" cy="30" r="2.6" fill="#141517"/><circle cx="38" cy="30" r="2.6" fill="#141517"/><circle cx="27.1" cy="29" r=".8" fill="#fff"/><circle cx="39.1" cy="29" r=".8" fill="#fff"/>';
    if (s === 'confused') return '<circle cx="26" cy="31" r="2.4" fill="#141517"/><circle cx="38" cy="31" r="2.4" fill="#141517"/>';
    return '<circle cx="26" cy="30" r="2.7" fill="#141517"/><circle cx="38" cy="30" r="2.7" fill="#141517"/><circle cx="27.1" cy="29" r=".8" fill="#fff"/><circle cx="39.1" cy="29" r=".8" fill="#fff"/>';
  }
  function brows(s) {
    if (s === 'confused') return '<path d="M22 24 l7 2 M42 24 l-7 2" stroke="#1b1c1e" stroke-width="2" stroke-linecap="round"/>';
    if (s === 'thinking') return '<path d="M22 24 l7 -1" stroke="#1b1c1e" stroke-width="2" stroke-linecap="round"/>';
    return '';
  }
  function mouth(s) {
    if (s === 'success') return '<path d="M26 39 q6 6 12 0" fill="#141517"/>';
    if (s === 'confused') return '<path d="M27 41 q5 -2 10 0" fill="none" stroke="#141517" stroke-width="2" stroke-linecap="round"/>';
    if (s === 'playful') return '<path d="M27 39 q5 4 10 0" fill="none" stroke="#141517" stroke-width="2"/><path d="M31 41 q2 3 4 0 z" fill="#e0645a"/>';
    if (s === 'speaking') return '<path d="M28 39 q4 5 8 0 q-4 2 -8 0 z" fill="#141517"/>';
    if (s === 'thinking') return '<path d="M29 41 h6" stroke="#141517" stroke-width="2" stroke-linecap="round"/>';
    return '<path d="M28 40 q4 3 8 0" fill="none" stroke="#141517" stroke-width="2" stroke-linecap="round"/>';
  }
  function fallbackSVG(state, size, label) {
    if (root.AINationFieldStation) return root.AINationFieldStation.portrait(normState(state), size, label);
    state = normState(state); size = size || 48;
    var g = GLOW[state] || GLOW.normal;
    return '' +
      '<svg class="rsa-svg" width="' + size + '" height="' + size + '" viewBox="0 0 64 64" role="img" aria-label="Scrappy the Cyber-Badger, ' + esc(label || STATE_WORD[state]) + '" focusable="false">' +
        '<circle cx="32" cy="34" r="22" fill="' + g + '" opacity=".12"/>' +
        '<path d="M16 16 l6 10 -11 2 z" fill="#2b2d31"/><path d="M48 16 l-6 10 11 2 z" fill="#2b2d31"/>' +
        '<path d="M14 34 q0 -18 18 -18 q18 0 18 18 q0 16 -18 16 q-18 0 -18 -16 z" fill="#2b2d31"/>' +
        '<path d="M26 18 q6 -3 12 0 l-3 24 q-3 3 -6 0 z" fill="#e7e4dc"/>' +
        '<path d="M27 40 q5 5 10 0 l-2 6 q-3 3 -6 0 z" fill="#b7b4ac"/>' +
        brows(state) + eyes(state) +
        '<path d="M30 37 h4 l-2 3 z" fill="#141517"/>' + mouth(state) +
        '<path d="M18 49 q14 8 28 0" fill="none" stroke="' + g + '" stroke-width="2.4" stroke-linecap="round" opacity=".85"/>' +
        '<circle cx="32" cy="52" r="1.8" fill="' + g + '"/>' +
      '</svg>';
  }
  var GLYPH = '⽌';

  function portraitInner(state, config, trusted, label) {
    state = normState(state); config = config || {};
    var size = config.size || 52;
    var fallbackKind = config.fallbackKind === 'glyph' ? 'glyph' : 'svg';
    var fb = fallbackKind === 'glyph'
      ? '<span class="rsa-glyph" aria-hidden="true">' + GLYPH + '</span>'
      : fallbackSVG(state, size, label);
    var url = resolveAssetUrl(state, config, trusted);
    if (!url) return fb;
    /* R0.4 D3: NO inline error handler in the markup. The error callback is attached by the
     * controller after innerHTML (bindImageHandler) so it can check component lifetime AND
     * image generation/ownership before touching any class — a late or cached error after
     * destroy(), or from a replaced old image, can never mutate presentation. */
    return '<img class="rsa-img" width="' + size + '" height="' + size + '" ' +
      'alt="Scrappy the Cyber-Badger, ' + esc(label || STATE_WORD[state]) + '" src="' + esc(url) + '">' +
      '<span class="rsa-fb" aria-hidden="true">' + fb + '</span>';
  }

  /* ----------------------------- controller ----------------------------- */
  function createController(host, opts) {
    if (!host) throw new Error('createController needs a host element');
    opts = opts || {};
    var doc = host.ownerDocument || (typeof document !== 'undefined' ? document : null);
    var config = {
      size: opts.size || 52,
      fallbackKind: opts.fallbackKind === 'glyph' ? 'glyph' : 'svg',
      assetMap: opts.assetMap, useBundledOverlay: !!opts.useBundledOverlay
    };
    var idleEnabled = opts.idle !== false;
    var idleMin = Math.max(2000, opts.idleMinMs || 9000);
    var idleMax = Math.max(idleMin + 1000, opts.idleMaxMs || 20000);

    var state = 'normal', meta = {};
    var epoch = 0;                 /* bumped by begin()/invalidate()/destroy() — supersedes handles */
    var destroyed = false, paused = false;
    var idleTimer = null, settleTimer = null;
    var imgGen = 0;                /* R0.4 D3: image generation — replaced/destroyed images' callbacks go stale */
    var trusted = Object.create(null);
    var box = doc ? doc.createElement('div') : null;

    function reducedMotion() {
      if (typeof opts.reducedMotion === 'boolean') return opts.reducedMotion;
      try { return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
    }
    function hidden() { try { return !!(doc && doc.hidden); } catch (e) { return false; } }
    function cosmeticsBlocked() { return destroyed || paused || reducedMotion() || hidden(); }

    function paint() {
      if (!box) return;
      if (destroyed) return;   /* R0.3 C3: destruction is terminal — never touch presentation again */
      var label = labelFor(state, meta);
      box.setAttribute('data-state', state);
      if (state === 'confused') box.setAttribute('data-outcome', meta && meta.outcome === 'unknown' ? 'unknown' : 'failure');
      else box.removeAttribute('data-outcome');
      box.className = 'rsa-box rsa-' + state + (reducedMotion() ? ' rsa-rm' : '') + (paused ? ' rsa-paused' : '');
      box.setAttribute('role', 'img');
      box.setAttribute('aria-label', 'Scrappy the Cyber-Badger — ' + label);
      box.innerHTML = portraitInner(state, config, trusted, label);
      imgGen += 1;
      bindImageHandler();
    }

    /* R0.4 D3: attach the portrait image error callback AFTER innerHTML, bound to this
     * controller's lifetime and to the exact image generation. A late error after destroy(),
     * an error from an older replaced image, or a directly-invoked cached handler all check
     * `destroyed` and `img.__rsaGen !== imgGen` BEFORE changing any class — zero DOM changes
     * from stale image events, including on detached DOM. */
    function bindImageHandler() {
      if (!box || destroyed) return;
      var img = null;
      try {
        var kids = box.children;
        for (var i = 0; i < kids.length; i++) {
          var c = kids[i];
          if (c && c.tagName === 'IMG') { img = c; break; }
        }
      } catch (e) { img = null; }
      if (!img) return;
      img.__rsaGen = imgGen;
      img.__rsaFbDone = false;
      img.onerror = function () {
        if (destroyed) return;
        if (img.__rsaGen !== imgGen) return;         /* an older, replaced image generation */
        if (img.__rsaFbDone) return;
        img.__rsaFbDone = true;
        try {
          if (img.classList) img.classList.add('rsa-broken');
          else img.className = (img.className ? img.className + ' ' : '') + 'rsa-broken';
          var fb = img.nextElementSibling;
          if (fb) {
            if (fb.classList) fb.classList.add('rsa-show');
            else fb.className = (fb.className ? fb.className + ' ' : '') + 'rsa-show';
          }
        } catch (e) {}
      };
      /* A source that failed synchronously before binding still surfaces its fallback. */
      try { if (img.complete && img.naturalWidth === 0 && img.onerror) img.onerror(); } catch (e) {}
    }
    function neutralizeImages(node) {
      var kids = node && node.children;
      if (!kids) return;
      for (var i = 0; i < kids.length; i++) {
        var c = kids[i];
        if (!c) continue;
        try { if (c.tagName === 'IMG') c.onerror = null; } catch (e) {}
        neutralizeImages(c);
      }
    }

    function clearIdle() { if (idleTimer != null) { try { clearTimeout(idleTimer); } catch (e) {} idleTimer = null; } }
    function clearSettle() { if (settleTimer != null) { try { clearTimeout(settleTimer); } catch (e) {} settleTimer = null; } }

    var seed = 0x2f4c;
    function pseudo() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed % 1000) / 1000; }

    function scheduleIdle() {
      clearIdle();
      if (!idleEnabled || cosmeticsBlocked()) return;
      if (ACTIVE[state] || state === 'success') return;
      var capEpoch = epoch;
      var span = idleMin + Math.floor((idleMax - idleMin) * pseudo());
      idleTimer = setTimeout(function () {
        idleTimer = null;
        if (capEpoch !== epoch || cosmeticsBlocked()) return;
        if (ACTIVE[state] || state === 'success') return;
        applyState('playful', { source: 'idle' }, epoch);
        settleTimer = setTimeout(function () {
          settleTimer = null;
          if (destroyed || capEpoch !== epoch) return;
          if (state === 'playful') applyState('normal', { source: 'idle-end' }, epoch);
          scheduleIdle();
        }, 1600);
      }, span);
    }

    function applyState(next, m, forEpoch) {
      if (destroyed) return false;
      if (forEpoch !== epoch) return false;
      next = normState(next);
      if (next === state && (next === 'success' || next === 'playful')) return true; /* no replay */
      state = next; meta = m || {};
      clearSettle();
      paint();
      if (typeof opts.onState === 'function') { try { opts.onState(state, meta); } catch (e) {} }
      if (next === 'success' && !reducedMotion() && !paused && !hidden()) {
        settleTimer = setTimeout(function () {
          settleTimer = null;
          if (!destroyed && state === 'success') applyState('normal', { source: 'success-settle' }, epoch);
        }, SUCCESS_SETTLE_MS);
      } else if (ACTIVE[next]) {
        clearIdle();
      } else if (next === 'normal' || next === 'playful') {
        scheduleIdle();
      }
      return true;
    }

    function requestState(next, info, forEpoch) {
      info = info || {};
      next = normState(next);
      if (forEpoch !== epoch || destroyed) return false;
      if (next === 'thinking' && info.pending !== true) return false;
      if (next === 'speaking' && info.hasContent !== true) return false;
      if (next === 'playful' && ACTIVE[state]) return false;
      if (next === 'success' && info.confirmed !== true) {
        return applyState('confused', { outcome: 'unknown', reason: 'success-without-confirmation' }, forEpoch);
      }
      if (next === 'confused') {
        var outcome = info.outcome === 'failure' ? 'failure' : (info.outcome === 'unknown' ? 'unknown' : outcomeFrom(info));
        return applyState('confused', { outcome: outcome, code: info.code }, forEpoch);
      }
      return applyState(next, info, forEpoch);
    }

    function setState(next, info) { return requestState(next, info, epoch); }

    /* begin() advances the epoch so a new operation supersedes the prior handle even without an
     * explicit invalidate(); the handle captures its epoch and can act only while current.
     * R0.3 C3: after destroy() the handle is inert (no state changes, no scheduling). */
    var INERT_HANDLE = Object.freeze({
      setState: function () { return false; },
      isCurrent: function () { return false; },
      epoch: function () { return -1; }
    });
    function begin() {
      if (destroyed) return INERT_HANDLE;
      epoch += 1;
      var myEpoch = epoch;
      return Object.freeze({
        setState: function (next, info) { return requestState(next, info, myEpoch); },
        isCurrent: function () { return myEpoch === epoch && !destroyed; },
        epoch: function () { return myEpoch; }
      });
    }

    function invalidate() {
      if (destroyed) return epoch;   /* R0.3 C3: inert after destroy — no state, paint, emit, timers */
      epoch += 1;
      clearSettle();
      state = 'normal'; meta = { source: 'invalidate' };
      paint();
      if (typeof opts.onState === 'function') { try { opts.onState(state, meta); } catch (e) {} }
      scheduleIdle();
      return epoch;
    }

    /* B5: pause fully suspends cosmetics — cancel idle AND the settle callback, and drop an
     * in-progress PLAYFUL to a static state so its animation stops. No backend cancellation.
     * R0.3 C3: inert after destroy(). */
    function pause() {
      if (destroyed) return;
      paused = true;
      clearIdle(); clearSettle();
      if (state === 'playful') { state = 'normal'; meta = { source: 'pause' }; }
      paint();
    }
    function resume() {
      if (destroyed) return;
      paused = false;
      paint();
      if (!ACTIVE[state] && state !== 'success') scheduleIdle();
    }

    function revoke(artKey) {
      if (trusted[artKey]) { try { root.URL && root.URL.revokeObjectURL && root.URL.revokeObjectURL(trusted[artKey]); } catch (e) {} delete trusted[artKey]; }
    }
    function setPortraitFile(stateKey, file) {
      if (destroyed) return { ok: false, error: 'controller destroyed' };   /* B4: refuse BEFORE createObjectURL */
      var artKey = ART_KEY[normState(stateKey)] || 'normal';
      var isBlob = (typeof Blob !== 'undefined' && file instanceof Blob) ||
                   (file && typeof file === 'object' && typeof file.type === 'string' && typeof file.size === 'number');
      if (!isBlob || !/^image\//.test(str(file.type))) return { ok: false, error: 'an image file is required' };
      var url;
      try { url = root.URL && root.URL.createObjectURL ? root.URL.createObjectURL(file) : null; } catch (e) { url = null; }
      if (!url) return { ok: false, error: 'object URL unsupported' };
      revoke(artKey);
      trusted[artKey] = url;
      paint();
      return { ok: true };
    }
    function clearPortraits() { if (destroyed) return; Object.keys(trusted).forEach(revoke); paint(); }

    function destroy() {
      if (destroyed) return;   /* R0.3 C3: repeated destroy() is a safe no-op */
      destroyed = true;
      epoch += 1;
      /* R0.4 D3: mark destroyed FIRST, invalidate pending image generations, and detach the
       * image error handlers BEFORE the remaining cleanup — a late or cached image callback
       * can never modify DOM after this point. */
      imgGen += 1;
      try { neutralizeImages(box); } catch (e) {}
      clearIdle(); clearSettle();
      Object.keys(trusted).forEach(revoke);
      try { if (visHandler && doc && doc.removeEventListener) doc.removeEventListener('visibilitychange', visHandler); } catch (e) {}
      try { if (mql && mqlHandler) { if (mql.removeEventListener) mql.removeEventListener('change', mqlHandler); else if (mql.removeListener) mql.removeListener(mqlHandler); } } catch (e) {}
      if (box && box.parentNode) box.parentNode.removeChild(box);
    }

    var visHandler = function () {
      if (destroyed) return;
      if (hidden()) clearIdle();
      else if (!paused && !ACTIVE[state] && state !== 'success') scheduleIdle();
    };
    var mql = null, mqlHandler = null;
    try {
      if (root.matchMedia) {
        mql = root.matchMedia('(prefers-reduced-motion: reduce)');
        mqlHandler = function () {
          if (destroyed) return;
          paint();
          if (reducedMotion()) clearIdle();
          else if (!paused && !ACTIVE[state] && state !== 'success') scheduleIdle();
        };
        if (mql.addEventListener) mql.addEventListener('change', mqlHandler);
        else if (mql.addListener) mql.addListener(mqlHandler);
      }
    } catch (e) {}

    if (box) {
      host.appendChild(box);
      paint();
      try { if (doc && doc.addEventListener) doc.addEventListener('visibilitychange', visHandler); } catch (e) {}
      scheduleIdle();
    }

    var ctl = {
      el: box,
      setState: setState, begin: begin, invalidate: invalidate,
      pause: pause, resume: resume,
      getState: function () { return state; }, getMeta: function () { return meta; },
      currentGeneration: function () { return epoch; },
      setPortraitFile: setPortraitFile, clearPortraits: clearPortraits,
      destroy: destroy, repaint: paint,
      setConfig: function (patch) { if (destroyed) return; if (isObj(patch)) { for (var k in patch) if (own(patch, k)) config[k] = patch[k]; paint(); } },
      /* Internal lifetime guard used by applyInCase. */
      _isDestroyed: function () { return destroyed; }
    };
    return ctl;
  }

  /* ----------------------------- adapters ----------------------------- */
  function deriveInCaseState(st) {
    st = st || {};
    if (st.asking) return { state: 'thinking', info: { pending: true } };
    var errInfo = st.composerErrorInfo || st.actionErrorInfo ||
      (st.targetsState && st.targetsState.status === 'error' && st.targetsState.error) || null;
    var errStr = st.composerError || st.actionError || null;
    if (errInfo || errStr) {
      var outcome = errInfo ? outcomeFrom(errInfo) : classifyOutcome(extractCode(errStr));
      return { state: 'confused', info: { outcome: outcome, code: (errInfo && errInfo.code) || extractCode(errStr) } };
    }
    /* R2 conversation is durable history, not a live completion/presentation signal. */
    var packet = (st.context && st.context.packet) || {};
    if (str(packet.state).toUpperCase() === 'DEGRADED') return { state: 'confused', info: { outcome: 'unknown', code: 'RESIDENCY_DEGRADED' } };
    if (st.hw && st.hw.scrappyPlayful) return { state: 'playful', info: {} };
    return { state: 'normal', info: {} };
  }

  /* R0.5: asking=false always clears obsolete THINKING. No snapshot can authorize a
   * SUCCESS/SPEAKING reaction. The host's existing case-visit guards own stale-response
   * rejection; callers project the current adopted state, not an old callback's snapshot. */
  function applyInCase(controller, st) {
    var d = deriveInCaseState(st);
    if (controller._isDestroyed()) return d;
    controller.setState(d.state, d.info);
    return d;
  }

  /* PRE-CASE hooks (B1 + R0.3 C1 + R0.4 D1). Each onAskStart() begins an operation (advancing
   * the epoch, superseding the prior one) and returns an operation-scoped settler — the ONLY
   * settlement mechanism: capture the returned handle when THAT operation begins and call
   * op.settle(result) from its own completion callback. The handle identifies the operation
   * through its captured closure (immutable ownership); settlement never depends on which
   * operation is oldest, newest or most recently displayed.
   *
   * D1: the legacy onAskSettled(result) UNCONDITIONALLY refuses. R0.3's "exactly one
   * outstanding operation" fallback was proven unsafe: after A settles and B starts, a bare
   * duplicate of A's result settles B. Ownership can never be inferred from queue length,
   * operation count, jobId similarity or payload text. onAskSettled therefore returns false
   * with zero presentation change in EVERY case; the refusal reason is the exported constant
   * OPERATION_ID_REQUIRED. INTENTIONAL, DOCUMENTED COMPATIBILITY BREAK: the component is not
   * integrated into LIVE and no unsafe shortcut is retained. */
  function preCaseHooks(controller) {
    var INERT_OP = Object.freeze({ settle: function () { return false; }, isCurrent: function () { return false; } });
    function startOp() {
      if (controller._isDestroyed()) return INERT_OP;
      var session = controller.begin();
      var op = { session: session, settled: false };
      session.setState('thinking', { pending: true });
      return op;
    }
    function settleOp(op, result) {
      if (!op || op.settled) return false;      /* idempotent */
      op.settled = true;
      if (!op.session.isCurrent()) return false; /* superseded operation cannot update a newer one */
      if (result && result.ok) {
        op.session.setState('speaking', { hasContent: true });
        return op.session.setState('success', { confirmed: true });
      }
      var outcome = outcomeFrom(result);
      return op.session.setState('confused', { outcome: outcome, code: result && result.code });
    }
    return {
      OPERATION_ID_REQUIRED: OPERATION_ID_REQUIRED,
      onOpen: function () {
        if (controller._isDestroyed()) return;
        var s = controller.getState();
        if (!ACTIVE[s] && s !== 'success') controller.setState('normal', {});
      },
      onAskStart: function () {
        var op = startOp();
        if (op === INERT_OP) return INERT_OP;
        return Object.freeze({
          settle: function (result) { return settleOp(op, result); },
          isCurrent: function () { return op.session.isCurrent() && !op.settled; }
        });
      },
      /* D1: uncorrelated settlement is always refused — no exceptions (not for one active
       * operation, one pending operation, oldest, newest, matching-looking text or an absent
       * job ID). */
      onAskSettled: function () { return false; },
      onInvalidate: function () { controller.invalidate(); }  /* keeps ops queued-but-superseded */
    };
  }

  var API = {
    STATES: STATES, STATE_WORD: STATE_WORD, ART_KEY: ART_KEY, ALLOWED_FILES: ALLOWED_FILES,
    BUNDLED_ASSET_BASE: BUNDLED_ASSET_BASE, OPERATION_ID_REQUIRED: OPERATION_ID_REQUIRED,
    isSafeRelativeAsset: isSafeRelativeAsset, resolveAssetUrl: resolveAssetUrl, validEventId: validEventId,
    classifyOutcome: classifyOutcome, outcomeFrom: outcomeFrom, labelFor: labelFor,
    fallbackSVG: fallbackSVG, portraitInner: portraitInner,
    createController: createController,
    deriveInCaseState: deriveInCaseState, applyInCase: applyInCase, preCaseHooks: preCaseHooks,
    GLYPH: GLYPH
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationRELabAvatar = API;
})(typeof window !== 'undefined' ? window : globalThis);
