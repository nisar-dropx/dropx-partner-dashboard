begin;
-- Fix repeated company-wide payroll scans on the recovery save path.
-- Preserve function properties, grants and all existing source/payroll validations.
do $patch$
declare d text; anchor text; replacement text;
begin
 d:=pg_get_functiondef('public.loss_recovery_people_station(uuid,uuid)'::regprocedure);
 if position('-- Scope before calculating payable:' in d)=0 then
  anchor:=$old$with windows as (select * from loss_recovery_payroll_windows(p_company) where payroll_open and payable>0)$old$;
  replacement:=$new$with former_refs as materialized (
  -- Scope before calculating payable: never build the entire company's payroll
  -- just to decide whether a former employee belongs in this station's picker.
  select distinct case when g.employee_id is not null then 'employee:'||g.employee_id
    else 'contractor:'||g.contractor_id end ref
  from hr_engagements g
  join hr_people p on p.company_id=p_company and p.id=g.person_id
  join hr_work_assignments a on a.company_id=p_company and a.engagement_id=g.id
  where g.company_id=p_company
    and (g.status<>'active' or p.status<>'active'
      or g.end_date<(now() at time zone 'Asia/Kolkata')::date)
    and (a.location_id=p_station or exists (
      select 1 from station_responsibility_assignments s
      where s.company_id=p_company and s.station_id=p_station and s.assignment_id=a.id))
 ), windows as materialized (
  select * from loss_recovery_payroll_windows(p_company,array(select ref from former_refs))
  where payroll_open and payable>0
 )$new$;
  if (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 then
   raise exception 'Unexpected station directory definition; refusing partial patch';
  end if;
  execute replace(d,anchor,replacement);
 end if;

 d:=pg_get_functiondef('public.save_nl_recovery(uuid,text,text,integer,text,text,jsonb,text,uuid,text,jsonb,jsonb)'::regprocedure);
 if position('-- One directory per recovery save' in d)=0 then
  anchor:=$old$  v_approval text; next_lifecycle text;$old$;
  replacement:=$new$  v_approval text; next_lifecycle text;
  v_recovery_directory jsonb; -- One directory per recovery save$new$;
  if (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 then
   raise exception 'Unexpected recovery writer definition; refusing partial patch: %',left(anchor,90);
  end if;
  d:=replace(d,anchor,replacement);
  anchor:=$old$begin
 perform public.nl_loss_assert_period_open$old$;
  replacement:=$new$begin
 -- Serialize with Workforce payment creation, settlement and mapping changes.
 if exists(select 1 from jsonb_array_elements(p_allocations) x where x->>'employee_ref' like 'workforce:%') then
  perform public.lock_workforce_payment_allocation_company(p_company);
 end if;
 perform public.nl_loss_assert_period_open$new$;
  if (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 then
   raise exception 'Unexpected recovery writer definition; refusing partial patch: %',left(anchor,90);
  end if;
  d:=replace(d,anchor,replacement);
  anchor:=$old$    for a in select value from jsonb_array_elements(p_allocations) loop$old$;
  replacement:=$new$    -- Materialize station eligibility once; all per-person validation stays below.
    if not funded then
      select coalesce(jsonb_object_agg(d.ref,to_jsonb(d)),'{}'::jsonb)
      into v_recovery_directory from loss_recovery_people(p_company,station)d;
    end if;
    for a in select value from jsonb_array_elements(p_allocations) loop$new$;
  if (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 then
   raise exception 'Unexpected recovery writer definition; refusing partial patch: %',left(anchor,90);
  end if;
  d:=replace(d,anchor,replacement);
  anchor:=$old$select to_jsonb(d) into person from loss_recovery_people(p_company,station)d where d.ref=a->>'employee_ref';$old$;
  replacement:=$new$person:=v_recovery_directory->(a->>'employee_ref');$new$;
  if (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 then
   raise exception 'Unexpected recovery writer definition; refusing partial patch: %',left(anchor,90);
  end if;
  d:=replace(d,anchor,replacement);
  anchor:=$old$      if not pay.eligible then$old$;
  replacement:=$new$      -- Processing locks are per person and payroll month, independent of bank_paid.
      if exists(select 1 from _lrpw_cache w where w.employee_ref=a->>'employee_ref'
          and w.salary_month=pay_month and w.processing)
         or (a->>'employee_ref' like 'workforce:%' and exists(
           select 1 from workforce_payout_payment_items b
           where b.company_id=p_company and 'workforce:'||b.workforce_id=a->>'employee_ref'
             and b.status='processing'
             and b.period_start<(to_date(pay_month,'YYYY-MM')+interval '1 month')::date
             and b.period_end>=to_date(pay_month,'YYYY-MM'))) then
        raise exception '%: Payment is processing for %. Resolve the bank instruction before changing recovery for this month.',
          person->>'employee_code',pay_month;
      end if;
      if not pay.eligible then$new$;
  if (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 then
   raise exception 'Unexpected recovery writer definition; refusing partial patch: %',left(anchor,90);
  end if;
  d:=replace(d,anchor,replacement);
  execute d;
 end if;
end $patch$;
notify pgrst, 'reload schema';
commit;
