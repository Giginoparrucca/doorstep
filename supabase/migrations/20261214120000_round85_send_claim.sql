-- Round 85 Phase 1 — one police filing per guest, even with simultaneous sends.
-- Specification: PLAN_round85_alloggiati_send_claim.md (audit finding WBNB-R004).
--
-- Before: the automatic send reserved its guests (claim_autofile_rows → status
-- 'filing'), the host's «Invia» reserved nothing, so two sends could both reach
-- the Police portal with the same guests. An uncertain automatic outcome was
-- parked as 'correction', which a manual «Invia» could resend.
--
-- Columns (public.checkins):
--   send_claim_token        manual reservation owner (one «Invia» request)
--   send_claim_prev_status  status before the reservation ('pending' or
--                           'correction'), restored on release
--   send_claim_source       'manual' | 'auto'
--   send_started_at         set just before the Send call: from then on the
--                           outcome can only be filed or uncertain
-- Status 'uncertain' («Esito da verificare»): the portal may have received the
-- guests but WelcomeBnB could not confirm it. Never claimed by either send and
-- never reset automatically; only the host resolves it (resolve_uncertain).
--
-- Functions (SECURITY DEFINER, service role only):
--   reset_stale_send_claims(property)   'filing' older than 20 minutes: back to
--       the previous status if Send had not started, otherwise 'uncertain'.
--   claim_autofile_rows(property, ids)  same contract as the live version
--       (setof uuid, partial claim), now also refusing 'uncertain'.
--   claim_send_rows(property, ids, token)  manual, ALL-OR-NOTHING: every row
--       must be live, real, of this property, not filed/filing/uncertain.
--   mark_send_started(property, ids)    stamps send_started_at on claimed rows.
--   finish_send_claim(property, ids, 'release'|'uncertain')
--   resolve_uncertain(property, ids, 'filed'|'resend')
-- Trigger checkins_uncertain_lock: identity, document and stay fields of an
-- 'uncertain' guest cannot change (it may already be with the Police).
-- Re-runnable. Rollback: drop the six functions above except
--   claim_autofile_rows (restore its previous body from this header's
--   predecessor in production), drop the trigger and the four columns.
begin;

alter table public.checkins
  add column if not exists send_claim_token uuid,
  add column if not exists send_claim_prev_status text,
  add column if not exists send_claim_source text,
  add column if not exists send_started_at timestamptz;
alter table public.checkins drop constraint if exists checkins_send_claim_source_check;
alter table public.checkins add constraint checkins_send_claim_source_check
  check (send_claim_source is null or send_claim_source in ('manual', 'auto'));
create index if not exists checkins_filing_claims_idx on public.checkins (property_id, autofile_claimed_at)
  where alloggiati_status = 'filing';

create or replace function public.reset_stale_send_claims(p_property uuid) returns integer
language plpgsql security definer set search_path = public, pg_catalog as $$
declare n integer;
begin
  update public.checkins set
      alloggiati_status = case when send_started_at is not null then 'uncertain' else coalesce(send_claim_prev_status, 'pending') end,
      autofile_last_error = case when send_started_at is not null then 'send_started_claim_expired' else coalesce(autofile_last_error, 'stale_claim_reset') end,
      autofile_claimed_at = null, send_claim_token = null,
      send_claim_prev_status = case when send_started_at is not null then send_claim_prev_status else null end
   where property_id = p_property and is_test is false and alloggiati_status = 'filing'
     and autofile_claimed_at < now() - interval '20 minutes';
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.claim_autofile_rows(p_property uuid, p_ids uuid[]) returns setof uuid
language plpgsql security definer set search_path = public, pg_catalog as $$
begin
  perform public.reset_stale_send_claims(p_property);
  return query update public.checkins set
      send_claim_prev_status = coalesce(alloggiati_status, 'pending'),
      alloggiati_status = 'filing', autofile_claimed_at = now(),
      send_claim_token = null, send_claim_source = 'auto', send_started_at = null
   where id = any (p_ids) and property_id = p_property and is_test is false
     and coalesce(alloggiati_status, 'pending') not in ('filed', 'filing', 'correction', 'uncertain')
     and not autofile_excluded and deleted_at is null and filed_at is null
  returning id;
end $$;

create or replace function public.claim_send_rows(p_property uuid, p_ids uuid[], p_token uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_catalog as $$
declare v_ids uuid[]; v_found integer; v_blocked uuid[];
begin
  if p_token is null then raise exception 'token required' using errcode = '22023'; end if;
  select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(p_ids) x;
  if cardinality(v_ids) = 0 then return jsonb_build_object('ok', false, 'reason', 'no_rows'); end if;
  perform public.reset_stale_send_claims(p_property);
  -- Lock the rows so two requests cannot both see them free.
  perform 1 from public.checkins where id = any (v_ids) order by id for update;
  select count(*) into v_found from public.checkins where id = any (v_ids);
  if v_found <> cardinality(v_ids) then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  select coalesce(array_agg(id order by id), '{}') into v_blocked from public.checkins
   where id = any (v_ids) and not (
     property_id = p_property and is_test is false and deleted_at is null and filed_at is null
     and coalesce(alloggiati_status, 'pending') not in ('filed', 'filing', 'uncertain'));
  if cardinality(v_blocked) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_claimable', 'blocked', to_jsonb(v_blocked),
      'statuses', (select jsonb_object_agg(id, coalesce(alloggiati_status, 'pending')) from public.checkins where id = any (v_blocked)));
  end if;
  update public.checkins set
      send_claim_prev_status = coalesce(alloggiati_status, 'pending'),
      alloggiati_status = 'filing', autofile_claimed_at = now(),
      send_claim_token = p_token, send_claim_source = 'manual', send_started_at = null
   where id = any (v_ids);
  return jsonb_build_object('ok', true, 'claimed', cardinality(v_ids));
