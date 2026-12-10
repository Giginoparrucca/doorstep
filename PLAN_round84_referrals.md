# Round 84 — Referral program: «Invita un host, 2 mesi gratis a testa»

Specification written 10 December 2026 at Daniele's request (drafted as «Round 83»; renumbered because Round 83 is the audit fixes). **Confirmed by Daniele on 10 December 2026**: «go ahead, including recording automatic vs host filing».

## Why

Word of mouth between hosts is the cheapest way to grow. Every host gets a personal link. A friend who signs up through it, and whose first check-in is then sent to Alloggiati **automatically by WelcomeBnB**, earns **2 free months for both hosts**. No money changes hands: rewards are free time only. That works today, before the SRLS exists and before any billing (`billing_settings.launch_at` is null, so every host is `prelaunch`).

## Decisions already taken (Daniele, 10 December 2026)

- Reward: **2 months to the referrer + 2 months to the referred host**, per qualified referral. **No cap**: a host may stay free for as long as they keep bringing customers.
- Qualification: **only automatic filing counts**. A referral qualifies on the referred host's first check-in with `is_test = false`, `deleted_at is null`, `alloggiati_status = 'filed'`, `filing_method = 'portal_autofile'` and `receipt_path is not null` (the receipt comes from the Police via the Round 52 collector, so it cannot be faked). `portal_host`, `host_declared` and `late_questura_pec` never qualify.
- One reward per **owner**, not per property or CIN: a host cannot refer themselves through a second account (same e-mail, phone, or an existing account/contact).
- Signup stays **invite-only**. The link leads to an access request; Daniele approves with one click (existing invite flow).
- A person who is **already a contact or a host before using the link** does not count as a referral.
- Visibility: **dashboard card + gift icon in the header + a banner with rules** (below). Never a permanent banner.
- **E-mail alert to Daniele** on every new referral request and on every qualification.
- Before launch the host sees **«mesi gratuiti accumulati»**. Never «prova», countdowns, prices or anything implying billing or a company exists.

## What changes

- **Hosts:** a «Invita un host» card on the dashboard (personal link, Copy, WhatsApp, status of each referral, months earned); a gift icon in the header of every page opening the card; a dismissible banner after onboarding; an e-mail when one of their referrals qualifies.
- **Prospects:** a short «Richiedi accesso» page opened from the link (name, e-mail, phone, privacy line).
- **Admin (Daniele):** «Segnalato da» on contacts; a Referral panel; alert e-mails; months included in «Lancia».
- **Guests:** nothing.

## Does not touch

Guest check-in form; Alloggiati filing, autofile scheduling and the receipt collector (only **read**, apart from recording `filing_method` at the moment of filing — see «Filing method recording»); SPOT/regional/tax builders and goldens; prices, Stripe/payments (Round 73); Round 69 OTP mechanics; Round 82 open check.

## Filing method recording (decision 10 December 2026)

Before this Round, `checkins.filing_method` existed (Round 70) but no code path set it: in production all 355 real filed check-ins had it NULL, so the qualification rule could never be met. Daniele approved recording it at the moment of filing:

- automatic filing (Round 49 autofile tick) → `portal_autofile`;
- host «Send» in the console → `portal_host`;
- existing `host_declared` / `late_questura_pec` paths unchanged.

When and how WelcomeBnB sends to the Police does not change: only one extra column is written in the same update that marks the row filed. Older filings stay NULL and never qualify (the first qualifying check-in is always a new one). Test: each path writes its value; a NULL row never qualifies.

## Constraints (recurring gotchas)

- **RLS + explicit GRANTs** on every new table/function, with per-role probes (anon, authenticated, service_role, admin). RLS without the GRANT fails silently; the GRANT without RLS leaks.
- `billing_events.action` has a **fixed allowed list** (Round 72). Any new action (`referral_reward_applied`) must be added to that check in the migration, and the test must build `billing_events` from the **real** Round 72 migration, not a simplified table (same failure as the `login_email_change_admin` hotfix).
- Vanilla JS, no framework/bundler; `h()` strings single-line; IT/EN through the existing i18n dictionaries; **no user-supplied text through `innerHTML`**.
- Migration `supabase/migrations/<ts>_round84_referrals.sql`: re-runnable, PGlite-loadable; not shippable until `scripts/schema-drift.test.live.mjs` finds it in production.
- Vercel Pro: prefer mounting on existing functions; a new entry point updates the exact function-list test.
- Admin gate on the server: caller JWT → `/auth/v1/user` → `rpc/is_admin` with the caller's JWT. Never a client flag.
- E-mail through Resend, same pattern as `_notify-host.js` / `admin-invite-host.js`. No guest data in any referral e-mail.
- Dates in `Europe/Rome`. Months are **calendar months** added to the last free day.
- Rate limiting via `_rate-limit.js`; CORS via `_cors.js`.

