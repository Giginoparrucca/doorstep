// Round 83 Phase 2 — build step: fetch the pinned FFmpeg from the private bucket,
// verify every checksum (parts, archive, binary), unpack it to vendor/ffmpeg/ffmpeg
// and check that it starts. Called by scripts/build-config.mjs on Vercel; any
// failure throws, so a deploy never ships an unverified or missing converter.
// Exported for tests (scripts/round83-ffmpeg-artifact.test.mjs) with injectable
// manifest, transport and paths.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FFMPEG_ARTIFACT } from '../lib/ffmpeg-artifact.mjs';

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

export async function fetchFfmpeg({ manifest = FFMPEG_ARTIFACT, root = new URL('..', import.meta.url).pathname, supabaseUrl, serviceKey, fetchImpl = fetch, log = console.log } = {}) {
  if (!supabaseUrl || !serviceKey) throw new Error('ffmpeg artifact: Supabase URL and service key are required at build time');
  const headers = /^(sb_secret_|sb_publishable_)/.test(serviceKey) ? { apikey: serviceKey } : { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  const chunks = [];
  for (const part of manifest.parts) {
    const r = await fetchImpl(`${supabaseUrl}/storage/v1/object/${manifest.bucket}/${manifest.prefix}${part.name}`, { headers });
    if (!r.ok) throw new Error(`ffmpeg artifact: ${part.name} HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length !== part.size || sha256(buf) !== part.sha256) throw new Error(`ffmpeg artifact: ${part.name} checksum mismatch`);
    chunks.push(buf);
  }
  const archive = Buffer.concat(chunks);
  if (archive.length !== manifest.archiveSize || sha256(archive) !== manifest.archiveSha256) throw new Error('ffmpeg artifact: archive checksum mismatch');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wbnb-ffmpeg-'));
  try {
    const file = path.join(work, 'ffmpeg.tar.xz');
    fs.writeFileSync(file, archive);
    try { execFileSync('tar', ['-xJf', file, '-C', work, manifest.binaryPathInArchive], { stdio: 'pipe' }); }
    catch (_) { execFileSync('sh', ['-c', 'xz -dc "$0" | tar -x -C "$1" "$2"', file, work, manifest.binaryPathInArchive], { stdio: 'pipe' }); }
    const bin = fs.readFileSync(path.join(work, manifest.binaryPathInArchive));
    if (sha256(bin) !== manifest.binarySha256) throw new Error('ffmpeg artifact: binary checksum mismatch');
    const out = path.join(root, manifest.vendorPath);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, bin, { mode: 0o755 });
    fs.chmodSync(out, 0o755);
    const version = execFileSync(out, ['-hide_banner', '-version'], { encoding: 'utf8', env: {} }).split('\n')[0];
    if (!version.includes(manifest.version)) { fs.rmSync(out, { force: true }); throw new Error('ffmpeg artifact: unexpected version: ' + version.slice(0, 80)); }
    log(`ffmpeg artifact verified and installed: ${version.slice(0, 60)} → ${manifest.vendorPath}`);
    return { path: out, version };
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}
