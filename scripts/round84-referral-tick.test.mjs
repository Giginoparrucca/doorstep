// Round 84 Phase 4 — api/_referral-tick.js with the REAL qualify/apply functions in
// PGlite: a qualifying automatic filing → one alert to Daniele and one e-mail to the
// referrer (host language), exactly once across repeated ticks; before the launch
// the wording is «mesi gratuiti accumulati» (never «prova», prices or countdowns)
// and nothing is applied; after it the months are applied and the e-mail says so.
// Wiring: in the ten-minute Alloggiati tick, after the receipt collector, and it
// never calls the Police portal. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadPGlite, referralDb } from './_round84-db-fixture.mjs';
const { runReferralTick, referrerEmail } = await import('../api/_referral-tick.js');
const PGlite = await loadPGlite();
if (!PGlite) { console.log('SKIP round84 referral tick: @electric-sql/pglite not installed'); process.exit(0); }
const db = await referralDb(PGlite);
const U = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const REF = U(1), F1 = U(2), F2 = U(3), P1 = U(101), P2 = U(102), PR = U(100);
for (const [id, e] of [[REF, 'rita'], [F1, 'francesca'], [F2, 'john']]) await db.query(`insert into auth.users(id,email) values ($1,$2)`, [id, e + '@example.invalid']);
await db.exec(`insert into public.host_subscriptions(user_id,status,trial_ends_at) values ('${REF}','trialing', now() + interval '20 days'),('${F1}','trialing', now() + interval '20 days'),('${F2}','trialing', now() + interval '20 days')`);
await db.query(`alter table public.properties add column if not exists host_language text`);
await db.query(`insert into public.properties(id, owner_id, name, host_language) values ($1,$2,'Rita B&B','it'),($3,$4,'Fra B&B','it'),($5,$6,'John B&B','en')`, [PR, REF, P1, F1, P2, F2]);
await db.query(`insert into public.host_contacts(user_id, full_name, email) values ($1,'Rita Referrer','rita@example.invalid')`, [REF]);
const svc = (q, p = []) => db.transaction(async tx => { await tx.exec('set local role service_role'); return tx.query(q, p); });
const CODE = (await db.transaction(async tx => { await tx.exec(`set local role authenticated`);
  await tx.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: REF, role: 'authenticated' })]); return tx.query(`select public.referral_my_code() c`); })).rows[0].c;
for (const [name, email] of [['Francesca Amica', 'francesca@example.invalid'], ['John Friend', 'john@example.invalid']]) {
  // A request made BEFORE the account existed (the request refuses existing accounts): create, then link.
  await db.query(`update auth.users set email = 'pending-' || email where email = $1`, [email]);
  assert.equal((await svc(`select public.referral_request($1,$2,$3,null) r`, [CODE, name, email])).rows[0].r.outcome, 'created');
  await db.query(`update auth.users set email = $1 where email = 'pending-' || $1`, [email]);
}
const autofiled = async (p, at) => { const id = (await db.query(`insert into public.checkins(property_id, alloggiati_status, filed_at, receipt_path, filing_method) values ($1,'filed',$2,'r/x.pdf','portal_autofile') returning id`, [p, at])).rows[0].id;
  await db.query(`insert into public.alloggiati_filing_log(property_id, trigger, checkin_ids, outcome) values ($1,'autofile',$2,'filed')`, [p, [id]]); };
const mails = [], logs = [];
const fetchImpl = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.pathname.startsWith('/rest/v1/rpc/')) {
    const fn = u.pathname.split('/').pop(), args = JSON.parse(init.body); const names = Object.keys(args);
    const call = `public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')})`;
    // Round 88: the claim returns a set of rows (PostgREST answers an array).
    if (fn === 'referral_notifications_claim') return Response.json((await svc(`select * from ${call}`, names.map(n => args[n]))).rows);
    const r = await svc(`select ${call} r`, names.map(n => args[n]));
    return Response.json(r.rows[0].r);
  }
  if (u.pathname === '/rest/v1/host_contacts') { const [col, v] = u.searchParams.has('id') ? ['id', u.searchParams.get('id')] : ['user_id', u.searchParams.get('user_id')]; return Response.json((await db.query(`select full_name, email from public.host_contacts where ${col} = $1`, [v.slice(3)])).rows); }
  if (u.pathname === '/rest/v1/referrals') return Response.json((await db.query(`select referrer_user_id, referred_user_id, first_name, contact_id from public.referrals where id = $1`, [u.searchParams.get('id').slice(3)])).rows);
  if (u.pathname === '/rest/v1/properties') { const uid = u.searchParams.get('owner_id').slice(3); return Response.json((await db.query(`select host_language from public.properties where owner_id = $1`, [uid])).rows); }
  throw new Error('unexpected ' + u);
};
const deps = { fetchImpl, serviceKey: 'fictional', alertEmail: 'alerts@example.invalid', appBaseUrl: 'https://app.example.invalid',
  send: async (to, subject, html) => { mails.push({ to, subject, html }); return { ok: true }; },
  ownerEmail: async uid => (await db.query(`select email from auth.users where id=$1`, [uid])).rows[0].email };
const origLog = console.log; const tick = async () => { console.log = (...a) => logs.push(a.join(' ')); try { return await runReferralTick(deps); } finally { console.log = origLog; } };
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

