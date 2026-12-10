import '../lib/log-scrub.mjs'; // Round 67 Phase 6 — every log line is scrubbed (load first)
// Round 79 Phase 1 — convert a host's check-in video on the server.
// Specification: PLAN_round79_video_conversion.md.
//
// POST /api/entry-media-convert { step_id }  (Authorization: Bearer <host session>)
//
//   1. The signed-in user must own the step's property and be able to write
//      (Round 72 read-only accounts and admins are refused).
//   2. The step must be a video in media_status 'processing'. One conversion at a
//      time: the server claims it (convert_started_at); a claim older than 10
//      minutes may be taken again (a crashed run).
//   3. The original {property}/{step}-source.mp4|.mov is downloaded with the
//      service role and converted with ffmpeg to H.264/AAC MP4, at most 1280 px
//      on the long side, every metadata tag (filming location included) dropped,
//      moov first for quick start; a poster JPEG is taken at ~1 s.
//   4. The MP4 and poster are uploaded to the private entry-media bucket, the step
//      becomes 'ready' and the original is cleared (purge queue) and deleted.
//      An unreadable or longer-than-60 s file makes the step 'failed' (original
//      removed). A storage outage releases the claim so a later call retries.
// Nothing about the video is logged beyond the step id and a short reason code.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyCors } from './_cors.js';
import { rejectInvalidEnvironment, SUPABASE_URL, SUPABASE_ANON_KEY } from './_environment.js';
import { supabaseAuthHeaders } from './_supabase-auth.js';
import { FFMPEG_ARTIFACT } from '../lib/ffmpeg-artifact.mjs';

