// Round 88 (audit WBNB-Y010) — referral e-mails retried until they arrive.
// The REAL Round 84 + Round 88 migrations in PGlite (shared fixture) and the real
// api/_referral-tick.js with a controllable clock and mail service. Checks: the
// two e-mails are queued in the qualification's own transaction, exactly once;
// service role only; a failure is retried on the agreed schedule with the same
// idempotency key and never sent twice; «failed» after the 6th try; no address →
// «no_address» without trying; rejecting cancels unsent e-mails; «Riprova» only
// for failed / no address; two ticks never take the same e-mail; logs and rows
// carry no address. Fictional data only.
import assert from 'node:assert/strict';
import { loadPGlite, referralDb } from './_round84-db-fixture.mjs';
const { runReferralTick, mailErrorCode } = await import('../api/_referral-tick.js');
const PGlite = await loadPGlite();
if (!PGlite) { console.log('SKIP round88 referral notifications: @electric-sql/pglite not installed'); process.exit(0); }
const U = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

// One world: referrer Rita with friends; a friend's autofiled check-in qualifies.
async function world() {
  const db = await referralDb(PGlite);
  const REF = U(1);
  await db.query(`insert into auth.users(id,email) values ($1,'rita@example.invalid')`, [REF]);
  await db.query(`insert into public.host_subscriptions(user_id,status,trial_ends_at) values ($1,'trialing', now() + interval '20 days')`, [REF]);
  await db.query(`alter table public.properties add column if not exists host_language text`);
  await db.query(`insert into public.properties(id, owner_id, name, host_language) values ($1,$2,'Rita B&B','it')`, [U(100), REF]);
  await db.query(`insert into public.host_contacts(user_id, full_name, email) values ($1,'Rita Referrer','rita@example.invalid')`, [REF]);
  const svc = (q, p = []) => db.transaction(async tx => { await tx.exec('set local role service_role'); return tx.query(q, p); });
  const code = (await db.transaction(async tx => { await tx.exec('set local role authenticated');
    await tx.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: REF, role: 'authenticated' })]); return tx.query(`select public.referral_my_code() c`); })).rows[0].c;
  let n = 1;
  const friend = async name => {
    const id = U(10 + n), p = U(200 + n), email = `friend${n}@example.invalid`; n++;
    assert.equal((await svc(`select public.referral_request($1,$2,$3,null) r`, [code, name, email])).rows[0].r.outcome, 'created');
    await db.query(`insert into auth.users(id,email) values ($1,$2)`, [id, email]);
    await db.query(`insert into public.host_subscriptions(user_id,status,trial_ends_at) values ($1,'trialing', now() + interval '20 days')`, [id]);
    await db.query(`insert into public.properties(id, owner_id, name, host_language) values ($1,$2,'Friend B&B','it')`, [p, id]);
    return { id, p };
  };
  const autofiled = async p => { const c = (await db.query(`insert into public.checkins(property_id, alloggiati_status, filed_at, receipt_path, filing_method) values ($1,'filed',now(),'r/x.pdf','portal_autofile') returning id`, [p])).rows[0].id;
    await db.query(`insert into public.alloggiati_filing_log(property_id, trigger, checkin_ids, outcome) values ($1,'autofile',$2,'filed')`, [p, [c]]); };
  // Transport: REST/RPC to PGlite as the service role.
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      const fn = u.pathname.split('/').pop(), args = JSON.parse(init.body); const names = Object.keys(args);
      const call = `public.${fn}(${names.map((k, i) => `${k} => $${i + 1}`).join(', ')})`;
      if (fn === 'referral_notifications_claim') return Response.json((await svc(`select * from ${call}`, names.map(k => args[k]))).rows);
      return Response.json((await svc(`select ${call} r`, names.map(k => args[k]))).rows[0].r);
    }
    const eq = k => u.searchParams.get(k)?.slice(3);
    if (u.pathname === '/rest/v1/referrals') return Response.json((await db.query(`select referrer_user_id, referred_user_id, first_name, contact_id from public.referrals where id = $1`, [eq('id')])).rows);
    if (u.pathname === '/rest/v1/host_contacts') return Response.json((await db.query(`select full_name, email from public.host_contacts where ${u.searchParams.has('id') ? 'id' : 'user_id'} = $1`, [eq('id') || eq('user_id')])).rows);
    if (u.pathname === '/rest/v1/properties') return Response.json((await db.query(`select host_language from public.properties where owner_id = $1`, [eq('owner_id')])).rows);
    throw new Error('unexpected ' + u);
  };
  const mail = { log: [], fail: 0, addresses: { [REF]: 'rita@example.invalid' } };
  // One clock for the database and the worker: the scenario starts one minute
  // after the next whole minute of the database's own now() (so the rows the
  // qualification stamps with SQL now() are already due), and every time below
  // is an offset from it — the test never ages past a fixed calendar date.
  const dbNow = Number((await db.query(`select extract(epoch from now()) * 1000 as ms`)).rows[0].ms);
  const base = Math.ceil(dbNow / 60000) * 60000 + 60000;
  const at = min => new Date(base + min * 60000).toISOString();
  let now = base;
  const logs = [];
  const deps = { fetchImpl, serviceKey: 'fictional', alertEmail: 'alerts@example.invalid', appBaseUrl: 'https://app.example.invalid', now: () => now,
    send: async (to, subject, html, opts) => { mail.log.push({ to, subject, key: opts && opts.idempotencyKey, ok: mail.fail <= 0 }); if (mail.fail > 0) { mail.fail--; return { ok: false, error: 'resend http 503: busy' }; } return { ok: true }; },
    ownerEmail: async uid => mail.addresses[uid] || null };
  const tick = async () => { const o = console.log; console.log = (...a) => logs.push(a.join(' ')); try { return await runReferralTick(deps); } finally { console.log = o; } };
  const rows = async () => (await db.query(`select kind, status, attempts, next_attempt_at, last_error, sent_at from public.referral_notifications order by created_at, kind`)).rows;
  return { db, svc, REF, friend, autofiled, mail, tick, rows, logs, setNow: t => { now = Date.parse(t); }, getNow: () => now, base, at };
}

