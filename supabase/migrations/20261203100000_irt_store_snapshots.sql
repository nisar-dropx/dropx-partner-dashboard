-- IRT (Inbound Reconciliation Tool) alerter: latest per-store snapshot for the ops dashboard, plus the four
-- WhatsApp message types so they appear in Dark Store -> Message policies.
-- The VM worker (workers/irt-alerter) POSTs snapshots to /api/irt/snapshot; the route upserts one row per store.

create table if not exists public.irt_store_snapshots (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null,
  store_code    text not null,
  scraped_at    timestamptz not null,
  data          jsonb not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (company_id, store_code)
);

create index if not exists irt_store_snapshots_company_scraped
  on public.irt_store_snapshots (company_id, scraped_at desc);

alter table public.irt_store_snapshots enable row level security;
revoke all on public.irt_store_snapshots from public, anon, authenticated;
grant all on public.irt_store_snapshots to service_role;

insert into public.ds_message_types (code, label, description) values
  ('irt_recon_status', 'IRT Recon Status', 'Daily 06:00 IST inbound reconciliation status per dark store'),
  ('irt_action_needed', 'IRT Action Needed', 'Daily 06:30 IST pending high-value damage/shortage ACKs (sent only when present)'),
  ('irt_iol_ageing', 'IRT IOL Ageing', 'Daily 07:00 IST inventory on ground older than 2 days'),
  ('irt_stow_pendency', 'IRT Stow Pendency', 'Shipment past its stow SLA with units still pending (once per shipment)')
on conflict (code) do nothing;

insert into public.ds_message_policies (
  company_id, message_type, urgency, frequency, cooldown_minutes, threshold_seconds, enabled, version
) values
  ('43866344-b550-4e8a-9a2d-9d23f3d8a997', 'irt_recon_status', 'normal', 'immediate', 0, null, true, 1),
  ('43866344-b550-4e8a-9a2d-9d23f3d8a997', 'irt_action_needed', 'high', 'immediate', 0, null, true, 1),
  ('43866344-b550-4e8a-9a2d-9d23f3d8a997', 'irt_iol_ageing', 'normal', 'immediate', 0, null, true, 1),
  ('43866344-b550-4e8a-9a2d-9d23f3d8a997', 'irt_stow_pendency', 'high', 'immediate', 0, null, true, 1)
on conflict (company_id, message_type) do nothing;
