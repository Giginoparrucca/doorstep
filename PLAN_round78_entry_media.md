# Round 78 — Photos and videos in the check-in instructions

Requested by Daniele on 30 November 2026. **Status: draft — D1–D4 answered by Daniele on 30 Nov 2026; plain-language recap confirmation pending.** Nothing is claimed or started.

## Why

Today the entry instructions are one free-text field per language (`checkin_instructions_it/_en`, max 2000 characters). Guests arriving at night in an unknown street need to *see* the gate, the bell and the lockbox. Hosts currently send these photos by WhatsApp, one booking at a time.

## What competitors do (checked 30 Nov 2026)

| Product | How media works in arrival instructions |
|---|---|
| **Airbnb** (check-in guide / Arrival guide) | Ordered **steps**: each step = one photo (now also video) + a short note. Hosts take the photos from the phone app, reorder, preview «as guest». Photos are not on the public listing; guests see them only shortly before arrival. Guesty mirrors the Airbnb limits: **max 10 photos, JPG/PNG, 6 MB each**. |
| **Enso Connect** (Boarding Pass) | Step-by-step check-in with photos and videos; **the host decides when instructions appear** (after verification), together with the door code. Closest to our Round 66 model. |
| **Touch Stay, Hostfully** | Free-form guidebook pages: images dropped next to text, videos mostly **embedded from YouTube/Vimeo**. Flexible but it is a page builder, not a check-in flow. |
| **Chekin** (main compliance competitor) | Guidebook inside the online check-in flow; «Access & keys» section **unlocks only after the check-in/payment conditions are met**. |
| **Hospitable** | No native photo steps — hosts are asking for an Airbnb-style photo walkthrough on its feedback board. |

**Takeaway.** The winning pattern is not «a gallery» but **numbered steps (photo or short video + one line of text), shown only when the guest is allowed in.** We already have the gate (Round 66). Free-form page builders and YouTube embeds are the filler we do not want.

## Proposed process (host side)

1. Property → *Check-in instructions*, below the existing text: **«Steps with photos»**.
2. **+ Add step** → choose *Take photo / Record video* (opens the phone camera, `capture="environment"`) or *Choose from gallery*.
3. Write one short line (IT/EN with the existing i18n pill), e.g. «The green gate — push hard, it sticks».
4. Reorder with ↑ / ↓, delete with 🗑. Max **10 steps**.
5. **Preview as guest**, then the usual page-wide Save.
6. Fixed hint under the section: «Do not photograph the code itself — codes change. Avoid people and car plates.»

Typical result: 4–6 steps — street/entrance, gate or intercom, lockbox, stairs/floor, apartment door, lights/fuse box.

## Proposed process (guest side)

- In «How to find us», under the text: a **numbered vertical list** (big photo, caption under it). No carousel — easier to scroll at the door and works on every phone.
- Tap a photo → full screen. Video: poster frame + ▶, loads only when tapped (roaming data).
- Before check-in is complete (Round 66 ON): a placeholder «5 photo steps available after online check-in» — this also pushes guests to complete check-in.
- Language fallback identical to the text: guest language → other language → empty caption.

## Decisions

**Taken from the code / research (no answer needed):**
- **Private bucket `entry-media`, never the public `property-images` bucket.** Guests receive short-lived signed URLs from `/api/guest` (service role), and **only when `entry_release.allow_entry === true`** — same single server-side decision as the codes (Round 66). Captions follow the same rule.
- **Photos are re-encoded in the browser** (canvas → JPEG, longest side 1600 px, quality ~0.8). This strips EXIF, **including GPS**, and keeps each photo ~200–400 KB. No server image processing.
- **AI chat:** step captions join `ENTRY_TEXT_FIELDS`-style protected context in `api/_chat-context.js`, so the assistant can answer «where is the lockbox?» only when entry is released.
- **Onboarding readiness:** a property with ≥1 step and empty text still counts as «check-in instructions» done.
- **Deletion:** deleting a step or a property queues the files in the existing storage purge queue (Round 46). Host media is property content, not guest data: no Annex B change. Add one ROPA line only if the lawyer review says host photos with people in them matter.

**Answered by Daniele (30 Nov 2026):**
- **D1 — Video: direct upload.** Max **60 s and 50 MB** (Supabase default per-file limit), MP4/MOV, no transcoding, no YouTube/Vimeo links.
- **D2 — Visibility: every step unlocks only after check-in**, through the existing Round 66 decision. No per-step switch.
- **D3 — B&B rooms: steps per room now.** Each step has an optional `room_id`:
  - `room_id` empty = **shared step**, shown to every guest of the property (street, gate, stairs);
  - `room_id` set = shown only to guests whose booking is assigned to that room (room door, room lockbox).
  - Guest order: shared steps first, then the room's steps. The room comes from the same authoritative booking/room resolution used for `door_code` (Round 66 room delivery); an unassigned or ambiguous booking gets **shared steps only**, never another room's steps.
  - Limits: 10 shared steps + 5 per room. Deleting a room deletes its steps (cascade) and queues their files for purge.
  - Host editor: a «For: All guests / Room …» selector on each step; properties without rooms see no selector.

- **D4 — Offline at the door: option A** (keep what is already on screen; nothing stored on the phone). Specified in «Offline at the door» below and delivered as Phase 5.

## Phases

