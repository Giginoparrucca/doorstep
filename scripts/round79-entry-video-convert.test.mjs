// Round 79 Phase 1 — the actual conversion handler (api/entry-media-convert.js)
// with the REAL ffmpeg (ffmpeg-static) on generated clips, and a fictional
// in-memory Supabase (auth, REST, storage). Fictional data only.
//   HEVC 1080×1920 with a location tag → H.264 720×1280, no location, poster, ready,
//   original deleted · landscape MOV → 1280×720 · junk / 62 s / missing original →
//   failed · other host, read-only host, admin, no token, bad id, photo → refused ·
//   ready → no work · lost claim → 409 · storage outage → claim released ·
//   deleted meanwhile → files removed · ffmpeg missing → claim released.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fictional-service-key';
const FF = createRequire(import.meta.url)('ffmpeg-static');
// The converter under test; ROUND79_CONVERTER may point at the pinned production build.
const CONV = process.env.ROUND79_CONVERTER || FF;
const H = await import('../api/entry-media-convert.js');
const handler = H.default;

const ANNA = '00000000-0000-4000-8000-00000000000a', BRUNO = '00000000-0000-4000-8000-00000000000b', ADMIN = '00000000-0000-4000-8000-00000000000e';
const P = '11111111-1111-4111-8111-111111111111';
const sid = n => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r79-'));
const ff = args => { const r = spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', ...args]); assert.equal(r.status, 0, String(r.stderr)); };
const info = file => spawnSync(FF, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr;

// Fixtures: what phones produce.
const hevc = path.join(tmp, 'hevc.mp4'), mov = path.join(tmp, 'land.mov'), long = path.join(tmp, 'long.mp4'), mpeg4 = path.join(tmp, 'mpeg4.mp4'), mp3a = path.join(tmp, 'mp3.mp4');
ff(['-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30:duration=2', '-f', 'lavfi', '-i', 'sine=f=440:d=2', '-c:v', 'libx265', '-preset', 'ultrafast',
  '-x265-params', 'log-level=error', '-tag:v', 'hvc1', '-c:a', 'aac', '-metadata', 'location=+45.4642+009.1900/', '-metadata', 'title=Fictional Door', '-movflags', '+use_metadata_tags', hevc]);
ff(['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-metadata', 'location=+45.4642+009.1900/', '-f', 'mov', mov]);
ff(['-f', 'lavfi', '-i', 'color=c=blue:size=64x64:rate=5:duration=62', '-c:v', 'libx264', '-preset', 'ultrafast', long]);
// Round 83: a non-phone codec (MPEG-4 Part 2) and an H.264 clip whose audio is not AAC.
ff(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=10:duration=1', '-c:v', 'mpeg4', mpeg4]);
ff(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=10:duration=1', '-f', 'lavfi', '-i', 'sine=f=440:d=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'mp3', '-shortest', mp3a]);
assert.match(info(hevc), /hevc/); assert.match(info(hevc), /location\s*: \+45\.4642/, 'fixture really carries a location');

let passes = 0;
const ok = async (name, fn) => { await fn(); passes++; console.log('  ✓ ' + name); };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });

