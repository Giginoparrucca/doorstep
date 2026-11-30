// Round 78 Phase 1 — property_entry_steps + private bucket entry-media.
// The real migration runs twice in PGlite on stand-ins of the production
// tables/functions. Writes are made AS THE REAL `authenticated` HOST (role +
// JWT subject), never as service role, so a missing GRANT shows up as an
// error or 0 rows. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const { PGlite } = await import('@electric-sql/pglite');
const MIG = 'supabase/migrations/20261130120000_round78_entry_steps.sql';

const ANNA = '00000000-0000-4000-8000-00000000000a', BRUNO = '00000000-0000-4000-8000-00000000000b',
  EXPIRED = '00000000-0000-4000-8000-00000000000c', ADMIN = '00000000-0000-4000-8000-00000000000e';
const P = '11111111-1111-4111-8111-111111111111', PB = '22222222-2222-4222-8222-222222222222', PX = '33333333-3333-4333-8333-333333333333';
const R1 = 'aaaaaaaa-0000-4000-8000-000000000001', R2 = 'aaaaaaaa-0000-4000-8000-000000000002', RB = 'bbbbbbbb-0000-4000-8000-000000000001';
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create schema auth; grant usage on schema auth to anon, authenticated, service_role;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  create table public.properties(id uuid primary key, owner_id uuid, name text, deleted_at timestamptz);
  create table public.property_rooms(id uuid primary key, property_id uuid not null references public.properties(id) on delete cascade, name text, deleted_at timestamptz);
  create table public.storage_purge_queue(id bigserial primary key, bucket text not null, path text not null, reason text not null, queued_at timestamptz default now(),
    attempts int default 0, last_error text, unique (bucket, path),
    constraint storage_purge_queue_bucket_check check ((bucket = 'documents') or (bucket = 'receipts' and reason = 'receipt_5y')));
  grant select, insert, update, delete on public.properties, public.property_rooms to authenticated;
  create function public.is_admin() returns boolean language sql stable security definer as $$ select auth.uid() = '${ADMIN}'::uuid $$;
  create function public.host_can_write(u uuid) returns boolean language sql stable security definer as $$ select u is distinct from '${EXPIRED}'::uuid $$;
  grant execute on function public.is_admin(), public.host_can_write(uuid) to authenticated;
  create schema storage; grant usage on schema storage to anon, authenticated, service_role;
  create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects(id bigserial primary key, bucket_id text, name text, owner uuid);
  alter table storage.objects enable row level security;
  grant select, insert, update, delete on storage.objects to anon, authenticated; grant usage on sequence storage.objects_id_seq to anon, authenticated;
  insert into public.properties values ('${P}', '${ANNA}', 'Casa Fittizia', null), ('${PB}', '${BRUNO}', 'Bruno B&B', null), ('${PX}', '${EXPIRED}', 'Scaduta', null);
  insert into public.property_rooms values ('${R1}', '${P}', 'Camera Blu', null), ('${R2}', '${P}', 'Camera Rossa', null), ('${RB}', '${PB}', 'Bruno 1', null);`);
const sql = read(MIG); await db.exec(sql); await db.exec(sql);

let passes = 0;
const ok = async (name, fn) => { await fn(); passes++; console.log('  ✓ ' + name); };
const as = (role, uid, q, params = []) => db.transaction(async tx => {
  await tx.exec(`set local role ${role}`);
  if (uid) await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
  return tx.query(q, params);
});
const id = n => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`;
const photo = (prop, sid, room = null, pos = 1) => [sid, prop, room, pos, 'photo', `${prop}/${sid}.jpg`, null, 'Il cancello verde', 'The green gate'];
const INS = `insert into public.property_entry_steps(id, property_id, room_id, position, media_type, media_path, poster_path, caption_it, caption_en)
  values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`;
const rows = async q => (await db.query(q)).rows;

