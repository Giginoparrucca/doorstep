// Round 81 Phase 4 — monthly Turismatica reminder (api/_turismatica-reminder.js).
// The fake PostgREST below APPLIES the filters the code sends (region, deleted_at,
// submitted_at, is_test, overlap dates, on_conflict), so the selection is tested,
// not assumed. Fictional data only; no email is sent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fictional-service-key';
const T = await import('../api/_turismatica-reminder.js');
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
const U = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = s => Date.parse(s);   // 1 Dec 2026 05:10 Rome = 04:10 UTC

function world() {
  const props = [
    { id: U(1), name: 'Ostello Fittizio', owner_id: U(101), host_language: 'it', region: 'Umbria', deleted_at: null },
    { id: U(2), name: 'English Farmhouse', owner_id: U(102), host_language: 'en', region: 'Umbria', deleted_at: null },
    { id: U(3), name: 'Casa Senza Ospiti', owner_id: U(103), host_language: 'it', region: 'Umbria', deleted_at: null },
    { id: U(4), name: 'Solo Test', owner_id: U(104), host_language: 'it', region: 'Umbria', deleted_at: null },
    { id: U(5), name: 'Cancellata', owner_id: U(105), host_language: 'it', region: 'Umbria', deleted_at: '2026-11-20T00:00:00Z' },
    { id: U(6), name: 'Villa Veneta', owner_id: U(106), host_language: 'it', region: 'Veneto', deleted_at: null },
    { id: U(7), name: 'Solo Bozze', owner_id: U(107), host_language: 'it', region: 'Umbria', deleted_at: null },
    { id: U(8), name: 'Partito il 1 novembre', owner_id: U(108), host_language: 'it', region: 'Umbria', deleted_at: null },
  ];
  const ci = (pid, a, d, x = {}) => ({ property_id: pid, arrival_date: a, departure_date: d, submitted_at: '2026-11-02T10:00:00Z', is_test: false, deleted_at: null, guest_surname: 'ROSSI-SECRET', ...x });
  const checkins = [
    ci(U(1), '2026-10-30', '2026-11-02'),                         // overlaps November
    ci(U(2), '2026-11-30', '2026-12-02'),                         // last night of November
    ci(U(3), '2026-12-01', '2026-12-03'),                         // December only
    ci(U(4), '2026-11-10', '2026-11-12', { is_test: true }),      // test check-in
    ci(U(5), '2026-11-10', '2026-11-12'),                         // deleted property
    ci(U(6), '2026-11-10', '2026-11-12'),                         // not Umbria
    ci(U(7), '2026-11-10', '2026-11-12', { submitted_at: null }), // draft
    ci(U(7), '2026-11-10', '2026-11-12', { deleted_at: '2026-11-15T00:00:00Z' }), // deleted check-in
    ci(U(8), '2026-10-28', '2026-11-01'),                         // left on 1 Nov: no November night
  ];
  const claims = [], calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url), q = u.searchParams, method = init.method || 'GET', table = u.pathname.split('/rest/v1/')[1];
    calls.push({ method, table, search: u.search });
    if (table === 'properties') return json(props.filter(p => (!q.get('region') || q.get('region') === 'eq.' + p.region) && (q.get('deleted_at') !== 'is.null' || p.deleted_at === null)).map(({ id, name, owner_id, host_language }) => ({ id, name, owner_id, host_language })));
    if (table === 'checkins') {
      assert.equal(q.get('submitted_at'), 'not.is.null'); assert.equal(q.get('is_test'), 'not.is.true'); assert.equal(q.get('deleted_at'), 'is.null'); assert.equal(q.get('select'), 'id', 'no guest field is read');
      const pid = q.get('property_id').slice(3), lte = q.get('arrival_date').slice(4), gt = q.get('departure_date').slice(3);
      return json(checkins.filter(c => c.property_id === pid && c.submitted_at && c.is_test !== true && !c.deleted_at && c.arrival_date <= lte && c.departure_date > gt).slice(0, 1).map(() => ({ id: 'x' })));
    }
    if (table === 'turismatica_reminders' && method === 'POST') {
      assert.equal(q.get('on_conflict'), 'property_id,month'); assert.match(init.headers.Prefer, /resolution=ignore-duplicates/);
      const b = JSON.parse(init.body);
      if (claims.some(c => c.property_id === b.property_id && c.month === b.month)) return json([]);
      claims.push(b); return json([{ id: claims.length }], 201);
    }
    if (table === 'turismatica_reminders' && method === 'DELETE') {
      const pid = q.get('property_id').slice(3), m = q.get('month').slice(3);
      for (let i = claims.length - 1; i >= 0; i--) if (claims[i].property_id === pid && claims[i].month === m) claims.splice(i, 1);
      return new Response(null, { status: 204 });
    }
    return json({ error: 'unexpected ' + table }, 500);
  };
  const owners = { [U(101)]: 'ostello@example.invalid', [U(102)]: 'farm@example.invalid', [U(103)]: 'x3@example.invalid', [U(104)]: 'x4@example.invalid', [U(107)]: 'x7@example.invalid', [U(108)]: 'x8@example.invalid' };
  const mails = [];
  const deps = (extra = {}) => ({ fetchImpl, now: () => at('2026-12-01T04:10:00Z'), ownerEmail: async id => owners[id] || null, send: async (to, subject, html) => { mails.push({ to, subject, html }); return { ok: true }; }, ...extra });
  return { claims, calls, mails, deps };
}
function quiet(fn) { const logs = []; const o = [console.log, console.warn]; console.log = (...a) => logs.push(a.join(' ')); console.warn = (...a) => logs.push(a.join(' ')); return Promise.resolve(fn()).finally(() => { [console.log, console.warn] = o; }).then(r => ({ r, logs })); }