function world(o = {}) {
  const ext = o.ext || 'mp4', id = o.id || sid(1);
  const step = { id, property_id: P, media_type: o.photo ? 'photo' : 'video', media_status: o.status || 'processing',
    source_path: o.photo ? null : `${P}/${id}-source.${ext}`, convert_started_at: null };
  const store = new Map(), calls = [];
  if (!o.photo && o.file !== null) store.set(step.source_path, o.bytes || fs.readFileSync(o.file || hevc));
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url), method = init.method || 'GET', body = init.body;
    calls.push({ method, path: u.pathname + u.search, body: typeof body === 'string' ? body : undefined });
    if (u.pathname === '/auth/v1/user') {
      const who = { 'Bearer anna': ANNA, 'Bearer bruno': BRUNO, 'Bearer admin': ADMIN, 'Bearer expired': ANNA }[init.headers.Authorization];
      return who ? json({ id: who }) : json({ msg: 'bad jwt' }, 401);
    }
    if (u.pathname === '/rest/v1/property_entry_steps' && method === 'GET') return json(o.noStep || step.gone ? [] : [step]);
    if (u.pathname === '/rest/v1/properties') return json([{ owner_id: ANNA, deleted_at: null }]);
    if (u.pathname === '/rest/v1/rpc/host_can_write') return json(o.readOnly ? false : true);
    if (u.pathname === '/rest/v1/property_entry_steps' && method === 'PATCH') {
      const patch = JSON.parse(body);
      if ('convert_started_at' in patch && Object.keys(patch).length === 1 && patch.convert_started_at) return json(o.lostClaim ? [] : [{ id }]);
      if (patch.media_status === 'ready' && o.deletedMeanwhile) { step.gone = true; return json([]); }
      if (patch.media_status === 'ready' && o.finalPatchDown) return json({ message: 'db down' }, 503);
      if (patch.media_status === 'ready' && o.finishedElsewhere) { Object.assign(step, { media_status: 'ready', source_path: null }); return json([]); }
      Object.assign(step, patch); return json([{ id }]);
    }
    const m = /^\/storage\/v1\/object\/entry-media(?:\/(.+))?$/.exec(u.pathname);
    if (m) {
      const key = m[1] ? decodeURIComponent(m[1]) : null;
      if (method === 'GET') return o.downloadStatus ? new Response('x', { status: o.downloadStatus }) : store.has(key) ? new Response(store.get(key)) : json({ error: 'not found' }, 400);
      if (method === 'POST') { if (o.uploadDown) return json({ error: 'down' }, 503); store.set(key, Buffer.from(body)); return json({ Key: key }); }
      if (method === 'DELETE') { for (const p of JSON.parse(body).prefixes) store.delete(p); return json([]); }
    }
    return json({ error: 'unexpected ' + u.pathname }, 500);
  };
  return { step, store, calls, fetchImpl };
}
async function call(w, o = {}) {
  let status, body;
  const res = { setHeader() {}, status(v) { status = v; return this; }, json(v) { body = v; return this; }, end() { return this; } };
  await handler({ method: o.method || 'POST', headers: { origin: 'https://app.welcomebnb.it', ...(o.token === null ? {} : { authorization: `Bearer ${o.token || 'anna'}` }) },
    body: { step_id: o.stepId === undefined ? w.step.id : o.stepId } }, res, { fetchImpl: w.fetchImpl, ffmpegPath: o.ffmpegPath || CONV });
  return { status, body };
}
const save = (w, key, name) => { const f = path.join(tmp, name); fs.writeFileSync(f, w.store.get(key)); return f; };

await ok('HEVC portrait with a location tag → H.264 720×1280 MP4, no location or title, poster JPEG, step ready, original deleted', async () => {
  const w = world();
  const r = await call(w);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.status, 'ready'); assert.ok(r.body.duration > 1.5 && r.body.duration < 2.5);
  const target = `${P}/${sid(1)}.mp4`, poster = `${P}/${sid(1)}-poster.jpg`;
  assert.deepEqual(w.step.media_status, 'ready'); assert.equal(w.step.media_path, target); assert.equal(w.step.poster_path, poster); assert.equal(w.step.source_path, null); assert.equal(w.step.convert_started_at, null);
  assert.ok(!w.store.has(`${P}/${sid(1)}-source.mp4`), 'original deleted');
  const out = info(save(w, target, 'out1.mp4'));
  assert.match(out, /Video: h264 \(High\)/); assert.match(out, /720x1280/); assert.match(out, /Audio: aac/);
  assert.doesNotMatch(out, /location|45\.4642|Fictional Door/, 'every metadata tag dropped');
  assert.ok(!w.store.get(target).includes('45.4642'), 'not even in the raw bytes');
  const mp4 = w.store.get(target); assert.ok(mp4.indexOf('moov') < mp4.indexOf('mdat'), 'moov first (quick start)');
  assert.deepEqual([...w.store.get(poster).subarray(0, 2)], [0xff, 0xd8], 'poster is a JPEG');
  const ups = w.calls.filter(c => c.method === 'POST' && c.path.startsWith('/storage/'));
  assert.deepEqual(ups.map(c => c.path), [`/storage/v1/object/entry-media/${P}/${sid(1)}.mp4`, `/storage/v1/object/entry-media/${P}/${sid(1)}-poster.jpg`]);
});

