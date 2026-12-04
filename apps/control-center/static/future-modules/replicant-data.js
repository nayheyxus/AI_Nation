/* AI NATION · REPLICANT R0 — data layer (Slice 1).
 *
 * ADAPTER BOUNDARY. The UI and comparator consume ONLY the normalized internal shape below. They never see
 * fixture/snapshot/Gaiia field names. A source adapter implements the ReplicantWorkSource contract:
 *
 *   describe()                 → { kind, label, connected, writes:false, as_of }
 *   listWorkItems()            → WorkItem[]                       (normalized)
 *   getActualState(workItem)   → { [attribute]: Fact }            (normalized)
 *   getSources()               → Source[]                         (normalized)
 *
 * Slice 1 ships FixtureWorkSource over a fictional snapshot-shaped dataset. Slice 2 adds a local snapshot-file
 * adapter; Slice 3 a read-only Gaiia/export adapter. Neither changes the comparator or the UI.
 *
 * NORMALIZED SHAPES
 *   WorkItem { work_item_id, work_order_id, type, title, customer:{display_name, account_number},
 *              service:{service_id, address}, requested_at, completed_at|null,
 *              notes:[{text, source_id}], checks:[Check] }
 *   Check    { check_id, attribute, label, action: ADD|REMOVE|CHANGE|NO_CHANGE, expected, display_expected, required }
 *   Fact     { attribute, status: PRESENT|ABSENT|UNAVAILABLE, value, display, source_id }
 *   Source   { source_id, label, kind, as_of|null, available, max_age_hours|null }
 *
 * ALL DATA BELOW IS FICTIONAL. No real customer, account, address or service exists behind it.
 */
