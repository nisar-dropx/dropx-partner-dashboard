begin;
set local lock_timeout = '5s';

-- Settlements, not instruction face values. Ownership follows the existing
-- effective-allocation ledger (including partial settlements and transfers).
-- A payment which extends outside the selected period is not prorated: it
-- remains protected by the overlap guard below.
create or replace function public.workforce_payout_period_paid_credits(
  p_company_id uuid, p_workforce_id uuid, p_period_start date, p_period_end date
) returns setof public.workforce_payout_effective_paid_allocations
language sql stable security invoker set search_path = ''
as $function$
  select effective.*
  from public.workforce_payout_effective_paid_allocations effective
  where effective.company_id = p_company_id
    and effective.credited_workforce_id = p_workforce_id
    and effective.period_start >= p_period_start
    and effective.period_end <= p_period_end
$function$;
revoke all on function public.workforce_payout_period_paid_credits(uuid,uuid,date,date)
  from public, anon, authenticated;
grant execute on function public.workforce_payout_period_paid_credits(uuid,uuid,date,date)
  to service_role;

do $migration$
declare definition text; original text; target regprocedure;
begin
  target := 'public.workforce_payout_payment_row_candidates(uuid,date,date,jsonb)'::regprocedure;
  definition := replace(pg_get_functiondef(target), chr(13), '');
  if position('contained-period-settlement-credits-v1' in definition) = 0 then
    original := definition;
    -- Only paid-credit readers widen. Publications, holds, processing, freshness,
    -- and new instruction identities continue to use their exact selected period.
    definition := replace(definition,
      'from public.workforce_payout_effective_paid_allocations effective',
      'from public.workforce_payout_period_paid_credits(p_company_id, v_workforce_id, p_period_start, p_period_end) effective');
    definition := regexp_replace(definition,
      'effective.period_start = p_period_start([[:space:]]+and )effective.period_end = p_period_end',
      'effective.period_start >= p_period_start\1effective.period_end <= p_period_end', 'g');
    definition := regexp_replace(definition,
      'allocation_publication.period_start = p_period_start([[:space:]]+and )allocation_publication.period_end = p_period_end',
      'allocation_publication.period_start >= p_period_start\1allocation_publication.period_end <= p_period_end', 'g');
    if definition = original or position('allocation_publication.period_end <= p_period_end' in definition) = 0 then
      raise exception 'Unexpected row candidate paid-credit reconciliation';
    end if;
    -- Retain paid/history visibility even before publishing the expanded period.
    definition := replace(definition,
      '    if exists (' || chr(10) || '      select 1' || chr(10) || '      from public.workforce_payout_publication_refresh_jobs job',
      $inject$    -- contained-period-settlement-credits-v1
    select round(coalesce(sum(credit.settled_amount_snapshot),0),2),
      count(distinct credit.payment_item_id)::integer
    into paid_amount, history_count
    from public.workforce_payout_period_paid_credits(
      p_company_id,v_workforce_id,p_period_start,p_period_end
    ) credit where credit.station_id = v_station_id;

    if exists (
      select 1
      from public.workforce_payout_publication_refresh_jobs job$inject$);
    if position('contained-period-settlement-credits-v1' in definition) = 0 then
      raise exception 'Missing row candidate ledger preflight insertion';
    end if;
    execute definition;
  end if;

  target := 'public.workforce_preview_payout_payment_rows(uuid,date,date,jsonb)'::regprocedure;
  definition := replace(pg_get_functiondef(target), chr(13), '');
  definition := replace(definition,
    'sum(effective.instruction_amount_snapshot)', 'sum(effective.settled_amount_snapshot)');
  definition := regexp_replace(definition,
    'effective.period_start = p_period_start([[:space:]]+and )effective.period_end = p_period_end',
    'effective.period_start >= p_period_start\1effective.period_end <= p_period_end', 'g');
  execute definition;

  -- The legacy profile batch API must use the same settled credits too.
  target := 'public.workforce_payout_payment_candidates(uuid,date,date,uuid[])'::regprocedure;
  definition := replace(pg_get_functiondef(target), chr(13), '');
  if position('contained-period-profile-credits-v1' in definition) = 0 then
    if position('    if v_processing_batch_count > 1 then' in definition) = 0 then
      raise exception 'Unexpected profile candidate ledger';
    end if;
    definition := replace(definition, '    if v_processing_batch_count > 1 then',
      $inject$    -- contained-period-profile-credits-v1
    select round(coalesce(sum(credit.settled_amount_snapshot),0),2)
    into v_paid
    from public.workforce_payout_period_paid_credits(
      p_company_id,v_workforce_id,p_period_start,p_period_end
    ) credit;
    select count(distinct history.id)::integer into v_history_count from (
      select credit.payment_item_id as id
      from public.workforce_payout_period_paid_credits(
        p_company_id,v_workforce_id,p_period_start,p_period_end
      ) credit
      union
      select item.id from public.workforce_payout_payment_items item
      where item.company_id=p_company_id and item.workforce_id=v_workforce_id
        and item.period_start=p_period_start and item.period_end=p_period_end
        and item.status <> 'paid'
    ) history;
    if v_processing_batch_count > 1 then$inject$);
    execute definition;
  end if;

  target := 'public.workforce_create_payout_payment_batch(uuid,uuid,uuid,text,uuid,date,date,date,uuid[])'::regprocedure;
  definition := replace(pg_get_functiondef(target), chr(13), '');
  if position('contained-period-batch-credits-v1' in definition) = 0 then
    -- Replace the two legacy split-allocation readers, preserving the bank
    -- creator's company mutex, idempotency and snapshot checks.
    original := substring(definition from '(?s)\), paid_items as \(.*?\), station_deltas as \(');
    if original is null then raise exception 'Missing profile paid allocation reconciliation'; end if;
    definition := replace(definition, original, $replacement$), paid_item_checks as (
      -- contained-period-batch-credits-v1
      select credit.payment_item_id as id,
        max(credit.original_instruction_amount) as instruction_amount,
        round(sum(credit.instruction_amount_snapshot),2) as allocated_amount
      from public.workforce_payout_period_paid_credits(
        p_company_id,v_workforce_id,p_period_start,p_period_end
      ) credit group by credit.payment_item_id
    ), paid_allocations as (
      select credit.station_id, round(sum(credit.settled_amount_snapshot),2) as paid_amount
      from public.workforce_payout_period_paid_credits(
        p_company_id,v_workforce_id,p_period_start,p_period_end
      ) credit group by credit.station_id
    ), station_deltas as ($replacement$);
    original := substring(definition from '(?s)\), paid_allocations as \([[:space:]]+select allocation.station_id,.*?group by allocation.station_id[[:space:]]+\)');
    if original is null then raise exception 'Missing profile station split paid credits'; end if;
    definition := replace(definition, original, $replacement$), paid_allocations as (
          select credit.station_id, round(sum(credit.settled_amount_snapshot),2) as paid_amount
          from public.workforce_payout_period_paid_credits(
            p_company_id,v_workforce_id,p_period_start,p_period_end
          ) credit group by credit.station_id
        )$replacement$);
    execute definition;
  end if;
end $migration$;

-- Helpers retain their existing rule. For Workforce only fully contained paid
-- periods can be credited; non-contained overlaps cannot be assigned safely
-- from an aggregate bank settlement. All overlapping processing still blocks.
do $migration$
declare definition text;
begin
  definition := pg_get_functiondef('public.payout_bank_period_overlap(uuid,text,uuid,uuid,date,date)'::regprocedure);
  if position('contained-period-overlap-credits-v1' in definition) = 0 then
    if position('and (paid.period_start,paid.period_end)<>(p_start,p_end)' in definition) = 0 then
      raise exception 'Unexpected paid overlap guard';
    end if;
    definition := replace(definition,
      'and (paid.period_start,paid.period_end)<>(p_start,p_end)',
      '-- contained-period-overlap-credits-v1' || chr(10) ||
      '      and not (paid.period_start>=p_start and paid.period_end<=p_end)');
    execute definition;
  end if;
end $migration$;
notify pgrst, 'reload schema';
commit;
