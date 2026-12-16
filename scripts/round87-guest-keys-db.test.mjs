// Round 87 (audit WBNB-Y011) — duplicate-guest keys that keep every script.
// The real Round 82 migration, then the real Round 87 migration (twice), in PGlite
// (Postgres 17, C locale — the rule uses the built-in pg_c_utf8 collation, so it
// does not depend on the server locale), and the real _guestKeyPart from
// index.html, both against the shared case list
// scripts/fixtures/round87-guest-keys.json. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const { PGlite } = await import('@electric-sql/pglite');
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const r82 = read('supabase/migrations/20261207150000_round82_unique_guests.sql');
const r87 = read('supabase/migrations/20261216120000_round87_guest_keys_any_script.sql');
const cases = JSON.parse(read('scripts/fixtures/round87-guest-keys.json'));
const html = read('index.html');
const ctx = vm.createContext({});
const take = (start, end) => { const a = html.indexOf(start); assert.ok(a >= 0, start); return html.slice(a, html.indexOf(end, a)); };
vm.runInContext(take('const _GUEST_KEY_MAP', 'function _findDuplicateGuest(') + take('function _findDuplicateGuest(', '\n}\n') + '\n}\nthis._guestKeyPart=_guestKeyPart;this._findDuplicateGuest=_findDuplicateGuest;', ctx);
const P = '11111111-1111-4111-8111-111111111111';
const setup = `create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create table public.checkins(id uuid primary key default gen_random_uuid(), property_id uuid, booking_code text, is_test boolean default false,
    deleted_at timestamptz, identity_erased_at timestamptz, surname text, name text, date_of_birth date, document_number text default '');
  grant select, insert, update on public.checkins to authenticated, service_role;`;
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };
const db = new PGlite(); await db.exec(setup); await db.exec(r82); await db.exec(r87); await db.exec(r87);
const ins = (o = {}) => db.query(`insert into public.checkins(property_id, booking_code, surname, name, date_of_birth, document_number)
  values ($1,$2,$3,$4,$5,$6) returning id`, [P, o.b || 'BOOK-1', o.s, o.n, o.dob ?? '1990-05-06', o.doc ?? '']);

await ok(`shared case list: database and page give the expected key for all ${cases.text.length} cases`, async () => {
  for (const [input, want] of cases.text) {
    const got = (await db.query(`select public.guest_key_text($1) k`, [input])).rows[0].k;
    assert.equal(got, want, `database ${JSON.stringify(input)}`);
    assert.equal(ctx._guestKeyPart(input), want, `page ${JSON.stringify(input)}`);
  }
  for (const [a, b] of cases.different) {
    assert.notEqual(ctx._guestKeyPart(a), ctx._guestKeyPart(b), `${a} ≠ ${b}`);
    const r = (await db.query(`select public.guest_key_text($1) = public.guest_key_text($2) same`, [a, b])).rows[0];
    assert.equal(r.same, false, `different scripts / letters never match: ${a} / ${b}`);
  }
});

await ok('keys: name key NULL when a part has no letters (symbols only); document key NULL when empty; immutable; anon cannot call them', async () => {
  const k = (await db.query(`select public.checkin_name_key('Ivanova', 'Анна', '1990-05-06') a, public.checkin_name_key('😀', 'Анна', '1990-05-06') b,
    public.checkin_name_key('Rossi', '---', '1990-05-06') c, public.checkin_name_key('Rossi', 'Pia', null) d, public.checkin_document_key(' --- ') e, public.checkin_document_key('СА 12-3456') f`)).rows[0];
  assert.deepEqual(k, { a: 'ivanova|анна|1990-05-06', b: null, c: null, d: null, e: null, f: 'са123456' });
  const f = (await db.query(`select proname, provolatile v, has_function_privilege('anon', oid, 'execute') anon from pg_proc where proname in ('guest_key_text','checkin_name_key','checkin_document_key') order by 1`)).rows;
  assert.deepEqual(f.map(r => [r.proname, r.v, r.anon]), [['checkin_document_key', 'i', false], ['checkin_name_key', 'i', false], ['guest_key_text', 'i', false]]);
  const idx = (await db.query(`select indexname from pg_indexes where indexname like 'checkins_unique_guest_%' order by 1`)).rows.map(r => r.indexname);
  assert.deepEqual(idx, ['checkins_unique_guest_document', 'checkins_unique_guest_name'], 'same index names (server and host console parse them)');
});

await ok('twins and families written in other scripts are both saved (the WBNB-Y011 bug)', async () => {
  await ins({ s: 'Иванова', n: 'Анна' }); await ins({ s: 'Иванова', n: 'Мария' });
  await ins({ s: '王', n: '伟' }); await ins({ s: '王', n: '芳' });
  await ins({ s: 'Παπαδόπουλος', n: 'Νίκος' }); await ins({ s: 'Παπαδόπουλος', n: 'Γιώργος' });
  await ins({ s: 'Kowalski', n: 'Łukasz', b: 'BOOK-2' }); await ins({ s: 'Kowalski', n: 'Lucas', b: 'BOOK-2' });
});

