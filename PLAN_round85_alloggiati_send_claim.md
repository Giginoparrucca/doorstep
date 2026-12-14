# Round 85 — One police filing per guest, even with simultaneous sends

**Status: draft, not confirmed.** Source: weekly audit `weekly-2026-12-14`,
finding `WBNB-R004` (high, reliability). The audit pipeline confirmed it is
still present and held it for a Round. Evidence is in the private tracker.
Written 14 December 2026 at Daniele's request («draft Round 85 for R004»).
Recap to Daniele and wait for his «go ahead» (AGENTS.md «Confirm before every
new Round»).

## Why

The host's «Invia» button (`api/alloggiati.js`, action `send`) checks that the
guests are not already filed, then talks to the Police portal (credentials,
token, Test, Send) and only marks them filed at the end. Nothing reserves the
guests while that happens. So two sends at the same moment can both reach the
portal with the same guests: a double tap, two tabs, or a manual send during
the nightly automatic one. The Police would then receive the same schedina
twice.

Round 83 Phase 1 stops a second send **after** the first has finished. This
Round stops it **while** the first is still running.

The automatic filing already reserves its guests atomically
(`claim_autofile_rows`: status `filing`, released after 20 minutes if stuck,
defined in `migration_round49_autofile.sql`). The manual path ignores that
reservation and makes none of its own.

## What changes

- **Hosts:**
  - A second «Invia» for the same guests, while one is running, is refused
    with «Invio già in corso per questi ospiti: attendi l'esito» (+ EN).
    Nothing is sent twice.
  - If the portal accepted the send but WelcomeBnB could not confirm it (a
    timeout after Send, or the database not updated), the guests show
    **«Esito da verificare»** instead of returning to «da inviare». Two
    buttons: «Risulta inviato sul portale» (mark filed, receipt as usual) and
    «Non risulta: invia di nuovo» (back to pending). They are never resent
    automatically.
- **Guests:** nothing.
- **Admin:** the Alloggiati support view lists «Esito da verificare» rows.

## Does not touch

The schedina content and builders (goldens byte-identical), when automatic
filing runs, the receipt collector, the late-filing route (Round 70), the
regional and tax exports.

## Decisions for Daniele (proposed answers in bold)

1. Can a guest in «correction» be re-sent with the normal «Invia»?
   **Yes, as today, but reserved like any other send.**
2. What does the host see when the outcome is uncertain?
   **The «Esito da verificare» state and the two buttons above. No automatic
   resend, ever.**
3. Should a failure before Send (credentials, token, Test refused) release the
   guests back to «da inviare»? **Yes, immediately, with the error shown as
   today.**

## Phases

| Phase | Scope | Test gate (plus the whole suite, every phase) |
|---|---|---|
| 1 — Database reservation | Migration: `claim_send_rows(p_property, p_ids, p_source)`, service role only. Same predicate as `claim_autofile_rows`, all-or-nothing, stores a claim token and the source (manual/auto). New status `uncertain`, excluded from both claims, from the stale reset and from the due lists. `release_send_claim(token)`. `claim_autofile_rows` keeps its contract and refuses `uncertain`. The stale reset stays at 20 minutes and never touches `uncertain`. | PGlite on the real Round 49 function: two claims race, one wins; manual vs automatic; stale reset frees only stale `filing` rows; `uncertain` is never claimed; anon/authenticated cannot execute; migration re-runnable |
| 2 — Server | Manual `send` claims before credentials/Test/Send; refuses with 409 `send_in_progress` (row numbers) when not all rows can be claimed; releases on a definite pre-Send failure; marks `filed` after acceptance; marks `uncertain` on a timeout after Send started or a stamp failure after acceptance. Autofile uses the same `uncertain` rule. The filing evidence journal records each transition. | Handler tests with a fake portal: concurrent manual/manual and manual/automatic → exactly one SOAP Send; accepted-then-timeout → `uncertain`, no resend; accepted-then-stamp-failure → `uncertain`; pre-Send failure → pending; correction rows; Round 83 already-filed guard still first |
| 3 — Host console | «Invio già in corso» message; «Esito da verificare» badge with the two buttons (owner checks, audited); IT/EN guide entry; admin support view lists `uncertain` | Browser IT/EN 390/1280: message, badge, both buttons, no resend without the host's choice, no horizontal scroll |
| 4 — Tests and close | Full suite, CI, production migration (Daniele's «ready»), schema-drift, live smoke, CHANGELOG; the finding is closed in the private tracker after deployment verification | `npm run test:all`, CI green, `npm run test:live`, schema drift finds the migration |

## Owner items and risks

- **Daniele:** answer the three decisions; approve the production migration
  («ready»).
- **Risk:** a guest left `uncertain` is not filed until the host decides. The
  daily overdue alert (Round 70) must include `uncertain` rows, so none is
  forgotten. This is part of Phase 2.
- **Estimate:** 2–3 working days (the audit's estimate agrees).
