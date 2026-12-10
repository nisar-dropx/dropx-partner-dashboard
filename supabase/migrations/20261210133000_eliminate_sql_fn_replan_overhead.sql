begin;
set local lock_timeout = '5s';

-- Follow-up optimization eliminating per-call SQL function re-planning overhead.
-- PostgreSQL does not cache plans for `LANGUAGE sql` functions that carry
-- `SET search_path`, so hot loops invoking `workforce_payout_period_paid_credits`,
-- `workforce_payout_mapping_revision_state`, `nl_dispute_recovery_amount`,
-- `nl_recovery_person_exit`, `nl_case_recoverable`, and `nl_recovery_alloc_keys`
-- paid hundreds to thousands of full planner invocations per RPC call.
--
-- Pure query/plan-cache optimization: preserves exact business semantics, output
-- columns, SECURITY DEFINER/INVOKER settings, and service_role-only ACLs.

-- 1. Convert workforce_payout_period_paid_credits to LANGUAGE plpgsql so SPI
-- caches the generic index-backed plan across loop/lateral invocations.
create or replace function public.workforce_payout_period_paid_credits(
  p_company_id uuid,
  p_workforce_id uuid,
  p_period_start date,
  p_period_end date
) returns setof public.workforce_payout_effective_paid_allocations
language plpgsql
stable
security invoker
set search_path = ''
as $function$
begin
  return query
  with candidate_item_ids as (
    select item.id
    from public.workforce_payout_payment_items item
    where item.company_id = p_company_id
      and item.workforce_id = p_workforce_id
      and item.status = 'paid'
      and item.period_start >= p_period_start
      and item.period_end <= p_period_end
    union
    select item.id
    from public.workforce_payout_payment_credit_transfers transfer
    join public.workforce_payout_payment_allocations allocation
      on allocation.company_id = transfer.company_id
     and allocation.id = transfer.payment_allocation_id
    join public.workforce_payout_payment_items item
      on item.company_id = allocation.company_id
     and item.id = allocation.payment_item_id
    where transfer.company_id = p_company_id
      and transfer.destination_workforce_id = p_workforce_id
      and item.status = 'paid'
      and item.period_start >= p_period_start
      and item.period_end <= p_period_end
  ), paid_allocation_basis as (
    select
      allocation.company_id,
      allocation.id,
      allocation.payment_item_id,
      allocation.publication_id,
      allocation.station_id,
      allocation.instruction_amount_snapshot,
      item.batch_id,
      item.workforce_id as original_workforce_id,
      item.period_start,
      item.period_end,
      item.instruction_amount as original_instruction_amount,
      item.settled_amount,
      item.status,
      item.reference_no,
      item.utr_cin,
      item.bank_account_no_snapshot,
      item.ifsc_snapshot,
      item.location_id_snapshot,
      item.location_code_snapshot,
      item.bank_processing_remarks,
      item.finalization_remarks,
      item.response_debit_account_no,
      item.response_value_date,
      item.response_credit_account_no,
      item.response_ifsc,
      item.payment_version,
      item.created_at,
      item.finalized_at,
      sum(allocation.instruction_amount_snapshot) over (
        partition by allocation.company_id, allocation.payment_item_id
      ) as allocation_total,
      sum(allocation.instruction_amount_snapshot) over (
        partition by allocation.company_id, allocation.payment_item_id
        order by allocation.id
        rows between unbounded preceding and current row
      ) as allocation_cumulative,
      coalesce(
        sum(allocation.instruction_amount_snapshot) over (
          partition by allocation.company_id, allocation.payment_item_id
          order by allocation.id
          rows between unbounded preceding and 1 preceding
        ),
        0::numeric
      ) as allocation_previous
    from candidate_item_ids matched
    join public.workforce_payout_payment_items item
      on item.company_id = p_company_id
     and item.id = matched.id
    join public.workforce_payout_payment_allocations allocation
      on allocation.company_id = item.company_id
     and allocation.payment_item_id = item.id
  ), paid_allocations as (
    select
      basis.*,
      case
        when basis.allocation_total > 0::numeric then
          round(basis.settled_amount * basis.allocation_cumulative / basis.allocation_total, 2)
          - round(basis.settled_amount * basis.allocation_previous / basis.allocation_total, 2)
        else 0::numeric
      end::numeric(14,2) as settled_amount_snapshot
    from paid_allocation_basis basis
  )
  select
    allocation.company_id,
    allocation.id as payment_allocation_id,
    allocation.payment_item_id,
    allocation.batch_id,
    allocation.original_workforce_id,
    allocation.original_workforce_id as credited_workforce_id,
    allocation.publication_id,
    allocation.station_id,
    allocation.period_start,
    allocation.period_end,
    allocation.instruction_amount_snapshot,
    allocation.original_instruction_amount,
    allocation.status,
    allocation.reference_no,
    allocation.utr_cin,
    allocation.bank_account_no_snapshot,
    allocation.location_id_snapshot,
    allocation.location_code_snapshot,
    allocation.bank_processing_remarks,
    allocation.payment_version,
    allocation.created_at,
    allocation.finalized_at,
    false as was_transferred,
    allocation.settled_amount_snapshot,
    allocation.response_debit_account_no,
    allocation.response_value_date,
    allocation.response_credit_account_no,
    allocation.response_ifsc,
    allocation.ifsc_snapshot,
    allocation.finalization_remarks
  from paid_allocations allocation
  where allocation.original_workforce_id = p_workforce_id
    and allocation.settled_amount_snapshot > 0::numeric
    and not exists (
      select 1
      from public.workforce_payout_payment_credit_transfers transfer
      where transfer.company_id = allocation.company_id
        and transfer.payment_allocation_id = allocation.id
    )
  union all
  select
    allocation.company_id,
    allocation.id as payment_allocation_id,
    allocation.payment_item_id,
    allocation.batch_id,
    allocation.original_workforce_id,
    transfer.destination_workforce_id as credited_workforce_id,
    allocation.publication_id,
    allocation.station_id,
    allocation.period_start,
    allocation.period_end,
    allocation.instruction_amount_snapshot,
    allocation.original_instruction_amount,
    allocation.status,
    allocation.reference_no,
    allocation.utr_cin,
    allocation.bank_account_no_snapshot,
    allocation.location_id_snapshot,
    allocation.location_code_snapshot,
    allocation.bank_processing_remarks,
    allocation.payment_version,
    allocation.created_at,
    allocation.finalized_at,
    true as was_transferred,
    allocation.settled_amount_snapshot,
    allocation.response_debit_account_no,
    allocation.response_value_date,
    allocation.response_credit_account_no,
    allocation.response_ifsc,
    allocation.ifsc_snapshot,
    allocation.finalization_remarks
  from paid_allocations allocation
  join public.workforce_payout_payment_credit_transfers transfer
    on transfer.company_id = allocation.company_id
   and transfer.payment_allocation_id = allocation.id
   and transfer.destination_workforce_id = p_workforce_id
  where allocation.settled_amount_snapshot > 0::numeric
    and not exists (
      select 1
      from public.workforce_payout_payment_credit_transfers later
      where later.company_id = transfer.company_id
        and later.payment_allocation_id = transfer.payment_allocation_id
        and later.sequence_no > transfer.sequence_no
    );
