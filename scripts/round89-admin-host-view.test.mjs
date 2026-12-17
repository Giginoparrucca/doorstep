// Round 89 Phase 3 — «Vista come host» = what the host sees. The real
// api/_admin-host-view.js on the REAL Round 84/88 referral migrations in PGlite
// (shared fixture) plus stand-ins for the host-only tables, and the
// /api/admin-host-health gate. Checks: the referral part equals what the host's
// own referral_my_summary() returns; no code is created when the host has none;
// «established» and «in use»; devices without push endpoint or keys; the
// owner's e-mail; non-admin refused before any read; journalled as
// impersonation_view. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadPGlite, referralDb } from './_round84-db-fixture.mjs';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'fictional-service-key-long-enough-for-tests';
const { buildHostViewState } = await import('../api/_admin-host-view.js');
const PGlite = await loadPGlite();
if (!PGlite) { console.log('SKIP round89 admin host view: @electric-sql/pglite not installed'); process.exit(0); }
const U = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HOST = U(1), NEWBIE = U(2), P1 = U(101), P2 = U(102), PN = U(103);
const db = await referralDb(PGlite);
await db.exec(`
  create table public.host_notification_settings(host_id uuid primary key, notify_scope text, push_enabled boolean, telegram_chat_id text, telegram_enabled boolean, email_mode text, notify_email text, throttle_minutes int, updated_at timestamptz default now());
  create table public.push_subscriptions(id uuid primary key default gen_random_uuid(), host_id uuid, endpoint text, p256dh text, auth text, device_label text, created_at timestamptz default now(), last_success_at timestamptz, failure_count int default 0);
  create table if not exists public.host_onboarding(user_id uuid, property_id uuid, first_seen_at timestamptz, completed_at timestamptz, test_checkin_done_at timestamptz, skips jsonb default '{}', checklist_dismissed_at timestamptz, updated_at timestamptz default now(), primary key(user_id, property_id));
  grant select on public.host_notification_settings, public.push_subscriptions, public.host_onboarding to service_role;`);
