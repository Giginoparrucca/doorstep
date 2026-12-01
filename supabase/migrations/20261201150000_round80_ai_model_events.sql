-- Round 80 Phase 1 — AI model events (PLAN_round80_ai_model_resilience.md).
-- One row per use of the backup model, per daily model check, per retirement
-- warning. Written and read by the server (service role) only. No guest data,
-- no prompt or reply text: kind, model id, a short reason code, whether this row
-- sent the admin email, time. Kept 90 days (the daily check purges older rows).
-- Idempotent: safe to run twice.

BEGIN;

CREATE TABLE IF NOT EXISTS public.ai_model_events (
  id         bigserial   PRIMARY KEY,
  kind       text        NOT NULL CHECK (kind IN ('backup_used', 'check_failed', 'check_ok', 'retirement_soon')),
  model      text        NOT NULL CHECK (length(model) BETWEEN 1 AND 80),
  reason     text        NULL CHECK (reason IS NULL OR length(reason) <= 60),
  emailed    boolean     NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.ai_model_events IS
  'Round 80 — AI model backup uses, daily checks and retirement warnings. Service role only; no guest data; 90 days.';

CREATE INDEX IF NOT EXISTS ai_model_events_throttle_idx
  ON public.ai_model_events (kind, model, reason, created_at DESC);

ALTER TABLE public.ai_model_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_model_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON public.ai_model_events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.ai_model_events_id_seq TO service_role;

-- Admin log: the two admin actions of the «AI models» box (Round 67 whitelist,
-- same list as Round 77 plus ai_models_read / ai_models_test_alert).
DO $$ BEGIN
  IF to_regclass('public.admin_access_events') IS NOT NULL THEN
    ALTER TABLE public.admin_access_events DROP CONSTRAINT IF EXISTS admin_access_events_action_check;
    ALTER TABLE public.admin_access_events ADD CONSTRAINT admin_access_events_action_check
      CHECK (action ~ '^(host_health_read|audit_read|dsar_(export|erase_preview|erase)|billing_[a-z_]{2,40}|invite_(send|resend|revoke|link)|alloggiati_admin_[a-z_]{2,40}|alloggiati_support_read|impersonation_view|account_email_change(_preview)?|contacts_(list|create|update|delete|note_add|note_delete)|ai_models_(read|test_alert))$');
  END IF;
END $$;

COMMIT;
