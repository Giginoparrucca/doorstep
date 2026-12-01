// Round 80 Phase 3 — Ops tab «AI models» box (PLAN_round80_ai_model_resilience.md).
// Shows the main and backup model, any announced retirement date, the latest
// events (daily checks, backup uses, warnings) and a button that emails a test
// alert to the admin addresses. Data: /api/admin-host-health actions
// ai_models_read / ai_models_test_alert (server admin check + audit log).
// Everything from the server is rendered with textContent; model ids, dates and
// codes are marked data-i18n-skip (values, not phrases).
(function (root) {
  'use strict';
  // eslint-disable-next-line no-undef
  const adminClient = () => (typeof sb !== 'undefined' ? sb : root.sb);
  const el = (tag, attrs, text) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v === true) e.setAttribute(k, ''); else if (v != null && v !== false) e.setAttribute(k, v); }
    if (text != null) e.textContent = text;
    return e;
  };
  const value = text => el('span', { 'data-i18n-skip': true, translate: 'no' }, text);
  async function call(action, f) {
    const { data } = await adminClient().auth.getSession();
    const token = data && data.session && data.session.access_token;
    if (!token) return { status: 401, body: {} };
    const r = await (f || root.fetch)('/api/admin-host-health', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ action }) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }
  const KIND = { check_ok: 'Daily check OK', check_failed: 'Daily check failed', backup_used: 'Backup model used', retirement_soon: 'Retirement announced' };

  function html() {
    return '<section id="aiModelsBox" class="card" style="padding:16px;margin-bottom:16px;border:1px solid var(--border);border-radius:12px;background:var(--white);">'
      + '<h3 style="margin:0 0 6px;font-size:1rem;">AI models</h3>'
      + '<div class="form-hint" style="font-size:0.8rem;color:var(--ink-soft);margin-bottom:8px;">Document scan, guest chat and the tax-rule reader. If the main model is retired or down, the backup answers and you get an email.</div>'
      + '<div id="aiModelsBody">Loading…</div>'
      + '<button type="button" id="aiModelsTest" class="btn btn-secondary btn-sm" style="margin-top:10px;min-height:40px;">Send a test alert email</button>'
      + '<div id="aiModelsMsg" role="status" style="font-size:0.8rem;margin-top:6px;"></div></section>';
  }
  async function load(f) {
    const body = document.getElementById('aiModelsBody'); if (!body) return;
    const btn = document.getElementById('aiModelsTest');
    if (btn && !btn.dataset.wired) { btn.dataset.wired = '1'; btn.addEventListener('click', () => testAlert(f)); }
    const out = await call('ai_models_read', f).catch(() => ({ status: 0, body: {} }));
    body.textContent = '';
    if (out.status !== 200) { body.append(el('div', { style: 'color:#b03939;' }, 'AI model status unavailable.')); return; }
    const d = out.body;
    const list = el('div', { style: 'display:grid;gap:4px;font-size:0.85rem;' });
    for (const m of d.models || []) {
      if (!m.role) continue;
      const row = el('div');
      row.append(el('b', null, m.role === 'primary' ? 'Main model' : 'Backup model'), document.createTextNode(': '), value(m.label + ' (' + m.id + ')'));
      if (m.retires) { row.append(document.createTextNode(' · '), el('span', { style: 'color:#b03939;' }, 'Retires on'), document.createTextNode(' '), value(m.retires)); }
      list.append(row);
    }
    body.append(list);
    const events = Array.isArray(d.events) ? d.events : [];
    const t = el('table', { style: 'width:100%;margin-top:10px;font-size:0.8rem;border-collapse:collapse;' });
    const head = el('tr'); for (const h of ['When', 'Event', 'Model', 'Reason', 'Email']) head.append(el('th', { style: 'text-align:left;padding:4px;border-bottom:1px solid var(--border);' }, h));
    t.append(head);
    if (!events.length) { const tr = el('tr'); const td = el('td', { colspan: '5', style: 'padding:6px 4px;color:var(--ink-soft);' }, 'No events yet. The daily check runs at 04:00 UTC.'); tr.append(td); t.append(tr); }
    for (const e of events.slice(0, 15)) {
      const tr = el('tr', { 'data-ai-event': e.kind });
      const when = new Date(e.created_at);
      const cells = [value(isNaN(when) ? '' : when.toLocaleString('en-GB', { timeZone: 'Europe/Rome' })), el('span', { style: e.kind === 'check_ok' ? '' : 'color:#b03939;font-weight:600;' }, KIND[e.kind] || e.kind), value(e.model || ''), value(e.reason || ''), el('span', null, e.emailed ? 'Emailed' : '—')];
      for (const c of cells) { const td = el('td', { style: 'padding:4px;border-bottom:1px solid var(--border);' }); td.append(c); tr.append(td); }
      t.append(tr);
    }
    body.append(t);
  }
  async function testAlert(f) {
    const msg = document.getElementById('aiModelsMsg'), btn = document.getElementById('aiModelsTest');
    if (btn) btn.disabled = true;
    if (msg) { msg.style.color = 'var(--ink-soft)'; msg.textContent = 'Sending…'; }
    const out = await call('ai_models_test_alert', f).catch(() => ({ status: 0, body: {} }));
    if (btn) btn.disabled = false;
    if (!msg) return;
    msg.textContent = '';
    if (out.status === 200 && out.body.sent > 0) { msg.style.color = '#1d7a46'; msg.append(el('span', null, 'Test email sent to the admin addresses:'), document.createTextNode(' '), value(String(out.body.sent))); }
    else { msg.style.color = '#b03939'; msg.textContent = 'The test email could not be sent.'; }
  }
  root.AdminAiModels = { html, load, testAlert };
})(typeof window !== 'undefined' ? window : globalThis);
