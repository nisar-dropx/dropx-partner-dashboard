-- Draft promotion of an Adhoc Driver request currently reloads the whole station
-- roster twice (driver guard + fin_gate). Each roster scan calls fin_da_evidence
-- for every DA/DCD at the station and takes ~4.3-5.7s, so the pending UPDATE
-- exceeds PostgREST's 8s statement_timeout. The insert stays draft.
--
-- Eligibility still uses the same station-directory rules. This checks only the
-- selected person, so promotion finishes inside the API timeout.
-- Safe to run twice.

create or replace function public.adhoc_driver_person_eligible(
  p_company uuid,
  p_station uuid,
  p_day date,
  p_person uuid,
  p_designation_codes text[]
) returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  designation text;
  evidence jsonb;
  last_day date;
  live_directory boolean := to_regprocedure('public.fin_da_evidence(uuid,uuid,uuid,date)') is not null;
begin
  if p_company is null or p_station is null or p_day is null or p_person is null then
    return false;
  end if;

  if live_directory then
    select d.code into designation
      from public.workforce w
      join public.designations d on d.company_id = w.company_id and d.id = w.designation_id
     where w.company_id = p_company
       and w.id = p_person
       and w.deleted_at is null
       and w.is_active
       and coalesce(w.date_of_join, p_day) <= p_day
       and (w.last_working_date is null or w.last_working_date >= p_day)
       and d.code = any (p_designation_codes)
       and d.code in ('DA', 'DCD', 'DR')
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
       );
    if designation is null then
      return false;
    end if;
    if designation = 'DR' then
      return true;
    end if;
    evidence := public.fin_da_evidence(p_company, p_person, p_station, p_day);
    last_day := nullif(evidence ->> 'lastDay', '')::date;
    return evidence @> '{"active":true}'::jsonb
      and last_day is not null
      and last_day >= greatest(p_day, (now() at time zone 'Asia/Kolkata')::date) - 7;
  end if;

  return exists (
    select 1
      from public.workforce w
      join public.designations d on d.company_id = w.company_id and d.id = w.designation_id
     where w.company_id = p_company
       and w.id = p_person
       and w.deleted_at is null
       and w.is_active
       and coalesce(w.date_of_join, p_day) <= p_day
       and (w.last_working_date is null or w.last_working_date >= p_day)
       and d.code = any (p_designation_codes)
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
              and m.effective_from <= p_day
              and (m.effective_to is null or m.effective_to >= p_day)
         )
       )
  );
end
$$;

