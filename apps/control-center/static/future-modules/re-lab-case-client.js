/* AI NATION RE LAB R1 — Collaborative Case Fabric API client.
 *
 * ONE coherent helper layer for the FROZEN RE-LAB-R1-CASE-FABRIC-API contract.
 * It is the only place that talks to the Control Center same-origin bridge for RE Lab.
 * It never broadens backend authority: it sends exactly the documented bodies, reads
 * exactly the documented responses, and surfaces refusals/failures truthfully.
 *
 * It owns NO case truth. Every call returns a fresh projection from the backend. The UI
 * may keep interaction state (open tab, expanded card, composer text) but not an
 * authoritative copy of action status, hypothesis state, conversation or evidence truth.
 *
 * Transport: same-origin only. No provider, URL, system prompt, model filename or
 * executable is ever selectable from here — those fields do not exist in any request body.
 *
 * Result shape (uniform):
 *   success  -> { ok:true,  data:<parsed json> }
 *   failure  -> { ok:false, httpStatus:<int|0>, code:<string>, origin:<string|null>,
 *                 message:<string>, investigation_id:<string|null>, transport:<bool> }
 * transport:true means the request never produced a backend verdict (network/parse),
 * which for an action is treated as ACTION_OUTCOME_UNKNOWN by the caller — never success.
 */
