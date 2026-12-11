-- Idempotent upgrade for ds_network_health_* tables if the initial migration was applied
-- before multi-PC agent tracking (agent_id) and router serial binding were added.

alter table public.ds_network_health_snapshots
  add column if not exists agent_id text,
  add column if not exists router_serial text,
  add column if not exists router_system_id text;

alter table public.ds_network_health_history
  add column if not exists agent_id text;

create table if not exists public.ds_network_health_agents (
  company_id uuid not null,
  station_code text not null,
  agent_id text not null,
  agent_host text,
  agent_ip text,
  agent_version text,
  router_reachable boolean not null default false,
  router_serial text,
  last_error text,
  last_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, station_code, agent_id)
);

create index if not exists idx_ds_net_agents_station_seen
  on public.ds_network_health_agents (company_id, station_code, last_seen_at desc);

create table if not exists public.ds_network_store_routers (
  company_id uuid not null,
  router_serial text not null,
  station_code text not null,
  router_model text,
  router_system_id text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  primary key (company_id, router_serial)
);

alter table public.ds_network_health_agents enable row level security;
alter table public.ds_network_store_routers enable row level security;

-- Refresh PostgREST schema cache immediately so /api/dark-store/network-health sees the new columns
notify pgrst, 'reload schema';
