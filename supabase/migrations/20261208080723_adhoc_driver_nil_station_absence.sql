begin;

-- NIL provider IDs are reporting links, not paid station assignments. Keep the
-- current vehicle-service context and request guard intact while narrowing this rule.
do $patch$
declare definition text; old_clause text; new_clause text;
begin
 definition:=pg_get_functiondef('public.adhoc_driver_request_context(uuid,uuid,date)'::regprocedure);
 old_clause:='and m.station_id=p_station and m.status in (''active'',''closed'')';
 new_clause:=old_clause||' and upper(btrim(coalesce(m.pay_type,''''))) not in ('''',''NIL'',''NILL'',''NONE'')';
 if position(new_clause in definition)=0 then
  if position(old_clause in definition)=0 then raise exception 'Unknown driver directory definition'; end if;
  execute replace(definition,old_clause,new_clause);
 end if;
 definition:=pg_get_functiondef('public.payment_adhoc_driver_guard()'::regprocedure);
 old_clause:='target_active:=new.status not in (''draft'',''rejected'',''cancelled'');';
 new_clause:='target_active:=new.status not in (''draft'',''rejected'',''cancelled'')
  and not exists(select 1 from public.payment_adhoc_driver_events e
   where e.company_id=new.company_id and e.request_id=new.id
   and e.event=''absence:wrong_station_revoked'' and e.before_data->''details''=d);';
 if position(new_clause in definition)=0 then
  if position(old_clause in definition)=0 then raise exception 'Unknown driver request guard definition'; end if;
  execute replace(definition,old_clause,new_clause);
 end if;
end;
$patch$;

-- Server-only repair of a confirmed ineligible-station absence. The original
-- request, beneficiary, bank payment and selected person remain in the audit.
-- Updating the request invokes the normal guard: payroll locks, attendance
-- restoration, dependency revisions and publication refresh still apply.
create or replace function public.revoke_wrong_station_driver_absence(
 p_company uuid,p_request uuid,p_actor uuid,p_reason text
) returns jsonb language plpgsql set search_path='' as $$
declare r public.payment_requests; a public.payment_adhoc_driver_absences;
 w public.workforce; attendance jsonb; location uuid; marker text;
begin
 if p_actor is null or length(btrim(coalesce(p_reason,'')))<10 then
  raise exception 'An actor and correction reason are required.';
 end if;
 perform public.lock_workforce_payment_allocation_company(p_company);
 select * into r from public.payment_requests where company_id=p_company and id=p_request for update;
 if not found then raise exception 'Request not found.'; end if;
 select * into a from public.payment_adhoc_driver_absences where company_id=p_company and request_id=p_request for update;
 if not found then raise exception 'No recorded absence for this request.'; end if;
 if not a.active then
  if exists(select 1 from public.payment_adhoc_driver_events e where e.company_id=p_company and e.request_id=p_request
   and e.event='absence:wrong_station_revoked' and e.before_data->'details'=r.details->'adhoc_driver') then
   return jsonb_build_object('request_no',r.request_no,'status','already_corrected');
  end if;
  raise exception 'The absence is not active.';
 end if;
 if r.details->'adhoc_driver'->>'workforce_id' is distinct from a.workforce_id::text
  or r.details->'adhoc_driver'->>'work_date' is distinct from a.work_date::text
  or r.location_id is distinct from a.station_id then raise exception 'Request and absence no longer match.'; end if;
 select * into w from public.workforce where company_id=p_company and id=a.workforce_id;
 -- Test location membership only, independently of today's active/designation
 -- state, so a later departure never authorizes revoking a legitimate absence.
 if w.location_id=a.station_id
  or exists(select 1 from public.workforce_payment_allocations x where x.company_id=p_company and x.workforce_id=w.id
   and x.station_id=a.station_id and x.status in ('active','closed') and x.effective_from<=a.work_date and (x.effective_to is null or x.effective_to>=a.work_date))
  or exists(select 1 from public.field_executive_provider_mappings m where m.company_id=p_company
   and (m.workforce_id=w.id or coalesce(m.contractor_id,m.employee_id,m.field_executive_id)=w.source_profile_id or m.field_executive_id=w.id)
   and m.station_id=a.station_id and m.status in ('active','closed') and m.effective_from<=a.work_date and (m.effective_to is null or m.effective_to>=a.work_date)
   and upper(btrim(coalesce(m.pay_type,''))) not in ('','NIL','NILL','NONE')) then
  raise exception 'This person has a valid station assignment; station confirmation is required.';
 end if;
 select to_jsonb(d) into attendance from public.attendance_daily d where d.company_id=p_company and d.id=a.attendance_id for update;
 insert into public.payment_adhoc_driver_events(company_id,request_id,actor_id,event,before_data,after_data)
 values(p_company,p_request,p_actor,'absence:wrong_station_revoked',
  jsonb_build_object('details',r.details->'adhoc_driver','absence',to_jsonb(a),'attendance',attendance),
  jsonb_build_object('reason',btrim(p_reason),'home_station_id',w.location_id,'absence_active',false));
 update public.payment_requests set updated_by=p_actor where id=p_request and company_id=p_company;
 if exists(select 1 from public.payment_adhoc_driver_absences where request_id=p_request and active) then
  raise exception 'The request guard did not release this absence.';
 end if;
 marker:='Absent · replacement '||a.request_no;
 -- Actual punches/status survive. Remove only the exact remark owned by this request.
 update public.attendance_daily set remark=a.attendance_before->>'remark',updated_at=now()
 where company_id=p_company and id=a.attendance_id and remark in (marker,marker||' · Punch conflict: review replacement request');
 for location in
  select a.station_id union select w.location_id union
  select m.station_id from public.field_executive_provider_mappings m where m.company_id=p_company
   and (m.workforce_id=w.id or coalesce(m.contractor_id,m.employee_id,m.field_executive_id)=w.source_profile_id or m.field_executive_id=w.id)
   and m.status in ('active','closed') and m.effective_from<=a.work_date and (m.effective_to is null or m.effective_to>=a.work_date)
 loop
  if location is not null then perform public.enqueue_workforce_payout_dependency_refresh(p_company,w.id,location,a.work_date,a.work_date,p_actor); end if;
 end loop;
 return jsonb_build_object('request_no',r.request_no,'status','corrected','work_date',a.work_date,'workforce_id',w.id);
end;
$$;
revoke all on function public.revoke_wrong_station_driver_absence(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.revoke_wrong_station_driver_absence(uuid,uuid,uuid,text) to service_role;
comment on function public.revoke_wrong_station_driver_absence(uuid,uuid,uuid,text) is
 'Service-only audited repair for confirmed wrong-station driver absences. Preserves replacement payment and finalized-payroll locks.';
commit;
