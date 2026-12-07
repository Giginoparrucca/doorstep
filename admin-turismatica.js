// Round 81 Phase 4 — Ops «Turismatica reminder» box (PLAN_round81_umbria_turismatica.md).
// Lists the Umbria properties with the last month their monthly reminder was sent,
// and a «Send test» button per property that emails ONLY that property's owner
// (a test: records nothing, ignores activity). Data: /api/admin-host-health actions
// turismatica_reminder_read / turismatica_reminder_test (server admin check + audit).
// Server values are rendered with textContent; names, months and dates are values
// (data-i18n-skip).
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
  async function call(body, f) {
    const { data } = await adminClient().auth.getSession();
    const token = data && data.session && data.session.access_token;
    if (!token) return { status: 401, body: {} };
    const r = await (f || root.fetch)('/api/admin-host-health', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }
  function html() {
    return '<section id="turismaticaBox" class="card" style="padding:16px;margin-bottom:16px;border:1px solid var(--border);border-radius:12px;background:var(--white);">'
      + '<h3 style="margin:0 0 6px;font-size:1rem;">Turismatica reminder (Umbria)</h3>'
      + '<div style="font-size:0.8rem;color:var(--ink-soft);margin-bottom:8px;">On the 1st of each month, hosts with guests in the previous month get an email: upload one file per day in date order and submit the month by the 5th.</div>'
      + '<div id="turismaticaBody">Loading…</div><div id="turismaticaMsg" role="status" style="font-size:0.8rem;margin-top:6px;"></div></section>';
  }
  async function load(f) {
    const body = document.getElementById('turismaticaBody'); if (!body) return;
    const out = await call({ action: 'turismatica_reminder_read' }, f).catch(() => ({ status: 0, body: {} }));
    body.textContent = '';
    if (out.status !== 200) { body.append(el('div', { style: 'color:#b03939;' }, 'Reminder status unavailable.')); return; }
    const props = out.body.properties || [];
    if (!props.length) { body.append(el('div', { style: 'color:var(--ink-soft);font-size:0.85rem;' }, 'No properties in Umbria.')); return; }
    for (const p of props) {
      const row = el('div', { 'data-turismatica-property': p.id, style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--border);font-size:0.85rem;' });
      const info = el('div', { style: 'flex:1;min-width:180px;' });
      info.append(el('b', null, ''), document.createTextNode(''));
      info.firstChild.append(value(p.name || p.id));
      info.append(document.createTextNode(' · '), el('span', null, 'Last reminder'), document.createTextNode(': '), p.last_month ? value(p.last_month.slice(0, 7)) : el('span', null, 'never'));
      const btn = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', 'data-turismatica-test': p.id, style: 'min-height:36px;' }, 'Send test');
      btn.addEventListener('click', () => test(p.id, btn, f));
      row.append(info, btn); body.append(row);
    }
  }
  async function test(id, btn, f) {
    const msg = document.getElementById('turismaticaMsg');
    btn.disabled = true; if (msg) { msg.style.color = 'var(--ink-soft)'; msg.textContent = 'Sending…'; }
    const out = await call({ action: 'turismatica_reminder_test', property_id: id }, f).catch(() => ({ status: 0, body: {} }));
    btn.disabled = false; if (!msg) return;
    if (out.status === 200 && out.body.sent === 1) { msg.style.color = '#1d7a46'; msg.textContent = 'Test reminder sent to this property’s owner.'; }
    else { msg.style.color = '#b03939'; msg.textContent = 'The test reminder could not be sent.'; }
  }
  root.AdminTurismatica = { html, load, test };
})(typeof window !== 'undefined' ? window : globalThis);
