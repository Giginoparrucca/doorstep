// Round 78 Phase 3 — check-in steps in the guest property response.
// Actual signed-token handler (api/guest.js) + actual Round 66 loader/policy,
// fictional transport only (same harness as guest-room.test.mjs).
//   released → shared steps, then the resolved room's; signed URLs from the
//              private bucket; captions; no storage paths.
//   not released → count only: no URL, no caption.
//   forged room / property in the request body → ignored.
//   unresolved room → shared only. Expired session or walk-in token → nothing.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
process.env.GUEST_TOKEN_SECRET = createHash('sha256').update('fictional-round78-steps-test').digest('hex');
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fictional-service-key';
const { signGuestToken } = await import('../api/_guest-token.js');
const G = await import('../api/guest.js');
const handler = G.default;
const pid = '11111111-1111-4111-8111-111111111111', foreign = '22222222-2222-4222-8222-222222222222';
const roomA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', roomB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const booking = 'FICTIONAL-STEPS-STAY';
const st = (n, room, pos, type = 'photo', extra = {}) => ({ id: `cccccccc-0000-4000-8000-00000000000${n}`, room_id: room, position: pos, media_type: type,
  media_path: `${pid}/cccccccc-0000-4000-8000-00000000000${n}.${type === 'video' ? 'mp4' : 'jpg'}`,
  poster_path: type === 'video' ? `${pid}/cccccccc-0000-4000-8000-00000000000${n}-poster.jpg` : null,
  caption_it: `IT ${n} <b>x</b>`, caption_en: `EN ${n}`, ...extra });
// Round 79: a video still converting and one that failed are never signed, counted or described.
const STEPS = [st(2, null, 2), st(1, null, 1), st(3, roomA, 1, 'video'), st(4, roomB, 1),
  st(5, null, 3, 'video', { media_status: 'processing', caption_en: 'EN PROCESSING' }), st(6, roomA, 2, 'video', { media_status: 'failed', caption_en: 'EN FAILED' })].map(s => ({ media_status: 'ready', ...s }));
const byStatus = (params, rows) => params.get('media_status') ? rows.filter(s => 'eq.' + s.media_status === params.get('media_status')) : rows; // as PostgREST
const room = { id: roomA, property_id: pid, deleted_at: null, name: 'Fictional Blue', beds: 2, door_code: 'DOOR-A' };
const reservation = { id: 'fictional-reservation', property_id: pid, booking_code: booking, is_test: false, deleted_at: null, status: 'active',
  entry_type: 'reservation', room_id: roomA, checkin_date: '2099-01-01', checkout_date: '2099-01-02' };
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
let passes = 0;
const ok = async (name, fn) => { await fn(); passes++; console.log('  ✓ ' + name); };

async function run(o = {}) {
  const { token } = signGuestToken({ p: o.tokenProperty || pid, s: 'fictional-session', ...(o.walkIn ? {} : { b: booking }), t: false,
    exp: Math.floor(Date.now() / 1000) + (o.expired ? -60 : 3600) });
  const prop = { id: pid, name: 'Fictional house', entry_checkin_required: true, keybox_code: 'FIXED', access_method: 'ACCESS', show_fixed_lockbox_to_guest: true };
  const state = { snapshot_version: 2, property_id: pid, booking_code: booking, is_test: false, property_snapshot: prop, current_rows: [],
    reservation_snapshot: reservation, booking_id: 'fictional-booking', reservation_id: reservation.id, identity_version: 'fi', roster_version: 'fr',
    roster_source: 'host', roster_confirmed: true, expected_count: 1, slots: [{ id: 'fictional-slot', ordinal: 1 }], submissions: [],
    arrival_date: '2099-01-01', departure_date: '2099-01-02',
    released_manually: o.released !== false, manual_audit_id: o.released !== false ? 'fictional-audit' : null,
    override_audit: o.released !== false ? { id: 'fictional-audit', actor_id: 'fictional-host', created_at: new Date(Date.now() - 60000).toISOString() } : null,
    resolved_room_id: o.noRoom || o.conflict ? null : roomA, room_snapshot: o.noRoom || o.conflict ? null : room,
    room_resolution: o.conflict ? 'conflict' : o.noRoom ? 'none' : 'unique' };
  const calls = [];
  global.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname.startsWith('/storage/v1/object/sign/')) {
      calls.push({ sign: u.pathname, body: JSON.parse(init.body) });
      if (o.signFails) return response({ error: 'down' }, 503);
      return response(JSON.parse(init.body).paths.map(p => ({ path: p, signedURL: `/object/sign/entry-media/${p}?token=fictional-${p.length}`, error: null })));
    }
    const path = u.pathname.split('/rest/v1/')[1];
    calls.push({ path, params: u.searchParams });
    if (path === 'api_usage') return response([]);
    if (path === 'rpc/get_entry_access_booking_snapshot') return response(state);
    if (path === 'properties') return response([prop]);
    if (path === 'property_entry_steps') { assert.equal(u.searchParams.get('property_id'), `eq.${o.tokenProperty || pid}`, 'steps read is scoped to the token property'); assert.equal(u.searchParams.get('media_status'), 'eq.ready', 'Round 79: only converted steps'); return response(byStatus(u.searchParams, STEPS)); }
    if (path === 'ota_reservations' && u.searchParams.get('select') === 'id,status,deleted_at') return response([]);
    if (path === 'checkins') return response([{ id: 'fictional-checkin', property_id: pid, booking_code: booking, is_test: false, room_id: null, departure_date: '2099-01-02' }]);
    if (path === 'ota_reservations') return response([reservation]);
    if (path === 'property_rooms') return response([room]);
    return response([]);
  };
  let body, status;
  await handler({ method: 'POST', headers: { authorization: `Bearer ${token}`, origin: 'https://app.welcomebnb.it' },
    body: { action: 'property', property_id: foreign, booking_code: 'FORGED', room_id: roomB, is_test: true } },
  { setHeader() {}, status(v) { status = v; return this; }, json(v) { body = v; return this; }, end() { return this; } });
  return { status, body, calls };
}

