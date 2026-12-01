// Round 80 Phase 1 — public.ai_model_events: the real migration twice in PGlite.
// Service role only (RLS on, no policy, explicit grants); no access for anon or
// signed-in users; constraints on kind, model and reason. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { PGlite } = await import('@electric-sql/pglite');
const sql = fs.readFileSync(new URL('../supabase/migrations/20261201150000_round80_ai_model_events.sql', import.meta.url), 'utf8');
const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;`);
await db.exec(sql); await db.exec(sql);
const as = (role, q, p = []) => db.transaction(async tx => { await tx.exec(`set local role ${role}`); return tx.query(q, p); });
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };
const priv = async (role, p) => (await db.query(`select has_table_privilege('${role}','public.ai_model_events','${p}') a`)).rows[0].a;

await ok('migration runs twice; RLS on; anon and signed-in users have no privilege at all', async () => {
  assert.equal((await db.query(`select relrowsecurity r from pg_class where relname='ai_model_events'`)).rows[0].r, true);
  for (const role of ['anon', 'authenticated']) for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) assert.equal(await priv(role, p), false, role + ' ' + p);
  await assert.rejects(as('authenticated', `select * from public.ai_model_events`), /permission denied/);
  await assert.rejects(as('anon', `insert into public.ai_model_events(kind, model) values ('check_ok','x')`), /permission denied/);
});
await ok('service role writes, reads and purges; no update (events are not edited)', async () => {
  for (const p of ['SELECT', 'INSERT', 'DELETE']) assert.equal(await priv('service_role', p), true, p);
  assert.equal(await priv('service_role', 'UPDATE'), false);
  await as('service_role', `insert into public.ai_model_events(kind, model, reason, emailed) values ('backup_used','claude-sonnet-5-5','model_not_found',true)`);
  assert.equal((await as('service_role', `select count(*)::int n from public.ai_model_events`)).rows[0].n, 1);
  await as('service_role', `delete from public.ai_model_events where created_at < now() - interval '90 days'`);
});
await ok('constraints: known kinds only, model 1–80 characters, short reason', async () => {
  await assert.rejects(as('service_role', `insert into public.ai_model_events(kind, model) values ('guest_text','m')`), /check/);
  await assert.rejects(as('service_role', `insert into public.ai_model_events(kind, model) values ('check_ok','')`), /check/);
  await assert.rejects(as('service_role', `insert into public.ai_model_events(kind, model, reason) values ('check_ok','m', repeat('x', 61))`), /check/);
});
console.log(`PASS round80 ai_model_events (database): ${passes} checks — service role only, no anon/authenticated access, constraints`);
