-- One ledger for both directions of ID review. Transfers use dated payment
-- mappings; current workforce.location_id is never evidence of a past station.
create or replace function public.worked_id_station_family(p_company uuid,p_left uuid,p_right uuid) returns boolean
language sql stable set search_path='' as $$
 select exists(select 1 from public.stations a join public.stations b on b.company_id=a.company_id
 left join public.location_models am on am.id=a.location_model_id
 left join public.location_models bm on bm.id=b.location_model_id
 where a.company_id=p_company and a.id=p_left and b.id=p_right and
 (a.id=b.id or (a.provider_id is not distinct from b.provider_id and
 (case when am.code='XPT' then coalesce(a.parent_station_id,a.id) else a.id end)=
 (case when bm.code='XPT' then coalesce(b.parent_station_id,b.id) else b.id end))));
$$;
revoke all on function public.worked_id_station_family(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.worked_id_station_family(uuid,uuid,uuid) to service_role;

do $migration$
declare body text; anchor text; tail text; pos integer;
begin
 body:=pg_get_functiondef('public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure);
 if position('app.worked_id_performer' in body)=0 then
  anchor:='and cps_shipment_daily.station_code=v_station_code for update';
  if position(anchor in body)=0 then raise exception 'Source station guard changed';end if;
  body:=replace(body,anchor,$a$and (cps_shipment_daily.station_code=v_station_code or
    (current_setting('app.worked_id_performer',true)='on' and exists(select 1 from public.stations st
      where st.company_id=p_company and st.station_code=cps_shipment_daily.station_code
      and public.worked_id_station_family(p_company,p_station,st.id)))) for update$a$);
  -- Resolve a unique dated owner across stations when the report is at Y but
  -- the ID mapping is at X. The source report itself must still be at the
  -- review station (or an explicitly selected parent/XPT performer transfer).
  body:=replace(body,'pm.station_id=p_station and upper(btrim(pm.provider_member_id))=upper(btrim(s.provider_employee_id))',
   'upper(btrim(pm.provider_member_id))=upper(btrim(s.provider_employee_id))');
  execute body;
 end if;
 -- Allocated work belongs at the recipient's dated payment station, not the
 -- source report station. Original source rows remain untouched.
 body:=pg_get_viewdef('public.workforce_payout_shipment_facts'::regclass,true);
 if position('recipient_station' in body)=0 then
  pos:=position('UNION ALL' in body);
  if pos=0 then raise exception 'Shipment projection changed';end if;
  tail:=substring(body from pos);
  if position('s.station_code' in tail)=0 then raise exception 'Recipient station projection changed';end if;
  tail:=replace(tail,'s.station_code','(select recipient_station.station_code from public.stations recipient_station where recipient_station.id=r.station_id and recipient_station.company_id=r.company_id)');
  execute 'create or replace view public.workforce_payout_shipment_facts with(security_invoker=true) as '||substring(body from 1 for pos-1)||tail;
 end if;
end $migration$;

create or replace function public.assign_worked_id_performer(p_company uuid,p_actor uuid,p_worker uuid,p_station uuid,p_date date,
 p_version integer,p_reason text,p_sources jsonb) returns jsonb language plpgsql set search_path='' as $$
declare r public.workforce_worked_id_reviews; s public.cps_shipment_daily; item jsonb; counts jsonb; qty jsonb;
 shares jsonb:='[]'; prior text; prior_daily text; result jsonb; used numeric; key text; owner_ids uuid[]; source_station uuid; old_snapshot jsonb;
begin
 perform public.lock_workforce_payment_allocation_company(p_company);
 if p_company is null or p_actor is null or p_worker is null or p_station is null or p_date is null
 or p_reason is null or length(btrim(p_reason)) not between 3 and 1800
 or jsonb_typeof(p_sources) is distinct from 'array' or jsonb_array_length(p_sources) not between 1 and 10
 or (select count(distinct value->>'id') from jsonb_array_elements(p_sources))<>jsonb_array_length(p_sources)
 then raise exception 'Choose source IDs, the actual worker and a short verification reason.';end if;
 if not public.worked_id_fixed_delivery_day(p_company,p_worker,p_station,p_date) then raise exception 'The actual worker needs their own fixed payment terms at this station on the work date.';end if;
 if exists(select 1 from public.workforce_payout_attendance_values a where a.company_id=p_company and a.workforce_id=p_worker and p_date between a.effective_from and a.effective_to)
 or exists(select 1 from public.workforce_payout_attendance_overrides a where a.company_id=p_company and a.workforce_id=p_worker and a.work_date=p_date)
 then raise exception 'Imported attendance already covers this day. Reconcile that input before confirming attendance here.';end if;
 select * into r from public.workforce_worked_id_reviews where company_id=p_company and workforce_id=p_worker and work_date=p_date for update;
 if coalesce(r.version,0) is distinct from p_version then raise exception 'Another reviewer changed this day. Reload before saving.';end if;
 if exists(select 1 from public.workforce_buddy_training_requests t where t.company_id=p_company and t.workforce_id=p_worker and t.work_date=p_date and t.status in('pending','approved')) then raise exception 'Resolve the training request before assigning delivery work.';end if;
 if r.decision='not_worked' then raise exception 'This person is marked absent. Reopen their day before confirming work.';end if;
 -- Keep other IDs already allocated to this recipient. Never replace them silently.
 select coalesce(jsonb_agg(jsonb_build_object('source_shipment_id',sh.source_shipment_id,'owner_worked',sh.owner_worked,'quantities',sh.quantities,'source_counts',sh.source_counts)),'[]') into shares
 from public.workforce_worked_id_shares sh where sh.review_id=r.id and r.decision='worked';
 for item in select value from jsonb_array_elements(p_sources) loop
  select * into s from public.cps_shipment_daily where id=(item->>'id')::uuid and company_id=p_company and work_date=p_date for update;
  select id into source_station from public.stations where company_id=p_company and station_code=s.station_code;
  if s.id is null or not public.worked_id_station_family(p_company,p_station,source_station) then raise exception 'The ID must belong to the same station or its linked parent/XPT on this date.';end if;
  counts:=public.worked_id_counts(to_jsonb(s));
  if jsonb_typeof(item->'ownerWorked') is distinct from 'boolean' then raise exception 'Confirm whether the mapped associate also worked that day.';end if;
  if item->'counts' is distinct from counts then raise exception 'Delivery evidence changed. Reload before allocating.';end if;
  select array_agg(distinct w.id) into owner_ids from public.field_executive_provider_mappings m
  join public.workforce w on w.company_id=m.company_id and coalesce(m.workforce_id,m.contractor_id,m.employee_id,m.field_executive_id) in(w.id,w.source_profile_id)
  join public.providers pr on pr.id=m.provider_id and pr.company_id=m.company_id
  where m.company_id=p_company and upper(btrim(m.provider_member_id))=upper(btrim(s.provider_employee_id))
  and m.status in('active','closed') and p_date between m.effective_from and coalesce(m.effective_to,p_date)
  and upper(pr.code||' '||pr.name) like '%'||upper(s.client)||'%';
  if coalesce(cardinality(owner_ids),0)<>1 or owner_ids[1]=p_worker then raise exception 'Confirm the mapped person directly, or choose one different actual worker.';end if;
  if not exists(select 1 from public.stations st where st.company_id=p_company and public.worked_id_fixed_delivery_day(p_company,owner_ids[1],st.id,p_date)) then raise exception 'The mapped ID owner does not have fixed payment terms on this date.';end if;
  -- Conflicting evidence must not silently mark another employee absent.
  if not (item->>'ownerWorked')::boolean and exists(select 1 from public.attendance_punches a join public.workforce w on w.id=owner_ids[1] and w.company_id=a.company_id
   where a.company_id=p_company and a.punch_date=p_date and a.source='biometric'
   and coalesce(a.account_id,a.field_executive_id,a.contractor_id,a.employee_id) in(w.id,w.source_profile_id))
   and not exists(select 1 from public.workforce_worked_id_reviews x where x.company_id=p_company and x.workforce_id=owner_ids[1] and x.work_date=p_date and x.decision='not_worked')
  then raise exception 'The mapped owner has a punch. Review their attendance or use a shared-day allocation first.';end if;
  qty:='{}';
  for key in select jsonb_object_keys(counts) loop
   select coalesce(sum((sh.quantities->>key)::numeric),0) into used from public.workforce_worked_id_shares sh
    join public.workforce_worked_id_reviews rr on rr.id=sh.review_id and rr.decision='worked' where sh.source_shipment_id=s.id;
   qty:=qty||jsonb_build_object(key,(counts->>key)::numeric-used);
  end loop;
  if (qty->>'total_delivery')::numeric<=0 then raise exception 'This ID/day is already fully allocated. Refresh to see the saved worker.';end if;
  if exists(select 1 from jsonb_array_elements(shares) sh where sh->>'source_shipment_id'=s.id::text) then raise exception 'This recipient already has this ID. Open their saved review to amend the allocation.';end if;
  shares:=shares||jsonb_build_array(jsonb_build_object('source_shipment_id',s.id,'owner_worked',(item->>'ownerWorked')::boolean,'source_counts',counts,'quantities',qty));
 end loop;
 prior:=current_setting('app.worked_id_performer',true);prior_daily:=current_setting('app.daily_id_usage',true);
 perform set_config('app.worked_id_performer','on',true);perform set_config('app.daily_id_usage','on',true);
 result:=public.save_workforce_worked_id_batch(p_company,p_actor,jsonb_build_array(jsonb_build_object('workerId',p_worker,'stationId',p_station,'date',p_date,'version',p_version,'decision','worked','reason',p_reason,'shares',shares)));
 select to_jsonb(x) into old_snapshot from public.workforce_worked_id_reviews x where company_id=p_company and workforce_id=p_worker and work_date=p_date;
 update public.workforce_worked_id_reviews set attendance_confirmed=true where company_id=p_company and workforce_id=p_worker and work_date=p_date returning * into r;
 insert into public.workforce_worked_id_events(company_id,review_id,actor_id,before_state,after_state) values(p_company,r.id,p_actor,old_snapshot,to_jsonb(r)||jsonb_build_object('attendance_confirmation',true));
 perform public.refresh_worked_id_month(p_company,p_worker,p_date,p_actor);
 perform set_config('app.worked_id_performer',coalesce(prior,''),true);perform set_config('app.daily_id_usage',coalesce(prior_daily,''),true);
 return result;
end $$;
revoke all on function public.assign_worked_id_performer(uuid,uuid,uuid,uuid,date,integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.assign_worked_id_performer(uuid,uuid,uuid,uuid,date,integer,text,jsonb) to service_role;
create or replace function public.worked_id_fixed_candidates(p_company uuid,p_stations uuid[],p_date date)
 returns table(workforce_id uuid,station_id uuid) language sql stable set search_path='' as $$
 select w.id,s.id from public.workforce w cross join public.stations s
 where w.company_id=p_company and s.company_id=p_company and s.id=any(p_stations)
 and w.deleted_at is null and p_date>=coalesce(w.date_of_join,p_date) and p_date<=coalesce(w.last_working_date,p_date)
 and public.worked_id_fixed_delivery_day(p_company,w.id,s.id,p_date);
$$;
revoke all on function public.worked_id_fixed_candidates(uuid,uuid[],date) from public,anon,authenticated;
grant execute on function public.worked_id_fixed_candidates(uuid,uuid[],date) to service_role;
notify pgrst,'reload schema';
