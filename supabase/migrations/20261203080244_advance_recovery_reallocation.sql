begin;
set local lock_timeout='5s';
create table public.pay_advance_reallocated_periods (
 company_id uuid not null,advance_id uuid not null,period_start date not null check(extract(day from period_start)=1),
 moved_to_month date not null,actor_user_id uuid not null references public.profiles(id),created_at timestamptz not null default clock_timestamp(),
 primary key(company_id,advance_id,period_start),foreign key(company_id,advance_id) references public.pay_advances(company_id,id)
);
alter table public.pay_advance_reallocated_periods enable row level security;
revoke all on public.pay_advance_reallocated_periods from public,anon,authenticated;
grant select,insert,update,delete on public.pay_advance_reallocated_periods to service_role;
alter table public.pay_advance_recovery_month_events add column reallocation_details jsonb not null default '{}'::jsonb;
create or replace function public.schedule_paid_advance_recovery_month(p_company uuid,p_actor uuid,p_month date,p_rows jsonb,p_locations uuid[],p_reallocate boolean)
returns jsonb language plpgsql security invoker set search_path='' as $function$
declare entry jsonb; a public.pay_advances%rowtype; previous_month date; remaining numeric; location_id uuid; changed integer:=0; loc record; has_schedule boolean; ledger_state text; released jsonb; old_month date;
begin
 if p_reallocate is null or p_company is null or p_actor is null or not exists(select 1 from public.profiles where id=p_actor and is_active) then raise exception 'A valid company and active actor are required.'; end if;
 if p_month is null or extract(day from p_month)<>1 or p_month<'2000-01-01' or p_month>'2100-12-01' then raise exception 'Choose a valid deduction month.'; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 100 then raise exception 'Select between 1 and 100 advances.'; end if;
 if (select count(distinct value->>'id') from jsonb_array_elements(p_rows))<>jsonb_array_length(p_rows) then raise exception 'Duplicate or missing advance IDs.'; end if;
 perform public.lock_workforce_payment_allocation_company(p_company);
 for entry in select value from jsonb_array_elements(p_rows) order by value->>'id' loop
  select * into a from public.pay_advances where company_id=p_company and id=(entry->>'id')::uuid for update;
  if not found then raise exception 'A selected paid advance is unavailable.'; end if;
  location_id:=null;
  if a.worker_type='workforce' then select w.location_id into location_id from public.workforce w where w.company_id=p_company and w.id=a.worker_id;
  elsif a.worker_type='employee' then select w.location_id into location_id from public.employees w where w.company_id=p_company and w.id=a.worker_id;
  else select w.location_id into location_id from public.contractors w where w.company_id=p_company and w.id=a.worker_id; end if;
  if location_id is null then location_id:=nullif(a.provenance->>'station_id','')::uuid; end if;
  if p_locations is not null and not coalesce(location_id=any(p_locations),false) then raise exception 'A selected advance is outside your allocated locations.'; end if;
  select recovery_month into previous_month from public.pay_advance_recovery_months where company_id=p_company and advance_id=a.id for update;
  has_schedule:=found;
  previous_month:=coalesce(previous_month,a.first_due_period);
  if previous_month=p_month and has_schedule and not exists(select 1 from public.pay_advance_deductions where company_id=p_company and advance_id=a.id and status='reserved' and period_start<>p_month) then continue; end if;
  if previous_month is distinct from (entry->>'expected_month')::date then raise exception 'An advance schedule changed. Refresh the register and select it again.'; end if;
  select a.amount-coalesce(sum(d.amount) filter(where d.status in ('confirmed','waived')),0) into remaining
   from public.pay_advance_deductions d where d.company_id=p_company and d.advance_id=a.id;
  if remaining<=0 then raise exception 'A selected advance is already fully deducted.'; end if;
  select coalesce(string_agg(d.id::text||'|'||coalesce(d.period_start::text,'')||'|'||(d.amount::numeric(14,2))::text||'|'||d.status,';' order by d.id),'') into ledger_state
   from public.pay_advance_deductions d where d.company_id=p_company and d.advance_id=a.id;
  if p_reallocate and (entry->>'expected_state') is distinct from ledger_state then raise exception 'Advance deductions changed. Refresh the register and review the move again.'; end if;
  if not p_reallocate and exists(select 1 from public.pay_advance_deductions where company_id=p_company and advance_id=a.id and status='reserved') then
   raise exception 'A selected advance has a payroll reservation. Recalculate or clear that draft recovery before changing its month.';
  end if;
  if a.worker_type='workforce' and exists(select 1 from public.workforce_payout_payment_items i where i.company_id=p_company and i.workforce_id=a.worker_id and i.status='processing') then
   raise exception 'A selected associate has a processing bank payment. Finalize it before changing the recovery month.';
  end if;
  if a.worker_type in ('employee','contractor') and exists(select 1 from public.hr_payroll_run_people person join public.hr_payroll_runs run on run.id=person.run_id and run.company_id=person.company_id
   where person.company_id=p_company and person.worker_type=a.worker_type and person.worker_id=a.worker_id and run.status in ('reviewed','approved','locked') and run.period_start in (previous_month,p_month)) then
   raise exception 'A selected advance belongs to approved or locked payroll. Reopen it before changing the recovery month.';
  end if;
  if p_reallocate then
   -- Only open payroll allocations can move. Never rewrite bank-confirmed money.
   if exists(select 1 from public.pay_advance_deductions d where d.company_id=p_company and d.advance_id=a.id and d.status='reserved' and d.target_kind='people'
    and not exists(select 1 from public.hr_payroll_runs r join public.hr_payroll_run_people person on person.run_id=r.id and person.company_id=r.company_id
     where r.company_id=p_company and r.status in ('draft','calculated') and person.worker_type=a.worker_type and person.worker_id=a.worker_id
      and d.target_key=r.id::text||':'||a.worker_type||':'||a.worker_id::text)) then
    raise exception 'A deduction belongs to reviewed, locked or unavailable payroll. Reopen that payroll before moving it.';
   end if;
   if a.worker_type='workforce' and exists(select 1 from public.workforce_payout_payment_items i where i.company_id=p_company and i.workforce_id=a.worker_id and lower(i.status) in ('paid','processing')
    and (date_trunc('month',i.period_start)::date in (previous_month,p_month) or exists(select 1 from public.pay_advance_deductions d where d.company_id=p_company and d.advance_id=a.id and d.status='reserved' and d.period_start=date_trunc('month',i.period_start)::date))) then
    raise exception 'The source or destination month has a paid or processing bank file. Correct that payroll before moving its deduction.';
   end if;
   if a.worker_type in ('employee','contractor') and exists(select 1 from public.hr_payroll_bank_lines b join public.hr_payroll_run_people person on person.run_id=b.run_id and person.company_id=b.company_id
    join public.hr_payroll_runs r on r.company_id=b.company_id and r.id=b.run_id
    where b.company_id=p_company and person.worker_type=a.worker_type and person.worker_id=a.worker_id and lower(b.status) in ('generated','processing','paid','processed')
     and (r.period_start in (previous_month,p_month) or exists(select 1 from public.pay_advance_deductions d where d.company_id=p_company and d.advance_id=a.id and d.status='reserved' and d.period_start=r.period_start))) then
    raise exception 'The source or destination payroll has an active bank file. Correct that payroll before moving its deduction.';
   end if;
   select coalesce(jsonb_agg(to_jsonb(d) order by d.id),'[]') into released from public.pay_advance_deductions d
    where d.company_id=p_company and d.advance_id=a.id and d.status='reserved' and d.period_start<>p_month;
   for old_month in select distinct value from (
    select previous_month value union select d.period_start from public.pay_advance_deductions d where d.company_id=p_company and d.advance_id=a.id and d.status='reserved'
   ) periods where value<>p_month loop
    insert into public.pay_advance_reallocated_periods(company_id,advance_id,period_start,moved_to_month,actor_user_id)
     values(p_company,a.id,old_month,p_month,p_actor)
     on conflict(company_id,advance_id,period_start) do update set moved_to_month=excluded.moved_to_month,actor_user_id=excluded.actor_user_id,created_at=clock_timestamp();
   end loop;
   update public.pay_advance_deductions set status='reversed',updated_at=clock_timestamp()
    where company_id=p_company and advance_id=a.id and status='reserved' and period_start<>p_month;
  else released:='[]'::jsonb; end if;
  delete from public.pay_advance_reallocated_periods where company_id=p_company and advance_id=a.id and period_start=p_month;
  insert into public.pay_advance_recovery_months(company_id,advance_id,recovery_month,updated_by) values(p_company,a.id,p_month,p_actor)
   on conflict(company_id,advance_id) do update set recovery_month=excluded.recovery_month,updated_by=excluded.updated_by,updated_at=clock_timestamp();
  insert into public.pay_advance_recovery_month_events(company_id,advance_id,previous_month,recovery_month,remaining_amount,actor_user_id,reallocation_details)
   values(p_company,a.id,previous_month,p_month,remaining,p_actor,jsonb_build_object('reallocated',p_reallocate,'released_reservations',released));
  if a.worker_type='workforce' and a.worker_id is not null then
   for loc in select distinct station_id from public.workforce_payout_publications where company_id=p_company and workforce_id=a.worker_id and period_end>=least(previous_month,p_month) loop
    perform public.enqueue_workforce_payout_dependency_refresh(p_company,a.worker_id,loc.station_id,least(previous_month,p_month),'9999-12-31'::date,null);
   end loop;
  end if;
  changed:=changed+1;
 end loop;
 if changed>0 then perform public.workforce_bump_payout_dependency_revision(p_company,true); end if;
 return jsonb_build_object('updated',changed,'selected',jsonb_array_length(p_rows),'recovery_month',p_month);
