-- The balance-aware bank exporter is SECURITY INVOKER and runs as service_role.
-- Its pure account/IFSC normalizers also need server-only EXECUTE.
-- Do not expose these helpers to anon/authenticated or change their execution mode.
begin;
grant execute on function public.workforce_payout_bank_account_canonical(text) to service_role;
grant execute on function public.workforce_payout_bank_ifsc_canonical(text) to service_role;
commit;
