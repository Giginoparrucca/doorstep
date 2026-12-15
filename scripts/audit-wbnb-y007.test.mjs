// Audit WBNB-Y007 — chat step captions on a property with more than 100
// check-in steps. Actual chat handler, loader and policy (harness of
// round78-chat-steps.test.mjs); the fictional transport emulates PostgREST
// filters, ordering and the row limit. Shared + the resolved room's captions
// must reach the model; other rooms' never; unassigned/conflicting bookings
// get shared captions only.
import assert from 'node:assert/strict';
process.env.GUEST_TOKEN_SECRET = 'fictional-round66-chat-secret-long-enough-for-tests';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fictional-service-key-long-enough-for-tests';
const { signGuestToken } = await import('../api/_guest-token.js');
const { default: handler } = await import('../api/chat.js');
const pid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const booking = 'SYNTHETIC-CHAT';
const exp = Math.floor(Date.now() / 1000) + 3600;
const { token } = signGuestToken({ p: pid, b: booking, s: 'fictional-chat-session', exp });
const originalFetch = global.fetch;
const roomA = 'aaaaaaaa-0000-4000-8000-00000000000a';
// 120 other-room steps at low positions, then the shared and room A steps.
const STEPS = [];
for (let i = 0; i < 120; i++) STEPS.push({ room_id: `cccccccc-0000-4000-8000-${String(i).padStart(12, '0')}`, position: 1 + (i % 5), media_type: 'photo', media_status: 'ready', caption_it: 'CAP-OTHER-ROOM-NEVER', caption_en: null });
STEPS.push({ room_id: null, position: 9, media_type: 'photo', media_status: 'ready', caption_it: 'CAP-SHARED-2', caption_en: null });
STEPS.push({ room_id: null, position: 8, media_type: 'photo', media_status: 'ready', caption_it: 'CAP-SHARED-1', caption_en: null });
STEPS.push({ room_id: roomA, position: 7, media_type: 'video', media_status: 'ready', caption_it: 'CAP-ROOM-A-1', caption_en: null });
STEPS.push({ room_id: roomA, position: 10, media_type: 'photo', media_status: 'ready', caption_it: 'CAP-ROOM-A-2', caption_en: null });

function emulate(url) {
  const q = new URL(url).searchParams;
  let rows = STEPS.filter(s => q.get('property_id') === 'eq.' + pid && (q.get('media_status') !== 'eq.ready' || s.media_status === 'ready'));
  if (q.get('room_id') === 'is.null') rows = rows.filter(s => s.room_id == null);
  else if (q.has('room_id')) throw new Error('unexpected room filter');
  const or = q.get('or');
  if (or) {
    const m = /^\(room_id\.is\.null,room_id\.eq\.([^,()]+)\)$/.exec(or);
    assert.ok(m, 'scope filter is shared OR one room');
    rows = rows.filter(s => s.room_id == null || s.room_id === m[1]);
  }
  rows = [...rows].sort((a, b) => a.position - b.position);
  const limit = Number(q.get('limit') || 1000);
  return rows.slice(0, limit);
}

async function run(stateExtra) {
  const property = { id: pid, name: 'Fictional rental', deleted_at: null, entry_checkin_required: true };
  const state = { snapshot_version: 2, property_snapshot: property, current_rows: [],
    reservation_snapshot: null, room_snapshot: null, room_resolution: 'none',
    booking_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', property_id: pid,
    booking_code: booking, is_test: false, identity_version: 'fictional-version',
    roster_version: 'fictional-roster', roster_source: 'host', roster_confirmed: true,
    expected_count: 1, arrival_date: '2099-01-01', departure_date: '2099-01-02',
    slots: [{ id: 'slot-1', ordinal: 1 }], submissions: [], released_manually: true,
    manual_audit_id: 'fictional-audit', override_audit: { id: 'fictional-audit', actor_id: 'fictional-host',
      created_at: new Date(Date.now() - 60000).toISOString() }, ...stateExtra };
  let upstream = null;
  global.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.includes('api.anthropic.com')) {
      upstream = JSON.parse(init.body);
      return Response.json({ content: [{ type: 'text', text: '<reply>Fictional reply</reply><followups></followups>' }] });
    }
    if (url.includes('/properties?')) return Response.json([property]);
    if (url.includes('/rpc/')) return Response.json(state);
    if (url.includes('/property_entry_steps?')) return Response.json(emulate(url));
    return new Response('[]', { headers: { 'content-range': '0-0/0' } });
  };
  const res = { statusCode: 200, headers: {}, body: null, written: '',
    setHeader(k, v) { this.headers[k] = v; }, status(n) { this.statusCode = n; return this; },
    json(v) { this.body = v; return this; }, write(v) { this.written += v; }, end() {} };
  await handler({ method: 'POST', headers: { origin: 'https://app.welcomebnb.it', authorization: 'Bearer ' + token },
    body: { messages: [{ role: 'user', content: 'Where are the keys?' }] } }, res);
  assert.ok(upstream, 'chat reached the model');
  const p = upstream.system[1].text;
  const at = p.indexOf('"checkin_steps":[');
  const list = at < 0 ? '' : p.slice(at, p.indexOf(']', at));
  const steps = [...list.matchAll(/"caption_it":"(CAP-[^"]+)"/g)].map(m => ({ caption_it: m[1] }));
  return { p, steps };
}

const roomA_state = { room_resolution: 'unique', resolved_room_id: roomA, reservation_id: 'r',
  room_snapshot: { id: roomA, property_id: pid, deleted_at: null, name: 'Blu', door_code: null },
  reservation_snapshot: { id: 'r', property_id: pid, booking_code: booking, is_test: false, deleted_at: null, status: 'active', entry_type: 'reservation', room_id: roomA, checkin_date: '2099-01-01', checkout_date: '2099-01-02' } };
try {
  // Resolved room A: shared first (by position), then room A (by position).
  { const { p, steps } = await run(roomA_state);
    assert.ok(!/CAP-OTHER-ROOM-NEVER/.test(p), "another room's caption never reaches the model");
    assert.deepEqual(steps.map(s => s.caption_it), ['CAP-SHARED-1', 'CAP-SHARED-2', 'CAP-ROOM-A-1', 'CAP-ROOM-A-2'],
      'shared and own-room captions survive more than 100 property steps, in stable order'); }
  // Unassigned booking: shared only.
  { const { p, steps } = await run({});
    assert.ok(!/CAP-OTHER-ROOM-NEVER|CAP-ROOM-A/.test(p));
    assert.deepEqual(steps.map(s => s.caption_it), ['CAP-SHARED-1', 'CAP-SHARED-2']); }
  // Conflicting room resolution: never a room caption (the policy withholds
  // entry entirely; at most shared captions could ever be listed).
  { const { p, steps } = await run({ ...roomA_state, room_resolution: 'conflict' });
    assert.ok(!/CAP-OTHER-ROOM-NEVER|CAP-ROOM-A/.test(p));
    assert.ok(steps.every(s => /^CAP-SHARED-/.test(s.caption_it))); }
  console.log('PASS audit WBNB-Y007: chat captions scoped to shared + resolved room before the row limit (>100 property steps)');
} finally { global.fetch = originalFetch; }
