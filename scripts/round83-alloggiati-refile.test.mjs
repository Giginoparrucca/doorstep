// Round 83 Phase 1 (GPT audit, open since 30 Nov) — the actual /api/alloggiati
// «send» handler never files a guest twice: if any check-in in the batch is already
// filed, the whole batch is refused with already_filed BEFORE any call to the Police
// portal (no token, no Test, no Send). Fictional transport only.
import assert from 'node:assert/strict';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fictional-service-key-long-enough-for-tests';
const H = (await import('../api/alloggiati.js')).default;
const P = '11111111-1111-4111-8111-111111111111', HOST = '22222222-2222-4222-8222-222222222222';
const A = '33333333-3333-4333-8333-333333333333', B = '44444444-4444-4444-8444-444444444444';
let checkins = [], portalCalls = 0, credentialReads = 0, claims = 0; const finishes = []; // credentialReads: must stay 0 on refusal
global.fetch = async (url, init = {}) => {
  const u = String(url);
  if (/alloggiatiweb|poliziadistato|\.asmx/i.test(u)) { portalCalls++; return new Response('<x/>', { status: 500 }); }
  if (u.includes('/auth/v1/user')) return Response.json({ id: HOST, email: 'host@example.invalid' });
  if (u.includes('/rpc/rate_take')) return Response.json({ allowed: true, hits: 1, limit: 100, retry_after: 0 });
  if (u.includes('/rest/v1/properties')) return Response.json([{ id: P, owner_id: HOST, name: 'Fictional', deleted_at: null, region: 'Lazio' }]);
  if (u.includes('/rest/v1/checkins?id=in.')) return Response.json(checkins);
  if (u.includes('/rest/v1/rpc/claim_send_rows')) { claims++; return Response.json({ ok: true, claimed: 1 }); } // Round 85 reservation
  if (u.includes('/rest/v1/rpc/finish_send_claim')) { finishes.push(JSON.parse(init.body).p_outcome); return Response.json(1); }
  if (u.includes('host_alloggiati_credentials')) { credentialReads++; return Response.json([]); }
  return Response.json([]);
};
const call = async body => { let status = 200, out;
  await H({ method: 'POST', headers: { origin: 'https://app.welcomebnb.it', authorization: 'Bearer fictional-host-jwt', 'x-real-ip': '203.0.113.9' }, query: { action: body.action }, body },
    { setHeader() {}, status(n) { status = n; return this; }, json(v) { out = v; return this; }, end() { return this; } });
  return { status, out }; };
const line = 'X'.repeat(168);
const row = (id, filed) => ({ id, property_id: P, is_test: false, deleted_at: null, alloggiati_status: filed ? 'filed' : 'pending', filed_at: filed ? '2026-12-01T10:00:00Z' : null });

// 1. A batch with an already-filed guest: refused whole, rows named, nothing reaches the portal.
checkins = [row(A, false), row(B, true)];
let r = await call({ action: 'send', property_id: P, rows: [{ line, checkin_ids: [A] }, { line, checkin_ids: [B] }] });
assert.equal(r.status, 409, JSON.stringify(r.out)); assert.equal(r.out.error_code, 'already_filed'); assert.deepEqual(r.out.rows, [2]);
assert.equal(portalCalls, 0, 'no call to the Police portal'); assert.equal(credentialReads, 0, 'credentials not even read');
assert.equal(claims, 0, 'refused before any reservation');
// 2. filed_at alone (status not updated) also counts as filed.
checkins = [{ ...row(A, false), filed_at: '2026-12-01T10:00:00Z' }];
r = await call({ action: 'send', property_id: P, rows: [{ line, checkin_ids: [A] }] });
assert.equal(r.status, 409); assert.deepEqual(r.out.rows, [1]); assert.equal(portalCalls, 0);
// 3. An unfiled batch goes past the guard (to the filing-evidence step, which this fake does not provide).
checkins = [row(A, false), row(B, false)];
r = await call({ action: 'send', property_id: P, rows: [{ line, checkin_ids: [A, B] }] });
assert.notEqual(r.status, 409); assert.notEqual(r.out?.error_code, 'already_filed'); assert.equal(claims, 1, 'Round 85: the guests were reserved'); assert.deepEqual(finishes, ['release'], 'and released when the next step stopped the send'); assert.match(String(r.out?.error_code), /^audit_/, 'past the guard: stops at the next step (filing evidence, not faked here)');
// 4. The page shows the refusal in the host's language.
const hc = (await import('node:fs')).readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
assert.match(hc, /case 'already_filed': return it \? `Alcuni ospiti risultano già inviati ad Alloggiati/); // Round 85: shared refusal text
assert.match(hc, /_sendRefusalMessage\(out, it\)/);
console.log('PASS round83 Alloggiati re-filing guard: an already-filed guest (status or filed_at) refuses the whole batch before any portal call or credential read; unfiled batches unchanged; host message IT/EN');
