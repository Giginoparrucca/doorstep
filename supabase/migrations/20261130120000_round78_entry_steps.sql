-- Round 78 Phase 1 — photos and videos in the check-in instructions.
-- Specification: PLAN_round78_entry_media.md (D1–D4 by Daniele, 30 Nov 2026).
--
--   public.property_entry_steps  ordered steps (photo or video + IT/EN caption)
--                                per property; room_id NULL = shared step,
--                                set = only guests of that room (D3).
--   storage bucket entry-media   PRIVATE. Path {property_id}/{step_id}.{jpg|mp4|mov}
--                                and {property_id}/{step_id}-poster.jpg. Guests
--                                never read it directly: /api/guest (service
--                                role) signs short-lived URLs only when entry is
--                                allowed (Phase 3). Never the public
--                                property-images bucket.
--
-- Access (the #1 silent failure is a missing GRANT → 0-row writes, no error):
--   authenticated  SELECT/INSERT/UPDATE/DELETE granted; RLS limits rows to the
--                  property owner, writes also need host_can_write() (Round 72
--                  read-only accounts), admins read only.
--   anon           nothing (privileges revoked, no policy).
--   service_role   everything (server delivery, purge, demo reset).
--
-- Limits in SQL: 10 shared steps + 5 per room; the room must be an active room
-- of the same property; media paths are fixed by property and step id.
-- Deleting a step (or its room, or the property) queues its files in
-- public.storage_purge_queue (Round 46); the worker removes them.
-- No guest data: Alloggiati, regional exports, tourist tax and Annex B are
-- untouched. Idempotent: safe to run twice.

BEGIN;

-- ── 1. Table ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.property_entry_steps (
  id          uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  property_id uuid        NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  room_id     uuid        NULL REFERENCES public.property_rooms(id) ON DELETE CASCADE,
  position    smallint    NOT NULL CHECK (position BETWEEN 1 AND 99),
  media_type  text        NOT NULL CHECK (media_type IN ('photo', 'video')),
  media_path  text        NOT NULL,
  poster_path text        NULL,
  caption_it  text        NULL CHECK (caption_it IS NULL OR (length(caption_it) <= 200 AND caption_it !~ '[\r\n]')),
  caption_en  text        NULL CHECK (caption_en IS NULL OR (length(caption_en) <= 200 AND caption_en !~ '[\r\n]')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  -- The file name is fixed by the row: a step cannot point at another
  -- property's (or another step's) object.
  CONSTRAINT property_entry_steps_media_path CHECK (
    (media_type = 'photo' AND media_path = property_id::text || '/' || id::text || '.jpg')
    OR (media_type = 'video' AND media_path IN (property_id::text || '/' || id::text || '.mp4', property_id::text || '/' || id::text || '.mov'))),
  CONSTRAINT property_entry_steps_poster_path CHECK (
    poster_path IS NULL OR (media_type = 'video' AND poster_path = property_id::text || '/' || id::text || '-poster.jpg'))
);

COMMENT ON TABLE public.property_entry_steps IS
  'Round 78 — check-in steps with a photo or short video. room_id NULL = shared; set = that room only. Shown to guests only when entry is released (Round 66).';

CREATE INDEX IF NOT EXISTS property_entry_steps_property_idx
  ON public.property_entry_steps (property_id, room_id, position);

-- ── 2. Integrity: room of the same property, limits, immutable keys ──
CREATE OR REPLACE FUNCTION public.property_entry_steps_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  n integer;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.property_id IS DISTINCT FROM OLD.property_id) THEN
    RAISE EXCEPTION 'entry_step_keys_immutable' USING ERRCODE = '22023';
  END IF;
  IF NEW.room_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.property_rooms r
    WHERE r.id = NEW.room_id AND r.property_id = NEW.property_id AND r.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'entry_step_room_not_in_property' USING ERRCODE = '23514';
  END IF;
  -- Count under a per-property lock so two concurrent inserts cannot both pass.
  IF TG_OP = 'INSERT' OR NEW.room_id IS DISTINCT FROM OLD.room_id THEN
    PERFORM pg_advisory_xact_lock(hashtext('property_entry_steps:' || NEW.property_id::text));
    SELECT count(*) INTO n FROM public.property_entry_steps s
      WHERE s.property_id = NEW.property_id AND s.room_id IS NOT DISTINCT FROM NEW.room_id AND s.id <> NEW.id;
    IF NEW.room_id IS NULL AND n >= 10 THEN
      RAISE EXCEPTION 'entry_steps_limit_shared' USING ERRCODE = '23514';
    ELSIF NEW.room_id IS NOT NULL AND n >= 5 THEN
      RAISE EXCEPTION 'entry_steps_limit_room' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS property_entry_steps_guard ON public.property_entry_steps;