await ok('landscape MOV original → 1280×720 MP4', async () => {
  const w = world({ ext: 'mov', file: mov });
  assert.equal((await call(w)).body.status, 'ready');
  const out = info(save(w, `${P}/${sid(1)}.mp4`, 'out2.mp4'));
  assert.match(out, /1280x720/); assert.doesNotMatch(out, /location/);
});

await ok('unreadable file, a 62 s clip, or a missing original → failed, original removed, nothing uploaded', async () => {
  for (const [o, reason] of [[{ bytes: Buffer.from('not a video at all '.repeat(50)) }, 'unreadable'], [{ file: long }, 'too_long'], [{ file: null }, 'source_missing'], [{ file: mpeg4 }, 'unsupported_codec']]) {
    const w = world(o); const r = await call(w);
    assert.equal(r.status, 200); assert.deepEqual(r.body, { status: 'failed', reason });
    assert.equal(w.step.media_status, 'failed'); assert.equal(w.step.source_path, null);
    assert.equal(w.store.size, 0, reason + ': no file left');
    assert.equal(w.calls.filter(c => c.method === 'POST' && c.path.startsWith('/storage/')).length, 0);
  }
});

await ok('refused: no token, bad token, another host, admin, read-only account, bad id, unknown step, photo, GET', async () => {
  const cases = [[{ token: null }, 401], [{ token: 'forged' }, 401], [{ token: 'bruno' }, 403], [{ token: 'admin' }, 403], [{ stepId: 'x' }, 400], [{ method: 'GET' }, 405]];
  for (const [o, code] of cases) { const w = world(); assert.equal((await call(w, o)).status, code, JSON.stringify(o)); assert.equal(w.step.media_status, 'processing'); assert.ok(w.store.has(w.step.source_path), 'original untouched'); }
  assert.equal((await call(world({ readOnly: true }))).status, 403);
  assert.equal((await call(world({ noStep: true }))).status, 404);
  assert.equal((await call(world({ photo: true }))).status, 400);
});