export const MAX_SECONDS = 60;
const BUCKET = 'entry-media';
const CLAIM_MINUTES = 10;
const CONVERT_TIMEOUT_MS = 240000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Long side at most 1280 px, never upscaled, even dimensions (H.264 needs them).
const SCALE = "scale='if(gte(iw,ih),min(1280,iw),-2)':'if(gte(iw,ih),-2,min(1280,ih))'";
// Round 83 hardening: read only the local file (no other protocol) through the
// MP4/MOV demuxer only; audio kept only when it is AAC.
export const INPUT_GUARD = ['-protocol_whitelist', 'file', '-f', 'mov'];
export function convertArgs(input, output, { audio = true } = {}) {
  return ['-hide_banner', '-loglevel', 'error', '-y', ...INPUT_GUARD, '-i', input,
    '-map', '0:v:0', ...(audio ? ['-map', '0:a:0?'] : ['-an']), '-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn',
    '-t', String(MAX_SECONDS + 1), '-vf', SCALE,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-profile:v', 'high', '-level', '4.0', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4', output];
}
export function posterArgs(input, output, at) {
  return ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(at), ...INPUT_GUARD, '-i', input,
    '-map_metadata', '-1', '-frames:v', '1', '-vf', SCALE, '-q:v', '4', '-f', 'image2', output];
}
// «Duration: 00:00:14.10» in ffmpeg's report on the input.
export function parseDuration(text) {
  const m = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(String(text || ''));
  if (!m) return null;
  const s = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number.isFinite(s) && s > 0 ? s : null;
}
function hasVideoStream(text) { return /Stream #\d+:\d+[^\n]*: Video:/.test(String(text || '')); }
// Round 83 hardening: phones record H.264 or HEVC; anything else is refused before
// any decoder runs (smaller attack surface for the native decoders).
export function videoCodec(text) { const m = /Stream #\d+:\d+[^\n]*: Video: ([a-z0-9_]+)/.exec(String(text || '')); return m ? m[1] : null; }
export function hasAacAudio(text) { return /Stream #\d+:\d+[^\n]*: Audio: aac\b/.test(String(text || '')); }

export function runFfmpeg(bin, args, timeoutMs = CONVERT_TIMEOUT_MS) {
  return new Promise(resolve => {
    let err = '', out = '';
    // No inherited environment: the server's secrets are not handed to the encoder.
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin' } });
    child.stdout.on('data', d => { if (out.length < 4000) out += d; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve({ code: -1, stderr: err, timedOut: true }); }, timeoutMs);
    child.stderr.on('data', d => { if (err.length < 64000) err += d; });
    child.on('error', e => { clearTimeout(timer); resolve({ code: -1, stderr: String(e && e.message), spawnError: true }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, stderr: err, stdout: out }); });
  });
}

// The file work, independent of HTTP and storage. Returns { video, poster, duration }
// or throws an Error whose .code is unreadable | too_long | convert_failed | ffmpeg_missing.
export async function convertFile({ bin, input, dir, run = runFfmpeg }) {
  const fail = code => Object.assign(new Error(code), { code });
  const probe = await run(bin, ['-hide_banner', ...INPUT_GUARD, '-i', input], 30000);
  if (probe.spawnError) throw fail('ffmpeg_missing');
  const duration = parseDuration(probe.stderr);
  if (!duration || !hasVideoStream(probe.stderr)) throw fail('unreadable');
  if (!['h264', 'hevc'].includes(videoCodec(probe.stderr))) throw fail('unsupported_codec');
  if (duration > MAX_SECONDS + 0.5) throw fail('too_long');
  const video = path.join(dir, 'out.mp4'), poster = path.join(dir, 'poster.jpg');
  const out = await run(bin, convertArgs(input, video, { audio: hasAacAudio(probe.stderr) }));
  if (out.code !== 0) throw fail(out.timedOut ? 'convert_timeout' : 'convert_failed');
  const st = await fs.stat(video).catch(() => null);
  if (!st || st.size < 100) throw fail('convert_failed');
  const p = await run(bin, posterArgs(video, poster, Math.min(1, duration / 2).toFixed(2)), 30000);
  const pst = p.code === 0 ? await fs.stat(poster).catch(() => null) : null;
  return { video, poster: pst && pst.size > 0 ? poster : null, duration };
}

// Round 83: the pinned, checksum-verified build installed at build time
// (scripts/fetch-ffmpeg.mjs → vendor/ffmpeg/ffmpeg). On Vercel there is no fallback
// to another binary. Elsewhere (tests, local) FFMPEG_PATH may point at one.
async function defaultFfmpegPath() {
  const vendored = path.join(process.cwd(), FFMPEG_ARTIFACT.vendorPath);
  try { await fs.access(vendored); return await executable(vendored); } catch (_) {}
  if (process.env.VERCEL) return vendored; // missing → spawn error → ffmpeg_missing (never a silent fallback)
  return process.env.FFMPEG_PATH || 'ffmpeg';
}
// The function bundle is read-only; if the execute bit was lost, run a copy from /tmp.
async function executable(file) {
  try { await fs.access(file, (await import('node:fs')).constants.X_OK); return file; } catch (_) {}
  const copy = path.join(os.tmpdir(), 'wbnb-ffmpeg');
  try { await fs.access(copy, (await import('node:fs')).constants.X_OK); return copy; } catch (_) {}
  await fs.copyFile(file, copy); await fs.chmod(copy, 0o755); return copy;
}

export default async function handler(req, res, deps = {}) {
  if (rejectInvalidEnvironment(res)) return;
  const allowed = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(allowed ? 200 : 403).end();
  // Post-deploy smoke (npm run test:live): is the ffmpeg binary in the bundle,
  // and does it start on this machine? `ffmpeg -version` only (5 s cap); no
  // input, nothing about any step is read or revealed.
  if (req.method === 'GET' && req.query && req.query.health === '1') {
    let present = false, version = null;
    try {
      const bin = deps.ffmpegPath || await defaultFfmpegPath();
      const r = await (deps.run || runFfmpeg)(bin, ['-hide_banner', '-version'], 5000);
      present = r.code === 0;
      version = present ? ((/ffmpeg version (\S+)/.exec(String(r.stdout || r.stderr || '')) || [])[1] || null) : null;
    } catch (_) { present = false; }
    return res.status(present ? 200 : 503).json({ converter: present ? 'present' : 'missing', version });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SERVICE_KEY) return res.status(500).json({ error: 'Server misconfigured' });
  const f = deps.fetchImpl || fetch;
  const svc = { ...supabaseAuthHeaders(SERVICE_KEY) };
  const rest = (p, init = {}) => f(`${SUPABASE_URL}/rest/v1/${p}`, { ...init, headers: { ...svc, 'Content-Type': 'application/json', ...(init.headers || {}) } });
  const obj = p => `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${p.split('/').map(encodeURIComponent).join('/')}`;

  // 1. Who is calling.
  const auth = req.headers.authorization || req.headers.Authorization;
  const jwt = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!jwt) return res.status(401).json({ error: 'Missing bearer token' });
  let uid = null;
  try {
    const u = await f(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${jwt}` } });
    if (u.ok) uid = (await u.json())?.id || null;
  } catch (_) { uid = null; }
  if (!uid || !UUID.test(uid)) return res.status(401).json({ error: 'Invalid token' });

  const stepId = String((req.body && req.body.step_id) || '');
  if (!UUID.test(stepId)) return res.status(400).json({ error: 'step_id required' });

  // 2. The step, its property's owner and the account's write right.
  const sr = await rest(`property_entry_steps?id=eq.${stepId}&select=id,property_id,media_type,media_status,source_path,convert_started_at`);
  if (!sr.ok) return res.status(502).json({ error: 'Lookup failed' });
  const step = (await sr.json())[0];
  if (!step) return res.status(404).json({ error: 'Step not found' });
  const pr = await rest(`properties?id=eq.${step.property_id}&select=owner_id,deleted_at`);
  const prop = pr.ok ? (await pr.json())[0] : null;
  if (!prop || prop.owner_id !== uid || prop.deleted_at) return res.status(403).json({ error: 'Not your property' });
  const cw = await rest('rpc/host_can_write', { method: 'POST', body: JSON.stringify({ p_user: uid }) });
  if (!cw.ok || (await cw.json()) !== true) return res.status(403).json({ error: 'Account is read-only' });
  if (step.media_type !== 'video') return res.status(400).json({ error: 'Not a video step' });
  if (step.media_status !== 'processing') return res.status(200).json({ status: step.media_status });

  // 3. Claim it: one conversion at a time.
  const stale = new Date(Date.now() - CLAIM_MINUTES * 60000).toISOString();
  const cr = await rest(`property_entry_steps?id=eq.${stepId}&media_status=eq.processing&or=(convert_started_at.is.null,convert_started_at.lt.${encodeURIComponent(stale)})`,
    { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ convert_started_at: new Date().toISOString() }) });
  if (!cr.ok) return res.status(502).json({ error: 'Claim failed' });
  if (!(await cr.json()).length) return res.status(409).json({ status: 'processing', busy: true });

  const release = () => rest(`property_entry_steps?id=eq.${stepId}&media_status=eq.processing`, { method: 'PATCH', body: JSON.stringify({ convert_started_at: null }) }).catch(() => {});
  const removeObjects = paths => f(`${SUPABASE_URL}/storage/v1/object/${BUCKET}`, { method: 'DELETE', headers: { ...svc, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: paths }) }).catch(() => {});
  const markFailed = async reason => {
    await rest(`property_entry_steps?id=eq.${stepId}&media_status=eq.processing`, { method: 'PATCH', body: JSON.stringify({ media_status: 'failed', source_path: null, convert_started_at: null }) }).catch(() => {});
    if (step.source_path) await removeObjects([step.source_path]);
    console.warn('[entry-media-convert] failed', stepId, reason);
    return res.status(200).json({ status: 'failed', reason });
  };

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wbnb-step-'));
  try {
    // 4. Download the original.
    const dl = await f(obj(step.source_path), { headers: svc });
    if (dl.status === 404 || dl.status === 400) return await markFailed('source_missing');
    if (!dl.ok) { await release(); return res.status(502).json({ error: 'Download failed' }); }
    const input = path.join(dir, 'source' + (step.source_path.endsWith('.mov') ? '.mov' : '.mp4'));
    await fs.writeFile(input, Buffer.from(await dl.arrayBuffer()));

    // 5. Convert.
    let out;
    try {
      out = await convertFile({ bin: deps.ffmpegPath || await defaultFfmpegPath(), input, dir, run: deps.run || runFfmpeg });
    } catch (e) {
      if (e.code === 'ffmpeg_missing') { await release(); console.error('[entry-media-convert] ffmpeg missing'); return res.status(500).json({ error: 'Converter unavailable' }); }
      return await markFailed(e.code || 'convert_failed');
    }

    // 6. Upload the results (upsert: a retried run replaces its own files).
    const target = `${step.property_id}/${stepId}.mp4`, posterPath = `${step.property_id}/${stepId}-poster.jpg`;
    const up = async (p, file, type) => (await f(obj(p), { method: 'POST', headers: { ...svc, 'Content-Type': type, 'x-upsert': 'true' }, body: await fs.readFile(file) })).ok;
    if (!(await up(target, out.video, 'video/mp4'))) { await release(); return res.status(502).json({ error: 'Upload failed' }); }
    const posterOk = out.poster ? await up(posterPath, out.poster, 'image/jpeg') : false;

    // 7. Ready; the original is cleared (purge queue) and removed.
    const done = await rest(`property_entry_steps?id=eq.${stepId}&media_status=eq.processing`, { method: 'PATCH', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ media_status: 'ready', source_path: null, convert_started_at: null, media_path: target, poster_path: posterOk ? posterPath : null }) });
    if (!done.ok) {
      // Round 83: the update itself failed (database hiccup). Nothing is deleted:
      // the claim is released and the original kept, so a retry can finish
      // (the outputs are upserted again under the same names).
      await release();
      return res.status(502).json({ error: 'Update failed' });
    }
    const rows = await done.json().catch(() => null);
    if (!rows || !rows.length) {
      // No row updated. Files are removed only when the step is really gone;
      // if it still exists (e.g. another run already finished it) its files
      // may be in use, so nothing is touched.
      const chk = await rest(`property_entry_steps?id=eq.${stepId}&select=id`);
      const still = chk.ok ? await chk.json().catch(() => null) : null;
      if (Array.isArray(still) && still.length === 0) {
        await removeObjects([target, posterPath, step.source_path].filter(Boolean));
        return res.status(410).json({ error: 'Step removed' });
      }
      return res.status(409).json({ error: 'Step changed meanwhile' });
    }
    await removeObjects([step.source_path]);
    return res.status(200).json({ status: 'ready', duration: Math.round(out.duration * 10) / 10 });
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
