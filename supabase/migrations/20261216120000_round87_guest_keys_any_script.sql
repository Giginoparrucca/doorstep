-- Round 87 (audit WBNB-Y011) — duplicate-guest keys that keep every script.
-- Specification: PLAN_round87_non_latin_guest_names.md. Builds on Round 82
-- (20261207150000_round82_unique_guests.sql): same function names, same index
-- names (the server and the host console recognise a refusal by the index name).
--
-- Before: lowercase, a short accent list, then everything outside a–z/0–9 was
-- dropped, so a name written only in Cyrillic, Chinese, Greek, Arabic… became
-- blank and two such guests with the same birthday collided.
-- Now (public.guest_key_text, identical to _guestKeyPart in index.html; shared
-- case list scripts/fixtures/round87-guest-keys.json):
--   lower (built-in Unicode collation pg_c_utf8: locale-independent)
--   → compatibility decomposition (NFKD) → accents (U+0300–U+036F) removed
--   → fixed map: ς→σ ł→l đ→d ø→o ı→i, Arabic/Persian digits → 0–9,
--     ß→ss æ→ae œ→oe þ→th
--   → keep letters of any script ([:alpha:]) and 0–9; drop the rest.
-- Name key NULL when surname or first name is empty after this (only symbols):
-- that guest gets no name check, the document check still applies.
-- Different scripts never match (no transliteration).
--
-- One transaction: the clash check (refuses and changes nothing if two live
-- rows would collide under the new rule), then both indexes rebuilt — no moment
-- in which a duplicate can be saved. No row is changed or deleted.
-- Rollback: re-run 20261207150000_round82_unique_guests.sql after dropping the
-- two indexes (restores the Round 82 keys).
BEGIN;

CREATE OR REPLACE FUNCTION public.guest_key_text(p text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT regexp_replace(
    replace(replace(replace(replace(
      translate(
        regexp_replace(normalize(lower(coalesce(p, '') COLLATE "pg_c_utf8"), NFKD), '[̀-ͯ]', '', 'g'),
        'ςłđøı٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', 'σldoi01234567890123456789'),
      'ß', 'ss'), 'æ', 'ae'), 'œ', 'oe'), 'þ', 'th'),
    '[^[:alpha:]0-9]', '', 'g')
$$;
COMMENT ON FUNCTION public.guest_key_text(text) IS 'Round 87 — text part of the duplicate-guest keys: lowercase, accents removed, fixed special-letter map, letters of any script and 0–9 kept. Same rule as _guestKeyPart in index.html.';
REVOKE ALL ON FUNCTION public.guest_key_text(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guest_key_text(text) TO authenticated, service_role;

-- Clash check under the NEW rule, before anything is replaced.
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM public.checkins
    WHERE deleted_at IS NULL AND is_test IS NOT TRUE AND identity_erased_at IS NULL AND booking_code IS NOT NULL
      AND date_of_birth IS NOT NULL AND public.guest_key_text(surname) <> '' AND public.guest_key_text(name) <> ''
    GROUP BY property_id, booking_code, public.guest_key_text(surname), public.guest_key_text(name), date_of_birth HAVING count(*) > 1
    UNION ALL
    SELECT 1 FROM public.checkins
    WHERE deleted_at IS NULL AND is_test IS NOT TRUE AND identity_erased_at IS NULL AND booking_code IS NOT NULL
      AND public.guest_key_text(document_number) <> ''
    GROUP BY property_id, booking_code, public.guest_key_text(document_number) HAVING count(*) > 1) d;
  IF n > 0 THEN
    RAISE EXCEPTION 'round87: % live guest group(s) would clash under the new rule; nothing changed', n USING ERRCODE = '23505';
  END IF;
END $$;

DROP INDEX IF EXISTS public.checkins_unique_guest_name;
DROP INDEX IF EXISTS public.checkins_unique_guest_document;

CREATE OR REPLACE FUNCTION public.checkin_name_key(p_surname text, p_name text, p_dob date)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN p_dob IS NULL OR public.guest_key_text(p_surname) = '' OR public.guest_key_text(p_name) = '' THEN NULL
    ELSE public.guest_key_text(p_surname) || '|' || public.guest_key_text(p_name) || '|' || p_dob::text END
$$;

CREATE OR REPLACE FUNCTION public.checkin_document_key(p_number text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT nullif(public.guest_key_text(p_number), '')
$$;

COMMENT ON FUNCTION public.checkin_name_key(text, text, date) IS 'Round 82/87 — duplicate-guest key: surname|name|date of birth with public.guest_key_text (any script); NULL when a part is empty after normalising (no name check).';
COMMENT ON FUNCTION public.checkin_document_key(text) IS 'Round 82/87 — duplicate-guest key: document number with public.guest_key_text (letters of any script and digits); NULL when empty.';
REVOKE ALL ON FUNCTION public.checkin_name_key(text, text, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.checkin_document_key(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkin_name_key(text, text, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.checkin_document_key(text) TO authenticated, service_role;

CREATE UNIQUE INDEX checkins_unique_guest_name
  ON public.checkins (property_id, booking_code, public.checkin_name_key(surname, name, date_of_birth))
  WHERE deleted_at IS NULL AND is_test IS NOT TRUE AND identity_erased_at IS NULL AND booking_code IS NOT NULL
    AND public.checkin_name_key(surname, name, date_of_birth) IS NOT NULL;

CREATE UNIQUE INDEX checkins_unique_guest_document
  ON public.checkins (property_id, booking_code, public.checkin_document_key(document_number))
  WHERE deleted_at IS NULL AND is_test IS NOT TRUE AND identity_erased_at IS NULL AND booking_code IS NOT NULL
    AND public.checkin_document_key(document_number) IS NOT NULL;

COMMIT;
