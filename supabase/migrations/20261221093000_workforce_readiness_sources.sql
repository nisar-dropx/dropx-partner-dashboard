-- Advisory evidence only. Access and station scope are derived on the payout server.
create or replace function public.workforce_payout_readiness_sources(
  p_company uuid, p_month date, p_stations uuid[]
) returns jsonb language sql stable security invoker set search_path = '' as $body$
with bounds as (
  select date_trunc('month',p_month)::date as first_day,
    least((date_trunc('month',p_month) + interval '1 month')::date,
          (now() at time zone 'Asia/Kolkata')::date) as stop_day
), scoped as (
  select distinct station_code from public.stations
  where company_id=p_company and is_active and not coalesce(hide_from_location_list,false)
    and (p_stations is null or id=any(p_stations))
), raw as materialized (
  select s.id,s.station_code,s.work_date,s.client,s.provider_employee_id,
    s.total_delivery,s.c_return,s.mfn,s.mfn_return
  from public.cps_shipment_daily s join scoped using(station_code) cross join bounds
  where s.company_id=p_company and work_date>=first_day and work_date<stop_day
), missing as (
  select d.station_code as station, 'Amazon' as provider, d.work_date as day,
    count(distinct d.tracking_id) as units, 'detail' as kind, null::text as member
  from public.delivered_shipment_facts d join scoped using(station_code) cross join bounds
  where d.company_id=p_company and d.final_state='DELIVERED'
    and d.work_date>=first_day and d.work_date<stop_day
    and not exists (select 1 from raw r where r.station_code=d.station_code
      and r.work_date=d.work_date and lower(r.client)='amazon')
  group by 1,3 having count(distinct d.tracking_id)>0
), prior as (
  select distinct s.station_code as station,s.client as provider,null::date as day,
    null::bigint as units,'prior' as kind,null::text as member
  from public.cps_shipment_daily s join scoped using(station_code) cross join bounds
  where s.company_id=p_company and stop_day>first_day and s.work_date>=first_day-interval '1 month'
    and s.work_date<first_day and s.client is not null
    and not exists (select 1 from raw r where r.station_code=s.station_code and lower(r.client)=lower(s.client))
), excluded as (
  select r.* from raw r where not exists (
    select 1 from public.workforce_payout_shipment_facts f
    where f.company_id=p_company and f.id=r.id and f.station_code=r.station_code and f.work_date=r.work_date
  )
), allocated as (
  select sh.source_shipment_id as id,sum((sh.quantities->>'total_delivery')::numeric) as deliveries,
    sum((sh.quantities->>'c_return')::numeric) as returns, sum((sh.quantities->>'mfn')::numeric) as mfn,
    sum((sh.quantities->>'mfn_return')::numeric) as mfn_return
  from public.workforce_worked_id_shares sh
  join public.workforce_worked_id_reviews rev on rev.id=sh.review_id and rev.company_id=p_company and rev.decision='worked'
  join excluded e on e.id=sh.source_shipment_id
  where sh.company_id=p_company group by 1
), residual as (
  select e.station_code as station,e.client as provider,e.work_date as day,
    greatest(0,coalesce(e.total_delivery,0)-coalesce(a.deliveries,0))+
    greatest(0,coalesce(e.c_return,0)-coalesce(a.returns,0))+
    greatest(0,coalesce(e.mfn,0)-coalesce(a.mfn,0))+
    greatest(0,coalesce(e.mfn_return,0)-coalesce(a.mfn_return,0)) as units,
    'excluded' as kind,e.provider_employee_id::text as member
  from excluded e left join allocated a using(id)
), issues as (
  select * from missing union all select * from prior union all select * from residual where units>0
)
select jsonb_build_object(
  'gaps',coalesce((select jsonb_agg(i order by station,kind,day,member) from issues i),'[]'::jsonb),
  'clearanceOff',exists(select 1 from public.nl_loss_sources
    where company_id=p_company and recovery_policy->'require_loss_payment_clearance'='false'::jsonb)
)
$body$;
revoke all on function public.workforce_payout_readiness_sources(uuid,date,uuid[]) from public,anon,authenticated;
grant execute on function public.workforce_payout_readiness_sources(uuid,date,uuid[]) to service_role;