## Data model (Phase 1)

- `referral_codes` (`user_id` pk, no FK to auth.users): `code` (8 chars, unambiguous alphabet, unique, case-insensitive), `created_at`, `disabled_at`, `banner_dismissed_at`, `banner_last_shown_at`. Host SELECTs own; writes through SECURITY DEFINER functions only.
- `referrals`: `id`, `referrer_user_id`, `contact_id` (→ `host_contacts.id`, unique), `referred_user_id` (unique, null until registered), `status` (`requested`, `invited`, `registered`, `qualified`, `rejected`), `qualifying_checkin_id`, `qualified_at`, `rejected_reason`, `created_at`, `updated_at`. No host access to the table directly; admin via the service-role endpoint.
- `referral_rewards` append-only (UPDATE only of `status`/`applied_at` by service_role; DELETE/TRUNCATE blocked): `id`, `referral_id`, `user_id`, `role` (`referrer`, `referred`), `months` (2), `status` (`banked`, `applied`, `void`), `applied_at`, `created_at`. Unique (`referral_id`, `role`).
- `host_contacts`: add `referred_by_user_id uuid` (source `referral` already exists).
- `referral_my_code()` SECURITY DEFINER: returns the caller's code, creating it on first call.
- `referral_my_summary()` SECURITY DEFINER: for the caller only — code, list of their referrals with **first name only** + status + dates, months banked and applied, banner state. Never e-mail, phone or surname of the referred person.
- `referral_qualify(p_user uuid)` service_role only: idempotent qualification check (rule above) creating both reward rows exactly once.
- Retention: referrals and rewards kept with the host account (ROPA entry, Phase 6).

## Phases

| Phase | Scope | Test gate (plus the whole suite, every phase) |
|---|---|---|
| 1 — Data model + filing method | Migration (3 tables, `host_contacts` column, 3 functions, grants, append-only trigger, `billing_events` action added); autofile and host Send record `filing_method` (shipped first so new filings are marked from now on) | PGlite with the real Round 72/77 migrations: code created once and stable; summary shows only own referrals and only first names; another host/anon cannot read anything; rewards append-only incl. owner; unique reward per referral/role; qualification idempotent; migration re-run changes nothing; grant probes per role; autofile writes `portal_autofile`, host Send writes `portal_host` |
| 2 — Access request page and alert | Public «Richiedi accesso» page from `?ref=CODE` (IT/EN, 390/1440): name, e-mail, phone, privacy line + link; honeypot + rate limit per IP and per code. Server: valid active code; normalise phone (`host_contacts_phone`); refuse self-referral (e-mail/phone of the referrer) and **do not** create a referral if the e-mail/phone is already a host account or contact; otherwise create `host_contacts` (source `referral`, stage `lead`, `referred_by_user_id`) + `referrals` (`requested`). **Same generic success answer in every case** (no account enumeration). E-mail to `ADMIN_ALERT_EMAIL` (default `welcomebnbadmin@gmail.com`): name, e-mail, phone, referrer, button to the contact in admin | Handler: invalid/disabled code, honeypot, rate limit, self-referral, existing account, existing contact each create no referral and answer generically; valid request creates exactly one contact + referral + one alert; double submit idempotent; no guest data in the e-mail; browser IT/EN 390/1440 |
| 3 — Admin | Contacts: «Segnalato da <host>» chip; invite from a referred contact uses the existing invite flow and moves the referral to `invited`; registration links `referred_user_id` (same e-mail match as `host_contacts_sync`) → `registered`. Referral panel: list with status, qualifying check-in date, months; «Rifiuta» with required reason (voids banked rewards). Audit log entries | Handler: non-admin/forged refused before any read; invite → invited; registration → registered; reject voids rewards and needs a reason; admin browser 390/1440 |
| 4 — Qualification and rewards | Run `referral_qualify` from the existing ten-minute Alloggiati tick **after** receipts are attached (no new cron, no filing call). On qualification: both reward rows; alert e-mail to Daniele («Referral qualificato: <referrer> +2 mesi, <referred> +2 mesi»); e-mail to the referrer («Hai guadagnato 2 mesi gratuiti»). Applying: **prelaunch** → rewards stay `banked`; **after launch** → trialing: extend `trial_ends_at`; active: extend `paid_until`; free_forever: stay banked, no effect; each application logs `billing_events` `referral_reward_applied` and marks the reward `applied`. **Lancia**: the suggested last free day for each host adds their banked months; the preview shows them; launch marks them `applied` in the same transaction | Fake transport + PGlite: each non-qualifying filing method ignored; test/deleted/missing receipt ignored; qualifies once only across repeated ticks; rewards per role; prelaunch banked; launch adds exact calendar months (month-end and DST cases) and applies once; post-launch trial and paid extension; free_forever untouched; billing_events from the real Round 72 migration accepts the new action; e-mails once each |
| 5 — Host console | Dashboard card «Invita un host, 2 mesi gratis a testa» in `#dashboardContent`: link, Copia, WhatsApp (prefilled IT/EN message with the link), referral list (first name + Richiesta inviata / Invitato / Registrato / Attivo ✓ / Non valido), «mesi gratuiti accumulati» before launch (after launch: «aggiunti al tuo abbonamento»), one line: «Valido quando il tuo invitato attiva l'invio automatico ad Alloggiati». Gift icon in the header of every page opening the card. **Banner rules:** only after `host_onboarding.completed_at`; never together with the billing or onboarding banner (priority billing > onboarding > referral); dismissible; shown again at most once every 30 days and only after a new autofiled check-in since dismissal; never in admin `?p=` view. Update the bilingual host guide (`host-guides.js`) | Browser IT/EN 390/1440: card and icon present; banner hidden during onboarding, hidden while billing/onboarding banner shows, dismiss persists, 30-day + new-check-in rule; prelaunch wording never says «prova»; WhatsApp URL encodes the link; no horizontal scroll; admin `?p=` never shows the banner |
| 6 — Terms, privacy, records | `legal/CONDIZIONI_GENERALI_v1.md`: referral clause (2+2 months per qualified referral, automatic filing required, one per owner, no cash value, WelcomeBnB may verify and void abuse); in place only while v1 has 0 acceptances, else `_v2` with re-acceptance (Round 69/72 rule); keep BOZZA. Short privacy notice on the request page (purpose: contact and onboarding; data not shared with the referrer beyond first name and status). ROPA «Programma referral». Lawyer question added to the brief (referrer seeing the first name and status of the referred host) | Round 69 tests: seed hash = file hash; clause list updated; production acceptances counted before choosing v1/v2 |
| 7 — Regression and close | Full regression, CI, live checks, CHANGELOG close. Daniele's test: a second test account requests access through his link, he invites it, a filed autofile check-in on a non-test property qualifies it (or a controlled production check with his explicit approval) | `npm run test:all`, CI green, `npm run test:live`, schema-drift finds the migration, Daniele's check |