await ok('qualification queues exactly one alert and one referrer e-mail, in the same transaction; repeated qualification adds nothing', async () => {
  const w = await world(); const f = await w.friend('Francesca Amica'); await w.autofiled(f.p);
  const q = (await w.svc(`select public.referral_qualify(null) r`)).rows[0].r;
  assert.equal(q.length, 1);
  assert.deepEqual((await w.rows()).map(r => [r.kind, r.status, r.attempts]), [['admin_alert', 'pending', 0], ['referrer_reward', 'pending', 0]]);
  await w.svc(`select public.referral_qualify(null) r`);
  assert.equal((await w.rows()).length, 2, 'never twice');
  // The rows hold no address, name or text.
  const cols = (await w.db.query(`select column_name from information_schema.columns where table_name = 'referral_notifications' order by ordinal_position`)).rows.map(r => r.column_name);
  assert.deepEqual(cols, ['id', 'referral_id', 'kind', 'status', 'attempts', 'next_attempt_at', 'claimed_until', 'last_error', 'sent_at', 'created_at', 'updated_at']);
});

await ok('service role only: anon and authenticated cannot read, write or call the functions', async () => {
  const w = await world();
  for (const role of ['anon', 'authenticated']) {
    for (const q of [`select * from public.referral_notifications`, `insert into public.referral_notifications(referral_id, kind) values ('${U(9)}','admin_alert')`,
      `select * from public.referral_notifications_claim(5)`, `select public.referral_notification_finish('${U(9)}','sent')`, `select public.referral_notification_retry('${U(9)}','someone')`]) {
      await assert.rejects(w.db.transaction(async tx => { await tx.exec(`set local role ${role}`); return tx.query(q); }), /permission denied/, `${role}: ${q.slice(0, 50)}`);
    }
  }
  const rls = (await w.db.query(`select relrowsecurity r from pg_class where relname = 'referral_notifications'`)).rows[0].r;
  assert.equal(rls, true);
});