end $function$;

revoke all on function public.schedule_paid_advance_recovery_month(uuid,uuid,date,jsonb,uuid[],boolean) from public,anon,authenticated;
grant execute on function public.schedule_paid_advance_recovery_month(uuid,uuid,date,jsonb,uuid[],boolean) to service_role;
-- Older clients remain remaining-balance-only; they cannot silently move payroll.
create or replace function public.schedule_paid_advance_recovery_month(p_company uuid,p_actor uuid,p_month date,p_rows jsonb,p_locations uuid[])
returns jsonb language sql security invoker set search_path='' as $wrapper$
 select public.schedule_paid_advance_recovery_month(p_company,p_actor,p_month,p_rows,p_locations,false);
$wrapper$;
create or replace function public.pay_advance_due(
  p_company uuid,p_worker_type text,p_worker uuid,p_period date,
  p_target_kind text default null,p_target_key text default null
) returns table(advance_id uuid,worker_type text,worker_id uuid,paid_at timestamptz,amount numeric)
language sql stable security invoker set search_path='' as $$
  select a.id,a.worker_type,a.worker_id,a.paid_at,
    coalesce(own.amount,
      greatest(0,
        least(a.amount,
          case when m.idx >= (case when schedule.advance_id is null then a.installments else 1 end) then a.amount
            when m.idx <= 0 then 0
            else trunc(a.amount/(case when schedule.advance_id is null then a.installments else 1 end),2)*m.idx end)
        - coalesce(d.used,0)
      )
      -
      greatest(0,
        case when coalesce(d.used,0) > 0 or schedule.advance_id is not null then 0
        else least(a.amount,
          case when m.idx-1 >= (case when schedule.advance_id is null then a.installments else 1 end) then a.amount
            when m.idx-1 <= 0 then 0
            else trunc(a.amount/(case when schedule.advance_id is null then a.installments else 1 end),2)*(m.idx-1) end)
        - coalesce(d.used,0) end
      )
    ) amount
  from public.pay_advances a
  left join public.pay_advance_recovery_months schedule on schedule.company_id=a.company_id and schedule.advance_id=a.id
  left join public.pay_advance_reallocated_periods reallocated on reallocated.company_id=a.company_id and reallocated.advance_id=a.id and reallocated.period_start=date_trunc('month',p_period)::date
  cross join lateral(
    select (extract(year from p_period)::int-extract(year from coalesce(schedule.recovery_month,a.first_due_period))::int)*12
      +extract(month from p_period)::int-extract(month from coalesce(schedule.recovery_month,a.first_due_period))::int+1 as idx
  ) m
  left join lateral(select sum(r.amount) used from public.pay_advance_deductions r
    where r.company_id=a.company_id and r.advance_id=a.id and r.status in ('reserved','confirmed','waived')
      and not(coalesce(r.target_kind=p_target_kind and r.target_key=p_target_key,false))) d on true
  left join public.pay_advance_deductions own on own.company_id=a.company_id and own.advance_id=a.id
    and own.target_kind=p_target_kind and own.target_key=p_target_key and own.status='confirmed'
  where a.company_id=p_company and a.worker_type=p_worker_type and a.worker_id=p_worker
    and (reallocated.advance_id is null or own.amount is not null)
    and (own.amount is not null or coalesce(schedule.recovery_month,a.first_due_period)<=date_trunc('month',p_period)::date)
    and (
      (m.idx between 1 and (case when schedule.advance_id is null then a.installments else 1 end))
      or schedule.advance_id is not null
      or coalesce(d.used,0) > 0
      or own.amount is not null
    )
    and (own.amount is not null or greatest(0,
        least(a.amount,
          case when m.idx >= (case when schedule.advance_id is null then a.installments else 1 end) then a.amount
            when m.idx <= 0 then 0
            else trunc(a.amount/(case when schedule.advance_id is null then a.installments else 1 end),2)*m.idx end)
        - coalesce(d.used,0)
      )
      -
      greatest(0,
        case when coalesce(d.used,0) > 0 or schedule.advance_id is not null then 0
        else least(a.amount,
          case when m.idx-1 >= (case when schedule.advance_id is null then a.installments else 1 end) then a.amount
            when m.idx-1 <= 0 then 0
            else trunc(a.amount/(case when schedule.advance_id is null then a.installments else 1 end),2)*(m.idx-1) end)
        - coalesce(d.used,0) end
      ) > 0)
  order by a.paid_at,a.id;
$$;

revoke all on function public.pay_advance_due(uuid,text,uuid,date,text,text) from public,anon,authenticated;
grant execute on function public.pay_advance_due(uuid,text,uuid,date,text,text) to service_role;

notify pgrst,'reload schema';
commit;
