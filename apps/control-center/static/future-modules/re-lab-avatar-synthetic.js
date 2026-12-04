/* AI NATION RE LAB R0.1 — Scrappy Living Avatar: SYNTHETIC demo/test fixtures.
 *
 * Disposable synthetic material only (charter §5/§8). NO private operator artwork. Operator
 * images now enter ONLY through the controller's File-selection seam, so the synthetic "artwork"
 * here is produced as image Blobs fed to that seam (it does not smuggle data: URLs through the
 * configuration, which R0.1 rejects). Fake jobs run in-memory; no real /api or Case Fabric call. */
(function (root) {
  'use strict';

  var COLORS = { normal: '#4fd0c0', thinking: '#6fb2d8', speaking: '#5aa0d8', debugging: '#e2a547', success: '#8fbf9f', playful: '#b39ddb' };
  function svgText(artKey) {
    var c = COLORS[artKey] || '#888';
    return '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">' +
      '<rect width="96" height="96" rx="12" fill="#1b1c1e"/>' +
      '<circle cx="48" cy="40" r="26" fill="' + c + '" opacity="0.25"/>' +
      '<circle cx="48" cy="40" r="20" fill="none" stroke="' + c + '" stroke-width="3"/>' +
      '<text x="48" y="45" font-family="monospace" font-size="10" fill="' + c + '" text-anchor="middle">' + artKey + '</text>' +
      '<text x="48" y="86" font-family="monospace" font-size="8" fill="#888" text-anchor="middle">SYNTHETIC</text></svg>';
  }
  /* A synthetic image Blob suitable for controller.setPortraitFile (exercises the real object-URL
   * path). Falls back to a plain object when Blob is unavailable (Node tests). */
  function synthBlob(artKey) {
    var s = svgText(artKey);
    if (typeof Blob !== 'undefined') return new Blob([s], { type: 'image/svg+xml' });
    return { type: 'image/svg+xml', size: s.length, _text: s };  /* duck-typed for the seam in Node */
  }
  function applySyntheticArt(controller) {
    ['normal', 'thinking', 'success', 'debugging', 'playful', 'speaking'].forEach(function (k) {
      controller.setPortraitFile(k === 'debugging' ? 'confused' : k, synthBlob(k));
    });
  }
  /* A VALID relative asset map (allowlisted basenames, same-origin, no traversal). Files may 404
   * in the demo -> committed fallback renders; used to show the validated-config path. */
  function relativeAssetMap() {
    return { normal: 'scrappy-assets/scrappy-normal.png', thinking: 'scrappy-assets/scrappy-thinking.png',
      success: 'scrappy-assets/scrappy-success.png', debugging: 'scrappy-assets/scrappy-debugging.png',
      playful: 'scrappy-assets/scrappy-playful.png' };
  }

  function fakeAsk(scenario, delayMs) {
    delayMs = delayMs || 600;
    var handle = { cancelled: false };
    var p = new Promise(function (resolve) {
      handle.timer = setTimeout(function () {
        if (scenario === 'ok') resolve({ ok: true, answer: 'Synthetic answer about a placeholder target.', jobId: 'synthetic-job', truncated: false });
        else if (scenario === 'failure') resolve({ ok: false, code: 'FAILED', confirmed: true, message: 'Synthetic confirmed backend failure.' });
        else resolve({ ok: false, code: 'ATTEMPT_TIMEOUT', confirmed: false, message: 'Synthetic unknown outcome — the request may have been received.' });
      }, delayMs);
    });
    return { promise: p, handle: handle };
  }

  var API = { svgText: svgText, synthBlob: synthBlob, applySyntheticArt: applySyntheticArt, relativeAssetMap: relativeAssetMap, fakeAsk: fakeAsk, COLORS: COLORS };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AINationRELabAvatarSynthetic = API;
})(typeof window !== 'undefined' ? window : globalThis);