(function (root) {
  'use strict';

  /* ---- fictional raw snapshot (deliberately NOT the internal shape: proves the adapter boundary) ---- */
  var RAW_BATCH_4471 = {
    batch: { id: '4471', label: 'Service change batch #4471', exported: '2026-10-10T06:00:00-07:00', fixture: true },
    feeds: [
      { id: 'acct', name: 'Account & plan snapshot', kind: 'account_snapshot', at: '2026-10-10T06:00:00-07:00' },
      { id: 'ipam', name: 'IP assignment table', kind: 'ip_table', at: '2026-10-10T06:00:00-07:00' },
      { id: 'ipam-prev', name: 'IP assignment table (earlier export)', kind: 'ip_table', at: '2026-10-07T22:00:00-07:00' },
      { id: 'equip', name: 'Equipment register', kind: 'equipment', at: '2026-10-10T06:00:00-07:00' },
      { id: 'bill', name: 'Billing options', kind: 'billing', at: '2026-10-10T06:00:00-07:00' },
      { id: 'disp', name: 'Install / dispatch log', kind: 'dispatch', at: '2026-10-10T05:30:00-07:00' },
      { id: 'wo', name: 'Work order text', kind: 'work_order', at: '2026-10-10T06:00:00-07:00' }
    ],
    orders: [
      { item: 'WI-4471-01', wo: 'WO-77120', kind: 'Speed + feature', title: 'Speed upgrade + add static IP', acct: 'A884-2201', svc: 'SVC-77120',
        asked: '2026-10-06T09:40:00-07:00', done: '2026-10-08T15:10:00-07:00', remark: 'Customer runs a home office VPN; static IP required.',
        lines: [{ f: 'internet_speed', name: 'Internet speed', op: 'change', to: '1000', show: 'Upgrade to 1 Gig' },
                { f: 'static_ip', name: 'Static IP', op: 'add', to: '1', show: 'Add 1 static IP' },
                { f: 'voice_line', name: 'Voice line', op: 'keep', to: 'active', show: 'No change (active)' }] },
      { item: 'WI-4471-02', wo: 'WO-77121', kind: 'Speed change', title: 'Internet 1 Gig upgrade', acct: 'A773-9910', svc: 'SVC-77121',
        asked: '2026-10-07T14:02:00-07:00', done: '2026-10-08T10:00:00-07:00', remark: '',
        lines: [{ f: 'internet_speed', name: 'Internet speed', op: 'change', to: '1000', show: 'Upgrade to 1 Gig' },
                { f: 'plan_code', name: 'Billing plan code', op: 'change', to: 'INET-1G', show: 'INET-1G' }] },
      { item: 'WI-4471-03', wo: 'WO-77122', kind: 'Equipment', title: 'Equipment swap — modem', acct: 'A551-3380', svc: 'SVC-77122',
        asked: '2026-10-09T11:15:00-07:00', done: '2026-10-09T16:40:00-07:00', remark: 'Tech noted old unit left with customer for return.',
        lines: [{ f: 'modem_model', name: 'Modem model', op: 'change', to: 'CM-900', show: 'Swap to CM-900' },
                { f: 'modem_serial', name: 'Modem serial on account', op: 'change', to: 'SN-CM9-55102', show: 'New unit SN-CM9-55102' },
                { f: 'internet_speed', name: 'Internet speed', op: 'keep', to: '500', show: 'No change (500 Meg)' }] },
      { item: 'WI-4471-04', wo: 'WO-77123', kind: 'Voice', title: 'Remove voice package', acct: 'A220-7745', svc: 'SVC-77123',
        asked: '2026-10-05T10:20:00-07:00', done: '2026-10-07T09:00:00-07:00', remark: 'Customer ported number out.',
        lines: [{ f: 'voice_line', name: 'Voice line', op: 'remove', show: 'Remove voice' },
                { f: 'voice_charge', name: 'Voice recurring charge', op: 'remove', show: 'Stop voice billing' },
                { f: 'internet_speed', name: 'Internet speed', op: 'keep', to: '300', show: 'No change (300 Meg)' }] },
      { item: 'WI-4471-05', wo: 'WO-77124', kind: 'Billing feature', title: 'Add paperless billing', acct: 'A909-1123', svc: 'SVC-77124',
        asked: '2026-10-08T08:00:00-07:00', done: '2026-10-08T08:05:00-07:00', remark: '',
        lines: [{ f: 'paperless', name: 'Paperless billing', op: 'add', to: 'on', show: 'Turn on' },
                { f: 'autopay', name: 'Autopay', op: 'keep', to: 'on', show: 'No change (on)' }] },
      { item: 'WI-4471-06', wo: 'WO-77125', kind: 'Downgrade', title: 'Downgrade to 300 Meg', acct: 'A318-5567', svc: 'SVC-77125',
        asked: '2026-10-07T12:00:00-07:00', done: '2026-10-08T12:00:00-07:00', remark: 'Retention offer declined.',
        lines: [{ f: 'internet_speed', name: 'Internet speed', op: 'change', to: '300', show: 'Downgrade to 300 Meg' },
                { f: 'plan_code', name: 'Billing plan code', op: 'change', to: 'INET-300', show: 'INET-300' }] },
      { item: 'WI-4471-07', wo: 'WO-77126', kind: 'Speed + feature', title: 'Add static IP', acct: 'A447-8890', svc: 'SVC-77126',
        asked: '2026-10-07T13:30:00-07:00', done: '2026-10-08T12:00:00-07:00', remark: '',
        lines: [{ f: 'static_ip', name: 'Static IP', op: 'add', to: '1', show: 'Add 1 static IP' },
                { f: 'internet_speed', name: 'Internet speed', op: 'keep', to: '500', show: 'No change (500 Meg)' }] },
      { item: 'WI-4471-08', wo: 'WO-77127', kind: 'Installation', title: 'Fiber installation completion', acct: 'A662-4418', svc: 'SVC-77127',
        asked: '2026-10-03T09:00:00-07:00', done: '2026-10-09T14:00:00-07:00', remark: 'Tech closed WO from the truck.',
        lines: [{ f: 'install_status', name: 'Installation status', op: 'change', to: 'completed', show: 'Completed' },
                { f: 'ont', name: 'Fiber ONT on account', op: 'add', to: 'ONT-G2', show: 'ONT-G2 installed' },
                { f: 'internet_speed', name: 'Internet speed', op: 'change', to: '1000', show: '1 Gig' }] },
      { item: 'WI-4471-09', wo: 'WO-77128', kind: 'Voice', title: 'Remove voice package', acct: 'A130-4471', svc: 'SVC-77128',
        asked: '2026-10-06T15:00:00-07:00', done: '2026-10-07T11:00:00-07:00', remark: '',
        lines: [{ f: 'voice_line', name: 'Voice line', op: 'remove', show: 'Remove voice' },
                { f: 'voice_charge', name: 'Voice recurring charge', op: 'remove', show: 'Stop voice billing' }] },
      { item: 'WI-4471-10', wo: 'WO-77129', kind: 'Speed change', title: 'Speed upgrade to 500 Meg', acct: 'A505-2210', svc: 'SVC-77129',
        asked: '2026-10-08T10:00:00-07:00', done: '2026-10-08T18:00:00-07:00', remark: '',
        lines: [{ f: 'internet_speed', name: 'Internet speed', op: 'change', to: '500', show: 'Upgrade to 500 Meg' },
                { f: 'gateway_model', name: 'Gateway', op: 'keep', to: 'GW-AX3', show: 'No change (GW-AX3)' }] },
      { item: 'WI-4471-11', wo: 'WO-77130', kind: 'Speed + feature', title: 'Add static IP', acct: 'A388-0912', svc: 'SVC-77130',
        asked: '2026-10-07T09:00:00-07:00', done: '2026-10-08T09:30:00-07:00', remark: '',
        lines: [{ f: 'static_ip', name: 'Static IP', op: 'add', to: '1', show: 'Add 1 static IP' }] }
    ],
    accounts: {
      'A884-2201': { who: 'Rivera, Daniela', where: '1920 Marigold Ave', svc: { 'SVC-77120': [
        { f: 'internet_speed', s: 'present', v: '1000', show: '1000 Mbps (1 Gig)', from: 'acct' },
        { f: 'static_ip', s: 'absent', show: 'No static IP — DHCP only', from: 'ipam' },
        { f: 'voice_line', s: 'present', v: 'active', show: 'Active — unchanged', from: 'acct' }] } },
      'A773-9910': { who: 'Okafor, Nnamdi', where: '4417 Cedar Hollow Rd, Apt 2B', svc: { 'SVC-77121': [
        { f: 'internet_speed', s: 'present', v: '1000', show: '1000 Mbps (1 Gig)', from: 'acct' },
        { f: 'plan_code', s: 'present', v: 'INET-1G', show: 'INET-1G', from: 'bill' }] } },
      'A551-3380': { who: 'Chen, Mei', where: '77 Lakeside Ter', svc: { 'SVC-77122': [
        { f: 'modem_model', s: 'present', v: 'CM-900', show: 'CM-900', from: 'equip' },
        { f: 'modem_serial', s: 'unavailable', show: 'Serial field blank in register', from: 'equip' },
        { f: 'internet_speed', s: 'present', v: '500', show: '500 Mbps', from: 'acct' }] } },
      'A220-7745': { who: 'Delacroix, Marie', where: '310 Rue Verte, Unit 4', svc: { 'SVC-77123': [
        { f: 'voice_line', s: 'absent', show: 'No voice line', from: 'acct' },
        { f: 'voice_charge', s: 'present', v: 'VOICE-BASIC $24.99', show: 'VOICE-BASIC $24.99/mo still billing', from: 'bill' },
        { f: 'internet_speed', s: 'present', v: '300', show: '300 Mbps', from: 'acct' }] } },
      'A909-1123': { who: 'Thompson, Gary', where: '58 Birchwood Ln', svc: { 'SVC-77124': [
        { f: 'paperless', s: 'present', v: 'on', show: 'On', from: 'bill' },
        { f: 'autopay', s: 'present', v: 'on', show: 'On', from: 'bill' }] } },
      'A318-5567': { who: 'Nakamura, Yui', where: '9 Harbor View Ct', svc: { 'SVC-77125': [
        { f: 'internet_speed', s: 'present', v: '300', show: '300 Mbps', from: 'acct' },
        { f: 'plan_code', s: 'present', v: 'INET-300', show: 'INET-300', from: 'bill' }] } },
      'A447-8890': { who: 'Abbas, Omar', where: '2205 Quarry Rd', svc: { 'SVC-77126': [
        { f: 'static_ip', s: 'present', v: '1', show: '1 static IP listed', from: 'ipam-prev' },
        { f: 'internet_speed', s: 'present', v: '500', show: '500 Mbps', from: 'acct' }] } },
      'A662-4418': { who: 'Foster, Lena', where: '14 Ridgeback Way', svc: { 'SVC-77127': [
        { f: 'install_status', s: 'present', v: 'scheduled', show: 'Scheduled — not marked complete', from: 'disp' },
        { f: 'ont', s: 'present', v: 'ONT-G2', show: 'ONT-G2 on account', from: 'equip' },
        { f: 'internet_speed', s: 'present', v: '1000', show: '1000 Mbps (1 Gig)', from: 'acct' }] } },
      'A130-4471': { who: 'Patel, Arjun', where: '601 Willow Bend', svc: { 'SVC-77128': [
        { f: 'voice_line', s: 'absent', show: 'No voice line', from: 'acct' },
        { f: 'voice_charge', s: 'absent', show: 'No voice charge', from: 'bill' }] } },
      'A505-2210': { who: 'Ward, Eleanor', where: '33 Kestrel Park', svc: { 'SVC-77129': [
        { f: 'internet_speed', s: 'present', v: '500', show: '500 Mbps', from: 'acct' },
        { f: 'gateway_model', s: 'present', v: 'GW-AX3', show: 'GW-AX3', from: 'equip' }] } },
      'A388-0912': { who: 'Moreau, Luc', where: '7 Old Mill Row', svc: { 'SVC-77130': [
        { f: 'static_ip', s: 'present', v: '1', show: '1 static IP (/32)', from: 'ipam' }] } }
    }
  };

  var OP = { add: 'ADD', remove: 'REMOVE', change: 'CHANGE', keep: 'NO_CHANGE' };
  var ST = { present: 'PRESENT', absent: 'ABSENT', unavailable: 'UNAVAILABLE' };

  /* ---- the ONLY place that knows the raw fixture shape ---- */
  function FixtureWorkSource(raw) {
    raw = raw || RAW_BATCH_4471;
    var sources = raw.feeds.map(function (f) {
      return { source_id: f.id, label: f.name + ' (fixture)', kind: f.kind, as_of: f.at || null, available: f.available !== false, max_age_hours: f.max_age_hours == null ? null : f.max_age_hours };
    });
    var items = raw.orders.map(function (o) {
      var a = raw.accounts[o.acct] || {};
      return {
        work_item_id: o.item, work_order_id: o.wo, type: o.kind, title: o.title,
        customer: { display_name: a.who || null, account_number: o.acct },
        service: { service_id: o.svc, address: a.where || null },
        requested_at: o.asked, completed_at: o.done || null,
        notes: o.remark ? [{ text: o.remark, source_id: 'wo' }] : [],
        checks: o.lines.map(function (l, i) {
          return { check_id: o.item + '#' + (i + 1), attribute: l.f, label: l.name, action: OP[l.op],
            expected: l.to === undefined ? null : l.to, display_expected: l.show, required: l.required !== false };
        })
      };
    });
    function actualFor(item) {
      var a = raw.accounts[item.customer.account_number];
      var facts = (a && a.svc && a.svc[item.service.service_id]) || [];
      var out = {};
      facts.forEach(function (f) {
        out[f.f] = { attribute: f.f, status: ST[f.s], value: f.v === undefined ? null : f.v, display: f.show || null, source_id: f.from };
      });
      return out;
    }
    return Object.freeze({
      describe: function () { return { kind: 'FIXTURE', label: raw.batch.label, batch_id: raw.batch.id, connected: false, writes: false, as_of: raw.batch.exported, fixture: !!raw.batch.fixture }; },
      listWorkItems: function () { return JSON.parse(JSON.stringify(items)); },
      getActualState: function (item) { return actualFor(item); },
      getSources: function () { return JSON.parse(JSON.stringify(sources)); }
    });
  }

  /* Contract check — any future adapter must pass this before the UI will use it. */
  function validateWorkSource(src) {
    var errs = [];
    ['describe', 'listWorkItems', 'getActualState', 'getSources'].forEach(function (m) { if (!src || typeof src[m] !== 'function') errs.push('missing ' + m + '()'); });
    if (errs.length) return errs;
    var d = src.describe(); if (d.writes !== false) errs.push('R0 sources must declare writes:false');
    src.listWorkItems().forEach(function (w) {
      ['work_item_id', 'work_order_id', 'customer', 'service', 'checks'].forEach(function (k) { if (w[k] == null) errs.push(w.work_item_id + ' missing ' + k); });
      (w.checks || []).forEach(function (c) { if (['ADD', 'REMOVE', 'CHANGE', 'NO_CHANGE'].indexOf(c.action) < 0) errs.push(c.check_id + ' bad action ' + c.action); });
    });
    return errs;
  }

  /* Analyst adapter (Ask Replicant). Slice 1: NOT CONNECTED. A future local-analyst adapter replaces this. */
  function NullAnalyst() {
    return Object.freeze({
      status: function () { return { connected: false, label: 'NOT CONNECTED', reason: 'No local analyst in Slice 1. Verdicts come from deterministic rules.' }; },
      ask: function () { return Promise.resolve({ ok: false, code: 'ANALYST_NOT_CONNECTED', message: 'Local analyst not connected in Slice 1.' }); }
    });
  }

  var API = { RAW_BATCH_4471: RAW_BATCH_4471, FixtureWorkSource: FixtureWorkSource, validateWorkSource: validateWorkSource, NullAnalyst: NullAnalyst };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.ReplicantData = API;
})(typeof window !== 'undefined' ? window : globalThis);
