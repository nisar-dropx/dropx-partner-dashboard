-- Keep the latest version in the existing assignment and station tables. Older
-- versions cover completed and current months until the replacement starts.
create table public.da_bonus_history (
  company_id uuid not null, source text not null check(source in ('da_bonus_assignments','da_bonus_plans')),
  record_id uuid not null, starts_on date not null, ends_on date not null,
  enabled boolean not null, rules jsonb, updated_at timestamptz not null, updated_by text not null,
  primary key(company_id,source,record_id,starts_on),
  check (ends_on>=starts_on and extract(day from starts_on)=1)
);
alter table public.da_bonus_history enable row level security;
revoke all on public.da_bonus_history from public, anon, authenticated;
grant select, insert on public.da_bonus_history to service_role;

create function public.da_bonus_preserve_period() returns trigger language plpgsql
security invoker set search_path='' as $$
declare
  next_cycle date := (date_trunc('month',now() at time zone 'Asia/Kolkata') + interval '1 month')::date;
  previous jsonb := to_jsonb(old);
begin
  if new.starts_on <> next_cycle or new.starts_on < old.starts_on then
    raise exception 'Refresh the bonus period before saving';
  end if;
  if (to_jsonb(new) - array['enabled','starts_on','rules','custom_rules','updated_at','updated_by'])
    is distinct from (previous - array['enabled','starts_on','rules','custom_rules','updated_at','updated_by']) then
    raise exception 'Bonus identity changed';
  end if;
  if new.starts_on>old.starts_on then
    insert into public.da_bonus_history(company_id,source,record_id,starts_on,ends_on,enabled,rules,updated_at,updated_by)
    values (old.company_id,tg_table_name,old.id,old.starts_on,new.starts_on-1,old.enabled,
      nullif(coalesce(previous->'custom_rules',previous->'rules'),'null'::jsonb),old.updated_at,old.updated_by);
  end if;
  return new;
end $$;
revoke all on function public.da_bonus_preserve_period() from public, anon, authenticated;
grant execute on function public.da_bonus_preserve_period() to service_role;
create trigger preserve_bonus_plan before update on public.da_bonus_plans for each row execute function public.da_bonus_preserve_period();
create trigger preserve_bonus_member before update on public.da_bonus_assignments for each row execute function public.da_bonus_preserve_period();

create or replace view public.da_bonus_active with (security_invoker=true) as
with member_periods as (
  select id,company_id,starts_on,null::date ends_on,custom_rules from public.da_bonus_assignments where enabled
  union all
  select record_id,company_id,starts_on,ends_on,rules from public.da_bonus_history where source='da_bonus_assignments' and enabled
), plan_periods as (
  select id,company_id,starts_on,null::date ends_on,rules from public.da_bonus_plans where enabled
  union all
  select record_id,company_id,starts_on,ends_on,rules from public.da_bonus_history where source='da_bonus_plans' and enabled
)
select a.id,a.company_id,a.station_id,s.station_code,a.mapping_id,a.workforce_id,
  a.plan_id,p.designation_id,a.payment_method_id,a.provider_member_id,
  greatest(v.starts_on,r.starts_on,m.effective_from) as starts_on,least(v.ends_on,r.ends_on,m.effective_to) as ends_on,
  coalesce(v.custom_rules,r.rules) as rules,v.custom_rules,
  pm.code as method,m.payment_values,
  (select min(b.effective_from) from public.biometric_enrolments b
   where b.company_id=a.company_id and b.account_id=a.workforce_id and b.location_id=a.station_id
   and b.status='Active' and b.effective_to is null) as enrolled_on
from public.da_bonus_assignments a
join public.da_bonus_plans p on p.id=a.plan_id and p.company_id=a.company_id and p.station_id=a.station_id
join member_periods v on v.id=a.id and v.company_id=a.company_id
join plan_periods r on r.id=p.id and r.company_id=p.company_id
join public.field_executive_provider_mappings m on m.id=a.mapping_id and m.company_id=a.company_id
 and m.workforce_id=a.workforce_id and m.payment_method_id=a.payment_method_id
 and m.provider_member_id=a.provider_member_id and m.provider_id=a.provider_id and m.station_id=a.station_id
join public.stations s on s.id=a.station_id and s.company_id=a.company_id
join public.workforce w on w.id=a.workforce_id and w.company_id=a.company_id and w.designation_id=p.designation_id
join public.payment_methods pm on pm.id=m.payment_method_id and pm.company_id=a.company_id
where m.status in ('active','closed') and w.deleted_at is null
 and coalesce(least(v.ends_on,r.ends_on,m.effective_to),'infinity'::date)>=greatest(v.starts_on,r.starts_on,m.effective_from)
 and pm.code ~ '^(PER_PACKET($|_)|MG_PER_(DAY|MONTH)$|FIXED_?PAY_PER_(DAY|MONTH))';
