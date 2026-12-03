begin;
-- save_nl_recovery calls station_audit_employee_directory(p_company, station) once per
-- allocated person inside the allocation loop. That function is an expensive UNION ALL
-- across employees/contractors/workforce with correlated engagement subqueries. With 8+
-- people it fires 8+ full scans and reliably exceeds Supabase PostgREST's statement_timeout.
--
-- Fix: inject a single prefetch of the full directory into a temp table before the loop,
-- then replace the per-person SRF call with a simple lookup from that temp table.

do $patch$
declare
  f      record;
  d      text;
  patched boolean := false;
  old_lookup constant text :=
    'select to_jsonb(d) into person from station_audit_employee_directory(p_company,station)d where d.ref=a->>''employee_ref''';
  new_lookup constant text :=
    'select to_jsonb(d) into person from _saed_cache d where d.ref=a->>''employee_ref''';
  prefetch constant text :=
    E'  -- Prefetch full station directory once; avoids N expensive SRF calls in the loop.\n'
    '  create temp table if not exists _saed_cache(ref text,employee_code text,full_name text,designation text,is_active boolean) on commit drop;\n'
    '  truncate _saed_cache;\n'
    '  insert into _saed_cache select * from station_audit_employee_directory(p_company,station);\n';
begin
  for f in
    select oid from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname = 'save_nl_recovery'
  loop
    d := pg_get_functiondef(f.oid);

    if position('_saed_cache' in d) > 0 then
      patched := true; continue;
    end if;

    if position('station_audit_employee_directory' in d) = 0 then
      raise exception 'save_nl_recovery: station_audit_employee_directory not found at all. Function length: %', length(d);
    end if;
    if position('station_audit_employee_directory(p_company,station)d' in d) = 0 then
      raise exception 'save_nl_recovery: lookup pattern mismatch. Actual text around directory call: [%]',
        substr(d, greatest(1, position('station_audit_employee_directory' in d) - 20), 120);
    end if;

    -- Inject the prefetch right before the allocation loop.
    -- The loop starts with "for a in select value from jsonb_array_elements(p_allocations)".
    d := replace(d,
      'for a in select value from jsonb_array_elements(p_allocations) loop',
      prefetch || '  for a in select value from jsonb_array_elements(p_allocations) loop'
    );

    -- Replace per-person directory lookup with cache lookup.
    d := replace(d, old_lookup, new_lookup);

    if position('_saed_cache' in d) = 0 then
      raise exception 'save_nl_recovery: directory-prefetch injection failed';
    end if;
    if position('station_audit_employee_directory(p_company,station)d' in d) > 0 then
      raise exception 'save_nl_recovery: per-person directory lookup was not replaced';
    end if;

    execute d;
    patched := true;
  end loop;

  if not patched then
    raise exception 'save_nl_recovery not found';
  end if;
end $patch$;

notify pgrst, 'reload schema';
commit;
