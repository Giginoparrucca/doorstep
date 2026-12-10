// Round 79 — post-deploy smoke for the video conversion function. Read-only:
// checks the ffmpeg binary is in the deployed bundle (file check, nothing runs)
// and that a conversion request without a host session is refused. Runs only
// with CONVERT_SMOKE_ORIGIN (before a merge production has the previous release).
import assert from 'node:assert/strict';
const origin = process.env.CONVERT_SMOKE_ORIGIN;
if (!origin) { console.error('SKIP CONVERT_SMOKE_ORIGIN not set (post-deployment smoke of the video conversion function)'); process.exit(77); }
const base = new URL(origin); assert.equal(base.protocol, 'https:');
const health = await fetch(new URL('/api/entry-media-convert?health=1', base), { signal: AbortSignal.timeout(30000) });
assert.equal(health.status, 200, 'converter health');
const hb = await health.json(); assert.equal(hb.converter, 'present'); assert.match(String(hb.version), /^n8\./, 'Round 83: the pinned FFmpeg 8 runs in production');
const anon = await fetch(new URL('/api/entry-media-convert', base), { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base.origin }, body: JSON.stringify({ step_id: '00000000-0000-4000-8000-000000000000' }), signal: AbortSignal.timeout(30000) });
assert.equal(anon.status, 401, 'no session → refused');
console.log('PASS video conversion smoke: ffmpeg present in the deployed function; a request without a host session is refused. No step read or written.');
