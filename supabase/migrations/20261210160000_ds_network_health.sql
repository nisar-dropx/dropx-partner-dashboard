-- Dark Store Network & Load Balancer Integrity Monitor
-- Stores latest per-store telemetry + integrity evaluation, multi-PC agent heartbeats,
-- router-to-store serial bindings, append-only history, per-store device allowlist/tags,
-- and WhatsApp message policies for Dark Store war rooms.

begin;

create table if not exists public.ds_network_health_snapshots (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null,
  station_code      text not null,
  checked_at        timestamptz not null,
  status            text not null check (status in ('healthy', 'warning', 'critical')),
  score             integer not null check (score >= 0 and score <= 100),
  agent_id          text,
  agent_host        text,
  agent_ip          text,
  router_serial     text,
  router_system_id  text,
  snapshot          jsonb not null,
  evaluation        jsonb not null,
  headcount         jsonb,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (company_id, station_code)
);

create index if not exists ds_network_health_snapshots_company_checked
  on public.ds_network_health_snapshots (company_id, checked_at desc);

-- Multi-PC redundancy tracking: each store can run 1, 2, or 3 PCs reporting for failover.
create table if not exists public.ds_network_health_agents (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null,
  station_code      text not null,
  agent_id          text not null,
  agent_host        text,
  agent_ip          text,
  agent_version     text,
  router_reachable  boolean not null default false,
  router_serial     text,
  last_seen_at      timestamptz not null,
  last_error        text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (company_id, station_code, agent_id)
);

create index if not exists ds_network_health_agents_company_station
  on public.ds_network_health_agents (company_id, station_code, last_seen_at desc);

-- Router hardware serial -> store_code binding so copied configs cannot mis-tag a store.
create table if not exists public.ds_network_store_routers (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null,
  router_serial     text not null,
  router_system_id  text,
  station_code      text not null,
  first_seen_at     timestamptz not null default now(),
  last_seen_at      timestamptz not null default now(),
  unique (company_id, router_serial)
);

create table if not exists public.ds_network_health_history (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null,
  station_code   text not null,
  checked_at     timestamptz not null,
  agent_id       text,
  status         text not null check (status in ('healthy', 'warning', 'critical')),
  score          integer not null check (score >= 0 and score <= 100),
  wan_up_count   integer not null default 0,
  wan_total      integer not null default 0,
  download_mbps  numeric(8,2),
  upload_mbps    numeric(8,2),
  ping_avg_ms    numeric(8,2),
  loss_pct       numeric(5,2),
  bufferbloat_ms numeric(8,2),
  live_devices   integer not null default 0,
  live_non_infra integer not null default 0,
  live_personal  integer not null default 0,
  shift_hc       integer,
  allowed_limit  integer,
  issue_codes    text[] not null default '{}',
  created_at     timestamptz not null default now()
);

create index if not exists ds_network_health_history_lookup
  on public.ds_network_health_history (company_id, station_code, checked_at desc);

create table if not exists public.ds_network_device_allowlist (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null,
  station_code     text,
  mac              text,
  hostname_prefix  text,
  category         text not null default 'infrastructure'
                   check (category in ('infrastructure', 'work_scanner', 'personal_device', 'unknown')),
  label            text not null,
  enabled          boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (mac is not null or hostname_prefix is not null)
);

create index if not exists ds_network_device_allowlist_company_station
  on public.ds_network_device_allowlist (company_id, station_code)
  where enabled = true;

alter table public.ds_network_health_snapshots enable row level security;
revoke all on public.ds_network_health_snapshots from public, anon, authenticated;
grant all on public.ds_network_health_snapshots to service_role;

alter table public.ds_network_health_agents enable row level security;
revoke all on public.ds_network_health_agents from public, anon, authenticated;
grant all on public.ds_network_health_agents to service_role;

alter table public.ds_network_store_routers enable row level security;
revoke all on public.ds_network_store_routers from public, anon, authenticated;
grant all on public.ds_network_store_routers to service_role;

alter table public.ds_network_health_history enable row level security;
revoke all on public.ds_network_health_history from public, anon, authenticated;
grant all on public.ds_network_health_history to service_role;

alter table public.ds_network_device_allowlist enable row level security;
revoke all on public.ds_network_device_allowlist from public, anon, authenticated;
grant all on public.ds_network_device_allowlist to service_role;

insert into public.ds_message_types (code, label, description) values
  ('ds_network_critical', 'Network Critical Outage', 'WAN link down, load balancer unreachable, store offline, severe packet loss/speed drop, or load test failure'),
  ('ds_network_warning', 'Network Integrity Warning', 'Load balancer failover-only misconfig, 100M port negotiation, slow speed/bufferbloat, or DHCP pool exhaustion'),
  ('ds_network_device_flag', 'Excess Connected Devices (HC+5)', 'Live connected devices on store Wi-Fi exceed shift headcount + 5 threshold'),
  ('ds_network_integrity_digest', 'Network Integrity Digest', 'Periodic dark store network, speed & device compliance summary')
on conflict (code) do nothing;

insert into public.ds_message_policies (
  company_id, message_type, urgency, frequency, cooldown_minutes, threshold_seconds, enabled, version
) values
  ('43866344-b550-4e8a-9a2d-9d23f3d8a997', 'ds_network_critical', 'critical', 'cooldown', 30, null, true, 1),
  ('43866344-b550-4e8a-9a2d-9d23f3d8a997', 'ds_network_warning', 'high', 'cooldown', 120, null, true, 1),
  ('43866344-b550-4e8a-9a2d-9d23f3d8a997', 'ds_network_device_flag', 'high', 'cooldown', 60, null, true, 1),
  ('43866344-b550-4e8a-9a2d-9d23f3d8a997', 'ds_network_integrity_digest', 'normal', 'digest', 360, null, true, 1)
on conflict (company_id, message_type) do nothing;

commit;
