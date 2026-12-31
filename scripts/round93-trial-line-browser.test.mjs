// Round 93 Phase 2 — the permanent free-trial line on the host dashboard. The
// actual billing block of host-console.html (renderHostTrialLine and the
// dictionaries) in Chromium, IT/EN × 390/1440, with a fictional Supabase client,
// next to a referral 🎁 button laid out as host-referral.js does. Fictional data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const source = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
const start = source.indexOf('// Round 72 Phase 3 — trial banner');
const block = source.slice(source.lastIndexOf('// ═══', start), source.indexOf('async function init() {', start));
assert.ok(block.includes('function renderHostTrialLine('), 'renderer in the billing block');
const fn = name => { const i = source.indexOf('function ' + name + '('); return source.slice(i, source.indexOf('\n}\n', i) + 2); };
const styles = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');
const lineMarkup = source.match(/<div id="hostTrialLine"[^>]*><\/div>/)[0];
assert.ok(source.indexOf(lineMarkup) > source.indexOf('id="panel-dashboard"') && source.indexOf(lineMarkup) < source.indexOf('id="dashboardContent"'), 'inside the dashboard panel, not the header');
assert.ok(!/🎁/.test(lineMarkup + fn('renderHostTrialLine')), 'never the referral gift icon');
const referral = fs.readFileSync(new URL('../host-referral.js', import.meta.url), 'utf8');
const giftStyle = referral.match(/id: 'hostReferralGift', 'data-referral-gift': true, style: '([^']+)'/)[1];
const base = { price_eur: 60, vat_rate: 22, grace_days: 7 };
const S = {
  pending: { ...base, state: 'prelaunch', trial: { pending: true, started_at: null, ends_at: null, days_left: null, last_free_day: null } },
  days: { ...base, state: 'prelaunch', trial: { pending: false, days_left: 23, last_free_day: '2027-01-25' } },
  today: { ...base, state: 'prelaunch', trial: { pending: false, days_left: 1, last_free_day: '2027-01-02' } },
  ended: { ...base, state: 'prelaunch', trial: { pending: false, days_left: null, last_free_day: '2026-11-21' } },
  pendingAfterLaunch: { ...base, state: 'trial_pending', trial: { pending: true, days_left: null, last_free_day: null } },
  lastWeek: { ...base, state: 'trial', days_left: 5, trial_ends_at: '2027-01-30T23:00:00Z', trial: { pending: false, days_left: 5, last_free_day: '2027-01-30' } },
  free: { ...base, state: 'prelaunch', trial: null },
};
const want = {
  it: { pending: 'I tuoi 30 giorni di prova gratuita partono dal primo check-in di un ospite', days: 'Prova gratuita: ancora 23 giorni (fino al 25 gennaio)', today: "Prova gratuita: oggi è l'ultimo giorno", ended: 'La prova gratuita è terminata il 21 novembre' },
  en: { pending: 'Your 30-day free trial starts with your first guest check-in', days: 'Free trial: 23 days left (until 25 January)', today: 'Free trial: today is the last day', ended: 'Your free trial ended on 21 November' },
};
let checks = 0;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
try {
  for (const lang of ['it', 'en']) for (const width of [390, 1440]) {
    const load = async key => {
      const page = await browser.newPage({ viewport: { width, height: 900 } }); const errors = [];
      page.on('pageerror', e => errors.push(String(e)));
      await page.setContent(`<html><head><meta charset="utf-8"><style>${styles}</style></head><body>
        <div class="main"><div class="header"><div class="header-actions" id="headerActions"><button id="hostReferralGift" style="${giftStyle}">🎁</button><div class="lang-toggle">IT EN</div></div></div>
        <div class="content"><div id="hostBillingBanner" role="status" style="display:none;"></div><div id="hostReferralBanner" style="display:none;"></div>
        <div class="panel active" id="panel-dashboard">${lineMarkup}<div id="dashboardContent">dashboard</div></div>
        <div class="form-card" id="hostBillingSettingsCard" style="display:none;"></div></div></div></body></html>`);
      await page.addScriptTag({ content: `
        const HT = { en: {}, it: {} }; let hostLang = ${JSON.stringify(lang)}; let _hostTermsStatus = null;
        function toast() {} async function showPanel() {} function _isAdminView() { return null; }
        const sb = { rpc: async () => ({ data: ${JSON.stringify(S[key])}, error: null }), auth: { signOut: async () => {} } };
        ${fn('h')}
        ${block}
        window.ready = initHostBilling();` });
      await page.evaluate(() => window.ready);
      return { page, errors };
    };
    for (const k of ['pending', 'days', 'today', 'ended']) {
      const { page, errors } = await load(k);
      const t = (await page.locator('#hostTrialLine').textContent()).trim();
      assert.ok(await page.locator('#hostTrialLine').isVisible(), `${lang}/${width}/${k}: visible`);
      assert.equal(t, '⏳ ' + want[lang][k], `${lang}/${width}/${k}: wording`);
      const a = await page.locator('#hostTrialLine').boundingBox(), g = await page.locator('#hostReferralGift').boundingBox();
      const overlap = !(a.x + a.width <= g.x || g.x + g.width <= a.x || a.y + a.height <= g.y || g.y + g.height <= a.y);
      assert.equal(overlap, false, `${lang}/${width}/${k}: no overlap with the referral 🎁 button`);
      assert.ok(a.x + a.width <= width + 0.5, `${lang}/${width}/${k}: fits the screen`);
      assert.deepEqual(errors, []); await page.close(); checks++;
    }
    { const { page } = await load('pendingAfterLaunch'); assert.match(await page.locator('#hostTrialLine').textContent(), new RegExp(want[lang].pending)); await page.close(); checks++; }
    for (const k of ['free', 'lastWeek']) {
      const { page } = await load(k);
      assert.equal(await page.locator('#hostTrialLine').isVisible(), false, `${lang}/${width}/${k}: no trial line (free for life, or the billing banner already speaks)`);
      await page.close(); checks++;
    }
  }
} finally { await browser.close(); }
console.log(`PASS round93 trial line (browser): ${checks} checks — dashboard line IT/EN × 390/1440 (not started, days left, last day, ended before launch, not started after launch), ⏳ never 🎁, no overlap with the referral button, nothing for free-for-life or during the last-week banner`);
