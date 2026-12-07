begin;
create table if not exists public.workforce_payout_count_inclusions (
 id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
 workforce_id uuid not null references public.workforce(id), station_id uuid not null references public.stations(id),
 work_date date not null, field_code text not null, rate numeric not null check(rate>=0), source_key text not null,
 included_units numeric(18,4) not null check(included_units>=0), updated_at timestamptz not null default now(),
 unique(company_id,workforce_id,station_id,work_date,field_code,rate)
);
create table if not exists public.workforce_payout_count_inclusion_events (
 id uuid primary key default gen_random_uuid(), inclusion_id uuid not null references public.workforce_payout_count_inclusions(id),
 actor_user_id uuid not null, previous_value jsonb, resulting_value jsonb not null, remark text not null,
 created_at timestamptz not null default now()
);
alter table public.workforce_payout_count_inclusions enable row level security;
alter table public.workforce_payout_count_inclusion_events enable row level security;
revoke all on public.workforce_payout_count_inclusions, public.workforce_payout_count_inclusion_events from public,anon,authenticated,service_role;
grant select,insert,update on public.workforce_payout_count_inclusions to service_role;
grant select,insert on public.workforce_payout_count_inclusion_events to service_role;

do $$ begin
 if to_regprocedure('public.workforce_advance_recovery_snapshot_hash_before_count_inclusions(uuid,date,date)') is null then
  alter function public.workforce_advance_recovery_snapshot_hash(uuid,date,date) rename to workforce_advance_recovery_snapshot_hash_before_count_inclusions;
 end if;
end $$;
create or replace function public.workforce_advance_recovery_snapshot_hash(p_company_id uuid,p_period_start date,p_period_end date)
returns text language sql stable security invoker set search_path='' as $$
 select case when inclusions is null then original else md5(original||':'||inclusions) end
 from (select public.workforce_advance_recovery_snapshot_hash_before_count_inclusions(p_company_id,p_period_start,p_period_end) original,
 (select string_agg(id::text||':'||included_units::text||':'||source_key,',' order by id)
 from public.workforce_payout_count_inclusions where company_id=p_company_id and work_date between p_period_start and p_period_end) inclusions) s;
$$;
revoke all on function public.workforce_advance_recovery_snapshot_hash(uuid,date,date) from public,anon,authenticated;
grant execute on function public.workforce_advance_recovery_snapshot_hash(uuid,date,date) to service_role;

create or replace function public.workforce_save_count_inclusion(
 p_company uuid,p_worker uuid,p_station uuid,p_date date,p_field text,p_rate numeric,p_source text,
 p_units numeric,p_maximum numeric,p_actor uuid,p_remark text,p_expected_hash text,p_allowed_stations uuid[]
) returns uuid language plpgsql security invoker set search_path='' as $$
declare prior public.workforce_payout_count_inclusions; saved public.workforce_payout_count_inclusions;
 month_start date:=date_trunc('month',p_date)::date; month_end date:=(date_trunc('month',p_date)+interval '1 month - 1 day')::date;
begin
 perform public.lock_workforce_payment_allocation_company(p_company);
 if p_actor is null or p_date is null or p_field is null or p_source is null or p_rate is null or p_rate<0
  or p_units is null or p_maximum is null or p_units<0 or p_units>p_maximum or p_units::text in ('NaN','Infinity','-Infinity')
  or length(trim(coalesce(p_remark,'')))=0 then raise exception 'Enter a valid count and remark.';end if;
 if p_allowed_stations is not null and not(p_station=any(p_allowed_stations)) then raise exception 'Location access denied.';end if;
 if not exists(select 1 from public.workforce where id=p_worker and company_id=p_company)
 or not exists(select 1 from public.stations where id=p_station and company_id=p_company) then raise exception 'Invalid payout identity.';end if;
 perform public.workforce_assert_payout_not_processing(p_company,p_worker,month_start,month_end);
 if p_expected_hash is distinct from public.workforce_advance_recovery_snapshot_hash(p_company,month_start,month_end)
 then raise exception 'Payout changed. Reload the details and try again.';end if;
 select * into prior from public.workforce_payout_count_inclusions where company_id=p_company and workforce_id=p_worker and station_id=p_station
 and work_date=p_date and field_code=p_field and rate=p_rate for update;
 insert into public.workforce_payout_count_inclusions(company_id,workforce_id,station_id,work_date,field_code,rate,source_key,included_units)
 values(p_company,p_worker,p_station,p_date,p_field,p_rate,p_source,p_units)
 on conflict(company_id,workforce_id,station_id,work_date,field_code,rate) do update set included_units=excluded.included_units,source_key=excluded.source_key,updated_at=clock_timestamp()
 returning * into saved;
 insert into public.workforce_payout_count_inclusion_events(inclusion_id,actor_user_id,previous_value,resulting_value,remark)
 values(saved.id,p_actor,case when prior.id is null then null else to_jsonb(prior) end,to_jsonb(saved),trim(p_remark));
 perform public.enqueue_workforce_payout_dependency_refresh(p_company,p_worker,p_station,p_date,p_date,p_actor);
 return saved.id;
end $$;
revoke all on function public.workforce_save_count_inclusion(uuid,uuid,uuid,date,text,numeric,text,numeric,numeric,uuid,text,text,uuid[]) from public,anon,authenticated;
grant execute on function public.workforce_save_count_inclusion(uuid,uuid,uuid,date,text,numeric,text,numeric,numeric,uuid,text,text,uuid[]) to service_role;
commit;
