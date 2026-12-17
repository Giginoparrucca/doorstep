# Round 89 — Established hosts: short reminder instead of the setup card, the referral banner, and an admin view identical to the host's

**Confirmed by Daniele on 17 December 2026** («Go ahead with Round 89») after the plain-language recap.

## Why

- The setup card («Avvio struttura», Round 51) is recomputed from live settings every time. Hosts who have used WelcomeBnB for weeks see the full 5-step card again for a step they will never do (the test check-in) or a small setting. Production, 17 Dec: Bedda Matri Loft (46 guests filed), Antica Torre (38, setup completed on 21 Oct), Casa Flora Taranto (23).
- While any onboarding card is on screen, the Round 84 referral banner never shows, and its rule also requires completed setup.
- «Vista come host» (admin `?p=`) hides the referral card/gift/banner, the subscription banner, the notifications card and the account e-mail card, and computes the setup checklist with the signed-in admin's account (wrong notification settings, onboarding row and dismissals). Troubleshooting needs exactly what the host sees.

## Definitions

- A property is **in use** when it has at least one real guest (not test, not deleted) sent to the police (`alloggiati_status = 'filed'`), or when its setup was completed once (`host_onboarding.completed_at`).
- A host is **established** when any of their properties is in use.

## What changes

- **Properties in use:** the test check-in step counts as done (real guests did it for real). Other missing steps appear as one line («Da completare: calendario · Completa»), dismissible with the same «Nascondi» state; the orange dot stays. Nothing when nothing is missing. New properties keep the full card.
- **Referral banner:** shown to established hosts (instead of «setup completed»); a reminder line does not block it — only the full setup card and the billing banner do. Other rules unchanged (dismiss, 30 days + new autofiled check-in, never with billing).
- **Admin view:** one admin-only, journalled server read (`host_view_state` on `/api/admin-host-health`) returns the property owner's state: access/billing state, referral summary (built read-only from the tables — no code created), notification settings and devices (labels/dates only), account e-mail (+ pending change), onboarding row, established flag. The console uses it in admin view to render the same cards, read-only. Host-only controls (copy/share the invite link, close the banner, notification changes, e-mail change, setup dismissals, test check-in) stay locked even with «Abilita modifica».

## Does not touch

Referral rules and rewards; billing; police filing; guests; the setup steps for new properties. No database change.

## Phases

| Phase | Scope | Test gate (plus the whole suite) |
|---|---|---|
| 1 — In-use reminder | `lib/onboarding-readiness.js` (test step done when in use), `host-onboarding.js` (in-use flag, one-line reminder) | Readiness unit cases; browser IT/EN 390/1280: new property → full card; in use with a missing step → one line; in use with only the test step missing → nothing, no dot |
| 2 — Referral banner for established hosts | `host-referral.js` (established flag; only the full card blocks) | `bannerDecision` cases; browser: banner with the reminder line, not with the full card or billing |
| 3 — Admin view = host view | `api/_admin-host-view.js` + action in `admin-host-health.js`; console in admin view renders owner data read-only | Handler: admin gate before reads, journalled, no code created, summary equal to `referral_my_summary` for the same user (PGlite), no secrets (no push endpoint keys); browser: admin view shows the same cards with the owner's data and every host-only control locked, also with «Abilita modifica» |
| 4 — Close | Full suite, CI, merge, deploy, live checks, CHANGELOG | `npm run test:all`, CI, `npm run test:live` |
