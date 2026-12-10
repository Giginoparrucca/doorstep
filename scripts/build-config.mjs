import { writeFileSync } from 'node:fs';
import { readEnvironment, publicConfiguration } from '../lib/environment.mjs';
const config = readEnvironment(); // Throws before writing when the configuration is unsafe/missing.
const json = JSON.stringify(publicConfiguration(config)).replace(/</g, '\\u003c');
writeFileSync(new URL('../app-config.js', import.meta.url),
  `// Generated public configuration. No server credentials.\nwindow.WELCOME_BNB_CONFIG = Object.freeze(${json});\n`);
console.log(`Public application configuration generated for ${config.mode}.`);
// Round 83 Phase 2: the pinned, checksum-verified FFmpeg for the video converter
// (private copy, lib/ffmpeg-artifact.mjs). Production builds: required — any
// failure fails the build, so the live site keeps the previous deployment.
// Preview builds have no service key: skipped (the converter reports «missing»).
if (process.env.VERCEL_ENV === 'production' || process.env.FFMPEG_FETCH === '1') {
  const { fetchFfmpeg } = await import('./fetch-ffmpeg.mjs');
  await fetchFfmpeg({ supabaseUrl: config.supabaseUrl, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY });
} else if (process.env.VERCEL === '1') {
  console.log('ffmpeg artifact: skipped on a non-production build (no service key).');
}
// Explicit Round 63 provider probe, run only by an authorized production build.
// Keep runtime integration disabled; never write secrets/provider payloads to output.
if (process.env.IRESERVATION_BUILD_PROBE === 'true') {
  const { runReadProbe } = await import('./ireservation-read-probe.mjs');
  const { safeError } = await import('../api/_ireservation-core.js');
  try {
    const result = await runReadProbe({ ...process.env, IRESERVATION_LIVE_PROBE: 'true' });
    console.log(`PASS iReservation authorized test-property reads: ${result.rooms} rooms, ${result.distributors} distributors, ${result.reservations} test reservations; no reservation or calendar writes`);
  } catch (error) {
    throw new Error('iReservation build probe failed: ' + safeError(error).code);
  }
}
