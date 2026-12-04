/* AI NATION LABS — data source per module (R0 final).
 * 'api'     = MODULE API (default): the module is read through the Control Center same-origin bridge
 *             (/api/labs/r0/<module>/...). If it cannot be read the page shows NOT CONNECTED / UNAVAILABLE
 *             and no data. It never falls back to fixture data.
 * 'fixture' = recorded / authored fixture, for demonstration and replay only (page shows PREVIEW DATA · FIXTURE).
 * ?source=fixture (set by each page's SOURCE switch) selects the fixture for one page view; ?source=api forces
 * MODULE API. Nothing else changes the source. */
(function (root) {
  'use strict';
  root.AINationLabsAdapterConfig = Object.freeze({
    'model-forge': 'api',
    're-lab': 'api',
    'nation-scout': 'api',
    'war-room': 'api'
  });
})(typeof window !== 'undefined' ? window : globalThis);
