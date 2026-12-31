// Round 89 Phase 3 — «Vista come host» shows the host's own cards with the
// OWNER's data, every host-only control locked, also after «Abilita modifica».
// The console's real functions (admin-view loader and lock, notifications card,
// account e-mail card, subscription banner and card, setConsoleReadOnly) with the
// console's own markup and styles, in Chromium at 390/1280 × IT/EN; the admin
// endpoint is a fictional fixture. Also: the host's own console is unchanged
// (its own data, controls usable). Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseHTML } from 'linkedom';
import { chromium } from 'playwright';
const source = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
const styles = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');
const { document: doc } = parseHTML(source);
const fn = name => { let i = source.indexOf('function ' + name + '('); assert.ok(i > 0, name); if (source.slice(i - 6, i) === 'async ') i -= 6; return source.slice(i, source.indexOf('\n}\n', i) + 2); };
const markup = ['notifCard', 'hostAccountEmailCard', 'hostBillingBanner', 'hostBillingSettingsCard'].map(id => { const e = doc.getElementById(id); assert.ok(e, id); return e.outerHTML; }).join('\n');
const strings = {}; for (const m of source.matchAll(/\b(acct_email_[a-z_]+|billing_[a-z_]+):\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/g)) (strings[m[1]] ||= []).push(Function('return ' + m[2])());
const fns = ['_isAdminView', 'loadAdminHostState', 'adminLockControls', 'setConsoleReadOnly', 'initNotifCard', '_notifCurrentUid', 'renderNotifCard', '_notifDefaults', '_notifEsc', 'renderAccountEmailCard',
  'initHostBilling', 'renderHostBillingBanner', 'renderHostTrialLine', 'renderHostBillingSettings', '_billingEl', '_billingLastDay', '_billingPrice', '_billingPayBox', '_billingContacts', '_billingReadOnly'].map(fn).join('\n');
const OWNER = { property_id: 'p-1', owner_id: 'owner-1', access: { state: 'trial', days_left: 3, price_eur: 60, trial_ends_at: '2026-12-20T23:00:00Z' },
  notifications: { settings: { notify_scope: 'escalated', push_enabled: true, telegram_enabled: false, email_mode: 'fallback', notify_email: null, throttle_minutes: 10 }, devices: [{ id: 'd1', device_label: 'iPhone di Claudia', created_at: '2026-11-01T10:00:00Z', last_success_at: '2026-12-16T10:00:00Z' }] },
  account: { email: 'claudia@example.invalid', new_email: null } };
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
let passes = 0;
async function open(width, lang, { admin = true } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 } }); const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const url = 'https://app.example.invalid/host-console.html' + (admin ? '?p=p-1' : '');
  await page.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.pathname === '/api/admin-host-health') { const b = r.request().postDataJSON(); return r.fulfill({ contentType: 'application/json', body: JSON.stringify(b.action === 'host_view_state' && b.property_id === 'p-1' ? OWNER : {}) }); }
    return r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles}</style></head><body><div class="main"><div class="content">${markup}</div></div></body></html>` });
  });
  await page.goto(url);
  await page.addScriptTag({ content: `let hostLang = ${JSON.stringify(lang)}, _hostAccess = null, _notifState = null, _hostTermsStatus = null, IS_ADMIN_VIEW = ${admin}, _adminEditEnabled = false, _adminHostStateP = null, _adminHostStateFor = null;
    const STR = ${JSON.stringify(strings)}; function h(k) { const v = STR[k]; return v ? v[hostLang === 'it' ? 1 : 0] || v[0] : k; }
    window.hostCalls = [];
    const sb = { auth: { getSession: async () => ({ data: { session: { access_token: 'fictional' } } }), getUser: async () => ({ data: { user: { id: 'self', email: 'self@example.invalid', new_email: null } } }) },
      rpc: async n => { hostCalls.push(n); return { data: { state: 'active', price_eur: 60 }, error: null }; },
      from: t => { hostCalls.push(t); const q = { select: () => q, eq: () => q, order: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }) }; return q; } };
    function _notifDetectLocalSub() {} function _applyBillingReadOnly() {} function _showBillingPaywall() { window.paywall = true; } function _openBillingSettings() {} async function showPanel() {}
    ${fns}` });
  await page.evaluate(async () => { await initNotifCard(); await renderAccountEmailCard(); await initHostBilling(); document.getElementById('notifCard').open = true; });
  return { page, errors };
}
try {
  for (const width of [390, 1280]) for (const lang of ['it', 'en']) {
    const { page, errors } = await open(width, lang);
    // The owner's data, not the signed-in admin's.
    assert.match(await page.locator('#notifCard').innerText(), /iPhone di Claudia/);
    assert.match(await page.locator('#hostAccountEmailCard').innerText(), /claudia@example\.invalid/);
    assert.doesNotMatch(await page.locator('body').innerText(), /self@example\.invalid/);
    assert.equal(await page.locator('#hostBillingBanner').isVisible(), true, 'the host\'s trial banner');
    assert.equal(await page.evaluate(() => !!window.paywall), false, 'never a paywall over the admin view');
    assert.deepEqual(await page.evaluate(() => hostCalls), [], 'no read with the admin\'s own session');
    // Every control of those cards locked; still locked after «Abilita modifica».
    const lockedState = () => page.evaluate(() => [...document.querySelectorAll('#notifCard, #hostAccountEmailCard, #hostBillingBanner, #hostBillingSettingsCard')].flatMap(c => [...c.querySelectorAll('button, input, select, textarea')])
      .map(n => ({ locked: n.hasAttribute('data-admin-locked'), disabled: n.disabled })));
    let st = await lockedState();
    assert.ok(st.length >= 4, 'controls present: ' + st.length); assert.ok(st.every(x => x.locked && x.disabled), 'all locked');
    await page.evaluate(() => { _adminEditEnabled = true; setConsoleReadOnly(false); });
    st = await lockedState(); assert.ok(st.every(x => x.disabled), 'still locked with «Abilita modifica»');
    await page.evaluate(() => { hostLang = hostLang === 'it' ? 'en' : 'it'; renderNotifCard(); });
    assert.ok((await lockedState()).every(x => x.disabled), 'still locked after a repaint');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no horizontal scroll');
    assert.deepEqual(errors, []); passes++; console.log(`  ✓ ${width}px ${lang}: owner's notifications, e-mail and subscription shown; every host-only control locked, also with «Abilita modifica»`);
    await page.close();
  }
  // The host's own console: their own session, nothing locked.
  { const { page, errors } = await open(390, 'it', { admin: false });
    assert.ok((await page.evaluate(() => hostCalls)).includes('host_notification_settings'), 'own session reads');
    assert.equal(await page.locator('[data-admin-locked]').count(), 0, 'nothing locked for the host');
    assert.deepEqual(errors, []); passes++; console.log('  ✓ host\'s own console unchanged: own session, controls usable'); await page.close(); }
} finally { await browser.close(); }
console.log(`PASS round89 admin view (browser): ${passes} runs — «Vista come host» shows the owner's notifications, account e-mail and subscription, read-only and locked (also with «Abilita modifica»), no paywall, no admin-session reads; host console unchanged`);
