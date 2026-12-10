begin;
set local lock_timeout = '5s';

-- Performance migration for the hot payout, loss-recovery, and worked-ID fact
-- paths identified from production pg_stat_statements (Dec 10, 2026).
-- Pure query/index optimizations: preserves exact business semantics, output
-- shapes, security_invoker view options, and service_role-only function ACLs.

-- 1. Targeted indexes eliminating repeated full sequential scans on hot tables.
create index if not exists nl_loss_month_cases_company_upper_station_month_idx
  on public.nl_loss_month_cases (company_id, upper(station_code), month);

create index if not exists workforce_payout_publications_company_station_period_idx
  on public.workforce_payout_publications (company_id, station_id, period_start, period_end);

create index if not exists workforce_company_source_profile_id_idx
  on public.workforce (company_id, source_profile_id)
  where source_profile_id is not null;

create index if not exists fepm_company_resolved_worker_idx
  on public.field_executive_provider_mappings (
    company_id,
    coalesce(workforce_id, contractor_id, employee_id, field_executive_id)
  )
  where status in ('active', 'closed');

create index if not exists workforce_worked_id_reviews_company_decision_date_idx
  on public.workforce_worked_id_reviews (company_id, decision, work_date);

-- 2. Rewrite workforce_payout_period_paid_credits so Postgres narrows to the
-- worker's paid payment items BEFORE computing window functions over their
-- allocations. Computing window functions over ALL allocations of each matched
-- payment_item_id preserves exact paisa-level split-station rounding and
-- transfer semantics (including partial-item and chained transfers).
create or replace function public.workforce_payout_period_paid_credits(
  p_company_id uuid,
  p_workforce_id uuid,
  p_period_start date,
  p_period_end date
) returns setof public.workforce_payout_effective_paid_allocations
language sql
stable
security invoker
set search_path = ''
as $function$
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
    )
$function$;

revoke all on function public.workforce_payout_period_paid_credits(uuid,uuid,date,date)
  from public, anon, authenticated;
grant execute on function public.workforce_payout_period_paid_credits(uuid,uuid,date,date)
  to service_role;

-- 3. Patch the remaining direct scans of workforce_payout_effective_paid_allocations
-- inside workforce_payout_payment_row_candidates and loss_recovery_payroll_windows
-- to route through the indexed workforce_payout_period_paid_credits function.
do $migration$
declare
  definition text;
  updated text;
  target regprocedure;
begin
  target := 'public.workforce_payout_payment_row_candidates(uuid,date,date,jsonb)'::regprocedure;
  definition := replace(pg_get_functiondef(target), chr(13), '');
  if position('from public.workforce_payout_effective_paid_allocations owned' in definition) > 0 then
    updated := replace(
      definition,
      'from public.workforce_payout_effective_paid_allocations owned',
      'from public.workforce_payout_period_paid_credits(p_company_id, v_workforce_id, p_period_start, p_period_end) owned'
    );
    execute updated;
  end if;

  target := 'public.loss_recovery_payroll_windows(uuid,text[])'::regprocedure;
  definition := replace(pg_get_functiondef(target), chr(13), '');
  if position('from workforce_payout_effective_paid_allocations e' in definition) > 0 then
    updated := regexp_replace(
      definition,
      'from workforce_payout_effective_paid_allocations e\s+where e\.company_id=p_company and e\.credited_workforce_id=w\.workforce_id\s+and e\.period_start=w\.period_start and e\.period_end=\(w\.period_start\+interval ''1 month -1 day''\)::date',
      'from public.workforce_payout_period_paid_credits(p_company, w.workforce_id, w.period_start, (w.period_start+interval ''1 month -1 day'')::date) e where e.period_start=w.period_start and e.period_end=(w.period_start+interval ''1 month -1 day'')::date',
      'g'
    );
    if updated = definition then
      raise exception 'Unexpected loss_recovery_payroll_windows effective allocation query';
    end if;
    execute updated;
  end if;
end $migration$;

revoke all on function public.loss_recovery_payroll_windows(uuid,text[])
  from public, anon, authenticated;
