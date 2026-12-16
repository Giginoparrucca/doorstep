-- Round 88 (audit WBNB-Y010) — referral e-mails retried until they arrive.
-- Specification: PLAN_round88_referral_email_retry.md. Builds on Round 84
-- (20261210120000_round84_referrals.sql).
--
-- referral_notifications   one row per qualified referral × kind
--                          (admin_alert = Daniele's alert, referrer_reward =
--                          «Hai guadagnato 2 mesi gratuiti»), created in the SAME
--                          transaction as the qualification, so a crash can no
--                          longer lose an e-mail. Status pending → sending →
--                          sent | failed (after 6 tries) | no_address |
--                          cancelled. Stores counts, times and an error CODE
--                          only — never an address or a message body.
--                          Service role only (RLS on, no policy, no grant to
--                          anon/authenticated).
-- Functions (service role):
--   referral_qualify(user)            as Round 84, plus the two rows.
--   referral_reject(id, reason, actor) as Round 84, plus: unsent rows → cancelled.
--   referral_notifications_claim(limit, now)   atomically takes due rows
--        (pending and due, or «sending» abandoned for 5 minutes), counts the try;
--        two ticks never take the same row.
--   referral_notification_finish(id, outcome, error, now)   sent | no_address |
--        failed → retry after 10 min, 30 min, 2 h, 6 h, 24 h; «failed» after the
--        6th try. Only a row still «sending» changes (a reject meanwhile wins).
--   referral_notification_retry(id, actor)   admin «Riprova»: failed or
--        no_address → pending now, tries reset. Cancelled rows stay cancelled.
-- Admin audit: + referrals_retry.
-- Re-runnable. Rollback: re-run the referral_qualify / referral_reject bodies of
-- the Round 84 migration; drop the three functions and the table; restore the
-- previous admin_access_events action check.
begin;

create table if not exists public.referral_notifications (
  id uuid primary key default gen_random_uuid(),
  referral_id uuid not null references public.referrals(id) on delete cascade,
  kind text not null check (kind in ('admin_alert', 'referrer_reward')),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'no_address', 'cancelled')),
  attempts integer not null default 0 check (attempts between 0 and 50),
  next_attempt_at timestamptz not null default now(),
  claimed_until timestamptz,
  last_error text check (last_error is null or last_error ~ '^[a-z0-9_]{1,40}$'),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (referral_id, kind)
);
create index if not exists referral_notifications_due_idx on public.referral_notifications (next_attempt_at) where status in ('pending', 'sending');
drop trigger if exists referral_notifications_touch_updated_at on public.referral_notifications;
create or replace function public.referral_notifications_touch() returns trigger
language plpgsql set search_path = pg_catalog as $$ begin new.updated_at := now(); return new; end $$;
create trigger referral_notifications_touch_updated_at before update on public.referral_notifications
  for each row execute function public.referral_notifications_touch();
alter table public.referral_notifications enable row level security;
revoke all on public.referral_notifications from public, anon, authenticated;
grant select, insert, update on public.referral_notifications to service_role;

-- Retry schedule after the n-th failed try (n = 1..5); the 6th failure is final.
create or replace function public.referral_notification_backoff(p_attempts integer) returns interval
language sql immutable set search_path = pg_catalog as $$
  select case p_attempts when 1 then interval '10 minutes' when 2 then interval '30 minutes'
    when 3 then interval '2 hours' when 4 then interval '6 hours' else interval '24 hours' end
$$;

