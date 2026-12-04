/* AI NATION RE LAB — Instruments R1 · Cleanroom analysis engine (pure, offline, read-only).
 *
 * Shared by the Cleanroom workspace, the Instruments capture review and the Node test suite.
 * Everything here is CONTROLLED READ-ONLY PARSING: no execution, no subprocess, no network,
 * no eval, no dynamic import. Inputs are Uint8Array copies; originals are never mutated.
 *
 * Truth discipline: every derived result carries its derivation (hash/bytes = OBSERVED from
 * the file; type sniff = INFERRED; nothing here is ever marked verified). */
(function (root) {
  'use strict';

  /* ---------------- SHA-256 (pure JS, synchronous; same code in browser and Node tests) -------- */
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
  function sha256Hex(input) {
    var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    var bitLenHi = Math.floor(bytes.length / 0x20000000);
    var bitLenLo = (bytes.length << 3) >>> 0;
    var withLen = bytes.length + 1 + ((55 - (bytes.length % 64) + 64) % 64) + 8;
    var buf = new Uint8Array(withLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    for (var i = withLen - 8; i < withLen - 4; i++) buf[i] = 0;
    new DataView(buf.buffer).setUint32(withLen - 8, bitLenHi);
    new DataView(buf.buffer).setUint32(withLen - 4, bitLenLo);
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Int32Array(64);
    for (var off = 0; off < withLen; off += 64) {
      var dv = new DataView(buf.buffer, off, 64);
      for (var t = 0; t < 16; t++) w[t] = dv.getUint32(t * 4);
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (hh + S1 + ch + K[t] + w[t]) | 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    var out = '';
    for (i = 0; i < 8; i++) out += ('00000000' + (h[i] >>> 0).toString(16)).slice(-8);
    return out;
  }

  /* ---------------- byte views ---------------- */
  /* Operator-supplied TEXT is UTF-8 encoded (F7): displayed hashes and byte counts must describe
   * the operator's actual paste, not a UTF-16-truncated variant. True binary inputs (Uint8Array /
   * ArrayBuffer / views) stay on a byte-preserving path and are never re-encoded. */
  var textEncoder = (typeof TextEncoder !== 'undefined') ? new TextEncoder() : null;
  function toBytes(x) {
    if (x instanceof Uint8Array) return new Uint8Array(x); // copy: originals are never mutated
    if (typeof x === 'string') {
      if (textEncoder) return textEncoder.encode(x);
      /* Fallback (legacy engines): manual UTF-8 encoding, not truncation. */
      var s = x, out = [];
      for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        if (c < 0x80) out.push(c);
        else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f)); }
        else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
          var c2 = s.charCodeAt(++i);
          var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
          out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        }
        else if (c >= 0xd800 && c <= 0xdfff) { out.push(0xef, 0xbf, 0xbd); } // lone surrogate → U+FFFD
        else { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)); }
      }
      return new Uint8Array(out);
    }
    if (x && x.buffer) return new Uint8Array(x.buffer.slice(0));
    throw new Error('unsupported byte input');
  }
  /* Bounded UTF-8 decoding for text excerpts (display/asks). Never masks bytes: binary stays binary. */
  function bytesToText(bytes, maxBytes) {
    bytes = toBytes(bytes);
    if (typeof TextDecoder === 'undefined') {
      var s = '';
      for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return s;
    }
    var cut = typeof maxBytes === 'number' ? bytes.subarray(0, maxBytes) : bytes;
    try { return new TextDecoder('utf-8', { fatal: false }).decode(cut); }
    catch (e) { return ''; }
  }
  function hexLine(bytes, start, width) {
    var parts = [];
    for (var i = 0; i < width; i++) {
      var idx = start + i;
      parts.push(idx < bytes.length ? ('0' + bytes[idx].toString(16)).slice(-2) : '  ');
    }
    return parts.join(' ');
  }
  function asciiLine(bytes, start, width) {
    var s = '';
    for (var i = 0; i < width; i++) {
      var idx = start + i;
      if (idx >= bytes.length) break;
      var b = bytes[idx];
      s += (b >= 0x20 && b <= 0x7e) ? String.fromCharCode(b) : '.';
    }
    return s;
  }
  /* Hex preview with byte offsets. Bounded: previews never dump whole large files into the DOM. */
  function hexDump(bytes, opts) {
    opts = opts || {};
    var width = opts.width || 16;
    var maxLines = opts.maxLines || 64;               // 1 KiB default preview
    var start = opts.offset || 0;
    bytes = toBytes(bytes);
    var lines = [];
    var totalLines = Math.ceil(bytes.length / width);
    var n = Math.min(totalLines - Math.floor(start / width), maxLines);
    for (var i = 0; i < n; i++) {
      var off = start + i * width;
      lines.push({ offset: off, hex: hexLine(bytes, off, width), ascii: asciiLine(bytes, off, width) });
    }
    return { lines: lines, width: width, totalBytes: bytes.length, returnedBytes: Math.min(bytes.length - start, n * width), truncated: (start + n * width) < bytes.length };
  }
  /* Printable strings preview (ASCII; bounded count). */
  function extractStrings(bytes, opts) {
    opts = opts || {};
    var min = opts.min || 4, max = opts.max || 120, limit = opts.limit || 200;
    bytes = toBytes(bytes);
    var out = [], cur = [], curStart = 0;
    function flush(endIdx) {
      if (cur.length >= min) {
        var text = cur.join('');
        out.push({ offset: curStart, text: text.length > max ? text.slice(0, max) + '…' : text });
      }
      cur = [];
    }
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      if (b >= 0x20 && b <= 0x7e) { if (!cur.length) curStart = i; cur.push(String.fromCharCode(b)); }
      else flush(i);
      if (out.length >= limit) break;
    }
    flush(bytes.length);
    return out.slice(0, limit);
  }
  var MAGIC = [
    { name: 'PNG image', mime: 'image/png', test: function (b) { return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47; } },
    { name: 'JPEG image', mime: 'image/jpeg', test: function (b) { return b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff; } },
    { name: 'ELF executable', mime: 'application/x-elf', test: function (b) { return b.length > 4 && b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46; } },
    { name: 'gzip data', mime: 'application/gzip', test: function (b) { return b.length > 2 && b[0] === 0x1f && b[1] === 0x8b; } },
    { name: 'ZIP archive', mime: 'application/zip', test: function (b) { return b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4; } },
    { name: 'BMP image', mime: 'image/bmp', test: function (b) { return b.length > 2 && b[0] === 0x42 && b[1] === 0x4d; } },
    { name: 'PDF document', mime: 'application/pdf', test: function (b) { return b.length > 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46; } }
  ];
  /* File type + basic metadata. Magic hits are 'magic'; text detection is INFERRED; everything
   * unknown stays UNKNOWN — the tool never guesses a firmware format it cannot support. */
  function sniffType(bytes, name) {
    bytes = toBytes(bytes);
    for (var i = 0; i < MAGIC.length; i++) {
      if (MAGIC[i].test(bytes)) return { format: MAGIC[i].name, mime: MAGIC[i].mime, basis: 'magic' };
    }
    if (!bytes.length) return { format: 'empty file', mime: null, basis: 'magic' };
    var sample = Math.min(bytes.length, 4096), printable = 0;
    for (i = 0; i < sample; i++) { var b = bytes[i]; if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) printable++; }
    if (printable / sample > 0.92) return { format: 'plain text', mime: 'text/plain', basis: 'inferred-printable' };
    if (printable / sample > 0.60) return { format: 'mostly-text (mixed)', mime: null, basis: 'inferred-printable' };
    return { format: 'unknown binary', mime: null, basis: 'unknown' };
  }
  /* Exact byte comparison. Reports first difference, total differing bytes and bounded ranges.
   * Length-only divergence (one input a prefix of the other, including empty-vs-nonempty) is a
   * FIRST-CLASS result: firstDiffOffset stays null (no byte in the common region differs) and
   * divergenceOffset names the first offset where the inputs no longer overlap — never call
   * toString() on firstDiffOffset without checking for null. */
  function compareBytes(a, b, opts) {
    opts = opts || {};
    var maxRanges = opts.maxRanges || 64;
    a = toBytes(a); b = toBytes(b);
    var len = Math.min(a.length, b.length);
    var firstDiff = null, diffCount = 0, ranges = [], rangeStart = null;
    for (var i = 0; i < len; i++) {
      if (a[i] !== b[i]) {
        diffCount++;
        if (firstDiff === null) firstDiff = i;
        if (rangeStart === null) rangeStart = i;
      } else if (rangeStart !== null) {
        if (ranges.length < maxRanges) ranges.push({ start: rangeStart, end: i - 1 });
        rangeStart = null;
      }
    }
    if (rangeStart !== null && ranges.length < maxRanges) ranges.push({ start: rangeStart, end: len - 1 });
    var tailEqual = a.length === b.length;
    var lengthOnly = firstDiff === null && !tailEqual;
    return {
      equal: firstDiff === null && tailEqual,
      lengthA: a.length, lengthB: b.length, commonLength: len,
      firstDiffOffset: firstDiff,
      differingBytes: diffCount,
      lengthMismatch: a.length !== b.length,
      lengthOnly: lengthOnly,
      /* First offset where the two inputs cease to be comparable (== common length). Always a
       * number when the inputs differ; null when they are identical. */
      divergenceOffset: (firstDiff === null && !tailEqual) ? len : firstDiff,
      sizeDelta: b.length - a.length,
      ranges: ranges, rangesTruncated: diffCount > 0 && ranges.length >= maxRanges
    };
  }
  /* Non-cryptographic quick identity (first/last 4K hashes) for large-file comparison UX. */
  function boundaryDigest(bytes) {
    bytes = toBytes(bytes);
    var head = bytes.slice(0, 4096), tail = bytes.length > 4096 ? bytes.slice(bytes.length - 4096) : head;
    return { head: sha256Hex(head), tail: sha256Hex(tail) };
  }

  /* ---------------- base64 helpers (persist small artifacts only) ---------------- */
  function bytesToB64(bytes) {
    bytes = toBytes(bytes);
    var CHUNK = 0x8000, parts = [];
    for (var i = 0; i < bytes.length; i += CHUNK)
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
    return (root.btoa ? root.btoa(parts.join('')) : Buffer.from(parts.join(''), 'binary').toString('base64'));
  }
  function b64ToBytes(b64) {
    var bin = root.atob ? root.atob(b64) : Buffer.from(b64, 'base64').toString('binary');
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* ---------------- Cleanroom session model (persisted: metadata + small bytes only) -------- */
  var MAX_STORED_BYTES = 512 * 1024; // artifacts larger than this persist metadata-only
  var seq = 0;
  function newId(prefix) { seq += 1; return prefix + '-' + Date.now().toString(36) + '-' + seq.toString(36); }
  function nowIso() { return new Date().toISOString(); }
  function createSession(opts) {
    opts = opts || {};
    return {
      schema: 'cleanroom-session/1', id: newId('crs'),
      name: String(opts.name || 'Untitled session').slice(0, 120),
      caseId: opts.caseId || null,           // optional association; null = unassociated
      createdAt: nowIso(), updatedAt: nowIso(),
      artifacts: [], notes: [], actions: []
    };
  }
  /* Register an artifact: bytes are copied, hashed and measured here; nothing is executed.
   * `source` records where the operator got it ('operator-file' | 'operator-paste' | 'instrument-capture').
   * hashMeasured: this hash was computed from bytes present in THIS session (never fabricated). */
  function addArtifact(session, opts) {
    var bytes = toBytes(opts.bytes);
    var sniff = sniffType(bytes, opts.name);
    var art = {
      id: newId('art'), name: String(opts.name || 'artifact.bin').slice(0, 160),
      size: bytes.length, sha256: sha256Hex(bytes), hashMeasured: true, integrity: 'measured',
      source: String(opts.source || 'operator-file').slice(0, 40), acquisition: String(opts.acquisition || '').slice(0, 400),
      format: sniff.format, formatBasis: sniff.basis,
      importedAt: nowIso(), bytesStored: bytes.length <= MAX_STORED_BYTES
    };
    session.artifacts.push(art);
    session.updatedAt = nowIso();
    recordAction(session, { tool: 'import', detail: 'Imported ' + art.name + ' (' + bytes.length + ' bytes, sha256 ' + art.sha256.slice(0, 16) + '…)' });
    return { artifact: art, bytes: bytes, persisted: art.bytesStored };
  }
  function recordNote(session, opts) {
    var note = { id: newId('nt'), kind: ['note', 'observation', 'hypothesis'].indexOf(opts.kind) >= 0 ? opts.kind : 'note',
      text: String(opts.text || '').slice(0, 4000), at: nowIso() };
    if (opts.imported) note.imported = true;   // imported notes are claims, never local approval
    session.notes.push(note); session.updatedAt = nowIso();
    return note;
  }
  function recordAction(session, opts) {
    session.actions.push({ id: newId('ac'), tool: String(opts.tool || 'tool').slice(0, 60),
      detail: String(opts.detail || '').slice(0, 600), at: nowIso() });
    if (session.actions.length > 500) session.actions = session.actions.slice(-500);
    session.updatedAt = nowIso();
  }
  /* Export: an operator-readable, reimportable JSON bundle. bytesB64 only for stored artifacts
   * (≤ MAX_STORED_BYTES); larger artifacts export metadata-only with integrity 'claimed'. */
  function exportSession(session, bytesById) {
    var artifacts = session.artifacts.map(function (a) {
      var copy = Object.assign({}, a);
      delete copy.hashMeasured;               // re-derived on import; not a portable claim
      if (a.bytesStored && bytesById && bytesById[a.id]) {
        copy.bytesB64 = bytesToB64(bytesById[a.id]);
        copy.integrity = 'measured';
      } else {
        copy.integrity = 'claimed';           // hash describes bytes not present in this bundle
      }
      return copy;
    });
    return {
      schema: 'cleanroom-export/1', exportedAt: nowIso(), session: Object.assign({}, session, { artifacts: artifacts })
    };
  }

  /* ---------------- strict base64 ---------------- */
  var B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
  function strictB64ToBytes(s, what) {
    if (typeof s !== 'string' || !B64_RE.test(s) || s.length % 4 !== 0)
      throw new Error((what || 'base64') + ': malformed base64 encoding');
    var bin;
    try { bin = root.atob ? root.atob(s) : Buffer.from(s, 'base64').toString('binary'); }
    catch (e) { throw new Error((what || 'base64') + ': undecodable base64'); }
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* ---------------- the ONE authoritative import/load validator (F2) ----------------
   * Every path that brings session data in from storage or a bundle goes through here.
   * - strict shape/type validation for session, artifacts, notes and actions;
   * - strict base64; artifact ids must be unique;
   * - when actual bytes exist: size and SHA-256 are RECOMPUTED and any mismatch rejects the
   *   whole bundle (a claimed hash must never silently describe other bytes);
   * - metadata-only hashes downgrade to integrity 'claimed' (IMPORTED / UNVERIFIED), even if
   *   the exporter said they were measured — the importer cannot verify bytes it does not have;
   * - an imported case association is an unverified claim, never current authority: it is moved
   *   to claimedCaseId and the session loads unassociated;
   * - imported notes/actions are flagged imported:true and grant no local approval. */
  var SHA256_RE = /^[0-9a-f]{64}$/;
  var ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
  function str(v, max, what) {
    if (v == null) return '';
    if (typeof v !== 'string') throw new Error(what + ': expected a string');
    return v.slice(0, max);
  }
  function validImportedSession(bundle) {
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) throw new Error('not an object');
    if (bundle.schema !== 'cleanroom-export/1') throw new Error('unsupported schema "' + str(bundle.schema, 40, 'schema') + '"');
    var s = bundle.session;
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('missing session');
    if (!Array.isArray(s.artifacts)) throw new Error('session.artifacts must be an array');
    var sessionId = s.id == null ? newId('crs') : s.id;
    if (typeof sessionId !== 'string' || !ID_RE.test(sessionId)) throw new Error('session.id: unsafe or overlong id');
    var out = {
      schema: 'cleanroom-session/1',
      id: sessionId,
      name: str(s.name, 120, 'session.name') || 'Imported session',
      caseId: null,                             // imported association is NOT authority (see below)
      claimedCaseId: (s.caseId != null && ID_RE.test(String(s.caseId))) ? String(s.caseId) : null,
      createdAt: str(s.createdAt, 40, 'createdAt'), updatedAt: str(s.updatedAt, 40, 'updatedAt'),
      importedFromBundle: true,
      artifacts: [], notes: [], actions: []
    };
    var seen = {};
    s.artifacts.forEach(function (a, idx) {
      if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('artifact[' + idx + ']: bad shape');
      var id = str(a.id, 80, 'artifact.id');
      if (!ID_RE.test(id)) throw new Error('artifact[' + idx + ']: unsafe or missing id');
      if (seen[id]) throw new Error('duplicate artifact id "' + id + '"');
      seen[id] = true;
      var size = a.size;
      if (typeof size !== 'number' || !isFinite(size) || size < 0 || Math.floor(size) !== size)
        throw new Error('artifact "' + id + '": size must be a non-negative integer');
      var sha = str(a.sha256, 64, 'artifact.sha256');
      if (!SHA256_RE.test(sha)) throw new Error('artifact "' + id + '": sha256 must be 64 lowercase hex chars');
      var art = {
        id: id, name: str(a.name, 160, 'artifact.name') || 'artifact.bin',
        size: size, sha256: sha,
        source: str(a.source, 40, 'artifact.source') || 'unknown',
        acquisition: str(a.acquisition, 400, 'artifact.acquisition'),
        format: str(a.format, 80, 'artifact.format') || 'unknown',
        formatBasis: str(a.formatBasis, 60, 'artifact.formatBasis') || 'unknown',
        importedAt: str(a.importedAt, 40, 'artifact.importedAt'),
        bytesStored: false, bytesB64: undefined
      };
      if (a.bytesB64 != null) {
        var bytes = strictB64ToBytes(a.bytesB64, 'artifact "' + id + '" bytes');  // throws when malformed
        if (bytes.length !== size) throw new Error('artifact "' + id + '": claimed size ' + size + ' but decoded bytes are ' + bytes.length);
        var measured = sha256Hex(bytes);
        if (measured !== sha) throw new Error('artifact "' + id + '": claimed sha256 does not match its bytes (recomputed ' + measured.slice(0, 16) + '…)');
        art.bytesStored = true;
        art.bytesB64 = a.bytesB64;
        art._bytes = bytes;                      // attached below into bytesById
        art.integrity = 'measured';              // HASH FROM INPUT BYTES — bytes actually present
      } else {
        art.integrity = 'claimed';               // IMPORTED UNVERIFIED CLAIM — bytes not present
      }
      out.artifacts.push(art);
    });
    if (Array.isArray(s.notes)) s.notes.slice(0, 500).forEach(function (n, idx) {
      if (!n || typeof n !== 'object') return;
      try {
        out.notes.push({ id: newId('nt'), kind: ['note', 'observation', 'hypothesis'].indexOf(n.kind) >= 0 ? n.kind : 'note',
          text: str(n.text, 4000, 'note.text'), at: str(n.at, 40, 'note.at'), imported: true });
      } catch (e) { /* skip malformed note, keep the session */ }
    });
    if (Array.isArray(s.actions)) s.actions.slice(-500).forEach(function (ac) {
      if (!ac || typeof ac !== 'object') return;
      try {
        out.actions.push({ id: newId('ac'), tool: str(ac.tool, 60, 'action.tool') || 'tool',
          detail: str(ac.detail, 600, 'action.detail'), at: str(ac.at, 40, 'action.at'), imported: true });
      } catch (e) { }
    });
    return out;
  }
  function importSession(bundle) {
    var session = validImportedSession(bundle);       // throws on any invalid/conflicting shape
    var bytesById = {};
    session.artifacts.forEach(function (a) {
      if (a._bytes) { bytesById[a.id] = a._bytes; delete a._bytes; }
    });
    return { session: session, bytesById: bytesById };
  }

  /* ---------------- persisted-store serialization (F3) ----------------
   * Small-artifact bytes persist as base64 (a supported serialized form) and hydrate back into
   * real Uint8Array data on load, with size/SHA revalidated. Large-artifact bytes NEVER enter
   * localStorage; the UI keeps them in a volatile tab-lifetime map instead (see cleanroom.js). */
  function serializeStoreEntry(e) {
    var b64 = {};
    Object.keys(e.bytesById || {}).forEach(function (id) {
      if (ID_RE.test(id) && e.bytesById[id] instanceof Uint8Array) b64[id] = bytesToB64(e.bytesById[id]);
    });
    return { session: e.session, bytesB64ById: b64 };
  }
  /* Hydrate one persisted store entry. Throws on unusable shape; the caller decides recovery.
   * `legacy` entries (bytesById with JSON-stringified typed arrays) are converted, not deleted. */
  function hydrateStoreEntry(raw) {
    if (!raw || typeof raw !== 'object' || !raw.session || typeof raw.session !== 'object')
      throw new Error('stored entry: bad shape');
    var bundle = { schema: 'cleanroom-export/1', session: Object.assign({}, raw.session) };
    /* adapt legacy field names onto the export schema for the shared validator */
    if (raw.bytesB64ById && typeof raw.bytesB64ById === 'object') {
      bundle.session.artifacts = (raw.session.artifacts || []).map(function (a) {
        var copy = Object.assign({}, a);
        if (raw.bytesB64ById[a.id] != null) copy.bytesB64 = raw.bytesB64ById[a.id];
        return copy;
      });
    } else if (raw.bytesById && typeof raw.bytesById === 'object') {
      /* R1 legacy form: Uint8Arrays JSON-stringified into plain index objects. Convert in place
       * and re-measure; unconvertible values drop to metadata-only with an explicit flag. */
      bundle.session.artifacts = (raw.session.artifacts || []).map(function (a) {
        var copy = Object.assign({}, a);
        var v = raw.bytesById[a.id];
        if (v instanceof Uint8Array) copy.bytesB64 = bytesToB64(v);
        else if (v && typeof v === 'object') {
          var keys = Object.keys(v);
          if (keys.length && keys.every(function (k) { return String(Math.floor(Number(k))) === k && Number(k) >= 0 && Number(k) < 65536; })) {
            var b = new Uint8Array(keys.length);
            keys.forEach(function (k) { b[Number(k)] = Number(v[k]) & 0xff; });
            copy.bytesB64 = bytesToB64(b);
          }
        }
        return copy;
      });
    } else {
      bundle.session.artifacts = raw.session.artifacts || [];
    }
    var res = importSession(bundle);   // one authoritative validator for load AND bundle import
    if (typeof raw.session.importedSessionId === 'string') res.session.importedSessionId = raw.session.importedSessionId;
    if (typeof raw.session.recoveryReason === 'string') {
      res.session._recovered = true;
      res.session.recoveryReason = raw.session.recoveryReason.slice(0, 600);
    }
    return res;
  }
  /* A failed load never reinstates raw authority or measurement flags. The UI preserves the
   * original store separately; this validated metadata view is unassociated and unverified. */
  function recoverStoreEntry(raw, reason) {
    if (!raw || !raw.session || !Array.isArray(raw.session.artifacts)) throw new Error('No recoverable session metadata');
    var s = Object.assign({}, raw.session, { artifacts: raw.session.artifacts.map(function (a) {
      var copy = Object.assign({}, a);
      delete copy.bytesB64; delete copy.hashMeasured; delete copy.integrity;
      copy.bytesStored = false;
      return copy;
    }) });
    var res = importSession({ schema: 'cleanroom-export/1', session: s });
    res.session._recovered = true;
    res.session.recoveryReason = String(reason || 'Stored bytes failed validation').slice(0, 600);
    return res;
  }
  /* Proposed-case-note text: bounded, provenance-bearing, explicitly UNVERIFIED (§12 truth
   * labels: local file bytes are LOCALLY MEASURED real input, not "SIMULATED"; comparisons are
   * DERIVED ANALYSIS; length-only divergence is reported explicitly, never as a null crash). */
  function describeCompare(c) {
    if (c.equal) return 'identical bytes';
    if (c.lengthOnly) return 'length-only difference: common ' + c.commonLength + '-byte prefix identical; ' +
      (c.sizeDelta > 0 ? 'second artifact continues +' + c.sizeDelta + ' bytes' : 'second artifact ends ' + (-c.sizeDelta) + ' bytes early') +
      ' (divergence at offset 0x' + c.divergenceOffset.toString(16) + ')';
    return 'differs (' + c.differingBytes + ' differing bytes in the common region, first at 0x' +
      c.firstDiffOffset.toString(16) + ')' + (c.lengthMismatch ? ', size differs by ' + c.sizeDelta : '');
  }
  function proposeNoteText(session, artifactIds, bytesById) {
    var lines = [];
    lines.push('CLEANROOM ANALYSIS RESULT — DERIVED ANALYSIS, UNVERIFIED (operator review required)');
    lines.push('Session: ' + session.name + ' (' + session.id + ')');
    lines.push('Exported: ' + nowIso());
    var ids = artifactIds && artifactIds.length ? artifactIds : session.artifacts.map(function (a) { return a.id; });
    ids.forEach(function (id) {
      var a = session.artifacts.filter(function (x) { return x.id === id; })[0];
      if (!a) return;
      lines.push('');
      lines.push('Artifact: ' + a.name);
      lines.push('  sha256: ' + a.sha256 + (a.integrity === 'measured' ? '  [LOCALLY MEASURED FROM INPUT BYTES]' : '  [IMPORTED UNVERIFIED CLAIM — bytes not present locally]'));
      lines.push('  bytes: ' + a.size + ' · detected: ' + a.format + ' (' + a.formatBasis + ') · source: ' + a.source + ' [OPERATOR-REPORTED]');
      var other = session.artifacts.filter(function (x) { return x.id !== a.id; });
      other.slice(0, 3).forEach(function (b) {
        if (!bytesById || !bytesById[a.id] || !bytesById[b.id]) return;
        lines.push('  vs ' + b.name + ': ' + describeCompare(compareBytes(bytesById[a.id], bytesById[b.id])));
      });
    });
    lines.push('');
    lines.push('This is a non-authoritative derived summary from the recorded input bytes. It is not case evidence until the operator reviews and attaches it through the supported evidence path.');
    return lines.join('\n');
  }

  var API = {
    sha256Hex: sha256Hex, toBytes: toBytes, bytesToText: bytesToText, hexDump: hexDump, extractStrings: extractStrings,
    sniffType: sniffType, compareBytes: compareBytes, describeCompare: describeCompare, boundaryDigest: boundaryDigest,
    bytesToB64: bytesToB64, b64ToBytes: b64ToBytes, strictB64ToBytes: strictB64ToBytes, MAX_STORED_BYTES: MAX_STORED_BYTES,
    createSession: createSession, addArtifact: addArtifact, recordNote: recordNote,
    recordAction: recordAction, exportSession: exportSession, importSession: importSession,
    serializeStoreEntry: serializeStoreEntry, hydrateStoreEntry: hydrateStoreEntry, recoverStoreEntry: recoverStoreEntry,
    proposeNoteText: proposeNoteText, newId: newId, nowIso: nowIso
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationRELabHexkit = API;
})(typeof window !== 'undefined' ? window : globalThis);
