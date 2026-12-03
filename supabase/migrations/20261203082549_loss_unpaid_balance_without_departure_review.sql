begin;
-- Employment status is not a second approval gate after payable, bank state,
-- station membership, amounts and exception permissions passed save validation.
do $patch$
declare d text; anchor text:=$old$     and not exists(select 1 from jsonb_array_elements(people) x where not coalesce((x->>'is_active')::boolean,false)
       or exists(select 1 from employees e where 'employee:'||e.id=x->>'ref' and e.company_id=p_company and e.last_working_date <= (now() at time zone 'Asia/Kolkata')::date)
       or exists(select 1 from contractors e where 'contractor:'||e.id=x->>'ref' and e.company_id=p_company and e.last_working_date <= (now() at time zone 'Asia/Kolkata')::date) or exists(select 1 from workforce w where 'workforce:'||w.id=x->>'ref' and w.company_id=p_company and w.last_working_date <= (now() at time zone 'Asia/Kolkata')::date))$old$;
begin
 d:=pg_get_functiondef('public.save_nl_recovery(uuid,text,text,integer,text,text,jsonb,text,uuid,text,jsonb,jsonb)'::regprocedure);
 if position('-- Unpaid balance does not require a departure review' in d)=0 then
  if (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 then
   raise exception 'Expected departure-only approval condition not found';
  end if;
  d:=replace(d,anchor,E'\n     -- Unpaid balance does not require a departure review\n');
  execute d;
 end if;
end $patch$;

-- Release only unchanged, already-saved routine plans. This does not create
-- allocations, change their month or amount, or debit payroll/bank records.
-- Payroll still caps every deduction at unpaid available pay and freezes
-- processing payments. The caller can inspect the result before applying.
create or replace function public.nl_recovery_release_eligibility_reviews(
 p_company uuid,p_actor uuid,p_name text,p_apply boolean default false
) returns jsonb language plpgsql security invoker set search_path=public as $$
declare r public.nl_loss_recoveries; c public.nl_loss_month_cases; saved public.nl_loss_recoveries;
 reason text; result jsonb:='[]'; note text:='Routine recovery: no additional approval for inactive or departed status. Payroll unpaid-balance and payment-processing checks remain enforced.';
begin
 if p_company is null or p_actor is null or nullif(trim(p_name),'') is null then
  raise exception 'Company and audit actor are required';
 end if;
 perform public.lock_workforce_payment_allocation_company(p_company);
 perform pg_advisory_xact_lock(hashtextextended('nl-recovery:'||p_company::text,0));
 for r in select * from public.nl_loss_recoveries
  where company_id=p_company and not is_deleted and approval_status='proposed'
    and approval_note='Person eligibility requires review.'
  order by month,case_key for update
 loop
  reason:=null;
  select * into c from public.nl_loss_month_cases
   where company_id=p_company and month=r.month and case_key=r.case_key for update;
  if not found or not c.source_present then reason:='Source case unavailable';
  elsif not public.nl_case_recoverable(p_company,c.report,c.source_status) then reason:='Source no longer recoverable';
  elsif c.amount is distinct from r.source_amount or c.source_status is distinct from r.source_status then reason:='Source amount or response changed';
  elsif c.lifecycle_status<>'slp_final_confirmation_pending' then reason:='Case requires a separate correction';
  elsif c.report='slp' and c.final_seen_at is null then reason:='SLP final outcome is pending';
  elsif r.outcome_code<>'recover' or r.recovery_mode<>'full' or r.cap_override or r.deduction_timing<>'current_month' then reason:='Separate exception or verification';
  elsif r.deduction_month is null or r.deduction_month !~ '^\d{4}-(0[1-9]|1[0-2])$'
     or jsonb_array_length(r.allocations)=0 then reason:='Incomplete saved allocation';
  elsif exists(select 1 from public.nl_case_response_windows w where w.company_id=p_company and w.month=r.month and w.case_key=r.case_key and (w.enabled or w.workflow_status='won')) then reason:='Redispute pauses or stops recovery';
  elsif (select sum((a->>'amount')::numeric) from jsonb_array_elements(r.allocations)a) is distinct from c.amount
    or exists(select 1 from jsonb_array_elements(r.allocations)a where (a->>'amount')::numeric<=0
       or a->>'salary_month' is distinct from r.deduction_month)
    or (select count(distinct a->>'ref') from jsonb_array_elements(r.allocations)a)<>jsonb_array_length(r.allocations)
    then reason:='Saved allocation needs correction';
  end if;
  if reason is null then
   begin
    perform public.nl_loss_assert_period_open(p_company,r.month,r.case_key);
   exception when raise_exception then reason:=sqlerrm;
   end;
  end if;
  -- Do not change an in-flight payment's recovery approval. No reviewer can
  -- bypass that lock; reconciliation can be retried once the bank clears it.
  if reason is null and (
   exists(select 1 from public.loss_recovery_payroll_windows(p_company,
      array(select a->>'ref' from jsonb_array_elements(r.allocations)a)) w
     where w.salary_month=r.deduction_month and w.processing)
   or exists(select 1 from public.workforce_payout_payment_items b
     join jsonb_array_elements(r.allocations)a on a->>'ref'='workforce:'||b.workforce_id
     where b.company_id=p_company and b.status='processing'
     and b.period_start<(to_date(r.deduction_month,'YYYY-MM')+interval '1 month')::date
     and b.period_end>=to_date(r.deduction_month,'YYYY-MM'))
  ) then reason:='Payment processing: month locked'; end if;
  if reason='Source amount or response changed' and p_apply then
   -- Replace the obsolete generic employment warning with the actual blocker.
   update public.nl_loss_recoveries set
    approval_note='Source amount or response changed since this plan was saved. Verify the current source outcome.',
    version=version+1,updated_by=p_actor,updated_by_name=p_name,updated_at=now()
   where company_id=p_company and month=r.month and case_key=r.case_key returning * into saved;
   insert into public.nl_loss_recovery_events(company_id,month,case_key,before_value,after_value,actor_id,actor_name)
    values(p_company,r.month,r.case_key,to_jsonb(r),to_jsonb(saved),p_actor,p_name);
  end if;
  if reason is null and p_apply then
   update public.nl_loss_recoveries set approval_status='approved',
    approved_by=null,approved_by_name='Automatic · routine recovery',approved_at=now(),
    approval_note=note,version=version+1,updated_by=p_actor,updated_by_name=p_name,updated_at=now()
   where company_id=p_company and month=r.month and case_key=r.case_key returning * into saved;
   update public.nl_loss_month_cases set lifecycle_status='recovery_approved_scheduled',
    lifecycle_version=lifecycle_version+1,lifecycle_note=note,lifecycle_updated_by=p_actor,
    lifecycle_updated_by_name=p_name,lifecycle_updated_at=now()
   where company_id=p_company and month=r.month and case_key=r.case_key;
   insert into public.nl_loss_recovery_events(company_id,month,case_key,before_value,after_value,actor_id,actor_name)
    values(p_company,r.month,r.case_key,to_jsonb(r),to_jsonb(saved),p_actor,p_name);
   insert into public.nl_loss_lifecycle_events(company_id,month,case_key,action,from_status,to_status,note,actor_id,actor_name,snapshot)
    values(p_company,r.month,r.case_key,'approve_recovery',c.lifecycle_status,'recovery_approved_scheduled',note,p_actor,p_name,to_jsonb(saved));
   if exists(select 1 from jsonb_array_elements(r.allocations)a where a->>'ref' like 'workforce:%') then
    perform public.nl_recovery_bump_payout_months(p_company,array[r.deduction_month]);
   end if;
  end if;
  result:=result||jsonb_build_array(jsonb_build_object('month',r.month,'case_key',r.case_key,
   'status',case when reason is not null then 'unchanged' when p_apply then 'released' else 'eligible' end,'reason',reason));
 end loop;
 return result;
end $$;
revoke all on function public.nl_recovery_release_eligibility_reviews(uuid,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.nl_recovery_release_eligibility_reviews(uuid,uuid,text,boolean) to service_role;
notify pgrst,'reload schema';
commit;
