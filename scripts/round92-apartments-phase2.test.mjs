// Round 92 Phase 2 — store the portal flat. The real migration in PGlite (twice),
// then the real /api/alloggiati handler (verify reads the flat list, status
// returns it, set_apartment checks and saves the choice) against a fictional
// Supabase + Alloggiati portal. No network, fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
const { PGlite } = await import('@electric-sql/pglite');
const mig = fs.readFileSync(new URL('../supabase/migrations/20261228120000_round92_alloggiati_apartments.sql', import.meta.url), 'utf8');
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

await ok('migration: five nullable columns with checks, re-runnable, existing rows untouched', async () => {
  const db = new PGlite();
  await db.exec(`create table public.host_alloggiati_credentials(id uuid primary key default gen_random_uuid(), property_id uuid unique, last_error text);
    create table public.properties(id uuid primary key default gen_random_uuid(), name text);
    create table public.property_rooms(id uuid primary key default gen_random_uuid(), property_id uuid, name text);
    insert into public.properties(name) values ('Fictional'); insert into public.host_alloggiati_credentials(property_id) values (gen_random_uuid());`);
  await db.exec(mig); await db.exec(mig);
  const cols = (await db.query(`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
    where column_name in ('account_kind','apartments','apartments_read_at','alloggiati_apartment_id') order by 1, 2`)).rows;
  assert.deepEqual(cols.map(c => [c.table_name, c.column_name, c.data_type, c.is_nullable, c.column_default]), [
    ['host_alloggiati_credentials', 'account_kind', 'text', 'YES', null],
    ['host_alloggiati_credentials', 'apartments', 'jsonb', 'YES', null],
    ['host_alloggiati_credentials', 'apartments_read_at', 'timestamp with time zone', 'YES', null],
    ['properties', 'alloggiati_apartment_id', 'integer', 'YES', null],
    ['property_rooms', 'alloggiati_apartment_id', 'integer', 'YES', null]]);
  assert.deepEqual((await db.query(`select account_kind, apartments from public.host_alloggiati_credentials`)).rows, [{ account_kind: null, apartments: null }]);
  await assert.rejects(() => db.query(`update public.host_alloggiati_credentials set account_kind = 'hotel'`));
  await assert.rejects(() => db.query(`update public.host_alloggiati_credentials set apartments = '{"id":1}'`));
  await assert.rejects(() => db.query(`update public.properties set alloggiati_apartment_id = 0`));
  await db.query(`update public.host_alloggiati_credentials set account_kind = 'apartments', apartments = '[{"id":123,"description":"Flat"}]'`);
  await db.query(`update public.properties set alloggiati_apartment_id = 123`);
});

// ── The real handler against a fictional backend ─────────────────────────
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-service-role-key';
process.env.ALLOGGIATI_ENC_KEY = randomBytes(32).toString('base64');
const { encryptCredentials } = await import('../api/_alloggiati-crypto.js');
const enc = await encryptCredentials({ utente: 'FICTIONAL', password: 'FICTIONAL', wskey: 'FICTIONAL' });
const P = '11111111-1111-4111-8111-111111111111', ROOM = '22222222-2222-4222-8222-222222222222', OWNER = '33333333-3333-4333-8333-333333333333';
const state = { cred: { property_id: P, credentials_enc: enc.enc, credentials_nonce: enc.nonce, enc_key_id: enc.keyId, account_kind: null, apartments: null },
  prop: { id: P, owner_id: OWNER, alloggiati_apartment_id: null }, rooms: [{ id: ROOM, property_id: P, name: 'Fictional Room', alloggiati_apartment_id: null, sort_order: 1 }],
  tabella: 'flats', soap: [] };
