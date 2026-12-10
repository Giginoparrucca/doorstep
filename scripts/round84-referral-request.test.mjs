// Round 84 Phase 2 — /api/referral-request (api/_referral-request.js) end to end:
// the handler's database call runs the REAL public.referral_request in PGlite.
// Invalid/disabled code, honeypot, rate limit, self-referral, existing account and
// existing contact all create nothing and answer exactly like a real request
// (no account enumeration); a valid request creates one contact + one referral +
// one alert e-mail; a double submit is idempotent; logs and e-mail carry no guest
// data. Also: the /api/guest wiring + rewrite and the page. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadPGlite, referralDb } from './_round84-db-fixture.mjs';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'fictional-service-key-long-enough-for-tests';
const { handleReferralRequest, GENERIC_OK, LIMITS } = await import('../api/_referral-request.js');
const PGlite = await loadPGlite();
if (!PGlite) { console.log('SKIP round84 referral request: @electric-sql/pglite not installed'); process.exit(0); }
const db = await referralDb(PGlite);
const REF = '00000000-0000-4000-8000-0000000000a1', HOSTB = '00000000-0000-4000-8000-0000000000b1';
await db.query(`insert into auth.users(id,email) values ($1,'referrer@example.invalid'),($2,'existing-host@example.invalid')`, [REF, HOSTB]);
await db.query(`insert into public.properties(owner_id, name, host_phone) values ($1,'Fictional Referrer B&B','+39 333 111 2222')`, [REF]);
await db.query(`insert into public.host_contacts(full_name, email, phone, source) values ('Referrer Host','referrer@example.invalid','+393331112222','other'),('Known Prospect','known@example.invalid',null,'event')`);
const CODE = (await db.transaction(async tx => { await tx.exec(`set local role authenticated`);
  await tx.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: REF, role: 'authenticated' })]);
  return tx.query(`select public.referral_my_code() c`); })).rows[0].c;
const DISABLED = 'DDDDDDDD';
await db.query(`insert into public.referral_codes(user_id, code, disabled_at) values ($1,$2,now())`, [HOSTB, DISABLED]);

let rpcCalls = 0, mails = [], logs = [], limitHits = new Map();
const deps = {
  supabaseUrl: 'https://fictional.supabase.invalid', serviceKey: 'fictional-service-key-long-enough-for-tests', sendEmail: async (to, subject, html) => { mails.push({ to: [to], subject, html, text: html }); return { ok: true }; },
  alertEmail: 'alerts@example.invalid', appBaseUrl: 'https://app.example.invalid', log: (...a) => logs.push(a.join(' ')),
  take: async rules => { for (const r of rules) { const k = r.scope + '|' + r.key; const n = (limitHits.get(k) || 0) + 1; limitHits.set(k, n); if (n > r.limit) return { ok: false }; } return { ok: true }; },
  fetch: async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/rest/v1/rpc/referral_request')) {
      rpcCalls++; const b = JSON.parse(init.body);
      const r = await db.transaction(async tx => { await tx.exec('set local role service_role'); return tx.query(`select public.referral_request($1,$2,$3,$4) r`, [b.p_code, b.p_name, b.p_email, b.p_phone]); });
      return Response.json(r.rows[0].r);
    }
    if (u.includes('/rest/v1/host_contacts?user_id=eq.')) return Response.json([{ full_name: 'Referrer Host', email: 'referrer@example.invalid' }]);
    throw new Error('unexpected fetch ' + u);
  },
};
let ip = 1;
const call = async (body, { method = 'POST', sameIp = false } = {}) => {
  let status = 200, out;
  const headers = { 'x-real-ip': '203.0.113.' + (sameIp ? 1 : ++ip) };
  await handleReferralRequest({ method, headers, body }, { status(n) { status = n; return this; }, json(v) { out = v; return this; } }, deps);
  return { status, out };
};
const counts = async () => (await db.query(`select (select count(*) from public.referrals)::int r, (select count(*) from public.host_contacts)::int c`)).rows[0];
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };
const generic = JSON.stringify(GENERIC_OK('it'));