await ok('1 Dec: only Umbria, non-deleted properties with a submitted, non-test, non-deleted check-in in November get the email', async () => {
  const w = world();
  const { r } = await quiet(() => T.runTurismaticaReminders(w.deps()));
  assert.deepEqual(w.mails.map(m => m.to).sort(), ['farm@example.invalid', 'ostello@example.invalid']);
  assert.deepEqual(r, { month: '2026-11-01', properties: 6, inactive: 4, already: 0, sent: 2, failed: 0 }, 'Veneto and the deleted property are not even read');
  assert.deepEqual(w.claims.map(c => [c.property_id, c.month]).sort(), [[U(1), '2026-11-01'], [U(2), '2026-11-01']]);
});

await ok('once per month: a second run the same day (or on the 2nd/3rd) sends nothing', async () => {
  const w = world();
  await quiet(() => T.runTurismaticaReminders(w.deps()));
  const before = w.mails.length;
  const { r } = await quiet(() => T.runTurismaticaReminders(w.deps()));
  const { r: r2 } = await quiet(() => T.runTurismaticaReminders(w.deps({ now: () => at('2026-12-02T04:10:00Z') })));
  assert.equal(w.mails.length, before); assert.equal(r.already, 2); assert.equal(r.sent, 0); assert.equal(r2.already, 2);
});

await ok('not due on the 4th–31st; a failed send releases the claim and is retried on the 2nd, then never again', async () => {
  const w = world();
  for (const d of ['2026-12-04', '2026-12-15', '2026-11-30']) assert.deepEqual((await T.runTurismaticaReminders(w.deps({ now: () => at(d + 'T04:10:00Z') }))), { due: false });
  assert.equal(w.calls.length, 0, 'nothing read when not due');
  let fail = true;
  const { r } = await quiet(() => T.runTurismaticaReminders(w.deps({ send: async (to, s, h) => { if (fail && to.startsWith('ostello')) return { ok: false }; w.mails.push({ to }); return { ok: true }; } })));
  assert.equal(r.failed, 1); assert.equal(r.sent, 1); assert.ok(!w.claims.some(c => c.property_id === U(1)), 'claim released');
  fail = false;
  const { r: r2 } = await quiet(() => T.runTurismaticaReminders(w.deps({ now: () => at('2026-12-02T04:10:00Z'), send: async to => { w.mails.push({ to }); return { ok: true }; } })));
  assert.equal(r2.sent, 1); assert.equal(r2.already, 1);
  const { r: r3 } = await quiet(() => T.runTurismaticaReminders(w.deps({ now: () => at('2026-12-03T04:10:00Z') })));
  assert.equal(r3.sent, 0); assert.equal(r3.already, 2);
});

await ok('Europe/Rome calendar: 30 Nov 23:30 UTC is already 1 Dec in Rome; January reminds December of the year before', async () => {
  assert.equal(T.romeDate(at('2026-11-30T23:30:00Z')), '2026-12-01');
  assert.deepEqual(T.previousMonth('2027-01-01'), { month: '2026-12-01', first: '2026-12-01', last: '2026-12-31' });
  assert.deepEqual(T.previousMonth('2028-03-01'), { month: '2028-02-01', first: '2028-02-01', last: '2028-02-29' });
});

await ok('language: Italian by default, English for host_language en; Export link to the property; no guest data, no counts, no attachment', async () => {
  const w = world();
  await quiet(() => T.runTurismaticaReminders(w.deps()));
  const it = w.mails.find(m => m.to.startsWith('ostello')), en = w.mails.find(m => m.to.startsWith('farm'));
  assert.equal(it.subject, 'WelcomeBnB · Turismatica: i file di novembre 2026 sono pronti');
  assert.match(it.html, /un file per giorno, in ordine di data/); assert.match(it.html, /entro il 5 dicembre/); assert.match(it.html, /Ostello Fittizio/);
  assert.equal(en.subject, 'WelcomeBnB · Turismatica: the November 2026 files are ready');
  assert.match(en.html, /one file per day, in date order/); assert.match(en.html, /by December 5th/);
  assert.match(it.html, new RegExp(`host-console\\.html\\?notify_prop=${U(1)}&amp;open=export`));
  for (const m of [it, en]) { assert.doesNotMatch(m.html, /ROSSI|SECRET|\b[0-9]+ (ospiti|guests)\b/); assert.equal(Object.keys(m).sort().join(), 'html,subject,to'); }
});

