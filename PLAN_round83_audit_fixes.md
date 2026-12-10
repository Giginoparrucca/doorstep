# Round 83 — Audit fixes (GPT audit of 9 December 2026)

Confirmed by Daniele on 9 December 2026 («Go ahead, finish Round 82 then Round 83»).
Source: GPT audit summary of main at `e10d4e6` (attachments not shared with Claude);
each finding was re-checked against the code by Claude before this plan.

## Findings and fixes, in order

| Phase | Finding (audit) | Claude's check | Fix | Test gate (plus the whole suite) |
|---|---|---|---|---|
| 1 — Alloggiati re-filing guard | Manual «Send» can repeat filing for an already-filed check-in (open since the 30 Nov audit) | Confirmed: `api/alloggiati.js` `send` checks existence, property, test/deleted — never «already filed»; it relies on the page | The server refuses any row whose check-ins are already filed (`alloggiati_status = 'filed'` or `filed_at` set), before Test or Send, with `already_filed` and the row numbers; nothing is sent | Handler test: filed ids refused before any SOAP call; mixed batch refused whole; unfiled batch unchanged |
| 2 — ffmpeg | Bundled ffmpeg 7.0.2 (2024) predates published security fixes | Confirmed: `ffmpeg-static` 5.3.0 (latest) ships 7.0.2 | A current static release from a fixed source verified by SHA-256 at install; input hardening (file protocol only, mov/mp4 demuxer only, video must be H.264/HEVC); version shown by the health check and asserted after deploy | Real-ffmpeg tests unchanged and passing on the new binary; checksum mismatch fails the install; non-mp4/mov input refused; live smoke checks the version |
| 3 — Smaller defects | (a) failed DB update after conversion deletes original + output; (b) property-wide 100-step limit can omit room steps; (c) a stalled primary AI model has no deadline for the backup; (d) tourist-tax age depends on the host device's time zone | All confirmed | (a) keep the original and release the claim (only a really deleted step removes files); (b) query shared + this room only, no property-wide cap; (c) a time limit on the primary request that starts the backup (headers for streams); (d) age computed on calendar dates (UTC) | One reproducing test per defect, written first |
| 4 — Privacy export/erasure completeness | Exports/erasure truncate matching records | Confirmed: fixed caps (200/500) without pagination or a truncation flag | Read every matching record page by page; if a safety bound is ever reached, say so explicitly and refuse erasure rather than erase partially | >cap records all exported/erased; bound reached → explicit flag, no partial erasure |
| 5 — Tests and close | — | — | Full regression, live smoke, CHANGELOG | `npm run test:all`, CI, `npm run test:live` |

## Not touched

Guest/host flows apart from Send refusing already-filed guests with a clear
message. No database change expected.

## Owner items

None expected. Daniele may share the audit attachments for its reproduction cases.