await ok('migration runs twice; RLS on; anon has no privilege; authenticated has exactly SELECT/INSERT/UPDATE/DELETE', async () => {
  assert.equal((await rows(`select relrowsecurity r from pg_class where relname='property_entry_steps'`))[0].r, true);
  for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
    assert.equal((await rows(`select has_table_privilege('authenticated','public.property_entry_steps','${p}') a`))[0].a, true, 'authenticated ' + p);
    assert.equal((await rows(`select has_table_privilege('anon','public.property_entry_steps','${p}') a`))[0].a, false, 'anon ' + p);
  }
  assert.equal((await rows(`select has_table_privilege('authenticated','public.property_entry_steps','TRUNCATE') a`))[0].a, false, 'no TRUNCATE');
  for (const f of ['property_entry_steps_guard()', 'property_entry_steps_queue_files()', 'property_rooms_drop_entry_steps()'])
    for (const role of ['anon', 'authenticated']) assert.equal((await rows(`select has_function_privilege('${role}','public.${f}','EXECUTE') a`))[0].a, false, role + ' ' + f);
});

await ok('the owner writes as authenticated: insert returns the row, read, edit caption, reorder', async () => {
  const r = await as('authenticated', ANNA, INS, photo(P, id(1)));
  assert.equal(r.rows.length, 1, 'insert really wrote a row (no silent 0-row write)');
  assert.equal((await as('authenticated', ANNA, `select count(*)::int n from public.property_entry_steps`)).rows[0].n, 1);
  const u = await as('authenticated', ANNA, `update public.property_entry_steps set caption_en = 'Push hard', position = 2 where id = $1 returning id`, [id(1)]);
  assert.equal(u.rows.length, 1, 'update wrote a row');
});

await ok('another host sees nothing and changes nothing; anon is refused outright', async () => {
  assert.equal((await as('authenticated', BRUNO, `select count(*)::int n from public.property_entry_steps`)).rows[0].n, 0);
  await assert.rejects(as('authenticated', BRUNO, INS, photo(P, id(2))), /row-level security/, 'cannot add to a property not owned');
  assert.equal((await as('authenticated', BRUNO, `update public.property_entry_steps set caption_it = 'x' returning id`)).rows.length, 0);
  assert.equal((await as('authenticated', BRUNO, `delete from public.property_entry_steps returning id`)).rows.length, 0);
  await assert.rejects(as('anon', null, `select * from public.property_entry_steps`), /permission denied/);
  await assert.rejects(as('anon', null, INS, photo(P, id(3))), /permission denied/);
});

await ok('a read-only (expired) account cannot write; the admin can read but not write', async () => {
  await assert.rejects(as('authenticated', EXPIRED, INS, photo(PX, id(4))), /row-level security/);
  assert.equal((await as('authenticated', ADMIN, `select count(*)::int n from public.property_entry_steps`)).rows[0].n, 1, 'admin reads');
  await assert.rejects(as('authenticated', ADMIN, INS, photo(P, id(5))), /row-level security/, 'admin does not write');
});

await ok('paths are fixed by property and step; a poster only for a video; captions single-line, ≤ 200', async () => {
  await assert.rejects(as('authenticated', ANNA, INS, [id(6), P, null, 1, 'photo', `${PB}/${id(6)}.jpg`, null, null, null]), /media_path/, 'another property folder');
  await assert.rejects(as('authenticated', ANNA, INS, [id(6), P, null, 1, 'photo', `${P}/${id(1)}.jpg`, null, null, null]), /media_path/, 'another step file');
  await assert.rejects(as('authenticated', ANNA, INS, [id(6), P, null, 1, 'photo', `${P}/${id(6)}.jpg`, `${P}/${id(6)}-poster.jpg`, null, null]), /poster_path/);
  await assert.rejects(as('authenticated', ANNA, INS, [id(6), P, null, 1, 'photo', `${P}/${id(6)}.jpg`, null, 'riga 1\nriga 2', null]), /caption_it/);
  await assert.rejects(as('authenticated', ANNA, INS, [id(6), P, null, 1, 'photo', `${P}/${id(6)}.jpg`, null, 'x'.repeat(201), null]), /caption_it/);
  const v = await as('authenticated', ANNA, INS, [id(7), P, null, 2, 'video', `${P}/${id(7)}.mp4`, `${P}/${id(7)}-poster.jpg`, 'Il portone', null]);
  assert.equal(v.rows.length, 1, 'video with poster');
  await assert.rejects(as('authenticated', ANNA, `update public.property_entry_steps set property_id = '${PB}' where id = '${id(7)}'`), /immutable|row-level/);
});

