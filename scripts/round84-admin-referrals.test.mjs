// Round 84 Phase 3 — admin referral actions (api/_admin-referrals.js) on the REAL
// migration in PGlite, plus the /api/admin-host-health gate: a non-admin or forged
// caller is refused before any read; reject is journalled before it runs.
// Flow: request → invite (pilot_invites) → invited; registration → registered;
// reject needs a reason and voids banked months. Contacts list carries
// «Segnalato da». Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadPGlite, referralDb } from './_round84-db-fixture.mjs';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'fictional-service-key-long-enough-for-tests';
const { handleReferralsAction } = await import('../api/_admin-referrals.js');
const PGlite = await loadPGlite();
if (!PGlite) { console.log('SKIP round84 admin referrals: @electric-sql/pglite not installed'); process.exit(0); }
const db = await referralDb(PGlite);
const REF = '00000000-0000-4000-8000-0000000000a1', FRIEND = '00000000-0000-4000-8000-0000000000a2';
const PF = '00000000-0000-4000-8000-00000000f001';
await db.query(`insert into auth.users(id,email) values ($1,'referrer@example.invalid')`, [REF]);
await db.query(`insert into public.host_subscriptions(user_id,status) values ($1,'trialing')`, [REF]);
await db.query(`insert into public.host_contacts(user_id, full_name, email) values ($1,'Rita Referrer','referrer@example.invalid')`, [REF]);
const svc = (q, p = []) => db.transaction(async tx => { await tx.exec('set local role service_role'); return tx.query(q, p); });
const CODE = (await db.transaction(async tx => { await tx.exec(`set local role authenticated`);
  await tx.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: REF, role: 'authenticated' })]);
  return tx.query(`select public.referral_my_code() c`); })).rows[0].c;
const created = (await svc(`select public.referral_request($1,'Francesca Amica','friend@example.invalid','348 123 4567') r`, [CODE])).rows[0].r;
assert.equal(created.outcome, 'created');

