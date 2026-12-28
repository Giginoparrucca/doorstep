// Round 85 Phase 2 — one police filing per guest (audit WBNB-R004), server side.
// (1) The REAL «Invia» branch of api/alloggiati.js (from the reservation to its
//     `finally`) with a fake portal and database: every exit before Send releases
//     the guests; after Send started, anything but a recorded filing leaves them
//     «uncertain»; Send never runs without a reservation and a recorded start.
// (2) The REAL handler: a second «Invia» while the first is running is refused
//     (409 send_in_progress) before any credential read or portal call; an
//     uncertain guest is refused (send_uncertain); the host's resolution action.
// (3) Automatic send: uncertain outcomes become «uncertain», not «correction»,
//     and candidates exclude them. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const api = fs.readFileSync(new URL('../api/alloggiati.js', import.meta.url), 'utf8');
const P = '11111111-1111-4111-8111-111111111111', A = '33333333-3333-4333-8333-333333333333', B = '44444444-4444-4444-8444-444444444444';
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

// ── (1) the real branch ──
const begin = api.indexOf('    // ── Round 85 (audit WBNB-R004) — reserve every guest');
const end = api.indexOf('\n  // Round 85 — the host resolves a send');
assert.ok(begin > 0 && end > begin, 'send branch found');
const branch = api.slice(begin, end).replace(/\n  \}\s*$/, '');
async function runBranch(scenario) {
  const calls = [], patches = []; let sent = 0, tested = 0;
  const ctx = vm.createContext({ manualApartmentId: null, loadApartmentContext: async () => ({ apartments: false, flatOf: () => null }),
    console: { warn() {}, error() {} }, Date, Array, Set, JSON, encodeURIComponent, String, Number,
    randomUUID: () => 'token-1', propertyId: P, rowsIn: [{ checkin_ids: [A] }, { checkin_ids: [B] }], checkinIdsFlat: [A, B], lines: ['X'.repeat(168), 'Y'.repeat(168)],
    owner: { hostId: 'host' }, redactSupport: v => v, logFiling: async () => {},
    rpcCall: async (fn, args) => {
      calls.push(fn + (args.p_outcome ? ':' + args.p_outcome : ''));
      if (fn === 'claim_send_rows') return scenario === 'busy' ? { ok: false, reason: 'not_claimable', blocked: [B], statuses: { [B]: 'filing' } } : { ok: true, claimed: 2 };
      if (fn === 'mark_send_started' && scenario === 'mark_fails') throw new Error('db down');
      return 1;
    },
    createFilingEvidence: () => ({ run: async (_s, op) => op({}), redact: v => v, failure: async () => {} }),
    sbGet: async () => (scenario === 'no_credentials' ? [] : [{ credentials_enc: 'x' }]), decryptCredentials: () => ({ utente: 'U', password: 'P', wskey: 'K' }),
    generateToken: async () => ({ token: 'T' }),
    soapTest: async () => { tested++; return { overall: { ok: true }, perRow: [{ ok: scenario !== 'test_rejected' }, { ok: true }] }; },
    soapSend: async () => {
      sent++;
      if (scenario === 'send_uncertain') throw Object.assign(new Error('timeout after request'), { sendUncertain: true });
      if (scenario === 'send_not_reached') throw Object.assign(new Error('connection refused'), { code: 'network' });
      return { overall: { ok: scenario !== 'send_rejected' }, perRow: [{ ok: true }, { ok: scenario !== 'send_partial' }] };
    },
    sbPatch: async (_q, patch) => { if (scenario === 'stamp_fails') throw new Error('db down'); patches.push(patch); },
    res: { status(n) { this.code = n; return this; }, json(v) { return { code: this.code, ...v }; } },
  });
  vm.runInContext('async function probe(){' + branch + '}', ctx);
  const out = await ctx.probe();
  return { out, calls, patches, sent, tested };
}
await ok('every exit before Send releases the reservation; Send never runs without reservation and recorded start', async () => {
  for (const sc of ['no_credentials', 'test_rejected', 'mark_fails']) {
    const r = await runBranch(sc);
    assert.equal(r.sent, 0, sc); assert.deepEqual(r.calls.slice(-1), ['finish_send_claim:release'], sc);
    assert.ok(r.calls.indexOf('claim_send_rows') === 0, 'reserved first');
  }
  const busy = await runBranch('busy');
  assert.equal(busy.out.code, 409); assert.equal(busy.out.error_code, 'send_in_progress'); assert.deepEqual(busy.out.rows, [2]);
  assert.deepEqual(busy.calls, ['claim_send_rows'], 'nothing else, nothing to release');
});
await ok('after Send started: success → filed (reservation cleared); refused batch → released; otherwise uncertain', async () => {
  let r = await runBranch('success');
  assert.equal(r.sent, 1); assert.deepEqual(r.calls, ['claim_send_rows', 'mark_send_started']);
  assert.equal(r.patches[0].alloggiati_status, 'filed'); assert.equal(r.patches[0].send_claim_token, null); assert.equal(r.patches[0].send_started_at, null);
  r = await runBranch('send_rejected'); assert.deepEqual(r.calls.slice(-1), ['finish_send_claim:release']);
  r = await runBranch('send_not_reached'); assert.deepEqual(r.calls.slice(-1), ['finish_send_claim:release']);
  for (const sc of ['send_uncertain', 'send_partial', 'stamp_fails']) {
    r = await runBranch(sc);
    assert.equal(r.sent, 1, sc); assert.deepEqual(r.calls.slice(-1), ['finish_send_claim:uncertain'], sc);
    assert.equal(r.calls.filter(c => c.startsWith('finish')).length, 1, 'finished once');
  }
  assert.ok(api.indexOf("mark_send_started', { p_property: propertyId") < api.indexOf("evidence.run('send', options=>soapSend({ utente: creds.utente, token, rows: lines, apartmentId: manualApartmentId }"), 'start recorded before the manual Send');
});

