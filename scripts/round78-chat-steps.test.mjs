// Round 78 Phase 4 — step captions in the protected chat context.
// Actual chat handler, loader and policy (harness of entry-release-chat-directive.test.mjs),
// fictional transport only. Captions reach the model only when entry is
// released, only shared + the resolved room's, never a media URL.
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
let checks = 0;
const roomA = 'aaaaaaaa-0000-4000-8000-00000000000a', roomB = 'bbbbbbbb-0000-4000-8000-00000000000b';
const STEPS = [
  { room_id: null, position: 1, media_type: 'photo', caption_it: 'CAP-SHARED-IT cancello verde', caption_en: 'CAP-SHARED-EN green gate', media_path: 'PATH-NEVER-SENT' },
  { room_id: roomA, position: 1, media_type: 'video', caption_it: 'CAP-ROOM-A porta blu', caption_en: null },
  { room_id: roomB, position: 1, media_type: 'photo', caption_it: 'CAP-ROOM-B-NEVER', caption_en: 'CAP-ROOM-B-NEVER' },
  // Round 79: not converted yet / failed: never described to the assistant.
  { room_id: null, position: 2, media_type: 'video', media_status: 'processing', caption_it: 'CAP-PROCESSING-NEVER', caption_en: null },
  { room_id: roomA, position: 2, media_type: 'video', media_status: 'failed', caption_it: 'CAP-FAILED-NEVER', caption_en: null }];
