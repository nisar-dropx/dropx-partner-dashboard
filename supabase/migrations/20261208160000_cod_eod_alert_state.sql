-- EOD cash reconciliation + RTS completion alert state.
-- Cron /api/cron/cod-eod-reconciliation persists first-seen Cortex route close,
-- 15-minute incomplete OpsPulse entry nags, missing-SCC TL tags, RTS clear, and the EOD certificate send.

create table if not exists public.cod_eod_alert_state (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  location_id uuid not null,
  station_code text not null,
  business_date date not null,
  driver_id text not null default '',
  driver_name text,
  expected_amount numeric(14, 2) not null default 0,
  route_completed_at timestamptz,
  grace_ends_at timestamptz,
  ops_pulse_status text,
  scc_status text,
  last_incomplete_alert_at timestamptz,
  incomplete_alert_count integer not null default 0,
  missing_scc_alerted_at timestamptz,
  rts_pending_count integer,
  rts_complete boolean,
  last_rts_alert_at timestamptz,
  eod_certificate_sent_at timestamptz,
  last_evaluated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, location_id, business_date, driver_id)
);

create index if not exists cod_eod_alert_state_station_day
  on public.cod_eod_alert_state (company_id, location_id, business_date);

create index if not exists cod_eod_alert_state_grace
  on public.cod_eod_alert_state (business_date, grace_ends_at)
  where grace_ends_at is not null and eod_certificate_sent_at is null;

alter table public.cod_eod_alert_state enable row level security;
revoke all on public.cod_eod_alert_state from public, anon, authenticated;
grant all on public.cod_eod_alert_state to service_role;

comment on table public.cod_eod_alert_state is
  'Per DA/station EOD cash + RTS alert clock. driver_id empty string holds station-level RTS/certificate rows.';
