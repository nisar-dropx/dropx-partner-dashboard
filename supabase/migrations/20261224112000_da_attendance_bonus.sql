create table public.da_bonus_plans (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, station_id uuid not null, designation_id uuid not null,
  starts_on date not null check (extract(day from starts_on)=1),
  rules jsonb not null check (jsonb_typeof(rules)='object'),
  enabled boolean not null default true, updated_by text not null,
  updated_at timestamptz not null default now(),
  unique(company_id,station_id,designation_id),unique(company_id,id,station_id)
);
create table public.da_bonus_assignments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, plan_id uuid not null, station_id uuid not null,
  workforce_id uuid not null, mapping_id uuid not null, payment_method_id uuid not null,
  provider_member_id text not null, provider_id uuid not null,
  starts_on date not null check (extract(day from starts_on)=1),
  custom_rules jsonb check(jsonb_typeof(custom_rules)='object'),
  enabled boolean not null default true, updated_by text not null,
  updated_at timestamptz not null default now(),
  foreign key(company_id,plan_id,station_id) references public.da_bonus_plans(company_id,id,station_id),
  unique(company_id,plan_id,workforce_id),unique(company_id,mapping_id)
);
alter table public.da_bonus_plans enable row level security;
alter table public.da_bonus_assignments enable row level security;
revoke all on public.da_bonus_assignments, public.da_bonus_plans from public,anon,authenticated;
grant select,insert,update on public.da_bonus_assignments, public.da_bonus_plans to service_role;

-- Reject stale or transferred IDs. The rate card never follows an ID to another DA.
create view public.da_bonus_active with (security_invoker=true) as
select a.id,a.company_id,a.station_id,s.station_code,a.mapping_id,a.workforce_id,
  a.plan_id,p.designation_id,a.payment_method_id,a.provider_member_id,
  greatest(a.starts_on,p.starts_on,m.effective_from) as starts_on,m.effective_to as ends_on,
  coalesce(a.custom_rules,p.rules) as rules,a.custom_rules,
  pm.code as method,m.payment_values,
  (select min(b.effective_from) from public.biometric_enrolments b
   where b.company_id=a.company_id and b.account_id=a.workforce_id and b.location_id=a.station_id
   and b.status='Active' and b.effective_to is null) as enrolled_on
from public.da_bonus_assignments a
join public.da_bonus_plans p on p.id=a.plan_id and p.company_id=a.company_id and p.station_id=a.station_id
join public.field_executive_provider_mappings m on m.id=a.mapping_id and m.company_id=a.company_id
 and m.workforce_id=a.workforce_id and m.payment_method_id=a.payment_method_id
 and m.provider_member_id=a.provider_member_id and m.provider_id=a.provider_id and m.station_id=a.station_id
join public.stations s on s.id=a.station_id and s.company_id=a.company_id
join public.workforce w on w.id=a.workforce_id and w.company_id=a.company_id and w.designation_id=p.designation_id
join public.payment_methods pm on pm.id=m.payment_method_id and pm.company_id=a.company_id
where a.enabled and p.enabled and m.status in ('active','closed') and w.deleted_at is null
 and (m.effective_to is null or m.effective_to>=greatest(a.starts_on,p.starts_on,m.effective_from))
 and pm.code ~ '^(PER_PACKET($|_)|MG_PER_(DAY|MONTH)$|FIXED_?PAY_PER_(DAY|MONTH))';
revoke all on public.da_bonus_active from public,anon,authenticated;
grant select on public.da_bonus_active to service_role;