await ok('nothing created, same generic answer: invalid code, disabled code, self (e-mail / phone), existing account, existing contact, honeypot', async () => {
  const c0 = await counts();
  const cases = [
    { code: 'ZZZZZZZZ', name: 'Mario Bianchi', email: 'mario@example.invalid' },
    { code: DISABLED, name: 'Mario Bianchi', email: 'mario@example.invalid' },
    { code: CODE, name: 'Me Again', email: 'Referrer@Example.invalid' },
    { code: CODE, name: 'Me Again', email: 'me2@example.invalid', phone: '333 111 2222' },
    { code: CODE, name: 'Existing Host', email: 'existing-host@example.invalid' },
    { code: CODE, name: 'Known Prospect', email: 'known@example.invalid' },
  ];
  for (const b of cases) { const r = await call(b); assert.equal(r.status, 200, JSON.stringify(b)); assert.equal(JSON.stringify(r.out), generic, JSON.stringify(b)); }
  const calls = rpcCalls;
  const hp = await call({ code: CODE, name: 'Bot Bot', email: 'bot@example.invalid', website: 'http://spam.invalid' });
  assert.equal(JSON.stringify(hp.out), generic); assert.equal(rpcCalls, calls, 'honeypot: no database call');
  assert.deepEqual(await counts(), c0); assert.equal(mails.length, 0, 'no alert');
});
await ok('malformed input is refused with a fixable message (no database call); GET refused', async () => {
  const calls = rpcCalls;
  for (const b of [{ code: CODE, name: 'A', email: 'a@example.invalid' }, { code: CODE, name: 'Anna', email: 'nope' }, { code: CODE, name: 'Anna', email: 'a@example.invalid', phone: 'abc' }]) {
    const r = await call(b); assert.equal(r.status, 400); assert.equal(r.out.error, 'invalid_input'); assert.match(r.out.message, /Controlla/);
  }
  assert.equal((await call({ code: CODE, name: 'Anna', email: 'nope', lang: 'en' })).out.message.startsWith('Please check'), true);
  assert.equal(rpcCalls, calls);
  assert.equal((await call({}, { method: 'GET' })).status, 405);
});
await ok('a valid request: exactly one contact (referral, lead, referred_by) + one referral + one alert; double submit idempotent', async () => {
  const c0 = await counts();
  const r = await call({ code: CODE.toLowerCase(), name: 'Francesca Amica', email: 'friend@example.invalid', phone: '348 123 4567', lang: 'it' });
  assert.equal(r.status, 200); assert.equal(JSON.stringify(r.out), generic, 'same answer as every other case');
  assert.deepEqual(await counts(), { r: c0.r + 1, c: c0.c + 1 });
  const c = (await db.query(`select source, lead_stage, referred_by_user_id from public.host_contacts where email='friend@example.invalid'`)).rows[0];
  assert.deepEqual([c.source, c.lead_stage, c.referred_by_user_id], ['referral', 'lead', REF]);
  assert.equal(mails.length, 1);
  const m = mails[0];
  assert.deepEqual(m.to, ['alerts@example.invalid']);
  for (const s of ['Francesca Amica', 'friend@example.invalid', '348 123 4567', 'Referrer Host']) assert.ok(m.text.includes(s) && m.html.includes(s), s);
  assert.match(m.html, /href="https:\/\/app\.example\.invalid\/admin\.html"/);
  assert.doesNotMatch(m.text + m.html, /document|passport|date_of_birth|checkin|alloggiati/i, 'no guest data');
  const again = await call({ code: CODE, name: 'Francesca Amica', email: 'friend@example.invalid', phone: '348 123 4567' });
  assert.equal(JSON.stringify(again.out), generic); assert.deepEqual(await counts(), { r: c0.r + 1, c: c0.c + 1 }); assert.equal(mails.length, 1, 'no second alert');
});
await ok('rate limits: per address (hour) and per code (day) → 429, nothing created', async () => {
  const c0 = await counts(), calls = rpcCalls;
  let r; for (let i = 0; i < LIMITS.address_hour; i++) r = await call({ code: CODE, name: 'Spam Same', email: `s${i}@example.invalid` }, { sameIp: true });
  r = await call({ code: CODE, name: 'Spam Same', email: 'overflow@example.invalid' }, { sameIp: true });
  assert.equal(r.status, 429); assert.equal(r.out.error, 'rate_limited');
  const perCode = [...limitHits.keys()].find(k => k.startsWith('referral_req_code|code:' + CODE));
  assert.ok(perCode, 'per-code key built on the server');
  limitHits.set(perCode, LIMITS.code_day);
  r = await call({ code: CODE, name: 'Other Ip', email: 'fresh@example.invalid' });
  assert.equal(r.status, 429);
  assert.ok(rpcCalls - calls <= LIMITS.address_hour);
  assert.equal((await counts()).r, c0.r + (rpcCalls - calls), 'only the allowed ones reached the database');
});
await ok('database unavailable → 503 (nothing claimed); logs carry outcomes only, never name, e-mail or phone', async () => {
  limitHits.clear();
  const save = deps.fetch; deps.fetch = async () => new Response('x', { status: 500 });
  const r = await call({ code: CODE, name: 'Down Time', email: 'down@example.invalid' }); deps.fetch = save;
  assert.equal(r.status, 503);
  assert.doesNotMatch(logs.join('\n'), /Francesca|friend@|348|Amica|Down Time|down@|example\.invalid/);
  assert.match(logs.join('\n'), /outcome: created/);
});
await ok('wiring: /api/referral-request rewrite → /api/guest?referral_request=1 (no new function); page posts there and never uses innerHTML', async () => {
  const cfg = fs.readFileSync(new URL('../lib/deployment-config.mjs', import.meta.url), 'utf8');
  assert.match(cfg, /source:'\/api\/referral-request',destination:'\/api\/guest\?referral_request=1'/);
  const guest = fs.readFileSync(new URL('../api/guest.js', import.meta.url), 'utf8');
  assert.match(guest, /if \(req\.query\?\.referral_request === '1'\) return handleReferralRequest\(req, res\);/);
  const page = fs.readFileSync(new URL('../invito.html', import.meta.url), 'utf8');
  assert.match(page, /fetch\('\/api\/referral-request'/); assert.doesNotMatch(page, /innerHTML/);
  assert.match(page, /name="website"/, 'honeypot field');
});
console.log(`PASS round84 referral request: ${passes} checks — generic answer in every case (no enumeration), nothing created for invalid/self/existing/honeypot/rate-limited, one contact + referral + alert for a valid request, idempotent, no personal data in logs`);
