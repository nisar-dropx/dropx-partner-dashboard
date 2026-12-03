begin;
-- save_nl_recovery calls loss_recovery_people(p_company, station) once per allocated person
-- inside the allocation loop. That function is an expensive UNION ALL across
-- employees/contractors/workforce with correlated engagement subqueries (patched from
-- station_audit_employee_directory by 20261027203000). With 8+ people it fires 8+ full
-- scans and reliably exceeds Supabase PostgREST's statement_timeout.
--
-- Fix: inject a single prefetch into a temp table before the loop, then replace the
-- per-person SRF call with a simple lookup from that temp table.

do $patch$
declare
  f       record;
  d       text;
  patched boolean := false;
  prefetch constant text :=
    E'  -- Prefetch full station directory once; avoids N expensive SRF calls in the loop.\n'
    '  create temp table if not exists _saed_cache(ref text,employee_code text,full_name text,designation text,is_active boolean) on commit drop;\n'
    '  truncate _saed_cache;\n'
    '  insert into _saed_cache select * from loss_recovery_people(p_company,station);\n';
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

    if position('loss_recovery_people(p_company,station)' in d) = 0 then
      raise exception 'save_nl_recovery: loss_recovery_people not found. Function length: %. Excerpt: [%]',
        length(d), substr(d, greatest(1, position('person from' in d) - 20), 150);
    end if;

    -- Inject the prefetch right before the allocation loop.
    d := replace(d,
      'for a in select value from jsonb_array_elements(p_allocations) loop',
      prefetch || '  for a in select value from jsonb_array_elements(p_allocations) loop'
    );

    -- Replace per-person directory lookup with cache lookup (regexp handles spacing variations).
    d := regexp_replace(d,
      'select to_jsonb\(d\) into person from loss_recovery_people\(p_company,station\)\s*d\s+where\s+d\.ref\s*=\s*a\s*->>\s*''employee_ref''',
      'select to_jsonb(d) into person from _saed_cache d where d.ref=a->>''employee_ref''',
      'g'
    );

    if position('_saed_cache' in d) = 0 then
      raise exception 'save_nl_recovery: directory-prefetch injection failed (loop anchor not found)';
    end if;
    if position('loss_recovery_people(p_company,station)' in d) > 0 then
      raise exception 'save_nl_recovery: per-person people lookup was not fully replaced. Remaining: [%]',
        substr(d, greatest(1, position('loss_recovery_people(p_company,station)' in d) - 30), 150);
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
