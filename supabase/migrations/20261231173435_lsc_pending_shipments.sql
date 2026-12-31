-- Coverage only. This cannot approve evidence, file a case or post an outcome.
create table if not exists public.nl_lsc_pending_shipments (
 company_id uuid not null,
 month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[012])$'),
 tid text not null check (tid ~ '^[0-9]{10,16}$'),
 station text not null check (station ~ '^[A-Z0-9]{3,10}$'),
 ticket text not null check (ticket ~ '^[0-9]{8}$'),
 case_path text check (case_path ~ '^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$'),
 portal_station text check (portal_station ~ '^[A-Z0-9]{3,10}$'),
 active boolean not null default true,
 updated_at timestamptz not null default now(),
 primary key(company_id,month,tid,ticket)
);
alter table public.nl_lsc_pending_shipments enable row level security;
revoke all on public.nl_lsc_pending_shipments from public,anon,authenticated;
grant select,insert,update on public.nl_lsc_pending_shipments to service_role;
