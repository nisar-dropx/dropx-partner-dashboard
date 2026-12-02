-- save_nl_recovery validates payroll windows, acquires an advisory lock, and
-- runs per-person salary/payout checks. With many allocatees this can exceed
-- Supabase PostgREST's statement_timeout (enforced per-request at the pooler
-- level; ALTER FUNCTION SET does not override it). The wrapper below raises
-- the timeout for this one call inside a single DB transaction.
--
-- The route calls save_nl_recovery_with_timeout instead of save_nl_recovery.
-- The underlying function and all its patches are unchanged.
create or replace function public.save_nl_recovery_with_timeout(
  p_company uuid, p_month text, p_case text, p_version int,
  p_outcome text, p_mode text, p_allocations jsonb, p_remarks text,
  p_actor uuid, p_name text, p_details jsonb, p_plan jsonb
) returns jsonb language plpgsql security invoker set search_path=public as $$
begin
  -- Raise the statement timeout for this transaction only. PostgREST respects
  -- SET LOCAL within a function body because it runs inside a transaction.
  set local statement_timeout = '90s';
  return public.save_nl_recovery(
    p_company, p_month, p_case, p_version,
    p_outcome, p_mode, p_allocations, p_remarks,
    p_actor, p_name, p_details, p_plan
  );
end $$;
revoke all on function public.save_nl_recovery_with_timeout(uuid,text,text,int,text,text,jsonb,text,uuid,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.save_nl_recovery_with_timeout(uuid,text,text,int,text,text,jsonb,text,uuid,text,jsonb,jsonb) to service_role;
