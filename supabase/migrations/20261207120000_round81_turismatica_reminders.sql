-- Round 81 Phase 4 — monthly Turismatica reminder (PLAN_round81_umbria_turismatica.md).
-- One row per property and month for which the reminder email was sent, so a
-- property gets it at most once a month. Written and read by the server (service
-- role) only. No guest data, no address: property, month (first day), time.
-- Tables created by SQL do not inherit grants: explicit REVOKE/GRANT below.
-- Idempotent: safe to run twice.

BEGIN;

CREATE TABLE IF NOT EXISTS public.turismatica_reminders (
  id          bigserial   PRIMARY KEY,
  property_id uuid        NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  month       date        NOT NULL CHECK (month = date_trunc('month', month)::date),
  sent_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT turismatica_reminders_property_month UNIQUE (property_id, month)
);

COMMENT ON TABLE public.turismatica_reminders IS
  'Round 81 — monthly Turismatica reminder sent (Umbria). One row per property and month. Service role only; no guest data.';

ALTER TABLE public.turismatica_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.turismatica_reminders FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON public.turismatica_reminders TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.turismatica_reminders_id_seq TO service_role;

-- Admin log: the Ops «Turismatica reminder» box (Round 67 whitelist = Round 80
-- list plus turismatica_reminder_(read|test)).
DO $$ BEGIN
  IF to_regclass('public.admin_access_events') IS NOT NULL THEN
    ALTER TABLE public.admin_access_events DROP CONSTRAINT IF EXISTS admin_access_events_action_check;
    ALTER TABLE public.admin_access_events ADD CONSTRAINT admin_access_events_action_check
      CHECK (action ~ '^(host_health_read|audit_read|dsar_(export|erase_preview|erase)|billing_[a-z_]{2,40}|invite_(send|resend|revoke|link)|alloggiati_admin_[a-z_]{2,40}|alloggiati_support_read|impersonation_view|account_email_change(_preview)?|contacts_(list|create|update|delete|note_add|note_delete)|ai_models_(read|test_alert)|turismatica_reminder_(read|test))$');
  END IF;
END $$;

COMMIT;
