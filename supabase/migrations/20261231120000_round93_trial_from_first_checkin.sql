-- Round 93 — the free trial starts from the first guest check-in.
-- Specification: PLAN_round93_trial_from_first_checkin.md (confirmed by Daniele
-- on 31 December 2026). Builds on Round 72 (20261115090000), the 17 Nov 2026
-- registration rule (20261117090000) and Round 84 (20261210120000).
--
-- billing_first_checkin_at(user)   the earliest non-test check-in (submitted_at,
--      else created_at) on the host's properties, deleted ones included.
-- Not started = status 'trialing' with trial_started_at and trial_ends_at both
--      NULL (and nothing paid). billing_access_state answers 'trial_pending'
--      (full access) instead of letting the empty end fall into grace after the
--      launch, and every state carries «trial» {pending, started_at, ends_at,
--      days_left, last_free_day} for the console line, prelaunch included.
-- Trigger checkins_start_trial (after insert, non-test): a not-started trial
--      starts at that check-in; end = Rome-day rule with trial_days; one
--      billing event trial_started «first check-in». A host with no row gets a
--      started one.
-- host_access_state / accept_my_invite: a new row starts «not started», or from
--      the first check-in when one exists (no longer from registration).
-- Recalculation (once: hosts with a trial_recalculated event are skipped):
--      every 'trialing' row with nothing paid: with a check-in → start = first
--      check-in, end = Rome-day rule, but the LATER of that and the current end
--      when an admin (or a referral reward) changed the date; without → not
--      started. One billing event trial_recalculated with old and new values.
--      free_forever untouched.
-- referral_apply_rewards: rewards of a host whose trial has not started stay
--      banked.
-- billing_events.action + 'trial_recalculated'.
-- Re-runnable. Rollback: re-apply the 17 Nov 2026 host_access_state /
--   accept_my_invite, the Round 72 billing_access_state and the Round 84
--   referral_apply_rewards; drop trigger checkins_start_trial and functions
--   billing_checkin_start_trial(), billing_first_checkin_at(uuid); the
--   trial_recalculated events hold the previous dates.
begin;

alter table public.billing_events drop constraint if exists billing_events_action_check;
alter table public.billing_events add constraint billing_events_action_check
  check (action in ('trial_started', 'trial_extended', 'trial_end_set', 'trial_shortened',
    'free_forever_on', 'free_forever_off', 'marked_paid', 'expired', 'read_only', 'reminder_sent',
    'login_email_change_admin', 'login_email_changed', 'referral_reward_applied', 'trial_recalculated'));

create or replace function public.billing_first_checkin_at(p_user uuid)
returns timestamptz language sql stable security definer set search_path = public, pg_catalog as $$
  select min(coalesce(c.submitted_at, c.created_at))
  from public.checkins c join public.properties p on p.id = c.property_id
  where p.owner_id = p_user and c.is_test = false
$$;
revoke all on function public.billing_first_checkin_at(uuid) from public, anon, authenticated;
grant execute on function public.billing_first_checkin_at(uuid) to service_role;

create or replace function public.billing_access_state(p_user uuid, p_now timestamptz)
returns jsonb language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  s public.billing_settings;
  sub public.host_subscriptions;
  v_today date := (p_now at time zone 'Europe/Rome')::date;
  v_end timestamptz; v_grace_end timestamptz;
  v_info jsonb;
  v_trial jsonb := null;
