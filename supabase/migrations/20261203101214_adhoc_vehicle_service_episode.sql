begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
-- Permanent reservations: cancelling/rejecting a request does not create a second
-- entitlement for the same service. Correct/resubmit the original request instead.
create table if not exists public.payment_vehicle_service_claims (
 company_id uuid not null references public.companies(id),
 episode_id uuid not null,
 request_id uuid not null references public.payment_requests(id) deferrable initially deferred,
 created_at timestamptz not null default now(),
 primary key(company_id,episode_id)
);
create index if not exists payment_vehicle_service_claims_request_idx on public.payment_vehicle_service_claims(request_id);
alter table public.payment_vehicle_service_claims enable row level security;
revoke all on public.payment_vehicle_service_claims from public,anon,authenticated;
grant select,insert on public.payment_vehicle_service_claims to service_role;
create index if not exists payment_vehicle_service_request_idx on public.payment_requests
 (company_id,(details->'adhoc_driver'->>'vehicle_id'))
 where details->'adhoc_driver'->>'reason_key'='vehicle_service';

-- Consecutive unavailable statuses are one episode, including reason/comment edits.
-- A genuine operational interval or a gap starts a new episode. IST day intervals
-- are half-open, so a repair exactly at midnight does not cover the following day.
create or replace function public.payment_vehicle_service_episodes(p_company uuid,p_vehicle uuid)
returns table(episode_id uuid,started_at timestamptz,ended_at timestamptz,evidence jsonb)
language sql stable set search_path='' as $$
 with ordered as (
  select h.*,lag(status_key) over w previous_status,lag(ended_at) over w previous_end
  from public.fleet_vehicle_status_history h where company_id=p_company and vehicle_id=p_vehicle
  window w as (order by started_at,created_at,id)
 ), grouped as (
  select *,sum(case when previous_status in ('under_service','breakdown')
   and previous_end=started_at then 0 else 1 end) over(order by started_at,created_at,id) episode
  from ordered
 ), episodes as (
  select (array_agg(h.id order by started_at,h.created_at,h.id))[1] episode_id,
   min(started_at) started_at,case when bool_or(ended_at is null) then null else max(ended_at) end ended_at,
   jsonb_agg(jsonb_build_object('id',h.id,'status',status_key,'label',status_label,
    'reason',status_reason_label,'comment',comment,'expected_operational_date',expected_operational_date,
    'started_at',started_at,'ended_at',ended_at,'recorded_at',h.created_at,'actor',coalesce(p.full_name,'System / unavailable'))
    order by started_at,h.created_at,h.id) timeline
  from grouped h left join public.profiles p on p.company_id=h.company_id and p.id=h.changed_by
  where status_key in ('under_service','breakdown') group by episode
 ) select episode_id,started_at,ended_at,jsonb_build_object('episode_id',episode_id,
   'started_at',started_at,'ended_at',ended_at,'timeline',timeline) from episodes
 where ended_at is null or ended_at>started_at;
$$;

create or replace function public.payment_vehicle_service_existing_request(p_company uuid,p_vehicle uuid,p_episode uuid,p_start timestamptz,p_end timestamptz,p_except uuid default null)
returns text language sql stable set search_path='' as $$
 select request_no from (
 select r.request_no from public.payment_vehicle_service_claims c
 join public.payment_requests r on r.id=c.request_id and r.company_id=c.company_id
 where c.company_id=p_company and c.episode_id=p_episode and c.request_id is distinct from p_except
 union all
 select r.request_no from public.payment_requests r
 where r.company_id=p_company and r.id is distinct from p_except
 and r.details->'adhoc_driver'->>'reason_key'='vehicle_service'
 and r.details->'adhoc_driver'->>'vehicle_id'=p_vehicle::text and (
 r.details->'adhoc_driver'->>'service_episode_id'=p_episode::text
 or (nullif(r.details->'adhoc_driver'->>'service_episode_id','') is null
 and (r.details->'adhoc_driver'->>'work_date')::date >= (p_start at time zone 'Asia/Kolkata')::date
 and ((r.details->'adhoc_driver'->>'work_date')::date::timestamp at time zone 'Asia/Kolkata') < coalesce(p_end,'infinity'::timestamptz)))
 ) requests limit 1;
