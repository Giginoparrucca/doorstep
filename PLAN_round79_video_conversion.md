# Round 79 — Check-in videos converted on the server

Confirmed by Daniele on 1 December 2026 («Go ahead») after the plain-language recap.

## Why

A host's normal phone video (Samsung Galaxy, «HEVC (high efficiency)», 1080×1920,
14 s, 27.5 MB) was refused by the step editor: Chrome on that phone cannot play
HEVC inside a web page, so the browser could not read the video. A guest with the
same phone would have the same problem at the door. Daniele does not want hosts
to change camera settings.

The same check showed that phone videos carry the filming location inside the
file; photos are cleaned in the browser (Round 78), videos were uploaded as they
were. No step exists in production yet (checked 1 Dec: 0 rows), so nothing leaked.

## What

Every check-in video is converted on our server into H.264/AAC MP4 (the most
widely playable format), at most 1280 px on the long side, with all metadata
(location included) removed and a poster image made from the video. Guests only
ever receive converted videos. Photos are unchanged.

## Design

- **Upload:** the host editor uploads the original to the private `entry-media`
  bucket as `{property}/{step}-source.mp4|.mov` and inserts the step with
  `media_status = 'processing'`, `media_path = {property}/{step}.mp4` (the file
  that the server will write) and `source_path` = the original.
- **Conversion:** `POST /api/entry-media-convert {step_id}` with the host's
  session. The server checks the signed-in user owns the property and can write
  (Round 72), claims the step (one conversion at a time, a stale claim expires
  after 10 minutes), downloads the original with the service role, runs ffmpeg
  (`ffmpeg-static`), uploads the MP4 and the poster, marks the step `ready`, and
  deletes the original. Any failure (unreadable file, longer than 60 s, timeout)
  marks the step `failed` and deletes the original.
- **Database (migration `round79_entry_video_conversion`):**
  - `media_status` (`processing` / `ready` / `failed`, default `ready`, so photos
    and existing rows are unaffected), `source_path`, `convert_started_at`;
  - only the server may mark a video `ready` or change its status: for a signed-in
    host the trigger forces new videos to `processing` and keeps the status, source
    and claim unchanged on update;
  - originals of deleted steps, and originals cleared after conversion, go to the
    storage purge queue like every other step file;
  - storage policy accepts the `-source.mp4|.mov` names.
- **Host editor:** reads the length from the MP4/MOV file itself (no playback, so
  HEVC works on every phone); shows «Processing…» and «Could not convert — delete
  this step and try another video»; re-starts a conversion left unfinished (tab
  closed) when the page opens.
- **Guest app and chat:** only `ready` steps are signed, counted and described.
- **Limits:** 50 MB upload and 60 s stay; the server enforces the 60 s itself.

## Phases

| Phase | Scope | Test gate (plus the whole suite, every phase) |
|---|---|---|
| 1 — Server conversion | Migration, `api/entry-media-convert.js`, Vercel function config (300 s, ffmpeg binary included), `ffmpeg-static` dependency. | PGlite: columns, constraints, host cannot mark ready, purge of originals, storage names. Handler with the real ffmpeg on a generated HEVC clip carrying a location tag: H.264 out, no location, poster, row ready, original deleted; unreadable file / too long → failed; other host, read-only host, admin → refused; concurrent claim → 409. Production migration applied and found by the schema-drift lookup. |
| 2 — Host editor | Upload the original, file-based length reader, statuses, conversion call, resume, preview. | Browser: real MP4/MOV files (moov at start and at the end) give their length with no playback; HEVC accepted; processing/failed shown in both languages; save order; resume. |
| 3 — Guest app and chat | Only `ready` steps signed/counted/described. | Server: processing/failed never signed or counted; chat context skips them. |
| 4 — Tests and close | Full regression, live smoke, host guide line, Daniele's real-phone check with the same Samsung video. | `npm run test:all`, CI, `npm run test:live`, real device. |

## Not touched

Photos (still re-encoded in the browser), the check-in rules and entry release
(Round 66), who sees which steps (D3), retention rules, guest data.

## Owner items and risks

- Small Vercel compute cost per video (a 14 s 1080p HEVC clip converts in about
  5 s here; 60 s clips take longer). No new account.
- Saving a video now takes up to about a minute longer.
- HDR (10-bit) videos are converted to standard 8-bit; colours may look slightly
  flatter than on the phone.
- The ffmpeg binary is downloaded at install time; a failed download fails the
  build (visible in CI and Vercel, never a silent production change).