await ok('a temporary mail failure is retried after 10 min, 30 min, 2 h, 6 h, 24 h with the same idempotency key, then «failed»; never sent twice', async () => {
  const w = await world(); const f = await w.friend('Francesca Amica'); await w.autofiled(f.p);
  w.mail.addresses = {}; // referrer has no address: only the alert is tried here
  w.mail.fail = 99;
  const t0 = w.base;
  const steps = [0, 10, 30, 120, 360, 1440].reduce((a, m) => [...a, (a.at(-1) || 0) + m], []).map(m => t0 + m * 60000);
  for (const [i, t] of steps.entries()) {
    w.setNow(new Date(t - 1000).toISOString()); if (i > 0) { const before = w.mail.log.length; await w.tick(); assert.equal(w.mail.log.length, before, `not before the due time (try ${i + 1})`); }
    w.setNow(new Date(t).toISOString()); await w.tick();
  }
  const alerts = w.mail.log.filter(m => m.to === 'alerts@example.invalid');
  assert.equal(alerts.length, 6, 'six tries'); assert.equal(new Set(alerts.map(m => m.key)).size, 1, 'one idempotency key for all tries');
  assert.match(alerts[0].key, /^wbnb-referral-notification-[0-9a-f-]{36}$/);
  const a = (await w.rows()).find(r => r.kind === 'admin_alert');
  assert.deepEqual([a.status, a.attempts, a.last_error], ['failed', 6, 'resend_http_503']);
  w.setNow(w.at(43 * 1440)); await w.tick();
  assert.equal(w.mail.log.filter(m => m.to === 'alerts@example.invalid').length, 6, 'nothing after «failed»');
});

await ok('a failure then success: delivered on the retry, marked sent, never again', async () => {
  const w = await world(); const f = await w.friend('Francesca Amica'); await w.autofiled(f.p);
  w.mail.fail = 2; await w.tick(); // both e-mails fail once
  assert.deepEqual((await w.rows()).map(r => [r.status, r.attempts]), [['pending', 1], ['pending', 1]]);
  w.setNow(w.at(10)); await w.tick();
  assert.deepEqual((await w.rows()).map(r => r.status), ['sent', 'sent']);
  const toRita = w.mail.log.filter(m => m.to === 'rita@example.invalid');
  assert.deepEqual(toRita.map(m => m.ok), [false, true]); assert.equal(toRita[0].key, toRita[1].key);
  w.setNow(w.at(5 * 1440 + 10)); await w.tick(); await w.tick();
  assert.equal(w.mail.log.filter(m => m.ok).length, 2, 'each delivered once');
});

await ok('no usable referrer address: «no_address» at once, no try; the alert still goes; «Riprova» after the address is fixed', async () => {
  const w = await world(); const f = await w.friend('Francesca Amica'); await w.autofiled(f.p);
  w.mail.addresses = {}; const c = await w.tick();
  assert.equal(c.no_address, 1); assert.equal(c.alerts_sent, 1);
  assert.deepEqual((await w.rows()).map(r => [r.kind, r.status, r.last_error]), [['admin_alert', 'sent', null], ['referrer_reward', 'no_address', 'no_address']]);
  assert.equal(w.mail.log.filter(m => m.to !== 'alerts@example.invalid').length, 0, 'no send attempted');
  w.setNow(w.at(2 * 1440)); await w.tick(); assert.equal(w.mail.log.length, 1, 'not retried automatically');
  const id = (await w.db.query(`select id from public.referral_notifications where kind = 'referrer_reward'`)).rows[0].id;
  assert.equal((await w.svc(`select public.referral_notification_retry($1,'admin@example.invalid') r`, [id])).rows[0].r.ok, true);
  w.mail.addresses[w.REF] = 'rita@example.invalid'; w.setNow(w.at(2 * 1440 + 1)); await w.tick();
  assert.equal((await w.rows()).find(r => r.kind === 'referrer_reward').status, 'sent');
  assert.equal((await w.svc(`select public.referral_notification_retry($1,'admin@example.invalid') r`, [id])).rows[0].r.ok, false, 'a sent e-mail cannot be retried');
});