async function run(options = {}) {
  const property = { id: pid, name: 'Fictional rental', city: 'Fictional town', deleted_at: null,
    entry_checkin_required: true, keybox_code: 'PRIVATE-FIXED', access_method: 'PRIVATE-ACCESS',
    wifi_password: 'PRIVATE-WIFI', checkin_instructions_it:'PRIVATE-CHECKIN-IT',checkin_instructions_en:'PRIVATE-CHECKIN-EN', show_fixed_lockbox_to_guest: true, ...options.property };
  const state = { snapshot_version: 2, property_snapshot: property, current_rows: [],
    reservation_snapshot: null, room_snapshot: null, room_resolution: 'none',
    booking_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', property_id: pid,
    booking_code: booking, is_test: false, identity_version: 'fictional-version',
    roster_version: 'fictional-roster', roster_source: 'host', roster_confirmed: true,
    expected_count: 1, arrival_date: '2099-01-01', departure_date: '2099-01-02',
    slots: [{ id: 'slot-1', ordinal: 1 }], submissions: [], released_manually: options.released === true,
    manual_audit_id: 'fictional-audit', override_audit: { id: 'fictional-audit', actor_id: 'fictional-host',
      created_at: new Date(Date.now() - 60000).toISOString() }, ...options.state };
  let upstream = null;
  global.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.includes('api.anthropic.com')) {
      upstream = JSON.parse(init.body);
      if (options.stream) return new Response('data: ' + JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: '<reply>Fictional reply</reply><followups></followups>' } }) + '\n\n');
      return Response.json({ content: [{ type: 'text', text: '<reply>Fictional reply</reply><followups></followups>' }] });
    }
    if (url.includes('/properties?')) {
      assert.ok(url.includes('id=eq.' + pid));
      if (options.propertyFailure && !url.includes('ai_monthly_token_cap')) return new Response('unavailable', { status: 503 });
      return Response.json([property]);
    }
    if (url.includes('/rpc/')) {
      assert.equal(JSON.parse(init.body).p_property_id, pid);
      assert.equal(JSON.parse(init.body).p_booking_code, booking);
      if (options.rpcFailure) return new Response('unavailable', { status: 503 });
      return Response.json(options.noRoster ? null : state);
    }
    if (url.includes('/property_entry_steps?')) { assert.ok(url.includes('property_id=eq.' + pid)); assert.ok(url.includes('media_status=eq.ready'), 'Round 79: only converted steps'); return Response.json(STEPS.filter(s => (s.media_status || 'ready') === 'ready')); }
    if (url.includes('/checkins?') || url.includes('/ota_reservations?') || url.includes('/recommendations?') || url.includes('/rules?')) {
      assert.ok(url.includes('property_id=eq.' + pid));
    }
    if (url.includes('/checkins?') && options.legacyCheckin) return Response.json([{ id: 'fictional-guest', property_id: pid, booking_code: booking, is_test: false, arrival_date: '2099-01-01', departure_date: '2099-01-02' }]);
    return new Response('[]', { headers: { 'content-range': '0-0/0' } });
  };
  const res = { statusCode: 200, headers: {}, body: null, written: '',
    setHeader(k, v) { this.headers[k] = v; }, status(n) { this.statusCode = n; return this; },
    json(v) { this.body = v; return this; }, write(v) { this.written += v; }, end() {} };
  await handler({ method: 'POST', headers: { origin: 'https://app.welcomebnb.it', authorization: 'Bearer ' + (options.token || token) },
    body: { property_id: 'FOREIGN-PROPERTY', propertyContext: 'FORGED-PROPERTY-SECRET',
      stayContext: { guestName: 'FORGED-GUEST', arrivalDate: '1901-01-01', groupSize: 999 },
      messages: [{ role: 'assistant', content: 'HISTORICAL-CODE' }, { role: 'user', content: 'Where are the keys?' }],
      stream: options.stream === true, ...options.body } }, res);
  assert.match(res.headers['Cache-Control'], /private, no-store/);
  if (upstream) {
    const prompt = JSON.stringify(upstream);
    for (const forbidden of ['FORGED-PROPERTY-SECRET', 'FORGED-GUEST', 'FOREIGN-PROPERTY']) assert.ok(!prompt.includes(forbidden));
    if (property.entry_checkin_required !== false || options.rpcFailure) assert.ok(!prompt.includes('HISTORICAL-CODE'));
  }
  checks++;
  return { res, upstream };
}
const roomA_state = { room_resolution: 'unique', resolved_room_id: roomA, reservation_id: 'r', room_snapshot: { id: roomA, property_id: pid, deleted_at: null, name: 'Blu', door_code: null },
  reservation_snapshot: { id: 'r', property_id: pid, booking_code: booking, is_test: false, deleted_at: null, status: 'active', entry_type: 'reservation', room_id: roomA, checkin_date: '2099-01-01', checkout_date: '2099-01-02' } };
try {
  // Not released: no caption at all.
  { const { upstream } = await run({}); const p = JSON.stringify(upstream); assert.ok(!/CAP-/.test(p), 'no step caption before release'); }
  // Released, room A: shared + room A captions; room B never; no path/URL.
  { const { upstream } = await run({ released: true, state: roomA_state }); const p = upstream.system[1].text;
    assert.match(p, /CAP-SHARED-IT cancello verde/); assert.match(p, /CAP-ROOM-A porta blu/);
    assert.ok(!/CAP-ROOM-B-NEVER/.test(p), "another room's caption never reaches the model");
    assert.ok(!/PATH-NEVER-SENT|entry-media|token=/.test(p), 'no media path or URL');
    assert.ok(!/CAP-PROCESSING-NEVER|CAP-FAILED-NEVER/.test(p), "Round 79: a video not converted (processing/failed) is never described");
    assert.match(p, /"checkin_steps":\[\{"step":1,"media":"photo"/); }
  // Released, no room: shared only.
  { const { upstream } = await run({ released: true }); const p = upstream.system[1].text;
    assert.match(p, /CAP-SHARED-EN/); assert.ok(!/CAP-ROOM-A|CAP-ROOM-B/.test(p)); }
  console.log(`PASS round78 chat steps: ${checks} actual chat turns — captions only after release, shared + own room, never another room, no media path/URL`);
} finally { global.fetch = originalFetch; }