await ok('already ready or failed: answered without any work; a claim held by another run → 409', async () => {
  for (const status of ['ready', 'failed']) {
    const w = world({ status }); const r = await call(w);
    assert.deepEqual(r.body, { status }); assert.equal(w.calls.filter(c => c.method === 'PATCH').length, 0);
  }
  const w = world({ lostClaim: true }); const r = await call(w);
  assert.equal(r.status, 409); assert.equal(w.step.media_status, 'processing'); assert.ok(w.store.has(w.step.source_path));
  const claim = w.calls.find(c => c.method === 'PATCH');
  assert.match(claim.path, /media_status=eq\.processing&or=\(convert_started_at\.is\.null,convert_started_at\.lt\./, 'the claim is conditional (stale after 10 min)');
});

await ok('storage upload outage or missing ffmpeg: claim released, still processing, original kept for a retry', async () => {
  for (const [o, c, code] of [[{ uploadDown: true }, {}, 502], [{}, { ffmpegPath: path.join(tmp, 'no-ffmpeg') }, 500], [{ downloadStatus: 503 }, {}, 502]]) {
    const w = world(o); const r = await call(w, c);
    assert.equal(r.status, code); assert.equal(w.step.media_status, 'processing'); assert.equal(w.step.convert_started_at, null, 'claim released');
    assert.ok(w.store.has(w.step.source_path), 'original kept');
  }
});

await ok('step deleted by the host during conversion: the new files are removed', async () => {
  const w = world({ deletedMeanwhile: true }); const r = await call(w);
  assert.equal(r.status, 410); assert.equal(w.store.size, 0);
});

await ok('Round 83: final database update fails → nothing deleted, claim released, original kept for a retry', async () => {
  const w = world({ finalPatchDown: true }); const r = await call(w);
  assert.equal(r.status, 502); assert.equal(w.step.media_status, 'processing'); assert.equal(w.step.convert_started_at, null, 'claim released');
  assert.ok(w.store.has(w.step.source_path), 'original kept');
  assert.equal(w.calls.filter(c => c.method === 'DELETE').length, 0, 'no storage delete');
});

await ok('Round 83: step still exists but was finished by another run → its files are not touched', async () => {
  const w = world({ finishedElsewhere: true }); const before = new Set(w.store.keys()); const r = await call(w);
  assert.equal(r.status, 409);
  assert.equal(w.calls.filter(c => c.method === 'DELETE').length, 0, 'no storage delete');
  assert.ok(w.store.has(`${P}/${sid(1)}.mp4`), 'published video still there');
  for (const k of before) assert.ok(w.store.has(k));
});

await ok('health check: converter starts (ffmpeg -version) / missing, without auth or any step', async () => {
  const hc = async ffmpegPath => { let status, body; await handler({ method: 'GET', query: { health: '1' }, headers: {} }, { setHeader() {}, status(v) { status = v; return this; }, json(v) { body = v; return this; }, end() { return this; } }, { ffmpegPath, fetchImpl: async () => { throw new Error('no network expected'); } }); return { status, body }; };
  const up = await hc(CONV);
  assert.equal(up.status, 200); assert.equal(up.body.converter, 'present'); assert.match(up.body.version, /^\S+$/, 'the version is reported');
  assert.deepEqual(await hc(path.join(tmp, 'nothing')), { status: 503, body: { converter: 'missing', version: null } });
});

await ok('helpers: duration parsing, fixed ffmpeg arguments (metadata dropped, 60 s cap, even scale)', async () => {
  assert.equal(H.parseDuration('  Duration: 00:01:02.50, start: 0'), 62.5); assert.equal(H.parseDuration('Duration: N/A'), null);
  const a = H.convertArgs('in', 'out').join(' ');
  for (const s of ['-map_metadata -1', '-map_chapters -1', '-c:v libx264', '-pix_fmt yuv420p', '-movflags +faststart', `-t ${H.MAX_SECONDS + 1}`, 'min(1280,iw)', '-2']) assert.ok(a.includes(s), s);
});
await ok('Round 83 hardening: local-file MP4/MOV demuxer only, non-AAC audio dropped, encoder gets no secrets', async () => {
  for (const a of [H.convertArgs('in', 'out'), H.posterArgs('in', 'out', 1)]) {
    const i = a.indexOf('-i'); assert.deepEqual(a.slice(i - 4, i), ['-protocol_whitelist', 'file', '-f', 'mov'], 'guard right before the input');
  }
  assert.ok(H.convertArgs('in', 'out', { audio: false }).includes('-an')); assert.ok(!H.convertArgs('in', 'out').includes('-an'));
  const w = world({ file: mp3a }); assert.equal((await call(w)).body.status, 'ready');
  const out = info(save(w, `${P}/${sid(1)}.mp4`, 'out3.mp4'));
  assert.match(out, /h264/); assert.doesNotMatch(out, /Audio:/, 'mp3 audio dropped, not re-encoded');
  process.env.WBNB_SECRET_PROBE = 'must-not-leak';
  const r = await H.runFfmpeg('/usr/bin/env', [], 5000); delete process.env.WBNB_SECRET_PROBE;
  assert.equal(r.code, 0); assert.doesNotMatch(r.stdout, /must-not-leak|SUPABASE/, 'child environment is empty');
});
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`PASS round79 video conversion (server, real ffmpeg): ${passes} checks — HEVC/MOV converted to H.264 with no metadata and a poster, failures marked, access refused, claim/outage/deletion handled`);
