# Round 80 — AI model resilience: one setting, a backup model, a daily check

Confirmed by Daniele on 1 December 2026 («Alerts on email. … Only then you can
start round 80», after the hotfix and the Round 79 video test were confirmed the
same day).

## Why

On 30 Nov 2026 Anthropic retired `claude-sonnet-4-5`. The guest document scan,
the guest chat and the host tax-rule reader all stopped working until a guest
saw the error (hotfix PR #370). A fully automatic jump to «the newest model» is
not safe: models change their accepted settings (the hotfix needed a thinking
setting that every other model rejects) and their behaviour. Instead: one place
for the choice, an automatic backup, and an early warning.

## What

1. **One model setting** — `lib/ai-models.mjs`: the primary and the backup model,
   each with the request settings it accepts (its «profile»). Vercel variables
   `AI_MODEL_PRIMARY` / `AI_MODEL_BACKUP` can switch to another model that has a
   profile, without new code; an unknown value is ignored (logged) and the
   default stays.
2. **Automatic backup** — every AI call (scan, chat, tax reader) goes through one
   helper. If the primary answers «model not found / retired / not supported»
   (404, or a 400 about the model) or is overloaded/unavailable (429 after the
   provider's retries, 500, 503, 529), the same request is sent once to the
   backup with the backup's own settings. Guests and hosts see no error. Each use
   of the backup is recorded and emailed (at most one email per model and reason
   per day).
3. **Daily check** — a scheduled job sends each configured model a tiny request
   (a few tokens). A failure is recorded and emailed the same day. Each model
   also carries its announced retirement date when one is known; a date within
   60 days is emailed as a warning. The dates live in the code and are updated
   when Anthropic announces them.
4. **Guard test** — kept from the hotfix: only models with a profile may appear
   in the server code.

Alerts go by **email** (Daniele's choice) through the existing Resend sender, to
the addresses in `public.admin_users`, read when the alert is sent (no address
in code, settings or logs).

## Design notes

- Primary `claude-sonnet-5-5` with `thinking: {type: 'between_tools'}` (thinking
  off). Backup `claude-opus-5-5` with `output_config.effort: 'low'` (its thinking
  cannot be turned off; low keeps it short). Both accept vision, documents and
  `web_search_20260209`. The backup costs more per token; it runs only while the
  primary fails.
- Chat streaming: the backup decision is made on the HTTP status, before any
  byte is sent to the guest.
- Events table `public.ai_model_events` (migration): kind (`backup_used`,
  `check_failed`, `check_ok`, `retirement_soon`), model, short reason code,
  time. Service role only (RLS on, no policy, explicit grants). No guest data,
  no prompt or reply text. Kept 90 days (purged by the daily check).
- The daily check rides the existing daily cron (`/api/ical-sync`, 04:00 UTC,
  `CRON_SECRET`), so no new schedule slot.

## Phases

| Phase | Scope | Test gate (plus the whole suite, every phase) |
|---|---|---|
| 1 — One setting and the backup | `lib/ai-models.mjs`, helper used by scan, chat (stream and not), tax reader; events table; backup email. | Unit: profiles, env override (valid/unknown), backup on 404 / model 400 / 529 / 503, no backup on other 400s or 401, one retry only, stream path decides before writing; each caller sends the right settings to each model; email throttled; table grants in PGlite. Production migration verified by the schema-drift lookup. |
| 2 — Daily check and warnings | Check in the daily cron, retirement dates, 60-day warning, 90-day purge. | Unit with fictional transport: OK, failure → event + email, retirement within 60 days → warning once a day, purge; cron auth. Live smoke. |
| 3 — Tests and close | Full regression, live checks, CHANGELOG, a test alert email to Daniele. | `npm run test:all`, CI, `npm run test:live`, Daniele receives the test email. |

## Not touched

Prompts, answers and what guests/hosts see; the Round 79 video conversion (no
AI); guest data; Alloggiati, statistics and tourist-tax outputs.

## Owner items and risks

- Make sure Anthropic's email notices reach Daniele (retirement announcements).
- Cost: the daily check is a fraction of a cent per day; the backup is about
  twice the price per token of the primary, only while it is in use.
- If both models fail at once the features fail as before, and an email is sent.
