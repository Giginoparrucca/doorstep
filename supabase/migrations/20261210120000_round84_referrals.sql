-- Round 84 Phase 1 — referral program data model + filing method guard.
-- Specification: PLAN_round84_referrals.md («Invita un host, 2 mesi gratis a testa»).
--
-- checkins_filing_method_guard   a host (anon/authenticated) can never record
--                       'portal_autofile' or 'portal_host': only the server
--                       (service role) writes them, in the same update that
--                       marks the row filed. Before this Round no code wrote
--                       filing_method at all (all 355 real filed rows NULL).
-- referral_codes        one per host account (user_id, no FK to auth.users):
--                       8 characters, unambiguous alphabet, unique; banner
--                       state. Host reads own row; writes only through the
--                       functions below.
-- referrals             one per access request through a link: referrer,
--                       contact (host_contacts), referred account once
--                       registered, first name only (shown to the referrer),
--                       status, qualifying check-in. Service role only.
-- referral_rewards      append-only: 2 months per role per qualified referral,
--                       banked → applied | void (only those two columns may
--                       change, only from banked; no DELETE/TRUNCATE for any
--                       role, owner included). Service role only.
-- host_contacts.referred_by_user_id   who referred the contact.
-- billing_events.action + 'referral_reward_applied'; admin audit +
--                       referrals_(list|reject).
--
-- Functions (SECURITY DEFINER, search_path fixed):
--   referral_my_code()            authenticated: own code, created once.
--   referral_my_summary()         authenticated: own code, own referrals with
--                                 first name + status + dates only, months
--                                 banked/applied, banner state.
--   referral_banner(text)         authenticated: 'dismiss' | 'shown' (own row).
--   referral_request(code, name, email, phone)   service role: the public
--                                 request page; creates contact + referral or
--                                 nothing (self, existing account/contact,
--                                 invalid code); the caller answers the same
--                                 generic message in every case.
--   referral_sync()               service role: requested → invited (invite
--                                 sent) → registered (account with the same
--                                 e-mail, as host_contacts_sync).
--   referral_qualify(user|null)   service role: idempotent; the referred host's
--                                 first check-in that is real, live, filed by
--                                 automatic filing (filing_method AND the
--                                 immutable alloggiati_filing_log row) with the
--                                 Police receipt → qualified + both rewards
--                                 once. Returns only the newly qualified.
--   referral_reject(id, reason, actor)   service role: rejected with a reason;
--                                 banked rewards voided (applied ones kept).
--   referral_apply_rewards(now, actor)   service role: after the launch, adds
--                                 banked months to the last free day (see below).
--
-- Retention: kept with the host account (ROPA «Programma referral», Phase 6).
-- Re-runnable. Rollback:
--   drop trigger checkins_filing_method_guard on public.checkins;
--   drop function public.checkins_filing_method_guard(), public.referral_my_code(),
--     public.referral_my_summary(), public.referral_banner(text),
--     public.referral_request(text, text, text, text), public.referral_sync(),
--     public.referral_qualify(uuid), public.referral_reject(uuid, text, text),
--     public.referral_apply_rewards(timestamptz, text), public.referral_new_code(), public.referral_rewards_guard();
--   drop table public.referral_rewards, public.referrals, public.referral_codes;
--   alter table public.host_contacts drop column referred_by_user_id;
--   restore the previous billing_events / admin_access_events action checks.
begin;

-- 1. Filing method: portal values are recorded by the server only.
create or replace function public.checkins_filing_method_guard() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if current_user in ('anon', 'authenticated')
     and new.filing_method in ('portal_autofile', 'portal_host')
     and (tg_op = 'INSERT' or new.filing_method is distinct from old.filing_method) then
    raise exception 'filing_method % is recorded by the server only', new.filing_method using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists checkins_filing_method_guard on public.checkins;
create trigger checkins_filing_method_guard before insert or update of filing_method on public.checkins
  for each row execute function public.checkins_filing_method_guard();

-- 2. Tables.
create table if not exists public.referral_codes (
  user_id               uuid primary key,
  code                  text not null check (code ~ '^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$'),
  created_at            timestamptz not null default now(),
  disabled_at           timestamptz,
  banner_dismissed_at   timestamptz,
  banner_last_shown_at  timestamptz
);
create unique index if not exists referral_codes_code_uq on public.referral_codes (code);