$$;

create or replace function public.payment_vehicle_service_options(p_company uuid,p_station uuid,p_day date)
returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'vehicle_no',v.vehicle_no,
 'status',e.evidence->'timeline'->0->>'status','service_episode_id',e.episode_id,'service_evidence',e.evidence,
 'existing_request',public.payment_vehicle_service_existing_request(p_company,v.id,e.episode_id,e.started_at,e.ended_at)) order by v.vehicle_no,e.started_at),'[]'::jsonb)
 from public.fleet_vehicles v join public.stations s on s.company_id=v.company_id and s.station_code=v.station_code
 cross join lateral public.payment_vehicle_service_episodes(p_company,v.id) e
 where v.company_id=p_company and s.id=p_station and s.is_active
 and p_day between (now() at time zone 'Asia/Kolkata')::date-1 and (now() at time zone 'Asia/Kolkata')::date
 and e.started_at < ((p_day+1)::timestamp at time zone 'Asia/Kolkata')
 and coalesce(e.ended_at,'infinity'::timestamptz) > (p_day::timestamp at time zone 'Asia/Kolkata');
$$;

create or replace function public.adhoc_driver_request_context(p_company uuid,p_station uuid,p_day date)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object(
 'reasons',coalesce((select jsonb_agg(to_jsonb(r) order by r.sort_order) from public.payment_adhoc_driver_rules r where r.company_id=p_company and r.is_active),'[]'::jsonb),
 'people',coalesce((select jsonb_agg(x order by x.full_name) from (
 select distinct w.id,w.full_name,w.dropx_id,d.code designation_code from public.workforce w join public.designations d on d.company_id=w.company_id and d.id=w.designation_id
 where w.company_id=p_company and w.deleted_at is null and w.is_active and coalesce(w.date_of_join,p_day)<=p_day and (w.last_working_date is null or w.last_working_date>=p_day)
 and d.code in ('DCD','ODCD','DR') and (w.location_id=p_station
 or exists(select 1 from public.workforce_payment_allocations a where a.company_id=p_company and a.workforce_id=w.id and a.station_id=p_station and a.status in ('active','closed') and a.effective_from<=p_day and (a.effective_to is null or a.effective_to>=p_day))
 or exists(select 1 from public.field_executive_provider_mappings m where m.company_id=p_company and (m.workforce_id=w.id or coalesce(m.contractor_id,m.employee_id,m.field_executive_id)=w.source_profile_id or m.field_executive_id=w.id) and m.station_id=p_station and m.status in ('active','closed') and m.effective_from<=p_day and (m.effective_to is null or m.effective_to>=p_day)))) x),'[]'::jsonb),
 'vehicles',public.payment_vehicle_service_options(p_company,p_station,p_day));
$$;

