# Round 82 — No duplicate guests in a booking

Confirmed by Daniele on 7 December 2026 («Go ahead») after the plain-language recap.

## Why

The same guest can be saved twice in a booking (double tap, a retry after a lost
connection, or a second family member re-entering someone already registered). A
duplicate can be filed twice with Alloggiati and counted twice in statistics and
tourist tax. Production on 7 Dec: 1 duplicate among 134 check-ins that still hold
identity data (same booking, same surname/name/date of birth, sent twice within 10
minutes; not filed twice).

## Rule

Within one booking (property + booking code), among non-deleted, non-test
check-ins whose identity is not erased, a guest is the same when:
- surname + name + date of birth match (compared case-insensitively, spaces and
  accents ignored), or
- the document number matches (type ignored; case and spaces ignored).

Twins (different names) are allowed. Different bookings are never compared (the same
person may stay again). Test check-ins and filed check-ins with erased identity are
not compared.

## Phases

| Phase | Scope | Test gate (plus the whole suite, every phase) |
|---|---|---|
| 1 — Server rule | Both save paths (`checkin_insert` legacy insert and the Round 66 atomic submission): an exact repeat of the same submission (same slot/submission, same data) is idempotent (returns the saved record, no second row); a different save matching an existing guest is refused with `duplicate_guest` and which key matched (name+date of birth / document). `checkin_update` must not turn a record into a duplicate of another. | Handler tests: double submit idempotent; repeat by name/DOB and by document refused; twins allowed; other booking allowed; test/deleted/erased ignored; update into a duplicate refused. |
| 2 — Guest form | Before sending, the form compares with the guests already saved in this booking on this device/session and shows «Questo ospite è già registrato per questa prenotazione» (+ EN) naming the match; the server answer `duplicate_guest` shows the same message; the double-tap guard keeps one request in flight. | Browser IT/EN at 390/1280: message, no second request, double tap. |
| 3 — Database guarantee | Show Daniele the existing duplicate, soft-delete the extra copy (recoverable), then a migration adds the rule in the database (unique indexes on the normalised keys, partial: live, non-test, identity present) so two phones at once cannot both save. Host console flags any duplicate found on a booking card. | PGlite: indexes refuse duplicates as the real roles; allowed cases pass; migration fails safe if duplicates exist. Production migration verified by the schema-drift lookup. |
| 4 — Tests and close | Full regression, live checks, Daniele adds the same guest twice on a test booking. | `npm run test:all`, CI, `npm run test:live`, Daniele's check. |

## Not touched

Alloggiati, statistics and tourist-tax outputs; filed check-ins; other bookings.

## Owner items and risks

- Daniele approves the migration and sees the existing duplicate before it is removed.
- Two genuinely different people with identical surname, name and date of birth in one
  booking would be refused; the host can still record them by hand.
