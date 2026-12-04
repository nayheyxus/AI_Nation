/* AI NATION Aero — Native R3 (Grok) · machine-card model controls (presentation + operator confirmation).
 *
 * Fills the fleet slot on each machine card with one plain control: Running / Stopped / Loading / Busy /
 * Unavailable, a Start or Stop button where Control Center's REINS operations API allows it, and an
 * expander with profile selection and technical facts. Every action is confirmed by the operator, and
 * active work is listed first. The harness forwards to Control Center; nothing here touches a process.
 */
(function () {
  'use strict';
  const A = (window.AINA = window.AINA || {});
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const st = { view: null, open: new Set(), profiles: {}, ops: {}, err: null };
  const H = { 'content-type': 'application/json', 'x-aero-operator': '1' };
  async function api(path, opts) {
    const res = await fetch(path, Object.assign({ headers: H }, opts || {}));
    let body = null; try { body = await res.json(); } catch (e) { body = {}; }
    if (!res.ok) throw Object.assign(new Error((body && body.error) || `HTTP ${res.status}`), { status: res.status, body });
    return body;
  }
  const WORD = {
    resident: ['Running', 'run'], busy: ['Busy', 'busy'], loading: ['Loading', 'load'], 'model stopped': ['Stopped', 'stop'],
    'auth required': ['Needs sign-in', 'warn'], 'endpoint unavailable': ['Unavailable', 'off'], unverified: ['Unavailable', 'off']
  };
  function word(h) {
    if (!h) return ['…', 'off'];
    const op = st.ops[h.host];
    if (op && !op.done) return [op.action === 'stop' ? 'Stopping…' : 'Loading…', 'load'];
    if (h.lifecycle && (h.lifecycle.engine === 'STARTING' || h.lifecycle.engine === 'LOADING')) return ['Loading', 'load'];
    if (h.lifecycle && h.lifecycle.engine === 'STOPPED') return ['Stopped', 'stop'];
    return WORD[h.availability] || ['Unavailable', 'off'];
  }
  const tech = () => document.documentElement.classList.contains('tech');
  function control(h) {
    const [w, cls] = word(h);
    const l = h.lifecycle;
    const op = st.ops[h.host];
    const busyOp = op && !op.done;
    let btn = '';
    if (h.management === 'reins' && l && !busyOp) {
      if (l.controls.stop.allowed) btn = `<button type="button" class="fc-btn stop" data-fleet-act="stop" data-fleet-node="${h.host}" title="${esc(l.controls.stop.reason)}">Stop</button>`;
      else if (l.controls.start.allowed) btn = `<button type="button" class="fc-btn" data-fleet-act="start" data-fleet-node="${h.host}" title="${esc(l.controls.start.reason)}">Start</button>`;
    }
    const sub = h.management === 'external' ? 'Externally managed · conversation only'
      : h.management === 'reins' ? (l && l.loadedModelDisplay ? l.loadedModelDisplay : (l && l.engine === 'STOPPED' ? 'Model unloaded · machine and REINS still running' : ''))
      : h.management === 'direct' ? 'Operator managed · no Start/Stop' : 'No lifecycle interface';
    const prof = st.profiles[h.host];
    const canSwitch = h.management === 'reins' && l && l.controls.switch.allowed && !busyOp;
    const more = `<details class="fc-more" data-fleet-more="${h.host}" ${st.open.has(h.host) ? 'open' : ''}><summary>Model &amp; details</summary>
      ${h.management === 'reins' && l && l.reins === 'AUTHENTICATED' ? `
        <div class="fc-row"><label>Profile <select data-fleet-profile="${h.host}" ${canSwitch ? '' : 'disabled'}>${prof && prof.profiles ? prof.profiles.map((p) => `<option value="${esc(p.id)}" ${p.current ? 'selected' : ''} ${p.selectable ? '' : 'disabled'}>${esc(p.name)}${p.selectable ? '' : ' (not selectable)'}</option>`).join('') : '<option>loading…</option>'}</select></label>
        <button type="button" class="fc-btn ghost" data-fleet-act="switch" data-fleet-node="${h.host}" ${canSwitch ? '' : `disabled title="${esc(l ? l.controls.switch.reason : '')}"`}>Switch</button></div>` : ''}
      <p class="fc-note">${esc(h.limitation || (l ? (l.controls.stop.allowed ? l.controls.stop.reason : l.controls.start.reason) : ''))}</p>
      ${l ? `<p class="fc-tech mono">REINS ${esc(l.reins)} · engine ${esc(l.engine)}${l.pid ? ` · pid ${l.pid}` : ''} · ownership ${esc(l.ownership)}${l.loadedModel ? ` · ${esc(l.loadedModel)}` : ''}${l.endpoint ? ` · ${esc(l.endpoint)}` : ''}${l.busy ? ` · busy: ${esc(l.busyReason || '')}` : ''}</p>` : ''}
      ${h.activeWork && h.activeWork.length ? `<p class="fc-warn">${h.activeWork.map((x) => esc(x.note)).join('<br>')}</p>` : ''}
      ${op ? `<p class="fc-tech mono">last action: ${esc(op.action)} · ${esc(op.state || '')}${op.detail ? ' · ' + esc(op.detail) : ''}</p>` : ''}
    </details>`;
    return `<div class="fc-main"><span class="fc-state fc-${cls}"><i></i>${esc(w)}</span><span class="fc-sub">${esc(sub)}</span>${btn}</div>${more}`;
  }
  function fill() {
    if (!st.view) return;
    document.querySelectorAll('[data-fleet-host]').forEach((el) => {
      const h = st.view.hosts.find((x) => x.host === el.dataset.fleetHost);
      if (!h) return;
      const html = control(h);
      if (el.__html !== html) { el.innerHTML = html; el.__html = html; }
    });
    document.querySelectorAll('[data-fleet-word]').forEach((el) => {
      const h = st.view.hosts.find((x) => x.host === el.dataset.fleetWord);
      if (h) { const w = word(h)[0]; if (el.textContent !== w) el.textContent = w; }
    });
  }
  async function refresh(force) {
    try { st.view = await api('/api/fleet' + (force ? '?force=1' : '')); st.err = null; } catch (e) { st.err = e.message; }
    fill();
  }
  async function loadProfiles(node) {
    try { st.profiles[node] = await api(`/api/fleet/${node}/profiles`); } catch (e) { st.profiles[node] = { profiles: [] }; }
    fill();
  }

  /* ---- operator confirmation (Aero modal, not a browser prompt) ---- */
  function confirmBox(title, lines, okLabel, danger) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'fc-modal';
      wrap.innerHTML = `<div class="fc-card" role="dialog" aria-modal="true"><h3>${esc(title)}</h3>${lines.map((l) => `<p class="${l.warn ? 'fc-warn' : ''}">${esc(l.text || l)}</p>`).join('')}
        <div class="fc-foot"><button type="button" class="fc-btn ghost" data-r="0">Cancel</button><button type="button" class="fc-btn ${danger ? 'stop' : ''}" data-r="1">${esc(okLabel)}</button></div></div>`;
      wrap.addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (b || e.target === wrap) { wrap.remove(); resolve(!!(b && b.dataset.r === '1')); } });
      document.body.appendChild(wrap);
      wrap.querySelector('[data-r="0"]').focus();
    });
  }
  async function act(node, action) {
    const h = st.view && st.view.hosts.find((x) => x.host === node);
    const modelId = action === 'switch' ? (document.querySelector(`[data-fleet-profile="${node}"]`) || {}).value : null;
    let pre;
    try { pre = await api(`/api/fleet/${node}/preflight?action=${action}`); } catch (e) { return confirmBox('Not available', [e.message], 'OK'); }
    if (!pre.supported || !pre.allowed) return confirmBox('Not available', [pre.reason], 'OK');
    const name = h ? h.name : node;
    const verb = action === 'stop' ? `Stop the model on ${name}?` : action === 'start' ? `Start the model on ${name}?` : `Switch ${name} to ${modelId}?`;
    const lines = [action === 'stop'
      ? `${pre.loadedModel || 'The model'} will be unloaded to free memory. The machine and its REINS service keep running. It will not restart by itself.`
      : action === 'start' ? 'REINS starts its configured model and Aero waits until it is verified ready.' : 'REINS unloads the current model and loads the chosen approved profile.'];
    if (pre.activeWork.length) pre.activeWork.forEach((w) => lines.push({ text: 'Active work: ' + w.note, warn: true }));
    else lines.push('No active work found in this app.');
    if (action !== 'start') lines.push({ text: pre.foreignWorkNote, warn: false });
    if (!(await confirmBox(verb, lines, action === 'stop' ? 'Stop model' : action === 'start' ? 'Start model' : 'Switch', action !== 'start'))) return;
    const send = async (ack) => api(`/api/fleet/${node}/${action}`, { method: 'POST', body: JSON.stringify({ confirm: true, acknowledgeActiveWork: ack, modelId }) });
    let r;
    try { r = await send(pre.activeWork.length > 0); } catch (e) {
      if (e.body && e.body.needsAcknowledge) {
        const again = await confirmBox('Interrupt active work?', (e.body.preflight.activeWork || []).map((w) => ({ text: w.note, warn: true })), 'Interrupt and continue', true);
        if (!again) return;
        try { r = await send(true); } catch (e2) { return confirmBox('Refused', [e2.message], 'OK'); }
      } else return confirmBox('Refused', [e.message], 'OK');
    }
    st.ops[node] = { action, id: r.operationId, state: 'RUNNING', done: false };
    fill(); follow(node);
  }
  async function follow(node) {
    const op = st.ops[node];
    if (!op || !op.id) { op && (op.done = true); return refresh(true); }
    try {
      const o = await api(`/api/fleet/operations/${op.id}`);
      op.state = o.state; op.detail = o.detail || o.reason || (o.result && o.result.summary) || null;
      op.done = ['COMPLETE', 'FAILED', 'REFUSED'].includes(String(o.state || '').toUpperCase());
    } catch (e) { op.detail = e.message; }
    fill();
    if (!op.done) return setTimeout(() => follow(node), 2500);
    setTimeout(() => refresh(true), 1500);
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fleet-act]');
    if (b) { e.preventDefault(); e.stopPropagation(); return act(b.dataset.fleetNode, b.dataset.fleetAct); }
  }, true);
  document.addEventListener('toggle', (e) => {
    const d = e.target.closest && e.target.closest('[data-fleet-more]');
    if (!d) return;
    const n = d.dataset.fleetMore;
    if (d.open) { st.open.add(n); if (!st.profiles[n]) loadProfiles(n); } else st.open.delete(n);
  }, true);
  new MutationObserver(() => fill()).observe(document.documentElement, { childList: true, subtree: true });
  A.fleetUI = { refresh, state: st };
  refresh(false);
  setInterval(() => refresh(false), 10000);
  void tech;
})();
