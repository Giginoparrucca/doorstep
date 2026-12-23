# Round 90 — Guests stuck as «sending» to Alloggiati are released every time (audit WBNB-Y012)

**Status: draft, not confirmed.** Source: weekly audit `weekly-2026-12-21`, finding `WBNB-Y012`; the automatic repair failed twice (offline suite). Written 23 December 2026 at Daniele's request («Prepare both plans»). Recap to Daniele and wait for his «go ahead».

## Why

Every send to Alloggiati (automatic at night, or the host's «Invia») first reserves its guests as `filing` (Round 85). If the run is interrupted (timeout, crash, deploy), the reservation expires after 20 minutes and `reset_stale_send_claims(property)` puts the guests back: `pending` if nothing reached the portal, `uncertain` if the send may have started.

That release runs **only inside** `claim_autofile_rows` / `claim_send_rows`. The nightly job (`api/alloggiati.js`, per property) returns early when no guest is due (the candidate query excludes `filing`), so the release never runs. A guest stuck as `filing` then:
- is never sent automatically again;
- disappears from the 09:00 «Ospiti non ancora inviati» e-mail, which also skips `filing`;
- can only be sent by hand, and only if the host notices.

Production, 23 Dec 2026: no guest is stuck (0 rows in `filing` or `uncertain`). No harm so far.

## What changes

- Every ten-minute tick releases expired reservations on **every** property that has one, before anything else: it finds properties with a `filing` row older than 20 minutes and calls the existing `reset_stale_send_claims` for each. Automatic and manual reservations alike; properties with automatic filing off included.
- The 09:00 e-mail counts a guest still reserved after 20 minutes as unsent, so a stuck guest is never silent.
- Nothing else changes: a released guest that may have reached the portal stays `uncertain` («Esito da verificare», Round 85) and is never re-sent automatically.

## Does not touch

The filing itself, the reservation rules and timeouts, receipts, manual Send, the database (the release function already exists and only the server may call it — verified). No migration.

## Phases

| Phase | Scope | Test gate (plus the whole suite) |
|---|---|---|
| 1 — Release sweep | `api/alloggiati.js`: sweep at the start of the tick | Reproduce first (fails on today's code): a property whose only guest is `filing` 25 min ago → after one tick it is `pending` (or `uncertain` if the send started) and is sent on the next due tick; a 5-minute-old reservation is left alone; several properties; autofile-off property; sweep failure does not stop the tick |
| 2 — Alert | 09:00 e-mail counts reservations older than 20 minutes as unsent | The e-mail names the stuck guest; a running send (< 20 min) is not counted |
| 3 — Close | Full suite, CI, merge, deploy, live checks, CHANGELOG | `npm run test:all`, CI, `npm run test:live` |