const xml = { token: '<GenerateTokenResponse><GenerateTokenResult><issued>2026-12-28</issued><expires>2026-12-29</expires><token>FICTIONAL_TOKEN</token></GenerateTokenResult><result><esito>true</esito><ErroreCod>0</ErroreCod><ErroreDes/><ErroreDettaglio/></result></GenerateTokenResponse>',
  auth: '<Authentication_TestResponse><Authentication_TestResult><esito>true</esito><ErroreCod>0</ErroreCod><ErroreDes/><ErroreDettaglio/></Authentication_TestResult></Authentication_TestResponse>',
  flats: '<TabellaResponse><TabellaResult><esito>true</esito><ErroreCod>0</ErroreCod><ErroreDes/><ErroreDettaglio/></TabellaResult><CSV>123;Fictional Flat A\n456;Fictional Flat B</CSV></TabellaResponse>',
  empty: '<TabellaResponse><TabellaResult><esito>true</esito><ErroreCod>0</ErroreCod><ErroreDes/><ErroreDettaglio/></TabellaResult><CSV></CSV></TabellaResponse>' };
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)), method = (opts.method || 'GET').toUpperCase();
  if (opts.headers && (opts.headers.SOAPAction || opts.headers.soapaction)) {
    const a = opts.headers.SOAPAction; state.soap.push(a);
    const body = /GenerateToken/.test(a) ? xml.token : /Authentication_Test/.test(a) ? xml.auth : /Tabella/.test(a) ? xml[state.tabella] : '';
    return new Response(body, { status: 200 });
  }
  if (u.pathname === '/auth/v1/user') return json({ id: OWNER });
  const q = u.searchParams, body = opts.body ? JSON.parse(opts.body) : null;
  if (u.pathname.endsWith('/host_alloggiati_credentials')) { if (method === 'PATCH') { Object.assign(state.cred, body); return json([state.cred]); } return json([state.cred]); }
  if (u.pathname.endsWith('/properties')) { if (method === 'PATCH') { Object.assign(state.prop, body); return json([state.prop]); } return json([state.prop]); }
  if (u.pathname.endsWith('/property_rooms')) {
    const id = (q.get('id') || '').replace(/^eq\./, '');
    const rows = state.rooms.filter(r => !id || r.id === id);
    if (method === 'PATCH') { rows.forEach(r => Object.assign(r, body)); return json(rows); }
    return json(rows);
  }
  if (u.pathname.endsWith('/checkins') && method === 'PATCH') {
    assert.equal(q.get('alloggiati_status'), 'eq.pending'); assert.equal(q.get('autofile_last_error'), 'in.(apartment_manager_account,apartment_not_chosen)');
    assert.deepEqual(body, { autofile_last_error: null }); state.released = true; return json([]);
  }
  if (u.pathname.endsWith('/admin_access_events') || u.pathname.includes('/rpc/')) return json([]);
  return json([]);
};
const { default: handler } = await import('../api/alloggiati.js');
async function call(action, body) {
  const res = { statusCode: 200, body: null, headers: {}, status(c) { this.statusCode = c; return this; }, json(x) { this.body = x; return this; }, end() { return this; }, setHeader(k, v) { this.headers[k] = v; } };
  await handler({ method: 'POST', query: { action }, headers: { authorization: 'Bearer fixture-jwt', origin: 'https://app.welcomebnb.it', 'content-type': 'application/json' }, body: { property_id: P, ...body } }, res);
  return res;
}

