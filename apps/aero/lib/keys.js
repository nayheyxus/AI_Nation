'use strict';
/* R3b: one place that resolves an endpoint's bearer token.
 * Order: the named environment variable, then a key file read BY PATH at call time.
 * The value is returned to the caller for the Authorization header only: never logged,
 * never written, never copied. A missing/unreadable file is simply "no key". */
const fs = require('node:fs');
function keyFor(def) {
  if (!def) return null;
  if (def.apiKeyEnv && process.env[def.apiKeyEnv]) return process.env[def.apiKeyEnv];
  if (def.apiKeyFile) {
    try { const v = fs.readFileSync(def.apiKeyFile, 'utf8').trim(); return v || null; } catch (e) { return null; }
  }
  return null;
}
function keyLabel(def) {
  if (!def) return 'a bearer token';
  return [def.apiKeyEnv, def.apiKeyFile ? 'key file' : null].filter(Boolean).join(' or ') || 'a bearer token';
}
module.exports = { keyFor, keyLabel };