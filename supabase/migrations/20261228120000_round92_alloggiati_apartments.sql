-- Round 92 Phase 2 — Alloggiati «Gestore di Appartamenti» accounts.
-- Specification: PLAN_round92_alloggiati_apartment_manager.md.
--
-- host_alloggiati_credentials.account_kind     'structure' | 'apartments' | NULL
--      (not checked yet). Set by the server when the credentials are verified.
-- host_alloggiati_credentials.apartments       the account's flats as read from
--      the portal (Tabella «ListaAppartamenti»): a JSON array of
--      {"id": <int>, "description": <text>}. Server-written; never contains
--      credentials.
-- host_alloggiati_credentials.apartments_read_at   when that list was read.
-- properties.alloggiati_apartment_id            the portal flat this property is.
-- property_rooms.alloggiati_apartment_id        per-room flat (NULL = the
--      property's).
-- All nullable, no default: structure accounts and existing rows are untouched.
-- The existing table grants and row-level policies already cover new columns;
-- the server checks a chosen flat against the account's own list before saving.
-- Re-runnable. Rollback: drop the five columns and the three checks.
begin;

alter table public.host_alloggiati_credentials
  add column if not exists account_kind text,
  add column if not exists apartments jsonb,
  add column if not exists apartments_read_at timestamptz;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'host_alloggiati_credentials_account_kind_check') then
    alter table public.host_alloggiati_credentials
      add constraint host_alloggiati_credentials_account_kind_check
      check (account_kind is null or account_kind in ('structure', 'apartments'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'host_alloggiati_credentials_apartments_check') then
    alter table public.host_alloggiati_credentials
      add constraint host_alloggiati_credentials_apartments_check
      check (apartments is null or jsonb_typeof(apartments) = 'array');
  end if;
end $$;

alter table public.properties
  add column if not exists alloggiati_apartment_id integer;
alter table public.property_rooms
  add column if not exists alloggiati_apartment_id integer;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'properties_alloggiati_apartment_id_check') then
    alter table public.properties
      add constraint properties_alloggiati_apartment_id_check
      check (alloggiati_apartment_id is null or alloggiati_apartment_id > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'property_rooms_alloggiati_apartment_id_check') then
    alter table public.property_rooms
      add constraint property_rooms_alloggiati_apartment_id_check
      check (alloggiati_apartment_id is null or alloggiati_apartment_id > 0);
  end if;
end $$;

comment on column public.host_alloggiati_credentials.account_kind is 'Round 92: structure | apartments (Gestore di Appartamenti); set by the server at verify.';
comment on column public.host_alloggiati_credentials.apartments is 'Round 92: flats read from the portal (ListaAppartamenti): [{id, description}].';
comment on column public.properties.alloggiati_apartment_id is 'Round 92: portal IdAppartamento for apartment-manager accounts.';
comment on column public.property_rooms.alloggiati_apartment_id is 'Round 92: per-room portal IdAppartamento (NULL = the property''s).';

commit;