(function (root) {
  'use strict';

  var R0 = '/api/labs/r0/re-lab';
  var R1 = '/api/labs/r1/re-lab/investigations/';

  /* Every public refusal code named in the frozen contract. Unknown codes pass through verbatim. */
  var KNOWN_CODES = Object.freeze({
    INVALID_REQUEST: 'The request was not accepted.',
    INVALID_JSON: 'The request body was not valid JSON.',
    CONTEXT_REFUSED: 'The case context could not be assembled within budget.',
    INVALID_RESPONSE: 'The analyst response failed structured validation and was rejected whole.',
    ROUTE_REFUSED: 'The bounded router refused this capability.',
    NODE_REFUSED: 'The requested node is not eligible.',
    HUMAN_APPROVAL_REQUIRED: 'This action needs a deliberate human approval.',
    ACTION_REFUSED: 'The action was refused by the TIER-0 guard or capability check.',
    REQUEST_TOO_LARGE: 'The request exceeded the size limit.',
    JSON_REQUIRED: 'This endpoint requires application/json.',
    MODEL_UNAVAILABLE: 'No eligible local model answered.',
    NODE_PAUSED: 'This node is paused and will not wake for the analyst request.',
    ANALYST_UNAVAILABLE: 'The analyst could not be loaded. Your request remains saved.',
    RESIDENCY_OUTCOME_UNKNOWN: 'Analyst residency is uncertain; automatic restart is refused.',
    MODULE_UNAVAILABLE: 'The RE Lab module is not reachable.',
    MODULE_UNAVAILABLE_PENDING_REQUEST: 'The module went away; your request is durable but unconfirmed.',
    ACTION_OUTCOME_UNKNOWN: 'The action result is unknown — the module may already have executed it. Do not replay automatically.',
    MODEL_TIMEOUT: 'The local model did not answer in time.',
    MODULE_REFUSED: 'The module refused the operation.'
  });

  var MAX_BODY = 16384; /* contract: POST bodies at most 16,384 bytes */

  function byteLen(s) {
    try { return (typeof TextEncoder !== 'undefined') ? new TextEncoder().encode(s).length : unescape(encodeURIComponent(s)).length; }
    catch (e) { return s.length; }
  }

  function RELabCaseClient(opts) {
    opts = opts || {};
    var fetchImpl = opts.fetch || (typeof root.fetch === 'function' ? root.fetch.bind(root) : null);
    if (!fetchImpl) throw new Error('RELabCaseClient needs a fetch implementation');
    var base = opts.base || '';

    function fail(httpStatus, code, origin, message, inv, transport) {
      return { ok: false, httpStatus: httpStatus || 0, code: code || 'UNKNOWN',
        origin: origin || null, message: message || (KNOWN_CODES[code] || 'Request failed.'),
        investigation_id: inv || null, transport: !!transport };
    }

    /* Core request. method, path, optional json body. Returns the uniform result shape. */
    function req(method, path, body) {
      var init = { method: method, headers: {}, credentials: 'same-origin' };
      if (body !== undefined) {
        var txt = JSON.stringify(body);
        var n = byteLen(txt);
        if (n > MAX_BODY) return Promise.resolve(fail(0, 'REQUEST_TOO_LARGE', 'client', 'Request body is ' + n + ' bytes; limit is ' + MAX_BODY + '.', null, false));
        init.headers['Content-Type'] = 'application/json';
        init.body = txt;
      }
      return fetchImpl(base + path, init).then(function (res) {
        var ctype = (res.headers && res.headers.get) ? (res.headers.get('content-type') || '') : '';
        return res.text().then(function (raw) {
          var parsed = null, parseErr = false;
          if (raw) { try { parsed = JSON.parse(raw); } catch (e) { parseErr = true; } }
          if (res.ok) {
            if (parseErr) return fail(res.status, 'INVALID_RESPONSE', 'client', 'Backend returned unparseable JSON.', null, true);
            return { ok: true, data: parsed === null ? {} : parsed };
          }
          /* error path: prefer the documented {ok:false, code, origin, investigation_id} envelope */
          var code = (parsed && parsed.code) || httpToCode(res.status);
          var origin = (parsed && parsed.origin) || null;
          var inv = (parsed && parsed.investigation_id) || null;
          var msg = (parsed && parsed.message) || KNOWN_CODES[code] || ('HTTP ' + res.status);
          return fail(res.status, code, origin, msg, inv, false);
        }, function (bodyErr) {
          /* The status line arrived but the response BODY was interrupted/truncated before it could
           * be read. There is no usable verdict and the backend may already have applied the request,
           * so this is transport-uncertain (ACTION_OUTCOME_UNKNOWN) — never a resolved success and
           * never an unhandled rejection that would strand the caller's UI. */
          return fail(res.status || 0, 'ACTION_OUTCOME_UNKNOWN', 'transport',
            'The response body was interrupted before it could be read; the backend may already have applied the request.', null, true);
        });
      }, function (netErr) {
        /* transport failure: no backend verdict was produced */
        return fail(0, 'ACTION_OUTCOME_UNKNOWN', 'transport', 'The request did not reach a backend verdict: ' + (netErr && netErr.message ? netErr.message : String(netErr)), null, true);
      });
    }

    function httpToCode(s) {
      if (s === 413) return 'REQUEST_TOO_LARGE';
      if (s === 415) return 'JSON_REQUIRED';
      if (s === 403) return 'ACTION_REFUSED';
      if (s === 422) return 'INVALID_REQUEST';
      if (s === 503) return 'MODULE_UNAVAILABLE';
      if (s === 504) return 'MODEL_TIMEOUT';
      return 'HTTP_' + s;
    }

    function encID(id) { return encodeURIComponent(String(id)); }
    function B(id) { return R1 + encID(id); }

    return Object.freeze({
      /* ---------- R0: existing forensic surface (reused, contract unchanged) ---------- */
      health: function () { return req('GET', R0 + '/health'); },
      capabilities: function () { return req('GET', R0 + '/capabilities'); },
      listInvestigations: function () { return req('GET', R0 + '/investigations'); },
      createInvestigation: function (payload) { return req('POST', R0 + '/investigations', payload); },
      getInvestigation: function (id) { return req('GET', R0 + '/investigations/' + encID(id)); },
      getTarget: function (id) { return req('GET', R0 + '/targets/' + encID(id)); },
      listTargets: function () { return req('GET', R0 + '/targets'); },
      registerHardware: function (payload) { return req('POST', R0 + '/targets/hardware', payload); },
      listEvidence: function (id) { return req('GET', R0 + '/investigations/' + encID(id) + '/evidence'); },
      listUnknowns: function (id) { return req('GET', R0 + '/investigations/' + encID(id) + '/unknowns'); },
      listFindings: function (id) { return req('GET', R0 + '/investigations/' + encID(id) + '/findings'); },
      /* Exact, integrity-checked citation. The real endpoint returns {"evidence": {...}};
       * normalize at this single seam so no component needs to know the transport wrapper. */
      getEvidence: function (evidenceId) {
        return req('GET', R0 + '/evidence/' + encID(evidenceId)).then(function (r) {
          if (r.ok && r.data && r.data.evidence !== undefined) return { ok: true, data: r.data.evidence };
          return r;
        });
      },
      getComparison: function (cid) { return req('GET', R0 + '/comparisons/' + encID(cid)); },
      getComparisonDeltas: function (cid) { return req('GET', R0 + '/comparisons/' + encID(cid) + '/deltas'); },

      /* ---------- R1: collaborative case fabric ---------- */
      getResidency: function (id) { return req('GET', B(id) + '/residency'); },
      closeCase: function (id) { return req('POST', B(id) + '/close', {}); },
      getConversation: function (id) { return req('GET', B(id) + '/conversation'); },
      readConversation: function (id, after, limit) { return req('POST', B(id) + '/conversation/read', { after: after || 0, limit: limit || 100 }); },
      getHypotheses: function (id) { return req('GET', B(id) + '/hypotheses'); },
      readHypotheses: function (id, after, limit) { return req('POST', B(id) + '/hypotheses/read', { after: after || '', limit: limit || 100 }); },
      upsertHypothesis: function (id, payload) { return req('POST', B(id) + '/hypotheses', payload); },
      getRequests: function (id) { return req('GET', B(id) + '/requests'); },
      readRequests: function (id, after, limit) { return req('POST', B(id) + '/requests/read', { after: after || '', limit: limit || 100 }); },
      getContext: function (id) { return req('GET', B(id) + '/context'); },
      link: function (id, kind, objectId) { return req('POST', B(id) + '/links', { kind: kind, object_id: objectId }); },
      addUnknown: function (id, question, evidenceRefs) {
        var body = { question: question };
        if (evidenceRefs && evidenceRefs.length) body.evidence_refs = evidenceRefs;
        return req('POST', B(id) + '/unknowns', body);
      },
      ask: function (id, askBody) { return req('POST', B(id) + '/analyst/ask', askBody); },
      challenge: function (id, challengeBody) { return req('POST', B(id) + '/analyst/challenge', challengeBody); },
      /* Only a deliberate human dock click calls this; approve is always exactly {approve:true}. */
      approve: function (id, requestId) { return req('POST', B(id) + '/requests/' + encID(requestId) + '/approve', { approve: true }); },
      observe: function (id, requestId, observation) { return req('POST', B(id) + '/requests/' + encID(requestId) + '/observation', { observation: observation }); },

      /* utilities */
      _req: req,
      codeText: function (code) { return KNOWN_CODES[code] || null; }
    });
  }

  RELabCaseClient.KNOWN_CODES = KNOWN_CODES;
  RELabCaseClient.MAX_BODY = MAX_BODY;
  RELabCaseClient.byteLen = byteLen;

  if (typeof module !== 'undefined' && module.exports) module.exports = { RELabCaseClient: RELabCaseClient };
  root.RELabCaseClient = RELabCaseClient;
})(typeof window !== 'undefined' ? window : globalThis);
