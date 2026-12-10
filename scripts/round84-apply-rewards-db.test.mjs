// Round 84 Phase 4 — public.referral_apply_rewards on the REAL migration in PGlite
// (with the real Round 72 billing tables): before the launch every reward stays
// banked; after it, calendar months are added to the last free day (trial or paid),
// month-end and daylight-saving dates exact (Europe/Rome), a lapsed trial counts
// from yesterday, free-for-life / cancelled / admin keep it banked, each
// application writes one billing_events row and runs once. Fictional data only.
import assert from 'node:assert/strict';
import { loadPGlite, referralDb } from './_round84-db-fixture.mjs';
const PGlite = await loadPGlite();
if (!PGlite) { console.log('SKIP round84 apply rewards: @electric-sql/pglite not installed'); process.exit(0); }
const db = await referralDb(PGlite);
const U = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const REFERRER = U(1), TRIAL = U(2), PAID = U(3), FREE = U(4), LAPSED = U(5), ADMIN = U(6), DST = U(7), CANCEL = U(8);
for (const [id, email] of [[REFERRER, 'r'], [TRIAL, 't'], [PAID, 'p'], [FREE, 'f'], [LAPSED, 'l'], [ADMIN, 'admin'], [DST, 'd'], [CANCEL, 'c']]) await db.query(`insert into auth.users(id,email) values ($1,$2)`, [id, email + '@example.invalid']);
await db.query(`insert into public.admin_users(email) values ('admin@example.invalid')`);
const day = d => `(timestamp '${d} 00:00' at time zone 'Europe/Rome')`; // Rome midnight starting day d
await db.exec(`insert into public.host_subscriptions(user_id, status, trial_ends_at, paid_until, free_forever_reason) values
  ('${REFERRER}','trialing', ${day('2027-02-01')}, null, null),   -- last free day 31 Jan 2027
  ('${TRIAL}','trialing', ${day('2027-08-01')}, null, null),      -- last free day 31 Jul 2027
  ('${PAID}','active', null, ${day('2027-12-01')}, null),         -- paid until 30 Nov 2027
  ('${FREE}','free_forever', null, null, 'pilot'),
  ('${LAPSED}','trialing', ${day('2026-11-01')}, null, null),     -- ended long before the launch
  ('${ADMIN}','trialing', ${day('2027-01-01')}, null, null),
  ('${DST}','trialing', ${day('2027-01-31')}, null, null),        -- last free day 30 Jan → 30 Mar (summer time from 28 Mar)
  ('${CANCEL}','canceled', ${day('2027-01-01')}, null, null)`);
let n = 0;
async function qualified(referrer, referred) {
  n++;
  const ref = (await db.query(`insert into public.referrals(referrer_user_id, referred_user_id, first_name, status, qualified_at, qualifying_checkin_id) values ($1,$2,'Amico',$3, now(), gen_random_uuid()) returning id`, [referrer, referred, 'qualified'])).rows[0].id;
  await db.query(`insert into public.referral_rewards(referral_id, user_id, role) values ($1,$2,'referrer'),($1,$3,'referred')`, [ref, referrer, referred]);
  return ref;
}
for (const u of [TRIAL, PAID, FREE, LAPSED, ADMIN, DST, CANCEL]) await qualified(REFERRER, u);
const apply = async at => (await db.transaction(async tx => { await tx.exec('set local role service_role'); return tx.query(`select public.referral_apply_rewards($1, 'system') r`, [at]); })).rows[0].r;
const sub = async u => (await db.query(`select to_char(trial_ends_at at time zone 'Europe/Rome','YYYY-MM-DD HH24:MI') t, to_char(paid_until at time zone 'Europe/Rome','YYYY-MM-DD HH24:MI') p from public.host_subscriptions where user_id=$1`, [u])).rows[0];
let passes = 0; const ok = async (name, f) => { await f(); passes++; console.log('  ✓ ' + name); };