alter table public.host_contacts add column if not exists referred_by_user_id uuid;

create table if not exists public.referrals (
  id                     uuid primary key default gen_random_uuid(),
  referrer_user_id       uuid not null,
  contact_id             uuid unique references public.host_contacts(id) on delete set null,
  referred_user_id       uuid unique,
  first_name             text check (first_name is null or length(first_name) between 1 and 60),
  status                 text not null default 'requested'
                           check (status in ('requested', 'invited', 'registered', 'qualified', 'rejected')),
  qualifying_checkin_id  uuid,
  qualified_at           timestamptz,
  rejected_reason        text check (rejected_reason is null or length(rejected_reason) between 3 and 500),
  rejected_at            timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  check (status <> 'rejected' or (rejected_reason is not null and rejected_at is not null)),
  check (status <> 'qualified' or (qualified_at is not null and referred_user_id is not null and qualifying_checkin_id is not null)),
  check (referred_user_id is null or referred_user_id <> referrer_user_id)
);
create index if not exists referrals_referrer_idx on public.referrals (referrer_user_id, created_at desc);
drop trigger if exists referrals_touch_updated_at on public.referrals;
create trigger referrals_touch_updated_at before update on public.referrals
  for each row execute function public.tg_touch_updated_at();

create table if not exists public.referral_rewards (
  id           uuid primary key default gen_random_uuid(),
  referral_id  uuid not null references public.referrals(id) on delete restrict,
  user_id      uuid not null,
  role         text not null check (role in ('referrer', 'referred')),
  months       integer not null default 2 check (months between 1 and 24),
  status       text not null default 'banked' check (status in ('banked', 'applied', 'void')),
  applied_at   timestamptz,
  created_at   timestamptz not null default now(),
  unique (referral_id, role),
  check ((status = 'applied') = (applied_at is not null))
);
create index if not exists referral_rewards_user_idx on public.referral_rewards (user_id, status);

create or replace function public.referral_rewards_guard() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'referral_rewards is append-only' using errcode = '42501';
  end if;
  if (new.id, new.referral_id, new.user_id, new.role, new.months, new.created_at)
     is distinct from (old.id, old.referral_id, old.user_id, old.role, old.months, old.created_at) then
    raise exception 'referral_rewards: only status and applied_at may change' using errcode = '42501';
  end if;
  if new.status is distinct from old.status and (old.status <> 'banked' or new.status not in ('applied', 'void')) then
    raise exception 'referral_rewards: % → % not allowed', old.status, new.status using errcode = '42501';
  end if;
  if new.status = old.status and new.applied_at is distinct from old.applied_at then
    raise exception 'referral_rewards: applied_at is set only when applying' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists referral_rewards_append_only on public.referral_rewards;
create trigger referral_rewards_append_only before update or delete on public.referral_rewards
  for each row execute function public.referral_rewards_guard();
drop trigger if exists referral_rewards_no_truncate on public.referral_rewards;
create trigger referral_rewards_no_truncate before truncate on public.referral_rewards
  for each statement execute function public.referral_rewards_guard();

-- RLS + explicit grants (tables made by SQL inherit none).
alter table public.referral_codes enable row level security;
alter table public.referrals enable row level security;
alter table public.referral_rewards enable row level security;
revoke all on public.referral_codes, public.referrals, public.referral_rewards from public, anon, authenticated;
grant select on public.referral_codes to authenticated;
drop policy if exists referral_codes_own_read on public.referral_codes;
create policy referral_codes_own_read on public.referral_codes for select to authenticated
  using (user_id = auth.uid());
grant select, insert, update on public.referral_codes, public.referrals, public.referral_rewards to service_role;

-- 3. Action lists.
alter table public.billing_events drop constraint if exists billing_events_action_check;
alter table public.billing_events add constraint billing_events_action_check
  check (action in ('trial_started', 'trial_extended', 'trial_end_set', 'trial_shortened',
    'free_forever_on', 'free_forever_off', 'marked_paid', 'expired', 'read_only', 'reminder_sent',
    'login_email_change_admin', 'login_email_changed', 'referral_reward_applied'));

