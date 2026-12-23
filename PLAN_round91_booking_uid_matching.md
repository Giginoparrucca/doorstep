# Round 91 — A new Booking.com reservation never takes over another booking's guest link (audit WBNB-Y013)

**Status: draft, not confirmed.** Source: weekly audit `weekly-2026-12-21`, finding `WBNB-Y013`; the automatic repair failed twice (offline suite). Written 23 December 2026 at Daniele's request («Prepare both plans»). Recap to Daniele and wait for his «go ahead».

## Why

Booking.com's calendar gives the same reservation a new event ID (UID) every day and moves its start forward as nights pass. To avoid creating a new booking (and a new guest link) every morning, `api/ical-sync.js` `mergeBookingRollingUIDs` treats an incoming Booking event as «the same reservation» when one active Booking reservation in the same room/feed has the **same checkout date** and a different UID, and moves the new UID onto it.

Checkout date alone is not proof. A **different** reservation with the same checkout is merged onto the existing one and inherits its booking code, guest link and check-ins:
- a guest cancels and someone else books up to the same checkout day (the new event arrives before the old one is swept);
- several units share one Booking calendar (property-level feed, no room split) and two guests leave the same day.

Effects: a guest opens a link that shows another guest's booking or check-in state; the police data of one stay is attached to another.

## What changes

The merge happens only when the evidence says «same reservation»:
1. the old UID is **no longer in the feed just downloaded** (a still-listed UID is a different, live reservation);
2. the dates fit a rotation: same check-in, or the incoming check-in moved forward to no later than today (past nights dropping off);
3. exactly one candidate (as today).

Otherwise the event becomes its own reservation; nothing is moved. When a doubtful case is skipped, the host sees two bookings rather than a merged wrong one (the existing duplicate-resolution path covers it).

## Does not touch

Airbnb and other feeds, the cancellation sweep, rooms, coverage of direct bookings, guest links already issued. No database change.

## Phases

| Phase | Scope | Test gate (plus the whole suite) |
|---|---|---|
| 1 — Reproduce and fix | `mergeBookingRollingUIDs` with the three conditions | Reproduce first (fails on today's code): cancel + new booking same checkout → two reservations, link kept on the original; two units same checkout on one feed → no merge; true daily rotation (old UID gone, same or rolled check-in) → still merged, booking code and arrival kept; ambiguous → no merge |
| 2 — Production check | Read-only: any past Booking reservation whose arrival or guest data looks swapped (same checkout, different stays) is listed for Daniele; nothing changed automatically | Query and short report |
| 3 — Close | Full suite, CI, merge, deploy, live checks, CHANGELOG | `npm run test:all`, CI, `npm run test:live` |
