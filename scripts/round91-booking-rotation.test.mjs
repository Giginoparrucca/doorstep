// Round 91 (audit WBNB-Y013) — a new Booking.com reservation never takes over
// another booking's guest link. The real mergeBookingRollingUIDs from
// api/ical-sync.js against a fictional PostgREST (filter → rows, PATCH) for
// ota_reservations. Reproduces the bug (same checkout + different UID was enough
// to merge) and keeps the real daily UID rotation working. Fictional data only.
import assert from 'node:assert/strict';
const I = await import('../api/ical-sync.js');
assert.equal(typeof I.isRotationOf, 'function', 'rotation check exists (absent before Round 91: the bug)');
const P = '11111111-1111-4111-8111-111111111111', TODAY = '2026-12-23';
let table = [], patches = [];
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url)); const q = u.searchParams;
  assert.equal(u.pathname, '/rest/v1/ota_reservations');
  const v = k => (q.get(k) || '').replace(/^(eq|neq)\./, '');
  if ((init.method || 'GET') === 'GET') {
    const uidParam = q.get('uid') || '';
    const uidIn = uidParam.startsWith('in.(') ? uidParam.slice(4, -1).split(',').map(x => x.replace(/"/g, '')) : null;
    const rows = table.filter(r => r.property_id === v('property_id') && r.platform === 'booking' && !r.deleted_at
      && r.status === (q.get('status') || 'eq.active').slice(3)
      && (!q.get('entry_type') || r.entry_type === 'reservation')
      && (uidIn ? uidIn.includes(r.uid) : (!r.covered_by_reservation_id && r.checkout_date === v('checkout_date') && r.uid !== v('uid')
        && (q.get('room_id') === 'is.null' ? !r.room_id : r.room_id === v('room_id'))))
      && (!q.get('updated_at') || (r.updated_at || '') >= q.get('updated_at').slice(4))
      && (!q.get('checkin_date') || r.checkin_date <= q.get('checkin_date').slice(4)));
    return Response.json(rows.map(({ id, uid, checkin_date }) => ({ id, uid, checkin_date })));
  }
  const id = v('id'); const body = JSON.parse(init.body); patches.push({ id, uid: body.uid });
  Object.assign(table.find(r => r.id === id), body); return Response.json([]);
};
const row = (id, uid, ci, co, extra = {}) => ({ id, uid, property_id: P, platform: 'booking', entry_type: 'reservation', status: 'active', checkin_date: ci, checkout_date: co, room_id: null, booking_code: 'BKG-' + id, ...extra });
const ev = (uid, ci, co) => ({ uid, entry_type: 'reservation', checkin_date: ci, checkout_date: co, summary: 'CLOSED - Not available', raw: {} });
const merge = async events => { patches = []; const seen = {}; const kept = await I.mergeBookingRollingUIDs(P, events, 'k', 'k', seen, { today: TODAY }); return { kept: kept.map(k => k.uid), patches, seen: [...(seen.booking || [])] }; };
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

await ok('true daily rotation (future stay): old UID gone, same dates → merged; booking code and arrival kept', async () => {
  table = [row('a', 'U1', '2026-12-28', '2027-01-02')];
  const r = await merge([ev('U2', '2026-12-28', '2027-01-02')]);
  assert.deepEqual(r.kept, []); assert.deepEqual(r.patches, [{ id: 'a', uid: 'U2' }]);
  assert.equal(table[0].booking_code, 'BKG-a'); assert.equal(table[0].checkin_date, '2026-12-28');
});
await ok('true rotation of a stay in progress: start rolled forward to today → merged; the real arrival is kept', async () => {
  table = [row('a', 'U1', '2026-12-20', '2026-12-27')];
  const r = await merge([ev('U2', TODAY, '2026-12-27')]);
  assert.deepEqual(r.patches, [{ id: 'a', uid: 'U2' }]); assert.equal(table[0].checkin_date, '2026-12-20');
});
await ok('Trullo Verde Ulivo, 25 Dec 2026: the stay 23–30 listed as 26–30 (tomorrow) under a new UID, old UID and the closed-dates event gone → merged, no new booking', async () => {
  table = [row('a', 'U1', '2026-12-23', '2026-12-30'), row('b', 'U9', '2026-12-25', '2026-12-30', { entry_type: 'block', status: 'cancelled' })];
  const r = await I.mergeBookingRollingUIDs(P, [ev('U3', '2026-12-26', '2026-12-30')], 'k', 'k', {}, { today: '2026-12-25' });
  assert.deepEqual(r.map(x => x.uid), [], 'no new row');
  assert.equal(table[0].uid, 'U3'); assert.equal(table[0].checkin_date, '2026-12-23', 'real arrival kept'); assert.equal(table[0].booking_code, 'BKG-a');
});
await ok('reproduce: a cancellation rebooked up to the same checkout is a NEW reservation (the guest link stays with the original)', async () => {
  table = [row('a', 'U1', '2026-12-28', '2027-01-02')];
  const r = await merge([ev('U2', '2026-12-30', '2027-01-02')]); // future start, not «rolled to today or tomorrow»
  assert.deepEqual(r.patches, [], 'nothing moved'); assert.deepEqual(r.kept, ['U2']);
  assert.equal(table[0].uid, 'U1');
});
await ok('reproduce: two units on one property-level feed leaving the same day — the listed UID is a live, different reservation', async () => {
  table = [row('a', 'U1', '2026-12-26', '2027-01-02')];
  const r = await merge([ev('U1', '2026-12-26', '2027-01-02'), ev('U2', '2026-12-26', '2027-01-02')]);
  assert.deepEqual(r.patches, []); assert.deepEqual(r.kept.sort(), ['U1', 'U2']);
});
await ok('dates that cannot be a rotation are never merged: an earlier start, or a start rolled past today', async () => {
  table = [row('a', 'U1', '2026-12-28', '2027-01-02')];
  assert.deepEqual((await merge([ev('U2', '2026-12-27', '2027-01-02')])).patches, [], 'start moved backwards');
  table = [row('a', 'U1', '2026-12-20', '2026-12-27')];
  assert.deepEqual((await merge([ev('U2', '2026-12-25', '2026-12-27')])).patches, [], 'start beyond tomorrow');
});
await ok('two candidates that both fit stay ambiguous → no merge (unchanged rule)', async () => {
  table = [row('a', 'U1', '2026-12-28', '2027-01-02'), row('b', 'U0', '2026-12-28', '2027-01-02')];
  assert.deepEqual((await merge([ev('U2', '2026-12-28', '2027-01-02')])).patches, []);
});
await ok('isRotationOf and romeTodayYmd', async () => {
  const feed = new Set(['U2']);
  assert.equal(I.isRotationOf({ uid: 'U1', checkin_date: '2026-12-20' }, { checkin_date: '2026-12-23' }, feed, '2026-12-23'), true);
  assert.equal(I.isRotationOf({ uid: 'U2', checkin_date: '2026-12-20' }, { checkin_date: '2026-12-20' }, feed, '2026-12-23'), false, 'listed UID');
  assert.equal(I.romeTodayYmd(new Date('2026-12-23T23:30:00Z')), '2026-12-24', 'Rome date, not UTC');
});
await ok('Casa dolce casa, 1 Jan 2027: the stay 1–5 was cancelled by the 04:00 sync (dropped from the feed), then listed 2–5 under a new UID → the original is restored with its arrival, no new booking', async () => {
  const recent = new Date(Date.now() - 6 * 3600 * 1000).toISOString();
  table = [row('a', 'U1', '2027-01-01', '2027-01-05', { status: 'cancelled', updated_at: recent })];
  const r = await I.mergeBookingRollingUIDs(P, [ev('U2', '2027-01-02', '2027-01-05')], 'k', 'k', {}, { today: '2027-01-01' });
  assert.deepEqual(r.map(x => x.uid), [], 'no new booking');
  assert.deepEqual([table[0].status, table[0].uid, table[0].checkin_date, table[0].booking_code], ['active', 'U2', '2027-01-01', 'BKG-a']);
});
await ok('never restored: a cancellation older than 48 h, a future stay (not started by tomorrow), or dates that are not a rotation', async () => {
  const old = new Date(Date.now() - 72 * 3600 * 1000).toISOString(), recent = new Date(Date.now() - 6 * 3600 * 1000).toISOString();
  table = [row('a', 'U1', '2027-01-01', '2027-01-05', { status: 'cancelled', updated_at: old })];
  assert.deepEqual((await I.mergeBookingRollingUIDs(P, [ev('U2', '2027-01-02', '2027-01-05')], 'k', 'k', {}, { today: '2027-01-01' })).map(x => x.uid), ['U2'], 'old cancellation');
  table = [row('a', 'U1', '2027-01-10', '2027-01-15', { status: 'cancelled', updated_at: recent })];
  assert.deepEqual((await I.mergeBookingRollingUIDs(P, [ev('U2', '2027-01-10', '2027-01-15')], 'k', 'k', {}, { today: '2027-01-01' })).map(x => x.uid), ['U2'], 'future stay: a real cancellation and a new booking');
  table = [row('a', 'U1', '2027-01-01', '2027-01-05', { status: 'cancelled', updated_at: recent })];
  assert.deepEqual((await I.mergeBookingRollingUIDs(P, [ev('U2', '2026-12-30', '2027-01-05')], 'k', 'k', {}, { today: '2027-01-01' })).map(x => x.uid), ['U2'], 'earlier start: not a rotation');
  assert.equal(table[0].status, 'cancelled');
});
await ok('same UID, start trimmed to tomorrow on the arrival day → the stored arrival is kept (the nightly sync never moves it later)', async () => {
  table = [row('a', 'U1', '2027-01-01', '2027-01-05')];
  const events = [ev('U1', '2027-01-02', '2027-01-05'), ev('U7', '2027-01-20', '2027-01-22')];
  await I.mergeBookingRollingUIDs(P, events, 'k', 'k', {}, { today: '2027-01-01' });
  assert.equal(events[0].checkin_date, '2027-01-01', 'arrival kept for the upsert');
  const far = [ev('U1', '2027-01-03', '2027-01-05')];
  await I.mergeBookingRollingUIDs(P, far, 'k', 'k', {}, { today: '2027-01-01' });
  assert.equal(far[0].checkin_date, '2027-01-03', 'a real date change (beyond tomorrow) still passes');
});
console.log(`PASS round91 booking rotation: ${passes} checks — real Booking UID rotation still merged (future and in-progress stays); same-checkout cancellations and shared-feed units never take over another booking`);
