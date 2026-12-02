-- save_nl_recovery validates payroll windows, acquires an advisory lock, and
-- runs multiple salary/payout checks for each allocated person. With 7+ people
-- this can exceed Supabase's default statement_timeout. Set a 90-second timeout
-- on the function itself so the DB never kills a legitimately long save.
do $$ declare f record; d text; patched boolean := false; begin
  for f in select oid from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'save_nl_recovery'
  loop
    -- Check if the function already has statement_timeout configured.
    if exists(
      select 1 from pg_proc p
        join pg_proc_config pc on false  -- pg_proc_config does not exist; use proconfig
      where false
    ) then null; end if;
    -- Use proconfig to check for an already-set statement_timeout.
    if exists(
      select 1 from pg_proc
       where oid = f.oid
         and proconfig @> array['statement_timeout=90s']
    ) then patched := true; continue; end if;

    d := pg_get_functiondef(f.oid);
    -- The function header ends before the AS $$ body. ALTER FUNCTION is cleaner
    -- than text-patching the CREATE statement for a GUC-only change.
    execute format('ALTER FUNCTION public.save_nl_recovery(%s) SET statement_timeout = ''90s''',
      pg_get_function_identity_arguments(f.oid));
    patched := true;
  end loop;
  if not patched then raise exception 'save_nl_recovery not found'; end if;
end $$;
