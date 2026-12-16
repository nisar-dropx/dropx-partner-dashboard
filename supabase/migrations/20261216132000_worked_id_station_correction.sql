-- Device locations captured at the time of the event survive device transfers.
-- Use the registered punch location only when there is no better evidence.
-- One row per raw punch. Never rewrite punches or station identities.
create or replace view public.worked_id_biometric_events with (security_invoker=true) as
select p.id,p.company_id,p.account_id,p.employee_id,p.contractor_id,p.field_executive_id,
 p.punch_date,p.punch_time,p.source,
 coalesce(hist.site,d.location_id,serial.site,p.location_id) location_id
from public.attendance_punches p
left join public.biometric_devices d on d.company_id=p.company_id and d.id=p.device_id
left join lateral (
 select (array_agg(distinct b.location_id))[1] site from public.biometric_devices b
 where d.id is null and b.company_id=p.company_id and b.device_serial=p.device_serial
 and nullif(btrim(p.device_serial),'') is not null
 having count(distinct b.location_id)=1
) serial on true
left join lateral (
 select case when a.in_time=p.punch_time and a.manual_in_request_id is null then a.punch_in_location_id
             when a.out_time=p.punch_time and a.manual_out_request_id is null then a.punch_out_location_id end site
 from public.attendance_daily a
 where a.company_id=p.company_id and a.enrolment_id=p.enrolment_id and a.punch_date=p.punch_date
 and (a.in_time=p.punch_time or a.out_time=p.punch_time)
 and coalesce(p.account_id,p.field_executive_id,p.contractor_id,p.employee_id)
 in (a.workforce_id,a.field_executive_id,a.contractor_id,a.employee_id)
 order by a.id limit 1
) hist on true
where p.source='biometric';
revoke all on public.worked_id_biometric_events from public,anon,authenticated;
grant select on public.worked_id_biometric_events to service_role;

-- Keep the scope, status, pay eligibility and lock checks of each reader.
do $migration$
declare fn regprocedure; body text;
begin
 foreach fn in array array[
  'public.worked_id_read_snapshot(uuid,date,date,uuid[])'::regprocedure,
  'public.worked_id_outside_evidence(uuid,date,date,uuid[],text[],uuid[])'::regprocedure,
  'public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure,
  'public.worked_id_training_buddy(uuid,uuid,uuid,date,uuid)'::regprocedure
 ] loop
  body:=pg_get_functiondef(fn);
  if position('public.worked_id_biometric_events' in body)>0 then continue; end if;
  if position('public.attendance_punches' in body)=0 then raise exception 'Review the biometric source for %',fn;end if;
  execute replace(body,'public.attendance_punches','public.worked_id_biometric_events');
 end loop;
end $migration$;