await ok('limits: 10 shared, 5 per room; a room of another property or a deleted room is refused', async () => {
  for (let n = 3; n <= 10; n++) await as('authenticated', ANNA, INS, photo(P, id(100 + n), null, n));
  await assert.rejects(as('authenticated', ANNA, INS, photo(P, id(111), null, 11)), /entry_steps_limit_shared/, '11th shared step');
  for (let n = 1; n <= 5; n++) await as('authenticated', ANNA, INS, photo(P, id(200 + n), R1, n));
  await assert.rejects(as('authenticated', ANNA, INS, photo(P, id(206), R1, 6)), /entry_steps_limit_room/, '6th step of a room');
  assert.equal((await as('authenticated', ANNA, INS, photo(P, id(301), R2, 1))).rows.length, 1, 'the other room has its own 5');
  await assert.rejects(as('authenticated', ANNA, INS, photo(P, id(302), RB, 1)), /entry_step_room_not_in_property/, "Bruno's room");
  await db.query(`update public.property_rooms set deleted_at = now() where id = $1`, [R2]);
  await assert.rejects(as('authenticated', ANNA, INS, photo(P, id(303), R2, 2)), /entry_step_room_not_in_property/, 'deleted room');
  await assert.rejects(as('authenticated', ANNA, `update public.property_entry_steps set room_id = '${R1}' where id = '${id(103)}'`), /entry_steps_limit_room/, 'moving into a full room');
});

await ok('a deleted room took its steps and queued their files', async () => {
  assert.equal((await rows(`select count(*)::int n from public.property_entry_steps where room_id = '${R2}'`))[0].n, 0);
  assert.deepEqual((await rows(`select bucket, path, reason from public.storage_purge_queue where path like '%${id(301)}%'`)),
    [{ bucket: 'entry-media', path: `${P}/${id(301)}.jpg`, reason: 'entry_step_removed' }]);
});

await ok('deleting or replacing a step queues the files; the host cannot touch the queue', async () => {
  assert.equal((await as('authenticated', ANNA, `delete from public.property_entry_steps where id = $1 returning id`, [id(7)])).rows.length, 1);
  const q = (await rows(`select path from public.storage_purge_queue where path like '%${id(7)}%' order by path`)).map(r => r.path);
  assert.deepEqual(q, [`${P}/${id(7)}-poster.jpg`, `${P}/${id(7)}.mp4`], 'video and poster queued');
  await as('authenticated', ANNA, `update public.property_entry_steps set media_type = 'video', media_path = '${P}/${id(1)}.mov' where id = '${id(1)}'`);
  assert.equal((await rows(`select count(*)::int n from public.storage_purge_queue where path = '${P}/${id(1)}.jpg'`))[0].n, 1, 'replaced photo queued');
  await assert.rejects(as('authenticated', ANNA, `select * from public.storage_purge_queue`), /permission denied/);
});

await ok('deleting the property cascades: every step file is queued', async () => {
  const before = (await rows(`select count(*)::int n from public.property_entry_steps where property_id = '${P}'`))[0].n;
  assert.ok(before > 10);
  await db.query(`delete from public.properties where id = $1`, [P]);
  assert.equal((await rows(`select count(*)::int n from public.property_entry_steps`))[0].n, 0);
  assert.ok((await rows(`select count(*)::int n from public.storage_purge_queue where bucket = 'entry-media'`))[0].n >= before);
  await assert.rejects(db.query(`insert into public.storage_purge_queue(bucket, path, reason) values ('entry-media', 'x', 'dsar')`), /bucket_check/, 'only the step reason');
  await assert.rejects(db.query(`insert into public.storage_purge_queue(bucket, path, reason) values ('property-images', 'x', 'entry_step_removed')`), /bucket_check/);
  await db.query(`insert into public.storage_purge_queue(bucket, path, reason) values ('documents', 'id-photos/x', 'photo_7d'), ('receipts', 'r/x', 'receipt_5y')`);
});

await ok('bucket entry-media: private, 50 MB, JPEG/MP4/MOV only', async () => {
  assert.deepEqual(await rows(`select public, file_size_limit::int l, allowed_mime_types m from storage.buckets where id = 'entry-media'`),
    [{ public: false, l: 52428800, m: ['image/jpeg', 'video/mp4', 'video/quicktime'] }]);
});

