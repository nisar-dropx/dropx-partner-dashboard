-- Server validates access to every source station before invoking these service-only RPCs.
-- Keep dated ownership, counts, payment locks and recipient payment terms unchanged.
begin;
do $migration$
declare body text; anchor text;
begin
 body:=pg_get_functiondef('public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure);
 if position('-- Cross-location source review' in body)=0 then
  anchor:=$old$and (cps_shipment_daily.station_code=v_station_code or
    (current_setting('app.worked_id_performer',true)='on' and exists(select 1 from public.stations st
      where st.company_id=p_company and st.station_code=cps_shipment_daily.station_code
      and public.worked_id_station_family(p_company,p_station,st.id)))) for update$old$;
  if position(anchor in body)=0 then raise exception 'Worked ID source station guard changed';end if;
  body:=replace(body,anchor,'/* Cross-location source review: company/date above; API checks source location access. */ for update');
  body:=replace(body,'/* Cross-location source review:','-- Cross-location source review'||chr(10)||' /*');
 end if;
 if position('app.worked_id_other_present' in body)=0 then
  anchor:='or not public.worked_id_has_own_delivery(p_company,p_worker,p_date)';
  if position(anchor in body)=0 then raise exception 'Worked ID confirmation guard changed';end if;
  body:=replace(body,anchor,'or (coalesce(current_setting(''app.worked_id_other_present'',true),'''')<>''on'' and not public.worked_id_has_own_delivery(p_company,p_worker,p_date))');
 end if;
 execute body;
 body:=pg_get_functiondef('public.save_workforce_worked_id_batch(uuid,uuid,jsonb)'::regprocedure);
 if position('app.worked_id_other_present' in body)=0 then
  anchor:='if decision in (''worked'',''not_worked'',''reopened'',''confirmed_work'') then';
  if position(anchor in body)=0 then raise exception 'Worked ID batch dispatch changed';end if;
  body:=replace(body,anchor,$dispatch$
  perform set_config('app.worked_id_other_present',case when decision='other_present' then 'on' else '' end,true);
  if decision='other_present' then
   if jsonb_array_length(coalesce(e->'shares','[]'))<>0 then raise exception 'Other - Mark Present cannot allocate another ID.';end if;
   decision:='confirmed_work';note:='Other - Mark Present: '||btrim(note);
  end if;
  if decision in ('worked','not_worked','reopened','confirmed_work') then$dispatch$);
  body:=replace(body,'results:=results||jsonb_build_array(result);','perform set_config(''app.worked_id_other_present'','''',true); results:=results||jsonb_build_array(result);');
  execute body;
 end if;
end $migration$;
notify pgrst,'reload schema';
commit;