do $$ begin
  if to_regclass('public.admin_access_events') is not null then
    alter table public.admin_access_events drop constraint if exists admin_access_events_action_check;
    alter table public.admin_access_events add constraint admin_access_events_action_check
      check (action ~ '^(host_health_read|audit_read|dsar_(export|erase_preview|erase)|billing_[a-z_]{2,40}|invite_(send|resend|revoke|link)|alloggiati_admin_[a-z_]{2,40}|alloggiati_support_read|impersonation_view|account_email_change(_preview)?|contacts_(list|create|update|delete|note_add|note_delete)|ai_models_(read|test_alert)|turismatica_reminder_(read|test)|referrals_(list|reject))$');
  end if;
end $$;

-- 4. Functions.
create or replace function public.referral_new_code() returns text
language plpgsql volatile set search_path = pg_catalog as $$
declare a constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; s text := ''; i int;
begin
  for i in 1..8 loop s := s || substr(a, 1 + floor(random() * length(a))::int, 1); end loop;
  return s;
end $$;

create or replace function public.referral_my_code() returns text
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare v_uid uuid := auth.uid(); v_code text; i int;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select code into v_code from public.referral_codes where user_id = v_uid;
  if v_code is not null then return v_code; end if;
  for i in 1..20 loop
    begin
      insert into public.referral_codes (user_id, code) values (v_uid, public.referral_new_code())
        on conflict (user_id) do nothing;
      exit;
    exception when unique_violation then null; -- code collision: try another
    end;
  end loop;
  select code into v_code from public.referral_codes where user_id = v_uid;
  return v_code;
end $$;

create or replace function public.referral_my_summary() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare v_uid uuid := auth.uid(); v_code public.referral_codes;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  perform public.referral_my_code();
  select * into v_code from public.referral_codes where user_id = v_uid;
  return jsonb_build_object(
    'code', v_code.code,
    'disabled', v_code.disabled_at is not null,
    'referrals', coalesce((select jsonb_agg(jsonb_build_object(
        'first_name', r.first_name, 'status', r.status,
        'requested_at', r.created_at, 'qualified_at', r.qualified_at) order by r.created_at desc)
      from public.referrals r where r.referrer_user_id = v_uid), '[]'::jsonb),
    'months_banked', coalesce((select sum(months) from public.referral_rewards where user_id = v_uid and status = 'banked'), 0),
    'months_applied', coalesce((select sum(months) from public.referral_rewards where user_id = v_uid and status = 'applied'), 0),
    'banner', jsonb_build_object(
      'dismissed_at', v_code.banner_dismissed_at,
      'last_shown_at', v_code.banner_last_shown_at,
      'autofiled_since_dismissal', v_code.banner_dismissed_at is not null and exists (
        select 1 from public.checkins c join public.properties p on p.id = c.property_id
         where p.owner_id = v_uid and c.is_test = false and c.deleted_at is null
           and c.filing_method = 'portal_autofile' and c.filed_at > v_code.banner_dismissed_at)));
end $$;

