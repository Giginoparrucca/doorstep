// Round 84 Phase 2 — the public «Richiedi accesso» page (invito.html) in a real
// browser, IT/EN at 390 and 1440 px: labels, privacy line + notice, no horizontal
// scroll, honeypot hidden, client-side check, the request sent to
// /api/referral-request with the code from ?ref=, the generic thank-you, a missing
// code disables the form, and server text shown as text (never parsed as HTML).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const APP = 'https://app.example.invalid';
const page0 = fs.readFileSync(new URL('../invito.html', import.meta.url), 'utf8');
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
let checks = 0;
try {
  for (const width of [390, 1440]) for (const lang of ['it', 'en']) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: lang === 'en' ? 'en-GB' : 'it-IT' });
    const page = await ctx.newPage();
    const posts = [];
    await page.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (u.origin !== APP) return route.fulfill({ status: 404, body: '' });
      if (u.pathname === '/invito.html') return route.fulfill({ contentType: 'text/html', body: page0 });
      if (u.pathname === '/api/referral-request') {
        const b = JSON.parse(route.request().postData() || '{}'); posts.push(b);
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, message: '<b>Grazie</b> ricevuto' }) });
      }
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${APP}/invito.html?ref=ab3k7mpq${lang === 'en' ? '&lang=en' : ''}`);
    assert.equal(await page.locator('h1').first().textContent(), lang === 'en' ? 'Request access to WelcomeBnB' : 'Richiedi accesso a WelcomeBnB');
    assert.match(await page.locator('.privacy').last().textContent(), lang === 'en' ? /only to contact you/ : /solo per contattarti/);
    await page.locator('#privacy summary').click();
    assert.match(await page.locator('#privacy p').textContent(), lang === 'en' ? /first name and the status/ : /nome di battesimo e lo stato/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no horizontal scroll ${width} ${lang}`);
    assert.ok((await page.locator('.hp').boundingBox()).x < -1000, 'honeypot off-screen'); assert.equal(await page.locator('#fWebsite').getAttribute('tabindex'), '-1');
    // client check: bad e-mail → message, nothing sent
    await page.fill('#fName', 'Francesca Amica'); await page.fill('#fEmail', 'nope'); await page.click('#sendBtn');
    assert.match(await page.locator('#errMsg').textContent(), lang === 'en' ? /check your name/ : /Controlla nome/); assert.equal(posts.length, 0);
    await page.fill('#fEmail', 'friend@example.invalid'); await page.fill('#fPhone', '348 123 4567'); await page.click('#sendBtn');
    await page.locator('#done').waitFor({ state: 'visible' });
    assert.deepEqual(posts[0], { code: 'AB3K7MPQ', name: 'Francesca Amica', email: 'friend@example.invalid', phone: '348 123 4567', website: '', lang });
    assert.equal(await page.locator('#okMsg').textContent(), '<b>Grazie</b> ricevuto', 'server text shown as text');
    assert.equal(await page.locator('#okMsg b').count(), 0);
    // language switch
    await page.goto(`${APP}/invito.html?ref=AB3K7MPQ${lang === 'en' ? '&lang=en' : ''}`);
    await page.click('#langBtn');
    assert.equal(await page.locator('#sendBtn').textContent(), lang === 'en' ? 'Richiedi accesso' : 'Request access');
    // missing code
    await page.goto(`${APP}/invito.html`);
    assert.equal(await page.locator('#sendBtn').isDisabled(), true);
    assert.ok((await page.locator('#errMsg').textContent()).length > 10);
    if (process.env.R84_SHOT) await page.screenshot({ path: `${process.env.R84_SHOT}/invito-${lang}-${width}.png`, fullPage: true });
    await ctx.close(); checks++;
  }
} finally { await browser.close(); }
console.log(`PASS round84 referral page (browser): ${checks} runs (390/1440 × IT/EN) — labels, privacy notice, no horizontal scroll, hidden honeypot, client check, code from the link, generic thank-you as text, language switch, missing code disables the form`);
