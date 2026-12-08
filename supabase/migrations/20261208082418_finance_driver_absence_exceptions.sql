begin;
create or replace function public.driver_absence_exception_snapshot(p_company uuid,p_request uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare r public.payment_requests; a public.payment_adhoc_driver_absences; w public.workforce;
 data jsonb; maps jsonb; allocations jsonb; punches jsonb; production jsonb; review jsonb; fingerprint text;
begin
 select * into r from public.payment_requests where company_id=p_company and id=p_request;
 if not found then return null; end if;
 select * into a from public.payment_adhoc_driver_absences where company_id=p_company and request_id=p_request;
 if not found then return null; end if;
 select * into w from public.workforce where company_id=p_company and id=a.workforce_id;
 select coalesce(jsonb_agg(jsonb_build_object('station_id',m.station_id,'station',s.station_code,'pay_type',m.pay_type,'status',m.status,'from',m.effective_from,'to',m.effective_to,'provider_id',m.provider_id,'member_id',m.provider_member_id) order by m.station_id,m.provider_member_id,m.effective_from),'[]') into maps
 from public.field_executive_provider_mappings m left join public.stations s on s.company_id=p_company and s.id=m.station_id
 where m.company_id=p_company and (m.workforce_id=w.id or m.field_executive_id=w.id or coalesce(m.contractor_id,m.employee_id,m.field_executive_id)=w.source_profile_id)
 and m.effective_from<=a.work_date and (m.effective_to is null or m.effective_to>=a.work_date);
 select coalesce(jsonb_agg(jsonb_build_object('station_id',x.station_id,'status',x.status,'from',x.effective_from,'to',x.effective_to) order by x.station_id,x.effective_from),'[]') into allocations
 from public.workforce_payment_allocations x where x.company_id=p_company and x.workforce_id=w.id and x.effective_from<=a.work_date and (x.effective_to is null or x.effective_to>=a.work_date);
 select coalesce(jsonb_agg(jsonb_build_object('station',d.station_code,'status',d.status,'in',d.in_time,'out',d.out_time,'punches',d.punch_count,'minutes',d.work_minutes) order by d.id),'[]') into punches
 from public.attendance_daily d where d.company_id=p_company and d.punch_date=a.work_date
 and (d.workforce_id=w.id or d.employee_id=w.source_profile_id or d.contractor_id=w.source_profile_id or d.field_executive_id=w.id or d.enrolment_id=coalesce(nullif(w.biometric_id,''),w.dropx_id));
 select coalesce(jsonb_agg(jsonb_build_object('station',s.station_code,'provider_id',s.provider_employee_id,'activity',s.total_activity,'deliveries',s.total_delivery) order by s.station_code,s.provider_employee_id,s.client),'[]') into production
 from public.cps_shipment_daily s where s.company_id=p_company and s.work_date=a.work_date
 and (coalesce(s.total_activity,0)>0 or coalesce(s.total_delivery,0)>0 or coalesce(s.c_return,0)>0)
 and exists(select 1 from jsonb_array_elements(maps) m join public.providers pr on pr.id=(m->>'provider_id')::uuid and pr.company_id=p_company
 where upper(btrim(m->>'member_id'))=upper(btrim(s.provider_employee_id)) and m->>'station'=s.station_code
 and (lower(pr.code)=lower(s.client) or lower(pr.name)=lower(s.client)));
 data:=jsonb_build_object('id',r.id,'request_no',r.request_no,'station_id',a.station_id,'station',r.location_code,
 'work_date',a.work_date,'worker_id',w.id,'name',w.full_name,'dropx_id',w.dropx_id,'home_station_id',w.location_id,
 'home_station',(select s.station_code from public.stations s where s.company_id=p_company and s.id=w.location_id),
 'remarks',r.remarks,'replacement_amount',coalesce(r.amount,r.amount_requested),'bank_status',r.bank_status,'request_status',r.status,
 'active',a.active,'details',r.details->'adhoc_driver','mappings',maps,'allocations',allocations,'attendance',punches,'production',production,
 'attendance_units',(select max(x.work_day_units) from public.workforce_payout_attendance_overrides x where x.company_id=p_company and x.workforce_id=w.id and x.work_date=a.work_date),
 'station_eligible',w.location_id=a.station_id or exists(select 1 from jsonb_array_elements(allocations) x where x->>'station_id'=a.station_id::text and x->>'status' in ('active','closed'))
 or exists(select 1 from jsonb_array_elements(maps) m where m->>'station_id'=a.station_id::text and m->>'status' in ('active','closed') and upper(btrim(coalesce(m->>'pay_type',''))) not in ('','NIL','NILL','NONE')));
 fingerprint:=md5(data::text);
 select jsonb_build_object('id',e.id,'fingerprint',e.after_data->>'fingerprint','decision',e.after_data->>'decision','reason',e.after_data->>'reason','confirmed_by',e.after_data->>'confirmed_by','at',e.created_at,'actor_id',e.actor_id)
 into review from public.payment_adhoc_driver_events e where e.company_id=p_company and e.request_id=p_request
 and e.event='absence:finance_review' order by e.id desc limit 1;
 return data||jsonb_build_object('evidence_fingerprint',fingerprint,'fingerprint',md5(fingerprint||coalesce(review->>'id','')),'review',case when review->>'fingerprint'=fingerprint then review else null end,
 'history',(select coalesce(jsonb_agg(x.entry order by x.id desc),'[]') from (select e.id,jsonb_build_object('event',e.event,'reason',e.after_data->>'reason','decision',e.after_data->>'decision','confirmed_by',e.after_data->>'confirmed_by','at',e.created_at,'actor_id',e.actor_id) entry from public.payment_adhoc_driver_events e where e.company_id=p_company and e.request_id=p_request and e.event in ('absence:finance_review','absence:wrong_station_revoked','absence:finance_revoked') order by e.id desc limit 20) x),
 'affected_station_ids',(select coalesce(jsonb_agg(x.station_id),'[]') from (select a.station_id union select w.location_id union select (m->>'station_id')::uuid from jsonb_array_elements(maps) m union select p.station_id from public.workforce_payout_publications p where p.company_id=p_company and p.workforce_id=w.id and a.work_date between p.period_start and p.period_end) x where x.station_id is not null),
 'pay_locked',exists(select 1 from public.workforce_payout_payment_items i where i.company_id=p_company and i.workforce_id=w.id and a.work_date between i.period_start and i.period_end and i.status not in ('cancelled','failed'))
 or exists(select 1 from public.workforce_payout_effective_paid_allocations p where p.company_id=p_company and p.credited_workforce_id=w.id and a.work_date between p.period_start and p.period_end)
 or exists(select 1 from public.workforce_payroll_runs pr join public.workforce_payroll_items i on i.company_id=pr.company_id and i.payroll_run_id=pr.id where pr.company_id=p_company and i.workforce_id=w.id and pr.status in ('approved','paid') and i.status<>'excluded' and a.work_date between pr.period_start and pr.period_end));
end;
$$;

create or replace function public.list_driver_absence_exceptions(p_company uuid,p_stations uuid[],p_offset integer default 0)
returns setof jsonb language sql stable set search_path='' as $$
 select public.driver_absence_exception_snapshot(p_company,a.request_id) from public.payment_adhoc_driver_absences a
 where a.company_id=p_company and (p_stations is null or a.station_id=any(p_stations))
 and (a.active or exists(select 1 from public.payment_adhoc_driver_events e where e.company_id=p_company and e.request_id=a.request_id and e.event in ('absence:wrong_station_revoked','absence:finance_revoked')))
 order by a.work_date desc,a.request_id limit 500 offset greatest(p_offset,0);
$$;

do $patch$
declare definition text; old_clause text; new_clause text;
begin
 definition:=pg_get_functiondef('public.payment_adhoc_driver_guard()'::regprocedure);
 old_clause:='e.event=''absence:wrong_station_revoked'' and e.before_data->''details''=d';
 new_clause:='e.event in (''absence:wrong_station_revoked'',''absence:finance_revoked'') and e.before_data->''details''=d';
 if position(new_clause in definition)=0 then
  if position(old_clause in definition)=0 then raise exception 'Unknown driver request guard'; end if;
  execute replace(definition,old_clause,new_clause);
 end if;
end;
$patch$;

create or replace function public.review_driver_absence_exception(p_company uuid,p_request uuid,p_actor uuid,p_fingerprint text,p_decision text,p_reason text,p_confirmed_by text,p_apply boolean default false)
returns jsonb language plpgsql set search_path='' as $$
declare before_state jsonb; after_state jsonb; a public.payment_adhoc_driver_absences; marker text; location uuid;
begin
 if p_actor is null or p_decision not in ('awaiting','retain','revoke','reopen') or p_decision is null
 or length(btrim(coalesce(p_reason,''))) not between 10 and 1000 then raise exception 'Choose a decision and enter a reason of 10–1000 characters.'; end if;
 if p_decision in ('retain','revoke') and length(btrim(coalesce(p_confirmed_by,''))) not between 3 and 200 then raise exception 'Record who verified the person and attendance with the station.'; end if;
 perform public.lock_workforce_payment_allocation_company(p_company);
 perform 1 from public.payment_requests where company_id=p_company and id=p_request for update;
 select * into a from public.payment_adhoc_driver_absences where company_id=p_company and request_id=p_request for update;
 if not found then raise exception 'Absence not found.'; end if;
 before_state:=public.driver_absence_exception_snapshot(p_company,p_request);
 if p_fingerprint is distinct from before_state->>'fingerprint' then raise exception 'Evidence changed. Refresh and review this request again.'; end if;
 if not a.active then raise exception 'The incorrect absence has already been removed.'; end if;
 if p_decision='revoke' and (before_state->>'pay_locked')::boolean then raise exception 'Payroll is finalized or payment has started. Finance must resolve the payment lock first.'; end if;
 if not p_apply then return jsonb_build_object('request_no',a.request_no,'decision',p_decision,'pay_effect',case when p_decision='revoke' then 'Remove this absence and refresh unpaid payout. Other deductions remain.' else 'No change to pay or attendance.' end); end if;
 if p_decision='revoke' then
  insert into public.payment_adhoc_driver_events(company_id,request_id,actor_id,event,before_data,after_data)
  values(p_company,p_request,p_actor,'absence:finance_revoked',jsonb_build_object('details',before_state->'details','evidence',before_state,'absence',to_jsonb(a),
   'attendance',(select to_jsonb(d) from public.attendance_daily d where d.company_id=p_company and d.id=a.attendance_id)),
   jsonb_build_object('reason',btrim(p_reason),'confirmed_by',btrim(p_confirmed_by)));
  update public.payment_requests set updated_by=p_actor where company_id=p_company and id=p_request;
  if exists(select 1 from public.payment_adhoc_driver_absences where request_id=p_request and active) then raise exception 'Absence release failed.'; end if;
  marker:='Absent · replacement '||a.request_no;
  update public.attendance_daily set remark=a.attendance_before->>'remark',updated_at=now() where company_id=p_company and id=a.attendance_id
   and remark in (marker,marker||' · Punch conflict: review replacement request');
  for location in select value::uuid from jsonb_array_elements_text(before_state->'affected_station_ids') loop
   perform public.enqueue_workforce_payout_dependency_refresh(p_company,a.workforce_id,location,a.work_date,a.work_date,p_actor);
  end loop;
 end if;
 after_state:=public.driver_absence_exception_snapshot(p_company,p_request);
 insert into public.payment_adhoc_driver_events(company_id,request_id,actor_id,event,before_data,after_data)
 values(p_company,p_request,p_actor,'absence:finance_review',before_state,
 jsonb_build_object('fingerprint',after_state->>'evidence_fingerprint','decision',p_decision,'reason',btrim(p_reason),'confirmed_by',nullif(btrim(p_confirmed_by),'')));
 return jsonb_build_object('request_no',a.request_no,'decision',p_decision,'saved',true);
end;
$$;
revoke all on function public.driver_absence_exception_snapshot(uuid,uuid),public.list_driver_absence_exceptions(uuid,uuid[],integer),public.review_driver_absence_exception(uuid,uuid,uuid,text,text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.driver_absence_exception_snapshot(uuid,uuid),public.list_driver_absence_exceptions(uuid,uuid[],integer),public.review_driver_absence_exception(uuid,uuid,uuid,text,text,text,text,boolean) to service_role;
create index if not exists payment_driver_events_request_review on public.payment_adhoc_driver_events(company_id,request_id,id desc);
commit;
