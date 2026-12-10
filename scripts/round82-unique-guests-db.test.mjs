// Round 82 Phase 3 — the real migration in PGlite on a stand-in checkins table:
// the unique rule refuses a second copy of a guest in a booking (also as the real
// service_role and authenticated roles), allows the documented cases, and refuses
// to install while live duplicates exist. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { PGlite } = await import('@electric-sql/pglite');
const sql = fs.readFileSync(new URL('../supabase/migrations/20261207150000_round82_unique_guests.sql', import.meta.url), 'utf8');
const P = '11111111-1111-4111-8111-111111111111', Q = '22222222-2222-4222-8222-222222222222';
const setup = `create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create table public.checkins(id uuid primary key default gen_random_uuid(), property_id uuid, booking_code text, is_test boolean default false,
    deleted_at timestamptz, identity_erased_at timestamptz, surname text, name text, date_of_birth date, document_number text default '');
  grant select, insert, update on public.checkins to authenticated, service_role;`;
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };
const db = new PGlite(); await db.exec(setup); await db.exec(sql); await db.exec(sql);
const ins = (o = {}) => db.query(`insert into public.checkins(property_id, booking_code, is_test, deleted_at, identity_erased_at, surname, name, date_of_birth, document_number)
  values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`, [o.p || P, o.b || 'BOOK-1', o.test || false, o.deleted || null, o.erased || null, o.s ?? 'Bianchi', o.n ?? 'Anna', o.dob ?? '1985-03-04', o.doc ?? '']);

await ok('migration runs twice; keys normalise case, accents, spaces and punctuation', async () => {
  const k = (await db.query(`select public.checkin_name_key(' D''Àngelo ', 'Maria-Luisa', '1990-01-02') a, public.checkin_document_key(' ca 123-45 ab ') b, public.checkin_document_key('  ') c`)).rows[0];
  assert.deepEqual(k, { a: 'dangelo|marialuisa|1990-01-02', b: 'CA12345AB', c: null });
  const f = (await db.query(`select provolatile v from pg_proc where proname in ('checkin_name_key','checkin_document_key')`)).rows;
  assert.deepEqual(f.map(r => r.v), ['i', 'i'], 'immutable (usable in an index)');
});
await ok('the same guest twice in a booking is refused: by name + date of birth, and by document', async () => {
  await ins({ doc: 'CA12345AB' });
  await assert.rejects(ins({ s: 'BIANCHI', n: 'ànna' }), /checkins_unique_guest_name/);
  await assert.rejects(ins({ s: 'Verdi', n: 'Luca', dob: '1990-01-01', doc: 'ca 12345 ab' }), /checkins_unique_guest_document/);
});
await ok('allowed: twins, other booking, other property, test, deleted, erased identity, guests without a document', async () => {
  await ins({ n: 'Marta', doc: '' }); await ins({ b: 'BOOK-2', doc: 'CA12345AB' }); await ins({ p: Q, doc: 'CA12345AB' });
  await ins({ test: true, doc: 'CA12345AB' }); await ins({ deleted: '2026-12-01T00:00:00Z', doc: 'CA12345AB' }); await ins({ erased: '2026-12-01T00:00:00Z', s: null, n: null, dob: null, doc: '' });
  await ins({ s: 'Rossi', n: 'Pia', dob: '2000-01-01', doc: '' }); await ins({ s: 'Neri', n: 'Ugo', dob: '2001-01-01', doc: '' });
});
await ok('restoring a deleted copy, or an edit into a copy, is refused too; as the real service_role and authenticated roles', async () => {
  await assert.rejects(db.query(`update public.checkins set deleted_at = null where deleted_at is not null`), /checkins_unique_guest/);
  for (const role of ['service_role', 'authenticated']) await assert.rejects(db.transaction(async tx => { await tx.exec(`set local role ${role}`);
    return tx.query(`insert into public.checkins(property_id, booking_code, surname, name, date_of_birth) values ($1,'BOOK-1','bianchi','anna','1985-03-04')`, [P]); }), /checkins_unique_guest_name/, role);
});
await ok('the migration refuses to install while live duplicates exist (nothing deleted for us)', async () => {
  const d2 = new PGlite(); await d2.exec(setup);
  await d2.exec(`insert into public.checkins(property_id, booking_code, surname, name, date_of_birth) values ('${P}','B','Rossi','Pia','2000-01-01'),('${P}','B','ROSSI','Pia','2000-01-01')`);
  await assert.rejects(d2.exec(sql)); await d2.exec('ROLLBACK').catch(() => {});
  // PGlite reports the follow-on «transaction aborted» error; the guard's own message, run alone:
  const fns = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.checkin_name_key'), sql.indexOf('COMMENT ON FUNCTION public.checkin_name_key'));
  const guard = sql.slice(sql.indexOf('DO $$\nDECLARE n integer;'), sql.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS checkins_unique_guest_name'));
  await d2.exec(fns);
  await assert.rejects(d2.exec(guard), /round82: 1 live duplicate guest group\(s\) must be resolved/);
  assert.equal((await d2.query(`select count(*)::int n from public.checkins`)).rows[0].n, 2, 'nothing deleted');
  assert.equal((await d2.query(`select count(*)::int n from pg_indexes where indexname like 'checkins_unique_guest_%'`)).rows[0].n, 0, 'no index created');
});
console.log(`PASS round82 unique guests (database): ${passes} checks — normalised keys, duplicates refused by name/date of birth and document, allowed cases, restore/edit refused, real roles, fails safe with existing duplicates`);