create or replace function public.worked_id_station_checks(p_company uuid,p_from date,p_to date,p_stations uuid[])
returns jsonb language sql stable security invoker set search_path='' as $$
with workers as materialized (
 select w.id, w.source_profile_id, w.date_of_join, w.last_working_date
 from public.workforce w join public.designations d on d.id=w.designation_id and d.company_id=w.company_id
 where w.company_id=p_company and d.code in ('DA','DCD','ODCD','WM')
), identities as (
 select id,id as identity_id from workers
 union select id,source_profile_id from workers where source_profile_id is not null
), terms as materialized (
 select i.id as worker,m.station_id,m.effective_from,m.effective_to,
   upper(btrim(m.provider_member_id)) as member,upper(pr.code||' '||pr.name) as provider
 from public.field_executive_provider_mappings m join identities i
 on i.identity_id=coalesce(m.workforce_id,m.contractor_id,m.employee_id,m.field_executive_id)
 join public.providers pr on pr.company_id=m.company_id and pr.id=m.provider_id
 where m.company_id=p_company and m.status in ('active','closed')
 and m.effective_from<=p_to and (m.effective_to is null or m.effective_to>=p_from)
 union all
 select a.workforce_id,a.station_id,a.effective_from,a.effective_to,null,null
 from public.workforce_payment_allocations a join workers w on w.id=a.workforce_id
 where a.company_id=p_company and a.status in ('active','closed')
 and a.effective_from<=p_to and (a.effective_to is null or a.effective_to>=p_from)
), evidence as (
 select t.worker,t.station_id,a.punch_date as day,true as different_punch,false as different_report
 from public.worked_id_biometric_events a join identities i
 on i.identity_id=coalesce(a.account_id,a.field_executive_id,a.contractor_id,a.employee_id)
 join terms t on t.worker=i.id and a.punch_date between t.effective_from and coalesce(t.effective_to,p_to)
 where a.company_id=p_company and a.source='biometric' and a.punch_date between p_from and p_to
 and a.location_id is distinct from t.station_id
 union all
 select t.worker,t.station_id,s.work_date,false,true
 from public.cps_shipment_daily s join terms t on t.member=upper(btrim(s.provider_employee_id))
 and s.work_date between t.effective_from and coalesce(t.effective_to,p_to)
 and position(upper(btrim(s.client)) in t.provider)>0
 join public.stations st on st.company_id=s.company_id and st.id=t.station_id
 where s.company_id=p_company and s.work_date between p_from and p_to and nullif(btrim(s.client),'') is not null
 and s.station_code is distinct from st.station_code and s.total_delivery>0
), conflicts as materialized (
 select distinct e.worker,e.station_id,e.day,e.different_punch,e.different_report
 from evidence e
 where public.worked_id_fixed_delivery_day(p_company,e.worker,e.station_id,e.day)
), candidates as (
 select * from conflicts
 union all
 -- A second fixed plan must not silently accrue a second attendance day,
 -- even when its own station matches the physical device.
 select c.worker,t.station_id,c.day,false,false
 from conflicts c join terms t on t.worker=c.worker and t.station_id<>c.station_id
 and c.day between t.effective_from and coalesce(t.effective_to,p_to)
 where t.station_id=any(p_stations) and public.worked_id_fixed_delivery_day(p_company,t.worker,t.station_id,c.day)
), grouped as materialized (
 select worker, station_id, day,bool_or(different_punch) as other_punch,bool_or(different_report) as other_report
 from candidates where station_id=any(p_stations) group by worker, station_id, day
)
select coalesce(jsonb_agg(to_jsonb(g) || jsonb_build_object('pending',not exists(select 1 from public.workforce_worked_id_reviews r
   where r.company_id=p_company and r.workforce_id=g.worker and r.work_date=g.day
    and (r.decision in ('confirmed_work','not_worked') or (r.decision='worked' and r.attendance_confirmed)))
 and not exists(select 1 from public.workforce_worked_id_absent_days x
   where x.company_id=p_company and x.workforce_id=g.worker and x.work_date=g.day))), '[]'::jsonb)
from grouped g join workers w on g.worker=w.id
where g.day between coalesce(w.date_of_join,g.day) and coalesce(w.last_working_date,g.day)


$$;
revoke all on function public.worked_id_station_checks(uuid,date,date,uuid[]) from public,anon,authenticated;
grant execute on function public.worked_id_station_checks(uuid,date,date,uuid[]) to service_role;

-- Change the registered station AND the dated pay mapping in one transaction.
-- No amount, payment method, new worker or provider ID comes from the browser.
create or replace function public.correct_worked_id_station(
 p_company uuid,p_actor uuid,p_worker uuid,p_mapping uuid,p_version timestamptz,
 p_profile uuid,p_target uuid,p_date date,p_reason text,p_locations uuid[])
returns void language plpgsql security invoker set search_path='' as $$
declare m public.field_executive_provider_mappings; w public.workforce;
 today date:=(now() at time zone 'Asia/Kolkata')::date;
