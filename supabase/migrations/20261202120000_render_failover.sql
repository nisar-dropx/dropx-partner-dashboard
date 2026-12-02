-- Dual Render account failover for the Report Bot workers.
-- One state row (id = 1) plus an append-only event log. Service-role only: the cron route
-- and the operator CLI are the only writers, so no end user can read Render account data.

create table if not exists public.render_failover_state (
  id               smallint primary key default 1 check (id = 1),
  -- Where the workers run now. 'external' = outside Render (e.g. the Railway pilot) or unknown:
  -- the automation never acts on it until an operator adopts a Render account.
  active_provider  text not null default 'external' check (active_provider in ('A', 'B', 'external')),
  -- Optional database kill switch that overrides RENDER_FAILOVER_MODE without a redeploy.
  mode_override    text check (mode_override in ('off', 'dry-run', 'live')),
  active_since     timestamptz,
  -- UTC billing month in which we left account A. Once the month changes we go back to A.
  switched_utc_month text,
  phase            text not null default 'idle'
                   check (phase in ('idle', 'stopping_source', 'starting_target', 'verifying', 'rolling_back')),
  transition       jsonb,
  last_eval_night  text,
  last_eval_at     timestamptz,
  last_eval        jsonb,
  -- Public URLs of the active workers, read by portal code that follows the active account.
  endpoints        jsonb not null default '{}'::jsonb,
  lock_owner       text,
  lock_until       timestamptz,
  cooldown_until   timestamptz,
  last_error       text,
  updated_at       timestamptz not null default now()
);

insert into public.render_failover_state (id) values (1) on conflict (id) do nothing;

create table if not exists public.render_failover_events (
  id      bigserial primary key,
  at      timestamptz not null default now(),
  kind    text not null,
  level   text not null default 'info' check (level in ('info', 'warn', 'error')),
  detail  jsonb not null default '{}'::jsonb
);

create index if not exists render_failover_events_at on public.render_failover_events (at desc);

alter table public.render_failover_state enable row level security;
alter table public.render_failover_events enable row level security;
revoke all on public.render_failover_state from public, anon, authenticated;
revoke all on public.render_failover_events from public, anon, authenticated;
grant all on public.render_failover_state to service_role;
grant all on public.render_failover_events to service_role;
grant usage, select on sequence public.render_failover_events_id_seq to service_role;