await ok('released: shared steps in order, then the resolved room; room B never; signed private URLs; no storage paths', async () => {
  const { status, body, calls } = await run();
  assert.equal(status, 200); assert.equal(body.entry_release.allow_entry, true);
  assert.deepEqual(body.entry_steps.map(s => s.caption_en), ['EN 1', 'EN 2', 'EN 3'], 'shared 1, 2, then room A; forged room B ignored');
  assert.equal(body.entry_steps[2].type, 'video'); assert.match(body.entry_steps[2].poster_url, /-poster\.jpg\?token=/);
  for (const s of body.entry_steps) {
    assert.match(s.url, /^https:\/\/.+\/storage\/v1\/object\/sign\/entry-media\/.+\?token=/, 'absolute signed URL in entry-media');
    assert.ok(Date.parse(s.expires_at) > Date.now() + 50 * 60 * 1000, '60-minute links');
  }
  assert.ok(!JSON.stringify(body).includes('"media_path"') && !JSON.stringify(body).includes('room_id'), 'no paths or room ids sent');
  assert.equal(body.entry_steps[0].caption_it, 'IT 1 <b>x</b>', 'caption sent as data; the page renders it as text');
  const sign = calls.find(c => c.sign); assert.equal(sign.sign, '/storage/v1/object/sign/entry-media'); assert.equal(sign.body.expiresIn, 3600);
  assert.ok(!sign.body.paths.some(p => p.includes('00000000004')), "room B's file is not even signed");
  assert.equal(body.entry_steps_count, undefined);
  assert.ok(!/PROCESSING|FAILED|00000000005|00000000006/.test(JSON.stringify(body)) && !sign.body.paths.some(p => /0000000000[56]/.test(p)), 'Round 79: no processing/failed step, not even signed');
});

await ok('not released (check-in incomplete, Round 66 ON): count only — no URL, no caption, nothing signed', async () => {
  const { body, calls } = await run({ released: false });
  assert.equal(body.entry_release.allow_entry, false);
  assert.equal(body.entry_steps, undefined); assert.equal(body.entry_steps_count, 3, 'shared 2 + own room 1');
  assert.ok(!/EN [0-9]|IT [0-9]|token=/.test(JSON.stringify(body)));
  assert.equal(calls.filter(c => c.sign).length, 0);
});

await ok('booking without a room: shared steps only', async () => {
  const { body } = await run({ noRoom: true });
  assert.equal(body.entry_release.allow_entry, true);
  assert.deepEqual(body.entry_steps.map(s => s.caption_en), ['EN 1', 'EN 2']);
});

await ok('conflicting room assignment: Round 66 fails closed (no entry), so no step URL either', async () => {
  const { body } = await run({ conflict: true });
  assert.equal(body.entry_release.allow_entry, false);
  assert.equal(body.entry_steps, undefined); assert.ok(!/token=/.test(JSON.stringify(body)));
});