grant execute on function public.loss_recovery_payroll_windows(uuid,text[])
  to service_role;

-- 4. Scope workforce_loss_applied_history in nl_loss_recovery_due to workers
-- who actually appear in the approved lines CTE, avoiding full-company JSONB
-- scans of all workforce_payout_publications on every call.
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
 with policy as (
  select coalesce(s.recovery_policy->>'payroll_start_month','2026-10') start_month,
   100::numeric cap_percent
  from nl_loss_sources s where s.company_id=p_company limit 1),
 bounds as (
  select (to_date(p_salary_month,'YYYY-MM')+interval '1 month'-interval '1 day')::date last_day,
   case when p_target='workforce' then to_date(p_salary_month,'YYYY-MM') end excluded_period
  where p_salary_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
 allocs as materialized (
  select r.month, r.case_key, c.report, greatest(r.deduction_month,(select coalesce(rw.recovery_month,case when rw.workflow_status='lost' then public.nl_redispute_recovery_target(rw.company_id,rw.month,rw.case_key) end) from public.nl_case_response_windows rw where rw.company_id=r.company_id and rw.month=r.month and rw.case_key=r.case_key)) deduction_month, r.cap_override /* redispute_effective_payroll_month */, x alloc, x->>'ref' employee_ref,
   nl_recovery_person_exit(p_company,x->>'ref') exit_date,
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
   and nl_case_recoverable(p_company,c.report,c.source_status)
   and (c.report<>'slp' or c.final_seen_at is not null)
   and not exists(select 1 from nl_recovery_waivers w
     where w.company_id=r.company_id and w.month=r.month and w.case_key=r.case_key and w.employee_ref=x->>'ref')),
 lines as materialized (
  select k.recovery_key, a.month, a.case_key, a.report, a.employee_ref, split_part(a.employee_ref,':',2)::uuid worker_id,
   a.alloc->>'employee_code' employee_code, a.alloc->>'full_name' full_name, public.nl_dispute_recovery_amount(p_company,k.recovery_key,k.amount) amount, a.deduction_month,
   k.installment_no, nullif(jsonb_array_length(coalesce(a.alloc->'installments','[]')),0) installment_count,
   a.exit_date is not null and a.exit_date<=b.last_day final_settlement, a.cap_override, a.base_label,
   nl_recovery_key(a.month,a.case_key,a.employee_ref) base_key, b.excluded_period,
   greatest(a.deduction_month,policy.start_month) scheduled_month
  from allocs a cross join bounds b cross join policy
  cross join lateral nl_recovery_alloc_keys(a.month,a.case_key,a.alloc) k
  where public.nl_dispute_recovery_amount(p_company,k.recovery_key,k.amount)>0),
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
  ) else nl_recovery_line_applied(p_company,l.recovery_key,p_run_id,l.excluded_period) end) is null
  and (l.installment_no is null or l.installment_no=1 or l.final_settlement
   or (case when p_target='workforce' then (
    select h.applied_month from workforce_loss_applied_history h
    where h.workforce_id=l.worker_id and h.recovery_key=l.base_key||'|'||(l.installment_no-1)
  ) else nl_recovery_line_applied(p_company,l.base_key||'|'||(l.installment_no-1),p_run_id,l.excluded_period) end)<p_salary_month)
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