create or replace function public.referral_qualify(p_user uuid default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare r public.referrals; v_checkin uuid; v_out jsonb := '[]'::jsonb; v_now timestamptz := now();
begin
  perform public.referral_sync();
  for r in select * from public.referrals
            where status = 'registered' and referred_user_id is not null
              and (p_user is null or referred_user_id = p_user)
            order by created_at for update skip locked loop
    select c.id into v_checkin
      from public.checkins c join public.properties p on p.id = c.property_id
     where p.owner_id = r.referred_user_id and p.deleted_at is null and coalesce(p.is_test, false) = false
       and c.is_test = false and c.deleted_at is null
       and c.alloggiati_status = 'filed' and c.filing_method = 'portal_autofile' and c.receipt_path is not null
       and exists (select 1 from public.alloggiati_filing_log l
                    where l.property_id = c.property_id and l.trigger = 'autofile' and l.outcome = 'filed'
                      and c.id = any (l.checkin_ids))
     order by c.filed_at, c.id limit 1;
    if v_checkin is null then continue; end if;
    update public.referrals set status = 'qualified', qualifying_checkin_id = v_checkin, qualified_at = v_now
     where id = r.id and status = 'registered';
    insert into public.referral_rewards (referral_id, user_id, role, months)
    values (r.id, r.referrer_user_id, 'referrer', 2), (r.id, r.referred_user_id, 'referred', 2)
    on conflict (referral_id, role) do nothing;
    -- Round 88: the two e-mails are queued in the same transaction.
    insert into public.referral_notifications (referral_id, kind, next_attempt_at)
    values (r.id, 'admin_alert', v_now), (r.id, 'referrer_reward', v_now)
    on conflict (referral_id, kind) do nothing;
    v_out := v_out || jsonb_build_object('referral_id', r.id, 'referrer_user_id', r.referrer_user_id,
      'referred_user_id', r.referred_user_id, 'first_name', r.first_name, 'qualified_at', v_now);
  end loop;
  return v_out;
end $$;

create or replace function public.referral_reject(p_referral uuid, p_reason text, p_actor text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare v_reason text := btrim(coalesce(p_reason, '')); v_voided int; v_applied int; v_status text; v_cancelled int;
begin
  if p_actor is null or length(p_actor) < 3 then raise exception 'actor required' using errcode = '22023'; end if;
  if length(v_reason) not between 3 and 500 then raise exception 'reason required' using errcode = '22023'; end if;
  select status into v_status from public.referrals where id = p_referral for update;
  if v_status is null then raise exception 'referral not found' using errcode = 'P0002'; end if;
  if v_status = 'rejected' then return jsonb_build_object('ok', true, 'already', true); end if;
  update public.referrals set status = 'rejected', rejected_reason = v_reason, rejected_at = now() where id = p_referral;
  update public.referral_rewards set status = 'void' where referral_id = p_referral and status = 'banked';
  get diagnostics v_voided = row_count;
  select count(*) into v_applied from public.referral_rewards where referral_id = p_referral and status = 'applied';
  -- Round 88: e-mails not yet sent are cancelled.
  update public.referral_notifications set status = 'cancelled', claimed_until = null
   where referral_id = p_referral and status in ('pending', 'sending', 'failed', 'no_address');
  get diagnostics v_cancelled = row_count;
  return jsonb_build_object('ok', true, 'previous_status', v_status, 'voided', v_voided, 'applied_kept', v_applied, 'notifications_cancelled', v_cancelled);
end $$;

create or replace function public.referral_notifications_claim(p_limit integer default 20, p_now timestamptz default now())
returns table (id uuid, referral_id uuid, kind text, attempts integer)
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
begin
  -- A row abandoned mid-send after its last try is closed, never tried a 7th time.
  update public.referral_notifications x set status = 'failed', claimed_until = null, last_error = coalesce(x.last_error, 'abandoned')
   where x.status = 'sending' and x.claimed_until < p_now and x.attempts >= 6;
  -- The rows an UPDATE returns have no guaranteed order: sort them explicitly.
  return query
  with c as (
    update public.referral_notifications n
       set status = 'sending', claimed_until = p_now + interval '5 minutes', attempts = n.attempts + 1
     where n.id in (select x.id from public.referral_notifications x
                     where ((x.status = 'pending' and x.next_attempt_at <= p_now)
                        or (x.status = 'sending' and x.claimed_until < p_now)) and x.attempts < 6
                     order by x.next_attempt_at, x.kind, x.id
                     limit greatest(1, least(coalesce(p_limit, 20), 100))
                     for update skip locked)
    returning n.id, n.referral_id, n.kind, n.attempts)
  select c.id, c.referral_id, c.kind, c.attempts from c order by c.kind, c.id;
end $$;

create or replace function public.referral_notification_finish(p_id uuid, p_outcome text, p_error text default null, p_now timestamptz default now())
returns text
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare v public.referral_notifications; v_err text := nullif(left(regexp_replace(lower(coalesce(p_error, '')), '[^a-z0-9_]', '_', 'g'), 40), '');
begin
  if p_outcome not in ('sent', 'failed', 'no_address') then raise exception 'bad outcome' using errcode = '22023'; end if;
  select * into v from public.referral_notifications where id = p_id for update;
  if v.id is null or v.status <> 'sending' then return coalesce(v.status, 'missing'); end if;
  if p_outcome = 'sent' then
    update public.referral_notifications set status = 'sent', sent_at = p_now, claimed_until = null, last_error = null where id = p_id;
    return 'sent';
  elsif p_outcome = 'no_address' then
    update public.referral_notifications set status = 'no_address', claimed_until = null, last_error = 'no_address' where id = p_id;
    return 'no_address';
  elsif v.attempts >= 6 then
    update public.referral_notifications set status = 'failed', claimed_until = null, last_error = v_err where id = p_id;
    return 'failed';
  else
    update public.referral_notifications set status = 'pending', claimed_until = null, last_error = v_err,
      next_attempt_at = p_now + public.referral_notification_backoff(v.attempts) where id = p_id;
    return 'pending';
  end if;
end $$;

create or replace function public.referral_notification_retry(p_id uuid, p_actor text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare v_status text;
begin
  if p_actor is null or length(p_actor) < 3 then raise exception 'actor required' using errcode = '22023'; end if;
  select status into v_status from public.referral_notifications where id = p_id for update;
  if v_status is null then raise exception 'notification not found' using errcode = 'P0002'; end if;
  if v_status not in ('failed', 'no_address') then return jsonb_build_object('ok', false, 'status', v_status); end if;
  update public.referral_notifications set status = 'pending', attempts = 0, next_attempt_at = now(), claimed_until = null where id = p_id;
  return jsonb_build_object('ok', true, 'previous_status', v_status);
end $$;

revoke all on function public.referral_notifications_touch(), public.referral_notification_backoff(integer),
  public.referral_notifications_claim(integer, timestamptz), public.referral_notification_finish(uuid, text, text, timestamptz),
  public.referral_notification_retry(uuid, text) from public, anon, authenticated;
grant execute on function public.referral_notification_backoff(integer),
  public.referral_notifications_claim(integer, timestamptz), public.referral_notification_finish(uuid, text, text, timestamptz),
  public.referral_notification_retry(uuid, text) to service_role;
-- referral_qualify / referral_reject keep the Round 84 grants (service role only).
revoke all on function public.referral_qualify(uuid), public.referral_reject(uuid, text, text) from public, anon, authenticated;
grant execute on function public.referral_qualify(uuid), public.referral_reject(uuid, text, text) to service_role;

do $$
begin
  if to_regclass('public.admin_access_events') is not null then
    alter table public.admin_access_events drop constraint if exists admin_access_events_action_check;
    alter table public.admin_access_events add constraint admin_access_events_action_check
      check (action ~ '^(host_health_read|audit_read|dsar_(export|erase_preview|erase)|billing_[a-z_]{2,40}|invite_(send|resend|revoke|link)|alloggiati_admin_[a-z_]{2,40}|alloggiati_support_read|impersonation_view|account_email_change(_preview)?|contacts_(list|create|update|delete|note_add|note_delete)|ai_models_(read|test_alert)|turismatica_reminder_(read|test)|referrals_(list|reject|retry))$');
  end if;
end $$;

commit;
