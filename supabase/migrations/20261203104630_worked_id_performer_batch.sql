-- One transaction for multi-date actual-worker confirmation. Existing dated
-- allocation, attendance, owner and payroll-lock validation remains authoritative.
create or replace function public.assign_worked_id_performer_batch(p_company uuid,p_actor uuid,p_entries jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare e jsonb; result jsonb; affected uuid[] := '{}'; added uuid[]; month_start date;
begin
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) not between 1 and 31 then
    raise exception 'Select 1–31 dates.';
  end if;
  month_start:=date_trunc('month',(p_entries->0->>'date')::date)::date;
  if exists(select 1 from jsonb_array_elements(p_entries) x where date_trunc('month',(x->>'date')::date)::date is distinct from month_start) then
    raise exception 'Select work dates within one payout month.';
  end if;
  if exists(select 1 from jsonb_array_elements(p_entries) x group by x->>'workerId',x->>'date' having count(*)>1) then
    raise exception 'An associate can be updated only once per date.';
  end if;
  perform lock_workforce_payment_allocation_company(p_company);
  for e in select value from jsonb_array_elements(p_entries) order by value->>'date',value->>'workerId' loop
    if e->>'decision'='confirmed_work' then
      result:=save_worked_delivery_review_batch(p_company,p_actor,jsonb_build_array(e));
    elsif e->>'decision'='worked' then
      result:=assign_worked_id_performer(p_company,p_actor,(e->>'workerId')::uuid,(e->>'stationId')::uuid,
        (e->>'date')::date,(e->>'version')::integer,e->>'reason',e->'sources');
    else raise exception 'Choose confirmed work or an actual worker for every selected date.';
    end if;
    select coalesce(array_agg(value::uuid),'{}'::uuid[]) into added from jsonb_array_elements_text(coalesce(result->'affected_workforce_ids','[]'::jsonb));
    affected:=affected||added;
  end loop;
  select coalesce(array_agg(distinct x),'{}'::uuid[]) into affected from unnest(affected) x;
  return jsonb_build_object('affected_workforce_ids',to_jsonb(affected),'updated_days',jsonb_array_length(p_entries));
end $$;
revoke all on function public.assign_worked_id_performer_batch(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.assign_worked_id_performer_batch(uuid,uuid,jsonb) to service_role;
