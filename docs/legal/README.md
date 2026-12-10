# Host Terms of Service — how they work and how to publish a new version

Round 69 (`PLAN_round69_host_terms.md`). Hosts accept the Terms of Service (Condizioni Generali) and Annex A (the DPA) in the host console, with a separate approval of the art. 16 clauses (arts. 1341-1342 c.c.), confirmed by a one-time code sent to their account email.

## Where things are

| What | Where |
|---|---|
| Served texts (the exact bytes hosts read and accept) | `legal/CONDIZIONI_GENERALI_vN.md`, `legal/ALLEGATO_A_DPA_vN.md` (the `legal/` folder is deployed; `docs/` is not) |
| Annex A source | `docs/compliance/DPA_TEMPLATE.md` — `legal/ALLEGATO_A_DPA_v1.md` must stay a byte-identical copy (test `round69-host-terms-db`) |
| Versions | table `legal_documents` (one row per version: file paths, SHA-256 of both texts, art. 16 clause list, `requires_reacceptance`, `published_at`) |
| Evidence | table `host_terms_acceptances` — append-only; nothing can change or delete a row, except recording the receipt email id once |
| One-time codes | table `host_terms_codes` (keyed hash only; purged daily after 1 day) |
| Server | `api/_host-terms.js`, reached at `/api/host-terms` (rewrite onto `/api/guest`) |
| Console window | `host-console.html`, Round 69 block (`ensureHostTerms`) called from `init()` |
| Admin | Admin → Hosts & Properties → column "Terms" (version · date, or "Non accettate") and "Scarica prova" (JSON for a dispute file) |

## Environment variables (Vercel, Production + Preview)

- `HOST_TERMS_PEPPER` — random secret (`openssl rand -hex 32`), marked Sensitive. Keys the code hashes. Without it no code can be issued. Do not change it while codes are pending (changing it only invalidates codes not yet used; recorded acceptances are unaffected).
- `HOST_TERMS_ENFORCE` — `true` turns the requirement on. Unset or anything else = off: the server reports every host as accepted and no window appears. Background work (Alloggiati autofile, reminders, calendar sync, guest check-ins) never depends on it.

## Turning the requirement on (first time)

1. The SRLS exists. Fill the bracketed fields in `legal/CONDIZIONI_GENERALI_v1.md` (ragione sociale, sede, P. IVA/C.F., REA, PEC, foro, data di entrata in vigore, Annex A version) and remove the "BOZZA" banner, with the lawyer's approved wording.
2. Update the v1 row: the migration `supabase/migrations/20261101090000_round69_host_terms.sql` seeds v1 with the file hashes and the art. 16 list. Regenerate those values from the final file (the test `round69-host-terms-db` fails until the seed matches the file), commit, and re-apply the migration to production. Re-running it updates v1 only while no host has accepted it; once someone accepts a version it is frozen by a trigger.
3. Merge; check the protected run's `schema-drift.test.live.mjs` passes.
4. Set `HOST_TERMS_ENFORCE=true` in Vercel (Production) and redeploy. Every host is asked at their next console load.
5. Consider a one-off email asking hosts to log in: hosts who never log in never accept (their filings keep running).

## Publishing a new version (v2, v3, …)

1. Add new files `legal/CONDIZIONI_GENERALI_v2.md` (and, if Annex A changed, `legal/ALLEGATO_A_DPA_v2.md`). Never edit a version that has been accepted.
2. Decide `requires_reacceptance`:
   - `true` when the change touches an art. 16 clause (terms art. 14.2), prices or paid plans (art. 4), or anything material: every host is asked again at the next load.
   - `false` for corrections that do not need a new acceptance: hosts who accepted an earlier version are not asked again.
3. Add a new migration inserting the `legal_documents` row (kind `host_terms`, version, file paths, SHA-256 of the exact committed bytes, art. 16 clause list as `[{"ref":"…","label":"…"}]`, `requires_reacceptance`, `published_at`). A future `published_at` schedules it: the server ignores it until then. Extend the DB test so the seed matches the new files.
4. Apply to production, merge, check schema-drift. Terms art. 14.1: announce changes by email and in the service at least 30 days before they apply.

## Evidence for a dispute

Admin → Hosts & Properties → "Scarica prova" downloads every acceptance row of that host (version, text and annex SHA-256, times of general acceptance, specific approval and code verification, host kind, method `password_login+email_otp`, account email, IP, user agent, receipt email id) plus the version rows they refer to. Together with the committed text at that version (git history) and the receipt email, this shows what was accepted, when and how. Retention: life of the account plus 10 years (ROPA activity 12).

## Questions for the lawyer (Round 72 — economic terms)

Round 72 added the economic conditions to the v1 draft (`legal/CONDIZIONI_GENERALI_v1.md` Art. 4, 13.2 and four new Art. 16 items: 4.4, 4.5, 4.6, 13.2). Still marked BOZZA. Please confirm or correct:

1. Is a **full refund within 14 days of the first payment** (Art. 4.8) the right way to meet the consumer withdrawal right (art. 52 ff. Codice del Consumo), instead of the pro-rata rules of art. 57?
2. Does the **tacit annual renewal** (Art. 4.4) need anything beyond the 30-day reminder email and the specific approval under art. 1341 c.c.?
3. Is **read-only mode after non-payment** (Art. 4.5) acceptable, given that exports and data download always stay available and police filing for guests already invited keeps running?
4. Is **"IVA inclusa"** the correct price display for both private hosts (consumers) and business hosts with a partita IVA?

Also note: the trial end date is deliberately *communicated* (email + console) and never promised as "30 days from signing" (Art. 4.1): existing hosts get the date Daniele sets at launch (≥ 7 days' notice), new hosts 30 days from activation.

## Questions for the lawyer (Round 84 — referral program «Invita un host»)

Draft clause: `legal/CONDIZIONI_GENERALI_v2.md` art. 4.9 (not published; v1 has been accepted by 14 hosts, so the clause needs a new version with re-acceptance, announced 30 days ahead under art. 14.1). Please confirm or correct:

1. **Referrer sees the invited person's first name and status** (requested / invited / registered / active / not valid). Is legitimate interest (art. 6(1)(f)) enough, with the notice on the request page («All'host che ti ha invitato mostriamo solo il tuo nome di battesimo e lo stato della richiesta»), or is consent needed?
2. Does **voiding unused months in case of abuse** (art. 4.9, last sentence) need to be listed in art. 16 (specific approval) as a clause in the Provider's favour?
3. Are **free months with no cash value**, accumulated before payments start, a prize or promotion under the DPR 430/2001 rules (concorsi e operazioni a premio), or a simple contractual discount?
4. Is the **privacy notice on the request page** (`invito.html`) sufficient for a prospect who leaves name, e-mail and phone, before any account exists?