create or replace function public.validate_adhoc_driver_request(
  p_company uuid,
  p_station_code text,
  p_details jsonb,
  p_request uuid default null
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  r public.payment_adhoc_driver_rules;
  w public.workforce;
  v public.fleet_vehicles;
  station uuid;
  day date;
  person uuid;
  veh uuid;
  original jsonb;
  episode record;
  episode_count int;
  existing_request text;
begin
  select id into station from public.stations where company_id = p_company and station_code = p_station_code and is_active;
  if station is null then raise exception 'Select an active station.'; end if;
  select * into r from public.payment_adhoc_driver_rules where company_id = p_company and reason_key = p_details ->> 'reason_key' and is_active;
  if not found then raise exception 'Select an enabled Adhoc Driver sub-reason.'; end if;
  day := nullif(p_details ->> 'work_date', '')::date;
  if day is null then raise exception 'Select the deployment date.'; end if;
  select details -> 'adhoc_driver' into original from public.payment_requests where company_id = p_company and id = p_request;

  if r.reason_key = 'vehicle_service' then
    if day not between (now() at time zone 'Asia/Kolkata')::date - 1 and (now() at time zone 'Asia/Kolkata')::date then
      raise exception 'Vehicle service requests are allowed for today or yesterday only (IST).';
    end if;
    veh := nullif(p_details ->> 'vehicle_id', '')::uuid;
    select * into v from public.fleet_vehicles where company_id = p_company and id = veh and station_code = p_station_code for share;
    if not found then raise exception 'Select a Fleet vehicle at this station.'; end if;
    select count(*) into episode_count from public.payment_vehicle_service_episodes(p_company, veh) e
     where e.started_at < ((day + 1)::timestamp at time zone 'Asia/Kolkata')
       and coalesce(e.ended_at, 'infinity'::timestamptz) > (day::timestamp at time zone 'Asia/Kolkata')
       and (nullif(p_details ->> 'service_episode_id', '') is null or e.episode_id::text = p_details ->> 'service_episode_id');
    if episode_count <> 1 then raise exception 'Select the recorded service / breakdown episode covering the deployment date.'; end if;
    select * into episode from public.payment_vehicle_service_episodes(p_company, veh) e
     where e.started_at < ((day + 1)::timestamp at time zone 'Asia/Kolkata')
       and coalesce(e.ended_at, 'infinity'::timestamptz) > (day::timestamp at time zone 'Asia/Kolkata')
       and (nullif(p_details ->> 'service_episode_id', '') is null or e.episode_id::text = p_details ->> 'service_episode_id');
    existing_request := public.payment_vehicle_service_existing_request(p_company, veh, episode.episode_id, episode.started_at, episode.ended_at, p_request);
    if existing_request is not null then raise exception 'Only one request per service / breakdown. Use existing request %.', existing_request; end if;
    return jsonb_build_object('reason_key', r.reason_key, 'reason_label', r.label, 'work_date', day, 'vehicle_id', v.id, 'vehicle_no', v.vehicle_no,
      'service_episode_id', episode.episode_id, 'service_evidence', episode.evidence, 'service_evidence_recorded_at', now());
  end if;

  if day <> (now() at time zone 'Asia/Kolkata')::date and (original is null or original ->> 'work_date' <> day::text) then
    raise exception 'Use today for a new request; the original date may be kept on correction.';
  end if;
  person := nullif(p_details ->> 'workforce_id', '')::uuid;
  if not public.adhoc_driver_person_eligible(p_company, station, day, person, r.designation_codes) then
    raise exception 'Select an eligible station-mapped person for this reason and date.';
  end if;
  select * into w from public.workforce where company_id = p_company and id = person;
  if exists (select 1 from public.payment_adhoc_driver_absences a where a.company_id = p_company and a.workforce_id = person and a.work_date = day and a.active and a.request_id is distinct from p_request) then
    raise exception 'A replacement request already marks this person absent for this day.';
  end if;
  if exists (select 1 from public.attendance_daily a where a.company_id = p_company and a.punch_date = day and (a.workforce_id = w.id or a.employee_id = w.source_profile_id or a.contractor_id = w.source_profile_id or a.field_executive_id = w.id or a.enrolment_id = coalesce(nullif(w.biometric_id, ''), w.dropx_id)) and (a.in_time is not null or a.out_time is not null or a.work_minutes > 0 or a.punch_count > 0))
  or exists (select 1 from public.workforce_payout_attendance_overrides a where a.company_id = p_company and a.workforce_id = w.id and a.work_date = day and a.work_day_units > 0)
  or exists (select 1 from public.workforce_payout_attendance_values a where a.company_id = p_company and a.workforce_id = w.id and day between a.effective_from and a.effective_to and a.quantity > 0)
  then raise exception 'Attendance/work is already recorded for this person and day. Correct it through attendance review before requesting a replacement.'; end if;
  if exists (select 1 from public.cps_shipment_daily s join public.field_executive_provider_mappings m on m.company_id = s.company_id and upper(btrim(m.provider_member_id)) = upper(btrim(s.provider_employee_id)) join public.stations st on st.company_id = m.company_id and st.id = m.station_id and st.station_code = s.station_code join public.providers pr on pr.id = m.provider_id and pr.company_id = m.company_id
   where s.company_id = p_company and s.work_date = day and (coalesce(s.total_activity, 0) > 0 or coalesce(s.total_delivery, 0) > 0 or coalesce(s.c_return, 0) > 0)
     and (lower(pr.code) = lower(s.client) or lower(pr.name) = lower(s.client)) and m.effective_from <= day and (m.effective_to is null or m.effective_to >= day) and m.status in ('active', 'closed') and (m.workforce_id = w.id or m.field_executive_id = w.id or coalesce(m.contractor_id, m.employee_id, m.field_executive_id) = w.source_profile_id)) then
    raise exception 'Provider work is recorded for this person and day. Review it before marking the person absent.';
  end if;
  if exists (select 1 from public.workforce_payout_payment_items i where i.company_id = p_company and i.workforce_id = w.id and day between i.period_start and i.period_end and i.status not in ('cancelled', 'failed'))
  or exists (select 1 from public.workforce_payout_effective_paid_allocations a where a.company_id = p_company and a.credited_workforce_id = w.id and day between a.period_start and a.period_end)
  or exists (select 1 from public.workforce_payroll_runs pr join public.workforce_payroll_items i on i.company_id = pr.company_id and i.payroll_run_id = pr.id where pr.company_id = p_company and i.workforce_id = w.id and pr.status in ('approved', 'paid') and i.status <> 'excluded' and day between pr.period_start and pr.period_end)
  then raise exception 'This person has finalized or bank-issued payroll for the selected day. Finance must review it first.'; end if;
  return jsonb_build_object('reason_key', r.reason_key, 'reason_label', r.label, 'work_date', day, 'workforce_id', w.id, 'person_name', w.full_name, 'dropx_id', w.dropx_id);
end
$$;

revoke all on function public.adhoc_driver_person_eligible(uuid, uuid, date, uuid, text[]) from public, anon, authenticated;
grant execute on function public.adhoc_driver_person_eligible(uuid, uuid, date, uuid, text[]) to service_role;
revoke all on function public.validate_adhoc_driver_request(uuid, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.validate_adhoc_driver_request(uuid, text, jsonb, uuid) to service_role;

notify pgrst, 'reload schema';
