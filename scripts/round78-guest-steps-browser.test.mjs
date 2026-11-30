// Round 78 Phase 3 — the guest page shows the numbered check-in steps only
// when the server allows entry. The REAL index.html at 390 px, every network
// request intercepted, fictional data. Covers: order and numbering, captions
// as text (IT/EN fallback), lazy photos and the full-screen viewer, videos
// that load only on tap, the «after check-in» placeholder, no re-download on
// refresh while links are valid, clearing on denial, and no storage use.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const root = new URL('../', import.meta.url);
const origin = 'https://steps.example.invalid', media = 'https://media.example.invalid';
const pid = '44444444-4444-4444-8444-444444444444';
const GIF = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
const exp = new Date(Date.now() + 3600e3).toISOString();
const step = (n, type = 'photo', v = 1) => ({ id: `cccccccc-0000-4000-8000-00000000000${n}`, type, url: `${media}/s${n}.${type === 'video' ? 'mp4' : 'jpg'}?token=v${v}`,
  poster_url: type === 'video' ? `${media}/s${n}-poster.jpg?token=v${v}` : null, caption_it: n === 1 ? 'Il cancello <b>verde</b>' : `Passo ${n}`, caption_en: n === 2 ? null : `Step ${n} EN`, expires_at: exp });

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
let passes = 0;
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const errors = []; let tokenId = 0; const mediaHits = [];
  let reply = null;
  const released = v => ({ property: { id: pid, name: 'Fictional House', checkin_instructions: 'Text instructions' },
    entry_release: { state: 'released', allow_entry: true }, checked_in: true, entry_steps: [step(1, 'photo', v), step(2, 'photo', v), step(3, 'video', v)] });
  const locked = () => ({ property: { id: pid, name: 'Fictional House' }, entry_release: { state: 'locked', allow_entry: false }, checked_in: false, entry_steps_count: 3 });
  reply = released(1);
  const cfgLine = fs.readFileSync(new URL('./guest-checkin-prompt-browser.test.mjs', import.meta.url), 'utf8').split('\n').find(l => l.includes('/app-config.js'));
  const cfgBody = cfgLine.match(/body: (`window\.WELCOME_BNB_CONFIG=\$\{JSON\.stringify\(([\s\S]*?)\)\}`)/);
  const cfgObj = eval('(' + cfgBody[2] + ')');
  await context.route('**/*', async route => {
    const u = new URL(route.request().url());
    if (u.origin === media) { mediaHits.push(u.pathname + u.search); return route.fulfill({ contentType: 'image/gif', body: GIF }); }
    if (u.origin !== origin) return route.fulfill({ contentType: 'application/json', body: '[]' });
    if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (u.pathname === '/app-config.js') return route.fulfill({ contentType: 'text/javascript', body: `window.WELCOME_BNB_CONFIG=${JSON.stringify(cfgObj)}` });
    if (u.pathname === '/api/guest-token') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ token: 'fictional-token-' + (++tokenId), expires_at: '2099-01-01T00:00:00Z' }) });
    if (u.pathname === '/api/guest') {
      const b = route.request().postDataJSON(); let data = {};
      if (b.action === 'property') data = structuredClone(reply);
      if (b.action === 'history' || b.action === 'poll') data = { messages: [] };
      if (b.action === 'checkin_list') data = { guests: [{ id: 'row-1', guest_type: 'single', surname: 'FICTIONAL', name: 'GUEST' }] };
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
    }
    if (['/app-bootstrap.js', '/lib/cover-layout.js', '/lib/guest-entry-refresh.js', '/lib/codice-fiscale.js', '/vendor/supabase-2.118.0.js'].includes(u.pathname))
      return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(new URL('.' + u.pathname, root), 'utf8') });
    return route.fulfill({ body: '' });
  });
  const page = await context.newPage(); page.on('pageerror', e => errors.push(e.message));
  const ok = async (name, fn) => { await fn(); passes++; console.log('  ✓ ' + name); };
  await page.goto(origin + '/?p=' + pid + '&b=BOOK-S');
  await page.waitForFunction(() => document.querySelectorAll('#entryStepsList li').length === 3, null, { timeout: 30000 });
  const items = () => page.locator('#entryStepsList li');

  await ok('released: 3 numbered steps in server order; captions as text with IT→EN fallback', async () => {
    assert.deepEqual(await page.locator('.entry-step-n').allTextContents(), ['Passaggio 1', 'Passaggio 2', 'Passaggio 3']);
    assert.equal(await items().nth(0).locator('.entry-step-cap').textContent(), 'Il cancello <b>verde</b>', 'literal text, never HTML');
    assert.equal(await page.locator('#entryStepsList b').count(), 0);
    assert.equal(await items().nth(0).locator('.entry-step-cap').getAttribute('translate'), 'no');
    await page.evaluate(() => setLang('en'));
    assert.deepEqual(await page.locator('.entry-step-cap').allTextContents(), ['Step 1 EN', 'Passo 2', 'Step 3 EN'], 'EN, falling back to IT when missing');
    await page.evaluate(() => setLang('it'));
  });

  await ok('photos are lazy and open full screen; videos load only on tap', async () => {
    const img = items().nth(0).locator('img');
    assert.equal(await img.getAttribute('loading'), 'lazy');
    const v = items().nth(2).locator('video');
    assert.equal(await v.getAttribute('preload'), 'none'); assert.equal(await v.getAttribute('playsinline'), ''); assert.ok(await v.getAttribute('controls') !== null);
    assert.match(await v.getAttribute('poster'), /s3-poster\.jpg/);
    assert.ok(!mediaHits.some(h => h.includes('s3.mp4')), 'the video file itself is not downloaded before a tap');
    await img.scrollIntoViewIfNeeded(); await img.click();
    await page.locator('#entryStepViewer img').waitFor();
    await page.keyboard.press('Escape'); assert.equal(await page.locator('#entryStepViewer').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'fits a phone');
  });

  await ok('a refresh with new links for the same steps keeps the loaded media (no re-download)', async () => {
    const before = await items().nth(0).locator('img').getAttribute('src');
    reply = released(2);
    await page.evaluate(() => _entryRefresh.refresh());
    await page.waitForTimeout(300);
    assert.equal(await items().nth(0).locator('img').getAttribute('src'), before, 'same URL kept while valid');
  });

  await ok('nothing about the steps is stored on the phone', async () => {
    const dump = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
    assert.ok(!/token=v|entry_steps|Il cancello|s1\.jpg/.test(dump), dump.slice(0, 200));
  });

  await ok('denied on the next reply: steps cleared, only «3 passaggi con foto disponibili dopo il check-in online»', async () => {
    await items().nth(0).locator('img').click(); await page.locator('#entryStepViewer').waitFor();
    reply = locked();
    await page.evaluate(() => _entryRefresh.refresh());
    await page.waitForFunction(() => document.querySelectorAll('#entryStepsList li').length === 0);
    assert.equal(await page.locator('#entryStepViewer').count(), 0, 'the viewer closes too');
    assert.equal((await page.locator('#entryStepsLocked').textContent()).trim(), '3 passaggi con foto disponibili dopo il check-in online');
    assert.equal(await page.locator('#entryStepsList img, #entryStepsList video').count(), 0);
  });

  await ok('clearGuestEntryView empties the list and the placeholder', async () => {
    reply = released(3); await page.evaluate(() => _entryRefresh.refresh());
    await page.waitForFunction(() => document.querySelectorAll('#entryStepsList li').length === 3);
    await page.evaluate(() => clearGuestEntryView());
    assert.equal(await items().count(), 0); assert.equal(await page.locator('#entryStepsList').isVisible(), false);
  });
  assert.deepEqual(errors, []);
  await context.close();
} finally { await browser.close(); }
console.log(`PASS round78 guest steps (browser): ${passes} checks at 390 px — order/numbers, captions as text with fallback, lazy photos + viewer, tap-to-load video, no re-download on refresh, nothing stored, cleared on denial and by clearGuestEntryView`);
