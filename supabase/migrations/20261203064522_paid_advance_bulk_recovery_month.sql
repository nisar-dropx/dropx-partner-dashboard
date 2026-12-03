begin;
set local lock_timeout='5s';
create table public.pay_advance_recovery_months (
 company_id uuid not null, advance_id uuid not null, recovery_month date not null check(extract(day from recovery_month)=1),
 updated_by uuid not null references public.profiles(id), updated_at timestamptz not null default clock_timestamp(),
 primary key(company_id,advance_id), foreign key(company_id,advance_id) references public.pay_advances(company_id,id)
);
create table public.pay_advance_recovery_month_events (
 id uuid primary key default gen_random_uuid(), company_id uuid not null, advance_id uuid not null,
 previous_month date not null, recovery_month date not null, remaining_amount numeric not null check(remaining_amount>0),
 actor_user_id uuid not null references public.profiles(id), created_at timestamptz not null default clock_timestamp(),
 foreign key(company_id,advance_id) references public.pay_advances(company_id,id)
);
alter table public.pay_advance_recovery_months enable row level security;
alter table public.pay_advance_recovery_month_events enable row level security;
revoke all on public.pay_advance_recovery_months,public.pay_advance_recovery_month_events from public,anon,authenticated;
grant select,insert,update on public.pay_advance_recovery_months to service_role;
grant select,insert on public.pay_advance_recovery_month_events to service_role;

-- Original paid principal and confirmed deductions remain immutable. The override
-- schedules only the remaining balance, not a new payment or a repeated recovery.
create or replace function public.schedule_paid_advance_recovery_month(p_company uuid,p_actor uuid,p_month date,p_rows jsonb,p_locations uuid[])
returns jsonb language plpgsql security invoker set search_path='' as $function$
declare entry jsonb; a public.pay_advances%rowtype; previous_month date; remaining numeric; location_id uuid; changed integer:=0; loc record; has_schedule boolean;
begin
 if p_company is null or p_actor is null or not exists(select 1 from public.profiles where id=p_actor and is_active) then raise exception 'A valid company and active actor are required.'; end if;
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
  if previous_month=p_month and has_schedule then continue; end if;
  if previous_month is distinct from (entry->>'expected_month')::date then raise exception 'An advance schedule changed. Refresh the register and select it again.'; end if;
  select a.amount-coalesce(sum(d.amount) filter(where d.status in ('confirmed','waived')),0) into remaining
   from public.pay_advance_deductions d where d.company_id=p_company and d.advance_id=a.id;
  if remaining<=0 then raise exception 'A selected advance is already fully deducted.'; end if;
  if exists(select 1 from public.pay_advance_deductions where company_id=p_company and advance_id=a.id and status='reserved') then
   raise exception 'A selected advance has a payroll reservation. Recalculate or clear that draft recovery before changing its month.';
  end if;
  if a.worker_type='workforce' and exists(select 1 from public.workforce_payout_payment_items i where i.company_id=p_company and i.workforce_id=a.worker_id and i.status='processing') then
   raise exception 'A selected associate has a processing bank payment. Finalize it before changing the recovery month.';
  end if;
  if a.worker_type in ('employee','contractor') and exists(select 1 from public.hr_payroll_run_people person join public.hr_payroll_runs run on run.id=person.run_id and run.company_id=person.company_id
   where person.company_id=p_company and person.worker_type=a.worker_type and person.worker_id=a.worker_id and run.status in ('approved','locked') and run.period_start in (previous_month,p_month)) then
   raise exception 'A selected advance belongs to approved or locked payroll. Reopen it before changing the recovery month.';
  end if;
  insert into public.pay_advance_recovery_months(company_id,advance_id,recovery_month,updated_by) values(p_company,a.id,p_month,p_actor)
   on conflict(company_id,advance_id) do update set recovery_month=excluded.recovery_month,updated_by=excluded.updated_by,updated_at=clock_timestamp();
  insert into public.pay_advance_recovery_month_events(company_id,advance_id,previous_month,recovery_month,remaining_amount,actor_user_id)
   values(p_company,a.id,previous_month,p_month,remaining,p_actor);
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
revoke all on function public.schedule_paid_advance_recovery_month(uuid,uuid,date,jsonb,uuid[]) from public,anon,authenticated;
grant execute on function public.schedule_paid_advance_recovery_month(uuid,uuid,date,jsonb,uuid[]) to service_role;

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
