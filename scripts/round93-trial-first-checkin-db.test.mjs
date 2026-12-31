// Round 93 Phase 1 — the free trial starts from the first guest check-in.
// The real billing migrations (Round 72, 17 Nov 2026 registration rule, Round
// 84 referrals, Round 88) in PGlite via the shared fixture, then the Round 93
// migration twice. Fictional users and data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadPGlite, referralDb } from './_round84-db-fixture.mjs';
const PGlite = await loadPGlite();
if (!PGlite) { console.log('SKIP round93 trial: @electric-sql/pglite not installed'); process.exit(0); }
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const M17 = read('supabase/migrations/20261117090000_trial_from_registration.sql');
const M93 = read('supabase/migrations/20261231120000_round93_trial_from_first_checkin.sql');
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };
const db = await referralDb(PGlite);
await db.exec(M17);
await db.exec(`alter table public.checkins add column if not exists submitted_at timestamptz, add column if not exists created_at timestamptz default now();`);
const U = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const P = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const day = async d => (await db.query(`select public.billing_day_start($1::date) t`, [d])).rows[0].t.toISOString();
async function host(n, { status = 'trialing', start = '2026-11-20T09:00:00Z', end = '2026-12-20T23:00:00Z', checkins = [], test = [], manual = null } = {}) {
  await db.query(`insert into auth.users(id, email, created_at, email_confirmed_at) values ($1, $2, '2026-11-20', '2026-11-20')`, [U(n), `fictional${n}@example.invalid`]);
  await db.query(`insert into public.properties(id, owner_id, name) values ($1, $2, 'Fictional ' || $3)`, [P(n), U(n), String(n)]);
  if (status) await db.query(`insert into public.host_subscriptions(user_id, trial_started_at, trial_ends_at, status, free_forever_reason) values ($1, $2, $3, $4, $5)`, [U(n), status === 'free_forever' ? null : start, status === 'free_forever' ? null : end, status, status === 'free_forever' ? 'fictional pilot' : null]);
  if (manual) await db.query(`insert into public.billing_events(user_id, actor, action, new_value, reason) values ($1, 'admin@example.invalid', 'trial_extended', '{}', 'by hand')`, [U(n)]);
  for (const t of checkins) await db.query(`insert into public.checkins(property_id, submitted_at) values ($1, $2)`, [P(n), t]);
  for (const t of test) await db.query(`insert into public.checkins(property_id, submitted_at, is_test) values ($1, $2, true)`, [P(n), t]);
}
const sub = async n => (await db.query(`select trial_started_at s, trial_ends_at e, status from public.host_subscriptions where user_id = $1`, [U(n)])).rows[0];
const iso = v => v ? new Date(v).toISOString() : null;
// Before Round 93 (trigger not installed yet), the existing hosts:
await host(1, { checkins: ['2026-12-10T15:00:00Z', '2026-12-12T15:00:00Z'] });           // check-ins, never edited
await host(2, {});                                                                       // no check-in
await host(3, { end: '2027-03-01T23:00:00Z', manual: true, checkins: ['2026-12-15T10:00:00Z'] }); // hand-extended past the new end
await host(4, { end: '2026-12-21T23:00:00Z', manual: true, checkins: ['2026-12-15T10:00:00Z'] }); // hand-set earlier than the new end
await host(5, { status: 'free_forever', checkins: ['2026-12-01T10:00:00Z'] });           // free for life
await host(6, { test: ['2026-12-05T10:00:00Z'] });                                       // only test check-ins
await host(7, { end: '2027-03-01T23:00:00Z', manual: true });                            // hand-extended, no check-in
await db.exec(M93); await db.exec(M93);

