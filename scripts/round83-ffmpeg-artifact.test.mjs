// Round 83 Phase 2 — the build step that installs the pinned FFmpeg
// (scripts/fetch-ffmpeg.mjs). A fictional small archive stands in for the real
// one: a shell script that prints an ffmpeg-style version line. Checks: every
// checksum is enforced (part, archive, binary), the version is checked, the
// service key is sent only to the configured Supabase, nothing is installed on
// any failure, and the real manifest is well-formed and matches the bundle config.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fetchFfmpeg } from './fetch-ffmpeg.mjs';
import { FFMPEG_ARTIFACT } from '../lib/ffmpeg-artifact.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r83-ff-'));
let passes = 0;
const ok = async (name, fn) => { await fn(); passes++; console.log('  ✓ ' + name); };

// Fictional archive: fake-1.0/bin/ffmpeg printing a version line.
const src = path.join(tmp, 'src'), dir = path.join(src, 'fake-1.0', 'bin');
fs.mkdirSync(dir, { recursive: true });
const script = '#!/bin/sh\necho "ffmpeg version n9.9.9-fictional Copyright (c) test"\n';
fs.writeFileSync(path.join(dir, 'ffmpeg'), script, { mode: 0o755 });
const tarFile = path.join(tmp, 'fake.tar.xz');
execFileSync('tar', ['-cJf', tarFile, '-C', src, 'fake-1.0']);
const archive = fs.readFileSync(tarFile), cut = Math.floor(archive.length / 2);
const parts = [archive.subarray(0, cut), archive.subarray(cut)];
const manifest = {
  bucket: 'build-artifacts', prefix: 'ffmpeg/fake/',
  parts: parts.map((b, i) => ({ name: `part-0${i}`, size: b.length, sha256: sha(b) })),
  archiveSha256: sha(archive), archiveSize: archive.length,
  binaryPathInArchive: 'fake-1.0/bin/ffmpeg', binarySha256: sha(Buffer.from(script)),
  version: 'n9.9.9', vendorPath: 'vendor/ffmpeg/ffmpeg',
};
const SUPA = 'https://fictional.supabase.test';
function transport(o = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const i = manifest.parts.findIndex(p => url === `${SUPA}/storage/v1/object/build-artifacts/ffmpeg/fake/${p.name}`);
    if (i < 0 || o.status) return new Response('no', { status: o.status || 404 });
    let b = Buffer.from(parts[i]); if (o.corrupt === i) b[10] ^= 0xff;
    return new Response(b);
  };
  return { calls, fetchImpl };
}
const run = async (o = {}, m = manifest) => {
  const root = fs.mkdtempSync(path.join(tmp, 'root-'));
  const t = transport(o);
  let err = null, result = null;
  try { result = await fetchFfmpeg({ manifest: m, root, supabaseUrl: SUPA, serviceKey: o.key || 'fictional-service-key', fetchImpl: t.fetchImpl, log() {} }); }
  catch (e) { err = e; }
  return { root, err, result, calls: t.calls, installed: fs.existsSync(path.join(root, 'vendor/ffmpeg/ffmpeg')) };
};

await ok('verified archive → binary installed executable at vendor/ffmpeg/ffmpeg, version checked', async () => {
  const r = await run();
  assert.equal(r.err, null, r.err && r.err.message); assert.ok(r.installed);
  const st = fs.statSync(r.result.path); assert.equal(st.mode & 0o777, 0o755);
  assert.match(r.result.version, /n9\.9\.9-fictional/);
  assert.equal(r.calls.length, 2);
  for (const c of r.calls) { assert.ok(c.url.startsWith(SUPA + '/storage/v1/object/build-artifacts/')); assert.equal(c.headers.apikey, 'fictional-service-key'); assert.equal(c.headers.Authorization, 'Bearer fictional-service-key'); }
});

await ok('new-style secret key: sent as apikey only', async () => {
  const r = await run({ key: 'sb_secret_fictional' });
  assert.equal(r.err, null); for (const c of r.calls) { assert.equal(c.headers.apikey, 'sb_secret_fictional'); assert.equal(c.headers.Authorization, undefined); }
});

await ok('refused, nothing installed: missing key, HTTP error, corrupted part, wrong archive/binary checksum, wrong version', async () => {
  const cases = [
    [{ key: '' }, {}, /service key are required/],
    [{ status: 403 }, {}, /HTTP 403/],
    [{ corrupt: 1 }, {}, /part-01 checksum mismatch/],
    [{}, { archiveSha256: '0'.repeat(64) }, /archive checksum mismatch/],
    [{}, { binarySha256: '0'.repeat(64) }, /binary checksum mismatch/],
    [{}, { version: 'n8.1' }, /unexpected version/],
  ];
  for (const [o, mm, re] of cases) {
    const r = o.key === '' ? await (async () => { const root = fs.mkdtempSync(path.join(tmp, 'root-')); try { await fetchFfmpeg({ manifest, root, supabaseUrl: SUPA, serviceKey: '', fetchImpl: async () => { throw new Error('no fetch'); } }); return { err: null }; } catch (e) { return { err: e, installed: fs.existsSync(path.join(root, 'vendor/ffmpeg/ffmpeg')) }; } })()
      : await run(o, { ...manifest, ...mm });
    assert.ok(r.err, 'should fail: ' + re); assert.match(r.err.message, re);
    assert.equal(r.installed, false, 'nothing installed on ' + re);
  }
});

await ok('the real manifest: well-formed, parts add up, 8.x pinned, bundled by the converter function', async () => {
  const m = FFMPEG_ARTIFACT;
  assert.equal(m.bucket, 'build-artifacts'); assert.match(m.version, /^n8\./);
  for (const h of [m.archiveSha256, m.binarySha256, ...m.parts.map(p => p.sha256)]) assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(m.parts.reduce((s, p) => s + p.size, 0), m.archiveSize);
  for (const p of m.parts) assert.ok(p.size <= 25 * 1024 * 1024, 'each part under the bucket file limit');
  const cfg = fs.readFileSync(new URL('../lib/deployment-config.mjs', import.meta.url), 'utf8');
  assert.match(cfg, /"api\/entry-media-convert\.js":\s*\{\s*"includeFiles":\s*"vendor\/ffmpeg\/ffmpeg"/);
  assert.doesNotMatch(cfg, /ffmpeg-static/, 'the old npm binary is no longer bundled');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dependencies['ffmpeg-static'], undefined, 'ffmpeg-static is test-only');
  assert.match(fs.readFileSync(new URL('../.gitignore', import.meta.url), 'utf8'), /^vendor\/ffmpeg\/$/m);
  const build = fs.readFileSync(new URL('./build-config.mjs', import.meta.url), 'utf8');
  assert.match(build, /fetchFfmpeg\(/); assert.match(build, /VERCEL_ENV === 'production'/, 'required on production builds');
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`PASS round83 ffmpeg artifact: ${passes} checks — pinned build fetched with every checksum enforced, nothing installed on failure, manifest matches the bundle`);
