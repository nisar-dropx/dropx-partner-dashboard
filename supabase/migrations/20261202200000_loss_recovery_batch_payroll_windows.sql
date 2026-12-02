begin;
-- save_nl_recovery calls loss_recovery_payroll_windows(company, array[one_ref]) once per person
-- in its allocation loop (open-payroll guard + workforce bank-movement check). With 8+ people this
-- fires 8+ expensive CTEs and exceeds Supabase PostgREST's statement_timeout.
--
-- This patch rewrites loss_recovery_open_payroll to look up a pre-fetched temporary table
-- (populated once for all refs before the loop) instead of calling the full CTE per person.
-- The save_nl_recovery function itself is patched to populate that temp table before the loop.
--
-- safe_payroll_windows_cache: a session-local temp table created on first use, truncated and
-- refilled each time save_nl_recovery runs. It mirrors the columns returned by
-- loss_recovery_payroll_windows so the join is identical.

-- Step 1: add a helper that creates/repopulates the temp table for a given company + refs array.
create or replace function public.loss_recovery_prefetch_payroll_windows(
  p_company uuid, p_refs text[]
) returns void language plpgsql security invoker set search_path=public as $$
begin
  -- Create temp table on first call within this session; truncate on reuse.
  create temp table if not exists _lrpw_cache (
    employee_ref text,
    salary_month text,
    payroll_open boolean,
    payable      numeric,
    paid         numeric,
    processing   boolean
  ) on commit drop;
  truncate _lrpw_cache;
  insert into _lrpw_cache
    select * from public.loss_recovery_payroll_windows(p_company, p_refs);
end $$;

-- Step 2: fast lookup from cache.
-- Must be plpgsql (not sql) so Postgres defers temp-table resolution to call time
-- rather than validating _lrpw_cache's existence at function-creation time.
create or replace function public.loss_recovery_open_payroll_cached(
  p_ref text, p_month text
) returns boolean language plpgsql stable security invoker set search_path=public as $$
begin
  return exists(
    select 1 from _lrpw_cache w
    where w.employee_ref = p_ref
      and w.salary_month = p_month
      and w.payroll_open
      and (w.payable > 0 or w.payable is null)
  );
end $$;

-- Step 3: patch save_nl_recovery to:
--   a) call loss_recovery_prefetch_payroll_windows once before the loop (after acquiring the lock
--      so the cache is consistent with the locked state), and
--   b) replace every loss_recovery_open_payroll(p_company,ref,month) call with
--      loss_recovery_open_payroll_cached(ref,month), and
--   c) replace every loss_recovery_payroll_windows(p_company,array[ref]) lookup
--      with a select from _lrpw_cache.
do $patch$
declare
  f      record;
  d      text;
  patched boolean := false;
  -- what we inject after the advisory lock, before the allocation loop
  prefetch_inject constant text :=
    E'\n  -- Batch-prefetch payroll windows for all refs in this save (avoids N per-person CTE calls).\n'
    '  perform public.loss_recovery_prefetch_payroll_windows(\n'
    '    p_company,\n'
    '    array(select value->>''employee_ref'' from jsonb_array_elements(p_allocations))\n'
    '  );\n'
    '  -- Batch prefetch end\n';
