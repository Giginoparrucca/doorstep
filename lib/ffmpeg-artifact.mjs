// Round 83 Phase 2 — the pinned FFmpeg build used by the video converter
// (api/entry-media-convert.js). Daniele chose a private copy (10 Dec 2026):
// BtbN FFmpeg-Builds n8.1 linux64 GPL static (ffmpeg n8.1.4-6-gb017be31ff, built
// 2026-12-09), archive SHA-256 checked against the publisher's checksums.sha256,
// copied once into the PRIVATE Supabase bucket build-artifacts in three parts.
// Every Vercel build downloads the parts, checks every checksum below and unpacks
// the binary to vendor/ffmpeg/ffmpeg; any mismatch fails the build. To update: copy
// a new build the same way, then change this file deliberately (one reviewed diff).
export const FFMPEG_ARTIFACT = Object.freeze({
  bucket: 'build-artifacts',
  prefix: 'ffmpeg/n8.1-20261209/',
  source: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-linux64-gpl-8.1.tar.xz',
  archiveSha256: 'bcb4e6335a5d75d62743b71cbcf2f91a28dc979a20f13682f11dd78ed3e7ef95',
  archiveSize: 62488004,
  parts: Object.freeze([
    Object.freeze({ name: 'part-00', size: 20971520, sha256: '7f1085c9c6b2ec26afda0a46f3916fe2a9b10551c99c85acdc74e999e5e514eb' }),
    Object.freeze({ name: 'part-01', size: 20971520, sha256: '716c3981f2b97086645ceaca15916526d8caf0775ee441781508e9dab6e9badf' }),
    Object.freeze({ name: 'part-02', size: 20544964, sha256: '1f3833b7dafc7f489da63ec4cbeb9bdc612d2454dd3cac2023db76905ef820f4' }),
  ]),
  binaryPathInArchive: 'ffmpeg-n8.1-latest-linux64-gpl-8.1/bin/ffmpeg',
  binarySha256: 'db4ef5136c056355c7fa3043a16b9e0812b6b8df44bd1bf5304413b2a53b7d93',
  version: 'n8.1.4',
  vendorPath: 'vendor/ffmpeg/ffmpeg',
});
