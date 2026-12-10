// Round 82 — no duplicate guests in a booking: the actual api/guest.js handlers
// (checkin_insert legacy + Round 66 atomic paths, checkin_update) against a fake
// PostgREST whose checkins table enforces the same rule as the migration's unique
// indexes (and answers with PostgREST's real error shape). Fictional data only.
import assert from 'node:assert/strict';
process.env.GUEST_TOKEN_SECRET = 'fictional-round82-secret-long-enough-for-tests';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fictional-service-key-long-enough-for-tests';
const { signGuestToken } = await import('../api/_guest-token.js');
const G = await import('../api/guest.js');
const S = await import('../api/_entry-submission-save.js');
const P = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const sub = n => `11111111-2222-4333-8444-${String(n).padStart(12, '0')}`;
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

// Same normalisation as public.checkin_name_key / checkin_document_key.
const part = v => String(v || '').toLowerCase().replace(/[àáâãäå]/g, 'a').replace(/[èéêë]/g, 'e').replace(/[ìíîï]/g, 'i').replace(/[òóôõö]/g, 'o').replace(/[ùúûü]/g, 'u').replace(/[ýÿ]/g, 'y').replace(/ñ/g, 'n').replace(/ç/g, 'c').replace(/[^a-z0-9]/g, '');
const nameKey = r => (r.surname && r.name && r.date_of_birth) ? part(r.surname) + '|' + part(r.name) + '|' + r.date_of_birth : null;
const docKey = r => String(r.document_number || '').toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
let rows = [], atomic = false, rpcCalls = 0, inserts = 0;
const pgErr = c => new Response(JSON.stringify({ code: '23505', details: null, hint: null, message: `duplicate key value violates unique constraint "${c}"` }), { status: 409, headers: { 'content-type': 'application/json' } });
function violates(r, except) {
  if (r.deleted_at || r.is_test || r.identity_erased_at || !r.booking_code) return null;
  for (const o of rows) {
    if (o === except || o.id === r.id || o.deleted_at || o.is_test || o.identity_erased_at || o.property_id !== r.property_id || o.booking_code !== r.booking_code) continue;
    if (nameKey(r) && nameKey(o) === nameKey(r)) return 'checkins_unique_guest_name';
    if (docKey(r) && docKey(o) === docKey(r)) return 'checkins_unique_guest_document';
  }
  return null;
}
global.fetch = async (url, init = {}) => {
  url = String(url); const u = new URL(url), method = init.method || 'GET';
  if (url.includes('/rpc/rate_take')) return Response.json({ allowed: true, hits: 1, limit: 100, retry_after: 0 });
  if (url.includes('/rpc/entry_access_submit_checkin')) {
    rpcCalls++; const a = JSON.parse(init.body);
    if (!atomic) return Response.json({ enabled: false });
    if (rows.some(r => r.id === a.p_submission_id)) return Response.json({ enabled: true, id: a.p_submission_id, booking_code: a.p_booking_code, expected_count: 4 });
    const row = { ...a.p_record, id: a.p_submission_id, property_id: a.p_property_id, booking_code: a.p_booking_code, is_test: a.p_is_test };
    const c = violates(row); if (c) return pgErr(c);
    rows.push(row); inserts++; return Response.json({ enabled: true, id: row.id, booking_code: row.booking_code, expected_count: 4 });
  }
  if (url.includes('/rpc/guest_update_checkin')) {
    const a = JSON.parse(init.body); const cur = rows.find(r => r.id === a.p_id && r.booking_code === a.p_booking);
    if (!cur) return new Response('{"message":"not_found"}', { status: 400 });
    const next = { ...cur, ...a.p_patch }; const c = violates(next, cur); if (c) return pgErr(c);
    Object.assign(cur, a.p_patch); return Response.json({ id: cur.id });
  }
  if (u.pathname === '/rest/v1/checkins' && method === 'POST') {
    const row = JSON.parse(init.body);
    if (row.id && rows.some(r => r.id === row.id)) return pgErr('checkins_pkey');
    const c = violates(row); if (c) return pgErr(c);
    row.id = row.id || `gen-${rows.length + 1}`; rows.push(row); inserts++;
    return new Response(JSON.stringify([row]), { status: 201, headers: { 'content-type': 'application/json' } });
  }
  if (u.pathname === '/rest/v1/checkins' && method === 'GET') {
    const f = (k, v) => !u.searchParams.get(k) || u.searchParams.get(k) === 'eq.' + v;
    return Response.json(rows.filter(r => f('id', r.id) && f('property_id', r.property_id) && f('booking_code', r.booking_code) && f('is_test', r.is_test) && !r.deleted_at).map(r => ({ ...r })));
  }
  if (url.includes('/properties?')) return Response.json([{ region: null, invoice_required: false, owner_id: null, entry_checkin_required: atomic }]);
  if (url.includes('/rest/v1/api_usage')) return new Response('[]', { status: 200, headers: { 'content-range': '0-0/0' } });
  return Response.json([]);
};
const tok = b => signGuestToken({ p: P, s: 'fictional', ...(b ? { b } : {}), exp: Math.floor(Date.now() / 1000) + 3600 }).token;
const call = async (body, token = tok('BOOK-1')) => { let status = 200, out;
  await G.default({ method: 'POST', headers: { origin: 'https://app.welcomebnb.it', authorization: 'Bearer ' + token, 'x-real-ip': '203.0.113.9' }, body },
    { setHeader() {}, status(n) { status = n; return this; }, json(v) { out = v; return this; }, end() { return this; }, write() {} });
  return { status, body: out }; };
