begin;

-- All validated Workforce bulk/manual payout input writes use the trusted
-- workforce_apply_payout_import context. Let those source edits proceed while
-- bank items are processing; bank instruction rows themselves are untouched.
do $patch_source_guard$
declare
  body text := replace(pg_get_functiondef(
    'public.guard_workforce_payout_source_during_bank_processing()'::regprocedure
  ), chr(13), '');
  old_block constant text := $old$
  -- attendance-edit-during-processing
  if tg_table_name in ('workforce_payout_attendance_values','workforce_payout_attendance_overrides') then
    if tg_op='DELETE' then return old;end if;
    return new;
  end if;
$old$;
  new_block constant text := $new$
  -- payout-input-edits-for-all-payment-statuses
  if current_setting('app.workforce_payout_nonprocessing_edit', true)
       = 'workforce_apply_payout_import'
    and tg_table_name in (
      'workforce_additional_payment_values',
      'workforce_custom_production_inputs',
      'workforce_payment_field_overrides',
      'workforce_payout_attendance_overrides',
      'workforce_payout_attendance_values',
      'workforce_payout_deduction_values'
    )
  then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  -- Preserve the previously allowed attendance corrections from other
  -- authorized paths; non-attendance edits require the trusted import context.
  -- attendance-edit-during-processing
  if tg_table_name in ('workforce_payout_attendance_values','workforce_payout_attendance_overrides') then
    if tg_op='DELETE' then return old;end if;
    return new;
  end if;
$new$;
begin
  if strpos(body, '-- payout-input-edits-for-all-payment-statuses') > 0 then
    return;
  end if;
  if strpos(body, old_block) = 0 then
    raise exception 'Attendance processing guard anchor missing.';
  end if;
  body := replace(body, old_block, new_block);
  execute body;
end
$patch_source_guard$;

-- A validated import may also reopen a conflicting Worked ID review in order
-- to keep its attendance/production evidence consistent. Do not let the
-- payment-status guard on that automatic, audited reopen block the import.
-- Direct review edits still take the normal mapping and payment locks.
do $patch_worked_id_status_guard$
declare
  body text := replace(pg_get_functiondef(
    'public.worked_id_check_open(uuid,uuid,date)'::regprocedure
  ), chr(13), '');
  old_block constant text := $old$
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
  end if;$old$;
  new_block constant text := $new$
  if not import_review_reopen and (
    exists (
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
    )
  ) then
    raise exception 'This month has an approved, paid or bank-processing payout. Finance must resolve it before changing worked IDs or attendance.';
  end if;$new$;
begin
  if strpos(body, new_block) > 0 then
    return;
  end if;
  if strpos(body, old_block) = 0 then
    raise exception 'Unexpected Worked ID payout status guard.';
  end if;
  body := replace(body, old_block, new_block);
  execute body;
end
$patch_worked_id_status_guard$;

notify pgrst, 'reload schema';
commit;