## Owner items and risks

- **Daniele:** confirm the card/banner wording; set `ADMIN_ALERT_EMAIL` if not the Gmail admin address; approve the production migration; decide in Phase 7 how to test qualification on a real filing.
- **Not now:** Telegram alerts to Daniele (possible later, reusing the host bot), public self-signup, cash/affiliate programme for commercialisti and associations.
- **Risk:** a friend who never turns on automatic filing never qualifies. The card says so plainly so nobody feels cheated.
- **Risk:** the referrer sees the referred person's first name and status; covered by the request-page notice and the lawyer question.
- **Company status:** nothing in this round may show a company name, P.IVA or «S.r.l.».

## Implementation notes (Claude, 10 December 2026)

- **One migration for the whole Round** (`20261210120000_round84_referrals.sql`), so Daniele approves one production change: Phase 1 tables and functions, plus `referral_apply_rewards` (Phase 4) and the admin-log actions (Phase 3).
- **Qualification is stricter than specified:** besides `filing_method = 'portal_autofile'` and the receipt, the check-in must appear in an immutable `alloggiati_filing_log` row with trigger `autofile` and outcome `filed`. The reason: hosts can update their own check-ins and upload a receipt from the browser. A database trigger now also refuses any portal filing method written by a host.
- **Lancia:** `billing_launch` is unchanged. Most hosts already have a subscription row, which the launch skips. Instead, the preview shows each host's banked referral months, and a real launch calls `referral_apply_rewards` right after. The ten-minute tick retries, and applying is idempotent. Months are added one reward at a time, so several rewards that cross a month-end can lose a day (31 Aug + 2 = 31 Oct, but 30 Sep + 2 = 30 Nov).
- **Request page:** `/invito.html?ref=CODE`. The alert links to admin «Utenti», where the contact appears with «Segnalato da». Rate limits: 5 per address per hour, 20 per day, 30 per code per day. Too many attempts answer «Troppi tentativi», which still reveals nothing about accounts.
- **Terms:** v1 has 14 acceptances in production, so the clause is in a **draft** `legal/CONDIZIONI_GENERALI_v2.md` (art. 4.9). It is **not published**: publishing makes those 14 hosts accept again, needs 30 days' notice (art. 14.1), and waits for the lawyer's answers (`docs/legal/README.md`).