await ok("a token of another property only ever reads that property's steps", async () => {
  const { body, calls } = await run({ tokenProperty: foreign });
  assert.ok(calls.filter(c => c.path === 'property_entry_steps').every(c => c.params.get('property_id') === `eq.${foreign}`));
  assert.ok(!JSON.stringify(body || {}).includes(pid + '/'), "no file of property A");
});

await ok('expired session or a link without a booking: nothing', async () => {
  const exp = await run({ expired: true });
  assert.notEqual(exp.status, 200); assert.ok(!JSON.stringify(exp.body || {}).includes('entry_steps'));
  const walk = await run({ walkIn: true });
  assert.equal(walk.body.entry_steps, undefined); assert.equal(walk.body.entry_steps_count, undefined);
  assert.equal(walk.calls.filter(c => c.path === 'property_entry_steps').length, 0);
});

await ok('signing failure: no URLs, a clear «unavailable» flag, the rest of the response intact', async () => {
  const { body } = await run({ signFails: true });
  assert.equal(body.entry_steps, undefined); assert.equal(body.entry_steps_unavailable, true); assert.equal(body.entry_release.allow_entry, true);
});

await ok('loadGuestEntrySteps: unsigned paths dropped; relative signed paths made absolute', async () => {
  const out = await G.loadGuestEntrySteps({ propertyId: pid, roomId: null, sign: true,
    get: async () => response([st(1, null, 1), st(2, null, 2)]),
    fetchImpl: async (u, init) => response([{ path: JSON.parse(init.body).paths[0], signedURL: 'object/sign/entry-media/a?token=t' }, { path: JSON.parse(init.body).paths[1], error: 'missing' }]) });
  assert.equal(out.count, 2); assert.equal(out.items.length, 1); assert.match(out.items[0].url, /^https:\/\/.+\/storage\/v1\/object\/sign\/entry-media\/a\?token=t$/);
});
await ok('Round 83: only shared + own-room steps are read, so many other rooms cannot crowd the guest\'s room out', async () => {
  // 120 ready steps in other rooms, sorted first by position, as PostgREST would apply filter → order → limit.
  const many = Array.from({ length: 120 }, (_, i) => ({ ...st(9, `dddddddd-0000-4000-8000-${String(i).padStart(12, '0')}`, 0), id: `eeeeeeee-0000-4000-8000-${String(i).padStart(12, '0')}`, media_status: 'ready' }));
  const all = [...many, ...STEPS];
  const seen = [];
  const pgrest = async q => {
    seen.push(q); const u = new URLSearchParams(q.split('?')[1]);
    let rows = byStatus(u, all);
    if (u.get('room_id') === 'is.null') rows = rows.filter(s => !s.room_id);
    const m = /^\(room_id\.is\.null,room_id\.eq\.([0-9a-f-]+)\)$/.exec(u.get('or') || '');
    if (m) rows = rows.filter(s => !s.room_id || s.room_id === m[1]);
    rows = rows.sort((a, b) => a.position - b.position).slice(0, Number(u.get('limit')));
    return response(rows);
  };
  const out = await G.loadGuestEntrySteps({ propertyId: pid, roomId: roomA, sign: false, get: pgrest });
  assert.equal(out.count, 3, 'shared 1, 2 + room A video 3'); assert.match(seen[0], /or=\(room_id\.is\.null,room_id\.eq\.aaaaaaaa-/);
  const shared = await G.loadGuestEntrySteps({ propertyId: pid, roomId: null, sign: false, get: pgrest });
  assert.equal(shared.count, 2); assert.match(seen[1], /&room_id=is\.null/);
});
await ok('Phase 5: valid_until (checkout + 2 h) only with released access; server_now always', async () => {
  const rel = (await run()).body.entry_release, locked = (await run({ released: false })).body.entry_release;
  assert.ok(Date.parse(rel.valid_until) > Date.now(), 'released: checkout + 2 h instant');
  assert.equal(locked.valid_until, null, 'not released: no instant');
  for (const e of [rel, locked]) assert.ok(Math.abs(Date.parse(e.server_now) - Date.now()) < 5000, 'server clock for the page');
});
console.log(`PASS round78 guest steps (server): ${passes} checks — released/not released, room filter (forged room ignored), token scope, expired/walk-in, signing failure, URL shape`);
