// Round 84 Phase 1 — referral data model: the real migration twice in PGlite on top
// of the real Round 67 (admin log), Round 72 (billing_events) and Round 77 (host
// contacts) migrations. Per-role probes, code stability, first-name-only summary,
// append-only rewards (owner included), idempotent qualification that needs the
// automatic filing AND its immutable log row, filing_method guard. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
let PGlite; try { ({ PGlite } = await import('@electric-sql/pglite')); } catch { PGlite = null; }
if (!PGlite) { console.log('SKIP round84 referrals db: @electric-sql/pglite not installed'); process.exit(0); }
const MIG = 'supabase/migrations/20261210120000_round84_referrals.sql';
const db = new PGlite();
const REF = '00000000-0000-4000-8000-0000000000a1', FRIEND = '00000000-0000-4000-8000-0000000000a2',
  OTHER = '00000000-0000-4000-8000-0000000000a3', OLDHOST = '00000000-0000-4000-8000-0000000000a4';
const PF = '00000000-0000-4000-8000-00000000f001', PR = '00000000-0000-4000-8000-00000000f002', PO = '00000000-0000-4000-8000-00000000f004';
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create schema auth; grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users(id uuid primary key, email text, created_at timestamptz default now(), email_confirmed_at timestamptz);
  create function auth.uid() returns uuid language sql stable as $$select nullif(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub','')::uuid$$;
  create function auth.email() returns text language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'email'$$;
  grant execute on function auth.uid(), auth.email() to anon, authenticated, service_role;
  create table public.admin_users(email text primary key);
  create function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
    select exists (select 1 from public.admin_users where lower(email) = lower(coalesce(auth.email(), ''))) $$;
  grant execute on function public.is_admin() to authenticated, service_role;
  create table public.pilot_invites(id uuid primary key default gen_random_uuid(), email text unique, status text, invited_at timestamptz, accepted_at timestamptz, invited_by uuid, notes text);
  create function public.accept_my_invite() returns jsonb language sql security definer as $$ select '{}'::jsonb $$;
  create table public.properties(id uuid primary key default gen_random_uuid(), owner_id uuid, name text, host_names text, host_phone text, is_test boolean default false, deleted_at timestamptz, created_at timestamptz default now());
  create table public.checkins(id uuid primary key default gen_random_uuid(), property_id uuid references public.properties(id), is_test boolean default false, deleted_at timestamptz,
    alloggiati_status text default 'pending', filed_at timestamptz, receipt_path text, filing_method text, late_pec_sent_on date,
    constraint checkins_filing_method_check check (filing_method is null or filing_method in ('portal_autofile','portal_host','host_declared','late_questura_pec')));
  grant select, insert, update on public.properties, public.checkins to authenticated, service_role;
  create table public.alloggiati_filing_log(id uuid primary key default gen_random_uuid(), property_id uuid not null, run_at timestamptz default now(), trigger text not null, checkin_ids uuid[] not null, outcome text not null);
  grant select, insert on public.alloggiati_filing_log to service_role;`);
await db.exec(read('supabase/migrations/20261116170000_round67_admin_audit_log.sql'));
await db.exec(read('supabase/migrations/20261115090000_round72_trial_billing.sql'));
await db.exec(read('supabase/migrations/20261119110000_billing_events_login_email.sql'));
await db.exec(read('supabase/migrations/20261124090000_round77_host_contacts.sql'));
await db.exec(read('supabase/migrations/20261125090000_host_contacts_source_ads.sql'));
await db.query(`insert into auth.users(id,email) values ($1,'referrer@example.invalid'),($2,'friend@example.invalid'),($3,'other@example.invalid'),($4,'oldhost@example.invalid')`, [REF, FRIEND, OTHER, OLDHOST]);
// FRIEND's auth row exists (an invited account) but has no host_subscriptions row until it registers.
await db.query(`delete from auth.users where id = $1`, [FRIEND]);
await db.query(`insert into public.host_subscriptions(user_id, status) values ($1,'trialing'),($2,'trialing'),($3,'trialing')`, [REF, OTHER, OLDHOST]);
await db.query(`insert into public.properties(id, owner_id, name, host_phone) values ($1,$2,'Fictional referrer B&B','+39 333 111 2222'),($3,$4,'Fictional old host','347 000 0000')`, [PR, REF, PO, OLDHOST]);

const sql = read(MIG);
await db.exec(sql);
const snap = async () => JSON.stringify((await db.query(`select (select count(*) from public.referral_codes) a, (select count(*) from public.referrals) b,
  (select count(*) from public.referral_rewards) c, (select count(*) from public.host_contacts) d,
  (select pg_get_constraintdef(oid) from pg_constraint where conname='billing_events_action_check') e`)).rows);
const before = await snap(); await db.exec(sql); assert.equal(await snap(), before, 're-running the migration changes nothing');

const claims = (sub, email) => JSON.stringify({ sub, email, role: 'authenticated' });
const as = (role, c, fn) => db.transaction(async tx => { await tx.exec(`set local role ${role}`); if (c) await tx.query(`select set_config('request.jwt.claims',$1,true)`, [c]); return fn(tx); });
const host = (uid, email, q, p = []) => as('authenticated', claims(uid, email), tx => tx.query(q, p));
const svc = (q, p = []) => as('service_role', null, tx => tx.query(q, p));
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

await ok('RLS on all three tables; anon has nothing; signed-in hosts only SELECT codes (own row); service role no DELETE', async () => {
  for (const t of ['referral_codes', 'referrals', 'referral_rewards']) {
    assert.equal((await db.query(`select relrowsecurity r from pg_class where relname=$1`, [t])).rows[0].r, true, t);
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) assert.equal((await db.query(`select has_table_privilege('anon','public.${t}','${p}') a`)).rows[0].a, false, `anon ${p} ${t}`);
    for (const p of ['INSERT', 'UPDATE', 'DELETE']) assert.equal((await db.query(`select has_table_privilege('authenticated','public.${t}','${p}') a`)).rows[0].a, false, `authenticated ${p} ${t}`);
    assert.equal((await db.query(`select has_table_privilege('service_role','public.${t}','DELETE') a`)).rows[0].a, false, `service_role DELETE ${t}`);
  }
  for (const t of ['referrals', 'referral_rewards']) await assert.rejects(host(REF, 'referrer@example.invalid', `select * from public.${t}`), /permission denied/);
  await assert.rejects(as('anon', null, tx => tx.query(`select * from public.referral_codes`)), /permission denied/);
  for (const f of ['referral_request(text,text,text,text)', 'referral_sync()', 'referral_qualify(uuid)', 'referral_reject(uuid,text,text)'])
    for (const r of ['anon', 'authenticated']) assert.equal((await db.query(`select has_function_privilege('${r}','public.${f}','execute') a`)).rows[0].a, false, `${r} ${f}`);
  for (const f of ['referral_my_code()', 'referral_my_summary()', 'referral_banner(text)'])
    assert.equal((await db.query(`select has_function_privilege('anon','public.${f}','execute') a`)).rows[0].a, false, `anon ${f}`);
  await assert.rejects(as('anon', null, tx => tx.query(`select public.referral_my_code()`)), /permission denied/);
});

let CODE;
await ok('own code: created on first call, stable afterwards, unambiguous 8 characters; another host only sees their own', async () => {
  CODE = (await host(REF, 'referrer@example.invalid', `select public.referral_my_code() c`)).rows[0].c;
  assert.match(CODE, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
  assert.equal((await host(REF, 'referrer@example.invalid', `select public.referral_my_code() c`)).rows[0].c, CODE);
  const otherCode = (await host(OTHER, 'other@example.invalid', `select public.referral_my_code() c`)).rows[0].c;
  assert.notEqual(otherCode, CODE);
  const seen = (await host(OTHER, 'other@example.invalid', `select code from public.referral_codes`)).rows.map(r => r.code);
  assert.deepEqual(seen, [otherCode], 'RLS: only the own row');
  await assert.rejects(host(OTHER, 'other@example.invalid', `update public.referral_codes set code = 'ABCDEFGH'`), /permission denied/);
});

const req = (code, name, email, phone) => svc(`select public.referral_request($1,$2,$3,$4) r`, [code, name, email, phone]).then(x => x.rows[0].r);
let REFERRAL;
await ok('request: invalid input/code, self-referral (e-mail or property phone), existing account, existing contact or invite create nothing', async () => {
  const count = async () => (await db.query(`select (select count(*) from public.referrals)::int r, (select count(*) from public.host_contacts)::int c`)).rows[0];
  await db.query(`insert into public.host_contacts(full_name, email, phone, source) values ('Prospect Known','known@example.invalid','+393400000001','event')`);
  const c0 = await count();
  assert.equal((await req(CODE, 'X', 'a@example.invalid', '')).outcome, 'invalid_input');
  assert.equal((await req(CODE, 'Mario Bianchi', 'not-an-email', '')).outcome, 'invalid_input');
  assert.equal((await req('ZZZZZZZZ', 'Mario Bianchi', 'mario@example.invalid', '')).outcome, 'invalid_code');
  assert.equal((await req(CODE, 'Me Again', 'REFERRER@example.invalid', '')).outcome, 'self');
  assert.equal((await req(CODE, 'Me Again', 'second@example.invalid', '333 111 2222')).outcome, 'self', 'referrer property phone');
  assert.equal((await req(CODE, 'Old Host', 'oldhost@example.invalid', '')).outcome, 'existing_account', 'a host account (e-mail)');
  assert.equal((await req(CODE, 'Prospect Known', 'KNOWN@example.invalid', '')).outcome, 'existing_contact', 'a contact before the link (e-mail)');
  assert.equal((await req(CODE, 'Prospect Known', 'another@example.invalid', '340 000 0001')).outcome, 'existing_contact', 'a contact before the link (phone)');
  assert.equal((await req(CODE, 'Old Host', 'new-address@example.invalid', '+39 347 000 0000')).outcome, 'existing_account', 'phone of another host property');
  await db.query(`insert into public.pilot_invites(email,status) values ('invited@example.invalid','invited')`);
  assert.equal((await req(CODE, 'Already Invited', 'invited@example.invalid', '')).outcome, 'existing_contact');
  assert.deepEqual(await count(), c0, 'nothing created');
  await db.query(`update public.referral_codes set disabled_at = now() where code = $1`, [CODE]);
  assert.equal((await req(CODE, 'Mario Bianchi', 'mario@example.invalid', '')).outcome, 'invalid_code', 'disabled code');
  await db.query(`update public.referral_codes set disabled_at = null where code = $1`, [CODE]);
});
await ok('valid request: one contact (source referral, lead, referred_by) + one referral with the first name; double submit idempotent', async () => {
  const r = await req(CODE.toLowerCase(), '  Francesca   Amica ', 'Friend@Example.invalid', '348 123 4567');
  assert.equal(r.outcome, 'created'); REFERRAL = r.referral_id; assert.equal(r.referrer_user_id, REF);
  const c = (await db.query(`select * from public.host_contacts where id = $1`, [r.contact_id])).rows[0];
  assert.deepEqual([c.source, c.lead_stage, c.referred_by_user_id, c.email, c.phone, c.full_name], ['referral', 'lead', REF, 'friend@example.invalid', '+393481234567', 'Francesca Amica']);
  const ref = (await db.query(`select * from public.referrals where id = $1`, [REFERRAL])).rows[0];
  assert.deepEqual([ref.status, ref.first_name, ref.referrer_user_id], ['requested', 'Francesca', REF]);
  assert.equal((await req(CODE, 'Francesca Amica', 'friend@example.invalid', '')).outcome, 'duplicate');
  assert.equal((await req(CODE, 'Francesca A', 'other-mail@example.invalid', '+393481234567')).outcome, 'duplicate', 'same phone');
  assert.equal((await db.query(`select count(*)::int n from public.referrals`)).rows[0].n, 1);
});
await ok('summary: own referrals only, first name + status + dates only (no e-mail, phone or surname)', async () => {
  const s = (await host(REF, 'referrer@example.invalid', `select public.referral_my_summary() s`)).rows[0].s;
  assert.equal(s.code, CODE); assert.equal(s.referrals.length, 1);
  assert.deepEqual(Object.keys(s.referrals[0]).sort(), ['first_name', 'qualified_at', 'requested_at', 'status']);
  assert.doesNotMatch(JSON.stringify(s), /friend@|348|Amica/);
  assert.equal(s.months_banked, 0);
  assert.equal((await host(OTHER, 'other@example.invalid', `select public.referral_my_summary() s`)).rows[0].s.referrals.length, 0);
});
await ok('sync: an invitation moves it to invited; the registered account (host_subscriptions) to registered', async () => {
  await db.query(`insert into public.pilot_invites(email,status) values ('friend@example.invalid','invited')`);
  await svc(`select public.referral_sync()`);
  assert.equal((await db.query(`select status from public.referrals where id=$1`, [REFERRAL])).rows[0].status, 'invited');
  await db.query(`insert into auth.users(id,email) values ($1,'friend@example.invalid')`, [FRIEND]);
  await svc(`select public.referral_sync()`);
  assert.equal((await db.query(`select status from public.referrals where id=$1`, [REFERRAL])).rows[0].status, 'invited', 'an auth row alone (invite sent) is not a registration');
  await db.query(`insert into public.host_subscriptions(user_id,status) values ($1,'trialing')`, [FRIEND]);
  await svc(`select public.referral_sync()`);
  const r = (await db.query(`select status, referred_user_id from public.referrals where id=$1`, [REFERRAL])).rows[0];
  assert.deepEqual([r.status, r.referred_user_id], ['registered', FRIEND]);
});
await ok('filing_method guard: a host can never record a portal filing; the server can', async () => {
  await db.query(`insert into public.properties(id, owner_id, name) values ($1,$2,'Fictional friend B&B')`, [PF, FRIEND]);
  for (const m of ['portal_autofile', 'portal_host']) {
    await assert.rejects(host(FRIEND, 'friend@example.invalid', `insert into public.checkins(property_id, alloggiati_status, filing_method) values ($1,'filed',$2)`, [PF, m]), /recorded by the server only/);
  }
  const id = (await db.query(`insert into public.checkins(property_id) values ($1) returning id`, [PF])).rows[0].id;
  await assert.rejects(host(FRIEND, 'friend@example.invalid', `update public.checkins set alloggiati_status='filed', filing_method='portal_autofile' where id=$1`, [id]), /recorded by the server only/);
  await host(FRIEND, 'friend@example.invalid', `update public.checkins set alloggiati_status='filed', filing_method='host_declared' where id=$1`, [id]);
  await svc(`update public.checkins set filing_method='portal_host' where id=$1`, [id]);
  await host(FRIEND, 'friend@example.invalid', `update public.checkins set receipt_path='x/y.pdf' where id=$1`, [id]); // other columns unaffected
});
const qualify = (u = null) => svc(`select public.referral_qualify($1) q`, [u]).then(x => x.rows[0].q);
await ok('qualification: only a real, live, automatically filed check-in with receipt AND its autofile log row', async () => {
  const add = async (o = {}) => (await db.query(`insert into public.checkins(property_id, is_test, deleted_at, alloggiati_status, filed_at, receipt_path, filing_method)
    values ($1,$2,$3,'filed',$4,$5,$6) returning id`, [o.p || PF, o.test || false, o.deleted || null, o.at || '2026-12-11T03:00:00Z', o.receipt === undefined ? 'r/x.pdf' : o.receipt, 'method' in o ? o.method : 'portal_autofile'])).rows[0].id;
  const log = (id, trig = 'autofile', outcome = 'filed', p = PF) => db.query(`insert into public.alloggiati_filing_log(property_id, trigger, checkin_ids, outcome) values ($1,$2,$3,$4)`, [p, trig, [id], outcome]);
  for (const m of ['portal_host', 'host_declared']) { const id = await add({ method: m }); await log(id, 'host'); }
  { const id = await add({ method: null }); await log(id); }          // old filing: NULL method never counts
  { const id = await add({ test: true }); await log(id); }             // test check-in
  { const id = await add({ deleted: '2026-12-11T05:00:00Z' }); await log(id); }
  { const id = await add({ receipt: null }); await log(id); }          // no Police receipt yet
  { await add(); }                                                     // no autofile log row
  { const id = await add(); await log(id, 'autofile_dry_run'); await log(id, 'autofile', 'evidence_started'); }
  await db.query(`update public.checkins set late_pec_sent_on = null`);
  assert.deepEqual(await qualify(), [], 'none of the above qualifies');
  const good = await add({ at: '2026-12-12T03:00:00Z' }); await log(good);
  const later = await add({ at: '2026-12-13T03:00:00Z' }); await log(later);
  const q = await qualify();
  assert.equal(q.length, 1); assert.equal(q[0].referral_id, REFERRAL); assert.equal(q[0].first_name, 'Francesca');
  const r = (await db.query(`select status, qualifying_checkin_id from public.referrals where id=$1`, [REFERRAL])).rows[0];
  assert.deepEqual([r.status, r.qualifying_checkin_id], ['qualified', good], 'the first qualifying check-in');
  const rw = (await db.query(`select user_id, role, months, status from public.referral_rewards where referral_id=$1 order by role`, [REFERRAL])).rows;
  assert.deepEqual(rw.map(x => [x.user_id, x.role, x.months, x.status]), [[FRIEND, 'referred', 2, 'banked'], [REF, 'referrer', 2, 'banked']]);
  assert.deepEqual(await qualify(), [], 'repeated ticks: nothing new'); assert.deepEqual(await qualify(FRIEND), []);
  assert.equal((await db.query(`select count(*)::int n from public.referral_rewards`)).rows[0].n, 2, 'rewards exactly once');
  const s = (await host(REF, 'referrer@example.invalid', `select public.referral_my_summary() s`)).rows[0].s;
  assert.equal(s.months_banked, 2); assert.equal(s.referrals[0].status, 'qualified');
});
await ok('rewards are append-only: no insert duplicate, no delete/truncate (owner included), only banked → applied|void', async () => {
  const id = (await db.query(`select id from public.referral_rewards where role='referrer'`)).rows[0].id;
  await assert.rejects(svc(`insert into public.referral_rewards(referral_id,user_id,role) values ($1,$2,'referrer')`, [REFERRAL, REF]), /unique|duplicate/);
  await assert.rejects(db.query(`delete from public.referral_rewards where id=$1`, [id]), /append-only/);
  await assert.rejects(db.query(`truncate public.referral_rewards`), /append-only/);
  await assert.rejects(svc(`update public.referral_rewards set months = 12 where id=$1`, [id]), /only status and applied_at/);
  await assert.rejects(svc(`update public.referral_rewards set user_id = $2 where id=$1`, [id, OTHER]), /only status and applied_at/);
  await assert.rejects(svc(`update public.referral_rewards set status='applied' where id=$1`, [id]), /check/, 'applied needs applied_at');
  await svc(`update public.referral_rewards set status='applied', applied_at=now() where id=$1`, [id]);
  await assert.rejects(svc(`update public.referral_rewards set status='void', applied_at=null where id=$1`, [id]), /not allowed/);
  await assert.rejects(svc(`update public.referral_rewards set status='banked', applied_at=null where id=$1`, [id]), /not allowed/);
});
await ok('reject: reason required; banked rewards voided, applied kept; never qualifies again', async () => {
  await assert.rejects(svc(`select public.referral_reject($1,'  ','admin@example.invalid')`, [REFERRAL]), /reason required/);
  const r = (await svc(`select public.referral_reject($1,'Stessa struttura del segnalatore','admin@example.invalid') r`, [REFERRAL])).rows[0].r;
  assert.deepEqual([r.voided, r.applied_kept, r.previous_status], [1, 1, 'qualified']);
  assert.deepEqual((await db.query(`select role, status from public.referral_rewards order by role`)).rows.map(x => x.role + ':' + x.status), ['referred:void', 'referrer:applied']);
  assert.equal((await svc(`select public.referral_reject($1,'again','admin@example.invalid') r`, [REFERRAL])).rows[0].r.already, true);
  assert.deepEqual(await qualify(), []);
});
await ok('banner: dismiss/shown on the own row; «new autofiled check-in since dismissal» flag', async () => {
  await db.query(`update public.checkins set filed_at = filed_at - interval '60 days' where filed_at is not null`);
  await host(FRIEND, 'friend@example.invalid', `select public.referral_banner('dismiss')`);
  let s = (await host(FRIEND, 'friend@example.invalid', `select public.referral_my_summary() s`)).rows[0].s;
  assert.ok(s.banner.dismissed_at); assert.equal(s.banner.autofiled_since_dismissal, false);
  await db.query(`insert into public.checkins(property_id, alloggiati_status, filed_at, filing_method) values ($1,'filed', now() + interval '1 minute','portal_autofile')`, [PF]);
  s = (await host(FRIEND, 'friend@example.invalid', `select public.referral_my_summary() s`)).rows[0].s;
  assert.equal(s.banner.autofiled_since_dismissal, true);
  await host(FRIEND, 'friend@example.invalid', `select public.referral_banner('shown')`);
  await assert.rejects(host(FRIEND, 'friend@example.invalid', `select public.referral_banner('reset')`), /invalid action/);
  assert.equal((await db.query(`select count(*)::int n from public.referral_codes where banner_last_shown_at is not null`)).rows[0].n, 1, 'only the caller row');
});
await ok('billing_events accepts referral_reward_applied (and keeps the earlier names); admin log accepts referrals_list/reject', async () => {
  for (const a of ['referral_reward_applied', 'trial_started', 'login_email_changed']) await db.query(`insert into public.billing_events(user_id, actor, action) values ($1,'system',$2)`, [REF, a]);
  await assert.rejects(db.query(`insert into public.billing_events(user_id, actor, action) values ($1,'system','referral_bonus')`, [REF]), /check/);
  const cols = (await db.query(`select column_name from information_schema.columns where table_name='admin_access_events'`)).rows.map(r => r.column_name);
  const insAudit = a => db.query(`insert into public.admin_access_events(${cols.includes('actor_email') ? 'actor_email, ' : ''}action) values (${cols.includes('actor_email') ? "'admin@example.invalid', " : ''}$1)`, [a]);
  for (const a of ['referrals_list', 'referrals_reject', 'turismatica_reminder_test', 'contacts_list']) await insAudit(a);
  await assert.rejects(insAudit('referrals_delete'), /check|violates/);
});
console.log(`PASS round84 referrals (database): ${passes} checks — RLS/grants per role, stable codes, no enumeration-relevant writes, first-name-only summary, autofile-only idempotent qualification, append-only rewards, reject, banner, action lists`);