for (const [id, e] of [[HOST, 'claudia@example.invalid'], [NEWBIE, 'new@example.invalid']]) await db.query(`insert into auth.users(id,email) values ($1,$2)`, [id, e]);
await db.query(`insert into public.host_subscriptions(user_id,status) values ($1,'trialing'),($2,'trialing')`, [HOST, NEWBIE]);
await db.query(`insert into public.properties(id, owner_id, name) values ($1,$3,'Antica Fittizia'),($2,$3,'Seconda Fittizia'),($4,$5,'Nuova Fittizia')`, [P1, P2, HOST, PN, NEWBIE]);
await db.query(`insert into public.host_notification_settings(host_id, notify_scope, push_enabled, telegram_enabled, email_mode) values ($1,'escalated',true,false,'fallback')`, [HOST]);
await db.query(`insert into public.push_subscriptions(host_id, endpoint, p256dh, auth, device_label) values ($1,'https://push.example.invalid/SECRET-ENDPOINT','SECRET-P256','SECRET-AUTH','iPhone')`, [HOST]);
await db.query(`insert into public.host_onboarding(user_id, property_id, skips) values ($1,$2,'{"step_decisions":{"property":"done"}}')`, [HOST, P1]);
// A real guest of P2 filed to the police: HOST is established, P1 is not «in use» by itself.
await db.query(`insert into public.checkins(property_id, alloggiati_status, filed_at, filing_method) values ($1,'filed','2026-12-10T03:00:00Z','portal_autofile')`, [P2]);
// HOST opens the console once as themselves: code created, banner dismissed.
const asUser = (uid, q) => db.transaction(async tx => { await tx.exec('set local role authenticated'); await tx.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid, role: 'authenticated' })]); return tx.query(q); });
await asUser(HOST, `select public.referral_my_code()`);
await asUser(HOST, `select public.referral_banner('dismiss')`);
const svc = (q, p = []) => db.transaction(async tx => { await tx.exec('set local role service_role'); return tx.query(q, p); });
const reads = [];
const deps = {
  get: async path => {
    reads.push(path);
    const [table, qs] = path.split('?'); const p = new URLSearchParams(qs); const where = [], vals = [];
    let sel = p.get('select') || '*', order = '', limit = '';
    for (const [k, v] of p) {
      if (k === 'select') continue;
      if (k === 'order') { const [c, d] = v.split('.'); order = ` order by ${c} ${d === 'desc' ? 'desc' : 'asc'}`; continue; }
      if (k === 'limit') { limit = ` limit ${Number(v)}`; continue; }
      const [op, ...rest] = v.split('.'); const val = rest.join('.');
      if (op === 'eq') { vals.push(val); where.push(`${k}::text = $${vals.length}`); }
      else if (op === 'gt') { vals.push(val); where.push(`${k} > $${vals.length}::timestamptz`); }
      else if (op === 'is' && val === 'null') where.push(`${k} is null`);
      else if (op === 'in') { vals.push(val.slice(1, -1).split(',')); where.push(`${k}::text = any($${vals.length})`); }
      else throw new Error('unsupported ' + k + '=' + v);
    }
    // As over HTTP: JSON (dates as ISO text).
    return JSON.parse(JSON.stringify((await svc(`select ${sel} from public.${table}${where.length ? ' where ' + where.join(' and ') : ''}${order}${limit}`, vals)).rows));
  },
  rpc: async (fn, args) => JSON.parse(JSON.stringify((await svc(`select public.${fn}(${Object.keys(args).map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, Object.values(args))).rows[0].r)),
  authUser: async id => ({ email: (await db.query(`select email from auth.users where id=$1`, [id])).rows[0]?.email, new_email: id === HOST ? 'claudia.new@example.invalid' : null }),
};
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

await ok('the referral part equals the host\'s own referral_my_summary() (code, months, banner state)', async () => {
  const out = await buildHostViewState({ property_id: P1 }, deps);
  assert.equal(out.status, 200); assert.equal(out.body.owner_id, HOST);
  const own = (await asUser(HOST, `select public.referral_my_summary() s`)).rows[0].s;
  // Same instants (text form «Z» vs «+00:00» differs between paths; the console uses Date.parse).
  const norm = v => JSON.parse(JSON.stringify(v), (k, x) => typeof x === 'string' && /^\d{4}-\d\d-\d\dT/.test(x) ? Date.parse(x) : x);
  assert.deepEqual(norm(out.body.referral), norm(own));
  assert.ok(out.body.referral.code && out.body.referral.banner.dismissed_at, 'a real code and a dismissal were compared');
});
await ok('owner state: access, established (filed guest on another property), in use per property, owner e-mail + pending change, onboarding row', async () => {
  const a = (await buildHostViewState({ property_id: P1 }, deps)).body, b = (await buildHostViewState({ property_id: P2 }, deps)).body;
  // The real Round 72 host_access_state, for the OWNER (not the caller).
  assert.deepEqual(a.access, (await svc(`select public.host_access_state($1) r`, [HOST])).rows[0].r); assert.ok(a.access && a.access.state, 'a real state');
  assert.equal(a.established, true); assert.equal(a.in_use, false, 'P1 has no filed guest and no completed setup'); assert.equal(b.in_use, true);
  assert.deepEqual(a.account, { email: 'claudia@example.invalid', new_email: 'claudia.new@example.invalid' });
  assert.deepEqual(a.onboarding.skips, { step_decisions: { property: 'done' } }); assert.equal(b.onboarding, null);
  assert.equal(a.notifications.settings.push_enabled, true);
});
await ok('devices carry label and dates only — never the push endpoint or its keys', async () => {
  const out = (await buildHostViewState({ property_id: P1 }, deps)).body;
  assert.equal(out.notifications.devices.length, 1); assert.equal(out.notifications.devices[0].device_label, 'iPhone');
  assert.doesNotMatch(JSON.stringify(out), /SECRET|endpoint|p256dh/);
});
await ok('a host who never opened the console: no code is created; not established', async () => {
  const out = (await buildHostViewState({ property_id: PN }, deps)).body;
  assert.equal(out.referral.code, null); assert.equal(out.established, false); assert.equal(out.in_use, false);
  assert.equal((await db.query(`select count(*)::int n from public.referral_codes where user_id = $1`, [NEWBIE])).rows[0].n, 0, 'nothing written');
});
await ok('bad or unknown property → 400 / 404 before reading host data', async () => {
  reads.length = 0;
  assert.equal((await buildHostViewState({ property_id: 'x' }, deps)).status, 400); assert.equal(reads.length, 0);
  assert.equal((await buildHostViewState({ property_id: U(999) }, deps)).status, 404); assert.equal(reads.length, 1, 'only the property lookup');
});
// ── The HTTP gate in /api/admin-host-health ──
const H = (await import('../api/admin-host-health.js')).default;
const call = async (body, { admin = true, user = true } = {}) => {
  let status = 200, out, n = 0; const journal = [];
  const fetch = async url => {
    const u = String(url);
    if (u.includes('/auth/v1/user')) return user ? Response.json({ id: U(500), email: 'admin@example.invalid' }) : new Response('{}', { status: 401 });
    if (u.includes('/rpc/is_admin')) return Response.json(admin);
    throw new Error('unexpected ' + u);
  };
  const hostView = { get: async (...a) => { n++; return deps.get(...a); }, rpc: async (...a) => { n++; return deps.rpc(...a); }, authUser: async (...a) => { n++; return deps.authUser(...a); } };
  const audit = { first: async () => true, after: async ev => { journal.push([ev.action, ev.targetTable, ev.targetId, ev.outcome, ev.metadata]); } };
  await H({ method: 'POST', headers: { origin: 'https://app.welcomebnb.it', authorization: 'Bearer fictional-jwt' }, body },
    { setHeader() {}, status(v) { status = v; return this; }, json(v) { out = v; return this; }, end() { return this; } }, { fetch, hostView, audit });
  return { status, out, n, journal };
};
await ok('gate: no session or a non-admin refused before any read; admin read journalled as impersonation_view (no host data in the journal)', async () => {
  for (const o of [{ user: false }, { admin: false }]) { const r = await call({ action: 'host_view_state', property_id: P1 }, o); assert.ok([401, 403].includes(r.status)); assert.equal(r.n, 0); }
  const r = await call({ action: 'host_view_state', property_id: P1 });
  assert.equal(r.status, 200); assert.equal(r.out.owner_id, HOST);
  assert.deepEqual(r.journal, [['impersonation_view', 'properties', P1, 'ok', { status: 200, view: 'host_state' }]]);
  assert.doesNotMatch(JSON.stringify(r.journal), /claudia|iPhone/);
});
console.log(`PASS round89 admin host view: ${passes} checks — referral part = the host's own summary, owner access/notifications/e-mail/onboarding, no push secrets, no code created, admin gate before reads, journalled`);