-- 5. Batch applied-history lookups inside nl_recovery_ledger instead of calling
-- nl_recovery_line_applied twice per allocation line (~2,000+ JSONB/table scans).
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
 with lines as materialized (
  select r.month, r.case_key, c.report, c.station_code, a->>'ref' ref, a->>'employee_code' code, a->>'full_name' name,
   r.recovery_mode, nullif(jsonb_array_length(coalesce(a->'installments','[]')),0) n_count,
   round(coalesce((a->>'monthly_amount')::numeric,(a->>'amount')::numeric),2) monthly, round((a->>'amount')::numeric,2) total,
   r.deduction_month, r.cap_override, r.outcome_label, r.assigned_at, r.updated_by_name, a alloc,
   c.source_present and round(c.amount,2)=round(r.source_amount,2) and nl_case_recoverable(p_company,c.report,c.source_status) source_ok
  from nl_loss_recoveries r
  join nl_loss_month_cases c on c.company_id=r.company_id and c.month=r.month and c.case_key=r.case_key
  cross join jsonb_array_elements(r.allocations) a
  where r.company_id=p_company and not r.is_deleted and r.deduction_timing<>'none'
   and (p_from_month is null or r.month>=p_from_month) and (p_ref is null or a->>'ref'=p_ref)),
 workforce_applied as materialized (
  -- Latest publication revision per (workforce_id, station_id, period_start, period_end)
  -- scoped strictly to workforce profiles present in lines.
  select latest.workforce_id, deduction->>'recoveryKey' recovery_key,
   min(to_char(latest.period_start,'YYYY-MM')) applied_month
  from (
   select distinct on (w.workforce_id,w.station_id,w.period_start,w.period_end)
    w.id,w.workforce_id,w.period_start
   from public.workforce_payout_publications w
   where w.company_id=p_company
    and w.period_start is not null
    and w.workforce_id in (
     select distinct split_part(l.ref,':',2)::uuid
     from lines l
     where split_part(l.ref,':',1)='workforce'
      and split_part(l.ref,':',2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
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
   and exists (select 1 from lines l where split_part(l.ref,':',1) in ('employee','contractor'))
  group by i.metadata->>'recovery_key'),
 keyed as (
  select l.month,l.case_key,l.ref,public.nl_dispute_recovery_amount(p_company,k.recovery_key,k.amount) amount,
   case
    when split_part(l.ref,':',1)='workforce' then wa.applied_month
    when split_part(l.ref,':',1) in ('employee','contractor') then ha.final_in
    else null
   end final_in,
   case
    when split_part(l.ref,':',1)='workforce' then wa.applied_month
    when split_part(l.ref,':',1) in ('employee','contractor') then ha.any_in
    else null
   end any_in
  from lines l
  cross join lateral nl_recovery_alloc_keys(l.month,l.case_key,l.alloc) k
  left join workforce_applied wa
   on split_part(l.ref,':',1)='workforce'
  and wa.workforce_id::text=split_part(l.ref,':',2)
  and wa.recovery_key=k.recovery_key
  left join hrms_applied ha
   on split_part(l.ref,':',1) in ('employee','contractor')
  and ha.recovery_key=k.recovery_key),
 sums as (
  select month,case_key,ref,
   coalesce(sum(amount) filter (where final_in is not null),0) deducted,
   coalesce(sum(amount) filter (where final_in is null and any_in is not null),0) in_payroll,
   count(*) filter (where final_in is not null)::int deducted_count, max(final_in) last_in
  from keyed group by 1,2,3)
 select l.month,l.case_key,l.report,l.station_code,l.ref,l.code,l.name,l.recovery_mode,l.n_count,l.monthly,l.total,
  s.deducted,s.in_payroll,least(l.total,coalesce(w.amount,0)+coalesce(adj.written_off,0)),case when rw.workflow_status='won' then 0 else greatest(0,l.total-s.deducted-least(l.total,coalesce(w.amount,0)+coalesce(adj.written_off,0))) end,s.deducted_count,greatest(l.deduction_month,rw.recovery_month),s.last_in,
  coalesce((l.alloc->>'left_on')::date,nl_recovery_person_exit(p_company,l.ref)),l.cap_override,l.outcome_label,l.assigned_at,l.updated_by_name,coalesce(adj.reasons,w.reason),coalesce(adj.names,w.decided_by_name),
  case when rw.workflow_status='won' then 'redispute_won' when rw.enabled then 'redispute_pending'
   when coalesce(w.amount,0)+coalesce(adj.written_off,0)>0 and l.total-s.deducted-coalesce(w.amount,0)-coalesce(adj.written_off,0)<=0 then 'written_off'
   when s.deducted>=l.total then 'recovered'
   when not l.source_ok then 'needs_review'
   when coalesce((l.alloc->>'left_on')::date,nl_recovery_person_exit(p_company,l.ref)) is not null then 'exit_balance'
   when s.deducted>0 or s.in_payroll>0 then 'in_progress'
   else 'scheduled' end
 from lines l join sums s on s.month=l.month and s.case_key=l.case_key and s.ref=l.ref
 -- Redispute ledger state
 left join nl_case_response_windows rw on rw.company_id=p_company and rw.month=l.month and rw.case_key=l.case_key
 left join nl_recovery_waivers w on w.company_id=p_company and w.month=l.month and w.case_key=l.case_key and w.employee_ref=l.ref
 left join lateral (select sum(x.amount) filter(where x.treatment='write_off') written_off,
 string_agg(x.reason,'; ' order by x.created_at) reasons,string_agg(distinct x.decided_by_name,', ') names
 from public.nl_payout_dispute_adjustments x where x.company_id=p_company and x.month=l.month and x.case_key=l.case_key and x.employee_ref=l.ref) adj on true
 order by l.month desc,l.case_key,l.code
$function$;

revoke all on function public.nl_recovery_ledger(uuid,text,text)
  from public, anon, authenticated;
grant execute on function public.nl_recovery_ledger(uuid,text,text)
  to service_role;

-- 6. Eliminate the 294k-row Cartesian nested loop in workforce_payout_shipment_facts
-- by turning the OR join on field_executive_provider_mappings into an indexed
-- `= ANY (ARRAY[w.id, w.source_profile_id])` lookup, preserving security_invoker.
create or replace view public.workforce_payout_shipment_facts
with (security_invoker = true) as
 select s.id,
    s.company_id,
    s.source_batch_id,
    s.client,
    s.work_date,
    s.station_code,
    s.provider_employee_id,
    s.provider_employee_name,
    s.shipment_type,
        case
            when a.source_shipment_id is null then s.amazon_delivery
            else worked_id_remaining(s.amazon_delivery, a.amazon_delivery, worked_id_counts(to_jsonb(s.*)), a.source_counts)
        end as amazon_delivery,
        case
            when a.source_shipment_id is null then s.swa_delivery
            else worked_id_remaining(s.swa_delivery, a.swa_delivery, worked_id_counts(to_jsonb(s.*)), a.source_counts)
        end as swa_delivery,
        case
            when a.source_shipment_id is null then s.c_return
            else worked_id_remaining(s.c_return, a.c_return, worked_id_counts(to_jsonb(s.*)), a.source_counts)
        end as c_return,
        case
            when a.source_shipment_id is null then s.mfn
            else worked_id_remaining(s.mfn, a.mfn, worked_id_counts(to_jsonb(s.*)), a.source_counts)
        end as mfn,
        case
            when a.source_shipment_id is null then s.mfn_return
            else worked_id_remaining(s.mfn_return, a.mfn_return, worked_id_counts(to_jsonb(s.*)), a.source_counts)
        end as mfn_return,
        case
            when a.source_shipment_id is null then s.total_delivery
            else worked_id_remaining(s.total_delivery, a.total_delivery, worked_id_counts(to_jsonb(s.*)), a.source_counts)
        end as total_delivery,
        case
            when a.source_shipment_id is null then s.total_activity
            else worked_id_remaining(s.total_delivery, a.total_delivery, worked_id_counts(to_jsonb(s.*)), a.source_counts)
               + worked_id_remaining(s.c_return, a.c_return, worked_id_counts(to_jsonb(s.*)), a.source_counts)
               + worked_id_remaining(s.mfn, a.mfn, worked_id_counts(to_jsonb(s.*)), a.source_counts)
               + worked_id_remaining(s.mfn_return, a.mfn_return, worked_id_counts(to_jsonb(s.*)), a.source_counts)
        end as total_activity,
    s.raw_row_count,
    s.created_at,
    s.updated_at,
    s.pay_type,
    s.dropx_emp_code,
    s.dropx_name,
    s.del_rate,
    s.c_return_rate,
    s.mfn_rate,
    s.mfn_return_rate,
    s.mg_salary,
    s.fuel_rate,
    s.variable_pay,
    s.mg_pay,
    s.fuel_pay,
    s.da_total_pay,
    s.mapping_status,
    s.mapped_at,
        case
            when a.source_shipment_id is null then s.assigned_count
            else worked_id_remaining(s.assigned_count, a.assigned_count, worked_id_counts(to_jsonb(s.*)), a.source_counts)
        end as assigned_count,
        case
            when a.source_shipment_id is null then s.delivery_assigned_count
            else worked_id_remaining(s.delivery_assigned_count, a.delivery_assigned_count, worked_id_counts(to_jsonb(s.*)), a.source_counts)
        end as delivery_assigned_count,
        case
            when a.source_shipment_id is null then s.pickup_assigned_count
            else worked_id_remaining(s.pickup_assigned_count, a.pickup_assigned_count, worked_id_counts(to_jsonb(s.*)), a.source_counts)
        end as pickup_assigned_count
   from cps_shipment_daily s
     left join ( select sh.source_shipment_id,
            sum((sh.quantities ->> 'amazon_delivery'::text)::numeric) as amazon_delivery,
            sum((sh.quantities ->> 'swa_delivery'::text)::numeric) as swa_delivery,
            sum((sh.quantities ->> 'total_delivery'::text)::numeric) as total_delivery,
            sum((sh.quantities ->> 'c_return'::text)::numeric) as c_return,
            sum((sh.quantities ->> 'mfn'::text)::numeric) as mfn,
            sum((sh.quantities ->> 'mfn_return'::text)::numeric) as mfn_return,
            sum((sh.quantities ->> 'assigned_count'::text)::numeric) as assigned_count,
            sum((sh.quantities ->> 'delivery_assigned_count'::text)::numeric) as delivery_assigned_count,
            sum((sh.quantities ->> 'pickup_assigned_count'::text)::numeric) as pickup_assigned_count,
            min(sh.source_counts::text)::jsonb as source_counts
           from workforce_worked_id_shares sh
             join workforce_worked_id_reviews r on r.id = sh.review_id and r.decision = 'worked'::text
          group by sh.source_shipment_id) a on a.source_shipment_id = s.id
  where not (exists ( select 1
           from workforce_worked_id_absent_days absent
             join workforce w on w.id = absent.workforce_id and w.company_id = absent.company_id
             join field_executive_provider_mappings pm on pm.company_id = absent.company_id
               and coalesce(pm.workforce_id, pm.contractor_id, pm.employee_id, pm.field_executive_id) = any (array[w.id, w.source_profile_id])
             join providers pr on pr.id = pm.provider_id and pr.company_id = pm.company_id
          where absent.company_id = s.company_id
            and absent.work_date = s.work_date
            and (pm.status = any (array['active'::text, 'closed'::text]))
            and s.work_date >= pm.effective_from
            and s.work_date <= coalesce(pm.effective_to, s.work_date)
            and upper(btrim(pm.provider_member_id)) = upper(btrim(s.provider_employee_id))
            and upper((pr.code || ' '::text) || pr.name) ~~ (('%'::text || upper(s.client)) || '%'::text)))
union all
 select a.id,
    s.company_id,
    s.source_batch_id,
    s.client,
    s.work_date,
    ( select recipient_station.station_code
           from stations recipient_station
          where recipient_station.id = r.station_id and recipient_station.company_id = r.company_id) as station_code,
    m.provider_member_id as provider_employee_id,
    w.full_name as provider_employee_name,
    s.shipment_type,
    (a.quantities ->> 'amazon_delivery'::text)::numeric as amazon_delivery,
    (a.quantities ->> 'swa_delivery'::text)::numeric as swa_delivery,
    (a.quantities ->> 'c_return'::text)::numeric as c_return,
    (a.quantities ->> 'mfn'::text)::numeric as mfn,
    (a.quantities ->> 'mfn_return'::text)::numeric as mfn_return,
    (a.quantities ->> 'total_delivery'::text)::numeric as total_delivery,
    ((a.quantities ->> 'total_delivery'::text)::numeric) + ((a.quantities ->> 'c_return'::text)::numeric) + ((a.quantities ->> 'mfn'::text)::numeric) + ((a.quantities ->> 'mfn_return'::text)::numeric) as total_activity,
    s.raw_row_count,
    s.created_at,
    s.updated_at,
    s.pay_type,
    w.dropx_id as dropx_emp_code,
    w.full_name as dropx_name,
    0::numeric as del_rate,
    0::numeric as c_return_rate,
    0::numeric as mfn_rate,
    0::numeric as mfn_return_rate,
    0::numeric as mg_salary,
    0::numeric as fuel_rate,
    0::numeric as variable_pay,
    0::numeric as mg_pay,
    0::numeric as fuel_pay,
    0::numeric as da_total_pay,
    s.mapping_status,
    s.mapped_at,
    (a.quantities ->> 'assigned_count'::text)::numeric as assigned_count,
    (a.quantities ->> 'delivery_assigned_count'::text)::numeric as delivery_assigned_count,
    (a.quantities ->> 'pickup_assigned_count'::text)::numeric as pickup_assigned_count
   from workforce_worked_id_shares a
     join workforce_worked_id_reviews r on r.id = a.review_id and r.decision = 'worked'::text
     join cps_shipment_daily s on s.id = a.source_shipment_id
     join field_executive_provider_mappings m on m.id = a.recipient_mapping_id
     join workforce w on w.id = r.workforce_id;

-- 7. Remove jsonb_populate_record from branch 2 of workforce_payout_attendance_facts
-- so company_id, workforce_id, and punch_date predicates push straight into
-- workforce_worked_id_reviews indexes, preserving exact 41 columns & security_invoker.
create or replace view public.workforce_payout_attendance_facts
with (security_invoker = true) as
 select base.id,
    base.enrolment_id,
    base.employee_id,
    base.employee_code,
    base.station_code,
    base.punch_date,
    base.in_time,
    base.out_time,
    base.punch_count,
    base.work_minutes,
    base.status,
    base.remark,
    base.updated_at,
    base.company_id,
    base.worker_type,
    base.field_executive_id,
    base.location_id,
    base.worker_name,
    base.in_source,
    base.out_source,
    base.manual_in_request_id,
    base.manual_out_request_id,
    base.manual_in_approved_by,
    base.manual_out_approved_by,
    base.manual_in_approver_name,
    base.manual_out_approver_name,
    base.manual_in_approved_at,
    base.manual_out_approved_at,
    base.punch_in_location_id,
    base.punch_in_station_code,
    base.punch_out_location_id,
    base.punch_out_station_code,
    base.contractor_id,
    base.work_mode,
    base.wfh_request_id,
    base.workforce_id,
    base.business_trip_request_id,
    base.wfh_scheduled_start_at,
    base.wfh_scheduled_end_at,
    base.wfh_scheduled_minutes,
    base.wfh_credit_finalized_at
   from ( select a.id,
            a.enrolment_id,
            a.employee_id,
            a.employee_code,
            a.station_code,
            a.punch_date,
                case
                    when r.id is not null then null::timestamp with time zone
                    else a.in_time
                end as in_time,
                case
                    when r.id is not null then null::timestamp with time zone
                    else a.out_time
                end as out_time,
            a.punch_count,
                case
                    when r.id is not null then 0
                    else a.work_minutes
                end as work_minutes,
                case
                    when r.id is not null then 'A'::text
                    else a.status
                end as status,
                case
                    when r.id is not null then 'Not worked: '::text || r.reason
                    else a.remark
                end as remark,
            a.updated_at,
            a.company_id,
            a.worker_type,
            a.field_executive_id,
            a.location_id,
            a.worker_name,
            a.in_source,
            a.out_source,
            a.manual_in_request_id,
            a.manual_out_request_id,
            a.manual_in_approved_by,
            a.manual_out_approved_by,
            a.manual_in_approver_name,
            a.manual_out_approver_name,
            a.manual_in_approved_at,
            a.manual_out_approved_at,
            a.punch_in_location_id,
            a.punch_in_station_code,
            a.punch_out_location_id,
            a.punch_out_station_code,
            a.contractor_id,
            a.work_mode,
            a.wfh_request_id,
            a.workforce_id,
            a.business_trip_request_id,
            a.wfh_scheduled_start_at,
            a.wfh_scheduled_end_at,
            a.wfh_scheduled_minutes,
            a.wfh_credit_finalized_at
           from attendance_daily a
             left join workforce w on w.company_id = a.company_id and (coalesce(a.workforce_id, a.employee_id, a.contractor_id, a.field_executive_id) = w.id or coalesce(a.workforce_id, a.employee_id, a.contractor_id, a.field_executive_id) = w.source_profile_id)
             left join lateral ( select r0.id,
                    r0.reason
                   from workforce_worked_id_reviews r0
                  where r0.company_id = a.company_id and r0.work_date = a.punch_date and (r0.workforce_id = w.id and r0.decision = 'not_worked'::text or r0.decision = 'worked'::text and (exists ( select 1
                           from workforce_worked_id_shares s
                          where s.review_id = r0.id and s.owner_workforce_id = w.id and not s.owner_worked and s.owner_absence_confirmed)))
                  order by r0.updated_at desc
                 limit 1) r on true) base
  where not (exists ( select 1
           from workforce_worked_id_reviews r
             join workforce w on w.id = r.workforce_id and w.company_id = r.company_id
          where r.company_id = base.company_id and r.work_date = base.punch_date and (r.decision = 'confirmed_work'::text or r.decision = 'worked'::text and r.attendance_confirmed) and (coalesce(base.workforce_id, base.employee_id, base.contractor_id, base.field_executive_id) = w.id or coalesce(base.workforce_id, base.employee_id, base.contractor_id, base.field_executive_id) = w.source_profile_id)))
union all
 select r.id,
    null::text as enrolment_id,
    null::uuid as employee_id,
    null::text as employee_code,
    st.station_code,
    r.work_date as punch_date,
    null::timestamp with time zone as in_time,
    null::timestamp with time zone as out_time,
    0::integer as punch_count,
    0::integer as work_minutes,
    'P'::text as status,
    'Verified work review: '::text || r.reason as remark,
    r.updated_at,
    r.company_id,
    null::text as worker_type,
    null::uuid as field_executive_id,
    st.id as location_id,
    w.full_name as worker_name,
    null::text as in_source,
    null::text as out_source,
    null::uuid as manual_in_request_id,
    null::uuid as manual_out_request_id,
    null::uuid as manual_in_approved_by,
    null::uuid as manual_out_approved_by,
    null::text as manual_in_approver_name,
    null::text as manual_out_approver_name,
    null::timestamp with time zone as manual_in_approved_at,
    null::timestamp with time zone as manual_out_approved_at,
    null::uuid as punch_in_location_id,
    null::text as punch_in_station_code,
    null::uuid as punch_out_location_id,
    null::text as punch_out_station_code,
    null::uuid as contractor_id,
    null::text as work_mode,
    null::uuid as wfh_request_id,
    r.workforce_id,
    null::uuid as business_trip_request_id,
    null::timestamp with time zone as wfh_scheduled_start_at,
    null::timestamp with time zone as wfh_scheduled_end_at,
    null::integer as wfh_scheduled_minutes,
    null::timestamp with time zone as wfh_credit_finalized_at
   from workforce_worked_id_reviews r
     join workforce w on w.id = r.workforce_id and w.company_id = r.company_id
     join stations st on st.id = coalesce(r.payroll_station_id, r.station_id) and st.company_id = r.company_id
  where r.decision = 'confirmed_work'::text or r.decision = 'worked'::text and r.attendance_confirmed or r.decision = 'other_work'::text and (exists ( select 1
           from workforce_buddy_training_requests t
          where t.company_id = r.company_id and t.workforce_id = r.workforce_id and t.work_date = r.work_date and t.status = 'approved'::text)) and not (exists ( select 1
           from attendance_daily a
          where a.company_id = r.company_id and a.punch_date = r.work_date and (coalesce(a.workforce_id, a.employee_id, a.contractor_id, a.field_executive_id) = any (array[w.id, w.source_profile_id]))));

notify pgrst, 'reload schema';
commit;
