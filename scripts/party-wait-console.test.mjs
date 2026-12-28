// 28 Dec 2026 (Villa Center) — what the host sees while automatic sending waits
// for missing companions, and the shared deadline rule. The real
// lib/alloggiati-records.js partyWaitUntil and the real host-console.html chip
// functions in a sandbox with a fixed clock. Fictional rows only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const R = createRequire(import.meta.url)('../lib/alloggiati-records.js');
const hc = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
let passes = 0; const ok = (n, f) => { f(); passes++; console.log('  ✓ ' + n); };
const rome = d => d.toLocaleString('sv-SE', { timeZone: 'Europe/Rome' }).slice(0, 16);
const prop = { checkin_time: '15:00' };

ok('partyWaitUntil: one-night stay checked in on the arrival day → 2 hours later', () => {
  assert.equal(rome(R.partyWaitUntil({ arrival_date: '2026-12-28', departure_date: '2026-12-29', submitted_at: '2026-12-28T08:49:00Z' }, prop)), '2026-12-28 11:49');
});
ok('partyWaitUntil: one-night stay checked in before the arrival day → check-in start + 2 h', () => {
  assert.equal(rome(R.partyWaitUntil({ arrival_date: '2026-12-28', departure_date: '2026-12-29', submitted_at: '2026-12-26T10:00:00Z' }, prop)), '2026-12-28 17:00');
});
ok('partyWaitUntil: one-night late check-in at 22:30 → 00:30 (still before the 21:00 cut-off the next day)', () => {
  assert.equal(rome(R.partyWaitUntil({ arrival_date: '2026-12-28', departure_date: '2026-12-29', submitted_at: '2026-12-28T21:30:00Z' }, prop)), '2026-12-29 00:30');
});
ok('partyWaitUntil: longer stay → 21:00 Rome on the day after arrival; summer time too', () => {
  assert.equal(rome(R.partyWaitUntil({ arrival_date: '2026-12-24', departure_date: '2026-12-30', submitted_at: '2026-12-25T14:34:00Z' }, prop)), '2026-12-25 21:00');
  assert.equal(rome(R.partyWaitUntil({ arrival_date: '2026-07-10', departure_date: '2026-07-15', submitted_at: '2026-07-10T08:00:00Z' }, prop)), '2026-07-11 21:00');
});

// Console chips, from the real functions.
function hcFn(name) { const i = hc.indexOf('function ' + name + '('); assert.ok(i >= 0, name); let e = hc.indexOf('\n}', i); while (e > 0) { const t = hc.slice(i, e + 2); try { new vm.Script(t); return t; } catch { e = hc.indexOf('\n}', e + 2); } } throw Error(name); }
const one = { property_id: 'p1', booking_code: 'FICTIONAL-V', arrival_date: '2026-12-28', departure_date: '2026-12-29', alloggiati_status: 'pending', deleted_at: null };
const rows = [{ ...one, id: 'a', guest_type: 'head', party_size: 3, submitted_at: '2026-12-28T08:49:00Z' }, { ...one, id: 'b', guest_type: 'member', party_size: null, submitted_at: '2026-12-28T08:53:00Z' }];
function ctxAt(nowIso) {
  const RealDate = Date;
  class Clock extends RealDate { constructor(...a) { super(...(a.length ? a : [nowIso])); } static now() { return new RealDate(nowIso).getTime(); } }
  const ctx = vm.createContext({ Date: Clock, allCheckins: rows, propertyData: { alloggiati_autofile_mode: 'live', checkin_time: '15:00' },
    partyWaitUntil: R.partyWaitUntil, autofileDueAt: R.autofileDueAt, _isLateRow: () => false, _lateFilingButton: () => '', toast: () => {} });
  vm.runInContext(['_partyLeaderOf', '_partyMissingCount', '_partyMissingChip', '_renderAutofileRowChip'].map(hcFn).join('\n'), ctx);
  return ctx;
}
ok('while waiting: every row of the booking says «In attesa degli altri ospiti · invio entro 28/12, 11:49», not a past due time', () => {
  const c = ctxAt('2026-12-28T10:00:00Z');
  for (const r of rows) {
    const chip = c._renderAutofileRowChip(r, true);
    assert.match(chip, /data-party-waiting[\s\S]*In attesa degli altri ospiti · invio entro 28\/12, 11:49/);
    assert.doesNotMatch(chip, /Invio automatico:/);
  }
  assert.match(c._renderAutofileRowChip(rows[0], false), /Waiting for the other guests · sends by 28\/12, 11:49/);
});
ok('after the deadline the usual automatic-send chip comes back (the next run sends them)', () => {
  assert.doesNotMatch(ctxAt('2026-12-28T11:00:00Z')._renderAutofileRowChip(rows[0], true), /data-party-waiting/);
});
ok('the red «1 ospite mancante» label opens its explanation on tap (phones cannot hover)', () => {
  const chip = ctxAt('2026-12-28T10:00:00Z')._partyMissingChip(rows[0], true);
  assert.match(chip, /onclick="event\.stopPropagation\(\);toast\(this\.title\)"/);
  assert.match(chip, /title="Il primo ospite ha dichiarato 3 persone, ne sono registrate 2\./);
});
ok('the group header shows «2 ospiti registrati su 3 dichiarati» when fewer are registered than declared', () => {
  assert.match(hc, /\$\{rows\.length\} ospiti registrati su \$\{dec\} dichiarati/);
  assert.match(hc, /\$\{rows\.length\} guests registered of \$\{dec\} declared/);
  assert.match(hc, /buildLine, buildBatch, autofileDueAt, partyWaitUntil,\n\} = window\.AllogRecords;/);
});
console.log(`PASS party wait console: ${passes} checks — shared deadline (one-night 2 h, longer stays 21:00, DST); waiting label with the send-by time; tap explanation; declared count in the group header`);
