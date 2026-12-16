# Round 88 — Referral reward e-mails retried until they arrive (audit WBNB-Y010)

**Confirmed by Daniele on 16 December 2026** («Go ahead in your proposed order», with the proposed answers). Source: weekly audit finding `WBNB-Y010`; held for a Round because it needs a database change. Private draft: `state/rounds/WBNB-Y010-c1.md` in the private audit repository.

## Why

When a referral qualifies (Round 84), `api/_referral-tick.js` sends two e-mails once: the alert to Daniele and «Hai guadagnato 2 mesi gratuiti» to the referrer. A mail-service hiccup or a stop half-way loses them for good (only a counter records the failure). The months are saved, but nobody may hear about them.

Production, 16 Dec 2026: no referral exists yet, so no e-mail has been lost.

## What changes

- Hosts: the referrer e-mail still arrives after a temporary failure (sometimes later), never twice.
- Daniele: Ops → Referral shows notifications that keep failing or have no address, with «Riprova».
- Guests: nothing.

## Does not touch

Qualification, months, when they apply, the request page, police filings, billing, the e-mail wording.

## Decisions (Daniele, 16 December 2026 — proposals accepted)

1. 6 tries: after 10 min, 30 min, 2 h, 6 h, then 24 h from the previous try; then «failed» with «Riprova». Nothing else automatic.
2. No usable referrer address → no retries, shown at once as «no address» with «Riprova»; the alert to Daniele still goes.
3. Rejecting a referral cancels its unsent e-mails (shown as «cancelled»).
4. No automatic resend for referrals that qualified before this change (none exist); «Riprova» is available per notification.

## Phases

| Phase | Scope | Test gate (plus the whole suite) |
|---|---|---|
| 1 — Database | `referral_notifications` (one row per referral × kind `admin_alert` / `referrer_reward`, unique), filled in the same transaction as qualification; status `pending` / `sent` / `failed` / `no_address` / `cancelled`; attempts, next try, last error code (never an address or a message body); service role only; rejecting cancels pending rows | PGlite with the real Round 84 migration: one row per kind exactly once; role probes; reject cancels; re-run changes nothing |
| 2 — Sender | The existing 10-minute referral tick sends due rows (claimed atomically, so two ticks never send the same row), backoff schedule, Resend idempotency key per row, gives up after 6 | Fake transport: retry schedule, idempotency key, no double send under two ticks, no address → `no_address` without trying, cancelled never sent |
| 3 — Admin | Ops → Referral: failed / no-address / cancelled rows with «Riprova» (admin-only, audited) | Handler: non-admin refused before any read; retry resets one row; browser IT/EN 390/1440 |
| 4 — Close | Full suite, PR, CI; migration after Daniele's «ready»; drift; deploy; live checks; CHANGELOG (states whether any referral qualified before deploy) | `npm run test:all`, CI, `test:live`, drift |

## Owner items and risk

- Daniele: «ready» before the production migration.
- Risk: the mail service accepts a message but the reply is lost → a retry could duplicate it; the per-row idempotency key makes the service drop the repeat.