await ok('before the launch: nothing applied, every reward banked, no billing event', async () => {
  const r = await apply('2026-12-20T10:00:00Z');
  assert.equal(r.prelaunch, true); assert.equal(r.applied, 0); assert.equal(r.kept_banked, 14);
  await db.exec(`update public.billing_settings set launch_at = '2027-01-10T09:00:00Z'`);
  assert.equal((await apply('2027-01-09T10:00:00Z')).prelaunch, true, 'launch time in the future is still prelaunch');
  assert.equal((await db.query(`select count(*)::int n from public.billing_events where action='referral_reward_applied'`)).rows[0].n, 0);
});
await ok('after the launch: calendar months on the last free day (trial, paid, month-end, DST), lapsed from yesterday', async () => {
  const r = await apply('2027-01-15T10:00:00Z');
  assert.equal(r.prelaunch, false);
  // TRIAL: 31 Jul 2027 + 2 months = 30 Sep 2027 (month-end) → ends at Rome midnight 1 Oct.
  assert.equal((await sub(TRIAL)).t, '2027-10-01 00:00');
  // PAID: 30 Nov 2027 + 2 months = 30 Jan 2028 → paid_until 31 Jan 2028; trial untouched.
  assert.deepEqual(await sub(PAID), { t: null, p: '2028-01-31 00:00' });
  // DST: 30 Jan (winter time) + 2 months = 30 Mar (summer time from 28 Mar) → ends exactly at Rome midnight 31 Mar.
  assert.equal((await sub(DST)).t, '2027-03-31 00:00');
  assert.equal((await db.query(`select to_char(trial_ends_at at time zone 'UTC','YYYY-MM-DD HH24:MI') u from public.host_subscriptions where user_id=$1`, [DST])).rows[0].u, '2027-03-30 22:00', 'UTC+2 after the change');
  // LAPSED: base is yesterday (14 Jan 2027) → 14 Mar → ends 15 Mar.
  assert.equal((await sub(LAPSED)).t, '2027-03-15 00:00');
  // REFERRER: all 7 referrer rewards apply (the referred host's own status does not matter), 2 months each,
  // one after another from 31 Jan 2027: 31 Mar, 31 May, 31 Jul, 30 Sep, 30 Nov, 30 Jan, 30 Mar 2028 → ends 31 Mar 2028.
  assert.equal((await sub(REFERRER)).t, '2028-03-31 00:00');
});
await ok('free-for-life, cancelled and admin accounts keep their months banked; nothing changed on them', async () => {
  for (const u of [FREE, ADMIN, CANCEL]) assert.equal((await db.query(`select status from public.referral_rewards where user_id=$1`, [u])).rows[0].status, 'banked', u);
  assert.equal((await sub(ADMIN)).t, '2027-01-01 00:00'); assert.equal((await sub(CANCEL)).t, '2027-01-01 00:00');
});
await ok('each application: one billing_events row (old/new value, months) and the reward applied once; a second run does nothing', async () => {
  const ev = (await db.query(`select user_id, old_value, new_value from public.billing_events where action='referral_reward_applied' order by created_at`)).rows;
  assert.equal(ev.length, 11, '7 referrer + 4 referred (trial, paid, lapsed, dst)');
  const paid = ev.find(e => e.user_id === PAID); assert.equal(paid.new_value.months, 2); assert.equal(paid.new_value.last_free_day, '2028-01-30'); assert.ok('paid_until' in paid.old_value);
  const before = await db.query(`select count(*)::int n from public.billing_events`);
  const again = await apply('2027-01-15T10:20:00Z');
  assert.equal(again.applied, 0); assert.equal((await db.query(`select count(*)::int n from public.billing_events`)).rows[0].n, before.rows[0].n);
  assert.equal((await db.query(`select count(*)::int n from public.referral_rewards where status='applied' and applied_at is not null`)).rows[0].n, 11);
});
await ok('a rejected referral\'s rewards are never applied; signed-in hosts cannot run it', async () => {
  await db.query(`insert into public.host_subscriptions(user_id, status, trial_ends_at) values ($1,'trialing',now() + interval '30 days')`, [U(9)]);
  const ref = await qualified(TRIAL, U(9));
  await db.transaction(async tx => { await tx.exec('set local role service_role'); await tx.query(`select public.referral_reject($1,'Prova di rifiuto','admin@example.invalid')`, [ref]); });
  assert.equal((await apply('2027-01-16T10:00:00Z')).applied, 0);
  await assert.rejects(db.transaction(async tx => { await tx.exec('set local role authenticated'); return tx.query(`select public.referral_apply_rewards(now(),'x')`); }), /permission denied/);
});
console.log(`PASS round84 apply rewards (database): ${passes} checks — banked before launch; calendar months on trial/paid last free day incl. month-end and DST; lapsed from yesterday; free/cancelled/admin kept; one billing event each; once only; rejected never applied`);
