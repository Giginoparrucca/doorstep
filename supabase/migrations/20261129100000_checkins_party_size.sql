-- 29 Nov 2026 — the party size the first guest declares («we are 3»).
-- 10 of 92 heads of family/group never had a companion complete check-in,
-- and the declared size was not stored, so neither the host nor the filing
-- knew guests were missing. Stored on the first guest's row only; NULL for
-- companions and for rows saved before this column. The host console shows
-- «N ospiti mancanti»; the Alloggiati type is decided at filing from the
-- guests actually present (lib/alloggiati-records.js).
ALTER TABLE public.checkins ADD COLUMN IF NOT EXISTS party_size smallint;
DO $$ BEGIN
  ALTER TABLE public.checkins ADD CONSTRAINT checkins_party_size_range CHECK (party_size IS NULL OR party_size BETWEEN 1 AND 50);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
COMMENT ON COLUMN public.checkins.party_size IS 'Party size declared by the first guest at check-in (1-50); NULL on companions and older rows.';