create or replace function public.referral_banner(p_action text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if p_action not in ('dismiss', 'shown') then raise exception 'invalid action' using errcode = '22023'; end if;
  perform public.referral_my_code();
  if p_action = 'dismiss' then
    update public.referral_codes set banner_dismissed_at = now() where user_id = v_uid;
  else
    update public.referral_codes set banner_last_shown_at = now() where user_id = v_uid;
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.referral_request(p_code text, p_name text, p_email text, p_phone text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_phone text := public.host_contacts_phone(p_phone);
  v_referrer uuid; v_contact uuid; v_existing public.host_contacts; v_ref uuid;
begin
  if length(v_name) not between 2 and 200 or length(v_email) > 254 or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     or (nullif(btrim(coalesce(p_phone, '')), '') is not null and v_phone is null) then
    return jsonb_build_object('outcome', 'invalid_input');
  end if;
  select user_id into v_referrer from public.referral_codes where code = v_code and disabled_at is null;
  if v_referrer is null then return jsonb_build_object('outcome', 'invalid_code'); end if;
  -- Self-referral: the referrer's own e-mail or phone (account, contact row, properties).
  if exists (select 1 from auth.users u where u.id = v_referrer and lower(u.email) = v_email)
     or (v_phone is not null and (
          exists (select 1 from public.host_contacts c where c.user_id = v_referrer and c.phone = v_phone)
       or exists (select 1 from public.properties p where p.owner_id = v_referrer and public.host_contacts_phone(p.host_phone) = v_phone))) then
    return jsonb_build_object('outcome', 'self', 'referrer_user_id', v_referrer);
  end if;
  -- Already a contact (incl. pending invitations) before using the link.
  select * into v_existing from public.host_contacts c
   where lower(c.email) = v_email or (v_phone is not null and c.phone = v_phone)
   order by (lower(c.email) = v_email) desc limit 1;
  if found then
    if v_existing.referred_by_user_id = v_referrer and exists (select 1 from public.referrals r where r.contact_id = v_existing.id) then
      return jsonb_build_object('outcome', 'duplicate', 'referrer_user_id', v_referrer);
    end if;
    return jsonb_build_object('outcome', 'existing_contact', 'referrer_user_id', v_referrer);
  end if;
  -- Already a host account (e-mail) or a host's property phone.
  if exists (select 1 from auth.users u where lower(u.email) = v_email)
     or (v_phone is not null and exists (select 1 from public.properties p where p.deleted_at is null and public.host_contacts_phone(p.host_phone) = v_phone)) then
    return jsonb_build_object('outcome', 'existing_account', 'referrer_user_id', v_referrer);
  end if;
  if exists (select 1 from public.pilot_invites i where lower(i.email) = v_email) then
    return jsonb_build_object('outcome', 'existing_contact', 'referrer_user_id', v_referrer);
  end if;
  insert into public.host_contacts (full_name, email, phone, source, lead_stage, referred_by_user_id)
  values (v_name, v_email, v_phone, 'referral', 'lead', v_referrer)
  on conflict do nothing returning id into v_contact;
  if v_contact is null then
    return jsonb_build_object('outcome', 'duplicate', 'referrer_user_id', v_referrer);
  end if;
  insert into public.referrals (referrer_user_id, contact_id, first_name, status)
  values (v_referrer, v_contact, left(split_part(v_name, ' ', 1), 60), 'requested')
  returning id into v_ref;
  return jsonb_build_object('outcome', 'created', 'referral_id', v_ref, 'contact_id', v_contact, 'referrer_user_id', v_referrer);
end $$;

create or replace function public.referral_sync() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare v_invited int; v_registered int;
begin
  update public.referrals r set status = 'invited'
    from public.host_contacts c
   where r.contact_id = c.id and r.status = 'requested'
     and (c.lead_stage = 'invited' or exists (select 1 from public.pilot_invites i where lower(i.email) = lower(c.email)));
  get diagnostics v_invited = row_count;
  update public.referrals r set status = 'registered', referred_user_id = u.id
    from public.host_contacts c
    join auth.users u on lower(u.email) = lower(c.email)
    join public.host_subscriptions s on s.user_id = u.id
   where r.contact_id = c.id and r.status in ('requested', 'invited') and r.referred_user_id is null
     and u.id <> r.referrer_user_id
     and not exists (select 1 from public.referrals x where x.referred_user_id = u.id);
  get diagnostics v_registered = row_count;
  return jsonb_build_object('invited', v_invited, 'registered', v_registered);
end $$;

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
    v_out := v_out || jsonb_build_object('referral_id', r.id, 'referrer_user_id', r.referrer_user_id,
      'referred_user_id', r.referred_user_id, 'first_name', r.first_name, 'qualified_at', v_now);
  end loop;
  return v_out;
end $$;

create or replace function public.referral_reject(p_referral uuid, p_reason text, p_actor text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare v_reason text := btrim(coalesce(p_reason, '')); v_voided int; v_applied int; v_status text;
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
  return jsonb_build_object('ok', true, 'previous_status', v_status, 'voided', v_voided, 'applied_kept', v_applied);
end $$;

-- Applying earned months (Phase 4). Before the launch (billing_settings.launch_at
-- empty or in the future) every reward stays «banked». After it, each banked
-- reward of a qualified referral adds its calendar months to the host's last
-- free day: paid_until if the host has ever paid, else trial_ends_at; a day
-- already past counts from yesterday (the months are never lost on a lapsed
-- trial). Free-for-life, cancelled, admin or row-less hosts keep it banked.
-- Each application: one billing_events «referral_reward_applied» row and the
-- reward marked applied, in the same transaction. Idempotent.
create or replace function public.referral_apply_rewards(p_now timestamptz default now(), p_actor text default 'system') returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare
  s public.billing_settings; w public.referral_rewards; sub public.host_subscriptions;
  v_today date; v_base date; v_new date; v_field text; v_old timestamptz; v_newts timestamptz;
  v_applied int := 0; v_kept int := 0; v_out jsonb := '[]'::jsonb;
begin
  select * into s from public.billing_settings where id = 1;
  if s.launch_at is null or s.launch_at > p_now then
    return jsonb_build_object('prelaunch', true, 'applied', 0, 'kept_banked', (select count(*) from public.referral_rewards where status = 'banked'));
  end if;
  v_today := (p_now at time zone 'Europe/Rome')::date;
  for w in select r.* from public.referral_rewards r join public.referrals f on f.id = r.referral_id
            where r.status = 'banked' and f.status = 'qualified' order by r.created_at, r.id for update of r skip locked loop
    select * into sub from public.host_subscriptions where user_id = w.user_id for update;
    if not found or sub.status in ('free_forever', 'canceled')
       or exists (select 1 from public.admin_users a join auth.users u on lower(u.email) = lower(a.email) where u.id = w.user_id) then
      v_kept := v_kept + 1; continue;
    end if;
    if sub.paid_until is not null then
      v_field := 'paid_until'; v_old := sub.paid_until;
    else
      v_field := 'trial_ends_at'; v_old := sub.trial_ends_at;
    end if;
    v_base := greatest(coalesce(((v_old - interval '1 microsecond') at time zone 'Europe/Rome')::date, v_today - 1), v_today - 1);
    v_new := (v_base + make_interval(months => w.months))::date;
    v_newts := public.billing_day_start(v_new + 1);
    if v_field = 'paid_until' then
      update public.host_subscriptions set paid_until = v_newts, updated_at = now() where user_id = w.user_id;
    else
      update public.host_subscriptions set trial_ends_at = v_newts, updated_at = now() where user_id = w.user_id;
    end if;
    insert into public.billing_events (user_id, actor, action, old_value, new_value, reason)
    values (w.user_id, coalesce(nullif(p_actor, ''), 'system'), 'referral_reward_applied',
      jsonb_build_object(v_field, v_old),
      jsonb_build_object(v_field, v_newts, 'last_free_day', v_new, 'months', w.months, 'role', w.role),
      'referral ' || w.referral_id);
    update public.referral_rewards set status = 'applied', applied_at = p_now where id = w.id;
    v_applied := v_applied + 1;
    v_out := v_out || jsonb_build_object('user_id', w.user_id, 'referral_id', w.referral_id, 'role', w.role, 'field', v_field, 'last_free_day', v_new);
  end loop;
  return jsonb_build_object('prelaunch', false, 'applied', v_applied, 'kept_banked', v_kept, 'rewards', v_out);
end $$;

revoke all on function public.referral_new_code(), public.referral_my_code(), public.referral_my_summary(),
  public.referral_banner(text), public.referral_request(text, text, text, text), public.referral_sync(),
  public.referral_qualify(uuid), public.referral_reject(uuid, text, text), public.referral_apply_rewards(timestamptz, text),
  public.referral_rewards_guard(), public.checkins_filing_method_guard() from public, anon, authenticated;
grant execute on function public.referral_my_code(), public.referral_my_summary(), public.referral_banner(text) to authenticated, service_role;
grant execute on function public.referral_request(text, text, text, text), public.referral_sync(),
  public.referral_qualify(uuid), public.referral_reject(uuid, text, text), public.referral_apply_rewards(timestamptz, text) to service_role;

commit;
