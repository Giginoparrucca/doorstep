// Round 90 (audit WBNB-Y012) — expired «filing» reservations are released on every
// property, every tick. The real Round 85 migration in PGlite (on the live
// claim_autofile_rows body it replaces, as round85-send-claim-db does) and the real
// releaseStaleClaims / countsAsUnsent from api/alloggiati.js. Reproduces the bug: a
// property whose only guest is stuck «filing» was never released (the tick only
// released inside a claim, and claimed only when a guest was due). Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'fictional-service-key-long-enough-for-tests';
let PGlite; try { ({ PGlite } = await import('@electric-sql/pglite')); } catch { PGlite = null; }
if (!PGlite) { console.log('SKIP round90 stale claims: @electric-sql/pglite not installed'); process.exit(0); }
const A = await import('../api/alloggiati.js');
assert.equal(typeof A.releaseStaleClaims, 'function', 'releaseStaleClaims exists (absent before Round 90: the bug)');
const sql = fs.readFileSync(new URL('../supabase/migrations/20261214120000_round85_send_claim.sql', import.meta.url), 'utf8');
const db = new PGlite();
const P = '00000000-0000-4000-8000-0000000000a1', Q = '00000000-0000-4000-8000-0000000000a2', R = '00000000-0000-4000-8000-0000000000a3';
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create table public.checkins(id uuid primary key default gen_random_uuid(), property_id uuid not null, booking_code text, is_test boolean default false,
    deleted_at timestamptz, alloggiati_status text default 'pending', filed_at timestamptz, receipt_path text, filing_method text, late_pec_sent_on date,
    autofile_claimed_at timestamptz, autofile_last_error text, autofile_excluded boolean not null default false,
    surname text, name text, sex text, date_of_birth date, place_of_birth text, birth_province text, birth_country text, citizenship text,
    document_type text, document_number text, doc_issue_place text, arrival_date date, departure_date date, nights int, guest_type text);
  grant select, insert, update on public.checkins to authenticated, service_role;
  CREATE OR REPLACE FUNCTION public.claim_autofile_rows(p_property uuid, p_ids uuid[]) RETURNS SETOF uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $f$
  BEGIN RETURN QUERY SELECT NULL::uuid WHERE false; END $f$;`);
await db.exec(sql);
const svc = (q, p = []) => db.transaction(async tx => { await tx.exec('set local role service_role'); return tx.query(q, p); });
const deps = {
  // The one read releaseStaleClaims makes, evaluated as PostgREST would.
  get: async path => {
    const u = new URLSearchParams(path.split('?')[1]);
    assert.equal(u.get('alloggiati_status'), 'eq.filing'); assert.equal(u.get('is_test'), 'eq.false');
    const cutoff = u.get('autofile_claimed_at').replace(/^lt\./, '');
    return (await svc(`select property_id from public.checkins where alloggiati_status='filing' and is_test is false and autofile_claimed_at < $1::timestamptz`, [cutoff])).rows;
  },
  rpc: async (fn, args) => (await svc(`select public.${fn}($1) n`, [args.p_property])).rows[0].n,
};
const add = async (p, o = {}) => (await db.query(`insert into public.checkins(property_id, alloggiati_status, is_test, autofile_claimed_at, surname, name, arrival_date)
  values ($1,'filing',$2,now() - ($3 || ' minutes')::interval,'Rossi','Anna',current_date) returning id`, [p, o.test || false, String(o.min ?? 25)])).rows[0].id;
const st = async id => (await db.query(`select alloggiati_status s, autofile_claimed_at c, autofile_last_error e from public.checkins where id=$1`, [id])).rows[0];
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

// P: the only guest, reservation expired, nothing reached the portal.
const p1 = await add(P);
await db.query(`update public.checkins set send_claim_prev_status='pending', send_claim_source='auto' where id=$1`, [p1]);
// Q: expired, but the send had started → uncertain.
const q1 = await add(Q);
await db.query(`update public.checkins set send_claim_prev_status='pending', send_claim_source='manual', send_started_at=now() - interval '24 minutes' where id=$1`, [q1]);
// R: a send in progress (5 minutes) and a test row.
const r1 = await add(R, { min: 5 }), t1 = await add(R, { test: true });

await ok('reproduce: with no guest due the old tick never reached the release (the stuck guest stays «filing»)', async () => {
  // Old flow: candidates exclude «filing» → none → return before any claim (and the release inside it).
  const candidates = (await db.query(`select id from public.checkins where property_id=$1 and is_test=false and deleted_at is null and autofile_excluded=false
    and coalesce(alloggiati_status,'pending') not in ('filed','filing','correction','uncertain')`, [P])).rows;
  assert.equal(candidates.length, 0, 'no guest due on P');
  assert.equal((await st(p1)).s, 'filing', 'stuck before Round 90');
});
await ok('one sweep releases every expired reservation, on every property: pending if nothing started, uncertain if it did', async () => {
  const out = await A.releaseStaleClaims(deps);
  assert.deepEqual(out, { properties: 2, released: 2, errors: 0 });
  assert.equal((await st(p1)).s, 'pending'); assert.equal((await st(p1)).c, null);
  const q = await st(q1); assert.equal(q.s, 'uncertain'); assert.equal(q.e, 'send_started_claim_expired');
});
await ok('a send in progress (< 20 min) and test rows are left alone; a second sweep changes nothing', async () => {
  assert.equal((await st(r1)).s, 'filing'); assert.equal((await st(t1)).s, 'filing');
  assert.deepEqual(await A.releaseStaleClaims(deps), { properties: 0, released: 0, errors: 0 });
});
await ok('the released guest is claimed and sent at the next due tick; the uncertain one never is', async () => {
  assert.deepEqual((await svc(`select * from public.claim_autofile_rows($1,$2)`, [P, [p1]])).rows.map(r => r.claim_autofile_rows), [p1]);
  assert.deepEqual((await svc(`select * from public.claim_autofile_rows($1,$2)`, [Q, [q1]])).rows, []);
});
await ok('one property failing does not stop the others', async () => {
  const x = await add(P), y = await add(Q);
  const out = await A.releaseStaleClaims({ ...deps, rpc: async (fn, args) => { if (args.p_property === P) throw new Error('boom'); return deps.rpc(fn, args); } });
  assert.deepEqual(out, { properties: 2, released: 1, errors: 1 });
  assert.equal((await st(y)).s, 'pending', 'Q released (nothing had started)');
  assert.equal((await st(x)).s, 'filing', 'retried next tick');
});
await ok('09:00 e-mail: a guest reserved for more than 20 minutes counts as unsent; a send in progress does not', async () => {
  const now = new Date('2026-12-23T09:00:00Z');
  assert.equal(A.countsAsUnsent({ alloggiati_status: 'pending' }, now), true);
  assert.equal(A.countsAsUnsent({ alloggiati_status: 'uncertain' }, now), true);
  assert.equal(A.countsAsUnsent({ alloggiati_status: 'filing', autofile_claimed_at: '2026-12-23T08:30:00Z' }, now), true);
  assert.equal(A.countsAsUnsent({ alloggiati_status: 'filing', autofile_claimed_at: '2026-12-23T08:50:00Z' }, now), false);
  assert.equal(A.countsAsUnsent({ alloggiati_status: 'filing', autofile_claimed_at: null }, now), true);
});
await ok('wiring: the sweep runs at the start of every tick, before the property list; the alert read includes «filing» and filters it', async () => {
  const src = fs.readFileSync(new URL('../api/alloggiati.js', import.meta.url), 'utf8');
  const tick = src.slice(src.indexOf('async function runAutofileTick('), src.indexOf('async function nudgePatch('));
  const i = tick.indexOf('await releaseStaleClaims()');
  assert.ok(i > 0 && i < tick.indexOf("props = await sbGet("), 'before the property list (so every property, due or not)');
  assert.match(tick, /try \{ staleClaims = await releaseStaleClaims\(\); \} catch/, 'a failure never stops the tick');
  const alerts = src.slice(src.indexOf('async function maybeFireDailyAlerts('));
  assert.match(alerts, /alloggiati_status=not\.in\.\(filed,correction\)/); assert.match(alerts, /\.filter\(row => countsAsUnsent\(row, now\)\)/);
});
console.log(`PASS round90 stale claims: ${passes} checks — stuck «filing» reproduced, released on every property each tick (pending / uncertain), in-progress untouched, next tick sends it, 09:00 e-mail counts it`);