begin
  for f in
    select oid from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname = 'save_nl_recovery'
  loop
    d := pg_get_functiondef(f.oid);

    -- Already patched?
    if position('-- Batch-prefetch payroll windows' in d) > 0 then
      patched := true;
      continue;
    end if;

    -- Require the open-payroll patch to be present before we touch the function.
    if position('-- Unpaid open payroll:' in d) = 0 then
      raise exception 'save_nl_recovery is missing the open-payroll patch; refusing to apply batch-window patch';
    end if;

    -- (a) Inject the prefetch call right after the advisory lock line.
    --     20261029200000 replaced the LOCK TABLE with an advisory lock; that is the
    --     current serialization point and the right place to inject the prefetch.
    d := replace(d,
      'perform pg_advisory_xact_lock(hashtextextended(''loss-recovery-save:'' || p_company::text, 0));',
      'perform pg_advisory_xact_lock(hashtextextended(''loss-recovery-save:'' || p_company::text, 0));'
      || prefetch_inject
    );

    -- (b) Replace open-payroll per-person calls with the cached version.
    --     Call sites (p_company is always first; second arg varies):
    --       1. entry-loop pre-check with pay_month
    --       2. entry-loop deduction-check with deduction variable
    --       3. inactive/former guard with pay_month  (replace covers both occurrences)
    --       4. per-person open check with pay_month inside loop
    --     The prefetch is seeded with p_allocations refs. The deduction-month pre-check
    --     (site 2) uses entry refs over the same set so the cache covers it too.
    d := replace(d,
      'loss_recovery_open_payroll(p_company,entry->>''employee_ref'',pay_month)',
      'loss_recovery_open_payroll_cached(entry->>''employee_ref'',pay_month)'
    );
    d := replace(d,
      'loss_recovery_open_payroll(p_company,entry->>''employee_ref'',deduction)',
      'loss_recovery_open_payroll_cached(entry->>''employee_ref'',deduction)'
    );
    -- Later patches use allocation->>'ref' instead of entry->>'employee_ref'
    d := replace(d,
      'loss_recovery_open_payroll(p_company,allocation->>''ref'',deduction)',
      'loss_recovery_open_payroll_cached(allocation->>''ref'',deduction)'
    );
    d := replace(d,
      'loss_recovery_open_payroll(p_company,a->>''employee_ref'',pay_month)',
      'loss_recovery_open_payroll_cached(a->>''employee_ref'',pay_month)'
    );

    -- (c) Replace per-person payroll window lookups with cache lookups.
    --     Site 1: balance recheck for People (select least(pay.payable,w.payable) …)
    d := replace(d,
      'select least(pay.payable,w.payable) into pay.payable from loss_recovery_payroll_windows(p_company,array[a->>''employee_ref'']) w where w.salary_month=pay_month',
      'select least(pay.payable,w.payable) into pay.payable from _lrpw_cache w where w.employee_ref=a->>''employee_ref'' and w.salary_month=pay_month'
    );
    --     Site 2: workforce bank-movement check (exists … w.paid<>pay.bank_paid …)
    d := replace(d,
      'exists(select 1 from loss_recovery_payroll_windows(p_company,array[a->>''employee_ref'']) w where w.salary_month=pay_month and (w.paid<>pay.bank_paid or not w.payroll_open))',
      'exists(select 1 from _lrpw_cache w where w.employee_ref=a->>''employee_ref'' and w.salary_month=pay_month and (w.paid<>pay.bank_paid or not w.payroll_open))'
    );

    -- Sanity: the injected prefetch must be present.
    if position('-- Batch-prefetch payroll windows' in d) = 0 then
      raise exception 'Batch-window patch: prefetch injection failed — advisory lock anchor not found. Function excerpt: %',
        substr(d, greatest(1, position('open payroll' in d) - 200), 400);
    end if;
    -- Warn (not block) if any per-company open-payroll calls remain — surfaces the actual text.
    if position('loss_recovery_open_payroll(p_company,' in d) > 0 then
      raise exception 'Batch-window patch: unreplaced calls remain. Excerpt around first hit: %',
        substr(d, greatest(1, position('loss_recovery_open_payroll(p_company,' in d) - 100), 300);
    end if;
    if position('loss_recovery_payroll_windows(p_company,array[a->>' in d) > 0 then
      raise exception 'Batch-window patch: unreplaced payroll_windows calls remain. Excerpt: %',
        substr(d, greatest(1, position('loss_recovery_payroll_windows(p_company,array[a->>' in d) - 50), 200);
    end if;

    execute d;
    patched := true;
  end loop;

  if not patched then
    raise exception 'save_nl_recovery not found';
  end if;
end $patch$;

revoke all on function
  public.loss_recovery_prefetch_payroll_windows(uuid,text[]),
  public.loss_recovery_open_payroll_cached(text,text)
  from public, anon, authenticated;
grant execute on function
  public.loss_recovery_prefetch_payroll_windows(uuid,text[]),
  public.loss_recovery_open_payroll_cached(text,text)
  to service_role;

notify pgrst, 'reload schema';
commit;
