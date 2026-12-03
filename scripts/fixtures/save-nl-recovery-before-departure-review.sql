CREATE OR REPLACE FUNCTION public.save_nl_recovery(p_company uuid, p_month text, p_case text, p_version integer, p_outcome text, p_mode text, p_allocations jsonb, p_remarks text, p_actor uuid, p_name text, p_details jsonb DEFAULT '{}'::jsonb, p_plan jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  c nl_loss_month_cases; o nl_recovery_outcomes; old nl_loss_recoveries; saved nl_loss_recoveries;
  a jsonb; people jsonb:='[]'; person jsonb; station uuid; total bigint:=0; expected bigint; n int; i int:=0;
  amt bigint; deduction text; policy jsonb; settings_updated timestamptz; pay nl_recovery_payables;
  pay_month text; reserved numeric; cap numeric; attachment jsonb; assigned timestamptz; same_plan boolean;
  locked record; departed jsonb; funded boolean:=false;
  v_mode text:=coalesce(nullif(p_plan->>'mode',''),'full'); v_basis text:=nullif(p_plan->>'basis','');
  v_value numeric; v_override boolean:=false; -- Available pay without percentage cap
  v_override_reason text:=null;
  max_k int; k int; per bigint; rem bigint; monthly bigint; schedule jsonb; j int;
  v_approval text; next_lifecycle text;
  v_recovery_directory jsonb; -- One directory per recovery save
begin
 -- Serialize with Workforce payment creation, settlement and mapping changes.
 if exists(select 1 from jsonb_array_elements(p_allocations) x where x->>'employee_ref' like 'workforce:%') then
  perform public.lock_workforce_payment_allocation_company(p_company);
 end if;
 perform public.nl_loss_assert_period_open(p_company,p_month,p_case);
  perform pg_advisory_xact_lock(hashtextextended('nl-recovery:'||p_company::text,0));
  select recovery_policy,updated_at into policy,settings_updated from nl_loss_sources where company_id=p_company;
  max_k:=least(60,greatest(2,coalesce((policy->>'max_installments')::int,24)));
    pay_month:=null;
  select * into c from nl_loss_month_cases where company_id=p_company and month=p_month and case_key=p_case for update;
  if not found or not c.source_present or not nl_case_recoverable(p_company,c.report,c.source_status) then
    raise exception 'This case is no longer recoverable at source. Refresh the list.';
  end if;
  if c.lifecycle_status in ('rejected','not_recoverable','written_off','recovered','on_hold') then
    raise exception 'This case is %, so a recovery plan cannot be saved.', c.lifecycle_status;
  end if;
  select * into o from nl_recovery_outcomes where company_id=p_company and code=p_outcome and is_active;
  if not found then raise exception 'Choose an active outcome from Loss Recovery Master.'; end if;
    -- Redispute plan gate / -- PID editable recovery plan
  if exists(select 1 from nl_case_response_windows rw where rw.company_id=p_company and rw.month=p_month and rw.case_key=p_case and (rw.workflow_status='won')) then
   raise exception 'A won redispute stops recovery. Review its outcome before changing the plan.';
  end if;
  -- Unpaid open payroll: protect bank instructions and run closure during validation.
  -- Service-role-safe recovery writer serialization
  perform pg_advisory_xact_lock(hashtextextended('loss-recovery-save:' || p_company::text, 0));
  -- Batch-prefetch payroll windows for all refs in this save (avoids N per-person CTE calls).
  perform public.loss_recovery_prefetch_payroll_windows(
    p_company,
    array(select value->>'employee_ref' from jsonb_array_elements(p_allocations))
  );
  -- Batch prefetch end

  
  -- Verified recent leaver: scope, identity and exit date are server facts, never free text.
  if o.code='responsible_left' then
   select to_jsonb(l) into departed from stations s
    left join cod_station_settings x on x.company_id=p_company and x.location_id=s.id
    cross join lateral loss_recovery_recent_leavers(p_company,s.id) l
    where s.company_id=p_company and upper(coalesce(nullif(x.portal_station_code,''),s.station_code))=upper(c.station_code)
     and l.ref=p_details->>'employee_ref' order by (s.station_code=c.station_code) desc limit 1;
   if departed is null then raise exception 'Select a verified person who left in the previous two months at this station or its linked stations.'; end if;
   if length(trim(coalesce(p_details->>'follow_up','')))<10 or length(trim(coalesce(p_remarks,'')))<5 then
    raise exception 'Record the recovery owner, next step and departure remarks.'; end if;
   p_details:=jsonb_build_object('employee_ref',departed->>'ref','employee_id',departed->>'employee_code',
    'employee_name',departed->>'full_name','left_on',departed->>'left_on',
    'follow_up',p_details->>'follow_up','payroll_amount',p_details->>'payroll_amount');
   funded:=jsonb_array_length(p_allocations)>0;
   if funded then
    if jsonb_array_length(p_allocations)<>1 or p_allocations->0->>'employee_ref'<>departed->>'ref' or v_mode<>'full' then
     raise exception 'Use one full recovery assignment for the selected departed person.'; end if;
    o.allocation_required:=true; o.deduction_timing:='current_month';
   end if;
  end if;
  -- Explicit payroll month, independent of the loss month. Old locked schedules stay immutable.
  pay_month:=coalesce(nullif(p_plan->>'deduction_month',''),nl_recovery_deduction_month(c.report,c.month,now(),c.final_seen_at,o.deduction_timing,coalesce((policy->>'payroll_cutoff_day')::int,5)));
  if o.allocation_required and (pay_month !~ '^\d{4}-(0[1-9]|1[0-2])$' or pay_month is null) then raise exception 'Choose a valid recovery payroll month.'; end if;
  if o.allocation_required and pay_month < nl_recovery_deduction_month(c.report,c.month,now(),c.final_seen_at,'current_month',coalesce((policy->>'payroll_cutoff_day')::int,5))
     and not exists(select 1 from nl_loss_recoveries r where r.company_id=p_company and r.month=p_month and r.case_key=p_case and not r.is_deleted and r.deduction_month=pay_month) and not (jsonb_array_length(p_allocations)>0 and not exists(select 1 from jsonb_array_elements(p_allocations) entry where not loss_recovery_open_payroll_cached(entry->>'employee_ref',pay_month))) then
    raise exception 'That payroll month is past the recovery cutoff. Select an open month.';
  end if;
  
  -- Enforce payroll start boundary even for an older open month or saved plan.
  if o.allocation_required and pay_month < coalesce(policy->>'payroll_start_month','2026-10') then
   raise exception 'Recovery can use payroll from % onward only.',coalesce(policy->>'payroll_start_month','2026-10');
  end if;
  if pay_month>to_char(date_trunc('month',now())+interval '12 months','YYYY-MM') then raise exception 'Choose a payroll month within the next 12 months.'; end if;
    if o.allocation_required and exists(select 1 from nl_case_response_windows rw where rw.company_id=p_company and rw.month=p_month and rw.case_key=p_case and rw.recovery_month>pay_month) then
   raise exception 'Select the redispute recovery month or a later open payroll month.';
  end if;
  if p_remarks is null or length(trim(p_remarks))>2000 or (o.remarks_required and length(trim(p_remarks))<5) then
    raise exception 'Add a clear recovery remark (5–2,000 characters).';
  end if;
  if not o.allocation_required then v_mode:='full'; v_basis:=null; v_override:=false; v_override_reason:=null; end if;
  if v_mode not in ('full','installments') then raise exception 'Choose Full debit or Recurring debit.'; end if;
  if v_mode='installments' then
    if coalesce(v_basis,'') not in ('months','amount') then
      raise exception 'Choose instalments by number of months or by amount per month.';
    end if;
    if coalesce(p_plan->>'value','') !~ '^\d+(\.\d{1,2})?$' then
      raise exception 'Enter the number of months or the monthly amount.';
    end if;
    v_value:=(p_plan->>'value')::numeric;
    if v_basis='months' and (v_value<>trunc(v_value) or v_value<2 or v_value>max_k) then
      raise exception 'Instalments must be between 2 and % months.',max_k;
    end if;
    if v_basis='amount' and v_value<1 then raise exception 'The monthly amount must be at least ₹1.'; end if;
  else
    v_basis:=null; v_value:=null;
  end if;
  if v_override and (v_override_reason is null or length(v_override_reason)<10 or length(v_override_reason)>500) then
    raise exception 'Give a reason for recovering beyond the salary cap (10–500 characters).';
  end if;
  if not v_override then v_override_reason:=null; end if;
  if o.dispute_fields_enabled then
    if o.reason_required and length(trim(coalesce(p_details->>'reason','')))<5 then
      raise exception 'Reason for re-dispute is required (at least 5 characters).';
    end if;
    if o.details_required and length(trim(coalesce(p_details->>'details','')))<5 then
      raise exception 'Detailing is required (at least 5 characters).';
    end if;
    if length(coalesce(p_details->>'reason',''))>2000 or length(coalesce(p_details->>'details',''))>10000 then
      raise exception 'Re-dispute text is too long.';
    end if;
    if nullif(p_details->>'cctv_url','') is not null then
      if not o.cctv_enabled or (p_details->>'cctv_url') !~ '^https://[^[:space:]]+$' then
        raise exception 'Enter a valid HTTPS CCTV link.';
      end if;
      if (policy->>'cctv_public_confirmation')::boolean
         and coalesce((p_details->>'cctv_public_confirmed')::boolean,false)=false then
        raise exception 'Confirm CCTV sharing is set to anyone with the link can view.';
      end if;
    end if;
    if jsonb_typeof(coalesce(p_details->'attachments','[]'))<>'array'
       or jsonb_array_length(coalesce(p_details->'attachments','[]'))>(policy->>'attachment_max_count')::int then
      raise exception 'Too many attachments.';
    end if;
    for attachment in select value from jsonb_array_elements(coalesce(p_details->'attachments','[]')) loop
      if not o.attachments_enabled or not exists(
        select 1 from nl_recovery_attachments f
        where f.company_id=p_company and f.month=p_month and f.case_key=p_case and f.id::text=attachment->>'id'
      ) then raise exception 'Attachment is not linked to this case.'; end if;
    end loop;
  elsif o.code not in ('responsible_left','already_recovered') then p_details:='{}';
  end if;
  select * into old from nl_loss_recoveries where company_id=p_company and month=p_month and case_key=p_case;
  if coalesce(old.version,0)<>p_version then
    raise exception 'Another person updated this recovery. Refresh before saving.';
  end if;
  -- After any reviewed/published deduction, structural edits stay locked (existing rule).
  if old.approval_status = 'approved' and exists(
    select 1 from nl_recovery_locked_lines(p_company,p_month,p_case)
  ) and o.allocation_required then
    -- Allow remarks-only when same_plan; structural change raises below via locked_lines.
    null;
  elsif o.allocation_required and c.lifecycle_status not in (
    'cluster_validation_pending','returned_to_station','needs_review',
    'slp_final_confirmation_pending','station_dispute_or_clarification_window','imported'
  ) and coalesce(old.approval_status,'none') not in ('proposed','returned','needs_review','none') then
    if c.lifecycle_status not in ('recovery_approved_scheduled','recovery_in_progress') then
      raise exception 'This case is %, so a new recovery proposal cannot be saved.', c.lifecycle_status;
    end if;
  end if;

  if jsonb_typeof(p_allocations)<>'array' or jsonb_array_length(p_allocations)>50 then
    raise exception 'Select up to 50 employees.';
  end if;
  select s.id into station from stations s
   left join cod_station_settings x on x.location_id=s.id and x.company_id=p_company
   where s.company_id=p_company
     and upper(coalesce(nullif(x.portal_station_code,''),s.station_code))=upper(c.station_code)
   order by (s.station_code=c.station_code) desc limit 1;
  if station is null then raise exception 'Map the source station before allocating recovery.'; end if;

  if o.allocation_required then
    if c.report='slp' and c.final_seen_at is null then
      raise exception 'This SLP case is still in SLP Initial. Assign employees once it is in the SLP Final file.';
    end if;
    if not exists(select 1 from nl_loss_sources where company_id=p_company
      and ((p_mode='equal' and allow_equal_split) or (p_mode='custom' and allow_custom_split))) then
      raise exception 'This split method is disabled in Master.';
    end if;
    n:=jsonb_array_length(p_allocations); expected:=round(c.amount*100);
    if n<1 or expected is null or expected<=0 or p_mode not in ('equal','custom') then
      raise exception 'Select employees and a valid split for the full loss value.';
    end if;
    if (select count(distinct x->>'employee_ref') from jsonb_array_elements(p_allocations)x)<>n then
      raise exception 'An employee can only be selected once.';
    end if;
    -- Materialize station eligibility once; all per-person validation stays below.
    if not funded then
      select coalesce(jsonb_object_agg(d.ref,to_jsonb(d)),'{}'::jsonb)
      into v_recovery_directory from loss_recovery_people(p_company,station)d;
    end if;
    for a in select value from jsonb_array_elements(p_allocations) loop
      
      if funded then person:=departed; else
       person:=v_recovery_directory->(a->>'employee_ref');
      end if;
      if not coalesce((person->>'is_active')::boolean,false)
         and not exists(select 1 from nl_loss_sources where company_id=p_company and include_inactive_people) and not loss_recovery_open_payroll_cached(a->>'employee_ref',pay_month) then
        raise exception 'Inactive employees are disabled in Master.';
      end if;
      if person is null then raise exception 'Selected employee is not linked to this station.'; end if;
      if nullif(trim(person->>'employee_code'),'') is null then
        raise exception 'Every selected employee must have a valid employee ID.';
      end if;
      if p_mode='equal' then amt:=expected/n+case when i<expected%n then 1 else 0 end;
      else
        if coalesce(a->>'amount','') !~ '^\d+(\.\d{1,2})?$' then
          raise exception 'Enter amounts with at most two decimal places.';
        end if;
        amt:=((a->>'amount')::numeric*100)::bigint;
      end if;
      if amt<=0 then raise exception 'Every selected employee must have a positive amount.'; end if;
      schedule:='[]';
      if v_mode='installments' then
        if v_basis='months' then
          k:=v_value::int;
          if amt<k*100 then
            raise exception 'The share of % is too small for % instalments. Use fewer months or Full debit.',
              person->>'employee_code',k;
          end if;
          per:=amt/k; rem:=amt%k;
          for j in 1..k loop
            schedule:=schedule||jsonb_build_array(jsonb_build_object(
              'n',j,'amount',round((per+case when j<=rem then 1 else 0 end)::numeric/100,2)));
          end loop;
        else
          per:=round(v_value*100)::bigint;
          if per>=amt then
            raise exception 'The monthly amount covers the whole share of %. Use Full debit instead.',
              person->>'employee_code';
          end if;
          k:=((amt+per-1)/per)::int;
          if k>max_k then
            raise exception 'At ₹% a month the share of % needs % instalments; the maximum is %. Raise the monthly amount.',
              v_value,person->>'employee_code',k,max_k;
          end if;
          for j in 1..k loop
            schedule:=schedule||jsonb_build_array(jsonb_build_object(
              'n',j,'amount',round(least(per,amt-(j-1)*per)::numeric/100,2)));
          end loop;
        end if;
        monthly:=((schedule->0->>'amount')::numeric*100)::bigint;
      else
        monthly:=amt;
      end if;
      select * into pay from nl_recovery_payables q
       where q.company_id=p_company and q.employee_ref=a->>'employee_ref' and q.salary_month=pay_month
       for update;
      if not found or pay.checked_at<now()-interval '5 minutes'
         or pay.policy_updated_at is distinct from settings_updated then
        raise exception 'Refresh employee eligibility and salary payable before saving.';
      end if;
      
      if not coalesce((person->>'is_active')::boolean,false) or pay_month<nl_recovery_deduction_month(c.report,c.month,now(),c.final_seen_at,'current_month',coalesce((policy->>'payroll_cutoff_day')::int,5)) then
       if not loss_recovery_open_payroll_cached(a->>'employee_ref',pay_month) then raise exception 'This unpaid payroll is closed or has a bank file in progress. Select another open month.'; end if;
       if v_mode<>'full' then raise exception 'Use a full debit against this unpaid payroll. Do not schedule future earnings for a departed person.'; end if;
       -- Recheck People balance under the payroll/bank locks; cached Workforce amounts
       -- were freshly calculated by the server and are checked again for bank movement.
       if a->>'employee_ref' not like 'workforce:%' then
        select least(pay.payable,w.payable) into pay.payable from _lrpw_cache w where w.employee_ref=a->>'employee_ref' and w.salary_month=pay_month;
       end if;
      end if;
      if a->>'employee_ref' like 'workforce:%' and pay.bank_paid is not null and exists(select 1 from _lrpw_cache w where w.employee_ref=a->>'employee_ref' and w.salary_month=pay_month and (w.paid<>pay.bank_paid or not w.payroll_open)) then raise exception 'Payment changed. Refresh the available recovery amount.'; end if;
      -- Processing locks are per person and payroll month, independent of bank_paid.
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
      if not pay.eligible then
        raise exception 'Selected employee does not meet the active-period rules in Master.';
      end if;
      if true then -- Every profile requires verified available payroll before allocation
        if pay.payable is null then
          raise exception '%: Recovery unavailable: payroll for % is not ready. Refresh eligibility and review payroll or payout mapping.',person->>'employee_code',pay_month;
        end if;
        reserved:=0;
        if funded or (policy->>'reserve_other_recoveries')::boolean then
          select coalesce(sum(coalesce((x->>'monthly_amount')::numeric,(x->>'amount')::numeric)),0)
            into reserved
          from nl_loss_recoveries r cross join jsonb_array_elements(r.allocations)x
          where r.company_id=p_company and not r.is_deleted and not(r.month=p_month and r.case_key=p_case)
            and r.approval_status in ('proposed','approved')
            and x->>'ref'=a->>'employee_ref' and x->>'salary_month'=pay.salary_month;
        end if;
        
        cap:=greatest(0,round(pay.payable,2)-reserved);
        if funded then
         monthly:=least(amt,round(cap*100)::bigint);
         if monthly<=0 then raise exception 'No unpaid salary is available. Refresh and save the person-left balance without a payroll adjustment.'; end if;
         if coalesce(p_details->>'payroll_amount','') !~ '^\d+(\.\d{1,2})?$'
          or round((p_details->>'payroll_amount')::numeric*100)<>monthly then
          raise exception 'Available unpaid salary changed. Refresh and review the salary adjustment before saving.'; end if;
        end if;
        if round(monthly::numeric/100,2)>cap then
          raise exception '%: maximum available recovery is ₹% in %. Requested ₹%. Reduce this share or select another open month.',
            person->>'employee_code',cap,pay_month,round(monthly::numeric/100,2);
        end if;
      end if;
      if a->>'employee_ref' like 'workforce:%' and pay.gross is not null and round(monthly::numeric/100,2)>pay.gross then
        raise exception 'The monthly recovery for % is more than their gross pay of ₹%.',
          person->>'employee_code',pay.gross;
      end if;
      person:=person||jsonb_build_object(
        'unpaid_open_payroll',pay_month<nl_recovery_deduction_month(c.report,c.month,now(),c.final_seen_at,'current_month',coalesce((policy->>'payroll_cutoff_day')::int,5)),'salary_month',pay.salary_month,'salary_payable',pay.payable,'salary_gross',pay.gross,'salary_source',pay.source);
      
      if funded then person:=person||jsonb_build_object('payroll_amount',round(monthly::numeric/100,2)); end if;
      total:=total+amt; i:=i+1;
      person:=person||jsonb_build_object('amount',round(amt::numeric/100,2),'monthly_amount',round(monthly::numeric/100,2));
      if v_mode='installments' then person:=person||jsonb_build_object('installments',schedule); end if;
      people:=people||jsonb_build_array(person);
    end loop;
    if total<>expected then
      raise exception 'Allocate the full loss value. Partial recovery is not allowed, including next-month exceptions.';
    end if;
  else
    if jsonb_array_length(p_allocations)>0 or p_mode<>'none' then
      raise exception 'This outcome does not allocate employee recovery.';
    end if;
  end if;

  
  if o.code='responsible_left' then
   if not funded then
    -- A zero-funded line owns the outstanding loss without creating a payroll debit.
    o.deduction_timing:='current_month';
    pay_month:=nl_recovery_deduction_month(c.report,c.month,now(),c.final_seen_at,'current_month',coalesce((policy->>'payroll_cutoff_day')::int,5));
    people:=jsonb_build_array(departed||jsonb_build_object('amount',c.amount,'monthly_amount',0,'payroll_amount',0,'salary_month',pay_month));
   end if;
   p_details:=p_details||jsonb_build_object('payroll_amount',case when funded then round(monthly::numeric/100,2) else 0 end,
    'remaining_amount',c.amount-case when funded then round(monthly::numeric/100,2) else 0 end);
  end if;
  same_plan:=coalesce(old.version is not null and not old.is_deleted and old.deduction_timing=o.deduction_timing
    and old.deduction_month is not distinct from pay_month and old.recovery_mode=v_mode and old.installment_basis is not distinct from v_basis
    and old.installment_value is not distinct from v_value
    and (select coalesce(jsonb_agg(jsonb_build_array(x->>'ref',(x->>'amount')::numeric,coalesce(x->>'payroll_amount',x->>'amount')::numeric) order by x->>'ref'),'[]')
         from jsonb_array_elements(old.allocations) x)
     =(select coalesce(jsonb_agg(jsonb_build_array(x->>'ref',(x->>'amount')::numeric,coalesce(x->>'payroll_amount',x->>'amount')::numeric) order by x->>'ref'),'[]')
         from jsonb_array_elements(people) x),false);

  if not same_plan and old.version is not null and not old.is_deleted then
    for locked in select * from nl_recovery_locked_lines(p_company,p_month,p_case) l loop
      if not exists(
        select 1 from jsonb_array_elements(people) x
        join jsonb_array_elements(old.allocations) y on y->>'ref'=x->>'ref'
        where x->>'ref'=locked.employee_ref and (x->>'amount')::numeric=(y->>'amount')::numeric
        and coalesce(x->>'payroll_amount',x->>'amount')::numeric=coalesce(y->>'payroll_amount',y->>'amount')::numeric
      ) or old.deduction_month is distinct from pay_month or old.deduction_timing<>o.deduction_timing
        or old.recovery_mode<>v_mode or old.installment_basis is distinct from v_basis
        or old.installment_value is distinct from v_value then
        raise exception 'This recovery was already deducted in % payroll for %. Keep that person, amount and schedule, or settle the difference in payroll.',
          to_char(to_date(locked.applied_in,'YYYY-MM'),'FMMonth YYYY'),
          coalesce((select y->>'employee_code' from jsonb_array_elements(old.allocations) y
            where y->>'ref'=locked.employee_ref),locked.employee_ref);
      end if;
    end loop;
  end if;

  if o.deduction_timing<>'none' then
    assigned:=case when same_plan then coalesce(old.assigned_at,old.updated_at) else now() end;
    deduction:=pay_month;
  end if;

  -- Explicit exception options
  if o.allocation_required and not (same_plan and old.approval_status='approved') then
   if v_mode='installments' and not nl_loss_exception_allowed(p_company,p_month,p_case,'installments',deduction) then
    raise exception 'Recurring debit must first be enabled for this TID in Exceptions.';
   end if;
   if deduction <> greatest(nl_recovery_deduction_month(c.report,c.month,now(),c.final_seen_at,'current_month',coalesce((policy->>'payroll_cutoff_day')::int,5)),
       coalesce((select w.recovery_month from nl_case_response_windows w where w.company_id=p_company and w.month=p_month and w.case_key=p_case),''))
      and not nl_loss_exception_allowed(p_company,p_month,p_case,'next_month',deduction) and not (deduction < nl_recovery_deduction_month(c.report,c.month,now(),c.final_seen_at,'current_month',coalesce((policy->>'payroll_cutoff_day')::int,5)) and not exists(select 1 from jsonb_array_elements(p_allocations) entry where not loss_recovery_open_payroll_cached(entry->>'employee_ref',deduction))) then
    raise exception 'Deduct next month must first be enabled for this TID in Exceptions. Use the enabled payroll month.';
   end if;
  end if;
  -- Exception-only recovery approval
  if o.allocation_required
     and (same_plan and old.approval_status='approved' or deduction=greatest(nl_recovery_deduction_month(c.report,c.month,now(),c.final_seen_at,'current_month',coalesce((policy->>'payroll_cutoff_day')::int,5)),coalesce((select w.recovery_month from nl_case_response_windows w where w.company_id=p_company and w.month=p_month and w.case_key=p_case),'')) or nl_loss_exception_allowed(p_company,p_month,p_case,'next_month',deduction)
       or (v_mode='full' and deduction < nl_recovery_deduction_month(c.report,c.month,now(),c.final_seen_at,'current_month',coalesce((policy->>'payroll_cutoff_day')::int,5))
         and jsonb_array_length(people)>0
         and not exists(select 1 from jsonb_array_elements(people) allocation
           where not coalesce(loss_recovery_open_payroll_cached(allocation->>'ref',deduction),false))))
     and (v_mode='full' or same_plan and old.approval_status='approved' or nl_loss_exception_allowed(p_company,p_month,p_case,'installments',deduction)) and not v_override
     and c.lifecycle_status not in ('needs_review','returned_to_station','on_hold')
     and coalesce(old.approval_status,'none') not in ('needs_review','returned')
     and not (coalesce(old.approval_note,'') like 'Independent review required%' and old.approval_status='proposed')
     and (old.version is null or old.is_deleted or
          (old.source_amount=c.amount and old.source_status is not distinct from c.source_status))
     and not exists(select 1 from jsonb_array_elements(people) x where not coalesce((x->>'is_active')::boolean,false)
       or exists(select 1 from employees e where 'employee:'||e.id=x->>'ref' and e.company_id=p_company and e.last_working_date <= (now() at time zone 'Asia/Kolkata')::date)
       or exists(select 1 from contractors e where 'contractor:'||e.id=x->>'ref' and e.company_id=p_company and e.last_working_date <= (now() at time zone 'Asia/Kolkata')::date) or exists(select 1 from workforce w where 'workforce:'||w.id=x->>'ref' and w.company_id=p_company and w.last_working_date <= (now() at time zone 'Asia/Kolkata')::date)) then
    v_approval := 'approved';
    next_lifecycle := 'recovery_approved_scheduled';
  else
    v_approval := 'proposed';
    next_lifecycle := 'slp_final_confirmation_pending';
  end if;

  insert into nl_loss_recoveries(
    company_id,month,case_key,outcome_code,outcome_label,split_mode,allocations,remarks,
    source_amount,source_status,version,updated_by,updated_by_name,deduction_timing,deduction_month,
    recovery_details,assigned_at,recovery_mode,installment_basis,installment_value,cap_override,
    cap_override_reason,approval_status,proposed_by,proposed_by_name,proposed_at,
    approved_by,approved_by_name,approved_at,approval_note
  ) values (
    p_company,p_month,p_case,o.code,o.label,p_mode,people,trim(p_remarks),c.amount,c.source_status,
    p_version+1,p_actor,p_name,o.deduction_timing,deduction,p_details,assigned,v_mode,v_basis,v_value,
    v_override,v_override_reason,v_approval,
    p_actor,
    p_name,
    now(),
    null,
    case when v_approval='approved' then 'Automatic · permitted recovery' else null end,
    case when v_approval='approved' then now() else null end,
    case when v_approval='approved' then 'Recovery within enabled options; no further approval required.' when c.lifecycle_status in ('needs_review','returned_to_station') or old.approval_status in ('needs_review','returned') or (coalesce(old.approval_note,'') like 'Independent review required%' and old.approval_status='proposed') or (old.version is not null and not old.is_deleted and (old.source_amount is distinct from c.amount or old.source_status is distinct from c.source_status)) then 'Independent review required after source change or return.' when o.code='responsible_left' then 'Person left: verify recovery follow-up.' when o.code='already_recovered' then 'Verify receipt before closing the balance.' when v_mode='installments' then 'Recovery split across payrolls.' when o.deduction_timing='next_month' then 'Recovery deferred to next payroll.' when v_override then 'Salary cap override requested.' else 'Person eligibility requires review.' end
  )
  on conflict(company_id,month,case_key) do update set
    outcome_code=excluded.outcome_code,outcome_label=excluded.outcome_label,split_mode=excluded.split_mode,
    allocations=excluded.allocations,remarks=excluded.remarks,source_amount=excluded.source_amount,
    source_status=excluded.source_status,recovery_details=excluded.recovery_details,
    deduction_timing=excluded.deduction_timing,deduction_month=excluded.deduction_month,
    assigned_at=excluded.assigned_at,recovery_mode=excluded.recovery_mode,
    installment_basis=excluded.installment_basis,installment_value=excluded.installment_value,
    cap_override=excluded.cap_override,cap_override_reason=excluded.cap_override_reason,
    approval_status=excluded.approval_status,proposed_by=excluded.proposed_by,
    proposed_by_name=excluded.proposed_by_name,proposed_at=excluded.proposed_at,
    approved_by=excluded.approved_by,approved_by_name=excluded.approved_by_name,
    approved_at=excluded.approved_at,approval_note=excluded.approval_note,
    is_deleted=false,version=excluded.version,updated_by=excluded.updated_by,
    updated_by_name=excluded.updated_by_name,updated_at=now()
  returning * into saved;

  if next_lifecycle is distinct from c.lifecycle_status then
    update nl_loss_month_cases set
      lifecycle_status = next_lifecycle,
      lifecycle_version = lifecycle_version + 1,
      lifecycle_updated_by = p_actor,
      lifecycle_updated_by_name = p_name,
      lifecycle_updated_at = now()
    where company_id=p_company and month=p_month and case_key=p_case;
    insert into nl_loss_lifecycle_events(
      company_id,month,case_key,action,from_status,to_status,note,actor_id,actor_name,snapshot
    ) values (
      p_company,p_month,p_case,
      case when v_approval='proposed' then 'propose_recovery' else 'save_recovery' end,
      c.lifecycle_status, next_lifecycle, trim(p_remarks), p_actor, p_name, to_jsonb(saved)
    );
  end if;

  insert into nl_loss_recovery_events(company_id,month,case_key,before_value,after_value,actor_id,actor_name)
  values(p_company,p_month,p_case,case when old.version is null then null else to_jsonb(old) end,to_jsonb(saved),p_actor,p_name);
  if exists(select 1 from jsonb_array_elements(coalesce(old.allocations,'[]')||saved.allocations) x
            where x->>'ref' like 'workforce:%') then
    perform nl_recovery_bump_payout_months(p_company,array[old.deduction_month,saved.deduction_month]);
  end if;
  return to_jsonb(saved);
end $function$;