await ok('rejecting a referral cancels its unsent e-mails; cancelled ones are never sent or retried', async () => {
  const w = await world(); const f = await w.friend('Francesca Amica'); await w.autofiled(f.p);
  w.mail.fail = 1; await w.tick(); // alert fails once, referrer e-mail sent
  const ref = (await w.db.query(`select id from public.referrals`)).rows[0].id;
  const r = (await w.svc(`select public.referral_reject($1,'Prova di rifiuto','admin@example.invalid') r`, [ref])).rows[0].r;
  assert.equal(r.notifications_cancelled, 1);
  assert.deepEqual((await w.rows()).map(x => [x.kind, x.status]), [['admin_alert', 'cancelled'], ['referrer_reward', 'sent']]);
  w.setNow(w.at(1440)); await w.tick();
  assert.equal(w.mail.log.length, 2, 'cancelled e-mail never sent');
  const id = (await w.db.query(`select id from public.referral_notifications where kind = 'admin_alert'`)).rows[0].id;
  assert.equal((await w.svc(`select public.referral_notification_retry($1,'admin@example.invalid') r`, [id])).rows[0].r.ok, false);
});

await ok('two ticks never take the same e-mail; a send abandoned mid-way is taken again after 5 min with the same key; never a 7th try', async () => {
  const w = await world(); const f = await w.friend('Francesca Amica'); await w.autofiled(f.p);
  await w.svc(`select public.referral_qualify(null)`);
  const first = (await w.svc(`select * from public.referral_notifications_claim(20, $1)`, [w.at(0)])).rows;
  const second = (await w.svc(`select * from public.referral_notifications_claim(20, $1)`, [w.at(0)])).rows;
  assert.equal(first.length, 2); assert.equal(second.length, 0, 'second tick gets nothing');
  const again = (await w.svc(`select * from public.referral_notifications_claim(20, $1)`, [w.at(6)])).rows;
  assert.deepEqual(again.map(r => r.attempts), [2, 2], 'abandoned sends taken again, counted');
  await w.db.query(`update public.referral_notifications set attempts = 6, status = 'sending', claimed_until = $1`, [w.at(7)]);
  assert.equal((await w.svc(`select * from public.referral_notifications_claim(20, $1)`, [w.at(60)])).rows.length, 0);
  assert.deepEqual((await w.rows()).map(r => [r.status, r.attempts, r.last_error]), [['failed', 6, 'abandoned'], ['failed', 6, 'abandoned']]);
  // A finish arriving after a reject (row no longer «sending») changes nothing.
  assert.equal((await w.svc(`select public.referral_notification_finish(id, 'sent') r from public.referral_notifications limit 1`)).rows[0].r, 'failed');
});

await ok('logs carry counts only; error codes are fixed words; migration re-runs without changes', async () => {
  const w = await world(); const f = await w.friend('Francesca Amica'); await w.autofiled(f.p);
  w.mail.fail = 1; await w.tick();
  assert.ok(w.logs.length && w.logs.every(l => l.startsWith('[referral-tick] {')));
  assert.doesNotMatch(w.logs.join('\n'), /@|Rita|Francesca|Amica/);
  assert.equal(mailErrorCode({ ok: false, error: 'resend http 429: {"message":"x@y.z"}' }), 'resend_http_429');
  assert.equal(mailErrorCode({ ok: false, error: 'no resend key' }), 'no_mail_key');
  assert.equal(mailErrorCode({ ok: false, error: 'TypeError: fetch failed for rita@example.invalid' }), 'send_error');
  await assert.rejects(w.db.query(`update public.referral_notifications set last_error = 'rita@example.invalid'`), /check/i, 'no address can be stored as an error');
  const before = await w.rows();
  const { read, MIG88 } = await import('./_round84-db-fixture.mjs'); await w.db.exec(read(MIG88));
  assert.deepEqual(await w.rows(), before, 're-run changes nothing');
  const act = (await w.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'admin_access_events_action_check'`)).rows[0].d;
  assert.match(act, /referrals_\(list\|reject\|retry\)/);
});
console.log(`PASS round88 referral notifications: ${passes} checks — queued with the qualification, service role only, retry schedule with one idempotency key, failed after 6, no address, cancel on reject, Riprova rules, no double claim, counts-only logs`);
