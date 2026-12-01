// Round 79 Phase 1 — server video conversion columns, guard and purge.
// The real Round 78 migration, then the real Round 79 migration twice, in
// PGlite on stand-ins of the production tables/functions. Host writes are made
// AS THE REAL `authenticated` HOST (role + JWT subject); server writes as the
// real `service_role`. Fictional data only.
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
await db.exec(read(MIG));
const MIG79 = 'supabase/migrations/20261201120000_round79_entry_video_conversion.sql';
const sql79 = read(MIG79); await db.exec(sql79); await db.exec(sql79);

let passes = 0;
const ok = async (name, fn) => { await fn(); passes++; console.log('  ✓ ' + name); };
const as = (role, uid, q, params = []) => db.transaction(async tx => {
  await tx.exec(`set local role ${role}`);
  if (uid) await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
  return tx.query(q, params);
});
const id = n => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`;
const rows = async q => (await db.query(q)).rows;
const INS = `insert into public.property_entry_steps(id, property_id, room_id, position, media_type, media_path, poster_path, source_path, caption_it, caption_en)
  values ($1,$2,null,$3,$4,$5,$6,$7,'IT','EN') returning id, media_status, media_path, poster_path, source_path`;
const video = (sid, pos, extra = {}) => [sid, P, pos, 'video', extra.media || `${P}/${sid}.mov`, extra.poster === undefined ? `${P}/${sid}-poster.jpg` : extra.poster, extra.source === undefined ? `${P}/${sid}-source.mov` : extra.source];
const step = async sid => (await rows(`select media_status, media_path, poster_path, source_path, convert_started_at from public.property_entry_steps where id = '${sid}'`))[0];

await ok('migration runs twice; existing photo rows are ready; new columns exist', async () => {
  const cols = (await rows(`select column_name, column_default, is_nullable from information_schema.columns where table_name = 'property_entry_steps' and column_name in ('media_status','source_path','convert_started_at') order by 1`));
  assert.deepEqual(cols.map(c => c.column_name), ['convert_started_at', 'media_status', 'source_path']);
  assert.match(cols.find(c => c.column_name === 'media_status').column_default, /'ready'/);
  const r = await as('authenticated', ANNA, INS, [id(1), P, 1, 'photo', `${P}/${id(1)}.jpg`, null, null]);
  assert.equal(r.rows[0].media_status, 'ready', 'a photo is ready at once');
});

await ok('a host video is forced to processing, with the fixed .mp4 target and no poster (whatever the host sends)', async () => {
  const r = (await as('authenticated', ANNA, INS, video(id(2), 2))).rows[0];
  assert.deepEqual(r, { id: id(2), media_status: 'processing', media_path: `${P}/${id(2)}.mp4`, poster_path: null, source_path: `${P}/${id(2)}-source.mov` });
  const sneaky = (await as('authenticated', ANNA, `insert into public.property_entry_steps(id, property_id, position, media_type, media_path, source_path, media_status, convert_started_at)
    values ($1,$2,3,'video',$3,$4,'ready', now()) returning media_status, convert_started_at`, [id(3), P, `${P}/${id(3)}.mp4`, `${P}/${id(3)}-source.mp4`])).rows[0];
  assert.deepEqual(sneaky, { media_status: 'processing', convert_started_at: null }, 'the host cannot insert a ready video or a claim');
});

await ok('a video needs its original; the original name is fixed by the row; photos cannot carry one', async () => {
  await assert.rejects(as('authenticated', ANNA, INS, video(id(4), 4, { source: null })), /property_entry_steps_media_status/, 'no original');
  await assert.rejects(as('authenticated', ANNA, INS, video(id(5), 4, { source: `${PB}/${id(5)}-source.mov` })), /property_entry_steps_source_path/, "another property's path");
  await assert.rejects(as('authenticated', ANNA, INS, video(id(6), 4, { source: `${P}/${id(6)}-source.webm` })), /property_entry_steps_source_path/, 'other extension');
  const photoWithSource = (await as('authenticated', ANNA, INS, [id(7), P, 4, 'photo', `${P}/${id(7)}.jpg`, null, `${P}/${id(7)}-source.mp4`])).rows[0];
  assert.equal(photoWithSource.source_path, null, 'a photo never keeps an original');
  await assert.rejects(db.query(`update public.property_entry_steps set media_status = 'processing' where id = '${id(1)}'`), /property_entry_steps_media_status/, 'a photo is always ready');
});

await ok('the host cannot change status, original, claim or media on update; captions, order and room still work', async () => {
  for (const set of [`media_status = 'ready'`, `media_status = 'failed'`, `source_path = null`, `convert_started_at = now()`, `poster_path = '${P}/${id(2)}-poster.jpg'`, `media_path = '${P}/${id(2)}.mov'`, `media_type = 'photo'`])
    await assert.rejects(as('authenticated', ANNA, `update public.property_entry_steps set ${set} where id = '${id(2)}'`), /entry_step_media_server_only/, set);
  const r = await as('authenticated', ANNA, `update public.property_entry_steps set caption_en = 'Blue door', position = 5, room_id = '${R1}' where id = '${id(2)}' returning id`);
  assert.equal(r.rows.length, 1);
  assert.equal((await step(id(2))).media_status, 'processing');
});

await ok('the server (service_role) claims, marks ready with a poster, and clearing the original queues it for purge', async () => {
  const claim = await as('service_role', null, `update public.property_entry_steps set convert_started_at = now()
    where id = $1 and media_status = 'processing' and (convert_started_at is null or convert_started_at < now() - interval '10 minutes') returning id`, [id(2)]);
  assert.equal(claim.rows.length, 1, 'first claim wins');
  const again = await as('service_role', null, `update public.property_entry_steps set convert_started_at = now()
    where id = $1 and media_status = 'processing' and (convert_started_at is null or convert_started_at < now() - interval '10 minutes') returning id`, [id(2)]);
  assert.equal(again.rows.length, 0, 'a second claim within 10 minutes gets nothing');
  await as('service_role', null, `update public.property_entry_steps set media_status = 'ready', source_path = null, convert_started_at = null, poster_path = $2 where id = $1`, [id(2), `${P}/${id(2)}-poster.jpg`]);
  assert.deepEqual(await step(id(2)), { media_status: 'ready', media_path: `${P}/${id(2)}.mp4`, poster_path: `${P}/${id(2)}-poster.jpg`, source_path: null, convert_started_at: null });
  assert.equal((await rows(`select count(*)::int n from public.storage_purge_queue where path = '${P}/${id(2)}-source.mov' and bucket = 'entry-media' and reason = 'entry_step_removed'`))[0].n, 1, 'original queued');
});

await ok('a failed conversion and deleting a step still waiting for conversion both purge the original', async () => {
  await as('service_role', null, `update public.property_entry_steps set media_status = 'failed', source_path = null where id = $1`, [id(3)]);
  assert.equal((await rows(`select count(*)::int n from public.storage_purge_queue where path = '${P}/${id(3)}-source.mp4'`))[0].n, 1);
  await as('authenticated', ANNA, INS, video(id(8), 6));
  assert.equal((await as('authenticated', ANNA, `delete from public.property_entry_steps where id = $1 returning id`, [id(8)])).rows.length, 1);
  const q = (await rows(`select path from public.storage_purge_queue where path like '%${id(8)}%' order by path`)).map(r => r.path);
  assert.deepEqual(q, [`${P}/${id(8)}-source.mov`, `${P}/${id(8)}.mp4`], 'original and target queued (no poster yet)');
});

await ok('another host, a read-only host and anon cannot write steps; admin reads only', async () => {
  await assert.rejects(as('authenticated', BRUNO, INS, video(id(9), 7)), /row-level security/);
  await assert.rejects(as('authenticated', EXPIRED, `insert into public.property_entry_steps(id, property_id, position, media_type, media_path, source_path) values ($1,$2,1,'video',$3,$4)`, [id(10), PX, `${PX}/${id(10)}.mp4`, `${PX}/${id(10)}-source.mp4`]), /row-level security/);
  await assert.rejects(as('anon', null, `select * from public.property_entry_steps`), /permission denied/);
  assert.equal((await as('authenticated', BRUNO, `update public.property_entry_steps set caption_en = 'x' where id = '${id(2)}' returning id`)).rows.length, 0);
  assert.ok((await as('authenticated', ADMIN, `select id from public.property_entry_steps`)).rows.length >= 3);
});

await ok('storage: the host may upload {step}-source.mp4|.mov in their own property only; other names still refused', async () => {
  const put = (uid, name) => as('authenticated', uid, `insert into storage.objects(bucket_id, name) values ('entry-media', $1) returning id`, [name]);
  for (const ext of ['mp4', 'mov']) assert.equal((await put(ANNA, `${P}/${id(20)}-source.${ext}`)).rows.length, 1, ext);
  for (const bad of [`${P}/${id(20)}-source.webm`, `${P}/${id(20)}-src.mp4`, `${P}/${id(20)}-source.mp4.exe`, `${P}/../${id(20)}-source.mp4`])
    await assert.rejects(put(ANNA, bad), /row-level security/, bad);
  await assert.rejects(put(BRUNO, `${P}/${id(21)}-source.mp4`), /row-level security/, "into Anna's property");
  await assert.rejects(put(EXPIRED, `${PX}/${id(22)}-source.mp4`), /row-level security/, 'read-only host');
});

await ok('the status trigger is not callable and runs as the caller (security invoker)', async () => {
  const f = (await rows(`select prosecdef, proconfig from pg_proc where proname = 'property_entry_steps_media_status'`))[0];
  assert.equal(f.prosecdef, false); assert.deepEqual(f.proconfig, ['search_path=pg_catalog']);
  assert.equal((await rows(`select has_function_privilege('authenticated', 'public.property_entry_steps_media_status()', 'EXECUTE') a`))[0].a, false);
});

console.log(`PASS round79 entry video conversion (database): ${passes} checks — host videos forced to processing, server-only status/original/claim, one claim at a time, originals purged, storage names, RLS unchanged`);
