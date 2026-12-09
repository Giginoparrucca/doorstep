// 9 Dec 2026 — the check-in confirmation says where the access code is (reported by a
// host: a guest waited for a «confirmation with the code»). The real renderSuccessEntry
// from index.html in Chromium at 390/1280, IT/EN, for every entry state; it is called
// after the post-save refresh and on every entry update. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const fn = name => { const a = src.indexOf('function ' + name + '('); assert.ok(a > 0, name); return src.slice(a, src.indexOf('\n}\n', a) + 2); };
let passes = 0;
{
  const fin = fn('_finishCheckinFlow');
  assert.ok(fin.indexOf('await refreshEntryAfterSave();') < fin.indexOf('renderSuccessEntry();'), 'after the post-save refresh');
  assert.match(src, /renderGuestEntryState\(r\);\n  if \(typeof renderSuccessEntry === 'function'\) renderSuccessEntry\(\);/, 'kept in step with every entry update (never breaks the entry view)');
  assert.match(src, /<div id="successEntry" role="status" style="display:none;/);
  passes++; console.log('  ✓ wiring: after the post-save refresh and on every entry update');
}
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
try {
  for (const width of [390, 1280]) for (const lang of ['it', 'en']) {
    const page = await browser.newPage({ viewport: { width, height: 800 } }); const errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.setContent('<!doctype html><meta charset="utf-8"><body><div id="checkinSuccess" class="checkin-success show"><div id="successEntry" role="status" style="display:none"></div></div><div id="checkinCard" style="margin-top:2000px">card</div></body>');
    await page.addScriptTag({ content: `let lang=${JSON.stringify(lang)}, _entryLastResponse=null; window.went=[]; function goTo(p){ went.push(p); }\n${fn('renderSuccessEntry')}` });
    const show = er => page.evaluate(er => { _entryLastResponse = er ? { data: { entry_release: er } } : null; renderSuccessEntry(); const b = document.getElementById('successEntry'); return { shown: b.style.display !== 'none', text: b.textContent, buttons: b.querySelectorAll('button').length }; }, er);
    let r = await show({ state: 'available', reason: 'checkin_complete', allow_entry: true, submitted: 2, expected: 2, release_at: null });
    assert.ok(r.shown); assert.match(r.text, lang === 'it' ? /Il tuo codice di accesso è pronto\..*Non viene inviato per email/ : /Your access code is ready\..*It is not sent by email/); assert.equal(r.buttons, 1);
    await page.locator('#successEntry button').click(); await page.waitForTimeout(120);
    assert.deepEqual(await page.evaluate(() => went), ['home'], 'the button opens Home');
    r = await show({ state: 'legacy_available', reason: 'policy_off', allow_entry: true });
    assert.match(r.text, lang === 'it' ? /pronto/ : /ready/, 'properties without required check-in too');
    r = await show({ state: 'scheduled', reason: 'arrival_time', allow_entry: false, submitted: 2, expected: 2, release_at: '2026-12-10T14:00:00Z' });
    assert.match(r.text, lang === 'it' ? /sarà disponibile giovedì 10 dicembre.*15:00/ : /available on Thursday,? 10 December.*15:00/, r.text);
    r = await show({ state: 'locked', reason: 'checkin_incomplete', allow_entry: false, submitted: 1, expected: 2 });
    assert.match(r.text, lang === 'it' ? /quando tutti gli ospiti avranno fatto il check-in \(1 di 2\)/ : /once every guest has checked in \(1 of 2\)/); assert.equal(r.buttons, 0);
    for (const er of [null, { state: 'unavailable', reason: 'incomplete_read', allow_entry: false }]) { r = await show(er); assert.equal(r.shown, false, 'nothing misleading when the state is unknown'); }
    assert.ok(!/[0-9]{4,}/.test((await show({ state: 'available', allow_entry: true })).text), 'never prints a code itself');
    await page.evaluate(() => document.getElementById('checkinSuccess').classList.remove('show'));
    assert.equal((await show({ state: 'available', allow_entry: true })).shown, false, 'only on the confirmation screen');
    assert.deepEqual(errors, []); passes++; console.log(`  ✓ ${width}px ${lang}: ready (+ button to Home), scheduled with Rome time, incomplete count, nothing when unknown`);
    await page.close();
  }
} finally { await browser.close(); }
console.log(`PASS guest success entry: ${passes} checks — the confirmation screen says where the access code is, IT/EN, 390/1280`);
