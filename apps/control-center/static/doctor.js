/* Checkup is observation-only; remediation requires preview and confirmation.
   READ AGAIN never POSTs. */
(function (root) {
  'use strict';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const headlines = {ATTENTION: 'A few things need your attention.', CHECK: 'A closer look would help.', LIMITED: 'Some answers are still missing.', CLEAR: 'No anomaly in the available evidence.'};
  const icons = {HIGH: '!', WARNING: '△', INFO: 'i'};

  function normalize(report) {
    if (report?.schema_version === 'DoctorReportV1' && report.read_only === true &&
        Object.hasOwn(headlines, report.overall) && Array.isArray(report.findings) && Array.isArray(report.checks)) {
      return report;
    }
    if (report?.read_only === true && report.doctor_contract && Array.isArray(report.findings)) {
      const overall = Object.hasOwn(headlines, report.severity) ? report.severity : 'LIMITED';
      return {
        schema_version: 'DoctorReportV1',
        read_only: true,
        overall,
        as_of: report.observed_at || '',
        basis: report.basis || 'Fresh fleet observation. Does not repair anything.',
        findings: report.findings.map(f => ({
          code: f.code,
          remediation: f.remediation,
          inference_status: f.inference_status,
          severity: f.severity,
          owner: f.owner,
          title: f.inferred_diagnosis || f.observed_fact || f.code,
          recommendation: f.suggested_operator_action || '',
          why: f.why || '',
          facts: [f.observed_fact].concat(f.missing_unverified || []).filter(Boolean),
        })),
        checks: Array.isArray(report.checks) ? report.checks : [],
      };
    }
    throw new Error('Invalid Doctor report');
  }

  function render(report) {
    const normalized = normalize(report);
    const rows = normalized.findings.map(f => {
      if (!Object.hasOwn(icons, f.severity) || !Array.isArray(f.facts)) throw new Error('Invalid finding');
      return `<article class="doctor-finding doctor-${f.severity.toLowerCase()}">
        <div class="doctor-finding-top"><span class="doctor-severity">${icons[f.severity]} ${f.severity}</span><span>${escape(f.owner)}</span></div>
        <h3>${escape(f.title)}</h3>
        <p class="doctor-next"><span>Next check</span> ${escape(f.recommendation)}</p>
        <details><summary>Evidence &amp; why it matters</summary>
          <p>${escape(f.why)}</p><ul>${f.facts.map(fact => `<li>${escape(fact)}</li>`).join('')}</ul>
          <code>${escape(f.code)}</code>
        </details>${actionFooter(f)}</article>`;
    });
    const alerts = rows.filter((_, i) => normalized.findings[i].severity !== 'INFO');
    const notes = rows.filter((_, i) => normalized.findings[i].severity === 'INFO');
    const counts = ['HIGH', 'WARNING', 'INFO'].map(s => `${normalized.findings.filter(f => f.severity === s).length} ${s === 'INFO' ? 'INFORMATIONAL' : s === 'WARNING' ? 'WARNINGS' : 'HIGH'}`);
    return `<div class="doctor-overview"><p class="doctor-eyebrow">THE LAB, AT A GLANCE</p>
      <h2>${headlines[normalized.overall]}</h2><p class="doctor-counts">${counts.join(' <span>·</span> ')}</p>
      <p class="doctor-time">Report read <time datetime="${escape(normalized.as_of)}">${escape(normalized.as_of)}</time></p></div>
      <div class="doctor-findings">${alerts.join('')}${notes.length ? `<details class="doctor-notes"><summary>Informational · ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}</summary><div class="doctor-findings">${notes.join('')}</div></details>` : ''}${!rows.length ? '<p class="doctor-clear">No rules found an anomaly. The evidence has limits; open coverage below.</p>' : ''}</div>
      <details class="doctor-coverage"><summary>Coverage &amp; limits · ${normalized.checks.length} recorded checks</summary>
        <p>${escape(normalized.basis)}</p><ul>${normalized.checks.map(c => `<li><strong>${escape(c.owner)}</strong> · ${escape(c.state)} - ${escape(c.detail)}${c.observed_at ? ` · <time datetime="${escape(c.observed_at)}">${escape(c.observed_at)}</time>` : ''}</li>`).join('')}</ul>
        <p>RUN CHECKUP observes. It does not repair or run inference. Repairs require preview and explicit confirmation.</p>
      </details>`;
  }

  function actionFooter(f) {
    const r = f.remediation || {classification: 'MANUAL_ACTION_REQUIRED'};
    const labels = ['REPAIR_AVAILABLE', 'VERIFY_AVAILABLE', 'MANUAL_ACTION_REQUIRED', 'READ_ONLY_RECHECK', 'NO_SAFE_REMEDIATION'];
    const label = labels.includes(r.classification) ? r.classification : 'MANUAL_ACTION_REQUIRED';
    const offered = (label === 'REPAIR_AVAILABLE' && r.id === 'REPAIR_ENGINE') ||
      (label === 'VERIFY_AVAILABLE' && r.id === 'VERIFY_INFERENCE');
    return `<footer class="doctor-next"><span>${escape(label.replaceAll('_', ' '))}</span>
      ${Array.isArray(r.blocked_checks) && r.blocked_checks.length ? `<p>Repair withheld. Check: ${r.blocked_checks.map(escape).join('; ')}.</p>` : ''}
      ${typeof r.policy_evidence_reason === 'string' ? `<p>Policy evidence: ${escape(r.policy_evidence_reason)}</p>` : ''}
      ${f.inference_status ? `<p>Inference: ${escape(f.inference_status)}</p>` : ''}
      ${offered ? `<button class="btn" data-doctor-action="${escape(r.id)}" data-node="${escape(r.node)}" data-fingerprint="${escape(r.fingerprint)}">${r.id === 'REPAIR_ENGINE' ? 'PREVIEW REPAIR' : 'VERIFY INFERENCE'}</button>` : ''}</footer>`;
  }

  function renderPreview(p) {
    const rows = [['Node', p.node], ['Observed state', p.observed_state], ['Desired state', p.desired_state],
      ['Desired model/profile', p.desired_model], ['Operation', p.operation], ['Why allowed', p.allowed_because],
      ['Expected change', p.expected_change], ['Verification afterward', p.verification]];
    return `<article class="doctor-finding"><h3>${p.remediation_id === 'REPAIR_ENGINE' ? 'REPAIR ENGINE' : 'VERIFY INFERENCE'} — Preview</h3>
      ${rows.map(([k,v]) => `<p><strong>${escape(k)}</strong>: ${escape(v)}</p>`).join('')}
      <p>Doctor run: ${escape(p.doctor_run_id)} · Finding: ${escape(p.finding_code)}</p>
      <details><summary>Authorization evidence checked again at confirmation</summary><pre>${escape(JSON.stringify(p.authorization_evidence, null, 2))}</pre></details>
      <p>No action has run. This preview expires in ${escape(p.expires_in_seconds)} seconds.</p>
      <button class="btn" data-doctor-confirm="true">CONFIRM ${p.remediation_id === 'REPAIR_ENGINE' ? 'REPAIR ENGINE' : 'VERIFY INFERENCE'}</button>
      <button class="btn" data-doctor-cancel="true">CANCEL</button></article>`;
  }

  function renderResult(result) {
    return `<article class="doctor-finding"><h3>${escape(result.status)}</h3>
      <p>Inference: ${escape(result.inference_status || 'UNKNOWN')}</p>
      ${[['BEFORE', result.before], ['ACTION', result.action], ['AFTER', result.after], ['Verification', result.checks]].map(([k,v]) =>
        `<details><summary>${k}</summary><pre>${escape(JSON.stringify(v, null, 2))}</pre></details>`).join('')}
      <p>Resolved findings: ${escape((result.resolved_findings || []).join(', ') || 'None')}</p></article>` +
      (result.report ? render(result.report) : '<p>Fresh checkup unavailable. Run a new checkup; no resolution is claimed.</p>');
  }

  async function read(fetcher) {
    const response = await fetcher('/api/doctor', {method: 'GET', cache: 'no-store'});
    if (!response.ok) throw new Error('Doctor read unavailable');
    return response.json();
  }

  function ownsDoctorButton(open) {
    if (!open) return false;
    if (typeof open.getAttribute !== 'function') return true;
    const controls = open.getAttribute('aria-controls');
    return !controls || controls === 'doctor-dialog';
  }

  function mount(doc, fetcher) {
    const dialog = doc.getElementById('doctor-dialog');
    const open = doc.getElementById('btn-doctor');
    const again = doc.getElementById('doctor-read');
    const run = doc.getElementById('doctor-run');
    const close = doc.getElementById('doctor-close');
    const body = doc.getElementById('doctor-report');
    const status = doc.getElementById('doctor-status');
    if (!dialog || !open || !ownsDoctorButton(open)) return;
    if (open.dataset && open.dataset.nationBound === 'doctor') return;
    if (open.dataset) open.dataset.nationBound = 'doctor';
    let busy = false;
    let poll = null;
    let preview = null;

    async function remediationPost(path, payload) {
      const response = await fetcher('/api/nation/doctor/remediation/' + path,
        {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Action refused. Run a new checkup.');
      return data;
    }

    body.addEventListener('click', async event => {
      const target = event.target?.closest?.('button');
      if (!target || busy) return;
      if (target.dataset.doctorCancel) { preview = null; await refresh(); return; }
      if (!target.dataset.doctorAction && !target.dataset.doctorConfirm) return;
      setBusy(true);
      try {
        if (target.dataset.doctorConfirm) {
          if (!preview) throw new Error('Preview expired. Run a new checkup.');
          const p = preview;
          preview = null;
          status.textContent = 'Running the confirmed action once, then checking fresh evidence.';
          const result = await remediationPost('confirm', {node: p.node, remediation_id: p.remediation_id,
            fingerprint: p.fingerprint, confirmation_token: p.confirmation_token, confirmed: true});
          body.innerHTML = renderResult(result);
          status.textContent = result.status;
        } else {
          status.textContent = 'Checking current evidence. No action has run.';
          preview = await remediationPost('preview', {node: target.dataset.node,
            remediation_id: target.dataset.doctorAction, fingerprint: target.dataset.fingerprint});
          body.innerHTML = renderPreview(preview);
          status.textContent = 'Preview ready. Explicit confirmation required.';
        }
      } catch (err) {
        preview = null;
        status.textContent = err.message;
        body.innerHTML = '<p class="doctor-read-error">Action could not be verified or was refused. Use RUN CHECKUP to inspect fresh evidence. Do not repeat an action whose outcome is unknown.</p>';
      } finally { setBusy(false); }
    });

    function stopPoll() {
      if (poll) {
        clearInterval(poll);
        poll = null;
      }
    }

    function setBusy(value) {
      busy = value;
      if (again) again.disabled = value;
      if (run) run.disabled = value;
      body.setAttribute('aria-busy', value ? 'true' : 'false');
    }

    async function refresh() {
      if (busy) return;
      preview = null;
      setBusy(true);
      status.textContent = 'Reading stored evidence. No new probes.';
      try {
        const report = await read(fetcher);
        body.innerHTML = render(report);
        status.textContent = 'Stored report ready. ' + headlines[normalize(report).overall];
      } catch (_) {
        body.innerHTML = '<p class="doctor-read-error">Doctor could not read stored evidence. Check Control Center availability and try READ AGAIN. Lab state is unknown.</p>';
        status.textContent = 'Doctor unavailable. Lab state is unknown.';
      } finally {
        setBusy(false);
      }
    }

    async function showRun(payload) {
      if (payload.state === 'RUNNING' || payload.state === 'QUEUED') {
        const id = escape(payload.run_id || '');
        body.innerHTML = `<div class="doctor-overview"><p class="doctor-eyebrow">CHECKUP</p>
          <h2>Checkup running</h2>
          <p class="doctor-time">Observing the fleet. Does not repair anything. run_id=${id}</p></div>`;
        status.textContent = 'Checkup running. Observing 4 nodes.';
        return;
      }
      if (payload.state === 'COMPLETE' && payload.latest_report) {
        body.innerHTML = render(payload.latest_report);
        const n = normalize(payload.latest_report);
        const high = n.findings.filter(f => f.severity === 'HIGH').length;
        const warn = n.findings.filter(f => f.severity === 'WARNING').length;
        const info = n.findings.filter(f => f.severity === 'INFO').length;
        status.textContent = 'Checkup complete. ' + high + ' HIGH · ' + warn + ' WARNINGS · ' + info + ' INFO';
        return;
      }
      if (payload.state === 'ERROR') {
        const code = escape(payload.error_code || 'DOCTOR_RUN_FAILED');
        const prior = payload.latest_report_run_id
          ? ` Last successful report is from run ${escape(payload.latest_report_run_id)}.`
          : ' No prior successful report.';
        body.innerHTML = `<p class="doctor-read-error">Checkup failed (${code}).${prior} This run did not produce that report.</p>`;
        status.textContent = 'Checkup error. Last successful report retained if present.';
      }
    }

    async function pollRun() {
      try {
        const response = await fetcher('/api/nation/doctor/run', {method: 'GET', cache: 'no-store'});
        if (!response.ok) {
          stopPoll();
          setBusy(false);
          status.textContent = 'Checkup status unavailable.';
          return;
        }
        const payload = await response.json();
        await showRun(payload);
        if (payload.state === 'COMPLETE' || payload.state === 'ERROR' || payload.state === 'IDLE') {
          stopPoll();
          setBusy(false);
        }
      } catch (_) {
        stopPoll();
        setBusy(false);
        status.textContent = 'Checkup status unavailable.';
      }
    }

    async function startCheckup() {
      if (busy) return;
      setBusy(true);
      status.textContent = 'Starting read-only checkup.';
      try {
        const response = await fetcher('/api/nation/doctor/run', {method: 'POST'});
        const payload = await response.json();
        if (response.status === 409) {
          status.textContent = 'Checkup already running.';
          await showRun(payload);
          poll = setInterval(pollRun, 1000);
          return;
        }
        if (!response.ok) throw new Error('start failed');
        await showRun(payload);
        poll = setInterval(pollRun, 1000);
      } catch (err) {
        setBusy(false);
        body.innerHTML = '<p class="doctor-read-error">Could not start checkup. Nothing was repaired.</p>';
        status.textContent = 'Checkup not started.';
      }
    }

    open.addEventListener('click', () => {
      const other = doc.getElementById('nation-activity-dialog');
      if (other && other.open && typeof other.close === 'function') other.close();
      if (!dialog.open) dialog.showModal();
      refresh();
    });
    if (again) again.addEventListener('click', refresh);
    if (run) run.addEventListener('click', startCheckup);
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      stopPoll();
      setBusy(false);
      if (typeof open.focus === 'function') open.focus();
    });
  }
  const api = {render, read, mount, normalize, renderPreview, renderResult};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.AINationDoctor = api;
    const trigger = document.getElementById('btn-doctor');
    if (trigger && trigger.getAttribute('aria-controls') === 'doctor-dialog') {
      mount(document, (...args) => fetch(...args));
    }
  }
})(globalThis);
