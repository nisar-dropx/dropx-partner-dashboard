-- Expense Request loads Adhoc Driver options through adhoc_driver_request_context.
-- The previous definition called fin_da_evidence twice per DA/DCD and could scan
-- the whole company roster. KOZA took ~17s and PostgREST's 8s statement timeout
-- returned "Unable to load driver options. Please retry."
-- Keep the same station, NIL-mapping, DR, and 7-day DA/DCD delivery rules, but
-- compute the station directory in one set-based pass. Safe to run twice.

create or replace function public.adhoc_driver_request_context(p_company uuid, p_station uuid, p_day date)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  reasons jsonb;
  people jsonb;
  vehicles jsonb;
  today date := (now() at time zone 'Asia/Kolkata')::date;
  live_directory boolean := to_regprocedure('public.fin_da_evidence(uuid,uuid,uuid,date)') is not null;
begin
  select coalesce(jsonb_agg(to_jsonb(r) order by r.sort_order), '[]'::jsonb)
    into reasons
    from public.payment_adhoc_driver_rules r
   where r.company_id = p_company
     and r.is_active;

  if live_directory then
    with station as (
      select s.id, s.station_code
        from public.stations s
       where s.company_id = p_company
         and s.id = p_station
    ),
    candidate_ids as (
      select w.id
        from public.workforce w
        join public.designations d on d.company_id = w.company_id and d.id = w.designation_id
       where w.company_id = p_company
         and w.location_id = p_station
         and w.deleted_at is null
         and w.is_active
         and d.code in ('DA', 'DCD', 'DR')
      union
      select a.workforce_id
        from public.workforce_payment_allocations a
       where a.company_id = p_company
         and a.station_id = p_station
         and a.status in ('active', 'closed')
         and a.effective_from <= p_day
         and (a.effective_to is null or a.effective_to >= p_day)
      union
      select w.id
        from public.field_executive_provider_mappings m
        join public.workforce w on w.company_id = p_company
         and (
           m.workforce_id = w.id
           or m.field_executive_id = w.id
           or (w.source_profile_id is not null and coalesce(m.contractor_id, m.employee_id, m.field_executive_id) = w.source_profile_id)
         )
       where m.company_id = p_company
         and m.station_id = p_station
         and m.status in ('active', 'closed')
         and upper(btrim(coalesce(m.pay_type, ''))) not in ('', 'NIL', 'NILL', 'NONE')
         and m.effective_from <= p_day
         and (m.effective_to is null or m.effective_to >= p_day)
    ),
    candidates as (
      select w.id, w.full_name, w.dropx_id, d.code as designation_code,
             w.onboarding_status, w.lifecycle_status, w.is_active, w.deleted_at,
             w.last_working_date, w.source_profile_id
        from candidate_ids i
        join public.workforce w on w.company_id = p_company and w.id = i.id
        join public.designations d on d.company_id = w.company_id and d.id = w.designation_id
       where w.deleted_at is null
         and w.is_active
         and coalesce(w.date_of_join, p_day) <= p_day
         and (w.last_working_date is null or w.last_working_date >= p_day)
         and d.code in ('DA', 'DCD', 'DR')
    ),
    shipments as (
      select f.work_date, f.dropx_emp_code, f.provider_employee_id, f.client
        from station st
        join public.cps_shipment_daily f
          on f.company_id = p_company
         and f.station_code = st.station_code
         and f.work_date between p_day - 15 and p_day - 1
         and f.total_delivery > 0
    ),
    direct_days as (
      select c.id, max(s.work_date) as last_day
        from candidates c
        join shipments s on s.dropx_emp_code = c.dropx_id
       where c.designation_code in ('DA', 'DCD')
       group by c.id
    ),
    mapped_days as (
      select c.id, max(s.work_date) as last_day
        from candidates c
        join public.field_executive_provider_mappings m
          on m.company_id = p_company
         and m.station_id = p_station
         and m.status in ('active', 'closed')
         and (
           m.workforce_id = c.id
           or (m.workforce_id is null and (m.field_executive_id = c.id or coalesce(m.contractor_id, m.employee_id, m.field_executive_id) = c.source_profile_id))
         )
         and nullif(trim(m.provider_member_id), '') is not null
        join public.providers pr on pr.company_id = p_company and pr.id = m.provider_id
        join shipments s
          on s.provider_employee_id = m.provider_member_id
         and nullif(trim(s.dropx_emp_code), '') is null
         and lower(s.client) in (lower(pr.code), lower(pr.name))
         and s.work_date between m.effective_from and coalesce(m.effective_to, s.work_date)
       where c.designation_code in ('DA', 'DCD')
       group by c.id
    ),
    eligible as (
      select c.id, c.full_name, c.dropx_id, c.designation_code
        from candidates c
        left join direct_days d on d.id = c.id
        left join mapped_days m on m.id = c.id
       where c.designation_code = 'DR'
          or (
            c.onboarding_status = 'active'
            and coalesce(c.lifecycle_status, '') not in ('inactive', 'offboarded', 'terminated', 'exited', 'resigned', 'settled')
            and greatest(d.last_day, m.last_day) >= greatest(p_day, today) - 7
          )
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', e.id,
             'full_name', e.full_name,
             'dropx_id', e.dropx_id,
             'designation_code', e.designation_code
           ) order by e.full_name), '[]'::jsonb)
      into people
      from eligible e;
  else
    select coalesce(jsonb_agg(x order by x.full_name), '[]'::jsonb)
      into people
      from (
        select distinct w.id, w.full_name, w.dropx_id, d.code as designation_code
          from public.workforce w
          join public.designations d on d.company_id = w.company_id and d.id = w.designation_id
         where w.company_id = p_company
           and w.deleted_at is null
           and w.is_active
           and coalesce(w.date_of_join, p_day) <= p_day
           and (w.last_working_date is null or w.last_working_date >= p_day)
           and d.code in ('DCD', 'ODCD', 'DR')
           and (
             w.location_id = p_station
             or exists (
               select 1 from public.workforce_payment_allocations a
                where a.company_id = p_company and a.workforce_id = w.id and a.station_id = p_station
                  and a.status in ('active', 'closed') and a.effective_from <= p_day
                  and (a.effective_to is null or a.effective_to >= p_day)
             )
             or exists (
               select 1 from public.field_executive_provider_mappings m
                where m.company_id = p_company
                  and (m.workforce_id = w.id or coalesce(m.contractor_id, m.employee_id, m.field_executive_id) = w.source_profile_id or m.field_executive_id = w.id)
                  and m.station_id = p_station
                  and m.status in ('active', 'closed')
                  and upper(btrim(coalesce(m.pay_type, ''))) not in ('', 'NIL', 'NILL', 'NONE')
                  and m.effective_from <= p_day
                  and (m.effective_to is null or m.effective_to >= p_day)
             )
           )
      ) x;
  end if;

  vehicles := coalesce(public.payment_vehicle_service_options(p_company, p_station, p_day), '[]'::jsonb);
  return jsonb_build_object(
    'reasons', coalesce(reasons, '[]'::jsonb),
    'people', coalesce(people, '[]'::jsonb),
    'vehicles', vehicles
  );
end
$$;

revoke all on function public.adhoc_driver_request_context(uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.adhoc_driver_request_context(uuid, uuid, date) to service_role;

notify pgrst, 'reload schema';
