# Round 81 — Umbria Turismatica: clearer instructions, empty-day check, monthly reminder

Confirmed by Daniele on 7 December 2026 («Go ahead») after the plain-language recap.

## Why

The Umbria export (Round 58: `lib/regional-exports.js` `umbriaFile`, format
`umbria`; `host-regional-exports.js` dialog, daily table, ZIP for several days;
`docs/REGIONAL_EXPORT_FORMATS.md` source [12]) produces one Turismatica `.txt` per
day. A real host in Umbria (an ostello) is about to use it, so the steps must be
unmistakable and the monthly deadline must not be missed. Accuracy over scope.

Turismatica rules (official mini-guide + Regione Umbria page):
- one `.txt` per day; the date inside must match the day chosen in the portal;
- days are loaded in date order (a day is refused if the previous one is missing);
- uploading a day that already has data replaces it;
- the month is submitted («comunicazione telematica») by the 5th of the following
  month, then it locks unless the regional office reopens it;
- SPID-only login, no API: WelcomeBnB cannot upload for the host. **No automatic
  upload, scraping or SPID automation is built or suggested.**

## Phases

| Phase | Scope | Test gate (plus the whole suite, every phase) |
|---|---|---|
| 1 — Umbria instructions | Dialog: after the download button, format `umbria` only, four IT/EN steps (unzip; one file per day in date order; check each result; monthly submission by the 5th), keeping «Scaricare non significa aver comunicato i dati.» Other formats' notes unchanged. Compliance Guide: the same short guidance from the shared region data (no second hand-kept copy). | Note text per language; other formats unchanged; Compliance Guide text from the shared data. |
| 2 — Days with no arrivals or departures | Read the official sources ([12] record layout, the TXT example, the operator manual «Inserimento tramite upload da file .txt»). If a source states the shape of a no-movement day, follow it exactly and lock it with a test. If not, keep the output, record the open question in the formats doc and CHANGELOG, and show one IT/EN line in the dialog when the period has such days. | Behaviour per the finding; Umbria output byte-identical unless an official rule changes it (stated exactly). |
| 3 — Old «Riepilogo Mensile (C/59)» card | Hidden for properties whose regional format is a real import file (`ross`, `puglia`, `umbria`, `trentino` — the `native` list of `host-regional-exports.js`), kept elsewhere; re-evaluated on property change. `exportISTAT` stays. | Hidden for Umbria/Veneto/Puglia/Trentino, visible for Campania; switching property updates it. |
| 4 — Monthly reminder email | On the 1st (Europe/Rome), email the owner of each non-deleted Umbria property with ≥ 1 submitted, non-test check-in overlapping the previous month: files ready in Export, one file per day in date order, submit by the 5th, link to Export. Host's language (`properties.host_language`, IT default). No guest data, no counts, no attachments, no server-side files. Existing Resend path; existing daily cron (`/api/ical-sync`, as Round 80). Once per property per month: `turismatica_reminders` (property_id, month, sent_at, unique), migration `migration_round81_turismatica_reminders.sql`, RLS on, service role only, explicit GRANT/REVOKE, schema-drift. Counts-only logs. Optional Ops line with the last run. | Only Umbria; only last-month activity; test/deleted/draft check-ins ignored; once per month (second run sends nothing); language; no address or guest data in logs; cron wiring; DB grants (PGlite). |

Browser test of the Umbria dialog at 390 and 1280 px in IT and EN. Full regression
every phase. Byte-identical: ROSS1000, SPOT Easy, SPOT Online, Alloggiati, Trento,
summary CSV, PayTourist, tourist tax.

## Not touched

The other regions' files and notes, Alloggiati, tourist tax, guest pages. No
upload to Turismatica of any kind.

## Production and owner items

- Daniele approves the migration (asked before applying).
- After deploy, on his property «Test» (region Umbria): Export shows the Umbria
  tile and the new steps; the old C/59 card is hidden.
- The reminder is triggered once for that property only (no real host is emailed
  during testing).
- Risk: if no official source settles the no-movement day, the ostello may need to
  enter such days by hand on Turismatica; the dialog says so.
