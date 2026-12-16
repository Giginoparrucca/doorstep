// 9 Dec 2026 — the check-in confirmation says where the access code is (reported by a
// host: a guest waited for a «confirmation with the code»). 16 Dec 2026 (same host,
// again): the confirmation now shows the released code(s) themselves, large, and its
// button really opens Home (it called goTo('home'), a page that does not exist, so it
// threw and did nothing). The real renderSuccessEntry + code helpers from index.html
// in Chromium at 390/1280, IT/EN, for every entry state. Fictional data only.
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
  // Every page the guest app navigates to exists (the 9 Dec button went to 'home').
  const targets = [...new Set([...src.matchAll(/goTo\('([a-z]+)'\)/g)].map(m => m[1]))];
  assert.ok(targets.includes('welcome'));
  for (const t of targets) assert.ok(src.includes(`id="page-${t}"`), `goTo('${t}') has a page-${t}`);
  passes++; console.log(`  ✓ every goTo() target exists (${targets.join(', ')})`);
}
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
try {
  for (const width of [390, 1280]) for (const lang of ['it', 'en']) {
    const page = await browser.newPage({ viewport: { width, height: 800 } }); const errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.setContent('<!doctype html><meta charset="utf-8"><body><div id="checkinSuccess" class="checkin-success show"><div id="successEntry" role="status" style="display:none"></div></div><div id="checkinCard" style="margin-top:2000px">card</div></body>');
    await page.addScriptTag({ content: `let lang=${JSON.stringify(lang)}, _entryLastResponse=null, propertyData=null, reservationKeyboxCode=''; window.went=[]; function goTo(p){ went.push(p); }\n${['_isLockboxPlaceholder', '_resolveLockboxCodes', '_guestEntryCodes', '_entryCodeTitle', '_appendEntryCodes', 'renderSuccessEntry'].map(fn).join('\n')}` });
    // prop: the server's released property fields; room: the resolved room; rot: rotating code.
    const show = (er, o = {}) => page.evaluate(([er, o]) => {
      propertyData = o.prop || { show_fixed_lockbox_to_guest: false }; reservationKeyboxCode = o.rot || '';
      _entryLastResponse = er ? { data: { entry_release: er, property: propertyData, room: o.room || null } } : null; renderSuccessEntry();
      const b = document.getElementById('successEntry');
      return { shown: b.style.display !== 'none', text: b.textContent, buttons: b.querySelectorAll('button').length, codes: [...b.querySelectorAll('.entry-code-value')].map(x => x.textContent), labels: [...b.querySelectorAll('.entry-code-label')].map(x => x.textContent), size: parseFloat(getComputedStyle(b.querySelector('.entry-code-value') || b).fontSize) };
    }, [er, o]);
    await page.addStyleTag({ content: '.entry-code-value{font-size:1.8rem}' });
    const ok = { state: 'available', reason: 'checkin_complete', allow_entry: true, submitted: 1, expected: 1, release_at: null };
    // The code itself, large, «usable now»; the button opens Home ('welcome').
    let c = await show(ok, { prop: { keybox_code: '4711#', show_fixed_lockbox_to_guest: true } });
    assert.deepEqual(c.codes, ['4711#']); assert.deepEqual(c.labels, [], 'one code: no label');
    assert.match(c.text, lang === 'it' ? /Il tuo codice d’ingresso.*Puoi usarlo da subito.*Non viene inviato per email/ : /Your entry code.*You can use it right away.*It is not sent by email/);
    assert.ok(c.size >= 24, 'large code');
    await page.locator('#successEntry button').click(); await page.waitForTimeout(120);
    assert.deepEqual(await page.evaluate(() => went), ['welcome'], 'the button opens Home (page-welcome)');
    // Several codes: building, guest (rotating) and room door, each labelled.
    c = await show(ok, { prop: { keybox_code: '4711#', show_fixed_lockbox_to_guest: true, rotating_lockbox_enabled: true }, rot: '8080', room: { door_code: '12AB' } });
    assert.deepEqual(c.codes, ['4711#', '8080', '12AB']);
    assert.deepEqual(c.labels, lang === 'it' ? ['Ingresso', 'Codice ospite', 'Porta della camera'] : ['Entrance', 'Guest code', 'Room door']);
    assert.match(c.text, lang === 'it' ? /I tuoi codici d’ingresso/ : /Your entry codes/);
    // Hidden by the host, a placeholder, or no code at all: no code shown, pointer to Home only.
    for (const prop of [{ keybox_code: '4711#', show_fixed_lockbox_to_guest: false }, { keybox_code: 'N/A' }, {}]) {
      c = await show(ok, { prop }); assert.deepEqual(c.codes, []); assert.match(c.text, lang === 'it' ? /Il tuo accesso è pronto/ : /Your access is ready/);
    }
    // A host code with markup is shown as text, never parsed.
    c = await show(ok, { prop: { keybox_code: '<img src=x onerror=alert(1)>', show_fixed_lockbox_to_guest: true } });
    assert.deepEqual(c.codes, ['<img src=x onerror=alert(1)>']); assert.equal(await page.locator('#successEntry img').count(), 0);
    // Not released: never a code, even if the property row still carries one.
    for (const er of [{ state: 'locked', reason: 'checkin_incomplete', allow_entry: false, submitted: 1, expected: 2 }, { state: 'scheduled', allow_entry: false, release_at: '2026-12-10T14:00:00Z' }]) {
      c = await show(er, { prop: { keybox_code: '4711#', show_fixed_lockbox_to_guest: true }, room: { door_code: '12AB' } }); assert.deepEqual(c.codes, []); assert.ok(!/4711|12AB/.test(c.text));
    }
    await page.evaluate(() => { window.went = []; });
    let r = await show({ state: 'legacy_available', reason: 'policy_off', allow_entry: true }, { prop: { keybox_code: '4711#' } });
    assert.ok(r.shown); assert.equal(r.buttons, 1); assert.deepEqual(r.codes, ['4711#'], 'properties without required check-in too');
    r = await show({ state: 'scheduled', reason: 'arrival_time', allow_entry: false, submitted: 2, expected: 2, release_at: '2026-12-10T14:00:00Z' });
    assert.match(r.text, lang === 'it' ? /sarà disponibile giovedì 10 dicembre.*15:00/ : /available on Thursday,? 10 December.*15:00/, r.text);
    r = await show({ state: 'locked', reason: 'checkin_incomplete', allow_entry: false, submitted: 1, expected: 2 });
    assert.match(r.text, lang === 'it' ? /quando tutti gli ospiti avranno fatto il check-in \(1 di 2\)/ : /once every guest has checked in \(1 of 2\)/); assert.equal(r.buttons, 0);
    for (const er of [null, { state: 'unavailable', reason: 'incomplete_read', allow_entry: false }]) { r = await show(er); assert.equal(r.shown, false, 'nothing misleading when the state is unknown'); }
    await page.evaluate(() => document.getElementById('checkinSuccess').classList.remove('show'));
    assert.equal((await show({ state: 'available', allow_entry: true })).shown, false, 'only on the confirmation screen');
    assert.deepEqual(errors, []); passes++; console.log(`  ✓ ${width}px ${lang}: released code(s) shown large (labels, hidden/placeholder, text only), button opens Home, scheduled with Rome time, incomplete count, never a code before release`);
    await page.close();
  }
} finally { await browser.close(); }
console.log(`PASS guest success entry: ${passes} checks — the confirmation screen shows the released entry code(s) and its button opens Home, IT/EN, 390/1280`);