create or replace function public.validate_adhoc_driver_request(p_company uuid,p_station_code text,p_details jsonb,p_request uuid default null)
returns jsonb language plpgsql set search_path='' as $$
declare r public.payment_adhoc_driver_rules; w public.workforce; v public.fleet_vehicles; station uuid; day date; person uuid; veh uuid; original jsonb; ctx jsonb; episode record; episode_count int; existing_request text;
begin
 select id into station from public.stations where company_id=p_company and station_code=p_station_code and is_active;
 if station is null then raise exception 'Select an active station.'; end if;
 select * into r from public.payment_adhoc_driver_rules where company_id=p_company and reason_key=p_details->>'reason_key' and is_active;
 if not found then raise exception 'Select an enabled Adhoc Driver sub-reason.'; end if;
 day:=nullif(p_details->>'work_date','')::date;
 if day is null then raise exception 'Select the deployment date.'; end if;
 select details->'adhoc_driver' into original from public.payment_requests where company_id=p_company and id=p_request;

 if r.reason_key='vehicle_service' then
  if day not between (now() at time zone 'Asia/Kolkata')::date-1 and (now() at time zone 'Asia/Kolkata')::date then
   raise exception 'Vehicle service requests are allowed for today or yesterday only (IST).';
  end if;
  veh:=nullif(p_details->>'vehicle_id','')::uuid;
  select * into v from public.fleet_vehicles where company_id=p_company and id=veh and station_code=p_station_code for share;
  if not found then raise exception 'Select a Fleet vehicle at this station.'; end if;
  select count(*) into episode_count from public.payment_vehicle_service_episodes(p_company,veh) e
   where e.started_at < ((day+1)::timestamp at time zone 'Asia/Kolkata')
   and coalesce(e.ended_at,'infinity'::timestamptz) > (day::timestamp at time zone 'Asia/Kolkata')
   and (nullif(p_details->>'service_episode_id','') is null or e.episode_id::text=p_details->>'service_episode_id');
  if episode_count<>1 then raise exception 'Select the recorded service / breakdown episode covering the deployment date.'; end if;
  select * into episode from public.payment_vehicle_service_episodes(p_company,veh) e
   where e.started_at < ((day+1)::timestamp at time zone 'Asia/Kolkata')
   and coalesce(e.ended_at,'infinity'::timestamptz) > (day::timestamp at time zone 'Asia/Kolkata')
   and (nullif(p_details->>'service_episode_id','') is null or e.episode_id::text=p_details->>'service_episode_id');
  existing_request:=public.payment_vehicle_service_existing_request(p_company,veh,episode.episode_id,episode.started_at,episode.ended_at,p_request);
  if existing_request is not null then raise exception 'Only one request per service / breakdown. Use existing request %.',existing_request; end if;
  return jsonb_build_object('reason_key',r.reason_key,'reason_label',r.label,'work_date',day,'vehicle_id',v.id,'vehicle_no',v.vehicle_no,
   'service_episode_id',episode.episode_id,'service_evidence',episode.evidence,'service_evidence_recorded_at',now());
 end if;
 if day<>(now() at time zone 'Asia/Kolkata')::date and (original is null or original->>'work_date'<>day::text) then raise exception 'Use today for a new request; the original date may be kept on correction.'; end if;
 person:=nullif(p_details->>'workforce_id','')::uuid;
 ctx:=public.adhoc_driver_request_context(p_company,station,day);
 if not exists(select 1 from jsonb_array_elements(ctx->'people') p where p->>'id'=person::text and p->>'designation_code'=any(r.designation_codes)) then raise exception 'Select an eligible station-mapped person for this reason and date.'; end if;
 select * into w from public.workforce where company_id=p_company and id=person;
 if exists(select 1 from public.payment_adhoc_driver_absences a where a.company_id=p_company and a.workforce_id=person and a.work_date=day and a.active and a.request_id is distinct from p_request) then raise exception 'A replacement request already marks this person absent for this day.'; end if;
 if exists(select 1 from public.attendance_daily a where a.company_id=p_company and a.punch_date=day and (a.workforce_id=w.id or a.employee_id=w.source_profile_id or a.contractor_id=w.source_profile_id or a.field_executive_id=w.id or a.enrolment_id=coalesce(nullif(w.biometric_id,''),w.dropx_id)) and (a.in_time is not null or a.out_time is not null or a.work_minutes>0 or a.punch_count>0))
 or exists(select 1 from public.workforce_payout_attendance_overrides a where a.company_id=p_company and a.workforce_id=w.id and a.work_date=day and a.work_day_units>0)
 or exists(select 1 from public.workforce_payout_attendance_values a where a.company_id=p_company and a.workforce_id=w.id and day between a.effective_from and a.effective_to and a.quantity>0)
 then raise exception 'Attendance/work is already recorded for this person and day. Correct it through attendance review before requesting a replacement.'; end if;
 if exists(select 1 from public.cps_shipment_daily s join public.field_executive_provider_mappings m on m.company_id=s.company_id and upper(btrim(m.provider_member_id))=upper(btrim(s.provider_employee_id)) join public.stations st on st.company_id=m.company_id and st.id=m.station_id and st.station_code=s.station_code join public.providers pr on pr.id=m.provider_id and pr.company_id=m.company_id
 where s.company_id=p_company and s.work_date=day and (coalesce(s.total_activity,0)>0 or coalesce(s.total_delivery,0)>0 or coalesce(s.c_return,0)>0)
 and (lower(pr.code)=lower(s.client) or lower(pr.name)=lower(s.client)) and m.effective_from<=day and (m.effective_to is null or m.effective_to>=day) and m.status in ('active','closed') and (m.workforce_id=w.id or m.field_executive_id=w.id or coalesce(m.contractor_id,m.employee_id,m.field_executive_id)=w.source_profile_id)) then raise exception 'Provider work is recorded for this person and day. Review it before marking the person absent.'; end if;
 if exists(select 1 from public.workforce_payout_payment_items i where i.company_id=p_company and i.workforce_id=w.id and day between i.period_start and i.period_end and i.status not in ('cancelled','failed'))
 or exists(select 1 from public.workforce_payout_effective_paid_allocations a where a.company_id=p_company and a.credited_workforce_id=w.id and day between a.period_start and a.period_end)
 or exists(select 1 from public.workforce_payroll_runs pr join public.workforce_payroll_items i on i.company_id=pr.company_id and i.payroll_run_id=pr.id where pr.company_id=p_company and i.workforce_id=w.id and pr.status in ('approved','paid') and i.status<>'excluded' and day between pr.period_start and pr.period_end)
 then raise exception 'This person has finalized or bank-issued payroll for the selected day. Finance must review it first.'; end if;
 return jsonb_build_object('reason_key',r.reason_key,'reason_label',r.label,'work_date',day,'workforce_id',w.id,'person_name',w.full_name,'dropx_id',w.dropx_id);