await ok('real duplicates are still refused, in any script, by name + date of birth and by document', async () => {
  await assert.rejects(ins({ s: 'ИВАНОВА', n: 'анна' }), /checkins_unique_guest_name/);
  await assert.rejects(ins({ s: '王', n: '伟' }), /checkins_unique_guest_name/);
  await assert.rejects(ins({ s: 'ΠΑΠΑΔΟΠΟΥΛΟΣ', n: 'ΝΙΚΟΣ' }), /checkins_unique_guest_name/, 'accents and final sigma');
  await assert.rejects(ins({ s: 'kowalski', n: 'LUKASZ', b: 'BOOK-2' }), /checkins_unique_guest_name/, 'ł = l');
  await ins({ s: 'Müller', n: 'Jörg', doc: 'СА 123456', b: 'BOOK-3' });
  await assert.rejects(ins({ s: 'Other', n: 'Person', doc: 'са-123456', b: 'BOOK-3' }), /checkins_unique_guest_document/);
  await ins({ s: 'Third', n: 'Person', doc: 'CA 123456', b: 'BOOK-3' }); // Latin CA ≠ Cyrillic СА: no transliteration
});

await ok('a name with only symbols skips the name check; the document check still applies', async () => {
  await ins({ s: '😀', n: '😀', doc: 'X1', b: 'BOOK-4' }); await ins({ s: '😀', n: '😀', doc: 'X2', b: 'BOOK-4' });
  await assert.rejects(ins({ s: '😀', n: '😀', doc: 'x-1', b: 'BOOK-4' }), /checkins_unique_guest_document/);
});

await ok('the page check gives the same answer as the database for the same pairs', async () => {
  const D = (a, b) => ctx._findDuplicateGuest(a, [b]);
  assert.ok(D({ surname: 'ИВАНОВА', name: 'анна', date_of_birth: '1990-05-06' }, { surname: 'Иванова', name: 'Анна', date_of_birth: '1990-05-06' }));
  assert.ok(!D({ surname: 'Иванова', name: 'Мария', date_of_birth: '1990-05-06' }, { surname: 'Иванова', name: 'Анна', date_of_birth: '1990-05-06' }), 'twins');
  assert.ok(!D({ surname: '😀', name: '😀', date_of_birth: '1990-05-06' }, { surname: '😀', name: '😀', date_of_birth: '1990-05-06' }), 'symbols: no name check');
  assert.ok(D({ surname: 'A', name: 'B', document_number: 'са-123456' }, { surname: 'C', name: 'D', document_number: 'СА 123456' }), 'document');
});

await ok('the migration refuses to run when today\'s data would clash under the new rule, and changes nothing', async () => {
  const d2 = new PGlite(); await d2.exec(setup); await d2.exec(r82);
  // Allowed by Round 82 (ł was dropped: «ukasz» vs «lukasz»), one person under Round 87.
  await d2.exec(`insert into public.checkins(property_id, booking_code, surname, name, date_of_birth) values ('${P}','B','Nowak','Łukasz','2000-01-01'),('${P}','B','Nowak','Lukasz','2000-01-01')`);
  const before = (await d2.query(`select indexname, indexdef from pg_indexes where indexname like 'checkins_unique_guest_%' order by 1`)).rows;
  await assert.rejects(d2.exec(r87)); await d2.exec('ROLLBACK').catch(() => {});
  assert.deepEqual((await d2.query(`select indexname, indexdef from pg_indexes where indexname like 'checkins_unique_guest_%' order by 1`)).rows, before, 'Round 82 indexes untouched');
  assert.equal((await d2.query(`select count(*)::int n from public.checkins`)).rows[0].n, 2, 'nothing deleted');
  assert.equal((await d2.query(`select public.checkin_name_key('Nowak','Łukasz','2000-01-01') k`)).rows[0].k, 'nowak|ukasz|2000-01-01', 'old key function still in place');
  // The guard's own message, run alone after the helper:
  const helper = r87.slice(r87.indexOf('CREATE OR REPLACE FUNCTION public.guest_key_text'), r87.indexOf('COMMENT ON FUNCTION public.guest_key_text'));
  const guard = r87.slice(r87.indexOf('DO $$'), r87.indexOf('DROP INDEX IF EXISTS'));
  await d2.exec(helper);
  await assert.rejects(d2.exec(guard), /round87: 1 live guest group\(s\) would clash under the new rule; nothing changed/);
});
console.log(`PASS round87 guest keys (database + page): ${passes} checks — every script kept, page == database on the shared list, twins saved, real duplicates refused, symbols-only skip the name check, clash check fails safe`);