CREATE TRIGGER property_entry_steps_guard
  BEFORE INSERT OR UPDATE ON public.property_entry_steps
  FOR EACH ROW EXECUTE FUNCTION public.property_entry_steps_guard();

-- ── 3. Files of deleted/replaced steps go to the purge queue ─────────
DO $$ BEGIN
  ALTER TABLE public.storage_purge_queue DROP CONSTRAINT IF EXISTS storage_purge_queue_bucket_check;
  ALTER TABLE public.storage_purge_queue ADD CONSTRAINT storage_purge_queue_bucket_check CHECK (
    bucket = 'documents'
    OR (bucket = 'receipts' AND reason = 'receipt_5y')
    OR (bucket = 'entry-media' AND reason = 'entry_step_removed'));
END $$;

CREATE OR REPLACE FUNCTION public.property_entry_steps_queue_files()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO public.storage_purge_queue (bucket, path, reason)
      SELECT 'entry-media', p, 'entry_step_removed'
      FROM unnest(ARRAY[OLD.media_path, OLD.poster_path]) AS p WHERE p IS NOT NULL
      ON CONFLICT (bucket, path) DO NOTHING;
    RETURN OLD;
  END IF;
  -- UPDATE: a replaced file (photo → video, .mov → .mp4, poster removed).
  INSERT INTO public.storage_purge_queue (bucket, path, reason)
    SELECT 'entry-media', p, 'entry_step_removed'
    FROM unnest(ARRAY[
      CASE WHEN OLD.media_path IS DISTINCT FROM NEW.media_path THEN OLD.media_path END,
      CASE WHEN OLD.poster_path IS DISTINCT FROM NEW.poster_path THEN OLD.poster_path END]) AS p
    WHERE p IS NOT NULL
    ON CONFLICT (bucket, path) DO NOTHING;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS property_entry_steps_queue_files ON public.property_entry_steps;
CREATE TRIGGER property_entry_steps_queue_files
  AFTER DELETE OR UPDATE OF media_path, poster_path ON public.property_entry_steps
  FOR EACH ROW EXECUTE FUNCTION public.property_entry_steps_queue_files();

-- A room is soft-deleted (deleted_at): its steps go with it (D3), which
-- also queues their files. Hard deletes cascade through the foreign key.
CREATE OR REPLACE FUNCTION public.property_rooms_drop_entry_steps()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    DELETE FROM public.property_entry_steps WHERE room_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS property_rooms_drop_entry_steps ON public.property_rooms;
CREATE TRIGGER property_rooms_drop_entry_steps
  AFTER UPDATE OF deleted_at ON public.property_rooms
  FOR EACH ROW EXECUTE FUNCTION public.property_rooms_drop_entry_steps();

-- Trigger functions run with the table owner's rights; nobody calls them.
REVOKE ALL ON FUNCTION public.property_entry_steps_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.property_entry_steps_queue_files() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.property_rooms_drop_entry_steps() FROM PUBLIC, anon, authenticated;

-- ── 4. Privileges and row security ───────────────────────────────────
ALTER TABLE public.property_entry_steps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.property_entry_steps FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.property_entry_steps TO authenticated;
GRANT ALL ON public.property_entry_steps TO service_role;

DROP POLICY IF EXISTS property_entry_steps_owner_select ON public.property_entry_steps;
CREATE POLICY property_entry_steps_owner_select ON public.property_entry_steps
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.properties p WHERE p.id = property_entry_steps.property_id AND p.owner_id = auth.uid()));
DROP POLICY IF EXISTS property_entry_steps_admin_select ON public.property_entry_steps;
CREATE POLICY property_entry_steps_admin_select ON public.property_entry_steps
  FOR SELECT TO authenticated USING (public.is_admin());
