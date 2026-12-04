-- Extend the existing atomic preview/apply to the punch queue. No saved rows are rewritten.
-- The same transaction and validation are used by the Excel preview and apply.
create or replace function public.save_worked_id_import_batch(p_company uuid,p_actor uuid,p_entries jsonb,p_preview boolean default true)
returns jsonb language plpgsql security definer set search_path=public as $$
declare e jsonb; result jsonb; affected uuid[] := '{}'; added uuid[]; month_start date; row_no integer:=0;
begin
 if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) not between 1 and 200 then raise exception 'Select 1–200 day updates.';end if;
 month_start:=date_trunc('month',(p_entries->0->>'date')::date)::date;
 if exists(select 1 from jsonb_array_elements(p_entries) x where date_trunc('month',(x->>'date')::date)::date is distinct from month_start) then raise exception 'Select dates within one payout month.';end if;
 if exists(select 1 from jsonb_array_elements(p_entries) x group by x->>'workerId',x->>'date' having count(*)>1) then raise exception 'The same actual worker/date appears twice. Combine that day in the individual review.';end if;
 begin
  perform lock_workforce_payment_allocation_company(p_company);
  for e in select value from jsonb_array_elements(p_entries) loop
   row_no:=row_no+1;
   begin
    if e->>'workflow'='punch' then
     if e->>'decision' not in ('worked','not_worked','confirmed_work','reopened') then raise exception 'Choose a supported punch review decision.';end if;
     result:=save_workforce_worked_id_batch(p_company,p_actor,jsonb_build_array(e));
    elsif e->>'decision'='worked' then
     result:=assign_worked_id_performer(p_company,p_actor,(e->>'workerId')::uuid,(e->>'stationId')::uuid,(e->>'date')::date,(e->>'version')::integer,e->>'reason',e->'sources');
    elsif e->>'decision' in ('confirmed_work','not_worked','reopened') then
     result:=save_worked_delivery_review_batch(p_company,p_actor,jsonb_build_array(e));
    else raise exception 'Select confirm work, mark absent, actual worker or reopen.';end if;
   exception when others then raise exception 'Update % (%): %',row_no,e->>'date',sqlerrm;
   end;
   select coalesce(array_agg(value::uuid),'{}'::uuid[]) into added from jsonb_array_elements_text(coalesce(result->'affected_workforce_ids','[]'::jsonb));
   affected:=affected||added;
  end loop;
  if p_preview then raise exception using errcode='PWI01',message='Preview rollback';end if;
 exception when sqlstate 'PWI01' then null;
 end;
 select coalesce(array_agg(distinct x),'{}'::uuid[]) into affected from unnest(affected) x;
 return jsonb_build_object('affected_workforce_ids',to_jsonb(affected),'updated_days',jsonb_array_length(p_entries),'preview',p_preview);
end $$;
revoke all on function public.save_worked_id_import_batch(uuid,uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.save_worked_id_import_batch(uuid,uuid,jsonb,boolean) to service_role;
