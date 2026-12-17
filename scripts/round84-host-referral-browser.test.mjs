// Round 84 Phase 5 — host console «Invita un host» (host-referral.js) in Chromium,
// IT/EN × 390/1440, with the console's own styles and header/banner markup and a
// fictional Supabase client: card (link, Copia, WhatsApp, referrals by first name,
// months), gift icon opening the card, banner rules (only after onboarding, never
// with the billing/onboarding banner, dismiss persists, again only after 30 days
// AND a new automatic filing), prelaunch wording never says «prova», never in the
// admin ?p= view, no horizontal scroll. Plus the console wiring. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const source = read('host-console.html'), script = read('host-referral.js');
const styles = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');
// Wiring in the real console.
assert.ok(source.includes('<script src="/host-referral.js?v=84"></script>'));
assert.ok(source.indexOf('id="hostBillingBanner"') < source.indexOf('id="hostReferralBanner"'), 'banner slot after the billing banner');
assert.match(source, /dashboardContent\.innerHTML = `[\s\S]*?`;\n  \/\/ Round 84[^\n]*\n  try \{ if \(window\.HostReferral\) window\.HostReferral\.refresh\(\{ lang: hostLang \}\); \} catch \(_\) \{\}\n\}/);
assert.match(source, /window\.HostReferral\.setLang\(l\)/);
assert.match(source, /openParam === 'referral' && window\.HostReferral/);
assert.doesNotMatch(script, /innerHTML/);
const guides = read('host-guides.js');
assert.match(guides, /Come funziona «Invita un host»\?/); assert.match(guides, /How does «Invite a host» work\?/);