begin
 if p_date is null or p_date>today or p_date<date_trunc('month',today)::date
 or p_actor is null or p_target is null or p_profile is null or p_version is null
 or length(btrim(coalesce(p_reason,''))) not between 5 and 500 then
  raise exception 'Select a current-month date and explain the correction.';end if;
 perform public.lock_workforce_payment_allocation_company(p_company);
 select * into w from public.workforce where company_id=p_company and id=p_worker for update;
 select * into m from public.field_executive_provider_mappings
 where company_id=p_company and id=p_mapping and workforce_id=p_worker for update;
 if w.id is null or w.location_id is distinct from p_profile or m.id is null
 or m.updated_at is distinct from p_version or m.status is distinct from 'active' or m.effective_to is not null
 or p_date<m.effective_from or p_target=m.station_id or w.last_working_date is not null
 or not (array[m.station_id,p_profile,p_target] <@ coalesce(p_locations,'{}'::uuid[]))
 or not exists(select 1 from public.stations s where s.company_id=p_company and s.id=p_target and s.is_active
 and not coalesce(s.hide_from_location_list,false) and s.provider_id=m.provider_id)
 or not public.worked_id_fixed_delivery_day(p_company,p_worker,m.station_id,p_date)
 then raise exception 'Profile, station or active fixed pay changed. Refresh the review.';end if;
 if not exists(select 1 from jsonb_array_elements(public.worked_id_station_checks(p_company,p_date,today,array[m.station_id])) v
 where v->>'worker'=p_worker::text and v->>'pending'='true')
 then raise exception 'No pending station mismatch in this period. Refresh the review.';end if;
 if exists(select 1 from public.provider_member_nil_maps n where n.company_id=p_company and n.station_id in (p_target,m.station_id)
 and n.provider_id=m.provider_id and upper(btrim(n.provider_member_id))=upper(btrim(m.provider_member_id))
 and coalesce(n.effective_to,'infinity'::date)>=p_date)
 or exists(select 1 from public.workforce_payment_allocations a where a.company_id=p_company and a.workforce_id=p_worker
 and a.status in ('active','closed') and coalesce(a.effective_to,'infinity'::date)>=p_date)
 or exists(select 1 from public.field_executive_provider_mappings x where x.company_id=p_company and x.id<>m.id
 and x.status in ('active','closed') and coalesce(x.effective_to,'infinity'::date)>=p_date
 and (coalesce(x.workforce_id,x.contractor_id,x.employee_id,x.field_executive_id) in (w.id,w.source_profile_id)
 or (x.provider_id=m.provider_id and upper(btrim(x.provider_member_id))=upper(btrim(m.provider_member_id)))))
 then raise exception 'Overlapping payment or Nill Map. Resolve it in ID Mapping before moving stations.';end if;
 if exists(select 1 from public.daily_id_usage_locks(p_company,p_date,'9999-12-31') l where l.workforce_id=p_worker)
 or exists(select 1 from public.worked_id_mapping_locks(p_company,array[p_worker],p_date,'9999-12-31'))
 or exists(select 1 from public.workforce_payout_attendance_overrides a where a.company_id=p_company and a.workforce_id=p_worker and a.work_date>=p_date)
 or exists(select 1 from public.workforce_reviewed_attendance_values a where a.company_id=p_company and a.workforce_id=p_worker and a.effective_to>=p_date)
 or exists(select 1 from public.workforce_worked_id_reviews r where r.company_id=p_company and r.work_date>=p_date
 and (r.workforce_id=p_worker or exists(select 1 from public.workforce_worked_id_shares sh where sh.review_id=r.id and sh.owner_workforce_id=p_worker)))
 or exists(select 1 from public.workforce_buddy_training_requests r where r.company_id=p_company and (r.workforce_id=p_worker or r.buddy_workforce_id=p_worker) and r.work_date>=p_date and r.status<>'cancelled')
 then raise exception 'Payment lock or saved attendance found. Review the affected period in Workforce Payouts.';end if;
 perform public.workforce_replace_joining_mapping(p_company,p_actor,p_worker,m.id,w.dropx_id,
  (to_jsonb(m)-'id')||jsonb_build_object('station_id',p_target,'effective_from',p_date,'reason',btrim(p_reason)),
  p_locations,null);
 if not exists(select 1 from public.workforce where company_id=p_company and id=p_worker and location_id=p_target)
 then raise exception 'Workforce station was not updated. No changes saved.';end if;
 perform public.refresh_worked_id_month(p_company,p_worker,p_date,p_actor);
end $$;
revoke all on function public.correct_worked_id_station(uuid,uuid,uuid,uuid,timestamptz,uuid,uuid,date,text,uuid[]) from public,anon,authenticated;
grant execute on function public.correct_worked_id_station(uuid,uuid,uuid,uuid,timestamptz,uuid,uuid,date,text,uuid[]) to service_role;
notify pgrst,'reload schema';