begin
  select * into s from public.billing_settings where id = 1;
  -- Round 93: the trial for the console line, in every state (prelaunch too).
  select * into sub from public.host_subscriptions where user_id = p_user;
  if found and sub.status = 'trialing' and sub.paid_until is null then
    v_trial := jsonb_build_object(
      'pending', sub.trial_started_at is null and sub.trial_ends_at is null,
      'started_at', sub.trial_started_at, 'ends_at', sub.trial_ends_at,
      'days_left', case when sub.trial_ends_at is not null and sub.trial_ends_at > p_now
        then ((sub.trial_ends_at - interval '1 microsecond') at time zone 'Europe/Rome')::date - v_today + 1 end,
      'last_free_day', case when sub.trial_ends_at is not null
        then ((sub.trial_ends_at - interval '1 microsecond') at time zone 'Europe/Rome')::date end);
  end if;
  v_info := jsonb_build_object(
    'price_eur', round(coalesce(s.annual_price_cents, 6000) / 100.0, 2),
    'vat_rate', coalesce(s.vat_rate, 22),
    'grace_days', coalesce(s.grace_days, 7),
    'bank_transfer_iban', s.bank_transfer_iban,
    'bank_transfer_holder', s.bank_transfer_holder,
    'trial', v_trial);
  if s.launch_at is null or s.launch_at > p_now then
    return v_info || jsonb_build_object('state', 'prelaunch');
  end if;
  if exists (select 1 from public.admin_users a join auth.users u on lower(u.email) = lower(a.email) where u.id = p_user) then
    return v_info || jsonb_build_object('state', 'free', 'reason', 'admin');
  end if;
  if sub.user_id is null then
    return v_info || jsonb_build_object('state', 'none');
  end if;
  if sub.status = 'free_forever' then
    return v_info || jsonb_build_object('state', 'free', 'reason', 'free_forever');
  end if;
  if sub.paid_until is not null and sub.paid_until > p_now then
    return v_info || jsonb_build_object('state', 'active', 'paid_until', sub.paid_until);
  end if;
  -- Round 93: not started yet (no guest check-in): full access, no end date.
  if sub.status = 'trialing' and sub.trial_started_at is null and sub.trial_ends_at is null then
    return v_info || jsonb_build_object('state', 'trial_pending');
  end if;
  if sub.trial_ends_at is not null and sub.trial_ends_at > p_now then
    return v_info || jsonb_build_object('state', 'trial', 'trial_ends_at', sub.trial_ends_at,
      'days_left', ((sub.trial_ends_at - interval '1 microsecond') at time zone 'Europe/Rome')::date - v_today + 1);
  end if;
  v_end := greatest(coalesce(sub.trial_ends_at, '-infinity'::timestamptz), coalesce(sub.paid_until, '-infinity'::timestamptz));
  if v_end = '-infinity'::timestamptz then v_end := s.launch_at; end if;
  v_grace_end := public.billing_day_start(((v_end - interval '1 microsecond') at time zone 'Europe/Rome')::date + 1 + coalesce(s.grace_days, 7));
  if p_now < v_grace_end then
    return v_info || jsonb_build_object('state', 'grace', 'ended_at', v_end, 'grace_ends_at', v_grace_end,
      'grace_days_left', ((v_grace_end - interval '1 microsecond') at time zone 'Europe/Rome')::date - v_today + 1);
  end if;
  return v_info || jsonb_build_object('state', 'read_only', 'ended_at', v_end, 'since', v_grace_end);
end $$;

create or replace function public.host_access_state(p_user uuid default auth.uid())
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  s public.billing_settings;
  v_start timestamptz; v_end timestamptz;
begin
  if p_user is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if not public._billing_caller_may_read(p_user) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.host_subscriptions where user_id = p_user)
     and not exists (select 1 from auth.users u join public.admin_users a on lower(a.email) = lower(u.email) where u.id = p_user) then
    select * into s from public.billing_settings where id = 1;
    -- Round 93: from the first guest check-in, else not started.
    v_start := public.billing_first_checkin_at(p_user);
    v_end := case when v_start is null then null else public.billing_day_start((v_start at time zone 'Europe/Rome')::date + s.trial_days) end;
    insert into public.host_subscriptions (user_id, trial_started_at, trial_ends_at, status)
    values (p_user, v_start, v_end, 'trialing') on conflict (user_id) do nothing;
    if found and v_start is not null then
      insert into public.billing_events (user_id, actor, action, new_value, reason)
      values (p_user, 'system', 'trial_started', jsonb_build_object('trial_started_at', v_start, 'trial_ends_at', v_end), 'first check-in');
    end if;
  end if;
  return public.billing_access_state(p_user, now());
end $$;

create or replace function public.accept_my_invite()
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  _email text := lower(coalesce(auth.email(), ''));
  _row public.pilot_invites;
  _s public.billing_settings;
  _now timestamptz := now();
  _start timestamptz;
  _end timestamptz;
begin
  if _email = '' then
    return jsonb_build_object('ok', false, 'code', 'no_session');
  end if;
  select * into _row from public.pilot_invites where email = _email;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_row', 'email', _email);
  end if;
  if _row.status = 'accepted' then
    return jsonb_build_object('ok', true, 'already', true, 'email', _email);
  end if;
  update public.pilot_invites set status = 'accepted', accepted_at = _now where email = _email;
  if auth.uid() is not null and not exists (select 1 from public.admin_users a where lower(a.email) = _email) then
    select * into _s from public.billing_settings where id = 1;
    -- Round 93: the trial starts at the first guest check-in, not here.
    _start := public.billing_first_checkin_at(auth.uid());
    _end := case when _start is null then null else public.billing_day_start((_start at time zone 'Europe/Rome')::date + _s.trial_days) end;
    insert into public.host_subscriptions (user_id, trial_started_at, trial_ends_at, status)
    values (auth.uid(), _start, _end, 'trialing')
    on conflict (user_id) do nothing;
    if found and _start is not null then
      insert into public.billing_events (user_id, actor, action, new_value, reason)
      values (auth.uid(), 'system', 'trial_started', jsonb_build_object('trial_started_at', _start, 'trial_ends_at', _end), 'first check-in');
    end if;
  end if;
  return jsonb_build_object('ok', true, 'email', _email, 'accepted_at', _now);