await ok('logs: counts only — never an address, a name or guest data', async () => {
  const w = world();
  const { logs } = await quiet(() => T.runTurismaticaReminders(w.deps()));
  const all = logs.join('\n');
  assert.match(all, /\[turismatica-reminder\] \{"month":"2026-11-01","properties":6,"inactive":4,"already":0,"sent":2,"failed":0\}/);
  assert.doesNotMatch(all, /@|Ostello|Farmhouse|ROSSI/);
});

await ok('owner without an address: counted as failed, claim released (no silent «sent»)', async () => {
  const w = world();
  const { r } = await quiet(() => T.runTurismaticaReminders(w.deps({ ownerEmail: async () => null })));
  assert.equal(r.sent, 0); assert.equal(r.failed, 2); assert.equal(w.claims.length, 0);
});

await ok('admin: read lists Umbria properties with the last month; test sends to ONE property owner only, records nothing', async () => {
  const sent = [];
  const get = async p => p.startsWith('properties?region=eq.Umbria') ? [{ id: U(1), name: 'Ostello Fittizio', host_language: 'it' }] : p.startsWith('turismatica_reminders') ? [{ property_id: U(1), month: '2026-11-01', sent_at: '2026-12-01T04:10:01Z' }] : p.startsWith(`properties?id=eq.${U(1)}&region=eq.Umbria`) ? [{ id: U(1), name: 'Ostello Fittizio', owner_id: U(101), host_language: 'it' }] : [];
  const read = await T.handleTurismaticaAction('turismatica_reminder_read', {}, { get });
  assert.deepEqual(read.body.properties, [{ id: U(1), name: 'Ostello Fittizio', language: 'it', last_month: '2026-11-01', last_sent_at: '2026-12-01T04:10:01Z' }]);
  const t = await T.handleTurismaticaAction('turismatica_reminder_test', { property_id: U(1) }, { get, ownerEmail: async () => 'ostello@example.invalid', send: async (to, s) => { sent.push({ to, s }); return { ok: true }; }, now: () => at('2026-12-07T10:00:00Z') });
  assert.equal(t.status, 200); assert.deepEqual(sent.map(x => x.to), ['ostello@example.invalid']); assert.match(sent[0].s, /^\[TEST\] WelcomeBnB · Turismatica: i file di novembre 2026/);
  assert.deepEqual(t.audit, { sent: 1, month: '2026-11-01' }, 'counts only in the audit metadata');
  assert.equal((await T.handleTurismaticaAction('turismatica_reminder_test', { property_id: 'nope' }, { get })).status, 400);
  assert.equal((await T.handleTurismaticaAction('turismatica_reminder_test', { property_id: U(9) }, { get })).status, 404, 'non-Umbria or unknown property refused');
});

await ok('wiring: the daily cron runs it after the AI check and before the calendar sync, capped; admin actions behind the admin check and journalled', async () => {
  const src = fs.readFileSync(new URL('../api/ical-sync.js', import.meta.url), 'utf8');
  const cron = src.slice(src.indexOf('if (CRON_SECRET && token === CRON_SECRET)'), src.indexOf('return await handleCronSync(res);') + 40);
  assert.match(cron, /try \{ await Promise\.race\(\[runTurismaticaReminders\(\), new Promise\(r => setTimeout\(r, 25000\)\)\]\); \}\s*catch/);
  assert.ok(cron.indexOf('runAiModelCheck') < cron.indexOf('runTurismaticaReminders') && cron.indexOf('runTurismaticaReminders') < cron.indexOf('handleCronSync'));
  const admin = fs.readFileSync(new URL('../api/admin-host-health.js', import.meta.url), 'utf8');
  assert.ok(admin.indexOf('const gate = await verifyAdmin(req, deps);') < admin.indexOf("action === 'turismatica_reminder_read'"));
  assert.match(admin, /action === 'turismatica_reminder_test' && !\(await audit\.first\(ev\)\)\) return res\.status\(AUDIT_UNAVAILABLE/);
  const hc = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
  assert.match(hc, /notifyProp && openParam === 'export' && allProperties\.some\(p => p\.id === notifyProp\)/, 'the email link opens Export only for an owned property');
  assert.doesNotMatch(fs.readFileSync(new URL('../api/_turismatica-reminder.js', import.meta.url), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n'), /turismatica\.regione\.umbria\.it/, 'never contacts the Turismatica portal (no upload automation)');
});
console.log(`PASS round81 turismatica reminder: ${passes} checks — Umbria only, last-month activity (test/deleted/draft ignored), once per month with retry of failures, Rome calendar, language, no guest data or address in mails/logs, admin test to one property, cron wiring`);
