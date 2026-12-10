begin;

-- A published payout protects provider mapping edits until the mapping is
-- explicitly unlocked. Replacing payout inputs is a separate correction path:
-- it can reopen a conflicting Worked ID review as part of the same atomic
-- import, then enqueue the published payout refresh.
create or replace function public.worked_id_check_open(
  p_company uuid,
  p_worker uuid,
  p_date date
) returns void
language plpgsql
set search_path = ''
as $function$
declare
  month_from date := date_trunc('month', p_date)::date;
  month_to date := (date_trunc('month', p_date) + interval '1 month - 1 day')::date;
  import_context jsonb := nullif(current_setting('app.workforce_import_review_context', true), '')::jsonb;
  import_review_reopen boolean := current_setting('role', true) = 'service_role'
    and current_setting('app.workforce_import_review_reopen', true) = 'on'
    and import_context->>'company' = p_company::text
    and nullif(import_context->>'actor', '') is not null;
begin
  -- Keep in-flight notifications locked even when an input import is reopening
  -- a review. Only the stable publication mapping lock is bypassed below.
  if exists (
    select 1
    from public.worked_id_mapping_locks(
      p_company,
      array[p_worker],
      month_from,
      month_to
    ) lock_state
    where lock_state.reason like 'Payout notification is sending.%'
  ) then
    raise exception 'Payout notification is sending. Retry when delivery finishes.';
  end if;

  if not import_review_reopen and exists (
    select 1
    from public.worked_id_mapping_locks(p_company, array[p_worker], month_from, month_to)
  ) then
    raise exception 'Mapping locked for this payout month. Unlock the ID and month in Workforce Payouts before updating.';
  end if;

  -- Bank processing and finalized payroll remain locked for every edit path.
  if exists (
    select 1
    from public.workforce_payout_payment_items i
    where i.company_id = p_company
      and i.workforce_id = p_worker
      and i.period_start <= month_to
      and i.period_end >= month_from
      and i.status in ('processing', 'paid')
  )
  or exists (
    select 1
    from public.workforce_payout_effective_paid_allocations a
    where a.company_id = p_company
      and a.credited_workforce_id = p_worker
      and a.period_start <= month_to
      and a.period_end >= month_from
  )
  or exists (
    select 1
    from public.workforce_payroll_runs r
    join public.workforce_payroll_items i
      on i.payroll_run_id = r.id
     and i.company_id = r.company_id
    where r.company_id = p_company
      and i.workforce_id = p_worker
      and r.status in ('approved', 'paid')
      and i.status <> 'excluded'
      and r.period_start <= month_to
      and r.period_end >= month_from
  ) then
    raise exception 'This month has an approved, paid or bank-processing payout. Finance must resolve it before changing worked IDs or attendance.';
  end if;
end
$function$;

-- The import trigger validates company, actor and location scope before it
-- automatically reopens an overlapping review. Mark only that call so the
-- publication mapping lock does not block the input import's own audit step.
do $migration$
declare
  body text := replace(pg_get_functiondef(
    'public.guard_worked_id_review_inputs()'::regprocedure
  ), chr(13), '');
  declaration constant text := 'import_context jsonb;';
  updated_declaration constant text := 'import_context jsonb; previous_import_review_reopen text;';
  old_call constant text := $old$
    perform public.save_workforce_worked_id_review(
      c, (import_context->>'actor')::uuid, review.workforce_id, review.station_id,
      review.work_date, 'reopened', 'Reopened by replacement Workforce payout import.',
      review.version, '[]'::jsonb
    );$old$;
  new_call constant text := $new$
    previous_import_review_reopen := current_setting('app.workforce_import_review_reopen', true);
    perform set_config('app.workforce_import_review_reopen', 'on', true);
    perform public.save_workforce_worked_id_review(
      c, (import_context->>'actor')::uuid, review.workforce_id, review.station_id,
      review.work_date, 'reopened', 'Reopened by replacement Workforce payout import.',
      review.version, '[]'::jsonb
    );
    perform set_config('app.workforce_import_review_reopen', coalesce(previous_import_review_reopen, ''), true);$new$;
begin
  if strpos(body, new_call) > 0 then
    return;
  end if;
  if strpos(body, declaration) = 0 or strpos(body, old_call) = 0 then
    raise exception 'Unexpected Worked ID import review guard definition.';
  end if;
  body := replace(body, declaration, updated_declaration);
  body := replace(body, old_call, new_call);
  execute body;
end
$migration$;

notify pgrst, 'reload schema';
commit;