// deps over PGlite as the service role: PostgREST-shaped reads used by the handler.
const deps = {
  rpc: async (fn, args) => {
    const names = Object.keys(args);
    const r = await svc(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) r`, names.map(n => args[n]));
    return r.rows[0].r;
  },
  getAll: async path => {
    const [table, qs] = path.split('?'); const p = new URLSearchParams(qs);
    const sel = p.get('select') || '*', where = [], vals = [];
    for (const [k, v] of p) {
      if (k === 'select' || k === 'order') continue;
      const m = /^in\.\((.*)\)$/.exec(v); if (m) { vals.push(m[1].split(',')); where.push(`${k}::text = any($${vals.length})`); }
    }
    return (await svc(`select ${sel} from public.${table}${where.length ? ' where ' + where.join(' and ') : ''}`, vals)).rows;
  },
};
const list = async () => (await handleReferralsAction('referrals_list', {}, { deps })).body;
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

await ok('list: the request with contact details, referrer label and status «requested»', async () => {
  const b = await list();
  assert.equal(b.referrals.length, 1);
  const r = b.referrals[0];
  assert.deepEqual([r.status, r.first_name, r.contact.full_name, r.contact.email, r.contact.phone, r.referrer.label], ['requested', 'Francesca', 'Francesca Amica', 'friend@example.invalid', '+393481234567', 'Rita Referrer']);
  assert.deepEqual(r.rewards, { referrer: null, referred: null });
});
await ok('invite (existing flow writes pilot_invites) → invited; registration (account + subscription) → registered', async () => {
  await db.query(`insert into public.pilot_invites(email,status) values ('friend@example.invalid','invited')`);
  assert.equal((await list()).referrals[0].status, 'invited');
  await db.query(`insert into auth.users(id,email) values ($1,'friend@example.invalid')`, [FRIEND]);
  await db.query(`insert into public.host_subscriptions(user_id,status) values ($1,'trialing')`, [FRIEND]);
  const r = (await list()).referrals[0];
  assert.equal(r.status, 'registered'); assert.equal(r.referred.user_id, FRIEND);
});
await ok('qualified referral shows the filing date and 2 + 2 banked months; totals', async () => {
  await db.query(`insert into public.properties(id, owner_id, name) values ($1,$2,'Fictional friend B&B')`, [PF, FRIEND]);
  const id = (await db.query(`insert into public.checkins(property_id, alloggiati_status, filed_at, receipt_path, filing_method) values ($1,'filed','2026-12-11T03:00:00Z','r/1.pdf','portal_autofile') returning id`, [PF])).rows[0].id;
  await db.query(`insert into public.alloggiati_filing_log(property_id, trigger, checkin_ids, outcome) values ($1,'autofile',$2,'filed')`, [PF, [id]]);
  await deps.rpc('referral_qualify', { p_user: null });
  const b = await list(); const r = b.referrals[0];
  assert.equal(r.status, 'qualified'); assert.equal(new Date(r.qualifying_filed_at).toISOString(), '2026-12-11T03:00:00.000Z');
  assert.deepEqual([r.rewards.referrer.months, r.rewards.referrer.status, r.rewards.referred.status], [2, 'banked', 'banked']);
  assert.deepEqual(b.totals, { referrals: 1, qualified: 1, months_banked: 4, months_applied: 0, emails_attention: 0 });
  // Round 88: the two queued e-mails, status only (no address, no text).
  assert.deepEqual(r.notifications.map(n => [n.kind, n.status, n.attempts]), [['admin_alert', 'pending', 0], ['referrer_reward', 'pending', 0]]);
  assert.deepEqual(Object.keys(r.notifications[0]).sort(), ['attempts', 'id', 'kind', 'last_error', 'next_attempt_at', 'sent_at', 'status']);
});
await ok('Round 88 «Riprova»: only a failed or no-address e-mail; bad id 400, unknown 404, not retriable 409; totals flag e-mails to check', async () => {
  const [alert, toRef] = (await list()).referrals[0].notifications;
  await svc(`update public.referral_notifications set status = 'failed', attempts = 6, last_error = 'resend_http_503' where id = $1`, [alert.id]);
  await svc(`update public.referral_notifications set status = 'no_address', last_error = 'no_address' where id = $1`, [toRef.id]);
  assert.equal((await list()).totals.emails_attention, 2);
  assert.equal((await handleReferralsAction('referrals_retry', { id: 'x' }, { deps })).status, 400);
  assert.equal((await handleReferralsAction('referrals_retry', { id: '00000000-0000-4000-8000-000000000999' }, { actor: 'admin@example.invalid', deps })).status, 404);
  const out = await handleReferralsAction('referrals_retry', { id: alert.id }, { actor: 'admin@example.invalid', deps });
  assert.equal(out.status, 200); assert.deepEqual(out.audit, { target: alert.id, previous_status: 'failed' });
  const again = await handleReferralsAction('referrals_retry', { id: alert.id }, { actor: 'admin@example.invalid', deps });
  assert.equal(again.status, 409, 'already waiting');
  const n = (await list()).referrals[0].notifications.find(x => x.id === alert.id);
  assert.deepEqual([n.status, n.attempts], ['pending', 0]);
});
await ok('reject: id and a reason of 3–500 characters required; voids banked months; audit carries counts only', async () => {
  const id = (await list()).referrals[0].id;
  assert.equal((await handleReferralsAction('referrals_reject', { id: 'nope', reason: 'abc' }, { deps })).status, 400);
  assert.equal((await handleReferralsAction('referrals_reject', { id, reason: ' x ' }, { deps })).status, 400);
  assert.equal((await handleReferralsAction('referrals_reject', { id: '00000000-0000-4000-8000-000000000999', reason: 'Non esiste' }, { deps })).status, 404);
  const out = await handleReferralsAction('referrals_reject', { id, reason: 'Stessa persona del segnalatore' }, { actor: 'admin@example.invalid', deps });
  assert.equal(out.status, 200); assert.equal(out.body.voided, 2);
  assert.deepEqual(out.audit, { target: id, voided: 2, applied_kept: 0 });
  assert.equal(out.body.notifications_cancelled, 2, 'Round 88: unsent e-mails cancelled');
  const r = (await list()).referrals[0];
  assert.deepEqual([r.status, r.rejected_reason, r.rewards.referrer.status, r.rewards.referred.status], ['rejected', 'Stessa persona del segnalatore', 'void', 'void']);
  assert.equal((await handleReferralsAction('referrals_delete', {}, { deps })).status, 400);
});

// ── The HTTP gate in /api/admin-host-health ──
const H = (await import('../api/admin-host-health.js')).default;
const call = async (body, { admin = true, user = true } = {}) => {
  let status = 200, out, reads = 0; const journal = [];
  const fetch = async url => {
    const u = String(url);
    if (u.includes('/auth/v1/user')) return user ? Response.json({ id: REF, email: 'admin@example.invalid' }) : new Response('{}', { status: 401 });
    if (u.includes('/rpc/is_admin')) return Response.json(admin);
    if (u.includes('/rpc/rate_take')) return Response.json({ allowed: true, hits: 1, limit: 300, retry_after: 0 });
    throw new Error('unexpected ' + u);
  };
  const referrals = { rpc: async (...a) => { reads++; return deps.rpc(...a); }, getAll: async (...a) => { reads++; return deps.getAll(...a); } };
  const audit = { first: async ev => { journal.push(['first', ev.action, ev.targetId || null]); return true; }, after: async ev => { journal.push(['after', ev.action, ev.outcome, ev.metadata]); } };
  await H({ method: 'POST', headers: { origin: 'https://app.welcomebnb.it', authorization: 'Bearer fictional-jwt' }, body },
    { setHeader() {}, status(n) { status = n; return this; }, json(v) { out = v; return this; }, end() { return this; } },
    { fetch, referrals, audit, take: async () => ({ ok: true }) });
  return { status, out, reads, journal };
};
await ok('gate: no session or a non-admin is refused before any referral read; admin list is journalled with a row count only', async () => {
  for (const o of [{ user: false }, { admin: false }]) { const r = await call({ action: 'referrals_list' }, o); assert.ok(r.status === 401 || r.status === 403, JSON.stringify(o) + ' ' + r.status); assert.equal(r.reads, 0); }
  const r = await call({ action: 'referrals_list' });
  assert.equal(r.status, 200); assert.equal(r.out.referrals.length, 1);
  assert.deepEqual(r.journal.map(j => j.slice(0, 3)), [['after', 'referrals_list', 'ok']]);
  assert.doesNotMatch(JSON.stringify(r.journal), /friend@|Francesca|348/);
});
await ok('gate: reject is journalled BEFORE it runs (no journal → nothing changes) and after with the outcome', async () => {
  const id = (await list()).referrals[0].id;
  const r = await call({ action: 'referrals_reject', id, reason: 'Già rifiutata' });
  assert.equal(r.status, 200); assert.deepEqual(r.journal.map(j => j.slice(0, 2)), [['first', 'referrals_reject'], ['after', 'referrals_reject']]);
  assert.equal(r.journal[0][2], id);
  const src = fs.readFileSync(new URL('../api/admin-host-health.js', import.meta.url), 'utf8');
  assert.ok(src.indexOf('const gate = await verifyAdmin(req, deps);') < src.indexOf("action === 'referrals_list'"));
  assert.match(src, /action === 'referrals_reject'[\s\S]{0,1200}if \(write && !\(await audit\.first\(ev\)\)\) return res\.status\(AUDIT_UNAVAILABLE/);
  // Round 88: «Riprova» is a write too — journalled before it runs, on the notification.
  const rid = (await list()).referrals[0].notifications[0].id;
  const rr = await call({ action: 'referrals_retry', id: rid });
  assert.deepEqual(rr.journal.map(j => j.slice(0, 2)), [['first', 'referrals_retry'], ['after', 'referrals_retry']]);
  assert.equal(rr.journal[0][2], rid); assert.equal(rr.status, 409, 'a cancelled e-mail cannot be retried');
  for (const o of [{ user: false }, { admin: false }]) assert.equal((await call({ action: 'referrals_retry', id: rid }, o)).reads, 0, 'refused before any read');
});
await ok('contacts list carries «Segnalato da» for a referred contact (admin-users chip)', async () => {
  const { handleContactsAction } = await import('../api/_admin-contacts.js');
  const contacts = (await svc(`select * from public.host_contacts order by created_at`)).rows;
  const out = await handleContactsAction('contacts_list', {}, { deps: { sync: async () => {}, contacts: async () => contacts, notes: async () => [], properties: async () => [], users: async () => [], billing: async () => ({ byOwner: {} }) } });
  const friend = out.body.contacts.find(c => c.email === 'friend@example.invalid');
  assert.equal(friend.referred_by_label, 'Rita Referrer');
  assert.equal(out.body.contacts.find(c => c.email === 'referrer@example.invalid').referred_by_label, null);
  const ui = fs.readFileSync(new URL('../admin-users.js', import.meta.url), 'utf8');
  assert.match(ui, /data-referred-chip/); assert.match(ui, /Segnalato da <span data-i18n-skip>\$\{esc\(c\.referred_by_label\)\}<\/span>/);
});
console.log(`PASS round84 admin referrals: ${passes} checks — list with contact/referrer/status/months, invited and registered from the existing flows, reject with a reason voids banked months, admin gate before reads, journal before reject, «Segnalato da» on contacts`);
