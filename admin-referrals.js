// Round 84 Phase 3 — admin «Referral» box (PLAN_round84_referrals.md), in Ops.
// Every referral: who referred, the requesting person (name, e-mail, phone),
// status (requested → invited → registered → qualified | rejected), the date of
// the qualifying automatic filing, and the 2 + 2 months (banked / applied /
// void). «Rifiuta» needs a written reason (an in-page form, no native prompt)
// and voids the banked months. Data: /api/admin-host-health actions
// referrals_list / referrals_reject / referrals_retry (server admin check + admin log).
// Round 88: each qualified referral shows its two e-mails and «Retry» on a failed
// or no-address one.
// Every server value is set with textContent and marked data-i18n-skip.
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
  const value = text => el('span', { 'data-i18n-skip': true, translate: 'no' }, text == null || text === '' ? '—' : String(text));
  const fmt = iso => iso ? new Date(iso).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
  const STATUS = { requested: ['Request received', '#EFF8FF', '#175CD3'], invited: ['Invite sent', '#FFFAEB', '#B54708'], registered: ['Account created', '#F2F4F7', '#475467'], qualified: ['Qualified ✓', '#ECFDF3', '#027A48'], rejected: ['Rejected', '#FEF3F2', '#B42318'] };
  const REWARD = { banked: 'months banked', applied: 'months applied', void: 'months voided' };
  // Round 88 (WBNB-Y010): the two e-mails of a qualified referral.
  const MAIL_KIND = { admin_alert: 'Alert to you', referrer_reward: 'E-mail to the referrer' };
  const MAIL = { pending: ['Waiting to send', '#FFFAEB', '#B54708'], sending: ['Sending', '#FFFAEB', '#B54708'], sent: ['Sent ✓', '#ECFDF3', '#027A48'],
    failed: ['Not sent', '#FEF3F2', '#B42318'], no_address: ['No address', '#FEF3F2', '#B42318'], cancelled: ['Cancelled', '#F2F4F7', '#475467'] };
  async function call(body, f) {
    const { data } = await adminClient().auth.getSession();
    const token = data && data.session && data.session.access_token;
    if (!token) return { status: 401, body: {} };
    const r = await (f || root.fetch)('/api/admin-host-health', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }
  function html() {
    return '<section id="referralsBox" class="card" style="padding:16px;margin-bottom:16px;border:1px solid var(--border);border-radius:12px;background:var(--white);">'
      + '<h3 style="margin:0 0 6px;font-size:1rem;">Referral program</h3>'
      + '<div style="font-size:0.8rem;color:var(--ink-soft);margin-bottom:8px;">Each host who joins through a link and whose first real guest is filed automatically earns 2 free months for both hosts. Invite a requesting person from Utenti as usual.</div>'
      + '<div id="referralsTotals" style="font-size:0.85rem;margin-bottom:6px;"></div>'
      + '<div id="referralsBody">Loading…</div><div id="referralsMsg" role="status" style="font-size:0.8rem;margin-top:6px;"></div></section>';
  }
  function chip(status) {
    const s = STATUS[status] || [status, '#F2F4F7', '#475467'];
    return el('span', { 'data-referral-status': status, style: `display:inline-block;padding:2px 8px;border-radius:999px;font-size:0.72rem;font-weight:600;background:${s[1]};color:${s[2]};white-space:nowrap;` }, s[0]);
  }
  function reward(w) { const s = el('span'); if (!w) { s.append(value('—')); return s; } s.append(value(w.months), document.createTextNode(' '), el('span', { 'data-reward-status': w.status }, REWARD[w.status] || w.status)); return s; }
  async function load(f) {
    const body = document.getElementById('referralsBody'); if (!body) return;
    const out = await call({ action: 'referrals_list' }, f).catch(() => ({ status: 0, body: {} }));
    body.textContent = '';
    const totals = document.getElementById('referralsTotals');
    if (out.status !== 200) { body.append(el('div', { style: 'color:#b03939;' }, 'Referrals unavailable.')); return; }
    const list = out.body.referrals || [], t = out.body.totals || {};
    if (totals) { totals.textContent = ''; const part = (label, n) => [el('span', null, label), document.createTextNode(': '), value(n || 0)]; totals.append(...part('Referrals', t.referrals), document.createTextNode(' · '), ...part('Qualified', t.qualified), document.createTextNode(' · '), ...part('Months banked', t.months_banked), document.createTextNode(' · '), ...part('Months applied', t.months_applied));
      if (t.emails_attention) { const warn = el('span', { 'data-referral-mail-attention': '', style: 'color:#B42318;font-weight:600;' }); warn.append(document.createTextNode(' · '), el('span', null, 'E-mails to check'), document.createTextNode(': '), value(t.emails_attention)); totals.append(warn); } }
    if (!list.length) { body.append(el('div', { style: 'color:var(--ink-soft);font-size:0.85rem;' }, 'No referrals yet.')); return; }
    for (const r of list) body.append(row(r, f));
  }
  function row(r, f) {
    const box = el('div', { 'data-referral': r.id, style: 'padding:8px 0;border-bottom:1px solid var(--border);font-size:0.85rem;' });
    const top = el('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' });
    const who = el('div', { style: 'flex:1;min-width:200px;overflow-wrap:anywhere;' });
    const c = r.contact || {};
    const name = el('b'); name.append(value(c.full_name || r.first_name));
    who.append(name);
    if (c.email) who.append(document.createTextNode(' · '), value(c.email));
    if (c.phone) who.append(document.createTextNode(' · '), value(c.phone));
    const by = el('div', { style: 'font-size:0.78rem;color:var(--ink-soft);' });
    by.append(el('span', null, 'Referred by'), document.createTextNode(' '), value(r.referrer && r.referrer.label), document.createTextNode(' · '), el('span', null, 'requested on'), document.createTextNode(' '), value(fmt(r.created_at)));
    who.append(by);
    top.append(who, chip(r.status));
    box.append(top);
    const detail = el('div', { style: 'font-size:0.78rem;color:var(--ink-soft);margin-top:4px;' });
    if (r.status === 'qualified') detail.append(el('span', null, 'First automatic filing'), document.createTextNode(': '), value(fmt(r.qualifying_filed_at || r.qualified_at)), document.createTextNode(' · '));
    detail.append(el('span', null, 'Referrer'), document.createTextNode(': '), reward(r.rewards && r.rewards.referrer), document.createTextNode(' · '), el('span', null, 'Invited host'), document.createTextNode(': '), reward(r.rewards && r.rewards.referred));
    if (r.status === 'rejected') detail.append(document.createTextNode(' · '), el('span', null, 'Reason'), document.createTextNode(': '), value(r.rejected_reason));
    box.append(detail);
    if (Array.isArray(r.notifications) && r.notifications.length) box.append(mails(r, f));
    if (r.status !== 'rejected') {
      const btn = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', 'data-referral-reject': r.id, style: 'min-height:36px;margin-top:6px;' }, 'Reject');
      btn.addEventListener('click', () => openReject(box, r, f));
      box.append(btn);
    }
    return box;
  }
  function mails(r, f) {
    const wrap = el('div', { 'data-referral-mails': r.id, style: 'font-size:0.78rem;margin-top:4px;display:flex;flex-direction:column;gap:4px;' });
    for (const n of r.notifications) {
      const line = el('div', { 'data-referral-mail': n.kind, style: 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' });
      const st = MAIL[n.status] || [n.status, '#F2F4F7', '#475467'];
      line.append(el('span', null, MAIL_KIND[n.kind] || n.kind),
        el('span', { 'data-referral-mail-status': n.status, style: `display:inline-block;padding:1px 8px;border-radius:999px;font-weight:600;background:${st[1]};color:${st[2]};` }, st[0]));
      if (n.status === 'sent' && n.sent_at) line.append(value(fmt(n.sent_at)));
      if ((n.status === 'pending' || n.status === 'failed') && n.attempts > 0) { const tries = el('span', { style: 'color:var(--ink-soft);' }); tries.append(el('span', null, 'tries'), document.createTextNode(': '), value(n.attempts)); line.append(tries); }
      if (n.status === 'failed' || n.status === 'no_address') {
        const btn = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', 'data-referral-mail-retry': n.id, style: 'min-height:32px;' }, 'Retry');
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          const msg = document.getElementById('referralsMsg');
          const out = await call({ action: 'referrals_retry', id: n.id }, f).catch(() => ({ status: 0, body: {} }));
          if (out.status === 200) { if (msg) { msg.style.color = '#1d7a46'; msg.textContent = 'The e-mail will be sent again within ten minutes.'; } await load(f); return; }
          btn.disabled = false;
          if (msg) { msg.style.color = '#b03939'; msg.textContent = (out.body && out.body.error) || 'Retry failed: nothing was changed.'; }
        });
        line.append(btn);
      }
      wrap.append(line);
    }
    return wrap;
  }
  function openReject(box, r, f) {
    if (box.querySelector('[data-referral-reject-form]')) return;
    const form = el('form', { 'data-referral-reject-form': r.id, style: 'margin-top:6px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;' });
    const input = el('input', { type: 'text', maxlength: '500', 'aria-required': 'true', 'aria-label': 'Reason for rejecting', placeholder: 'Reason (required)', style: 'flex:1;min-width:180px;padding:8px;border:1px solid var(--border);border-radius:6px;font:inherit;' });
    const ok = el('button', { type: 'submit', class: 'btn btn-sm', style: 'min-height:36px;background:#B42318;color:#fff;border:0;border-radius:6px;padding:0 12px;' }, 'Confirm rejection');
    const cancel = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', style: 'min-height:36px;' }, 'Cancel');
    const note = el('div', { style: 'width:100%;font-size:0.75rem;color:var(--ink-soft);' }, r.status === 'qualified' ? 'Months not yet applied will be voided for both hosts.' : 'This referral will no longer be able to qualify.');
    cancel.addEventListener('click', () => form.remove());
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      const msg = document.getElementById('referralsMsg');
      const reason = input.value.trim();
      if (reason.length < 3) { if (msg) { msg.style.color = '#b03939'; msg.textContent = 'Write the reason for rejecting.'; } input.focus(); return; }
      ok.disabled = true;
      const out = await call({ action: 'referrals_reject', id: r.id, reason }, f).catch(() => ({ status: 0, body: {} }));
      if (out.status === 200) { if (msg) { msg.style.color = '#1d7a46'; msg.textContent = 'Referral rejected.'; } await load(f); return; }
      ok.disabled = false;
      if (msg) { msg.style.color = '#b03939'; msg.textContent = (out.body && out.body.error) || 'Rejection failed: nothing was changed.'; }
    });
    form.append(input, ok, cancel, note);
    box.append(form);
    input.focus();
  }
  root.AdminReferrals = { html, load };
})(typeof window !== 'undefined' ? window : globalThis);
