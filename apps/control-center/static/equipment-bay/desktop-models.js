/* AI NATION — Desktop manual model selection (Inkling R0).
 *
 * Operator surface for the accepted REINS lifecycle on the Desktop machine:
 * Inkling 2 Mini SQ-10 (Strata, owned profile) and the existing Qwen production
 * model. It adds no inference controller; every action is forwarded by the
 * Control Center to REINS /engine/start, /engine/stop, /engine/status and
 * /models, and success is only reported after a fresh identity check.
 *
 * Nothing here is invented: availability is REINS deployment truth, READY is
 * REINS's observation, and runtime families are declared by the reviewed
 * profiles (Inkling is Strata, never LLAMA_CPP_CUDA).
 *
 * Pure render helpers are exported for the node tests; the page logic runs only
 * when the section is present.
 */

export const NODE = 'DESKTOP';

export function escapeText(s) {
  return String(s ?? 'Unknown').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export const runtimeLabel = row => row?.backend_display || 'not reported';
export const contextLabel = row => (Number.isInteger(row?.context)
  ? `${row.context.toLocaleString('en-US')} tokens` : 'context not reported');

/* The runtime actually serving: match the observed profile (or the served
   model identity) to a target, so a running Inkling is not labelled with the
   REINS profile's llama_cpp launch-compatibility backend. */
export function observedRuntime(doc) {
  const o = doc?.observed || {};
  const targets = doc?.targets || [];
  const byProfile = targets.find(t => t.profile_id && t.profile_id === o.profile_id);
  if (byProfile) return runtimeLabel(byProfile);
  const served = o.model_ids || [];
  const byIdentity = targets.find(t => t.model_identity && served.includes(t.model_identity));
  if (byIdentity) return runtimeLabel(byIdentity);
  return o.runtime || o.backend || 'not reported';
}

export function modelIdentity(doc) {
  const o = doc?.observed || {};
  const targets = doc?.targets || [];
  if (!o.profile_id && !(o.model_ids || []).length) return null;
  const row = targets.find(t => t.profile_id === o.profile_id)
    || targets.find(t => t.model_identity && (o.model_ids || []).includes(t.model_identity));
  return {
    label: (row && row.model_identity) || (o.model_ids || [])[0] || o.profile_id || null,
    profile: o.profile_id || null,
  };
}

export function canSelect(row) {
  return !!row && row.availability === 'SELECTABLE' && row.current !== true;
}

export function canStop(doc) {
  const o = doc?.observed || {};
  return o.owned === true
    && (o.state === 'READY' || o.healthy === true || o.state === 'STARTING' || o.state === 'LOADING');
}

function fact(label, value, small) {
  return `<div><small>${escapeText(label)}</small><p>${escapeText(value)}</p>` +
    (small ? `<small>${escapeText(small)}</small>` : '') + '</div>';
}

export function render(doc) {
  const e = escapeText;
  const o = doc?.observed || {};
  const who = modelIdentity(doc);
  const runtime = observedRuntime(doc);
  const ownership = o.owned === true ? 'REINS owned'
    : `Not established${o.ownership_reason ? ` — ${o.ownership_reason}` : ''}`;
  const rows = doc?.targets || [];
  const errors = doc?.errors || [];

  const facts = `<div class="facts">` +
    fact('CURRENT MODEL', who?.label || 'No model reported',
      [who?.profile, o.state, runtime].filter(Boolean).join(' · ')) +
    fact('OWNERSHIP', ownership,
      [o.pid != null ? `PID ${o.pid}` : 'PID not reported',
        o.context != null ? `${o.context} tokens reported` : 'context not reported'].join(' · ')) +
    fact('LAST ERROR', o.last_error || 'none',
      o.busy ? `REINS reports busy: ${o.busy_reason || 'reason not reported'}` : 'REINS lifecycle state') +
    `</div>`;

  const body = rows.map(row => {
    const action = row.current
      ? '<span class="muted">serving</span>'
      : canSelect(row)
        ? `<button data-dm-select="${e(row.key)}">Select</button>`
        : '—';
    return `<tr data-target="${e(row.key)}"><td>${e(row.display_name)}` +
      `<small>${e(row.profile_id)} · ${e(row.model_identity)}</small></td>` +
      `<td>${e(runtimeLabel(row))}<small>${e(row.runtime_display || 'runtime not reported')}</small></td>` +
      `<td>${e(contextLabel(row))}</td>` +
      `<td><span class="badge ${e(row.availability)}">${e(row.availability)}</span>` +
      `<small>${e(row.reason || 'REINS lists this profile')}</small></td>` +
      `<td>${action}</td></tr>`;
  }).join('');

  const stop = `<div class="actions"><button data-dm-stop="1"` +
    (canStop(doc) ? '' : ' disabled') + `>Stop Desktop model</button>` +
    `<span class="muted">${e(doc?.note || '')}</span></div>`;

  const errorBlock = errors.length
    ? `<div class="notice error">${errors.map(x => e(`${x.code}: ${x.detail}`)).join('\n')}</div>`
    : '';

  return errorBlock + `<section><h2>Desktop · manual selection</h2>` + facts +
    `<table><thead><tr><th>Model / profile</th><th>Runtime</th><th>Context</th>` +
    `<th>Availability</th><th>Action</th></tr></thead><tbody>${body}</tbody></table>` +
    stop + `</section>`;
}

export function checksHtml(result) {
  const checks = result?.checks || [];
  if (!checks.length) return '';
  return '<div class="notice">' + checks.map(c =>
    `${c.ok ? '✓' : '✗'} ${escapeText(c.name)} — ${escapeText(c.detail)}`).join('\n') + '</div>';
}

/* ------------------------------------------------------------------ page */
if (typeof document !== 'undefined' && document.querySelector('#desktop-models')) {
  const root = document.querySelector('#desktop-models');
  const content = root.querySelector('#dm-content');
  const statusEl = root.querySelector('#dm-status');
  let busy = false;

  const note = (text, error = false) => {
    if (!statusEl) return;
    statusEl.className = 'notice' + (error ? ' error' : '');
    statusEl.textContent = text;
  };

  async function call(suffix, body) {
    const response = await fetch(`/api/nodes/${NODE}/desktop-models${suffix}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(body ? 620000 : 20000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = data && data.detail !== undefined ? data.detail : data;
      const text = typeof detail === 'string' ? detail
        : detail && typeof detail === 'object'
          ? `${detail.code || 'ERROR'} — ${detail.detail || JSON.stringify(detail)}`
          : `physical request failed (HTTP ${response.status})`;
      throw new Error(text);
    }
    return data;
  }

  async function refresh() {
    if (busy) return;
    try {
      const doc = await call('');
      content.innerHTML = render(doc);
    } catch (error) {
      content.innerHTML = '';
      note('Desktop model state unavailable. ' + error.message, true);
    }
  }

  root.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-dm-select],[data-dm-stop]');
    if (!button || busy) return;
    busy = true;
    root.querySelectorAll('button').forEach(b => { b.disabled = true; });
    const target = button.getAttribute('data-dm-select');
    note(target ? `Requesting ${target} through REINS…` : 'Requesting a verified stop…');
    try {
      const result = target
        ? await call('/select', { target })
        : await call('/stop', {});
      if (result.snapshot) content.innerHTML = render(result.snapshot);
      note((result.note || (result.verified ? 'REINS verified the requested state.'
        : 'REINS did not verify the requested state.')) + '\n' + checksHtml(result).replace(/<[^>]+>/g, ''),
        result.verified !== true);
    } catch (error) {
      note('Not verified: ' + error.message, true);
    } finally {
      busy = false;
      await refresh();
    }
  });

  refresh();
}
