/* Service change audit panel. Pure render. No network and no source writes. */
(function (root) {
  'use strict';
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var LABELS = { VERIFIED: 'VERIFIED', MISMATCH: 'MISMATCH', NEEDS_REVIEW: 'NEEDS REVIEW', READ_UNAVAILABLE: 'READ UNAVAILABLE', QUEUED: 'QUEUED', READING: 'READING', CHECKING: 'CHECKING' };
  var CLASS = { VERIFIED: 'rp-audit-verified', MISMATCH: 'rp-audit-mismatch', NEEDS_REVIEW: 'rp-audit-review', READ_UNAVAILABLE: 'rp-audit-unavailable', QUEUED: 'rp-audit-queued', READING: 'rp-audit-queued', CHECKING: 'rp-audit-queued' };

  function tally(items) {
    var counts = { total: items.length, queued: 0, reading: 0, checking: 0, verified: 0, mismatch: 0, needs_review: 0, read_unavailable: 0, reviewed: 0 };
    items.forEach(function (item) {
      if (item.state === 'QUEUED') counts.queued += 1;
      else if (item.state === 'READING') counts.reading += 1;
      else if (item.state === 'CHECKING') counts.checking += 1;
      else if (item.state === 'VERIFIED') counts.verified += 1;
      else if (item.state === 'MISMATCH') counts.mismatch += 1;
      else if (item.state === 'NEEDS_REVIEW') counts.needs_review += 1;
      else if (item.state === 'READ_UNAVAILABLE') counts.read_unavailable += 1;
      if (item.reviewed) counts.reviewed += 1;
    });
    return counts;
  }

  function visible(item, filter) {
    if (filter === 'all') return true;
    if (filter === 'verified') return item.state === 'VERIFIED';
    return item.state !== 'VERIFIED';
  }

  function facts(item) {
    var source = item.observed_facts || {};
    var parts = [];
    if (source.autopay) parts.push('autopay ' + source.autopay);
    if (source.recovery) parts.push('recovery ' + source.recovery);
    if (source.work_order && source.work_order.work_type) {
      parts.push(source.work_order.work_type + ' \u2014 ' + (source.work_order.status || ''));
    }
    return parts.length ? parts.join('; ') : 'No account facts were attached.';
  }

  function filterButton(id, label, current) {
    return '<button type="button" data-audit-filter="' + id + '" aria-pressed="' + (current === id ? 'true' : 'false') + '">' + label + '</button>';
  }

  function renderAudit(doc, options) {
    options = options || {};
    if (!doc || doc.writes !== false) {
      return '<p role="alert">This audit view is not marked read-only, so it was not shown.</p>';
    }
    var filter = options.filter || 'exceptions';
    var items = Array.isArray(doc.items) ? doc.items : [];
    var counts = tally(items);
    var shown = items.filter(function (item) { return visible(item, filter); });
    var current = null;
    shown.forEach(function (item) { if (item.work_item_id === options.selected) current = item; });
    if (!current) current = shown[0] || null;
    var done = counts.total - counts.queued - counts.reading - counts.checking;
    var html = '<p class="rp-audit-lead">No account, billing, or recovery changes are sent.</p>' +
      '<p class="rp-audit-lead">The snapshot comparator stays unknown because the read does not supply a billing fact time. Use the decision on this panel.</p>' +
      '<p id="rp-audit-progress">Batch progress: ' + done + ' finished of ' + counts.total + '. ' + counts.queued + ' queued.</p>' +
      '<dl class="rp-audit-counts">' +
      '<div><dt>Verified</dt><dd>' + counts.verified + '</dd></div>' +
      '<div><dt>Mismatch</dt><dd>' + counts.mismatch + '</dd></div>' +
      '<div><dt>Needs review</dt><dd>' + counts.needs_review + '</dd></div>' +
      '<div><dt>Read unavailable</dt><dd>' + counts.read_unavailable + '</dd></div>' +
      '<div><dt>Queued</dt><dd>' + counts.queued + '</dd></div>' +
      '<div><dt>Reviewed</dt><dd>' + counts.reviewed + '</dd></div></dl>' +
      '<p id="rp-bind-first" class="rp-audit-lead">Bind each item in Gaiia before it can be read.</p>' +
      '<div class="rp-audit-filters">' + filterButton('exceptions', 'Exceptions', filter) + filterButton('all', 'All', filter) + filterButton('verified', 'Verified', filter) +
      ' <button type="button" class="rp-btn rp-btn-sm" id="rp-audit-run">Run queued reads</button>' +
      ' <button type="button" class="rp-btn rp-btn-sm" id="rp-audit-show-snapshot">Show snapshot comparator</button></div>' +
      '<p id="rp-audit-status" role="status" aria-live="polite"></p>' +
      '<div class="rp-audit" data-selected="' + esc(current ? current.work_item_id : '') + '"><div class="rp-audit-list">';
    if (!shown.length) {
      html += '<p class="rp-empty">No exceptions. Verified items stay available under Verified.</p>';
    }
    shown.forEach(function (item) {
      var cls = CLASS[item.state] || 'rp-audit-queued';
      html += '<button type="button" class="rp-audit-item ' + cls + '" data-item="' + esc(item.work_item_id) + '"><b>' +
        esc(LABELS[item.state] || item.state) + '</b> <span>' + esc(item.display_name || ('Account ' + (item.account || ''))) +
        '</span><span>' + esc(item.expected_change || '') + '</span></button>';
    });
    html += '</div><div class="rp-audit-detail">';
    if (!current) {
      html += '<p>Select an item to inspect its evidence.</p>';
    } else {
      html += '<dl><dt>Account</dt><dd>' + esc(current.display_name || '') + ' · ' + esc(current.account || '') + '</dd>' +
        '<dt>Expected change</dt><dd>' + esc(current.expected_change || '') + '</dd>' +
        (current.observed_facts && current.observed_facts.work_order ? '<dt>Expected</dt><dd>' + esc(current.expected_change || '') + '</dd><dt>Observed</dt><dd>' + esc(current.observed_facts.work_order.work_type + ' \u2014 ' + current.observed_facts.work_order.status) + '</dd>' : '') +
        (current.reference ? '<dt>Reference</dt><dd>' + esc(current.reference) + '</dd>' : '') +
        '<dt>Observed state</dt><dd>' + esc(facts(current)) + '</dd>' +
        '<dt>Observed identity</dt><dd>' + esc(current.observed_identity || 'Not confirmed') + '</dd>' +
        '<dt>Decision</dt><dd>' + esc(LABELS[current.decision] || current.decision || 'Not decided') + '</dd>' +
        '<dt>Reason</dt><dd>' + esc(current.reason || '') + '</dd>' +
        '<dt>Evidence time</dt><dd>' + esc(current.evidence_at || 'No evidence saved') + '</dd>' +
        (current.certainty ? '<dt>Certainty</dt><dd>' + esc(current.certainty) + '</dd>' : '') +
        '<dt>Attempts</dt><dd>' + esc(current.attempt_count == null ? '' : current.attempt_count) + '</dd>' +
        (current.note ? '<dt>Note</dt><dd>' + esc(current.note) + '</dd>' : '') +
        '</dl>';
      (current.attempts || []).forEach(function (attempt) {
        html += '<p class="rp-faint">' + esc(attempt.outcome || attempt.phase || '') + ' · ' + esc(attempt.finished_at || attempt.started_at || '') + '</p>';
      });
      if (current.state === 'READ_UNAVAILABLE') html += '<button type="button" class="rp-btn rp-btn-sm" id="rp-audit-retry">Retry read</button> ';
      if (current.reviewed) html += '<p>Reviewed</p>';
      else html += '<button type="button" class="rp-btn rp-btn-sm" id="rp-audit-reviewed">Mark reviewed</button> ';
      html += '<label for="rp-audit-note">Note</label><textarea id="rp-audit-note" maxlength="1000">' + esc(current.note || '') + '</textarea>' +
        '<button type="button" class="rp-btn rp-btn-sm" id="rp-audit-save-note">Save note</button>';
    }
    html += '</div></div>';
    return html;
  }

  var API = { renderAudit: renderAudit };
  root.ReplicantAudit = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
