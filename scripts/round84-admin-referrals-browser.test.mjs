// Round 84 Phase 3 — Ops «Referral program» box (admin-referrals.js) at 390/1440 with
// the real admin translator (IT default, EN toggle) and a fictional admin API:
// list with referrer, contact, status, filing date and months; «Rifiuta» needs a
// written reason (in-page form, no native dialog) and sends only that referral id;
// names/e-mails are kept as values (never translated, never parsed as HTML).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const R1 = '11111111-1111-4111-8111-111111111111', R2 = '22222222-2222-4222-8222-222222222222';
const list = { referrals: [
  { id: R1, status: 'qualified', first_name: 'Francesca', created_at: '2026-12-10T09:00:00Z', qualified_at: '2026-12-12T03:10:00Z', qualifying_filed_at: '2026-12-12T03:00:00Z',
    contact: { full_name: 'Francesca <b>Amica</b>', email: 'friend@example.invalid', phone: '+393481234567' }, referrer: { label: 'Rita Referrer' },
    rewards: { referrer: { months: 2, status: 'banked' }, referred: { months: 2, status: 'banked' } } },
  { id: R2, status: 'requested', first_name: 'Luca', created_at: '2026-12-11T09:00:00Z', contact: { full_name: 'Luca Nuovo', email: 'luca@example.invalid' }, referrer: { label: 'Rita Referrer' }, rewards: { referrer: null, referred: null } },
], totals: { referrals: 2, qualified: 1, months_banked: 4, months_applied: 0 } };
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
let passes = 0;
try {
  for (const width of [390, 1440]) for (const lang of ['it', 'en']) {
    const page = await browser.newPage({ viewport: { width, height: 900 } }); const errors = [], dialogs = [];
    page.on('pageerror', e => errors.push(String(e))); page.on('dialog', d => { dialogs.push(d.type()); d.dismiss(); });
    await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="content"></div></body></html>');
    for (const f of ['admin-i18n-dict.js', 'admin-i18n.js', 'admin-referrals.js']) await page.addScriptTag({ content: read(f) });
    await page.evaluate(([lang, list]) => {
      window.sb = { auth: { getSession: async () => ({ data: { session: { access_token: 'fictional' } } }) } };
      window.calls = [];
      window.fetch = async (url, init) => { const b = JSON.parse(init.body); calls.push(b);
        return new Response(JSON.stringify(b.action === 'referrals_list' ? list : { ok: true, voided: 0 }), { status: 200 }); };
      AdminI18n.start && AdminI18n.start(); AdminI18n.setLang(lang);
      document.getElementById('content').innerHTML = AdminReferrals.html();
      return AdminReferrals.load();
    }, [lang, list]);
    await page.waitForTimeout(150);
    const text = await page.locator('#referralsBox').innerText();
    const want = lang === 'it'
      ? ['Programma referral', 'Segnalazioni', 'Qualificato ✓', 'Richiesta ricevuta', 'Segnalato da', 'Primo invio automatico', 'mesi accumulati', 'Rifiuta']
      : ['Referral program', 'Referrals', 'Qualified ✓', 'Request received', 'Referred by', 'First automatic filing', 'months banked', 'Reject'];
    for (const s of want) assert.ok(text.includes(s), `${width} ${lang}: ${s}`);
    for (const v of ['Francesca <b>Amica</b>', 'friend@example.invalid', 'Rita Referrer', '12/12/2026', 'Luca Nuovo']) assert.ok(text.includes(v), 'value kept: ' + v);
    assert.equal(await page.locator('#referralsBox b b').count(), 0, 'no HTML from data');
    // Reject the second one: reason required, in-page form.
    await page.locator(`[data-referral-reject="${R2}"]`).click();
    const form = page.locator(`[data-referral-reject-form="${R2}"]`);
    await form.locator('button[type=submit]').click();
    assert.match(await page.locator('#referralsMsg').textContent(), lang === 'it' ? /Scrivi il motivo/ : /Write the reason/);
    await form.locator('input').fill('Doppione di un contatto esistente');
    await form.locator('button[type=submit]').click();
    await page.waitForFunction(() => calls.filter(c => c.action === 'referrals_list').length === 2);
    const sent = await page.evaluate(() => calls.filter(c => c.action === 'referrals_reject'));
    assert.deepEqual(sent, [{ action: 'referrals_reject', id: R2, reason: 'Doppione di un contatto esistente' }]);
    assert.deepEqual(dialogs, [], 'no native dialogs');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no horizontal scroll');
    assert.deepEqual(errors, []); passes++; console.log(`  ✓ ${width}px ${lang}`); await page.close();
  }
} finally { await browser.close(); }
console.log(`PASS round84 admin referral box: ${passes} runs (390/1440 × IT/EN) — list, statuses, filing date, months, reject with a required reason for one referral only, values kept as text`);