await ok('storage: owner uploads/reads/deletes only own property files with valid names; others and anon cannot', async () => {
  await db.query(`insert into public.properties values ('${P}', '${ANNA}', 'Casa Fittizia', null)`);
  const obj = `${P}/${id(1)}.jpg`;
  assert.equal((await as('authenticated', ANNA, `insert into storage.objects(bucket_id, name) values ('entry-media', $1) returning id`, [obj])).rows.length, 1);
  await as('authenticated', ANNA, `insert into storage.objects(bucket_id, name) values ('entry-media', $1)`, [`${P}/${id(1)}-poster.jpg`]);
  for (const bad of [`${P}/evil.html`, `${P}/${id(1)}.png`, `${P}/../${PB}/${id(1)}.jpg`, `${id(1)}.jpg`])
    await assert.rejects(as('authenticated', ANNA, `insert into storage.objects(bucket_id, name) values ('entry-media', $1)`, [bad]), /row-level security/, 'bad name ' + bad);
  await assert.rejects(as('authenticated', BRUNO, `insert into storage.objects(bucket_id, name) values ('entry-media', $1)`, [`${P}/${id(9)}.jpg`]), /row-level security/, "into Anna's folder");
  await assert.rejects(as('anon', null, `insert into storage.objects(bucket_id, name) values ('entry-media', $1)`, [`${P}/${id(9)}.jpg`]), /row-level security/);
  assert.equal((await as('anon', null, `select count(*)::int n from storage.objects where bucket_id = 'entry-media'`)).rows[0].n, 0, 'anon reads nothing');
  assert.equal((await as('authenticated', BRUNO, `select count(*)::int n from storage.objects where bucket_id = 'entry-media'`)).rows[0].n, 0, 'another host reads nothing');
  assert.equal((await as('authenticated', ANNA, `select count(*)::int n from storage.objects where bucket_id = 'entry-media'`)).rows[0].n, 2);
  assert.equal((await as('authenticated', ADMIN, `select count(*)::int n from storage.objects where bucket_id = 'entry-media'`)).rows[0].n, 2, 'admin reads');
  assert.equal((await as('authenticated', BRUNO, `delete from storage.objects where bucket_id = 'entry-media' returning id`)).rows.length, 0);
  await assert.rejects(as('authenticated', EXPIRED, `insert into storage.objects(bucket_id, name) values ('entry-media', $1)`, [`${PX}/${id(9)}.jpg`]), /row-level security/, 'read-only account');
  assert.equal((await as('authenticated', ANNA, `delete from storage.objects where name = $1 returning id`, [obj])).rows.length, 1);
});

// ── purge worker accepts entry-media only with the step reason ─────────
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'fictional-service-key-long-enough-for-tests';
const { runStoragePurgePass, purgeQueueRowAllowed } = await import('../api/send-arrival-reminders.js');
await ok('the purge worker removes queued step files (and nothing else from entry-media)', async () => {
  assert.equal(purgeQueueRowAllowed({ bucket: 'entry-media', path: 'a', reason: 'entry_step_removed' }), true);
  assert.equal(purgeQueueRowAllowed({ bucket: 'entry-media', path: 'a', reason: 'dsar' }), false);
  const calls = [];
  const out = await runStoragePurgePass(false, null, {
    get: async q => { assert.match(q, /bucket=in\.\(documents,receipts,entry-media\)/); return [{ id: 1, bucket: 'entry-media', path: `${P}/${id(1)}.jpg`, reason: 'entry_step_removed', attempts: 0 }, { id: 2, bucket: 'entry-media', path: 'x', reason: 'other', attempts: 0 }]; },
    del: async () => {}, bump: async () => {},
    fetch: async (url, init) => { calls.push([url, JSON.parse(init.body)]); return new Response('{}'); } });
  assert.equal(out.deleted, 1);
  assert.equal(calls.length, 1); assert.match(calls[0][0], /\/storage\/v1\/object\/entry-media$/); assert.deepEqual(calls[0][1], { prefixes: [`${P}/${id(1)}.jpg`] });
});
console.log(`PASS round78 entry steps (DB): ${passes} checks — RLS + explicit grants as the real authenticated host, other host/anon/read-only/admin, fixed paths, limits 10+5, room/property deletion and replacement queue files, private bucket, storage policies, purge worker`);