DROP POLICY IF EXISTS property_entry_steps_owner_insert ON public.property_entry_steps;
CREATE POLICY property_entry_steps_owner_insert ON public.property_entry_steps
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.properties p WHERE p.id = property_entry_steps.property_id AND p.owner_id = auth.uid() AND p.deleted_at IS NULL));
DROP POLICY IF EXISTS property_entry_steps_owner_update ON public.property_entry_steps;
CREATE POLICY property_entry_steps_owner_update ON public.property_entry_steps
  FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.properties p WHERE p.id = property_entry_steps.property_id AND p.owner_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.properties p WHERE p.id = property_entry_steps.property_id AND p.owner_id = auth.uid() AND p.deleted_at IS NULL));
DROP POLICY IF EXISTS property_entry_steps_owner_delete ON public.property_entry_steps;
CREATE POLICY property_entry_steps_owner_delete ON public.property_entry_steps
  FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.properties p WHERE p.id = property_entry_steps.property_id AND p.owner_id = auth.uid()));
-- Round 72: read-only (expired) accounts cannot write. Restrictive = AND.
DROP POLICY IF EXISTS property_entry_steps_read_only_insert ON public.property_entry_steps;
CREATE POLICY property_entry_steps_read_only_insert ON public.property_entry_steps
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.host_can_write(auth.uid()));
DROP POLICY IF EXISTS property_entry_steps_read_only_update ON public.property_entry_steps;
CREATE POLICY property_entry_steps_read_only_update ON public.property_entry_steps
  AS RESTRICTIVE FOR UPDATE TO authenticated USING (public.host_can_write(auth.uid())) WITH CHECK (public.host_can_write(auth.uid()));
DROP POLICY IF EXISTS property_entry_steps_read_only_delete ON public.property_entry_steps;
CREATE POLICY property_entry_steps_read_only_delete ON public.property_entry_steps
  AS RESTRICTIVE FOR DELETE TO authenticated USING (public.host_can_write(auth.uid()));

-- ── 5. Private bucket and owner-only storage policies ────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('entry-media', 'entry-media', false, 52428800, ARRAY['image/jpeg', 'video/mp4', 'video/quicktime'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 52428800,
  allowed_mime_types = ARRAY['image/jpeg', 'video/mp4', 'video/quicktime'];

-- Object names: {property_id}/{step_id}.jpg|.mp4|.mov or {property_id}/{step_id}-poster.jpg
DROP POLICY IF EXISTS entry_media_owner_select ON storage.objects;
CREATE POLICY entry_media_owner_select ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'entry-media' AND (public.is_admin() OR EXISTS (
    SELECT 1 FROM public.properties p WHERE p.id::text = split_part(objects.name, '/', 1) AND p.owner_id = auth.uid())));
DROP POLICY IF EXISTS entry_media_owner_insert ON storage.objects;
CREATE POLICY entry_media_owner_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'entry-media'
    AND objects.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.jpg|\.mp4|\.mov|-poster\.jpg)$'
    AND public.host_can_write(auth.uid())
    AND EXISTS (SELECT 1 FROM public.properties p WHERE p.id::text = split_part(objects.name, '/', 1) AND p.owner_id = auth.uid() AND p.deleted_at IS NULL));
DROP POLICY IF EXISTS entry_media_owner_update ON storage.objects;
CREATE POLICY entry_media_owner_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'entry-media' AND EXISTS (
    SELECT 1 FROM public.properties p WHERE p.id::text = split_part(objects.name, '/', 1) AND p.owner_id = auth.uid()))
  WITH CHECK (bucket_id = 'entry-media'
    AND objects.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.jpg|\.mp4|\.mov|-poster\.jpg)$'
    AND public.host_can_write(auth.uid())
    AND EXISTS (SELECT 1 FROM public.properties p WHERE p.id::text = split_part(objects.name, '/', 1) AND p.owner_id = auth.uid() AND p.deleted_at IS NULL));
DROP POLICY IF EXISTS entry_media_owner_delete ON storage.objects;
CREATE POLICY entry_media_owner_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'entry-media' AND public.host_can_write(auth.uid()) AND EXISTS (
    SELECT 1 FROM public.properties p WHERE p.id::text = split_part(objects.name, '/', 1) AND p.owner_id = auth.uid()));

COMMIT;