| Phase | Content | Status |
|---|---|---|
| 1 — Storage and table | Migration `supabase/migrations/<ts>_round78_entry_steps.sql`: table `property_entry_steps` (`id`, `property_id`, `room_id` NULL → `property_rooms(id)` ON DELETE CASCADE, `position`, `media_type` photo/video, `media_path`, `poster_path`, `caption_it`, `caption_en`, timestamps; max 10 shared + 5 per room enforced in SQL; `room_id` must belong to the same property). RLS for the property owner **plus explicit GRANTs** (the #1 silent failure: 0-row writes without error). Private bucket `entry-media`, path `{property_id}/{step_id}.{ext}`, storage policies owner-only, no `anon`. Purge-queue hook. Schema-drift lookup must return the migration name. | pending |
| 2 — Host editor | New `host-entry-steps.js` (vanilla, no modules), mounted in the property editor; View/Edit/Save + unsaved-changes guard; camera capture; photo re-encode; video checks (type, duration read from a `<video>` element, size) and poster frame captured at ~1 s; ↑/↓ reorder; room selector (only for properties with rooms); IT/EN captions (single-line, rendered with `textContent`); «Preview as guest». | pending |
| 3 — Guest delivery | `/api/guest` property response adds `entry_steps` with signed URLs (TTL 60 min, refreshed by the existing focus/visibility refresh) only when entry is allowed, filtered to shared steps + the booking's resolved room; otherwise only the count. Guest card: numbered list, lazy images, full-screen viewer, `<video preload="none" playsinline controls poster>`. Cleared together with the rest of the entry view by `clearGuestEntryView()`. | pending |
| 4 — Chat, onboarding, demo | Captions in protected chat context; readiness rule; demo property (Round 50 reset) gets 3 sample steps so prospects see the feature. | pending |
| 5 — Keep the entry view at the door (D4 = A) | Change the Round 66 Phase 2g clearing rules in `index.html` / `GuestEntryRefresh`: `visibilitychange→hidden`, `pagehide` (when `persisted`), `offline` and failed/timed-out refreshes **no longer clear** an already displayed, server-allowed view; they only cancel pending requests. Still clear on: a server reply without `allow_entry`, session/booking/property/URL scope change, `popstate`, explicit Retry that returns a denial, and a local timer at the server-supplied **checkout + 2 h** instant (Round 74 D2). If the property response does not already carry it, add `entry_release.valid_until` (UTC) computed server-side; compare it using the server clock offset already used for release times, never the raw device clock. Show a small «Offline — showing the last update at HH:MM» badge while offline or after a failed refresh. **Nothing written to localStorage/sessionStorage/Cache Storage/IndexedDB**; the historical-cache purge stays. Update `docs/entry-release/REFRESH.md` and the Round 66 tests that asserted clearing on hidden/offline. | pending |
| 6 — Tests and close | See below; CHANGELOG; host guide text (`host-guides.js`) IT/EN. | pending |

## Tests

- **Security:** with Round 66 ON and check-in incomplete, `/api/guest` returns no URL and no caption; direct `entry-media` object URLs return 400/403 for `anon` and for another host; signed URL of property A cannot be obtained with a token of property B; expired guest session → nothing.
- **Real devices (must be done by hand, results in CHANGELOG):** iPhone Safari photo + video upload (iPhone records HEVC by default — verify what Safari uploads and that **Android Chrome and desktop Chrome play it**; if not, reject the file with a clear message: «Settings → Camera → Formats → Most Compatible»); Android Chrome upload; playback on slow 3G profile.
- EXIF: a geotagged test photo comes out with no GPS tags.
- Rooms: guest of room A never receives room B's steps (also with a forged room id in the request); unassigned booking → shared only; room reassigned by the host → next refresh shows the new room's steps; room deleted → its steps and files gone.
- Limits: 11th shared step and 6th step of a room refused (UI and SQL); step with a room of another property refused; 61 s / 51 MB video refused with a clear message.
- Delete step / delete property → files queued and removed by the worker.
- Offline (Phase 5): view released → go offline / switch app / return → code, text, photos still shown with the offline badge; reconnect → refresh; server now denies (host restores automatic release, booking cancelled) → cleared on next successful reply; checkout + 2 h passes while offline → cleared by the local timer; device clock set wrong by ±1 day → timer still follows server time; storage inspection after a full session shows no code, text or media URL persisted.
- **Full-product regression** (`npm run test:all`, CI `regression`, live smoke), as every round.

## Out of scope

- Free-form guidebook pages, YouTube embeds (unless D1 = b), transcoding, AI-generated instructions.
- Check-out instructions with photos (same component can be reused later).

## Offline at the door (D4 — chosen: A)

**Today (Round 66 Phase 2g, `docs/entry-release/REFRESH.md`):** the guest page clears codes, instruction text and Wi-Fi whenever the page is hidden (guest switches to Maps or WhatsApp), the tab is closed, or the phone goes offline. On return it re-asks the server; with no signal it shows «unavailable — retry». A guest standing at a door with no signal can lose the code and, after this round, the photos too.

Options:
- **A — Keep what is already on screen (recommended).** Hidden/offline no longer wipe the view; nothing is written to the phone's storage. The view is still cleared when the server says access is no longer allowed, the session/booking changes, the URL changes, or the checkout + 2 h limit (Round 74 D2) passes on a local timer. Photos already shown stay visible; videos load on tap, so they need signal. Limit: if the browser kills the tab, the guest needs signal to reopen it. Small change, but it rewrites a Round 66 rule and its tests.
- **B — Saved copy on the phone until checkout + 2 h.** A service worker for the guest app keeps text, photos and codes available with no signal, and deletes them at checkout + 2 h. Works even after the tab is closed, but codes sit unencrypted in the browser's storage, which Round 66/74 deliberately removed. Bigger round.
- **C — Leave as is.**

**Chosen: A (Phase 5).** B stays a possible future round.