end;
$function$;

revoke all on function public.workforce_payout_period_paid_credits(uuid,uuid,date,date)
  from public, anon, authenticated;
grant execute on function public.workforce_payout_period_paid_credits(uuid,uuid,date,date)
  to service_role;

-- 2. Convert workforce_payout_mapping_revision_state to LANGUAGE plpgsql so SPI
-- caches its plan when called per-row inside workforce_payout_payment_row_candidates.
create or replace function public.workforce_payout_mapping_revision_state(
  p_company_id uuid,
  p_workforce_id uuid
) returns table(
  period_start date,
  period_end date,
  revision_pending boolean,
  mapping_relock_id uuid,
  active_station_ids uuid[]
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  return query
  with open_periods as (
    select distinct unlock.period_start, unlock.period_end
    from public.workforce_payout_mapping_unlocks unlock
    where unlock.company_id = p_company_id
      and unlock.status = 'open'
      and (
        unlock.workforce_id = p_workforce_id
        or exists (
          select 1
          from jsonb_array_elements(unlock.base_mapping_keys) key
          join public.field_executive_provider_mappings mapping
            on mapping.company_id = unlock.company_id
           and mapping.provider_id = nullif(key ->> 'provider_id', '')::uuid
           and upper(btrim(mapping.provider_member_id)) = upper(btrim(key ->> 'provider_member_id'))
          where lower(coalesce(mapping.status, '')) <> 'cancelled'
            and daterange(
              mapping.effective_from,
              coalesce(mapping.effective_to, 'infinity'::date),
              '[]'
            ) && daterange(unlock.period_start, unlock.period_end, '[]')
            and public.workforce_provider_mapping_person(
              mapping.company_id,
              mapping.workforce_id,
              mapping.field_executive_id,
              mapping.employee_id,
              mapping.contractor_id
            ) = p_workforce_id
        )
      )
  ),
  latest_relocks as (
    select distinct on (relock.period_start, relock.period_end)
      relock.id,
      relock.period_start,
      relock.period_end,
      relock.active_locations
    from public.workforce_payout_mapping_relocks relock
    where relock.company_id = p_company_id
      and relock.affected_workforce_ids @> array[p_workforce_id]::uuid[]
    order by
      relock.period_start,
      relock.period_end,
      relock.relocked_at desc,
      relock.id desc
  ),
  periods as (
    select open_periods.period_start, open_periods.period_end from open_periods
    union
    select latest_relocks.period_start, latest_relocks.period_end from latest_relocks
  )
  select
    periods.period_start,
    periods.period_end,
    open_periods.period_start is not null as revision_pending,
    latest_relocks.id as mapping_relock_id,
    case
      when latest_relocks.id is null then null::uuid[]
      when jsonb_typeof(latest_relocks.active_locations -> (p_workforce_id::text)) = 'array' then
        coalesce(
          array(
            select station_id::uuid
            from jsonb_array_elements_text(
              latest_relocks.active_locations -> (p_workforce_id::text)
            ) station_id
            order by station_id
          ),
          '{}'::uuid[]
        )
      else '{}'::uuid[]
    end as active_station_ids
  from periods
  left join open_periods
    on open_periods.period_start = periods.period_start
   and open_periods.period_end = periods.period_end
  left join latest_relocks
    on latest_relocks.period_start = periods.period_start
   and latest_relocks.period_end = periods.period_end
  order by periods.period_start desc, periods.period_end desc;
end;
$function$;

revoke all on function public.workforce_payout_mapping_revision_state(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.workforce_payout_mapping_revision_state(uuid,uuid)
  to service_role;

-- 3. Batch per-row helper lookups inside nl_loss_recovery_due to eliminate
-- thousands of uncached SQL function invocations per call.
create or replace function public.nl_loss_recovery_due(
  p_company uuid,
  p_salary_month text,
  p_target text,
  p_run_id uuid default null::uuid
) returns table(
  recovery_key text,
  month text,
  case_key text,
  report text,
  employee_ref text,
  worker_id uuid,
  employee_code text,
  full_name text,
  amount numeric,
  deduction_month text,
  label text,
  installment_no integer,
  installment_count integer,
  cap_exempt boolean,
  cap_percent numeric,
  final_settlement boolean
)
language sql
stable
set search_path = 'public'
as $function$
 with policy as materialized (
  select coalesce(s.recovery_policy->>'payroll_start_month','2026-10') start_month,
   100::numeric cap_percent,
   coalesce(array(select lower(trim(lbl)) from unnest(s.recoverable_statuses) lbl), '{}'::text[]) recoverable_statuses
  from nl_loss_sources s where s.company_id=p_company limit 1),
 bounds as (
  select (to_date(p_salary_month,'YYYY-MM')+interval '1 month'-interval '1 day')::date last_day,
   case when p_target='workforce' then to_date(p_salary_month,'YYYY-MM') end excluded_period
  where p_salary_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
 dispute_caps as materialized (
  select a.recovery_key, min(a.after_amount) min_after
  from public.nl_payout_dispute_adjustments a
  where a.company_id=p_company
  group by a.recovery_key),
 raw_allocs as materialized (
  select r.month, r.case_key, c.report,
   greatest(r.deduction_month,(select coalesce(rw.recovery_month,case when rw.workflow_status='lost' then public.nl_redispute_recovery_target(rw.company_id,rw.month,rw.case_key) end) from public.nl_case_response_windows rw where rw.company_id=r.company_id and rw.month=r.month and rw.case_key=r.case_key)) deduction_month,
   r.cap_override /* redispute_effective_payroll_month */, x alloc, x->>'ref' employee_ref,
   split_part(x->>'ref',':',1) ref_kind,
   split_part(x->>'ref',':',2)::uuid worker_id,
   upper(c.report)||' loss · '||to_char(to_date(r.month,'YYYY-MM'),'Mon YYYY')||' · '||regexp_replace(r.case_key,'^slp:','') base_label
  from nl_loss_recoveries r
  join nl_loss_month_cases c on c.company_id=r.company_id and c.month=r.month and c.case_key=r.case_key
  cross join jsonb_array_elements(r.allocations) x
  cross join policy cross join bounds
  where p_salary_month>=policy.start_month -- Payroll start boundary
   and r.company_id=p_company
   -- unified_redispute_pending_payroll
   and not exists(select 1 from public.nl_case_response_windows rw
    where rw.company_id=r.company_id and rw.month=r.month and rw.case_key=r.case_key
     and rw.workflow_status='lost' and rw.recovery_month is null
     and coalesce(public.nl_redispute_recovery_target(rw.company_id,rw.month,rw.case_key),'9999-12')>p_salary_month)
   -- Redispute payroll gate
   and not exists(select 1 from nl_case_response_windows rw where rw.company_id=r.company_id and rw.month=r.month and rw.case_key=r.case_key and (rw.enabled or rw.workflow_status='won' or rw.recovery_month>p_salary_month))
   and not r.is_deleted and r.deduction_timing<>'none' and r.deduction_month is not null
   and r.approval_status = 'approved'
   and c.lifecycle_status in ('recovery_approved_scheduled','recovery_in_progress','exit_balance')
   and greatest(r.deduction_month,policy.start_month)<=p_salary_month
   and ((p_target='hrms' and split_part(x->>'ref',':',1) in ('employee','contractor')) or (p_target='workforce' and split_part(x->>'ref',':',1)='workforce'))
   and split_part(x->>'ref',':',2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   and coalesce((x->>'amount')::numeric,0)>0
   and c.source_present and round(c.amount,2)=round(r.source_amount,2)
   and (c.report='slp' or (c.report='station' and c.source_status='Approved') or (c.report='nl' and lower(trim(c.source_status)) = any(policy.recoverable_statuses)))
   and (c.report<>'slp' or c.final_seen_at is not null)
   and not exists(select 1 from nl_recovery_waivers w
     where w.company_id=r.company_id and w.month=r.month and w.case_key=r.case_key and w.employee_ref=x->>'ref')),
 allocs as materialized (
  select a.month, a.case_key, a.report, a.deduction_month, a.cap_override, a.alloc, a.employee_ref, a.worker_id, a.base_label,
   case a.ref_kind
    when 'employee' then emp.last_working_date
    when 'contractor' then ctr.last_working_date
    when 'workforce' then wf.last_working_date
   end exit_date
  from raw_allocs a
  left join employees emp on a.ref_kind='employee' and emp.company_id=p_company and emp.id=a.worker_id
  left join contractors ctr on a.ref_kind='contractor' and ctr.company_id=p_company and ctr.id=a.worker_id
  left join workforce wf on a.ref_kind='workforce' and wf.company_id=p_company and wf.id=a.worker_id),
 lines as materialized (
  select k.recovery_key, a.month, a.case_key, a.report, a.employee_ref, a.worker_id,
   a.alloc->>'employee_code' employee_code, a.alloc->>'full_name' full_name,
   least(k.amount, coalesce(dc.min_after, k.amount)) amount, a.deduction_month,
   k.installment_no, nullif(jsonb_array_length(coalesce(a.alloc->'installments','[]')),0) installment_count,
   a.exit_date is not null and a.exit_date<=b.last_day final_settlement, a.cap_override, a.base_label,
   a.month||'|'||a.case_key||'|'||a.employee_ref base_key, b.excluded_period,
   greatest(a.deduction_month,policy.start_month) scheduled_month
  from allocs a cross join bounds b cross join policy
  cross join lateral (
   select a.month||'|'||a.case_key||'|'||a.employee_ref recovery_key, null::int installment_no,
    round(coalesce(a.alloc->>'payroll_amount',a.alloc->>'amount')::numeric,2) amount
   where jsonb_array_length(coalesce(a.alloc->'installments','[]'))=0
   union all
   select a.month||'|'||a.case_key||'|'||a.employee_ref||'|'||(i->>'n'), (i->>'n')::int, round((i->>'amount')::numeric,2)
   from jsonb_array_elements(coalesce(a.alloc->'installments','[]')) i
  ) k
  left join dispute_caps dc on dc.recovery_key=k.recovery_key
  where least(k.amount, coalesce(dc.min_after, k.amount))>0),
 workforce_loss_applied_history as materialized (
   -- workforce_loss_due_history_batch_v2
   -- Select the latest revision BEFORE reading its JSON, scoped to workers in lines.
   select latest.workforce_id, deduction->>'recoveryKey' recovery_key,
     min(to_char(latest.period_start,'YYYY-MM')) applied_month
   from (
     select distinct on (w.workforce_id,w.station_id,w.period_start,w.period_end)
       w.id,w.workforce_id,w.period_start
     from public.workforce_payout_publications w
     where p_target='workforce' and w.company_id=p_company
       and w.period_start is not null
       and w.period_start is distinct from to_date(p_salary_month,'YYYY-MM')
       and w.workforce_id in (select distinct l.worker_id from lines l)
     order by w.workforce_id,w.station_id,w.period_start,w.period_end,w.revision desc
   ) latest
   join public.workforce_payout_publications publication on publication.id=latest.id
     and publication.company_id=p_company
   cross join lateral jsonb_array_elements(case
     when jsonb_typeof(publication.snapshot #> '{worksheet,deduction_breakdown}')='array'
       then publication.snapshot #> '{worksheet,deduction_breakdown}'
     else '[]'::jsonb end) deduction
   where deduction->>'recoveryKey' is not null
   group by latest.workforce_id,deduction->>'recoveryKey'
 ),
 hrms_loss_applied_history as materialized (
   select i.metadata->>'recovery_key' recovery_key,
     min(to_char(r.period_start,'YYYY-MM')) applied_month
   from public.hr_payroll_run_items i
   join public.hr_payroll_run_people p on p.company_id=i.company_id and p.id=i.run_person_id
   join public.hr_payroll_runs r on r.company_id=p.company_id and r.id=p.run_id
   where p_target='hrms'
     and i.company_id=p_company
     and i.code='OPS_LOSS_RECOVERY'
     and i.metadata->>'recovery_key' is not null
     and r.id is distinct from p_run_id
   group by i.metadata->>'recovery_key'
 ),
 loss_due_open_month_candidates as materialized (
   select distinct l.employee_ref,to_char(m::date,'YYYY-MM') salary_month
   from lines l cross join lateral generate_series(
     to_date(l.scheduled_month,'YYYY-MM'),
     to_date(p_salary_month,'YYYY-MM')-interval '1 month',interval '1 month'
   ) m
   where not l.final_settlement and l.scheduled_month<>p_salary_month
 ), loss_due_payroll_windows as materialized (
   -- One scoped lookup replaces one full payroll-window lookup per person/month.
   select w.* from public.loss_recovery_payroll_windows(
     p_company, array(select distinct employee_ref from loss_due_open_month_candidates)
   ) w
 ), loss_due_open_months as materialized (
   select c.employee_ref,c.salary_month,exists (
     select 1 from loss_due_payroll_windows w
     where w.employee_ref=c.employee_ref and w.salary_month=c.salary_month
       and w.payroll_open and (w.payable>0 or w.payable is null)
   ) is_open
   from loss_due_open_month_candidates c
 )
 select l.recovery_key, l.month, l.case_key, l.report, l.employee_ref, l.worker_id, l.employee_code, l.full_name, l.amount, l.deduction_month,
  l.base_label||case when l.installment_no is not null then ' · instalment '||l.installment_no||' of '||l.installment_count else '' end
   ||case when l.final_settlement then ' · final settlement' else '' end,
  l.installment_no, l.installment_count, l.cap_override or l.final_settlement, p.cap_percent, l.final_settlement
 from lines l cross join policy p
 where (case when p_target='workforce' then (
    select h.applied_month from workforce_loss_applied_history h
    where h.workforce_id=l.worker_id and h.recovery_key=l.recovery_key
  ) else (
    select h.applied_month from hrms_loss_applied_history h
    where h.recovery_key=l.recovery_key
  ) end) is null
  and (l.installment_no is null or l.installment_no=1 or l.final_settlement
   or (case when p_target='workforce' then (
    select h.applied_month from workforce_loss_applied_history h
    where h.workforce_id=l.worker_id and h.recovery_key=l.base_key||'|'||(l.installment_no-1)
  ) else (
    select h.applied_month from hrms_loss_applied_history h
    where h.recovery_key=l.base_key||'|'||(l.installment_no-1)
  ) end)<p_salary_month)
  -- Due-month window: stay on the scheduled month while any earlier open payroll still owns it.
  and (
    l.final_settlement
    or l.scheduled_month=p_salary_month
    or not exists (
      select 1
      from generate_series(
        to_date(l.scheduled_month,'YYYY-MM'),
        to_date(p_salary_month,'YYYY-MM') - interval '1 month',
        interval '1 month'
      ) m
      where (select o.is_open from loss_due_open_months o
      where o.employee_ref=l.employee_ref and o.salary_month=to_char(m::date,'YYYY-MM'))
    )
  )
 order by l.deduction_month,l.month,l.case_key,l.employee_ref,l.installment_no nulls first
$function$;

revoke all on function public.nl_loss_recovery_due(uuid,text,text,uuid)
  from public, anon, authenticated;
grant execute on function public.nl_loss_recovery_due(uuid,text,text,uuid)
  to service_role;

-- 4. Batch per-row helper lookups inside nl_recovery_ledger as well.
create or replace function public.nl_recovery_ledger(
  p_company uuid,
  p_from_month text default null::text,
  p_ref text default null::text
) returns table(
  month text,
  case_key text,
  report text,
  station_code text,
  employee_ref text,
  employee_code text,
  full_name text,
  recovery_mode text,
  installment_count integer,
  monthly_amount numeric,
  total numeric,
  deducted numeric,
  in_payroll numeric,
  waived numeric,
  outstanding numeric,
  deducted_count integer,
  first_salary_month text,
  last_deducted_in text,
  exit_date date,
  cap_override boolean,
  outcome_label text,
  assigned_at timestamp with time zone,
  updated_by_name text,
  waiver_reason text,
  waived_by_name text,
  status text
)
language sql
stable
set search_path = 'public'
as $function$
 with loss_source as materialized (
  select coalesce(array(select lower(trim(lbl)) from unnest(s.recoverable_statuses) lbl), '{}'::text[]) recoverable_statuses
  from nl_loss_sources s where s.company_id=p_company limit 1),
 dispute_caps as materialized (
  select a.recovery_key, min(a.after_amount) min_after
  from public.nl_payout_dispute_adjustments a
  where a.company_id=p_company
  group by a.recovery_key),
 dispute_writeoffs as materialized (
  select x.month, x.case_key, x.employee_ref,
   sum(x.amount) filter (where x.treatment='write_off') written_off,
   string_agg(x.reason,'; ' order by x.created_at) reasons,
   string_agg(distinct x.decided_by_name,', ') names
  from public.nl_payout_dispute_adjustments x
  where x.company_id=p_company
  group by x.month, x.case_key, x.employee_ref),
 lines as materialized (
  select r.month, r.case_key, c.report, c.station_code, a->>'ref' ref,
   split_part(a->>'ref',':',1) ref_kind,
   case
    when split_part(a->>'ref',':',2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     then split_part(a->>'ref',':',2)::uuid
    else null::uuid
   end ref_uuid,
   a->>'employee_code' code, a->>'full_name' name,
   r.recovery_mode, nullif(jsonb_array_length(coalesce(a->'installments','[]')),0) n_count,
   round(coalesce((a->>'monthly_amount')::numeric,(a->>'amount')::numeric),2) monthly, round((a->>'amount')::numeric,2) total,
   r.deduction_month, r.cap_override, r.outcome_label, r.assigned_at, r.updated_by_name, a alloc,
   c.source_present and round(c.amount,2)=round(r.source_amount,2)
    and coalesce(c.report='slp' or (c.report='station' and c.source_status='Approved') or (c.report='nl' and lower(trim(c.source_status)) = any(src.recoverable_statuses)), false) source_ok
  from nl_loss_recoveries r
  join nl_loss_month_cases c on c.company_id=r.company_id and c.month=r.month and c.case_key=r.case_key
  cross join jsonb_array_elements(r.allocations) a
  left join loss_source src on true
  where r.company_id=p_company and not r.is_deleted and r.deduction_timing<>'none'
   and (p_from_month is null or r.month>=p_from_month) and (p_ref is null or a->>'ref'=p_ref)),
 lines_with_exit as materialized (
  select l.*,
   coalesce(
    (l.alloc->>'left_on')::date,
    case l.ref_kind
     when 'employee' then emp.last_working_date
     when 'contractor' then ctr.last_working_date
     when 'workforce' then wf.last_working_date
    end
   ) resolved_exit_date
  from lines l
  left join employees emp on l.ref_kind='employee' and emp.company_id=p_company and emp.id=l.ref_uuid
  left join contractors ctr on l.ref_kind='contractor' and ctr.company_id=p_company and ctr.id=l.ref_uuid
  left join workforce wf on l.ref_kind='workforce' and wf.company_id=p_company and wf.id=l.ref_uuid),
 workforce_applied as materialized (
  select latest.workforce_id, deduction->>'recoveryKey' recovery_key,
   min(to_char(latest.period_start,'YYYY-MM')) applied_month
  from (
   select distinct on (w.workforce_id,w.station_id,w.period_start,w.period_end)
    w.id,w.workforce_id,w.period_start
   from public.workforce_payout_publications w
   where w.company_id=p_company
    and w.period_start is not null
    and w.workforce_id in (
     select distinct l.ref_uuid
     from lines l
     where l.ref_kind='workforce' and l.ref_uuid is not null
    )
   order by w.workforce_id,w.station_id,w.period_start,w.period_end,w.revision desc
  ) latest
  join public.workforce_payout_publications publication
   on publication.id=latest.id and publication.company_id=p_company
  cross join lateral jsonb_array_elements(case
   when jsonb_typeof(publication.snapshot #> '{worksheet,deduction_breakdown}')='array'
    then publication.snapshot #> '{worksheet,deduction_breakdown}'
   else '[]'::jsonb end) deduction
  where deduction->>'recoveryKey' is not null
  group by latest.workforce_id, deduction->>'recoveryKey'),
 hrms_applied as materialized (
  select i.metadata->>'recovery_key' recovery_key,
   min(to_char(r.period_start,'YYYY-MM')) filter (where r.status not in ('draft','calculated')) final_in,
   min(to_char(r.period_start,'YYYY-MM')) any_in
  from public.hr_payroll_run_items i
  join public.hr_payroll_run_people p on p.company_id=i.company_id and p.id=i.run_person_id
  join public.hr_payroll_runs r on r.company_id=p.company_id and r.id=p.run_id
  where i.company_id=p_company
   and i.code='OPS_LOSS_RECOVERY'
   and i.metadata->>'recovery_key' is not null
   and exists (select 1 from lines l where l.ref_kind in ('employee','contractor'))
  group by i.metadata->>'recovery_key'),
 keyed as (
  select l.month,l.case_key,l.ref,
   least(k.amount, coalesce(dc.min_after, k.amount)) amount,
   case
    when l.ref_kind='workforce' then wa.applied_month
    when l.ref_kind in ('employee','contractor') then ha.final_in
    else null
   end final_in,
   case
    when l.ref_kind='workforce' then wa.applied_month
    when l.ref_kind in ('employee','contractor') then ha.any_in
    else null
   end any_in
  from lines l
  cross join lateral (
   select l.month||'|'||l.case_key||'|'||l.ref recovery_key,
    round(coalesce(l.alloc->>'payroll_amount',l.alloc->>'amount')::numeric,2) amount
   where jsonb_array_length(coalesce(l.alloc->'installments','[]'))=0
   union all
   select l.month||'|'||l.case_key||'|'||l.ref||'|'||(i->>'n'), round((i->>'amount')::numeric,2)
   from jsonb_array_elements(coalesce(l.alloc->'installments','[]')) i
  ) k
  left join dispute_caps dc on dc.recovery_key=k.recovery_key
  left join workforce_applied wa
   on l.ref_kind='workforce'
  and wa.workforce_id=l.ref_uuid
  and wa.recovery_key=k.recovery_key
  left join hrms_applied ha
   on l.ref_kind in ('employee','contractor')
  and ha.recovery_key=k.recovery_key),
 sums as (
  select month,case_key,ref,
   coalesce(sum(amount) filter (where final_in is not null),0) deducted,
   coalesce(sum(amount) filter (where final_in is null and any_in is not null),0) in_payroll,
   count(*) filter (where final_in is not null)::int deducted_count, max(final_in) last_in
  from keyed group by 1,2,3)
 select l.month,l.case_key,l.report,l.station_code,l.ref,l.code,l.name,l.recovery_mode,l.n_count,l.monthly,l.total,
  s.deducted,s.in_payroll,least(l.total,coalesce(w.amount,0)+coalesce(adj.written_off,0)),case when rw.workflow_status='won' then 0 else greatest(0,l.total-s.deducted-least(l.total,coalesce(w.amount,0)+coalesce(adj.written_off,0))) end,s.deducted_count,greatest(l.deduction_month,rw.recovery_month),s.last_in,
  l.resolved_exit_date,l.cap_override,l.outcome_label,l.assigned_at,l.updated_by_name,coalesce(adj.reasons,w.reason),coalesce(adj.names,w.decided_by_name),
  case when rw.workflow_status='won' then 'redispute_won' when rw.enabled then 'redispute_pending'
   when coalesce(w.amount,0)+coalesce(adj.written_off,0)>0 and l.total-s.deducted-coalesce(w.amount,0)-coalesce(adj.written_off,0)<=0 then 'written_off'
   when s.deducted>=l.total then 'recovered'
   when not l.source_ok then 'needs_review'
   when l.resolved_exit_date is not null then 'exit_balance'
   when s.deducted>0 or s.in_payroll>0 then 'in_progress'
   else 'scheduled' end
 from lines_with_exit l join sums s on s.month=l.month and s.case_key=l.case_key and s.ref=l.ref
 -- Redispute ledger state
 left join nl_case_response_windows rw on rw.company_id=p_company and rw.month=l.month and rw.case_key=l.case_key
 left join nl_recovery_waivers w on w.company_id=p_company and w.month=l.month and w.case_key=l.case_key and w.employee_ref=l.ref
 left join dispute_writeoffs adj on adj.month=l.month and adj.case_key=l.case_key and adj.employee_ref=l.ref
 order by l.month desc,l.case_key,l.code
$function$;

revoke all on function public.nl_recovery_ledger(uuid,text,text)
  from public, anon, authenticated;
grant execute on function public.nl_recovery_ledger(uuid,text,text)
  to service_role;

notify pgrst, 'reload schema';
commit;
