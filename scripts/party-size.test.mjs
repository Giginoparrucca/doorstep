// 29 Nov 2026 — «why can somebody select group and submit for 1 person only?»
// (booking rejected: «Capo Gruppo o Capo Famiglia con Ospiti Mancanti»;
// 10 of 92 heads of family/group never had a companion complete check-in).
//   1. Alloggiati type decided at filing from who is actually in the group.
//   2. The declared party size is stored (party_size) and correctable.
//   3. The host sees «N ospiti mancanti» and the 18:00 alert says so.
// Real functions, fictional data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const R = require('../lib/alloggiati-records.js');
let passes = 0;
const ok = (name, fn) => { fn(); passes++; console.log('  ✓ ' + name); };

// ── 1. filing type follows the group ────────────────────────────────
const base = { surname: 'FITTIZIA', name: 'ANNA', sex: 'F', date_of_birth: '1980-01-01', place_of_birth: 'ROMA', birth_province: 'RM',
  birth_country: 'Italia', citizenship: 'Italia', document_type: 'IDENT', document_number: 'AA0000000', doc_issue_place: 'ROMA',
  arrival_date: '2026-11-27', nights: 2, booking_code: 'WB-FIT1' };
const member = { ...base, name: 'LUCA', sex: 'M', document_type: '', document_number: '', doc_issue_place: '' };
const types = rows => R.buildBatch(rows).lines.map(l => l.slice(0, 2));
ok('a head of family alone is filed as single (16)', () => assert.deepEqual(types([{ ...base, id: 'h', guest_type: 'head' }]), ['16']));
ok('a group leader alone is filed as single (16)', () => assert.deepEqual(types([{ ...base, id: 'g', guest_type: 'group' }]), ['16']));
ok('head + member stay 17 + 19', () => assert.deepEqual(types([{ ...base, id: 'h', guest_type: 'head' }, { ...member, id: 'm', guest_type: 'member' }]), ['17', '19']));
ok('group + group member stay 18 + 20', () => assert.deepEqual(types([{ ...base, id: 'g', guest_type: 'group' }, { ...member, id: 'm', guest_type: 'group_member' }]), ['18', '20']));
ok('a single with a family member becomes head (17)', () => assert.deepEqual(types([{ ...base, id: 's', guest_type: 'single' }, { ...member, id: 'm', guest_type: 'member' }]), ['17', '19']));
ok('a single with a group member becomes group leader (18)', () => assert.deepEqual(types([{ ...base, id: 's', guest_type: 'single' }, { ...member, id: 'm', guest_type: 'group_member' }]), ['18', '20']));
ok('separate bookings are judged separately; input rows are not changed', () => {
  const rows = [{ ...base, id: 'h', guest_type: 'head' }, { ...base, booking_code: 'WB-FIT2', id: 'h2', guest_type: 'head' }, { ...member, booking_code: 'WB-FIT2', id: 'm2', guest_type: 'member' }];
  assert.deepEqual(types(rows), ['16', '17', '19']);
  assert.equal(rows[0].guest_type, 'head', 'stored data untouched');
});