const guest = (x = {}) => ({ guest_type: 'single', surname: 'Bianchi', name: 'Anna', sex: 'F', date_of_birth: '1985-03-04', place_of_birth: 'Roma', birth_country: 'Italia', birth_province: 'RM',
  citizenship: 'Italia', residence_country: 'Italia', residence_place: 'Roma', document_type: 'IDENT', document_number: 'CA12345AB', doc_issue_place: 'Roma',
  arrival_date: '2099-11-01', departure_date: '2099-11-05', nights: 4, ...x });
const reset = (a = false) => { rows = []; atomic = a; rpcCalls = 0; inserts = 0; };

await ok('older path: a retry of the same submission (double tap / lost connection) returns the saved guest — one row', async () => {
  reset();
  const a = await call({ action: 'checkin_insert', record: guest(), submission_id: sub(1), guest_ordinal: 1 });
  assert.equal(a.status, 200, JSON.stringify(a.body)); assert.equal(a.body.id, sub(1), 'the form\'s submission id is the row id');
  const b = await call({ action: 'checkin_insert', record: guest(), submission_id: sub(1), guest_ordinal: 1 });
  assert.equal(b.status, 200); assert.equal(b.body.id, sub(1)); assert.equal(b.body.repeated, true);
  assert.equal(rows.length, 1);
});

await ok('the same guest in another slot is refused: by name + date of birth (case, accents, spaces ignored) and by document', async () => {
  reset();
  await call({ action: 'checkin_insert', record: guest(), submission_id: sub(1), guest_ordinal: 1 });
  const byName = await call({ action: 'checkin_insert', record: guest({ guest_type: 'member', surname: ' BIANCHI ', name: 'Ànna', document_number: 'XX999' }), submission_id: sub(2), guest_ordinal: 2 });
  assert.deepEqual([byName.status, byName.body], [409, { error: 'duplicate_guest', match: 'name' }]);
  const byDoc = await call({ action: 'checkin_insert', record: guest({ guest_type: 'member', surname: 'Verdi', name: 'Luca', date_of_birth: '1990-01-01', document_number: 'ca 12345-ab' }), submission_id: sub(3), guest_ordinal: 2 });
  assert.deepEqual([byDoc.status, byDoc.body], [409, { error: 'duplicate_guest', match: 'document' }]);
  assert.equal(rows.length, 1, 'nothing saved');
  assert.ok(!JSON.stringify(byName.body).includes('BIANCHI') && !JSON.stringify(byDoc.body).includes('CA12345'), 'the answer carries no guest data');
});

await ok('allowed: twins (different names), another booking, guests without a document number (test check-ins: database test)', async () => {
  reset();
  await call({ action: 'checkin_insert', record: guest({ document_number: '' }), submission_id: sub(1), guest_ordinal: 1 });
  assert.equal((await call({ action: 'checkin_insert', record: guest({ guest_type: 'member', name: 'Marta', document_number: '' }), submission_id: sub(2), guest_ordinal: 2 })).status, 200, 'twin with a different name, both without document');
  assert.equal((await call({ action: 'checkin_insert', record: guest({ document_number: '' }), submission_id: sub(3), guest_ordinal: 1 }, tok('BOOK-2'))).status, 200, 'same person, another booking');
  assert.equal(rows.length, 3);
});

await ok('atomic (Round 66) path: same submission is idempotent; the same person in another slot → duplicate_guest', async () => {
  reset(true);
  const a = await call({ action: 'checkin_insert', record: guest({ guest_type: 'head' }), submission_id: sub(1), guest_ordinal: 1 });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal((await call({ action: 'checkin_insert', record: guest({ guest_type: 'head' }), submission_id: sub(1), guest_ordinal: 1 })).status, 200);
  const dup = await call({ action: 'checkin_insert', record: guest({ guest_type: 'member', document_number: 'ZZ1' }), submission_id: sub(2), guest_ordinal: 2 });
  assert.deepEqual([dup.status, dup.body], [409, { error: 'duplicate_guest', match: 'name' }]);
  assert.equal(rows.length, 1); assert.equal(inserts, 1);
  assert.equal(S.duplicateGuestMatch('duplicate key value violates unique constraint "checkins_unique_guest_document"'), 'document');
  assert.equal(S.duplicateGuestMatch('Guest slot already saved'), null);
});

await ok('an edit cannot turn a guest into a copy of another guest in the booking', async () => {
  reset();
  await call({ action: 'checkin_insert', record: guest(), submission_id: sub(1), guest_ordinal: 1 });
  await call({ action: 'checkin_insert', record: guest({ guest_type: 'member', surname: 'Verdi', name: 'Luca', date_of_birth: '1990-01-01', document_number: 'YY1' }), submission_id: sub(2), guest_ordinal: 2 });
  const r = await call({ action: 'checkin_update', id: sub(2), fields: { document_number: 'CA12345AB' } });
  assert.deepEqual([r.status, r.body], [409, { error: 'duplicate_guest', match: 'document' }]);
  assert.equal(rows.find(x => x.id === sub(2)).document_number, 'YY1', 'unchanged');
});

await ok('a different submission id colliding with an existing row of another booking is not returned (no leak)', async () => {
  reset();
  await call({ action: 'checkin_insert', record: guest(), submission_id: sub(9), guest_ordinal: 1 }, tok('BOOK-OTHER'));
  const r = await call({ action: 'checkin_insert', record: guest({ surname: 'Neri' , document_number: 'N1' }), submission_id: sub(9), guest_ordinal: 1 }, tok('BOOK-1'));
  assert.equal(r.status, 409); assert.equal(r.body.error, 'entry_submission_conflict'); assert.ok(!JSON.stringify(r.body).includes('BOOK-OTHER'));
});
console.log(`PASS round82 duplicate guests (server): ${passes} checks — retry idempotent on both paths, duplicates refused by name/date of birth and by document, allowed cases, edits, no leak`);