await ok('verify reads the flat list (read-only Tabella) and marks the account «apartments»; status returns flats, choice and rooms', async () => {
  const r = await call('verify', {});
  assert.equal(r.statusCode, 200); assert.equal(r.body.verified, true); assert.equal(r.body.account_kind, 'apartments');
  assert.ok(state.soap.some(a => /\/Tabella"$/.test(a)), 'Tabella called');
  assert.ok(!state.soap.some(a => /\/(Test|Send|GestioneAppartamenti_[A-Za-z_]+)"$/.test(a)), 'nothing filed, no flat added');
  assert.deepEqual(state.cred.apartments, [{ id: 123, description: 'Fictional Flat A' }, { id: 456, description: 'Fictional Flat B' }]);
  const s = await call('status', {});
  assert.equal(s.body.account_kind, 'apartments'); assert.equal(s.body.apartments.length, 2); assert.equal(s.body.apartment_id, null);
  assert.deepEqual(s.body.rooms.map(x => x.id), [ROOM]);
  assert.ok(!JSON.stringify(s.body).includes('FICTIONAL_TOKEN') && !JSON.stringify(s.body).includes(enc.enc), 'no token or credentials returned');
});
await ok('set_apartment: a flat of the account is saved for the property and for a room; null clears it', async () => {
  let r = await call('set_apartment', { apartment_id: 123 });
  assert.equal(r.statusCode, 200); assert.equal(state.prop.alloggiati_apartment_id, 123);
  r = await call('set_apartment', { apartment_id: '456', room_id: ROOM });
  assert.equal(r.statusCode, 200); assert.equal(state.rooms[0].alloggiati_apartment_id, 456);
  assert.ok(state.released, 'Phase 4: guests held for the account type are released for the next run');
  state.released = false;
  r = await call('set_apartment', { apartment_id: null, room_id: ROOM });
  assert.equal(state.released, false, 'clearing a flat releases nothing');
  assert.equal(r.statusCode, 200); assert.equal(state.rooms[0].alloggiati_apartment_id, null);
  assert.equal((await call('status', {})).body.apartment_id, 123);
});
await ok('set_apartment refuses a flat not on the account, a malformed number and another property\'s room', async () => {
  assert.equal((await call('set_apartment', { apartment_id: 999 })).body.error_code, 'unknown_apartment');
  for (const bad of [0, -3, 1.5, 'abc', 1e12]) assert.equal((await call('set_apartment', { apartment_id: bad })).body.error_code, 'invalid_apartment', String(bad));
  assert.equal((await call('set_apartment', { apartment_id: 123, room_id: '44444444-4444-4444-8444-444444444444' })).statusCode, 404);
  assert.equal(state.prop.alloggiati_apartment_id, 123, 'unchanged');
});
await ok('an empty flat list means a structure account; status then hides the picker data', async () => {
  state.tabella = 'empty';
  const r = await call('verify', {});
  assert.equal(r.body.account_kind, 'structure'); assert.deepEqual(state.cred.apartments, []);
  const s = await call('status', {}); assert.equal(s.body.account_kind, 'structure'); assert.equal(s.body.apartment_id, null); assert.deepEqual(s.body.rooms, []);
});
await ok('console: the picker shows only for apartment accounts, lists the flats, warns until one is chosen, and saves through set_apartment', async () => {
  const hc = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
  const vm = await import('node:vm');
  const i = hc.indexOf('function renderAlloggiatiApartmentPicker('); const j = hc.indexOf('\nfunction renderAlloggiatiCard(', i);
  const ctx = vm.createContext({ _alloggiatiSafe: s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) });
  vm.runInContext(hc.slice(i, j), ctx);
  assert.equal(ctx.renderAlloggiatiApartmentPicker({ account_kind: 'structure' }, true), '');
  const d = { account_kind: 'apartments', apartments: [{ id: 123, description: 'Fictional Flat A' }], apartment_id: null, rooms: [{ id: ROOM, name: 'Fictional Room', alloggiati_apartment_id: null }] };
  const h = ctx.renderAlloggiatiApartmentPicker(d, true);
  assert.match(h, /data-apartment-picker[\s\S]*account «Gestore di Appartamenti»/);
  assert.match(h, /<option value="123">123 · Fictional Flat A<\/option>/);
  assert.match(h, /data-apartment-missing[\s\S]*Finché non scegli l(?:'|&#39;)appartamento, gli ospiti non possono essere inviati\./);
  assert.match(h, /data-apartment-room="22222222-2222-4222-8222-222222222222"/);
  assert.doesNotMatch(ctx.renderAlloggiatiApartmentPicker({ ...d, apartment_id: 123 }, true), /data-apartment-missing/);
  assert.match(ctx.renderAlloggiatiApartmentPicker({ ...d, apartments: [] }, false), /No flats found on the account\. Add it on the Alloggiati portal/);
  assert.match(hc, /_alloggiatiApi\('set_apartment', \{ property_id: propertyId, apartment_id: value, room_id: roomId \|\| null \}\)/);
});
console.log(`PASS round92 apartments (Phase 2): ${passes} checks — migration (five nullable columns, checks, re-runnable); verify reads the flat list read-only; status; set_apartment validated per property and room; structure accounts unchanged; console picker`);
