// 24 Dec 2026 (Trullo Verde Ulivo) — Booking.com closed dates listed on top of a
// live stay (single unit) are stored as a block, not as a second booking. The real
// classifyBookingOverlaps from api/ical-sync.js against a fictional PostgREST
// (property_rooms, ota_reservations with eq/neq/lt/gt/is filters). Fictional data.
import assert from 'node:assert/strict';
const I = await import('../api/ical-sync.js');
const P = '11111111-1111-4111-8111-111111111111', ROOM = '22222222-2222-4222-8222-222222222222';
let table = [], rooms = [], reads = 0;
globalThis.fetch = async url => {
  reads++;
  const u = new URL(String(url)); const q = u.searchParams;
  if (u.pathname === '/rest/v1/property_rooms') return Response.json(rooms);
  assert.equal(u.pathname, '/rest/v1/ota_reservations');
  let rows = table.filter(r => !r.deleted_at && r.property_id === q.get('property_id').slice(3));
  for (const [k, v] of q) {
    if (['property_id', 'select', 'limit', 'deleted_at'].includes(k)) continue;
    const [op, ...rest] = v.split('.'); const val = rest.join('.');
    rows = rows.filter(r => op === 'eq' ? String(r[k]) === val : op === 'neq' ? String(r[k]) !== val : op === 'lt' ? r[k] < val : op === 'gt' ? r[k] > val
      : op === 'is' ? (val === 'null' ? r[k] == null : true) : true);
  }
  return Response.json(rows.map(r => ({ uid: r.uid, platform: r.platform, entry_type: r.entry_type })));
};
const res = (code, uid, ci, co, extra = {}) => ({ booking_code: code, uid, property_id: P, platform: 'booking', entry_type: 'reservation', status: 'active', is_test: false,
  checkin_date: ci, checkout_date: co, room_id: null, covered_by_reservation_id: null, deleted_at: null, ...extra });
const ev = (uid, ci, co) => ({ uid, entry_type: 'reservation', checkin_date: ci, checkout_date: co, summary: 'CLOSED - Not available', raw: {} });
const run = async (events, opts = {}) => (await I.classifyBookingOverlaps(P, events, 'k', 'k', opts)).map(r => [r.uid, r.entry_type]);
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

await ok('Trullo case: a new event 25–30 inside the live stay 23–30 (still in the feed) → block; the stay stays a reservation', async () => {
  rooms = []; table = [res('TRU-5XJGLW', 'U1', '2026-12-23', '2026-12-30')];
  assert.deepEqual(await run([ev('U1', '2026-12-24', '2026-12-30'), ev('U2', '2026-12-25', '2026-12-30')]), [['U1', 'reservation'], ['U2', 'block']]);
});
await ok('an event already stored as a reservation is never demoted (two overlapping events cannot block each other)', async () => {
  table = [res('A', 'U1', '2026-12-23', '2026-12-30'), res('B', 'U2', '2026-12-25', '2026-12-30')];
  assert.deepEqual(await run([ev('U1', '2026-12-24', '2026-12-30'), ev('U2', '2026-12-25', '2026-12-30')]), [['U1', 'reservation'], ['U2', 'reservation']]);
});
await ok('once cleaned up to a block it stays a block while the stay is live', async () => {
  table = [res('A', 'U1', '2026-12-23', '2026-12-30'), res('B', 'U2', '2026-12-25', '2026-12-30', { entry_type: 'block' })];
  assert.deepEqual(await run([ev('U1', '2026-12-24', '2026-12-30'), ev('U2', '2026-12-25', '2026-12-30')]), [['U1', 'reservation'], ['U2', 'block']]);
});
await ok('a cancelled stay (its UID gone from the feed) does not block a real new booking on the same dates', async () => {
  table = [res('A', 'U1', '2026-12-23', '2026-12-30')];
  assert.deepEqual(await run([ev('U2', '2026-12-25', '2026-12-30')]), [['U2', 'reservation']]);
});
await ok('closed dates echoing an Airbnb stay on the same unit → block', async () => {
  table = [res('AIR', 'A1@airbnb', '2026-12-31', '2027-01-02', { platform: 'airbnb' })];
  assert.deepEqual(await run([ev('U9', '2026-12-31', '2027-01-02')]), [['U9', 'block']]);
});
await ok('no overlap → reservation; touching days (checkout = next check-in) are not an overlap', async () => {
  table = [res('A', 'U1', '2026-12-23', '2026-12-30')];
  assert.deepEqual(await run([ev('U1', '2026-12-24', '2026-12-30'), ev('U3', '2026-12-30', '2027-01-03')]), [['U1', 'reservation'], ['U3', 'reservation']]);
});
await ok('a property with rooms and a property-level feed is left alone (several units can overlap); a room-assigned feed is checked within its room', async () => {
  rooms = [{ id: ROOM }]; table = [res('A', 'U1', '2026-12-23', '2026-12-30')];
  assert.deepEqual(await run([ev('U1', '2026-12-24', '2026-12-30'), ev('U2', '2026-12-25', '2026-12-30')]), [['U1', 'reservation'], ['U2', 'reservation']]);
  table = [res('A', 'U1', '2026-12-23', '2026-12-30', { room_id: ROOM })];
  assert.deepEqual(await run([ev('U1', '2026-12-24', '2026-12-30'), ev('U2', '2026-12-25', '2026-12-30')], { feedRoomId: ROOM }), [['U1', 'reservation'], ['U2', 'block']]);
});
await ok('wiring: called for Booking feeds right after the rotation merge, with the feed\'s room', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../api/ical-sync.js', import.meta.url), 'utf8');
  assert.match(src, /rows = await mergeBookingRollingUIDs\([^)]*\);\n\s*\/\/[^\n]*\n\s*rows = await classifyBookingOverlaps\(propertyId, rows, apikey, bearer, \{ feedRoomId \}\);/);
});
console.log(`PASS booking overlap block: ${passes} checks — closed dates on a live single-unit stay become a block; reservations never demoted; cancellations, other units and touching days unaffected`);
