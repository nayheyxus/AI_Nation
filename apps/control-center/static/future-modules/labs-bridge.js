/* AI NATION LABS — same-origin bridge client (R0 final).
 *
 * The ONLY Labs file that makes requests. Every request is a RELATIVE, same-origin Control Center
 * route under /api/labs/r0/ (control-center/adapters/labs_bridge.py). The browser never names a
 * host, port or base URL: there is no base-URL parameter, no query/localStorage override, and the
 * module loopback ports exist only on the server side of the bridge.
 *
 * Client-side allowlist: the subset of the bridge's 60-route matrix the Labs pages use, as
 * (method, path template). Anything else is refused here before fetch() is called. Writes are the
 * named supported actions only (WRITE_ACTIONS); every other route is GET.
 */
(function (root) {
  'use strict';

  const PREFIX = '/api/labs/r0';
  /* Labs page id → bridge module segment (labs_bridge.py MODULE_IDS, inverted). */
  const MODULE_KEY = Object.freeze({ 'nation-scout': 'scout', 'model-forge': 'forge', 're-lab': 're-lab', 'war-room': 'war-room' });
  const ID = '[A-Za-z0-9][A-Za-z0-9_-]{0,63}';
  const SEG = { actor: '(?:WEST|EAST|MERIDIANA)' };

  /* [method, template, action]. Templates are below /api/labs/r0/<module>. */
  const ROUTES = Object.freeze({
    scout: [
      ['GET', '/health', 'health'], ['GET', '/capabilities', 'capabilities'], ['GET', '/investigations', 'investigations.list'],
      ['POST', '/investigations', 'investigations.create'], ['GET', '/investigations/{id}', 'investigations.read'],
      ['POST', '/investigations/{id}/start', 'investigations.start'], ['POST', '/investigations/{id}/cancel', 'investigations.cancel'],
      ['GET', '/investigations/{id}/evidence', 'evidence.read'], ['GET', '/investigations/{id}/graph', 'graph.read'],
      ['GET', '/investigations/{id}/summary', 'summary.read'], ['GET', '/investigations/{id}/report', 'report.read']
    ],
    forge: [
      ['GET', '/health', 'health'], ['GET', '/capabilities', 'capabilities'], ['GET', '/projects', 'projects.list'],
      ['POST', '/projects', 'projects.create'], ['GET', '/projects/{id}', 'projects.read'], ['GET', '/recipes', 'recipes.list'],
      ['GET', '/recipes/{id}', 'recipes.read'], ['GET', '/datasets', 'datasets.list'], ['GET', '/datasets/{id}', 'datasets.read'],
      ['GET', '/jobs', 'jobs.list'], ['POST', '/jobs', 'jobs.create'], ['GET', '/jobs/{id}', 'jobs.read'],
      ['POST', '/jobs/{id}/start', 'jobs.start'], ['POST', '/jobs/{id}/cancel', 'jobs.cancel'],
      ['GET', '/jobs/{id}/artifacts', 'jobs.artifacts'], ['GET', '/jobs/{id}/provenance', 'jobs.provenance'],
      ['GET', '/jobs/{id}/evaluation', 'jobs.evaluation'], ['GET', '/models/{id}/manifest', 'models.manifest'], ['GET', '/approvals', 'approvals.list'],
      ['GET', '/real-worker', 'real_worker.read'], ['GET', '/projects/{id}/artifacts', 'projects.artifacts']
    ],
    're-lab': [
      ['GET', '/health', 'health'], ['GET', '/capabilities', 'capabilities'], ['GET', '/targets', 'targets.list'],
      ['GET', '/targets/{id}', 'targets.read'], ['GET', '/investigations', 'investigations.list'],
      ['POST', '/investigations', 'investigations.create'], ['GET', '/investigations/{id}', 'investigations.read'],
      ['POST', '/investigations/{id}/phase', 'investigations.phase'], ['POST', '/investigations/{id}/route', 'investigations.route_tier0'],
      ['GET', '/investigations/{id}/evidence', 'evidence.read'], ['GET', '/investigations/{id}/unknowns', 'unknowns.read'],
      ['GET', '/evidence/{id}', 'evidence.read_by_id'],
      ['GET', '/comparisons', 'comparisons.list'], ['POST', '/comparisons', 'comparisons.create'],
      ['GET', '/comparisons/{id}', 'comparisons.read'], ['GET', '/comparisons/{id}/deltas', 'comparisons.deltas'],
      ['GET', '/comparisons/{id}/deltas/{id}', 'comparisons.delta_item'], ['GET', '/reconstructions/{id}', 'reconstructions.read'],
      ['GET', '/findings', 'findings.list'], ['POST', '/findings', 'findings.propose'],
      ['GET', '/findings/confirmed', 'findings.confirmed'], ['GET', '/findings/pattern-seeds', 'findings.pattern_seeds'],
      ['GET', '/findings/{id}', 'findings.read'], ['GET', '/investigations/{id}/findings', 'findings.by_investigation'],
      ['GET', '/targets/{id}/findings', 'findings.by_target']
    ],
    'war-room': [
      ['GET', '/health', 'health'], ['POST', '/games', 'games.create'], ['GET', '/games/{id}', 'games.read'],
      ['POST', '/games/{id}/start', 'games.start'], ['GET', '/games/{id}/state', 'games.public_state'],
      ['GET', '/games/{id}/actors/{actor}/view', 'actors.view'], ['GET', '/games/{id}/timeline', 'timeline.public'],
      ['POST', '/games/{id}/inject', 'games.inject'], ['POST', '/games/{id}/advance', 'games.advance'], ['POST', '/games/{id}/fork', 'replay.fork'],
      ['GET', '/games/{id}/gm/view', 'gm.view'], ['GET', '/games/{id}/gm/timeline', 'gm.timeline'], ['GET', '/games/{id}/gm/after-action', 'gm.after_action']
    ]
  });
  /* Routes that accept the one permitted query parameter (?branch=). */
  const BRANCH_QUERY = Object.freeze(['games.public_state', 'actors.view', 'timeline.public', 'gm.view', 'gm.timeline', 'gm.after_action']);
  /* GM truth routes. Only the GM seat may request them (enforced by the War Room page and its tests). */
  const GM_TRUTH = Object.freeze(['gm.view', 'gm.timeline', 'gm.after_action']);

  const COMPILED = {};
  for (const [key, list] of Object.entries(ROUTES)) {
    COMPILED[key] = list.map(([method, tpl, action]) => ({
      method, tpl, action,
      re: new RegExp('^' + tpl.replace(/\{(\w+)\}/g, (_, n) => SEG[n] || ID).replace(/\//g, '\\/') + '$')
    }));
  }
  const WRITE_ACTIONS = Object.freeze([].concat(...Object.entries(COMPILED).map(([key, l]) => l.filter((r) => r.method === 'POST').map((r) => key + ':' + r.action))));

  function resolve(moduleId, method, path) {
    const key = MODULE_KEY[moduleId];
    if (!key) return null;
    const m = String(method || 'GET').toUpperCase();
    const r = COMPILED[key].find((x) => x.method === m && x.re.test(path));
    return r ? { key, route: r } : null;
  }

  function refused(code, detail) { return { ok: false, status: 0, origin: 'client', code, detail, body: null, text: null }; }

  /* call(moduleId, method, path, { body, branch }) → Promise<result>. Never throws.
   * result = { ok, status, origin: 'bridge' | 'upstream' | 'client' | null, code, detail, body, text, action } */
  async function call(moduleId, method, path, opts) {
    const o = opts || {};
    const r = resolve(moduleId, method, path);
    if (!r) return refused('LABS_CLIENT_ROUTE_REFUSED', `${method} ${path} is not a Labs bridge route for ${moduleId}`);
    let url = PREFIX + '/' + r.key + path;
    if (o.branch != null && o.branch !== '' && o.branch !== 'main') {
      if (!BRANCH_QUERY.includes(r.route.action) || !new RegExp('^' + ID + '$').test(String(o.branch))) return refused('LABS_CLIENT_ROUTE_REFUSED', 'branch is not accepted here');
      url += '?branch=' + encodeURIComponent(o.branch);
    }
    const init = { method: r.route.method, headers: { Accept: 'application/json' }, credentials: 'same-origin', redirect: 'error', cache: 'no-store' };
    if (r.route.method === 'POST') { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(o.body || {}); }
    const doFetch = (u, i) => root.fetch(u, i);
    let res;
    try { res = await doFetch(url, init); } catch (e) {
      return { ok: false, status: 0, origin: null, code: 'LABS_FETCH_FAILED', detail: String((e && e.message) || e), body: null, text: null, action: r.route.action };
    }
    const origin = (res.headers && res.headers.get && res.headers.get('X-AI-Nation-Labs-Origin')) || null;
    const ctype = (res.headers && res.headers.get && res.headers.get('Content-Type')) || '';
    let text = null, body = null;
    try { text = await res.text(); } catch (e) { text = null; }
    if (text != null && /json/i.test(ctype)) { try { body = JSON.parse(text); } catch (e) { body = null; } }
    const code = origin === 'bridge' && body && body.code ? body.code : null;
    const detail = body ? (body.detail != null ? body.detail : body.error != null ? body.error : body.errors != null ? body.errors : null) : null;
    return { ok: res.ok, status: res.status, origin, code, detail, body, text, action: r.route.action };
  }

  /* Bridge status for the landing page (one same-origin call). */
  async function status() {
    const doFetch = (u, i) => root.fetch(u, i);
    try {
      const res = await doFetch(PREFIX + '/status', { method: 'GET', headers: { Accept: 'application/json' }, credentials: 'same-origin', redirect: 'error', cache: 'no-store' });
      const origin = (res.headers && res.headers.get && res.headers.get('X-AI-Nation-Labs-Origin')) || null;
      let body = null; try { body = await res.json(); } catch (e) { body = null; }
      return { ok: res.ok && origin === 'bridge' && !!body, status: res.status, origin, body };
    } catch (e) { return { ok: false, status: 0, origin: null, body: null, detail: String((e && e.message) || e) }; }
  }

  /* Health vocabulary for a module the page could not use. Never ONLINE/LIVE/HEALTHY. */
  const BRIDGE_STATE = Object.freeze({
    LABS_MODULE_ABSENT: 'STOPPED', LABS_MODULE_UNREACHABLE: 'UNAVAILABLE', LABS_MODULE_TIMEOUT: 'UNAVAILABLE',
    LABS_UPSTREAM_BAD_RESPONSE: 'INCOMPATIBLE', LABS_UPSTREAM_TOO_LARGE: 'UNAVAILABLE', LABS_UPSTREAM_REDIRECT_REFUSED: 'UNAVAILABLE',
    LABS_ROUTE_UNKNOWN: 'INCOMPATIBLE', LABS_MODULE_IDENTITY_MISMATCH: 'INCOMPATIBLE'
  });
  const WHY = Object.freeze({
    STOPPED: 'The Control Center bridge found nothing listening on the module\'s fixed loopback port. The module is stopped or not installed on this host.',
    UNAVAILABLE: 'The module did not answer usably through the Control Center bridge (unreachable, timed out or refused).',
    INCOMPATIBLE: 'The module answered, but not in the shape this page reads.',
    NOT_INSTALLED: 'This Control Center does not have the Labs R0 bridge (/api/labs/r0). Nothing was contacted.'
  });
  function classify(res) {
    if (!res) return { state: 'UNAVAILABLE', why: WHY.UNAVAILABLE, detail: '' };
    if (res.origin === 'client') return { state: 'INCOMPATIBLE', why: 'The page refused its own request: ' + res.detail, detail: res.code };
    if (res.status === 0) return { state: 'UNAVAILABLE', why: 'The Control Center could not be reached from this browser.', detail: res.detail || '' };
    if (res.origin === 'bridge') { const st = BRIDGE_STATE[res.code] || 'UNAVAILABLE'; return { state: st, why: WHY[st], detail: res.code + (res.detail ? ' · ' + (typeof res.detail === 'string' ? res.detail : JSON.stringify(res.detail)) : '') }; }
    if (res.origin === 'upstream') return { state: res.status >= 500 ? 'UNAVAILABLE' : 'INCOMPATIBLE', why: res.status >= 500 ? 'The module reported an error.' : 'The module answered, but not in the shape this page reads.', detail: 'module HTTP ' + res.status + (res.detail ? ' · ' + (typeof res.detail === 'string' ? res.detail : JSON.stringify(res.detail)) : '') };
    if (res.status === 404 || res.status === 405) return { state: 'NOT_INSTALLED', why: WHY.NOT_INSTALLED, detail: 'HTTP ' + res.status + ' without a Labs bridge origin header' };
    return { state: 'UNAVAILABLE', why: WHY.UNAVAILABLE, detail: 'HTTP ' + res.status };
  }
  /* Bridge /status module state → page state. */
  const STATUS_STATE = Object.freeze({ ONLINE: 'READY', DEGRADED: 'DEGRADED', ABSENT: 'STOPPED', UNREACHABLE: 'UNAVAILABLE', TIMEOUT: 'UNAVAILABLE', BAD_RESPONSE: 'INCOMPATIBLE', IDENTITY_MISMATCH: 'INCOMPATIBLE', TOO_LARGE: 'UNAVAILABLE' });

  class ModuleUnavailable extends Error {
    constructor(c) { super(c.why); this.name = 'ModuleUnavailable'; this.state = c.state; this.detail = c.detail || ''; }
  }

  root.AINationLabsBridge = Object.freeze({ PREFIX, MODULE_KEY, ROUTES, WRITE_ACTIONS, BRANCH_QUERY, GM_TRUTH, resolve, call, status, classify, STATUS_STATE, ModuleUnavailable });
})(typeof window !== 'undefined' ? window : globalThis);