end $$;

-- The first real guest check-in starts a not-started trial.
create or replace function public.billing_checkin_start_trial()
returns trigger language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  v_owner uuid; v_days int; v_start timestamptz; v_end timestamptz;
begin
  if new.is_test is distinct from false then return new; end if;
  select owner_id into v_owner from public.properties where id = new.property_id;
  if v_owner is null
     or exists (select 1 from public.admin_users a join auth.users u on lower(u.email) = lower(a.email) where u.id = v_owner) then
    return new;
  end if;
  select trial_days into v_days from public.billing_settings where id = 1;
  v_start := coalesce(new.submitted_at, new.created_at, now());
  v_end := public.billing_day_start((v_start at time zone 'Europe/Rome')::date + coalesce(v_days, 30));
  update public.host_subscriptions set trial_started_at = v_start, trial_ends_at = v_end, updated_at = now()
   where user_id = v_owner and status = 'trialing' and paid_until is null
     and trial_started_at is null and trial_ends_at is null;
  if found then
    insert into public.billing_events (user_id, actor, action, new_value, reason)
    values (v_owner, 'system', 'trial_started', jsonb_build_object('trial_started_at', v_start, 'trial_ends_at', v_end), 'first check-in');
  elsif not exists (select 1 from public.host_subscriptions where user_id = v_owner) then
    insert into public.host_subscriptions (user_id, trial_started_at, trial_ends_at, status)
    values (v_owner, v_start, v_end, 'trialing') on conflict (user_id) do nothing;
    if found then
      insert into public.billing_events (user_id, actor, action, new_value, reason)
      values (v_owner, 'system', 'trial_started', jsonb_build_object('trial_started_at', v_start, 'trial_ends_at', v_end), 'first check-in');
    end if;
  end if;
  return new;
end $$;
revoke all on function public.billing_checkin_start_trial() from public, anon, authenticated;
drop trigger if exists checkins_start_trial on public.checkins;
create trigger checkins_start_trial after insert on public.checkins
  for each row execute function public.billing_checkin_start_trial();

-- Recalculation of the existing trials (once per host).
with s as (select trial_days from public.billing_settings where id = 1),
cur as (
  select h.user_id, h.trial_started_at as old_start, h.trial_ends_at as old_end,
    public.billing_first_checkin_at(h.user_id) as first_at,
    exists (select 1 from public.billing_events e where e.user_id = h.user_id
      and ((e.actor <> 'system' and e.action in ('trial_extended', 'trial_end_set', 'trial_shortened'))
        or e.action = 'referral_reward_applied')) as hand_set
  from public.host_subscriptions h
  where h.status = 'trialing' and h.paid_until is null
    and not exists (select 1 from public.billing_events e where e.user_id = h.user_id and e.action = 'trial_recalculated')
),
calc as (
  select c.*,
    case when c.first_at is null then null else c.first_at end as new_start,
    case when c.first_at is null then null
         when c.hand_set and c.old_end is not null
           then greatest(public.billing_day_start((c.first_at at time zone 'Europe/Rome')::date + s.trial_days), c.old_end)
         else public.billing_day_start((c.first_at at time zone 'Europe/Rome')::date + s.trial_days) end as new_end
  from cur c cross join s
),
upd as (
  update public.host_subscriptions h set trial_started_at = c.new_start, trial_ends_at = c.new_end, updated_at = now()
  from calc c where h.user_id = c.user_id
    and (h.trial_started_at is distinct from c.new_start or h.trial_ends_at is distinct from c.new_end)
  returning c.user_id, c.old_start, c.old_end, c.new_start, c.new_end, c.hand_set, c.first_at
)
insert into public.billing_events (user_id, actor, action, old_value, new_value, reason)
select user_id, 'system', 'trial_recalculated',
  jsonb_build_object('trial_started_at', old_start, 'trial_ends_at', old_end),
  jsonb_build_object('trial_started_at', new_start, 'trial_ends_at', new_end, 'first_checkin_at', first_at, 'kept_later_admin_date', hand_set and new_end is not null),
  case when first_at is null then 'Round 93: not started until the first guest check-in' else 'Round 93: trial from the first guest check-in' end
from upd;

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
    -- Round 93: a trial not started yet (no check-in) keeps its rewards banked.
    if not found or sub.status in ('free_forever', 'canceled')
       or (sub.paid_until is null and sub.trial_started_at is null and sub.trial_ends_at is null)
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

commit;