await ok('recalculation: start = first real check-in, end = Rome-day rule (30 days); later hand-set date kept; earlier one replaced', async () => {
  assert.deepEqual([iso((await sub(1)).s), iso((await sub(1)).e)], ['2026-12-10T15:00:00.000Z', await day('2027-01-09')]);
  assert.equal(iso((await sub(3)).e), '2027-03-01T23:00:00.000Z', 'hand-extended date is later: kept');
  assert.equal(iso((await sub(3)).s), '2026-12-15T10:00:00.000Z');
  assert.equal(iso((await sub(4)).e), await day('2027-01-14'), 'hand-set date is earlier: the new rule wins');
});
await ok('no real check-in → not started (both dates empty), hand-extended or not; test check-ins never count; free for life untouched', async () => {
  for (const n of [2, 6, 7]) { const r = await sub(n); assert.deepEqual([r.s, r.e, r.status], [null, null, 'trialing'], 'host ' + n); }
  const f = await sub(5); assert.deepEqual([f.s, f.e, f.status], [null, null, 'free_forever']);
});
await ok('one trial_recalculated event per changed host, with old and new values; the second run adds none', async () => {
  const ev = (await db.query(`select user_id, old_value, new_value, reason from public.billing_events where action = 'trial_recalculated' order by user_id`)).rows;
  assert.deepEqual(ev.map(e => e.user_id), [U(1), U(2), U(3), U(4), U(6), U(7)]);
  const e3 = ev.find(e => e.user_id === U(3)); assert.equal(e3.new_value.kept_later_admin_date, true); assert.equal(e3.old_value.trial_started_at.slice(0, 10), '2026-11-20');
  assert.match(ev.find(e => e.user_id === U(2)).reason, /not started until the first guest check-in/);
});
await ok('the first real check-in starts a not-started trial once; later and test check-ins change nothing', async () => {
  await db.query(`insert into public.checkins(property_id, submitted_at, is_test) values ($1, '2026-12-31T08:00:00Z', true)`, [P(6)]);
  assert.equal((await sub(6)).s, null, 'test check-in ignored');
  await db.query(`insert into public.checkins(property_id, submitted_at) values ($1, '2026-12-31T08:00:00Z')`, [P(2)]);
  assert.deepEqual([iso((await sub(2)).s), iso((await sub(2)).e)], ['2026-12-31T08:00:00.000Z', await day('2027-01-30')]);
  await db.query(`insert into public.checkins(property_id, submitted_at) values ($1, '2027-01-05T08:00:00Z')`, [P(2)]);
  assert.equal(iso((await sub(2)).s), '2026-12-31T08:00:00.000Z', 'unchanged by a later check-in');
  const started = (await db.query(`select count(*)::int n from public.billing_events where user_id = $1 and action = 'trial_started' and reason = 'first check-in'`, [U(2)])).rows[0].n;
  assert.equal(started, 1);
  await db.query(`insert into public.checkins(property_id, submitted_at) values ($1, '2027-01-05T08:00:00Z')`, [P(1)]);
  assert.equal(iso((await sub(1)).s), '2026-12-10T15:00:00.000Z', 'an already started trial never moves');
});
await ok('a host without a row: host_access_state creates «not started», or from the first check-in when there is one', async () => {
  await host(8, { status: null });
  await db.query(`select public.host_access_state($1)`, [U(8)]).catch(async () => {
    await db.exec(`set request.jwt.claims = '{"role":"service_role"}'`); await db.query(`select public.host_access_state($1)`, [U(8)]);
  });
  assert.deepEqual([(await sub(8)).s, (await sub(8)).e, (await sub(8)).status], [null, null, 'trialing']);
  await host(9, { status: null, checkins: [] });
  await db.query(`alter table public.checkins disable trigger checkins_start_trial`);
  await db.query(`insert into public.checkins(property_id, submitted_at) values ($1, '2026-12-20T10:00:00Z')`, [P(9)]);
  await db.query(`alter table public.checkins enable trigger checkins_start_trial`);
  await db.query(`select public.host_access_state($1)`, [U(9)]);
  assert.equal(iso((await sub(9)).s), '2026-12-20T10:00:00.000Z');
});
await ok('state: prelaunch carries the trial for the console line; after the launch a not-started trial has full access (never grace)', async () => {
  const pre = (await db.query(`select public.billing_access_state($1, '2027-01-02T12:00:00Z') s`, [U(1)])).rows[0].s;
  assert.equal(pre.state, 'prelaunch'); assert.equal(pre.trial.pending, false); assert.equal(pre.trial.days_left, 7); // 2–8 January inclusive assert.equal(pre.trial.last_free_day, '2027-01-08');
  const pend = (await db.query(`select public.billing_access_state($1, '2027-01-02T12:00:00Z') s`, [U(7)])).rows[0].s;
  assert.equal(pend.state, 'prelaunch'); assert.equal(pend.trial.pending, true); assert.equal(pend.trial.days_left, null);
  assert.equal((await db.query(`select public.billing_access_state($1, now()) s`, [U(5)])).rows[0].s.trial, null, 'free for life: no trial line');
  await db.query(`update public.billing_settings set launch_at = '2027-01-01T00:00:00Z' where id = 1`);
  const after = (await db.query(`select public.billing_access_state($1, '2027-06-01T12:00:00Z') s`, [U(7)])).rows[0].s;
  assert.equal(after.state, 'trial_pending'); assert.equal(after.trial.pending, true);
  assert.equal((await db.query(`select public.billing_access_state($1, '2027-01-02T12:00:00Z') s`, [U(1)])).rows[0].s.state, 'trial');
  assert.equal((await db.query(`select public.billing_access_state($1, '2027-01-12T12:00:00Z') s`, [U(1)])).rows[0].s.state, 'grace', 'a started trial still ends as before');
  await db.query(`update public.billing_settings set launch_at = null where id = 1`);
});
await ok('referral rewards stay banked while the trial has not started; once started they are applied', async () => {
  await db.exec(`insert into public.referrals(id, referrer_user_id, referred_user_id, status, qualifying_checkin_id, qualified_at) values ('20000000-0000-4000-8000-000000000001', '${U(1)}', '${U(7)}', 'qualified', gen_random_uuid(), now());
    insert into public.referral_rewards(referral_id, user_id, role, months) values ('20000000-0000-4000-8000-000000000001', '${U(7)}', 'referred', 2);`);
  await db.query(`update public.billing_settings set launch_at = '2027-01-01T00:00:00Z' where id = 1`);
  await db.query(`select public.referral_apply_rewards('2027-01-02T12:00:00Z', 'system')`);
  assert.equal((await db.query(`select status from public.referral_rewards where user_id = $1`, [U(7)])).rows[0].status, 'banked');
  assert.equal((await sub(7)).e, null, 'a reward never starts a trial on its own');
  await db.query(`insert into public.checkins(property_id, submitted_at) values ($1, '2027-01-03T08:00:00Z')`, [P(7)]);
  await db.query(`select public.referral_apply_rewards('2027-01-04T12:00:00Z', 'system')`);
  assert.equal((await db.query(`select status from public.referral_rewards where user_id = $1`, [U(7)])).rows[0].status, 'applied');
  assert.equal(iso((await sub(7)).e), await day('2027-04-02'), 'first check-in + 30 days, then + 2 months');
  await db.query(`update public.billing_settings set launch_at = null where id = 1`);
});
await ok('permissions: the new helper and trigger function are not callable by clients', async () => {
  const f = (await db.query(`select proname, has_function_privilege('authenticated', oid, 'execute') a, has_function_privilege('anon', oid, 'execute') n from pg_proc where proname in ('billing_first_checkin_at','billing_checkin_start_trial') order by 1`)).rows;
  assert.deepEqual(f.map(r => [r.proname, r.a, r.n]), [['billing_checkin_start_trial', false, false], ['billing_first_checkin_at', false, false]]);
});
console.log(`PASS round93 trial from first check-in (database): ${passes} checks — recalculation (later hand-set date kept), not started without a real check-in, trigger starts it once, prelaunch trial info, trial_pending never falls into grace, referral rewards banked until the trial starts, permissions`);