// ── (2) the real handler ──
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fictional-service-key-long-enough-for-tests';
const H = (await import('../api/alloggiati.js')).default;
const HOST = '22222222-2222-4222-8222-222222222222';
const db = { [A]: { id: A, property_id: P, is_test: false, deleted_at: null, alloggiati_status: 'pending', filed_at: null }, [B]: { id: B, property_id: P, is_test: false, deleted_at: null, alloggiati_status: 'pending', filed_at: null } };
let portalCalls = 0, credentialReads = 0, holdLog = null;
const journal = [];
global.fetch = async (url, init = {}) => {
  const u = String(url); const body = init.body ? JSON.parse(init.body) : {};
  if (/alloggiatiweb|poliziadistato|\.asmx/i.test(u)) { portalCalls++; return new Response('<x/>', { status: 500 }); }
  if (u.includes('/auth/v1/user')) return Response.json({ id: HOST, email: 'host@example.invalid' });
  if (u.includes('/rpc/rate_take')) return Response.json({ allowed: true, hits: 1, limit: 100, retry_after: 0 });
  if (u.includes('/rest/v1/properties')) return Response.json([{ id: P, owner_id: HOST, name: 'Fictional', deleted_at: null, region: 'Lazio' }]);
  if (u.includes('/rest/v1/checkins?id=in.')) { const want = decodeURIComponent(u).match(/id=in\.\(([^)]*)\)/)[1].replace(/"/g, '').split(','); return Response.json(want.map(id => db[id]).filter(Boolean)); }
  if (u.includes('/rpc/claim_send_rows')) {
    const blocked = body.p_ids.filter(id => ['filed', 'filing', 'uncertain'].includes(db[id].alloggiati_status));
    if (blocked.length) return Response.json({ ok: false, reason: 'not_claimable', blocked, statuses: Object.fromEntries(blocked.map(id => [id, db[id].alloggiati_status])) });
    for (const id of body.p_ids) db[id].alloggiati_status = 'filing';
    return Response.json({ ok: true, claimed: body.p_ids.length });
  }
  if (u.includes('/rpc/finish_send_claim')) { for (const id of body.p_ids) if (db[id].alloggiati_status === 'filing') db[id].alloggiati_status = body.p_outcome === 'release' ? 'pending' : 'uncertain'; return Response.json(body.p_ids.length); }
  if (u.includes('/rpc/resolve_uncertain')) { let n = 0; for (const id of body.p_ids) if (db[id].alloggiati_status === 'uncertain') { db[id].alloggiati_status = body.p_outcome === 'filed' ? 'filed' : 'pending'; n++; } return Response.json(n); }
  if (u.includes('/rpc/log_alloggiati_filing')) { journal.push(body.p_outcome); if (holdLog) await holdLog; return Response.json('00000000-0000-4000-8000-000000000001'); }
  if (u.includes('host_alloggiati_credentials')) { credentialReads++; return Response.json([]); }
  return Response.json([]);
};
const call = async body => { let status = 200, out;
  await H({ method: 'POST', headers: { origin: 'https://app.welcomebnb.it', authorization: 'Bearer fictional-host-jwt', 'x-real-ip': '203.0.113.9' }, query: { action: body.action }, body },
    { setHeader() {}, status(n) { status = n; return this; }, json(v) { out = v; return this; }, end() { return this; } });
  return { status, out }; };
const line = 'X'.repeat(168);
await ok('handler: a second «Invia» while the first is running is refused before any credential read or portal call; the first then releases', async () => {
  let release; holdLog = new Promise(r => { release = r; });
  const first = call({ action: 'send', property_id: P, rows: [{ line, checkin_ids: [A] }, { line, checkin_ids: [B] }] });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(db[A].alloggiati_status, 'filing', 'first request holds the reservation');
  const reads = credentialReads;
  const second = await call({ action: 'send', property_id: P, rows: [{ line, checkin_ids: [B] }] });
  assert.equal(second.status, 409); assert.equal(second.out.error_code, 'send_in_progress');
  assert.equal(portalCalls, 0); assert.equal(credentialReads, reads, 'no credential read for the refused request');
  holdLog = null; release();
  const r1 = await first;
  assert.notEqual(r1.out?.ok, true); assert.deepEqual([db[A].alloggiati_status, db[B].alloggiati_status], ['pending', 'pending'], 'released when the first stopped (no credentials here)');
});
await ok('handler: an uncertain guest blocks «Invia» (send_uncertain); the host resolves it (owner only, journalled)', async () => {
  db[A].alloggiati_status = 'uncertain';
  const r = await call({ action: 'send', property_id: P, rows: [{ line, checkin_ids: [A] }, { line, checkin_ids: [B] }] });
  assert.equal(r.status, 409); assert.equal(r.out.error_code, 'send_uncertain'); assert.deepEqual(r.out.rows, [1]); assert.equal(db[B].alloggiati_status, 'pending', 'all or nothing');
  assert.equal((await call({ action: 'resolve_uncertain', property_id: P, checkin_ids: [A], outcome: 'maybe' })).status, 400);
  let res = await call({ action: 'resolve_uncertain', property_id: P, checkin_ids: [A], outcome: 'filed' });
  assert.deepEqual([res.status, res.out.updated, db[A].alloggiati_status], [200, 1, 'filed']); assert.ok(journal.includes('uncertain_confirmed_filed'));
  res = await call({ action: 'resolve_uncertain', property_id: P, checkin_ids: [A], outcome: 'resend' });
  assert.equal(res.status, 409); assert.equal(res.out.error_code, 'not_uncertain');
});

// ── (3) automatic send ──
await ok('automatic send: candidates exclude uncertain; uncertain outcomes are recorded as uncertain, not correction; start recorded before Send', async () => {
  assert.match(api, /'&alloggiati_status=not\.in\.\(filed,filing,correction,uncertain\)' \+\n      `&arrival_date=in\.\(\$\{today\},\$\{yesterday\}\)`/);
  const pause = api.slice(api.indexOf('async function pauseAutofileRows'), api.indexOf('\n}\n', api.indexOf('async function pauseAutofileRows')));
  assert.match(pause, /finish_send_claim', \{ p_property: propertyId, p_ids: ids, p_outcome: 'uncertain' \}/); assert.doesNotMatch(pause, /'correction'/);
  const auto = api.slice(api.indexOf('async function processPropertyAutofile'), api.indexOf('async function _bumpAttempts'));
  assert.ok(auto.indexOf("rpcCall('mark_send_started'") > 0 && auto.indexOf("rpcCall('mark_send_started'") < auto.indexOf("evidence.run('send'"));
});
console.log(`PASS round85 send claim (server): ${passes} checks — real «Invia» branch through every outcome, real handler concurrency refusal and uncertain refusal, host resolution, automatic send uses uncertain`);
