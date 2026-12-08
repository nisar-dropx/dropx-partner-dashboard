begin;
-- The count-inclusion writer is SECURITY INVOKER and is called only by the
-- server's service_role. Its nested processing guard must be executable by
-- that role too. Keep the guard private and retain its processing rejection.
revoke all on function public.workforce_assert_payout_not_processing(uuid,uuid,date,date)
  from public, anon, authenticated;
grant execute on function public.workforce_assert_payout_not_processing(uuid,uuid,date,date)
  to service_role;
notify pgrst, 'reload schema';
commit;
