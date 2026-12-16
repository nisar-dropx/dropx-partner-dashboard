-- All allocation paths (including imports and split RPCs) write here.
-- Reopening deletes old shares and must remain possible after a later Nill Map.
create or replace function public.guard_worked_id_source_integrity()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  work_day date;
  recipient uuid;
begin
  perform public.lock_workforce_payment_allocation_company(new.company_id);
  select r.work_date,r.workforce_id into work_day,recipient
  from public.workforce_worked_id_reviews r join public.cps_shipment_daily d
    on d.company_id=r.company_id and d.work_date=r.work_date and d.id=new.source_shipment_id
  where r.id=new.review_id and r.company_id=new.company_id and r.decision='worked';
  if work_day is null or recipient is null or new.owner_workforce_id is null
     or recipient=new.owner_workforce_id or new.owner_worked is null then
    raise exception 'Check the worker, ID owner and dated report before allocating work.';
  end if;
  if exists(
    select 1 from public.cps_shipment_daily d join public.stations st
      on st.company_id=d.company_id and st.station_code=d.station_code
    join public.provider_member_nil_maps n on n.company_id=d.company_id and n.station_id=st.id
      and n.provider_id=st.provider_id and upper(btrim(n.provider_member_id))=upper(btrim(d.provider_employee_id))
      and work_day between n.effective_from and coalesce(n.effective_to,work_day)
    where d.company_id=new.company_id and d.id=new.source_shipment_id
  ) then
    raise exception 'Nill Map at the report station. Verify the dated mapping before allocating deliveries.';
  end if;
  if exists(
    select 1 from public.workforce_worked_id_shares sh join public.workforce_worked_id_reviews r
      on r.company_id=sh.company_id and r.id=sh.review_id
    where sh.company_id=new.company_id and sh.owner_workforce_id=new.owner_workforce_id
      and r.work_date=work_day and r.decision='worked' and sh.id is distinct from new.id
      and sh.owner_worked is distinct from new.owner_worked
  ) then
    raise exception 'Conflicting attendance answers for the same ID owner on this date.';
  end if;
  return new;
end $$;
revoke all on function public.guard_worked_id_source_integrity() from public,anon,authenticated;
drop trigger if exists worked_id_source_integrity on public.workforce_worked_id_shares;
create trigger worked_id_source_integrity before insert or update of company_id,review_id,source_shipment_id,owner_workforce_id,owner_worked,quantities
on public.workforce_worked_id_shares for each row execute function public.guard_worked_id_source_integrity();

-- One shared evidence check for the review queue and the fixed-pay calculation.
-- Group on the dated pay station, never on the device or imported report.
-- The caller supplies authorized pay stations. Do not expose remote station
-- names, punches, quantities or payment terms in the response.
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
 where m.company_id=p_company and m.station_id=any(p_stations) and m.status in ('active','closed')
 and m.effective_from<=p_to and (m.effective_to is null or m.effective_to>=p_from)
 union all
 select a.workforce_id,a.station_id,a.effective_from,a.effective_to,null,null
 from public.workforce_payment_allocations a join workers w on w.id=a.workforce_id
 where a.company_id=p_company and a.station_id=any(p_stations) and a.status in ('active','closed')
 and a.effective_from<=p_to and (a.effective_to is null or a.effective_to>=p_from)
), evidence as (
 select t.worker,t.station_id,a.punch_date as day,true as different_punch,false as different_report
 from public.attendance_punches a join identities i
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
), grouped as materialized (
 select worker, station_id, day,bool_or(different_punch) as other_punch,bool_or(different_report) as other_report
 from evidence group by worker, station_id, day
)
select coalesce(jsonb_agg(to_jsonb(g) || jsonb_build_object('pending',not exists(select 1 from public.workforce_worked_id_reviews r
   where r.company_id=p_company and r.workforce_id=g.worker and r.work_date=g.day
    and (r.decision in ('confirmed_work','not_worked') or (r.decision='worked' and r.attendance_confirmed)))
 and not exists(select 1 from public.workforce_worked_id_absent_days x
   where x.company_id=p_company and x.workforce_id=g.worker and x.work_date=g.day))), '[]'::jsonb)
from grouped g join workers w on g.worker=w.id
where g.day between coalesce(w.date_of_join,g.day) and coalesce(w.last_working_date,g.day)
 and public.worked_id_fixed_delivery_day(p_company,g.worker,g.station_id,g.day)

$$;
revoke all on function public.worked_id_station_checks(uuid,date,date,uuid[]) from public,anon,authenticated;
grant execute on function public.worked_id_station_checks(uuid,date,date,uuid[]) to service_role;

-- For an explicit absence decision only, accept the other station's real
-- biometric as the evidence under review. No new "present" authority.
do $migration$
declare body text; anchor text;
begin
 body:=pg_get_functiondef('public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure);
 anchor:=$a$a.source='biometric' and a.location_id=p_station and a.punch_date=p_date$a$;
 if position('cross_station_absence_check' in body)=0 then
   if position(anchor in body)=0 then raise exception 'Check the dated biometric requirement for Worked ID';end if;
   body:=replace(body,anchor,$a$a.source='biometric' and (a.location_id=p_station or
     (p_decision='not_worked' and a.location_id is not null and a.punch_time is not null
       and public.worked_id_fixed_delivery_day(p_company,p_worker,p_station,p_date))) /* cross_station_absence_check */ and a.punch_date=p_date$a$);
   execute body;
 end if;
end $migration$;

-- A single atomic decision per DA/date, irrespective of how many pay stations
-- the reviewer can see. Recheck under the existing payroll lock on save.
create or replace function public.save_worked_id_station_batch(p_company uuid,p_actor uuid,p_entries jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare flags jsonb; start_day date; end_day date; sites uuid[]; e jsonb;
begin
 perform public.lock_workforce_payment_allocation_company(p_company);
 if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) not between 1 and 31 then
   raise exception 'Select 1–31 dates.';end if;
 select min((value->>'date')::date),max((value->>'date')::date),array_agg(distinct (value->>'stationId')::uuid)
 into start_day,end_day,sites from jsonb_array_elements(p_entries);
 if end_day-start_day>30 or (select count(distinct (value->>'workerId')::uuid) from jsonb_array_elements(p_entries))<>1
   or (select count(distinct (value->>'date')::date) from jsonb_array_elements(p_entries))<>jsonb_array_length(p_entries)
 then raise exception 'Select one pay station per date for one associate.';end if;
 flags:=public.worked_id_station_checks(p_company,start_day,end_day,sites);
 for e in select value from jsonb_array_elements(p_entries) loop
   if not exists(select 1 from jsonb_array_elements(flags) f where f->>'worker'=e->>'workerId'
     and f->>'station_id'=e->>'stationId' and f->>'day'=e->>'date'
     and ((f->>'pending')::boolean or e->>'decision'='reopened'))
   then raise exception 'This station review changed. Refresh before saving.';end if;
   if e->>'decision' not in ('worked','other_present','confirmed_work','not_worked','reopened')
   then raise exception 'Choose a station review decision.';end if;
 end loop;
 return public.save_worked_delivery_review_batch(p_company,p_actor,p_entries);
end $$;
revoke all on function public.save_worked_id_station_batch(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.save_worked_id_station_batch(uuid,uuid,jsonb) to service_role;
