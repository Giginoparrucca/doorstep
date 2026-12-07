-- Round 82 Phase 3 — no duplicate guests in a booking (PLAN_round82_duplicate_guests.md).
--
-- Within one booking (property + booking code), among live (not deleted), non-test
-- check-ins whose identity is not erased, a guest may appear once:
--   checkins_unique_guest_name      surname + name + date of birth, compared with
--                                   public.checkin_name_key (lowercase, accents removed,
--                                   letters and digits only)
--   checkins_unique_guest_document  document number, compared with
--                                   public.checkin_document_key (uppercase, letters and
--                                   digits only; empty numbers are not compared)
-- Unique indexes, so two phones saving at the same moment cannot both succeed; the
-- server maps the violation to the guest message «already registered».
-- Twins (different names), other bookings, test check-ins and filed check-ins whose
-- identity was erased (Round 76) are not compared.
--
-- Refuses to run while live duplicates exist (they must be resolved first, never
-- deleted silently by a migration). Idempotent: safe to run twice.

BEGIN;

CREATE OR REPLACE FUNCTION public.checkin_name_key(p_surname text, p_name text, p_dob date)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN p_surname IS NULL OR p_name IS NULL OR p_dob IS NULL THEN NULL ELSE
    regexp_replace(translate(lower(p_surname), 'àáâãäåèéêëìíîïòóôõöùúûüýÿñç', 'aaaaaaeeeeiiiiooooouuuuyync'), '[^a-z0-9]', '', 'g')
    || '|' ||
    regexp_replace(translate(lower(p_name), 'àáâãäåèéêëìíîïòóôõöùúûüýÿñç', 'aaaaaaeeeeiiiiooooouuuuyync'), '[^a-z0-9]', '', 'g')
    || '|' || p_dob::text END
$$;

CREATE OR REPLACE FUNCTION public.checkin_document_key(p_number text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT nullif(regexp_replace(upper(coalesce(p_number, '')), '[^A-Z0-9]', '', 'g'), '')
$$;

COMMENT ON FUNCTION public.checkin_name_key(text, text, date) IS 'Round 82 — duplicate-guest key: surname|name|date of birth, normalised.';
COMMENT ON FUNCTION public.checkin_document_key(text) IS 'Round 82 — duplicate-guest key: document number, normalised (NULL when empty).';
REVOKE ALL ON FUNCTION public.checkin_name_key(text, text, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.checkin_document_key(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkin_name_key(text, text, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.checkin_document_key(text) TO authenticated, service_role;

DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM public.checkins
    WHERE deleted_at IS NULL AND is_test IS NOT TRUE AND identity_erased_at IS NULL AND booking_code IS NOT NULL
      AND public.checkin_name_key(surname, name, date_of_birth) IS NOT NULL
    GROUP BY property_id, booking_code, public.checkin_name_key(surname, name, date_of_birth) HAVING count(*) > 1
    UNION ALL
    SELECT 1 FROM public.checkins
    WHERE deleted_at IS NULL AND is_test IS NOT TRUE AND identity_erased_at IS NULL AND booking_code IS NOT NULL
      AND public.checkin_document_key(document_number) IS NOT NULL
    GROUP BY property_id, booking_code, public.checkin_document_key(document_number) HAVING count(*) > 1) d;
  IF n > 0 THEN
    RAISE EXCEPTION 'round82: % live duplicate guest group(s) must be resolved before the unique rule', n USING ERRCODE = '23505';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS checkins_unique_guest_name
  ON public.checkins (property_id, booking_code, public.checkin_name_key(surname, name, date_of_birth))
  WHERE deleted_at IS NULL AND is_test IS NOT TRUE AND identity_erased_at IS NULL AND booking_code IS NOT NULL
    AND public.checkin_name_key(surname, name, date_of_birth) IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS checkins_unique_guest_document
  ON public.checkins (property_id, booking_code, public.checkin_document_key(document_number))
  WHERE deleted_at IS NULL AND is_test IS NOT TRUE AND identity_erased_at IS NULL AND booking_code IS NOT NULL
    AND public.checkin_document_key(document_number) IS NOT NULL;

COMMIT;