// ── 3a. who is incomplete (server alert) ────────────────────────────
const { partyIncompleteCodes } = await import('../api/alloggiati.js');
ok('the 18:00 alert finds bookings with guests missing', () => {
  assert.deepEqual(partyIncompleteCodes([
    { booking_code: 'A', guest_type: 'head', party_size: 3 }, { booking_code: 'A', guest_type: 'member', party_size: null },
    { booking_code: 'B', guest_type: 'head', party_size: 2 }, { booking_code: 'B', guest_type: 'member' },
    { booking_code: 'C', guest_type: 'single', party_size: null },
    { booking_code: 'D', guest_type: 'group', party_size: 4 }]), ['A', 'D']);
});
const allog = fs.readFileSync(new URL('../api/alloggiati.js', import.meta.url), 'utf8');
ok('the heads-up reads party_size and words both cases', () => {
  assert.match(allog, /select=booking_code,guest_type,party_size'/);
  assert.match(allog, /Stanotte verranno inviati solo gli ospiti registrati/);
});

// ── 2. guest gateway: stored, validated, correctable ───────────────
const gw = fs.readFileSync(new URL('../api/guest.js', import.meta.url), 'utf8');
const writeFields = vm.runInNewContext(gw.match(/const CHECKIN_WRITE_FIELDS = (\[[\s\S]*?\]);/)[1]);
const readFields = vm.runInNewContext(gw.match(/const CHECKIN_READ_FIELDS = (\[[\s\S]*?\]);/)[1]);
ok('party_size is written and read back', () => { assert.ok(writeFields.includes('party_size')); assert.ok(readFields.includes('party_size')); });
const helpers = gw.slice(gw.indexOf('function pickFields('));
const ctxV = vm.createContext({ CodiceFiscale: require('../lib/codice-fiscale.js'), AllogRecords: R, console });
vm.runInContext(helpers, ctxV);
ok('party_size must be 1–50', () => {
  for (const bad of [0, 51, 2.5, 'tre']) assert.ok(ctxV.validateCheckinRecord({ party_size: bad }, { requireAll: false }).includes('party_size'), String(bad));
  for (const good of [1, 3, 50]) assert.ok(!ctxV.validateCheckinRecord({ party_size: good }, { requireAll: false }).includes('party_size'), String(good));
});
// doPartySizeSet with a fake database.
const fnSrc = gw.slice(gw.indexOf('async function doPartySizeSet('), gw.indexOf('async function doCheckinUpdate('));
function gateway(rows) {
  const patches = [];
  const ctx = vm.createContext({ SUPABASE_URL: 'https://db.invalid', SERVICE_KEY: 'k', supabaseAuthHeaders: () => ({}),
    pgrestGET: async url => { assert.match(url, /booking_code=eq\.WB-FIT1/); assert.match(url, /is_test=eq\.false/); return { ok: true, json: async () => rows }; },
    fetch: async (url, opts) => { patches.push({ url, body: JSON.parse(opts.body) }); return { ok: true, json: async () => [{ id: 'x' }] }; } });
  vm.runInContext(fnSrc, ctx);
  const call = async (bookingCode, body) => { let status, json; const res = { status(s) { status = s; return this; }, json(j) { json = j; return this; } }; await ctx.doPartySizeSet(res, 'p1', bookingCode, body, false); return { status, json }; };
  return { call, patches };
}
const two = [{ id: 'h', guest_type: 'head', submitted_at: '1' }, { id: 'm', guest_type: 'member', submitted_at: '2' }];
{
  const g = gateway(two);
  const r = await g.call('WB-FIT1', { count: 2 });
  ok('the guest can lower the party size to those registered; stored on the first guest', () => {
    assert.equal(r.status, 200); assert.equal(JSON.stringify(r.json), JSON.stringify({ party_size: 2, registered: 2 }));
    assert.match(g.patches[0].url, /id=eq\.h&/); assert.equal(JSON.stringify(g.patches[0].body), '{"party_size":2}');
  });
  const low = await g.call('WB-FIT1', { count: 1 });
  ok('never below the guests already registered', () => { assert.equal(low.status, 400); assert.equal(low.json.error, 'below_registered'); });
  const bad = await g.call('WB-FIT1', { count: 0 });
  ok('invalid counts refused', () => assert.equal(bad.status, 400));
  const noBooking = await g.call(null, { count: 2 });
  ok('a property-only link cannot change it', () => assert.equal(noBooking.status, 403));
}
ok('party_size_set is rate-limited like other check-in writes', () => assert.match(gw, /\['checkin_insert', 'checkin_update', 'party_size_set', 'track_event'\]\.includes\(action\)/));

// ── 2b. guest app ──────────────────────────────────────────────────
const app = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function appFn(name) { let i = app.indexOf('function ' + name + '('); assert.ok(i >= 0, name); if (app.slice(i - 6, i) === 'async ') i -= 6; let e = app.indexOf('\n}', i); while (e > 0) { const t = app.slice(i, e + 2); try { new vm.Script(t); return t; } catch { e = app.indexOf('\n}', e + 2); } } throw new Error(name); }
const appCtx = vm.createContext({ _bookingStay: null, _entryLastResponse: null });
vm.runInContext(appFn('_partyMissing'), appCtx);
ok('the guest app counts missing guests from the declared size (any property)', () => {
  assert.equal(appCtx._partyMissing([{ guest_type: 'head', party_size: 3 }]), 2);
  assert.equal(appCtx._partyMissing([{ guest_type: 'head', party_size: 2 }, { guest_type: 'member' }]), 0);
  assert.equal(appCtx._partyMissing([{ guest_type: 'single' }]), 0, 'older rows without a size: nothing missing');
});
ok('the first guest sends the declared size; companions do not', () => assert.match(app, /\.\.\.\(!isReopenedCheckin && currentGuestIdx === 0 \? \{ party_size: totalGuests \} : \{\}\)/));
ok('«In realtà siamo di meno» and «termina qui» call party_size_set', () => {
  assert.match(appFn('setPartySize'), /_guestCall\('party_size_set', \{ count \}\)/);
  assert.match(appFn('stopPartyHere'), /_guestCall\('party_size_set', \{ count \}\)[\s\S]*_finishCheckinFlow\(nights\)/);
  assert.match(app, /In realtà siamo di meno/); assert.match(app, /Siamo solo in \$\{savedSoFar\}: termina qui/);
});

// ── 3b. host console chip ──────────────────────────────────────────
const hc = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
function hcFn(name) { const i = hc.indexOf('function ' + name + '('); let e = hc.indexOf('\n}', i); while (e > 0) { const t = hc.slice(i, e + 2); try { new vm.Script(t); return t; } catch { e = hc.indexOf('\n}', e + 2); } } throw new Error(name); }
const rowsHc = [{ id: 'h', property_id: 'p1', booking_code: 'WB-FIT1', guest_type: 'head', party_size: 3 }, { id: 'm', property_id: 'p1', booking_code: 'WB-FIT1', guest_type: 'member' }];
const hcCtx = vm.createContext({ allCheckins: rowsHc });
vm.runInContext(hcFn('_partyMissingCount') + hcFn('_partyMissingChip'), hcCtx);
ok('the host sees «1 ospite mancante» on the first guest only', () => {
  assert.match(hcCtx._partyMissingChip(rowsHc[0], true), /data-party-missing="1"[\s\S]*1 ospite mancante/);
  assert.equal(hcCtx._partyMissingChip(rowsHc[1], true), '', 'not on companions');
  assert.equal(hcCtx._partyMissingChip({ ...rowsHc[0], party_size: null }, true), '', 'older rows: no chip');
  assert.match(hc, /\$\{autofileChip\}\$\{partyChip\}/);
});

// ── migration ──────────────────────────────────────────────────────
const mig = fs.readFileSync(new URL('../supabase/migrations/20261129100000_checkins_party_size.sql', import.meta.url), 'utf8');
ok('migration: nullable smallint 1–50, idempotent', () => {
  assert.match(mig, /ADD COLUMN IF NOT EXISTS party_size smallint/); assert.match(mig, /BETWEEN 1 AND 50/); assert.match(mig, /duplicate_object/);
});
console.log(`PASS party-size: ${passes} checks — lone head/group filed as single, single with companions as head/group, declared size stored/validated/correctable, guest app and console show the gap, 18:00 alert names it`);
