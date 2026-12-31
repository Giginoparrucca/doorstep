# Round 93 — The free trial starts from the first guest check-in

**Confirmed by Daniele on 31 December 2026** («Confirm Round 93. But make sure it doesn't clash with the referral icon»).

Daniele's choices:
- the trial starts at the **first real guest check-in** (any property of the host, test check-ins excluded);
- hosts with no check-in have a trial **not started yet** (no end date, no reminders);
- where he set an end date by hand, the **later** date wins;
- the **sign-up date** stays visible in the admin host details («Gestisci»), not in the main list;
- the host console shows a **permanent trial line** that does not clash with the 🎁 referral button.

## Why

Since 17 November 2026 the trial starts at registration (`20261117090000_trial_from_registration.sql`). A host who signs up early and needs weeks to set up uses the trial before welcoming a single guest.

Production on 31 Dec 2026, read-only: billing not launched (`launch_at` empty); 28 hosts with a subscription row:
- 9 `free_forever` (untouched);
- 19 `trialing`: 6 with a check-in, 13 without; 6 have a trial Daniele extended by hand.

## What changes

1. **Database rule** (Phase 1, migration):
   - `billing_first_checkin_at(user)`: the earliest non-test check-in (`submitted_at`, else `created_at`) on the host's properties, deleted ones included (the check-in happened).
   - **Not started** = `status 'trialing'` with `trial_started_at` and `trial_ends_at` empty. `billing_access_state` answers a new state `trial_pending` with full access: without it, after the launch, an empty end date would fall into grace and then read-only.
   - Every state, `prelaunch` included, carries a `trial` object (`pending`, `started_at`, `ends_at`, `days_left`) for the console line.
   - **Start on the first check-in**: a trigger on `checkins` (after insert, non-test) starts a not-started trial: start = the check-in time, end = the Rome-day rule with `trial_days` (30), one `trial_started` billing event «first check-in».
   - `host_access_state` and `accept_my_invite` no longer start the trial at registration: a new row starts not started, or from the first check-in if one exists.
   - **Recalculation of the 19 trialing hosts**:
     - with a check-in: end = first check-in + 30 days; for hosts Daniele extended by hand, the later of that and his date;
     - without: not started.
     - One `trial_recalculated` event each, with old and new values. `free_forever` untouched.
   - Referral rewards stay **banked** while the trial has not started (otherwise, after the launch, a reward would start a trial on its own).
   - `billing_launch_candidates` handles not-started trials (no «trial already ended» warning).
2. **Host console** (Phase 2):
   - a permanent line on the dashboard, with its own icon (⏳, not 🎁) and its own place, not in the header beside the referral button:
     - «⏳ I tuoi 30 giorni di prova gratuita partono dal primo check-in di un ospite»;
     - «⏳ Prova gratuita: ancora N giorni (fino al G mese)»;
     - «⏳ La prova gratuita è terminata il …» (before the launch only; afterwards the existing banners take over).
   - None for free-for-life, paid or admin.
   - Trial e-mails: no reminder for a not-started trial (already true: `milestoneFor` acts only on `trial`).
   - Checked on a phone-sized screen together with the referral button.
3. **Admin** (Phase 3): the billing list shows the trial start (first check-in, or «non iniziata») and end. The **sign-up date** (`billing_registration_at`) appears only in the host's «Gestisci» panel.

## Does not touch

Prices, payments, Stripe, grace and read-only rules after a started trial, free-for-life hosts, the billing launch, referral reward amounts.

## Phases

| Phase | Scope | Test gate (plus the whole suite) |
|---|---|---|
| 1 — Rule in the database | Migration as above; Daniele's «ready» before `apply_migration`. | PGlite on the real Round 72/17-Nov/Round 84 migrations, then this one twice: first check-in start, trigger once only, test check-ins ignored, not started → `trial_pending` with access after launch, `trial` info prelaunch, recalculation (later date wins, free-for-life untouched, events), referral rewards banked while not started; schema-drift lookup in production. |
| 2 — Host console line | Dashboard line IT/EN, three states, ⏳ icon, separate from the 🎁 button. | Browser test at phone width: the line's three states, no overlap with the referral button, nothing for free-for-life. |
| 3 — Admin | List: start/end from the new rule; «Gestisci»: sign-up date. | Admin test: list columns, sign-up date only in the details. |
| 4 — Close | Read-only production check: every host's dates follow the rule; full suite, CI, deploy, live smoke, CHANGELOG. | Production query results recorded (counts only). |

## Anything Daniele needs to do

- Say «ready» before the Phase 1 migration is applied to production.

## Risks

- Small: billing has not launched, and every recalculation is logged with the old value.
- A host with no guests never starts the trial. If everyone should be on a clock at the launch, that is a separate decision.