end $$;

create or replace function public.mark_send_started(p_property uuid, p_ids uuid[]) returns integer
language plpgsql security definer set search_path = public, pg_catalog as $$
declare n integer;
begin
  update public.checkins set send_started_at = now()
   where id = any (p_ids) and property_id = p_property and alloggiati_status = 'filing';
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.finish_send_claim(p_property uuid, p_ids uuid[], p_outcome text) returns integer
language plpgsql security definer set search_path = public, pg_catalog as $$
declare n integer;
begin
  if p_outcome not in ('release', 'uncertain') then raise exception 'invalid outcome' using errcode = '22023'; end if;
  if p_outcome = 'release' then
    update public.checkins set alloggiati_status = coalesce(send_claim_prev_status, 'pending'),
        autofile_claimed_at = null, send_claim_token = null, send_claim_prev_status = null, send_started_at = null
     where id = any (p_ids) and property_id = p_property and alloggiati_status = 'filing';
  else
    update public.checkins set alloggiati_status = 'uncertain', autofile_claimed_at = null, send_claim_token = null,
        send_started_at = coalesce(send_started_at, now())
     where id = any (p_ids) and property_id = p_property and alloggiati_status = 'filing';
  end if;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.resolve_uncertain(p_property uuid, p_ids uuid[], p_outcome text) returns integer
language plpgsql security definer set search_path = public, pg_catalog as $$
declare n integer;
begin
  if p_outcome not in ('filed', 'resend') then raise exception 'invalid outcome' using errcode = '22023'; end if;
  if p_outcome = 'filed' then
    update public.checkins set alloggiati_status = 'filed', filed_at = now(),
        filing_method = case send_claim_source when 'auto' then 'portal_autofile' else 'portal_host' end,
        late_pec_sent_on = null, receipt_path = null,
        send_claim_prev_status = null, send_claim_token = null, send_started_at = null
     where id = any (p_ids) and property_id = p_property and alloggiati_status = 'uncertain';
  else
    update public.checkins set alloggiati_status = coalesce(send_claim_prev_status, 'pending'),
        send_claim_prev_status = null, send_claim_token = null, send_started_at = null, send_claim_source = null
     where id = any (p_ids) and property_id = p_property and alloggiati_status = 'uncertain';
  end if;
  get diagnostics n = row_count;
  return n;
end $$;

-- An uncertain guest may already be with the Police: freeze what was sent.
create or replace function public.checkins_uncertain_lock() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if old.alloggiati_status = 'uncertain' and new.alloggiati_status = 'uncertain' and (
       new.surname is distinct from old.surname or new.name is distinct from old.name
    or new.sex is distinct from old.sex or new.date_of_birth is distinct from old.date_of_birth
    or new.place_of_birth is distinct from old.place_of_birth or new.birth_province is distinct from old.birth_province
    or new.birth_country is distinct from old.birth_country or new.citizenship is distinct from old.citizenship
    or new.document_type is distinct from old.document_type or new.document_number is distinct from old.document_number
    or new.doc_issue_place is distinct from old.doc_issue_place or new.arrival_date is distinct from old.arrival_date
    or new.departure_date is distinct from old.departure_date or new.nights is distinct from old.nights
    or new.guest_type is distinct from old.guest_type) then
    raise exception 'checkin_send_uncertain' using hint = 'The Police may already have this guest: confirm or release the send first.', errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists checkins_uncertain_lock on public.checkins;
create trigger checkins_uncertain_lock before update on public.checkins
  for each row execute function public.checkins_uncertain_lock();

revoke all on function public.reset_stale_send_claims(uuid), public.claim_autofile_rows(uuid, uuid[]),
  public.claim_send_rows(uuid, uuid[], uuid), public.mark_send_started(uuid, uuid[]),
  public.finish_send_claim(uuid, uuid[], text), public.resolve_uncertain(uuid, uuid[], text),
  public.checkins_uncertain_lock() from public, anon, authenticated;
grant execute on function public.reset_stale_send_claims(uuid), public.claim_autofile_rows(uuid, uuid[]),
  public.claim_send_rows(uuid, uuid[], uuid), public.mark_send_started(uuid, uuid[]),
  public.finish_send_claim(uuid, uuid[], text), public.resolve_uncertain(uuid, uuid[], text) to service_role;

commit;