end;
$$;

create or replace function public.payment_adhoc_driver_guard()
returns trigger language plpgsql set search_path='' as $$
declare code text; d jsonb; prior jsonb; a public.payment_adhoc_driver_absences; target_active boolean; changed boolean; station uuid; location uuid;
begin
 if tg_op='DELETE' then
  if old.details ? 'adhoc_driver' then raise exception 'Cancel the replacement request to retain attendance and payroll history.'; end if;
  return old;
 end if;
 select h.code into code from public.payment_heads h where h.company_id=new.company_id and h.id=new.payment_head_id;
 d:=new.details->'adhoc_driver';
 if tg_op='UPDATE' then prior:=old.details->'adhoc_driver'; end if;
 if code<>'ADHOC_DRIVER' and d is null and prior is null then return new; end if;
 if prior is null and d is null then return new; end if; -- Backward-compatible rollout; new request actions require structured details.
 if code is distinct from 'ADHOC_DRIVER' or d is null then raise exception 'Adhoc Driver details cannot be removed or moved to another payment head.'; end if;
 perform public.lock_workforce_payment_allocation_company(new.company_id);
 changed:=tg_op='INSERT' or d is distinct from prior;
 if tg_op='UPDATE' and (new.company_id is distinct from old.company_id or new.location_id is distinct from old.location_id or new.location_code is distinct from old.location_code) then raise exception 'Replacement request station cannot be changed.'; end if;
 if changed or (d->>'reason_key'='vehicle_service' and tg_op='UPDATE' and old.status in ('draft','returned','rejected','cancelled') and new.status not in ('draft','returned','rejected','cancelled')) then
  if changed and tg_op='UPDATE' and old.status not in ('draft','returned','rejected') then raise exception 'Return the request for correction before changing its person, date or reason.'; end if;
  d:=public.validate_adhoc_driver_request(new.company_id,new.location_code,d,new.id);
  new.details:=jsonb_set(coalesce(new.details,'{}'),'{adhoc_driver}',d);
 end if;
 if d->>'reason_key'='vehicle_service' and d->>'service_episode_id' is not null then
  insert into public.payment_vehicle_service_claims(company_id,episode_id,request_id)
   values(new.company_id,(d->>'service_episode_id')::uuid,new.id) on conflict(company_id,episode_id) do nothing;
  if not exists(select 1 from public.payment_vehicle_service_claims where company_id=new.company_id
   and episode_id=(d->>'service_episode_id')::uuid and request_id=new.id) then
   raise exception 'Only one request per service / breakdown. Another request already claims this episode.';
  end if;
 end if;
 target_active:=new.status not in ('draft','rejected','cancelled');
 select * into a from public.payment_adhoc_driver_absences where request_id=new.id for update;
 if a.request_id is not null and a.active and (changed or not target_active) then
  -- Do not rewrite absence after that payroll was paid/finalized.
  if exists(select 1 from public.workforce_payout_payment_items i where i.company_id=a.company_id and i.workforce_id=a.workforce_id and a.work_date between i.period_start and i.period_end and i.status not in ('cancelled','failed'))
  or exists(select 1 from public.workforce_payout_effective_paid_allocations e where e.company_id=a.company_id and e.credited_workforce_id=a.workforce_id and a.work_date between e.period_start and e.period_end)
  or exists(select 1 from public.workforce_payroll_runs r join public.workforce_payroll_items i on i.company_id=r.company_id and i.payroll_run_id=r.id where r.company_id=a.company_id and i.workforce_id=a.workforce_id and r.status in ('approved','paid') and i.status<>'excluded' and a.work_date between r.period_start and r.period_end) then raise exception 'Finance must review finalized payroll before releasing this absence.'; end if;
  update public.payment_adhoc_driver_absences set active=false,updated_at=now() where request_id=new.id;
  perform public.workforce_bump_payout_period_dependency_revision(a.company_id,a.work_date);
  for location in select distinct station_id from public.workforce_payout_publications where company_id=a.company_id and workforce_id=a.workforce_id and a.work_date between period_start and period_end and station_id is not null loop
   perform public.enqueue_workforce_payout_dependency_refresh(a.company_id,a.workforce_id,location,a.work_date,a.work_date,new.updated_by);
  end loop;
 end if;
 if target_active and d->>'workforce_id' is not null and (changed or not coalesce(a.active,false)) then
  d:=public.validate_adhoc_driver_request(new.company_id,new.location_code,d,new.id);
  insert into public.payment_adhoc_driver_absences(request_id,company_id,workforce_id,station_id,work_date,request_no,active)
   values(new.id,new.company_id,(d->>'workforce_id')::uuid,new.location_id,(d->>'work_date')::date,new.request_no,true)
   on conflict(request_id) do update set workforce_id=excluded.workforce_id,station_id=excluded.station_id,work_date=excluded.work_date,request_no=excluded.request_no,active=true,updated_at=now();
  perform public.workforce_bump_payout_period_dependency_revision(new.company_id,(d->>'work_date')::date);
  perform public.enqueue_workforce_payout_dependency_refresh(new.company_id,(d->>'workforce_id')::uuid,new.location_id,(d->>'work_date')::date,(d->>'work_date')::date,new.updated_by);
  for location in select distinct station_id from public.workforce_payout_publications where company_id=new.company_id and workforce_id=(d->>'workforce_id')::uuid and (d->>'work_date')::date between period_start and period_end and station_id is not null and station_id<>new.location_id loop
   perform public.enqueue_workforce_payout_dependency_refresh(new.company_id,(d->>'workforce_id')::uuid,location,(d->>'work_date')::date,(d->>'work_date')::date,new.updated_by);
  end loop;
 end if;
 if changed or (tg_op='UPDATE' and old.status is distinct from new.status) then
  insert into public.payment_adhoc_driver_events(company_id,request_id,actor_id,event,before_data,after_data)
  values(new.company_id,new.id,coalesce(new.updated_by,new.requested_by),'request:'||new.status,prior,new.details->'adhoc_driver');
 end if;
 return new;
end;
$$;

revoke all on function public.payment_vehicle_service_episodes(uuid,uuid),public.payment_vehicle_service_existing_request(uuid,uuid,uuid,timestamptz,timestamptz,uuid),public.payment_vehicle_service_options(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.payment_vehicle_service_episodes(uuid,uuid),public.payment_vehicle_service_existing_request(uuid,uuid,uuid,timestamptz,timestamptz,uuid),public.payment_vehicle_service_options(uuid,uuid,date) to service_role;
notify pgrst,'reload schema';
commit;