const DAY = 86400000, NOW = Date.now();
const summary = (banner = {}, extra = {}) => ({ code: 'AB3K7MPQ', disabled: false, months_banked: 4, months_applied: 0,
  referrals: [{ first_name: 'Francesca', status: 'qualified', requested_at: '2026-12-10T09:00:00Z' }, { first_name: '<img src=x onerror=alert(1)>', status: 'requested', requested_at: '2026-12-11T09:00:00Z' }],
  banner: { dismissed_at: null, last_shown_at: null, autofiled_since_dismissal: false, ...banner }, ...extra });
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
let runs = 0;
const ADMIN_STATE = { referral: { code: 'OWNR2345', disabled: false, referrals: [{ first_name: 'Mario', status: 'requested', requested_at: '2026-12-12T09:00:00Z', qualified_at: null }], months_banked: 0, months_applied: 0, banner: { dismissed_at: null, last_shown_at: null, autofiled_since_dismissal: false } }, established: true };
// The console's real admin-view helpers (Round 89).
const consoleFn = name => { const i = source.indexOf('function ' + name + '('); assert.ok(i > 0, name); return source.slice(i, source.indexOf('\n}\n', i) + 2); };
const adminHelpers = consoleFn('_isAdminView') + '\n' + consoleFn('adminLockControls') + '\nwindow.adminLockControls = adminLockControls;';
async function open(width, lang, { s = summary(), onboarded = true, filed = false, setup = '', billingVisible = false, adminState = ADMIN_STATE, url = 'https://app.example.invalid/host-console.html' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://app.example.invalid' });
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', r => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles}</style></head><body>
    <div class="main"><div class="main-header"><div style="flex:1;min-width:0;"><div class="main-title">Oggi</div></div><div class="header-actions" id="headerActions"><div class="lang-toggle">IT EN</div></div></div>
    <div class="content"><div id="hostBillingBanner" role="status" style="${billingVisible ? 'display:flex;' : 'display:none;'}">${billingVisible ? 'Prova gratuita: mancano 3 giorni' : ''}</div><div id="hostReferralBanner" role="status" style="display:none;"></div>
    <div class="panel active" id="panel-dashboard"><div id="onboardingHostContainer">${setup === 'card' ? '<div class="obx-card">Avvio struttura 2 di 5</div>' : setup === 'reminder' ? '<div class="obx-reminder">Da completare: Collega il calendario</div>' : ''}</div><div id="dashboardContent"><div style="max-width:920px;">Dashboard</div></div></div></div></div></body></html>` }));
  await page.goto(url);
  await page.evaluate(([s, onboarded, filed, adminState]) => {
    window.rpcs = [];
    window.showSection = async () => {};
    window.sb = {
      rpc: async (fn, args) => { rpcs.push([fn, args || null]); return fn === 'referral_my_summary' ? { data: s, error: null } : { data: { ok: true }, error: null }; },
      auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }) },
      // Round 89: table-aware — setup completed (host_onboarding) or a real guest filed (checkins).
      from: table => { const rows = table === 'host_onboarding' ? (onboarded ? [{ completed_at: '2026-12-01T00:00:00Z' }] : []) : table === 'properties' ? [{ id: 'p1' }] : table === 'checkins' ? (filed ? [{ id: 'c1' }] : []) : [];
        const q = { select: () => q, eq: () => q, not: () => q, is: () => q, in: () => q, limit: async () => ({ data: rows, error: null }), then: r => r({ data: rows, error: null }) }; return q; },
    };
    window.loadAdminHostState = async () => (new URLSearchParams(location.search).get('p') ? adminState : null);
  }, [s, onboarded, filed, adminState]);
  await page.addScriptTag({ content: adminHelpers });
  await page.addScriptTag({ content: script });
  await page.evaluate(lang => HostReferral.refresh({ lang }), lang);
  return { page, ctx, errors };
}
try {
  for (const width of [390, 1440]) for (const lang of ['it', 'en']) {
    const { page, ctx, errors } = await open(width, lang);
    const card = page.locator('#hostReferralCard');
    const text = await card.innerText();
    for (const w of lang === 'it' ? ['Invita un host, 2 mesi gratis a testa', 'Valido quando il tuo invitato attiva l’invio automatico ad Alloggiati.', 'mesi gratuiti accumulati', 'Attivo ✓', 'Richiesta inviata', 'Copia']
      : ['Invite a host, 2 free months each', 'Valid once the host you invited turns on automatic filing to Alloggiati.', 'free months accumulated', 'Active ✓', 'Request sent', 'Copy']) assert.ok(text.includes(w), `${width} ${lang}: ${w}`);
    assert.doesNotMatch(text + await page.locator('#hostReferralBanner').innerText(), /prova|trial|€|giorni|days left/i, 'prelaunch wording');
    assert.ok(text.includes('<img src=x onerror=alert(1)>'), 'first name kept as text'); assert.equal(await card.locator('img').count(), 0);
    const link = await card.locator('[data-referral-link]').inputValue();
    assert.equal(link, 'https://app.example.invalid/invito.html?ref=AB3K7MPQ' + (lang === 'en' ? '&lang=en' : ''));
    const wa = await card.locator('[data-referral-whatsapp]').getAttribute('href');
    assert.ok(wa.startsWith('https://wa.me/?text=') && decodeURIComponent(wa.slice(20)).endsWith(link), 'WhatsApp text carries the encoded link');
    await card.locator('[data-referral-copy]').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link);
    // Gift icon in the header opens the card.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('#hostReferralGift').click();
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'hostReferralCard');
    // Banner: onboarded, never dismissed, no billing banner → shown; dismiss → hidden + rpc.
    const banner = page.locator('#hostReferralBanner');
    assert.equal(await banner.isVisible(), true);
    await banner.locator('[data-referral-banner-close]').click();
    assert.equal(await banner.isVisible(), false);
    assert.deepEqual(await page.evaluate(() => rpcs.filter(r => r[0] === 'referral_banner')), [['referral_banner', { p_action: 'dismiss' }]]);
    await page.evaluate(() => HostReferral.refresh({}));
    assert.equal(await banner.isVisible(), false, 'dismiss persists');
    // Language switch repaints.
    await page.evaluate(l => HostReferral.setLang(l), lang === 'it' ? 'en' : 'it');
    assert.match(await card.innerText(), lang === 'it' ? /Invite a host/ : /Invita un host/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `no horizontal scroll ${width} ${lang}`);
    assert.deepEqual(errors, []); await ctx.close(); runs++;
  }
  // Banner rules.
  const vis = async opts => { const o = await open(390, 'it', opts); const v = await o.page.locator('#hostReferralBanner').isVisible(); const r = await o.page.evaluate(() => rpcs); await o.ctx.close(); return [v, r]; };
  assert.equal((await vis({ onboarded: false }))[0], false, 'hidden for a host not yet established');
  // Round 89: established by a real guest sent to the police, even without completed setup.
  assert.equal((await vis({ onboarded: false, filed: true }))[0], true, 'shown to a host with a filed guest');
  assert.equal((await vis({ onboarded: false, filed: true, setup: 'reminder' }))[0], true, 'the one-line setup reminder does not block it');
  assert.equal((await vis({ onboarded: false, filed: true, setup: 'card' }))[0], false, 'the full setup card blocks it');
  assert.equal((await vis({ billingVisible: true }))[0], false, 'never with the billing banner');
  const old = new Date(NOW - 31 * DAY).toISOString(), recent = new Date(NOW - 5 * DAY).toISOString();
  assert.equal((await vis({ s: summary({ dismissed_at: old, autofiled_since_dismissal: false }) }))[0], false, '30 days but no new automatic filing');
  assert.equal((await vis({ s: summary({ dismissed_at: recent, autofiled_since_dismissal: true }) }))[0], false, 'new filing but < 30 days');
  const [shown, rpcs] = await vis({ s: summary({ dismissed_at: old, autofiled_since_dismissal: true }) });
  assert.equal(shown, true, 'after 30 days and a new automatic filing');
  assert.ok(rpcs.some(r => r[0] === 'referral_banner' && r[1].p_action === 'shown'), 'records that it was shown again');
  assert.equal((await vis({ s: summary({ dismissed_at: old, last_shown_at: recent, autofiled_since_dismissal: true }) }))[0], false, 'at most once every 30 days');
  // Round 89 — admin «?p=» view: the OWNER's card, gift icon and banner (from the
  // admin-only server read), host-only controls locked with the console's real
  // lock; no host rpc at all (no summary for the admin's own account, no «shown»).
  { const o = await open(1440, 'it', { url: 'https://app.example.invalid/host-console.html?p=11111111-1111-4111-8111-111111111111', onboarded: false, beforeScript: true });
    const p = o.page;
    assert.equal(await p.locator('#hostReferralCard').count(), 1); assert.equal(await p.locator('#hostReferralGift').count(), 1);
    assert.equal(await p.locator('[data-referral-link]').inputValue(), 'https://app.example.invalid/invito.html?ref=OWNR2345');
    assert.match(await p.locator('#hostReferralCard').innerText(), /Mario/);
    assert.equal(await p.locator('#hostReferralBanner').isVisible(), true, 'the owner is established: the banner the host sees');
    for (const q of ['[data-referral-copy]', '[data-referral-whatsapp]', '[data-referral-banner-close]']) {
      assert.equal(await p.locator(q).getAttribute('data-admin-locked'), '', q + ' locked');
    }
    assert.equal(await p.locator('[data-referral-copy]').isDisabled(), true);
    assert.equal(await p.locator('[data-referral-whatsapp]').getAttribute('href'), null, 'no WhatsApp link to follow');
    assert.deepEqual(await p.evaluate(() => rpcs), [], 'no host rpc in the admin view');
    await o.ctx.close(); }
  // Admin view of a host who never opened the console: no link, a clear line, nothing created.
  { const o = await open(390, 'it', { url: 'https://app.example.invalid/host-console.html?p=11111111-1111-4111-8111-111111111111', beforeScript: true, adminState: { referral: { code: null, disabled: false, referrals: [], months_banked: 0, months_applied: 0, banner: {} }, established: false } });
    assert.match(await o.page.locator('[data-referral-no-code]').innerText(), /non ha ancora un link/);
    assert.equal(await o.page.locator('#hostReferralBanner').isVisible(), false); assert.deepEqual(await o.page.evaluate(() => rpcs), []); await o.ctx.close(); }
  // Disabled code: no link, a clear line.
  { const o = await open(390, 'it', { s: summary({}, { disabled: true }) });
    assert.equal(await o.page.locator('[data-referral-link]').count(), 0); assert.match(await o.page.locator('#hostReferralCard').innerText(), /non è attivo/);
    assert.equal(await o.page.locator('#hostReferralBanner').isVisible(), false); await o.ctx.close(); }
} finally { await browser.close(); }
console.log(`PASS round84 host referral (browser): ${runs} runs (390/1440 × IT/EN) — card, link, Copia, WhatsApp, gift icon, banner rules (onboarding, billing, dismiss, 30 days + new automatic filing), no «prova», admin view untouched, values as text, console wiring and guide IT/EN`);
