# Round 87 — Guests with non-Latin names are no longer mistaken for duplicates (audit WBNB-Y011)

**Confirmed by Daniele on 16 December 2026** («Go ahead in your proposed order», with the proposed answers). Source: weekly audit finding `WBNB-Y011` (medium); held for a Round because the rule lives in the database. Private draft: `state/rounds/WBNB-Y011-c1.md` in the private audit repository.

## Why

Round 82 refuses the same guest twice in one booking by comparing surname + first name + date of birth, and the document number. Before comparing, both the database (`checkin_name_key`, `checkin_document_key`) and the guest form (`_guestKeyPart`) drop every character that is not `a–z`/`0–9` after a short accent list. A name written only in Chinese, Cyrillic, Greek, Arabic… becomes blank, so two different guests with the same birthday in one booking (twins) collide and the second is refused. Letters such as ł, š, ğ are dropped too.

Production, 16 Dec 2026: 405 live check-ins, none with a blank name part; 21 names with non-ASCII letters; no document number with non-Latin letters.

## What changes

- Guests with non-Latin names can register without a wrong «già registrato».
- Real duplicates are still refused (double tap, same family member twice).
- A name that cannot be compared reliably (only symbols/emoji) skips the name check; the document check still applies.
- Hosts see the same messages.

## Does not touch

Alloggiati, regional statistics and tourist-tax files (byte-identical, golden tests), filed check-ins, other bookings, existing guest data (nothing deleted or changed).

## Decisions (Daniele, 16 December 2026 — proposals accepted)

1. Name not comparable → skip the name check for that guest, keep the document check; no block, no warning.
2. Document numbers keep all letters and digits of any script; only spaces and punctuation are ignored.
3. Accents and case ignored; a short fixed list of special Latin letters mapped (ß→ss, ł→l, đ→d, ø→o, æ→ae, œ→oe, þ→th, ı→i); different scripts never match each other; no transliteration.

## The comparison rule (one rule, two implementations)

- Lower-case; Unicode canonical decomposition, combining marks removed (accents); the fixed special-letter map; keep every Unicode **letter** and **digit**; drop everything else.
- Name key: `surname|name|date_of_birth`, **NULL** (no name check) when surname or first name is empty after normalising.
- Document key: upper-case of the same letters and digits, NULL when empty.
- The page and the database share one committed list of test cases (`scripts/fixtures/round87-guest-keys.json`); both must give identical keys for every case.

## Phases

| Phase | Scope | Test gate (plus the whole suite) |
|---|---|---|
| 1 — Rule and test list | Shared case list (Latin, accents, special letters, Cyrillic/Greek/Chinese/Arabic, mixed scripts, symbols-only, empty) | Cases reviewed; expected keys fixed |
| 2 — Database | Migration: new immutable key functions; clash check over today's live rows (refuses to run and changes nothing if two rows would collide); both unique indexes rebuilt inside one transaction | PGlite with the real Round 82 migration: twins with Cyrillic/Chinese names both saved; real duplicates refused; symbols-only names skip the name check; document check unchanged for Latin; re-run changes nothing; clash check refuses |
| 3 — Page and server | `index.html` `_guestKeyPart` and the server match to the same rule | Shared case list: page keys == database keys; browser IT/EN 390/1280; two concurrent saves |
| 4 — Close | Full suite, PR, CI; clash check on production; migration applied after Daniele's «ready»; schema-drift finds it; deploy; live checks; CHANGELOG | `npm run test:all`, CI, `test:live`, drift |

## Owner items and risk

- Daniele: «ready» before the production migration.
- Risk: the indexes are rebuilt in one transaction (no window where a duplicate can slip in). If the clash check finds rows, they are shown to Daniele and nothing is removed.
