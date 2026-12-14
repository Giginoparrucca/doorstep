// Round 85 Phase 1 — one police filing per guest (audit WBNB-R004). The real
// migration, twice, in PGlite on top of the LIVE claim_autofile_rows body (as read
// from production on 14 Dec 2026). Reservation all-or-nothing for «Invia», manual vs
// automatic exclusion, release to the previous status, «send started» → uncertain
// on a stale claim, uncertain never reclaimed or reset, host resolution, identity
// lock while uncertain, grants. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
let PGlite; try { ({ PGlite } = await import('@electric-sql/pglite')); } catch { PGlite = null; }
if (!PGlite) { console.log('SKIP round85 send claim db: @electric-sql/pglite not installed'); process.exit(0); }
const sql = fs.readFileSync(new URL('../supabase/migrations/20261214120000_round85_send_claim.sql', import.meta.url), 'utf8');
const db = new PGlite();
const P = '00000000-0000-4000-8000-0000000000a1', Q = '00000000-0000-4000-8000-0000000000a2';
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create table public.checkins(id uuid primary key default gen_random_uuid(), property_id uuid not null, booking_code text, is_test boolean default false,
    deleted_at timestamptz, alloggiati_status text default 'pending', filed_at timestamptz, receipt_path text, filing_method text, late_pec_sent_on date,
    autofile_claimed_at timestamptz, autofile_last_error text, autofile_excluded boolean not null default false,
    surname text, name text, sex text, date_of_birth date, place_of_birth text, birth_province text, birth_country text, citizenship text,
    document_type text, document_number text, doc_issue_place text, arrival_date date, departure_date date, nights int, guest_type text);
  grant select, insert, update on public.checkins to authenticated, service_role;
  -- Live body (production, 14 Dec 2026), replaced by the migration.
  CREATE OR REPLACE FUNCTION public.claim_autofile_rows(p_property uuid, p_ids uuid[]) RETURNS SETOF uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $f$
  BEGIN
    UPDATE public.checkins SET alloggiati_status='pending',autofile_claimed_at=NULL,autofile_last_error=coalesce(autofile_last_error,'stale_claim_reset')
    WHERE property_id=p_property AND is_test IS FALSE AND alloggiati_status='filing' AND autofile_claimed_at < now()-interval '20 minutes';
    RETURN QUERY UPDATE public.checkins SET alloggiati_status='filing',autofile_claimed_at=now()
    WHERE id=ANY(p_ids) AND property_id=p_property AND is_test IS FALSE AND coalesce(alloggiati_status,'pending') NOT IN ('filed','filing','correction') AND NOT autofile_excluded AND deleted_at IS NULL RETURNING id;
  END $f$;`);
await db.exec(sql); await db.exec(sql);
const svc = (q, p = []) => db.transaction(async tx => { await tx.exec('set local role service_role'); return tx.query(q, p); });
const add = async (o = {}) => (await db.query(`insert into public.checkins(property_id, alloggiati_status, is_test, filed_at, surname, name) values ($1,$2,$3,$4,'Rossi','Anna') returning id`,
  [o.p || P, o.status || 'pending', o.test || false, o.filed_at || null])).rows[0].id;
const status = async id => (await db.query(`select alloggiati_status s, send_claim_prev_status p, send_claim_source src, send_started_at st, filing_method fm from public.checkins where id=$1`, [id])).rows[0];
const claim = async (ids, token, p = P) => (await svc(`select public.claim_send_rows($1,$2,$3) r`, [p, ids, token])).rows[0].r;
const auto = async (ids, p = P) => (await svc(`select * from public.claim_autofile_rows($1,$2)`, [p, ids])).rows.map(r => r.claim_autofile_rows);
const finish = async (ids, outcome) => (await svc(`select public.finish_send_claim($1,$2,$3) n`, [P, ids, outcome])).rows[0].n;
const T1 = '11111111-1111-4111-8111-111111111111', T2 = '22222222-2222-4222-8222-222222222222';
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

await ok('only the service role may call the functions; the migration re-runs cleanly', async () => {
  for (const f of ['claim_send_rows(uuid,uuid[],uuid)', 'claim_autofile_rows(uuid,uuid[])', 'mark_send_started(uuid,uuid[])', 'finish_send_claim(uuid,uuid[],text)', 'resolve_uncertain(uuid,uuid[],text)', 'reset_stale_send_claims(uuid)'])
    for (const r of ['anon', 'authenticated']) assert.equal((await db.query(`select has_function_privilege('${r}','public.${f}','execute') a`)).rows[0].a, false, `${r} ${f}`);
  await assert.rejects(db.transaction(async tx => { await tx.exec('set local role authenticated'); return tx.query(`select public.claim_send_rows($1,$2,$3)`, [P, [], T1]); }), /permission denied/);
});
await ok('«Invia» reserves all guests or none: a second send for the same guests is refused while the first runs', async () => {
  const a = await add(), b = await add();
  assert.deepEqual(await claim([a, b], T1), { ok: true, claimed: 2 });
  const second = await claim([a, b], T2);
  assert.equal(second.ok, false); assert.equal(second.reason, 'not_claimable'); assert.deepEqual(second.statuses, { [a]: 'filing', [b]: 'filing' });
  const c = await add(), filed = await add({ status: 'filed', filed_at: '2026-12-01T00:00:00Z' });
  const mixed = await claim([c, filed], T2);
  assert.equal(mixed.ok, false); assert.deepEqual(mixed.blocked, [filed]); assert.equal((await status(c)).s, 'pending', 'all or nothing');
  const other = await add({ p: Q }), test = await add({ test: true });
  assert.equal((await claim([other], T2)).ok, false, 'other property'); assert.equal((await claim([test], T2)).ok, false, 'test check-in');
  assert.equal((await claim(['99999999-9999-4999-8999-999999999999'], T2)).reason, 'not_found');
});
await ok('manual and automatic sends exclude each other', async () => {
  const a = await add(), b = await add();
  assert.equal((await claim([a], T1)).ok, true);
  assert.deepEqual(await auto([a, b]), [b], 'autofile skips the manually reserved guest');
  assert.equal((await claim([b], T2)).ok, false, '«Invia» refused on the automatic reservation');
  assert.equal((await status(b)).src, 'auto'); assert.equal((await status(a)).src, 'manual');
});
await ok('a failure before Send releases to the previous status (pending or correction)', async () => {
  const a = await add(), corr = await add({ status: 'correction' });
  assert.equal((await claim([a, corr], T1)).ok, true, 'a correction can be re-sent with «Invia» (decision 1)');
  assert.equal(await finish([a, corr], 'release'), 2);
  assert.equal((await status(a)).s, 'pending'); assert.equal((await status(corr)).s, 'correction');
  assert.deepEqual(await auto([corr]), [], 'autofile still never sends a correction');
});
await ok('after Send started: uncertain, never claimed again by either send, never reset automatically', async () => {
  const a = await add();
  await claim([a], T1); await svc(`select public.mark_send_started($1,$2)`, [P, [a]]);
  assert.equal(await finish([a], 'uncertain'), 1);
  const s = await status(a); assert.equal(s.s, 'uncertain'); assert.ok(s.st, 'send start kept');
  assert.equal((await claim([a], T2)).ok, false); assert.deepEqual(await auto([a]), []);
  await db.query(`update public.checkins set autofile_claimed_at = now() - interval '2 hours' where id=$1`, [a]);
  await svc(`select public.reset_stale_send_claims($1)`, [P]);
  assert.equal((await status(a)).s, 'uncertain');
});
await ok('stale reservation (20 min): back to the previous status if Send never started, uncertain if it had', async () => {
  const notStarted = await add({ status: 'correction' }), started = await add();
  await claim([notStarted, started], T1); await svc(`select public.mark_send_started($1,$2)`, [P, [started]]);
  await db.query(`update public.checkins set autofile_claimed_at = now() - interval '25 minutes' where id = any($1)`, [[notStarted, started]]);
  await auto([]); // any claim runs the reset first
  assert.equal((await status(notStarted)).s, 'correction'); assert.equal((await status(started)).s, 'uncertain');
  const fresh = await add(); await claim([fresh], T2);
  await db.query(`update public.checkins set autofile_claimed_at = now() - interval '5 minutes' where id=$1`, [fresh]);
  await svc(`select public.reset_stale_send_claims($1)`, [P]);
  assert.equal((await status(fresh)).s, 'filing', 'a recent reservation is kept');
});
await ok('the host resolves an uncertain send: «Risulta inviato» → filed (method by source), «Non risulta» → previous status', async () => {
  const m = await add(), a = await add(), corr = await add({ status: 'correction' });
  await claim([m, corr], T1); await finish([m, corr], 'uncertain');
  await auto([a]); await svc(`select public.finish_send_claim($1,$2,'uncertain')`, [P, [a]]);
  assert.equal((await svc(`select public.resolve_uncertain($1,$2,'filed') n`, [P, [m, a]])).rows[0].n, 2);
  assert.deepEqual([(await status(m)).s, (await status(m)).fm, (await status(a)).fm], ['filed', 'portal_host', 'portal_autofile']);
  assert.equal((await svc(`select public.resolve_uncertain($1,$2,'resend') n`, [P, [corr]])).rows[0].n, 1);
  assert.equal((await status(corr)).s, 'correction');
  assert.equal((await svc(`select public.resolve_uncertain($1,$2,'resend') n`, [P, [m]])).rows[0].n, 0, 'only uncertain rows');
  await assert.rejects(svc(`select public.resolve_uncertain($1,$2,'maybe')`, [P, [m]]), /invalid outcome/);
});
await ok('while uncertain, what was sent cannot change; other columns can', async () => {
  const a = await add(); await claim([a], T1); await finish([a], 'uncertain');
  await assert.rejects(db.query(`update public.checkins set surname='Bianchi' where id=$1`, [a]), /checkin_send_uncertain/);
  await assert.rejects(db.query(`update public.checkins set arrival_date='2026-12-20' where id=$1`, [a]), /checkin_send_uncertain/);
  await db.query(`update public.checkins set autofile_last_error='noted' where id=$1`, [a]);
});
console.log(`PASS round85 send claim (database): ${passes} checks — service role only; «Invia» all-or-nothing; manual/auto exclusion; release to previous status; uncertain after Send never reclaimed or reset; stale claims; host resolution; identity lock`);
