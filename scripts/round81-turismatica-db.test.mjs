// Round 81 Phase 4 — public.turismatica_reminders: the real migration twice in PGlite.
// Service role only (RLS on, no policy, explicit grants — tables made by SQL inherit
// none); unique property + month; month is a first day; admin audit actions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { PGlite } = await import('@electric-sql/pglite');
const sql = fs.readFileSync(new URL('../supabase/migrations/20261207120000_round81_turismatica_reminders.sql', import.meta.url), 'utf8');
const db = new PGlite();
const P = '11111111-1111-4111-8111-111111111111';
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create table public.properties(id uuid primary key, name text);
  insert into public.properties values ('${P}', 'Fictional ostello');
  create table public.admin_access_events(id bigserial primary key, action text not null, constraint admin_access_events_action_check check (action ~ '^(host_health_read)$'));`);
await db.exec(sql); await db.exec(sql);
const as = (role, q, p = []) => db.transaction(async tx => { await tx.exec(`set local role ${role}`); return tx.query(q, p); });
const priv = async (role, p) => (await db.query(`select has_table_privilege('${role}','public.turismatica_reminders','${p}') a`)).rows[0].a;
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

await ok('migration runs twice; RLS on; anon and signed-in users have no privilege at all', async () => {
  assert.equal((await db.query(`select relrowsecurity r from pg_class where relname='turismatica_reminders'`)).rows[0].r, true);
  for (const role of ['anon', 'authenticated']) for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) assert.equal(await priv(role, p), false, role + ' ' + p);
  await assert.rejects(as('authenticated', `select * from public.turismatica_reminders`), /permission denied/);
  await assert.rejects(as('anon', `select * from public.turismatica_reminders`), /permission denied/);
});
await ok('service role can claim (INSERT), read and release (DELETE); never UPDATE', async () => {
  for (const p of ['SELECT', 'INSERT', 'DELETE']) assert.equal(await priv('service_role', p), true, p);
  assert.equal(await priv('service_role', 'UPDATE'), false);
  const r = await as('service_role', `insert into public.turismatica_reminders(property_id, month) values ($1, '2026-11-01') on conflict (property_id, month) do nothing returning id`, [P]);
  assert.equal(r.rows.length, 1);
  const again = await as('service_role', `insert into public.turismatica_reminders(property_id, month) values ($1, '2026-11-01') on conflict (property_id, month) do nothing returning id`, [P]);
  assert.equal(again.rows.length, 0, 'once per property and month');
  assert.equal((await as('service_role', `delete from public.turismatica_reminders where property_id = $1 and month = '2026-11-01' returning id`, [P])).rows.length, 1);
});
await ok('month must be a first day; a deleted property takes its rows', async () => {
  await assert.rejects(as('service_role', `insert into public.turismatica_reminders(property_id, month) values ($1, '2026-11-15')`, [P]), /check/);
  await as('service_role', `insert into public.turismatica_reminders(property_id, month) values ($1, '2026-10-01')`, [P]);
  await db.query(`delete from public.properties where id = $1`, [P]);
  assert.equal((await db.query(`select count(*)::int n from public.turismatica_reminders`)).rows[0].n, 0);
});
await ok('admin audit accepts turismatica_reminder_read/test (and the Round 80 actions)', async () => {
  for (const a of ['turismatica_reminder_read', 'turismatica_reminder_test', 'ai_models_test_alert', 'host_health_read']) await db.query(`insert into public.admin_access_events(action) values ($1)`, [a]);
  await assert.rejects(db.query(`insert into public.admin_access_events(action) values ('turismatica_reminder_send_all')`), /check/);
});
console.log(`PASS round81 turismatica_reminders (database): ${passes} checks — service role only, once per month, first-day months, audit actions`);
