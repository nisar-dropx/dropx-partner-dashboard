-- A provider ID may have independent payment mappings at different stations.
-- A report at a station with its own dated mapping, or an active Nill Map, is
-- not evidence that another station's fixed-pay mapping is misconfigured.
create or replace function public.worked_id_station_checks(
  p_company uuid,
  p_from date,
  p_to date,
  p_stations uuid[]
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
with workers as materialized (
  select w.id, w.source_profile_id, w.date_of_join, w.last_working_date
  from public.workforce w
  join public.designations d on d.id = w.designation_id and d.company_id = w.company_id
  where w.company_id = p_company and d.code in ('DA','DCD','ODCD','WM')
), identities as (
  select id, id as identity_id from workers
  union
  select id, source_profile_id from workers where source_profile_id is not null
), terms as materialized (
  select i.id as worker, m.station_id, m.provider_id, m.effective_from, m.effective_to,
    upper(btrim(m.provider_member_id)) as member,
    upper(pr.code || ' ' || pr.name) as provider
  from public.field_executive_provider_mappings m
  join identities i on i.identity_id = coalesce(m.workforce_id,m.contractor_id,m.employee_id,m.field_executive_id)
  join public.providers pr on pr.company_id = m.company_id and pr.id = m.provider_id
  where m.company_id = p_company and m.status in ('active','closed')
    and m.effective_from <= p_to and (m.effective_to is null or m.effective_to >= p_from)
  union all
  select a.workforce_id, a.station_id, null::uuid, a.effective_from, a.effective_to, null::text, null::text
  from public.workforce_payment_allocations a
  join workers w on w.id = a.workforce_id
  where a.company_id = p_company and a.status in ('active','closed')
    and a.effective_from <= p_to and (a.effective_to is null or a.effective_to >= p_from)
), evidence as (
  select t.worker, t.station_id, a.punch_date as day, true as different_punch, false as different_report
  from public.worked_id_biometric_events a
  join identities i on i.identity_id = coalesce(a.account_id,a.field_executive_id,a.contractor_id,a.employee_id)
  join terms t on t.worker = i.id and a.punch_date between t.effective_from and coalesce(t.effective_to,p_to)
  where a.company_id = p_company and a.source = 'biometric' and a.punch_date between p_from and p_to
    and a.location_id is distinct from t.station_id
    -- A different physical station is expected when that station also has a
    -- valid dated payment mapping for this worker.
    and not exists (
      select 1 from terms mapped
      where mapped.worker = t.worker and mapped.station_id = a.location_id
        and a.punch_date between mapped.effective_from and coalesce(mapped.effective_to,p_to)
    )
  union all
  select t.worker, t.station_id, s.work_date, false, true
  from public.cps_shipment_daily s
  join terms t on t.member = upper(btrim(s.provider_employee_id))
    and s.work_date between t.effective_from and coalesce(t.effective_to,p_to)
    and position(upper(btrim(s.client)) in t.provider) > 0
  join public.stations mapped_station on mapped_station.company_id = s.company_id and mapped_station.id = t.station_id
  where s.company_id = p_company and s.work_date between p_from and p_to
    and nullif(btrim(s.client),'') is not null and s.station_code is distinct from mapped_station.station_code
    and s.total_delivery > 0
    -- A source location with its own active mapping is a separate valid
    -- location setup, not cross-station evidence against this mapping.
    and not exists (
      select 1
      from terms mapped
      join public.stations source_station on source_station.company_id = s.company_id and source_station.id = mapped.station_id
      where mapped.worker = t.worker and mapped.provider_id = t.provider_id
        and mapped.member = upper(btrim(s.provider_employee_id))
        and upper(btrim(source_station.station_code)) = upper(btrim(s.station_code))
        and s.work_date between mapped.effective_from and coalesce(mapped.effective_to,p_to)
        and position(upper(btrim(s.client)) in mapped.provider) > 0
    )
    -- Explicit Nill Maps exclude that provider member's source data at that
    -- station and must not block a different mapped station's payout.
    and not exists (
      select 1
      from public.stations nil_station
      join public.provider_member_nil_maps n on n.company_id = nil_station.company_id and n.station_id = nil_station.id
      where nil_station.company_id = s.company_id
        and upper(btrim(nil_station.station_code)) = upper(btrim(s.station_code))
        and n.provider_id = t.provider_id
        and upper(btrim(n.provider_member_id)) = upper(btrim(s.provider_employee_id))
        and s.work_date between n.effective_from and coalesce(n.effective_to,p_to)
    )
), conflicts as materialized (
  select distinct e.worker, e.station_id, e.day, e.different_punch, e.different_report
  from evidence e
  where public.worked_id_fixed_delivery_day(p_company,e.worker,e.station_id,e.day)
), candidates as (
  select * from conflicts
  union all
  -- Keep cross-station review when evidence is genuinely unmapped elsewhere;
  -- do not manufacture a conflict for locations handled above.
  select c.worker, t.station_id, c.day, false, false
  from conflicts c
  join terms t on t.worker = c.worker and t.station_id <> c.station_id
    and c.day between t.effective_from and coalesce(t.effective_to,p_to)
  where t.station_id = any(p_stations)
    and public.worked_id_fixed_delivery_day(p_company,t.worker,t.station_id,c.day)
), grouped as materialized (
  select worker, station_id, day, bool_or(different_punch) as other_punch, bool_or(different_report) as other_report
  from candidates
  where station_id = any(p_stations)
  group by worker, station_id, day
)
select coalesce(jsonb_agg(to_jsonb(g) || jsonb_build_object('pending',
  not exists (
    select 1 from public.workforce_worked_id_reviews r
    where r.company_id = p_company and r.workforce_id = g.worker and r.work_date = g.day
      and (r.decision in ('confirmed_work','not_worked') or (r.decision = 'worked' and r.attendance_confirmed))
  )
  and not exists (
    select 1 from public.workforce_worked_id_absent_days x
    where x.company_id = p_company and x.workforce_id = g.worker and x.work_date = g.day
  )
)), '[]'::jsonb)
from grouped g
join workers w on g.worker = w.id
where g.day between coalesce(w.date_of_join,g.day) and coalesce(w.last_working_date,g.day)
$$;

revoke all on function public.worked_id_station_checks(uuid,date,date,uuid[]) from public, anon, authenticated;
grant execute on function public.worked_id_station_checks(uuid,date,date,uuid[]) to service_role;

