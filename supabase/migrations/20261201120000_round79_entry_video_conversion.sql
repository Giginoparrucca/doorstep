-- Round 79 Phase 1 — check-in videos converted on the server.
-- Specification: PLAN_round79_video_conversion.md (Daniele, 1 Dec 2026).
--
-- A host's video is uploaded as the ORIGINAL {property}/{step}-source.mp4|.mov
-- and the step is inserted as media_status = 'processing'. The server
-- (api/entry-media-convert.js, service role) converts it to H.264/AAC MP4 at
-- {property}/{step}.mp4 with a poster {property}/{step}-poster.jpg, strips all
-- metadata (filming location included), marks the step 'ready' and clears
-- source_path; a failure marks it 'failed'. Guests only get 'ready' steps.
--
--   media_status        processing | ready | failed (default ready: photos and
--                       existing rows are unaffected)
--   source_path         the original while it waits for conversion
--   convert_started_at  one conversion at a time; a claim older than 10 minutes
--                       may be taken again
--
-- Only the server may change these: for any other role the trigger forces a new
-- video to 'processing' (with the fixed .mp4 target and no poster) and refuses a
-- change of status, source, claim or media fields on update. Photos stay 'ready'.
-- Originals are queued for purge like every other step file (Round 46 queue).
-- Idempotent: safe to run twice.

BEGIN;

-- ── 1. Columns and constraints ───────────────────────────────────────
ALTER TABLE public.property_entry_steps ADD COLUMN IF NOT EXISTS media_status text NOT NULL DEFAULT 'ready';
ALTER TABLE public.property_entry_steps ADD COLUMN IF NOT EXISTS source_path text NULL;
ALTER TABLE public.property_entry_steps ADD COLUMN IF NOT EXISTS convert_started_at timestamptz NULL;

ALTER TABLE public.property_entry_steps DROP CONSTRAINT IF EXISTS property_entry_steps_media_status;
ALTER TABLE public.property_entry_steps ADD CONSTRAINT property_entry_steps_media_status CHECK (
  media_status IN ('processing', 'ready', 'failed')
  AND (media_type = 'video' OR media_status = 'ready')
  AND (media_status <> 'processing' OR source_path IS NOT NULL));
ALTER TABLE public.property_entry_steps DROP CONSTRAINT IF EXISTS property_entry_steps_source_path;
ALTER TABLE public.property_entry_steps ADD CONSTRAINT property_entry_steps_source_path CHECK (
  source_path IS NULL OR (media_type = 'video' AND source_path IN (
    property_id::text || '/' || id::text || '-source.mp4',
    property_id::text || '/' || id::text || '-source.mov')));

COMMENT ON COLUMN public.property_entry_steps.media_status IS
  'Round 79 — processing: original waiting for server conversion; ready: shown to guests; failed: could not be converted. Only the server changes it.';

-- ── 2. Only the server changes status, original, claim and media ─────
-- SECURITY INVOKER on purpose: current_user is the calling role (PostgREST
-- switches to authenticated or service_role), not the function owner.
CREATE OR REPLACE FUNCTION public.property_entry_steps_media_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_user IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.media_type = 'video' THEN
      NEW.media_status := 'processing';
      NEW.media_path := NEW.property_id::text || '/' || NEW.id::text || '.mp4';
      NEW.poster_path := NULL;
    ELSE
      NEW.media_status := 'ready';
      NEW.source_path := NULL;
    END IF;
    NEW.convert_started_at := NULL;
    RETURN NEW;
  END IF;
  IF NEW.media_status IS DISTINCT FROM OLD.media_status
     OR NEW.source_path IS DISTINCT FROM OLD.source_path
     OR NEW.convert_started_at IS DISTINCT FROM OLD.convert_started_at
     OR NEW.media_type IS DISTINCT FROM OLD.media_type
     OR NEW.media_path IS DISTINCT FROM OLD.media_path
     OR NEW.poster_path IS DISTINCT FROM OLD.poster_path THEN
    RAISE EXCEPTION 'entry_step_media_server_only' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS property_entry_steps_media_status ON public.property_entry_steps;
CREATE TRIGGER property_entry_steps_media_status
  BEFORE INSERT OR UPDATE ON public.property_entry_steps
  FOR EACH ROW EXECUTE FUNCTION public.property_entry_steps_media_status();
REVOKE ALL ON FUNCTION public.property_entry_steps_media_status() FROM PUBLIC, anon, authenticated;

-- ── 3. Originals go to the purge queue too ───────────────────────────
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
      FROM unnest(ARRAY[OLD.media_path, OLD.poster_path, OLD.source_path]) AS p WHERE p IS NOT NULL
      ON CONFLICT (bucket, path) DO NOTHING;
    RETURN OLD;
  END IF;
  -- UPDATE: a replaced file, or the original cleared after conversion.
  INSERT INTO public.storage_purge_queue (bucket, path, reason)
    SELECT 'entry-media', p, 'entry_step_removed'
    FROM unnest(ARRAY[
      CASE WHEN OLD.media_path IS DISTINCT FROM NEW.media_path THEN OLD.media_path END,
      CASE WHEN OLD.poster_path IS DISTINCT FROM NEW.poster_path THEN OLD.poster_path END,
      CASE WHEN OLD.source_path IS DISTINCT FROM NEW.source_path THEN OLD.source_path END]) AS p
    WHERE p IS NOT NULL
    ON CONFLICT (bucket, path) DO NOTHING;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS property_entry_steps_queue_files ON public.property_entry_steps;
CREATE TRIGGER property_entry_steps_queue_files
  AFTER DELETE OR UPDATE OF media_path, poster_path, source_path ON public.property_entry_steps
  FOR EACH ROW EXECUTE FUNCTION public.property_entry_steps_queue_files();
REVOKE ALL ON FUNCTION public.property_entry_steps_queue_files() FROM PUBLIC, anon, authenticated;

-- ── 4. Storage: hosts may upload the original {step}-source.mp4|.mov ──
DROP POLICY IF EXISTS entry_media_owner_insert ON storage.objects;
CREATE POLICY entry_media_owner_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'entry-media'
    AND objects.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.jpg|\.mp4|\.mov|-poster\.jpg|-source\.mp4|-source\.mov)$'
    AND public.host_can_write(auth.uid())
    AND EXISTS (SELECT 1 FROM public.properties p WHERE p.id::text = split_part(objects.name, '/', 1) AND p.owner_id = auth.uid() AND p.deleted_at IS NULL));
DROP POLICY IF EXISTS entry_media_owner_update ON storage.objects;
CREATE POLICY entry_media_owner_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'entry-media' AND EXISTS (
    SELECT 1 FROM public.properties p WHERE p.id::text = split_part(objects.name, '/', 1) AND p.owner_id = auth.uid()))
  WITH CHECK (bucket_id = 'entry-media'
    AND objects.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.jpg|\.mp4|\.mov|-poster\.jpg|-source\.mp4|-source\.mov)$'
    AND public.host_can_write(auth.uid())
    AND EXISTS (SELECT 1 FROM public.properties p WHERE p.id::text = split_part(objects.name, '/', 1) AND p.owner_id = auth.uid() AND p.deleted_at IS NULL));

COMMIT;