await ok('nothing qualifies yet (accounts linked, no automatic filing): no e-mail', async () => {
  const c = await tick(); assert.equal(c.qualified, 0); assert.equal(mails.length, 0); assert.equal(c.prelaunch, true);
  assert.equal((await db.query(`select count(*)::int n from public.referrals where status='registered'`)).rows[0].n, 2);
});
await ok('before the launch: alert + referrer e-mail once, «mesi gratuiti accumulati», nothing applied; repeated ticks send nothing', async () => {
  await autofiled(P1, '2026-12-11T03:00:00Z');
  const c = await tick();
  assert.deepEqual([c.qualified, c.alerts_sent, c.referrer_mails_sent, c.applied, c.prelaunch], [1, 1, 1, 0, true]);
  const alert = mails.find(m => m.to === 'alerts@example.invalid');
  assert.equal(alert.subject, 'Referral qualificato: Rita Referrer +2 mesi, Francesca Amica +2 mesi');
  const toRef = mails.find(m => m.to === 'rita@example.invalid');
  assert.equal(toRef.subject, 'Hai guadagnato 2 mesi gratuiti su WelcomeBnB');
  assert.match(toRef.html, /Francesca/); assert.match(toRef.html, /mesi gratuiti accumulati/);
  assert.doesNotMatch(toRef.html + alert.html, /prova|trial|€|giorni rimasti|scade/i);
  assert.doesNotMatch(toRef.html, /Amica|francesca@/, 'first name only to the referrer');
  for (let i = 0; i < 3; i++) assert.equal((await tick()).qualified, 0);
  assert.equal(mails.length, 2, 'exactly one alert and one referrer e-mail');
  assert.equal((await db.query(`select count(*)::int n from public.referral_rewards where status='banked'`)).rows[0].n, 2);
});
await ok('after the launch: banked months applied in the same tick; the e-mail says «aggiunti»; EN host gets English', async () => {
  await db.exec(`update public.billing_settings set launch_at = now() - interval '1 day'`);
  await db.query(`update public.properties set host_language='en' where id=$1`, [PR]);
  await autofiled(P2, '2026-12-12T03:00:00Z');
  const c = await tick();
  assert.equal(c.qualified, 1); assert.equal(c.prelaunch, false); assert.equal(c.applied, 4, 'two earlier banked + two new');
  const en = mails.filter(m => m.to === 'rita@example.invalid').at(-1); assert.equal(en.subject, 'You earned 2 free months on WelcomeBnB'); assert.match(en.html, /added to your subscription/); assert.match(en.html, /John/);
  assert.equal((await db.query(`select count(*)::int n from public.billing_events where action='referral_reward_applied'`)).rows[0].n, 4);
  assert.equal((await tick()).applied, 0);
});
await ok('logs carry counts only; wording helper never says «prova»', async () => {
  assert.ok(logs.every(l => l.startsWith('[referral-tick] {')));
  assert.doesNotMatch(logs.join('\n'), /@|Rita|Francesca|John|Amica/);
  for (const lang of ['it', 'en']) for (const launched of [false, true]) assert.doesNotMatch(referrerEmail(lang, { friend: 'A', launched, consoleUrl: 'x' }).html, /prova|trial/i);
});
await ok('wiring: the ten-minute tick runs it after collectReceipts and the referral module never calls the portal', async () => {
  const api = fs.readFileSync(new URL('../api/alloggiati.js', import.meta.url), 'utf8');
  const t = api.slice(api.indexOf('async function runAutofileTick('), api.indexOf('async function nudgePatch('));
  assert.ok(t.indexOf('await collectReceipts(') >= 0 && t.indexOf('await collectReceipts(') < t.indexOf('await runReferralTick()'));
  const mod = fs.readFileSync(new URL('../api/_referral-tick.js', import.meta.url), 'utf8');
  assert.doesNotMatch(mod, /soap|alloggiatiweb|generateToken|\.asmx/i);
});
await ok('«Lancia»: the preview shows each host\'s banked referral months (and the UI line); a real launch applies them at once, a dry run never', async () => {
  const { handleBillingAction } = await import('../api/_admin-billing.js');
  const calls = [];
  const deps = { get: async p => p.startsWith('billing_settings') ? [{ launch_at: null }] : p.startsWith('referral_rewards?status=eq.banked') ? [{ user_id: 'a', months: 2 }, { user_id: 'a', months: 2 }, { user_id: 'b', months: 2 }] : [],
    rpc: async (fn, args) => { calls.push(fn); return fn === 'billing_launch_candidates' ? [{ user_id: 'a' }, { user_id: 'c' }] : fn === 'billing_launch' ? { launch_at: '2027-01-10T09:00:00Z', created: 0 } : { applied: 3 }; } };
  const pv = await handleBillingAction('billing_launch_preview', {}, { actor: 'admin@example.invalid', deps });
  assert.deepEqual(pv.body.hosts.map(h => [h.user_id, h.referral_months_banked]), [['a', 4], ['c', 0]]);
  const dry = await handleBillingAction('billing_launch', { hosts: [], dry: true }, { actor: 'admin@example.invalid', deps });
  assert.equal(dry.body.referral_rewards, undefined); assert.ok(!calls.includes('referral_apply_rewards'), 'dry run applies nothing');
  const real = await handleBillingAction('billing_launch', { hosts: [], dry: false }, { actor: 'admin@example.invalid', deps });
  assert.deepEqual(real.body.referral_rewards, { applied: 3 }); assert.equal(calls.at(-1), 'referral_apply_rewards');
  const ui = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
  assert.match(ui, /data-launch-referral[^`]*mesi referral, aggiunti al lancio/);
});
console.log(`PASS round84 referral tick: ${passes} checks — qualification e-mails once, prelaunch banked wording, post-launch applied, host language, counts-only logs, wired after the receipt collector, «Lancia» preview + apply at launch`);
