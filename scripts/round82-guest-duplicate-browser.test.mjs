// Round 82 Phase 2 — guest form duplicate check. The real functions from index.html
// (_guestKeyPart, _findDuplicateGuest, _duplicateGuestText) in Chromium at 390/1280,
// IT/EN; the real saveCurrentGuest wiring (checked before any request, server answer
// mapped, button disabled at once); and the page's keys equal the database's keys
// (public.checkin_name_key / checkin_document_key from the real migration, PGlite).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const fn = name => { const a = src.indexOf('function ' + name + '('); assert.ok(a > 0, name); return src.slice(a, src.indexOf('\n}\n', a) + 2); };
const helpers = [src.slice(src.indexOf('function _guestKeyPart('), src.indexOf('\n', src.indexOf('function _guestKeyPart('))), fn('_findDuplicateGuest'), fn('_duplicateGuestText')].join('\n');
let passes = 0;

// Wiring in the real save function.
{
  const save = fn('saveCurrentGuest');
  const iDup = save.indexOf('_findDuplicateGuest(record'), iSend = save.indexOf('await saveEntryGuest(');
  assert.ok(iDup > 0 && iDup < iSend, 'checked before any request');
  assert.match(save, /btn\.disabled = true;/); assert.ok(save.indexOf('btn.disabled = true;') < iDup, 'button disabled at once (double tap)');
  assert.match(save, /if \(errMsg === 'duplicate_guest'\) saveError\.duplicate = insertR\?\.data\?\.match === 'document' \? 'document' : 'name';/);
  assert.match(save, /alert\(err\.duplicate\s*\? _duplicateGuestText\(err\.duplicate\)/);
  passes++; console.log('  ✓ saveCurrentGuest: duplicate check before sending, button disabled first, server answer mapped');
}
// Page keys == database keys.
{
  const { PGlite } = await import('@electric-sql/pglite');
  const sql = fs.readFileSync(new URL('../supabase/migrations/20261207150000_round82_unique_guests.sql', import.meta.url), 'utf8');
  const db = new PGlite(); await db.exec('create role anon; create role authenticated; create role service_role;');
  await db.exec(sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.checkin_name_key'), sql.indexOf('COMMENT ON FUNCTION public.checkin_name_key')));
  const part = new Function(helpers.split('\n')[0] + '; return _guestKeyPart;')();
  for (const [s, n] of [["D'Àngelo", 'Maria-Luisa'], ['  MÜLLER ', 'José'], ['Ñúñez', 'Çelik'], ['O Brien', 'Anne Marie'], ['ÿves', 'ÉLODIE']]) {
    const dbKey = (await db.query(`select public.checkin_name_key($1,$2,'1990-01-02') k`, [s, n])).rows[0].k;
    assert.equal(part(s) + '|' + part(n) + '|1990-01-02', dbKey, `${s} ${n}`);
  }
  passes++; console.log('  ✓ the page normalises names exactly like the database');
}
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
try {
  for (const width of [390, 1280]) for (const lang of ['it', 'en']) {
    const page = await browser.newPage({ viewport: { width, height: 800 } }); const errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.setContent('<!doctype html><meta charset="utf-8"><body></body>');
    await page.addScriptTag({ content: `let lang=${JSON.stringify(lang)};\n${helpers}` });
    const r = await page.evaluate(() => {
      const anna = { surname: 'Bianchi', name: 'Anna', date_of_birth: '1985-03-04', document_number: 'CA12345AB' };
      return {
        byName: _findDuplicateGuest({ surname: ' BIANCHI', name: 'ànna', date_of_birth: '1985-03-04', document_number: '' }, [anna]),
        byDoc: _findDuplicateGuest({ surname: 'Verdi', name: 'Luca', date_of_birth: '1990-01-01', document_number: 'ca 12345-ab' }, [anna]),
        twin: _findDuplicateGuest({ surname: 'Bianchi', name: 'Marta', date_of_birth: '1985-03-04', document_number: '' }, [anna]),
        noDocs: _findDuplicateGuest({ surname: 'Rossi', name: 'Pia', date_of_birth: '2000-01-01', document_number: '' }, [{ surname: 'Neri', name: 'Ugo', date_of_birth: '2001-01-01', document_number: '' }]),
        self: _findDuplicateGuest(anna, [anna]),
        textName: _duplicateGuestText('name'), textDoc: _duplicateGuestText('document'),
      };
    });
    assert.equal(r.byName, 'name'); assert.equal(r.byDoc, 'document'); assert.equal(r.twin, null); assert.equal(r.noDocs, null); assert.equal(r.self, null);
    if (lang === 'it') {
      assert.equal(r.textName, 'Questo ospite è già registrato per questa prenotazione (stesso nome e data di nascita). Controlla i dati o passa all’ospite successivo.');
      assert.match(r.textDoc, /\(stesso documento\)/);
    } else {
      assert.equal(r.textName, 'This guest is already registered for this booking (same name and date of birth). Check the details or move on to the next guest.');
      assert.match(r.textDoc, /\(same document\)/);
    }
    assert.deepEqual(errors, []); passes++; console.log(`  ✓ ${width}px ${lang}: matches by name/date of birth and document, twins and self allowed, message`);
    await page.close();
  }
} finally { await browser.close(); }
console.log(`PASS round82 guest duplicate check: ${passes} checks — real form functions IT/EN at 390/1280, wiring before sending, page keys equal database keys`);
