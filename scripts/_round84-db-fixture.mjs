// Round 84 — shared PGlite fixture: stand-in tables for what the referral
// migration reads (auth.users, properties, checkins, alloggiati_filing_log,
// pilot_invites, admin_users), then the REAL Round 67 (admin log), Round 72
// (billing_events), Round 77 (host contacts) migrations and the Round 84
// migration, then Round 88. Not a test itself (no .test. in the name). Fictional data only.
import fs from 'node:fs';
export const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
export const MIG = 'supabase/migrations/20261210120000_round84_referrals.sql';
// Round 88 (WBNB-Y010): referral e-mails queued and retried — applied after Round 84, as in production.
export const MIG88 = 'supabase/migrations/20261216130000_round88_referral_notifications.sql';
export async function loadPGlite() { try { return (await import('@electric-sql/pglite')).PGlite; } catch { return null; } }
export async function referralDb(PGlite, { round84 = true, round88 = true } = {}) {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth to anon, authenticated, service_role;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now(), email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub','')::uuid$$;
    create function auth.email() returns text language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'email'$$;
    grant execute on function auth.uid(), auth.email() to anon, authenticated, service_role;
    create table public.admin_users(email text primary key);
    create function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
      select exists (select 1 from public.admin_users where lower(email) = lower(coalesce(auth.email(), ''))) $$;
    grant execute on function public.is_admin() to authenticated, service_role;
    create table public.pilot_invites(id uuid primary key default gen_random_uuid(), email text unique, status text, invited_at timestamptz, accepted_at timestamptz, invited_by uuid, notes text);
    create function public.accept_my_invite() returns jsonb language sql security definer as $$ select '{}'::jsonb $$;
    create table public.properties(id uuid primary key default gen_random_uuid(), owner_id uuid, name text, host_names text, host_phone text, is_test boolean default false, deleted_at timestamptz, created_at timestamptz default now());
    create table public.checkins(id uuid primary key default gen_random_uuid(), property_id uuid references public.properties(id), is_test boolean default false, deleted_at timestamptz,
      alloggiati_status text default 'pending', filed_at timestamptz, receipt_path text, filing_method text, late_pec_sent_on date,
      constraint checkins_filing_method_check check (filing_method is null or filing_method in ('portal_autofile','portal_host','host_declared','late_questura_pec')));
    grant select, insert, update on public.properties, public.checkins to authenticated, service_role;
    create table public.alloggiati_filing_log(id uuid primary key default gen_random_uuid(), property_id uuid not null, run_at timestamptz default now(), trigger text not null, checkin_ids uuid[] not null, outcome text not null);
    grant select, insert on public.alloggiati_filing_log to service_role;`);
  await db.exec(read('supabase/migrations/20261116170000_round67_admin_audit_log.sql'));
  await db.exec(read('supabase/migrations/20261115090000_round72_trial_billing.sql'));
  await db.exec(read('supabase/migrations/20261119110000_billing_events_login_email.sql'));
  await db.exec(read('supabase/migrations/20261124090000_round77_host_contacts.sql'));
  await db.exec(read('supabase/migrations/20261125090000_host_contacts_source_ads.sql'));
  if (round84) await db.exec(read(MIG));
  if (round84 && round88) await db.exec(read(MIG88));
  return db;
}
